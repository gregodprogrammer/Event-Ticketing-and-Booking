import { DomainError } from '../domain/errors.js';
import { verifyTicketToken } from '../lib/ticketToken.js';

function requireObject(input) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new DomainError('VALIDATION', 'Request body must be a JSON object');
  }
  return input;
}

function requireText(value, field) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new DomainError('VALIDATION', `${field} is required`);
  }
  return value.trim();
}

export function createCheckinService({ repository, ticketTokenSecret, now = () => new Date() } = {}) {
  if (typeof ticketTokenSecret !== 'string' || ticketTokenSecret.trim() === '') {
    throw new TypeError('ticketTokenSecret must be a non-empty string');
  }

  return {
    async checkIn(staffUserId, input) {
      const body = requireObject(input);
      const ticketCode = requireText(body.ticketCode, 'ticketCode');
      const eventId = requireText(body.eventId, 'eventId');

      let claims;
      try {
        claims = verifyTicketToken(ticketCode, ticketTokenSecret);
      } catch (error) {
        if (error instanceof DomainError) throw error;
        throw new DomainError('INVALID_TICKET', 'The ticket code is invalid');
      }

      const booking = await repository.findBookingByReference(claims.bookingReference);
      if (!booking) throw new DomainError('INVALID_TICKET', 'The ticket code is invalid');
      if (booking.eventId !== eventId) {
        throw new DomainError('WRONG_EVENT', 'This ticket is not valid for the requested event');
      }
      if (!(await repository.isStaffAssignedToEvent(staffUserId, eventId))) {
        throw new DomainError('FORBIDDEN', 'Staff member is not assigned to this event');
      }

      const checkedInAt = now().toISOString();
      const result = await repository.checkInBooking(
        booking.reference,
        eventId,
        staffUserId,
        checkedInAt,
      );
      if (result.updated) {
        return {
          status: 'checked_in',
          reference: booking.reference,
          eventId,
          checkedInAt,
          checkedInBy: staffUserId,
        };
      }

      const latest = await repository.findBookingByReference(booking.reference);
      if (!latest) throw new DomainError('INVALID_TICKET', 'The ticket code is invalid');
      if (latest.status === 'checked_in') {
        throw new DomainError(
          'ALREADY_CHECKED_IN',
          `This ticket was already checked in at ${latest.checkedInAt ?? 'an unknown time'}`,
        );
      }
      if (latest.status === 'cancelled') {
        throw new DomainError('INVALID_STATE', 'A cancelled booking cannot be checked in');
      }
      if (latest.status === 'refunded') {
        throw new DomainError('INVALID_STATE', 'A refunded booking cannot be checked in');
      }
      if (latest.status !== 'paid') {
        throw new DomainError('INVALID_STATE', 'Only a paid booking can be checked in');
      }
      throw new DomainError('INVALID_STATE', 'This ticket could not be checked in');
    },
  };
}
