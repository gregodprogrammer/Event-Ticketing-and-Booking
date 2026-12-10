// Build 10: read-only booking dashboards for attendees, organizers and admins.
//
// The only writes in the ticketing system still live in bookingService.js and
// waitlistService.js. This service never changes a booking, a seat, a refund or
// a ticket, which is what keeps Build 9's check-in path untouched.

import {
  ADMIN_FILTERS,
  ATTENDEE_FILTERS,
  ORGANIZER_EVENT_FILTERS,
  ORGANIZER_FILTERS,
  parseBookingQuery,
} from '../domain/bookingQuery.js';
import { DomainError } from '../domain/errors.js';
import { requireText } from '../domain/validation.js';
import { requireActor } from './eventService.js';

// None of these fields are internal: no booking row id, no charge id, no
// operation flag, no signing material. Optional timestamps that have not
// happened yet are left out instead of being returned as null.
function withoutEmpty(record) {
  return Object.fromEntries(
    Object.entries(record).filter(([, value]) => value !== null && value !== undefined),
  );
}

function toBookingSummary(row, { includeAttendee = false } = {}) {
  const summary = withoutEmpty({
    reference: row.reference,
    status: row.status,
    quantity: row.quantity,
    amountCents: row.amountCents,
    createdAt: row.createdAt,
    paidAt: row.paidAt,
    cancelledAt: row.cancelledAt,
    expiredAt: row.expiredAt,
    checkedInAt: row.checkedInAt,
    eventId: row.eventId,
    eventTitle: row.eventTitle,
    eventStartsAt: row.eventStartsAt,
    tierId: row.tierId,
    tierName: row.tierName,
  });

  // Event administration legitimately needs to know who holds a ticket.
  // Attendees never see this about each other.
  if (includeAttendee) {
    summary.attendeeName = row.attendeeName ?? null;
    summary.attendeeEmail = row.attendeeEmail ?? null;
  }
  return summary;
}

function toPage(rows, query, options = {}) {
  // The repository was asked for pageSize + 1 rows.
  const hasMore = rows.length > query.pageSize;
  return {
    bookings: rows.slice(0, query.pageSize).map((row) => toBookingSummary(row, options)),
    page: query.page,
    pageSize: query.pageSize,
    hasMore,
  };
}

export function createBookingQueryService({ repository } = {}) {
  async function requireOwnEvent(organizerId, eventId) {
    const event = await repository.findEvent(eventId);
    if (!event) throw new DomainError('NOT_FOUND', 'Event not found');
    if (event.organizerId !== organizerId) {
      throw new DomainError(
        'FORBIDDEN',
        'Only the organizer of this event can see its bookings',
      );
    }
    return event;
  }

  return {
    // GET /api/bookings — always scoped to the authenticated attendee.
    async listOwnBookings(actorId, rawQuery) {
      const userId = requireActor(actorId);
      const query = parseBookingQuery(rawQuery, { allowed: ATTENDEE_FILTERS });
      return toPage(await repository.listBookingsForUser(userId, query), query);
    },

    // GET /api/organizer/bookings — scoped by events.organizer_id.
    async listOrganizerBookings(actorId, rawQuery) {
      const organizerId = requireActor(actorId);
      const query = parseBookingQuery(rawQuery, { allowed: ORGANIZER_FILTERS });
      const rows = await repository.listBookingsForOrganizer(organizerId, query);
      return toPage(rows, query, { includeAttendee: true });
    },

    // GET /api/organizer/events/:eventId/bookings
    async listOrganizerEventBookings(actorId, eventId, rawQuery) {
      const organizerId = requireActor(actorId);
      const id = requireText(eventId, 'eventId');
      // 404 for an unknown event, 403 for somebody else's event.
      await requireOwnEvent(organizerId, id);
      const query = parseBookingQuery(rawQuery, { allowed: ORGANIZER_EVENT_FILTERS });
      // The repository repeats the ownership condition in SQL as defence in depth.
      const rows = await repository.listBookingsForOrganizerEvent(organizerId, id, query);
      return toPage(rows, query, { includeAttendee: true });
    },

    // GET /api/admin/bookings — every booking, with admin-only filters.
    async listPlatformBookings(actorId, rawQuery) {
      requireActor(actorId);
      const query = parseBookingQuery(rawQuery, { allowed: ADMIN_FILTERS });
      const rows = await repository.listBookingsForAdmin(query);
      return toPage(rows, query, { includeAttendee: true });
    },
  };
}
