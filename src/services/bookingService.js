// Booking, payment, cancellation, and refund workflows for the API.

import { calculateRefund } from '../domain/refundPolicy.js';
import { assertTransition } from '../domain/bookingStateMachine.js';
import { DomainError } from '../domain/errors.js';
import { newId, referenceCode } from '../domain/ids.js';
import { requireQuantity, requireText, soldOutError } from '../domain/validation.js';
import { requireActor } from './eventService.js';
import { createTicketToken } from '../lib/ticketToken.js';
import QRCode from 'qrcode';

function toPublicBooking(booking) {
  const { id, userId, chargeId, operation, ...visible } = booking;
  return visible;
}

export function createBookingService({
  repository,
  paymentGateway,
  ticketTokenSecret,
  now = () => new Date(),
  onSeatsFreed = async () => {},
}) {
  if (ticketTokenSecret !== undefined && (typeof ticketTokenSecret !== 'string' || ticketTokenSecret.trim() === '')) {
    throw new TypeError('ticketTokenSecret must be a non-empty string');
  }
  const paymentsInFlight = new Set();

  async function getOwnBooking(actorId, reference) {
    const booking = await repository.findBookingByReference(String(reference).toUpperCase());
    if (!booking) throw new DomainError('NOT_FOUND', 'Booking not found');
    if (booking.userId !== actorId) {
      throw new DomainError('FORBIDDEN', 'Only the person who made this booking can do that');
    }
    return booking;
  }

  async function uniqueReference() {
    let reference;
    do {
      reference = referenceCode();
    } while (await repository.findBookingByReference(reference));
    return reference;
  }

  function bookingExpired(booking) {
    if (booking.expiredAt) {
      throw new DomainError('BOOKING_EXPIRED', 'This booking has expired and cannot be paid');
    }
  }

  async function finishRefund({ booking, refund }) {
    let gatewayReference = refund.gatewayReference;
    if (refund.amountCents > 0) {
      try {
        const result = await paymentGateway.refund({
          chargeId: booking.chargeId,
          amountCents: refund.amountCents,
          idempotencyKey: refund.idempotencyKey,
        });
        if (result.status !== 'succeeded') {
          throw new Error('The mock gateway did not confirm the refund');
        }
        gatewayReference = result.refundId;
      } catch {
        throw new DomainError(
          'REFUND_PENDING',
          'The refund could not be confirmed yet; retry cancellation to resume safely',
        );
      }
    }

    const completedAt = now().toISOString();
    const completed = await repository.completeRefundCancellation(
      booking.reference,
      gatewayReference,
      completedAt,
    );
    if (!completed) {
      throw new DomainError('INVALID_TRANSITION', 'This booking is no longer cancellable');
    }
    await onSeatsFreed(completed.booking.tierId);
    return {
      ...toPublicBooking(completed.booking),
      refundAmountCents: completed.refund.amountCents,
      refundStatus: completed.refund.status,
      refundReference: completed.refund.gatewayReference,
      refundedAt: completed.refund.completedAt,
    };
  }

  async function startOrResumeRefund(booking, refundAmountCents) {
    const currentTime = now().toISOString();
    const refund = await repository.beginRefundCancellation(booking.reference, {
      id: newId(),
      amountCents: refundAmountCents,
      status: 'pending',
      idempotencyKey: `refund:${booking.reference}`,
      createdAt: currentTime,
    });
    if (!refund) {
      const latest = await repository.findBookingByReference(booking.reference);
      if (latest?.operation === 'refunding') {
        const existing = await repository.findRefundByBookingReference(booking.reference);
        if (existing?.status === 'pending') {
          return finishRefund({ booking: latest, refund: existing });
        }
      }
      throw new DomainError('INVALID_TRANSITION', 'This booking is no longer cancellable');
    }
    if (refund.status !== 'pending') {
      throw new DomainError('INVALID_TRANSITION', 'This booking has already been cancelled');
    }
    return finishRefund({ booking, refund });
  }

  return {
    async book(actorId, input) {
      const userId = requireActor(actorId);
      if (input === null || typeof input !== 'object' || Array.isArray(input)) {
        throw new DomainError('VALIDATION', 'Request body must be a JSON object');
      }
      const tierId = requireText(input.tierId, 'tierId');
      const quantity = requireQuantity(input.quantity);

      const tier = await repository.findTier(tierId);
      if (!tier) throw new DomainError('NOT_FOUND', 'Ticket tier not found');
      const event = await repository.findEvent(tier.eventId);
      if (!event || event.status !== 'published') {
        throw new DomainError('INVALID_STATE', 'This event is not open for booking');
      }

      const booking = {
        id: newId(),
        reference: await uniqueReference(),
        userId,
        eventId: event.id,
        tierId,
        quantity,
        amountCents: tier.priceCents * quantity,
        status: 'pending',
        createdAt: now().toISOString(),
      };
      const saved = await repository.insertBookingWithReservation(booking);
      if (!saved) throw soldOutError((await repository.findTier(tierId)) ?? tier);
      return toPublicBooking(saved);
    },

    async getBooking(actorId, reference) {
      return toPublicBooking(await getOwnBooking(requireActor(actorId), reference));
    },

    async getTicket(actorId, reference) {
      if (!ticketTokenSecret) {
        throw new DomainError('INVALID_STATE', 'Ticket signing is not configured');
      }
      const booking = await getOwnBooking(requireActor(actorId), reference);
      if (booking.status !== 'paid') {
        throw new DomainError('INVALID_STATE', 'A usable ticket is available only for paid bookings');
      }
      const issuedAtSource = booking.paidAt ?? booking.createdAt;
      const issuedAtSeconds = Math.floor(new Date(issuedAtSource).getTime() / 1000);
      const ticketCode = createTicketToken(booking.reference, issuedAtSeconds, ticketTokenSecret);
      const qrDataUrl = await QRCode.toDataURL(ticketCode, {
        errorCorrectionLevel: 'M',
        margin: 2,
        width: 320,
      });
      const event = await repository.findEvent(booking.eventId);
      return {
        reference: booking.reference,
        eventId: booking.eventId,
        eventTitle: event?.title,
        quantity: booking.quantity,
        status: booking.status,
        paidAt: booking.paidAt,
        ticketCode,
        qrDataUrl,
      };
    },

    async pay(actorId, reference, input) {
      const userId = requireActor(actorId);
      const booking = await getOwnBooking(userId, reference);
      bookingExpired(booking);
      assertTransition(booking.status, 'paid');
      const paymentToken = requireText(input?.paymentToken, 'paymentToken');
      if (paymentsInFlight.has(booking.reference)) {
        throw new DomainError('INVALID_TRANSITION', 'A payment is already being processed');
      }

      const claimed = await repository.claimPayment(booking.reference);
      const latest = claimed ? booking : await repository.findBookingByReference(booking.reference);
      if (
        !claimed &&
        !(latest?.status === 'pending' && latest.operation === 'paying')
      ) {
        bookingExpired(latest ?? booking);
        assertTransition(latest?.status ?? booking.status, 'paid');
        throw new DomainError('INVALID_TRANSITION', 'This booking cannot be paid right now');
      }

      paymentsInFlight.add(booking.reference);
      try {
        let charge;
        try {
          charge = await paymentGateway.charge({
            amountCents: booking.amountCents,
            paymentToken,
            idempotencyKey: booking.reference,
          });
        } catch {
          await repository.releasePaymentClaim(booking.reference);
          throw new DomainError(
            'PAYMENT_UNAVAILABLE',
            'Payment could not be confirmed. Please retry the payment.',
          );
        }
        if (charge.status !== 'succeeded') {
          await repository.releasePaymentClaim(booking.reference);
          throw new DomainError('PAYMENT_DECLINED', 'The card was declined. Try another card.');
        }

        const paidAt = now().toISOString();
        const completed = await repository.completePayment(
          booking.reference,
          charge.chargeId,
          paidAt,
        );
        if (!completed) {
          const current = await repository.findBookingByReference(booking.reference);
          if (current?.status === 'paid') return toPublicBooking(current);
          throw new DomainError('INVALID_TRANSITION', 'This booking changed while payment was processed');
        }
        return toPublicBooking(await repository.findBookingByReference(booking.reference));
      } finally {
        paymentsInFlight.delete(booking.reference);
      }
    },

    async previewCancellation(actorId, reference) {
      const booking = await getOwnBooking(requireActor(actorId), reference);
      if (booking.status !== 'paid' || booking.operation) {
        throw new DomainError('INVALID_STATE', 'Only a paid booking can have a refund preview');
      }
      const event = await repository.findEvent(booking.eventId);
      if (!event) throw new DomainError('NOT_FOUND', 'Event not found');
      return {
        reference: booking.reference,
        amountCents: booking.amountCents,
        startsAt: event.startsAt,
        ...calculateRefund({
          amountCents: booking.amountCents,
          startsAt: event.startsAt,
          now: now(),
        }),
      };
    },

    async cancel(actorId, reference) {
      const booking = await getOwnBooking(requireActor(actorId), reference);
      const currentTime = now();
      if (booking.status === 'pending') {
        const cancelled = await repository.cancelPendingBooking(
          booking.reference,
          currentTime.toISOString(),
        );
        if (!cancelled) {
          const latest = await repository.findBookingByReference(booking.reference);
          bookingExpired(latest ?? booking);
          throw new DomainError('INVALID_TRANSITION', 'This booking is no longer cancellable');
        }
        await onSeatsFreed(cancelled.tierId);
        return toPublicBooking(cancelled);
      }

      assertTransition(booking.status, 'cancelled');
      if (booking.status !== 'paid') {
        throw new DomainError('INVALID_STATE', 'Only pending or paid bookings can be cancelled');
      }
      const event = await repository.findEvent(booking.eventId);
      if (!event) throw new DomainError('NOT_FOUND', 'Event not found');
      const { refundAmountCents } = calculateRefund({
        amountCents: booking.amountCents,
        startsAt: event.startsAt,
        now: currentTime,
      });
      return startOrResumeRefund(booking, refundAmountCents);
    },

    async recoverPendingRefunds() {
      const pending = await repository.listPendingRefunds();
      let completed = 0;
      for (const { booking, refund } of pending) {
        const result = await finishRefund({ booking, refund });
        if (result) completed += 1;
      }
      return completed;
    },
  };
}
