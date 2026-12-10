// Build 4: a repository that keeps everything in memory.
// It only reads and writes. Every rule lives in the services.
// Build 5 adds src/repositories/sqlite.js with the same async methods. The
// server uses SQLite; this one stays for fast tests and comparison.
//
// Records are copied in and out, so a caller can never change stored data by
// editing an object it was handed. That is how a real database behaves too.

import { matchesBookingFilters, sortBookingRows } from '../domain/bookingQuery.js';
import { DomainError } from '../domain/errors.js';
import { newId } from '../domain/ids.js';

const USER_STATUSES = new Set(['active', 'pending', 'disabled']);

const copy = (record) => (record === undefined ? undefined : structuredClone(record));

function requireUserStatus(status) {
  if (!USER_STATUSES.has(status)) {
    throw new DomainError('VALIDATION', 'status must be active, pending, or disabled');
  }
}

function requireTimestamp(value, field) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new DomainError('VALIDATION', `${field} must be a valid timestamp`);
  }
  return date.toISOString();
}

function requireRecord(value, field) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new DomainError('VALIDATION', `${field} must be an object`);
  }
  return value;
}

function requireNonEmptyString(value, field) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new DomainError('VALIDATION', `${field} is required`);
  }
  return value;
}

function requireTimestampInput(value, field) {
  if (
    !(value instanceof Date) &&
    (typeof value !== 'string' || value.trim() === '')
  ) {
    throw new DomainError('VALIDATION', `${field} must be a valid timestamp`);
  }
  return requireTimestamp(value, field);
}

function validateStaffWithInvitationInput(input) {
  const { staff, invitation } = requireRecord(input, 'input');
  requireRecord(staff, 'staff');
  requireRecord(invitation, 'invitation');

  const validatedStaff = {
    id: requireNonEmptyString(staff.id, 'staff.id'),
    name: requireNonEmptyString(staff.name, 'staff.name'),
    email: requireNonEmptyString(staff.email, 'staff.email'),
    createdByOrganizerId: requireNonEmptyString(
      staff.createdByOrganizerId,
      'staff.createdByOrganizerId',
    ),
  };
  if (
    staff.passwordHash !== null ||
    staff.role !== 'staff' ||
    staff.status !== 'pending'
  ) {
    throw new DomainError(
      'VALIDATION',
      'staff must have a null passwordHash, role staff, and pending status',
    );
  }

  const validatedInvitation = {
    id: requireNonEmptyString(invitation.id, 'invitation.id'),
    tokenHash: requireNonEmptyString(invitation.tokenHash, 'invitation.tokenHash'),
    expiresAt: requireTimestampInput(invitation.expiresAt, 'invitation.expiresAt'),
    createdAt: requireTimestampInput(invitation.createdAt, 'invitation.createdAt'),
  };

  return { staff: validatedStaff, invitation: validatedInvitation };
}

function toStaffSummary(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    status: user.status,
    createdAt: user.createdAt,
  };
}

export function createMemoryRepository() {
  const users = new Map(); // userId -> user; null passwordHash marks a placeholder
  const events = new Map(); // eventId -> event
  const tiers = new Map(); // tierId -> tier
  const bookings = new Map(); // reference -> booking  (O(1) lookup by reference)
  const refunds = new Map(); // booking reference -> refund
  const waitlistEntries = new Map(); // entry id -> entry
  const waitlistOffers = new Map(); // offer id -> offer
  const staffInvitations = new Map(); // tokenHash -> invitation
  const staffAssignments = new Map(); // JSON([staffUserId, eventId]) -> assignment

  function ensureUser(id) {
    if (!users.has(id)) {
      users.set(id, {
        id,
        name: null,
        email: null,
        passwordHash: null,
        role: null,
        createdByOrganizerId: null,
        status: 'active',
        createdAt: new Date().toISOString(),
      });
    }
  }

  // Build 10: the same enriched booking rows SQLite builds with its joins.
  function bookingListRows() {
    return [...bookings.values()].map((booking) => {
      const event = events.get(booking.eventId);
      const tier = tiers.get(booking.tierId);
      const attendee = users.get(booking.userId);
      return {
        reference: booking.reference,
        status: booking.status,
        quantity: booking.quantity,
        amountCents: booking.amountCents,
        createdAt: booking.createdAt,
        paidAt: booking.paidAt ?? null,
        cancelledAt: booking.cancelledAt ?? null,
        expiredAt: booking.expiredAt ?? null,
        checkedInAt: booking.checkedInAt ?? null,
        eventId: booking.eventId,
        eventTitle: event?.title ?? null,
        eventStartsAt: event?.startsAt ?? null,
        organizerId: event?.organizerId ?? null,
        tierId: booking.tierId,
        tierName: tier?.name ?? null,
        attendeeId: booking.userId,
        attendeeName: attendee?.name ?? null,
        attendeeEmail: attendee?.email ?? null,
      };
    });
  }

  function listBookings(scope, query) {
    const rows = bookingListRows().filter((row) => {
      if (scope.userId !== undefined && row.attendeeId !== scope.userId) return false;
      if (scope.organizerId !== undefined && row.organizerId !== scope.organizerId) return false;
      if (scope.eventId !== undefined && row.eventId !== scope.eventId) return false;
      return matchesBookingFilters(row, query.filters);
    });
    return sortBookingRows(rows, query.sort, query.order)
      .slice(query.offset, query.offset + query.limit)
      .map(copy);
  }

  return {
    async createUser(user) {
      const status = user.status ?? 'active';
      requireUserStatus(status);
      const createdByOrganizerId =
        user.role === 'staff' ? user.createdByOrganizerId ?? null : null;
      if (createdByOrganizerId !== null && !users.has(createdByOrganizerId)) {
        throw new DomainError('INVALID_REFERENCE', 'Creating Organizer does not exist');
      }
      if (users.has(user.id)) {
        throw new DomainError('USER_ID_TAKEN', 'User ID is already registered');
      }
      if (
        user.email != null &&
        [...users.values()].some((existing) => existing.email === user.email)
      ) {
        throw new DomainError('EMAIL_TAKEN', 'Email is already registered');
      }
      const saved = {
        id: user.id,
        name: user.name ?? null,
        email: user.email ?? null,
        passwordHash: user.passwordHash ?? null,
        role: user.role ?? null,
        createdByOrganizerId,
        status,
        createdAt: user.createdAt ?? new Date().toISOString(),
      };
      users.set(saved.id, copy(saved));
      return copy(saved);
    },
    async createStaffWithInvitation(input) {
      const { staff, invitation } = validateStaffWithInvitationInput(input);
      const organizer = users.get(staff.createdByOrganizerId);
      if (!organizer || organizer.role !== 'organizer') {
        throw new DomainError('INVALID_REFERENCE', 'Creating Organizer does not exist');
      }
      if (users.has(staff.id)) {
        throw new DomainError('USER_ID_TAKEN', 'User ID is already registered');
      }
      if ([...users.values()].some((user) => user.email === staff.email)) {
        throw new DomainError('EMAIL_TAKEN', 'Email is already registered');
      }
      if (staffInvitations.has(invitation.tokenHash)) {
        throw new DomainError('INVITATION_TOKEN_TAKEN', 'Invitation token hash is already in use');
      }
      if ([...staffInvitations.values()].some((record) => record.id === invitation.id)) {
        throw new DomainError('INVITATION_ID_TAKEN', 'Invitation ID is already in use');
      }

      const savedStaff = {
        ...staff,
        passwordHash: null,
        role: 'staff',
        status: 'pending',
        createdAt: new Date().toISOString(),
      };
      const savedInvitation = {
        id: invitation.id,
        staffUserId: staff.id,
        tokenHash: invitation.tokenHash,
        expiresAt: invitation.expiresAt,
        usedAt: null,
        createdAt: invitation.createdAt,
      };
      const result = {
        staff: toStaffSummary(savedStaff),
        invitation: {
          id: savedInvitation.id,
          staffUserId: savedInvitation.staffUserId,
          expiresAt: savedInvitation.expiresAt,
          usedAt: savedInvitation.usedAt,
          createdAt: savedInvitation.createdAt,
        },
      };

      for (const [tokenHash, existing] of staffInvitations) {
        if (existing.staffUserId === staff.id && existing.usedAt === null) {
          staffInvitations.delete(tokenHash);
        }
      }
      users.set(staff.id, copy(savedStaff));
      staffInvitations.set(invitation.tokenHash, copy(savedInvitation));
      return copy(result);
    },
    async listStaffByCreator(organizerId) {
      return [...users.values()]
        .filter(
          (user) => user.role === 'staff' && user.createdByOrganizerId === organizerId,
        )
        .map(toStaffSummary);
    },
    async updateUserStatus(userId, status) {
      requireUserStatus(status);
      const user = users.get(userId);
      if (!user) return undefined;
      const updated = { ...user, status };
      users.set(userId, updated);
      return copy(updated);
    },
    async findUserByEmail(email) {
      if (email == null) return undefined;
      const user = [...users.values()].find((candidate) => candidate.email === email);
      return copy(user);
    },
    async findUserById(id) {
      return copy(users.get(id));
    },

    async createStaffInvitation({ id, staffUserId, tokenHash, expiresAt, createdAt }) {
      const user = users.get(staffUserId);
      if (!user) {
        throw new DomainError('INVALID_REFERENCE', 'Staff account does not exist');
      }
      if (staffInvitations.has(tokenHash)) {
        throw new DomainError('INVITATION_TOKEN_TAKEN', 'Invitation token hash is already in use');
      }
      if ([...staffInvitations.values()].some((invitation) => invitation.id === id)) {
        throw new DomainError('INVITATION_ID_TAKEN', 'Invitation ID is already in use');
      }

      for (const [hash, invitation] of staffInvitations) {
        if (invitation.staffUserId === staffUserId && invitation.usedAt === null) {
          staffInvitations.delete(hash);
        }
      }

      const invitation = {
        id,
        staffUserId,
        tokenHash,
        expiresAt,
        usedAt: null,
        createdAt: createdAt ?? new Date().toISOString(),
      };
      staffInvitations.set(tokenHash, copy(invitation));
      return copy(invitation);
    },
    async findStaffInvitationByTokenHash(tokenHash) {
      return copy(staffInvitations.get(tokenHash));
    },
    async invalidateOutstandingStaffInvitations(staffUserId) {
      let invalidated = 0;
      for (const [tokenHash, invitation] of staffInvitations) {
        if (invitation.staffUserId === staffUserId && invitation.usedAt === null) {
          staffInvitations.delete(tokenHash);
          invalidated += 1;
        }
      }
      return invalidated;
    },
    async activateStaffFromInvitation({ tokenHash, passwordHash, now }) {
      const activatedAt = requireTimestamp(now ?? new Date(), 'now');
      const invitation = staffInvitations.get(tokenHash);
      if (
        !invitation ||
        invitation.usedAt !== null ||
        Number.isNaN(Date.parse(invitation.expiresAt)) ||
        Date.parse(invitation.expiresAt) <= Date.parse(activatedAt)
      ) {
        return undefined;
      }

      const user = users.get(invitation.staffUserId);
      if (!user || user.role !== 'staff' || user.status !== 'pending') {
        return undefined;
      }

      const activatedUser = {
        ...user,
        passwordHash,
        status: 'active',
      };
      users.set(user.id, activatedUser);
      staffInvitations.set(tokenHash, {
        ...invitation,
        usedAt: activatedAt,
      });
      return copy(activatedUser);
    },

    async assignStaffToEvent({ staffUserId, eventId, assignedAt }) {
      const staff = users.get(staffUserId);
      if (!staff || staff.role !== 'staff') {
        throw new DomainError('INVALID_REFERENCE', 'A Staff account is required');
      }
      if (!events.has(eventId)) {
        throw new DomainError('INVALID_REFERENCE', 'Event does not exist');
      }
      const key = JSON.stringify([staffUserId, eventId]);
      if (staffAssignments.has(key)) {
        throw new DomainError('ASSIGNMENT_EXISTS', 'Staff member is already assigned to this event');
      }
      const assignment = {
        staffUserId,
        eventId,
        assignedAt: assignedAt ?? new Date().toISOString(),
      };
      staffAssignments.set(key, copy(assignment));
      return copy(assignment);
    },
    async removeStaffFromEvent(staffUserId, eventId) {
      return staffAssignments.delete(JSON.stringify([staffUserId, eventId]));
    },
    async isStaffAssignedToEvent(staffUserId, eventId) {
      return staffAssignments.has(JSON.stringify([staffUserId, eventId]));
    },
    async listEventsForStaff(staffUserId) {
      const assignedEventIds = new Set(
        [...staffAssignments.values()]
          .filter((assignment) => assignment.staffUserId === staffUserId)
          .map((assignment) => assignment.eventId),
      );
      return [...events.values()].filter((event) => assignedEventIds.has(event.id)).map(copy);
    },
    async listStaffForEvent(eventId) {
      const assignedStaffIds = new Set(
        [...staffAssignments.values()]
          .filter((assignment) => assignment.eventId === eventId)
          .map((assignment) => assignment.staffUserId),
      );
      return [...users.values()]
        .filter(
          (user) =>
            user.role === 'staff' &&
            assignedStaffIds.has(user.id),
        )
        .map(toStaffSummary);
    },

    async insertEvent(event) {
      ensureUser(event.organizerId);
      events.set(event.id, copy(event));
      return copy(event);
    },
    async findEvent(id) {
      return copy(events.get(id));
    },
    async updateEvent(event) {
      events.set(event.id, copy(event));
      return copy(event);
    },
    async listEvents() {
      return [...events.values()].map(copy);
    },

    async insertTier(tier) {
      tiers.set(tier.id, copy(tier));
      return copy(tier);
    },
    async findTier(id) {
      return copy(tiers.get(id));
    },
    async updateTier(tier) {
      tiers.set(tier.id, copy(tier));
      return copy(tier);
    },
    async listTiersForEvent(eventId) {
      return [...tiers.values()].filter((tier) => tier.eventId === eventId).map(copy);
    },

    // The same contract as sqlite.js: check and take the seats in one step.
    // There is no `await` between the check and the change, and JavaScript
    // runs one piece of code at a time, so no other request can get in between.
    async reserveSeats(tierId, quantity) {
      const tier = tiers.get(tierId);
      if (!tier || tier.sold + quantity > tier.capacity) return false;
      tier.sold += quantity;
      return true;
    },
    async releaseSeats(tierId, quantity) {
      const tier = tiers.get(tierId);
      if (!tier || tier.sold < quantity) return false;
      tier.sold -= quantity;
      return true;
    },

    async insertBooking(booking) {
      ensureUser(booking.userId);
      bookings.set(booking.reference, copy(booking));
      return copy(booking);
    },
    async insertBookingWithReservation(booking) {
      const tier = tiers.get(booking.tierId);
      if (!tier || tier.sold + booking.quantity > tier.capacity) return undefined;
      if (bookings.has(booking.reference)) {
        throw new DomainError('REFERENCE_TAKEN', 'Booking reference is already in use');
      }
      ensureUser(booking.userId);
      tier.sold += booking.quantity;
      bookings.set(booking.reference, copy(booking));
      return copy(booking);
    },
    async findBookingByReference(reference) {
      return copy(bookings.get(reference));
    },
    // Build 10 dashboard reads, with the same contract as sqlite.js.
    async listBookingsForUser(userId, query) {
      return listBookings({ userId }, query);
    },
    async listBookingsForOrganizer(organizerId, query) {
      return listBookings({ organizerId }, query);
    },
    async listBookingsForOrganizerEvent(organizerId, eventId, query) {
      return listBookings({ organizerId, eventId }, query);
    },
    async listBookingsForAdmin(query) {
      return listBookings({}, query);
    },
    async checkInBooking(reference, eventId, staffUserId, checkedInAt) {
      const booking = bookings.get(reference);
      if (
        !booking ||
        booking.eventId !== eventId ||
        booking.status !== 'paid'
      ) {
        return { updated: false };
      }
      bookings.set(reference, {
        ...booking,
        status: 'checked_in',
        checkedInAt,
        checkedInBy: staffUserId,
      });
      return { updated: true };
    },
    async updateBooking(booking) {
      bookings.set(booking.reference, copy(booking));
      return copy(booking);
    },
    async claimPayment(reference) {
      const booking = bookings.get(reference);
      if (!booking || booking.status !== 'pending' || booking.operation || booking.expiredAt) return false;
      bookings.set(reference, { ...booking, operation: 'paying' });
      return true;
    },
    async completePayment(reference, chargeId, paidAt) {
      const booking = bookings.get(reference);
      if (!booking || booking.status !== 'pending' || booking.operation !== 'paying') return false;
      bookings.set(reference, { ...booking, status: 'paid', chargeId, paidAt, operation: null });
      return true;
    },
    async releasePaymentClaim(reference) {
      const booking = bookings.get(reference);
      if (!booking || booking.status !== 'pending' || booking.operation !== 'paying') return false;
      bookings.set(reference, { ...booking, operation: null });
      return true;
    },
    async cancelPendingBooking(reference, cancelledAt, expiredAt = null) {
      const booking = bookings.get(reference);
      if (!booking || booking.status !== 'pending' || booking.operation) return undefined;
      const tier = tiers.get(booking.tierId);
      if (!tier || tier.sold < booking.quantity) {
        throw new Error('Booking inventory is inconsistent');
      }
      tier.sold -= booking.quantity;
      const updated = {
        ...booking,
        status: 'cancelled',
        cancelledAt,
        ...(expiredAt ? { expiredAt } : {}),
      };
      bookings.set(reference, updated);
      return copy(updated);
    },
    async beginRefundCancellation(reference, refund) {
      const booking = bookings.get(reference);
      if (!booking || booking.status !== 'paid') return undefined;
      if (booking.operation === 'refunding') return copy(refunds.get(reference));
      if (booking.operation) return undefined;

      const record = {
        id: refund.id,
        bookingReference: reference,
        amountCents: refund.amountCents,
        status: refund.status ?? 'pending',
        idempotencyKey: refund.idempotencyKey,
        gatewayReference: null,
        createdAt: refund.createdAt,
        completedAt: null,
      };
      bookings.set(reference, { ...booking, operation: 'refunding' });
      refunds.set(reference, copy(record));
      return copy(record);
    },
    async findRefundByBookingReference(reference) {
      return copy(refunds.get(reference));
    },
    async listPendingRefunds() {
      return [...refunds.values()]
        .filter((refund) => refund.status === 'pending')
        .map((refund) => ({ booking: copy(bookings.get(refund.bookingReference)), refund: copy(refund) }));
    },
    async completeRefundCancellation(reference, gatewayReference, completedAt) {
      const booking = bookings.get(reference);
      const refund = refunds.get(reference);
      if (
        !booking ||
        !refund ||
        booking.status !== 'paid' ||
        booking.operation !== 'refunding' ||
        refund.status !== 'pending'
      ) {
        return undefined;
      }
      const tier = tiers.get(booking.tierId);
      if (!tier || tier.sold < booking.quantity) {
        throw new Error('Booking inventory is inconsistent');
      }
      tier.sold -= booking.quantity;
      const updatedBooking = {
        ...booking,
        status: refund.amountCents > 0 ? 'refunded' : 'cancelled',
        cancelledAt: completedAt,
        operation: null,
      };
      const updatedRefund = {
        ...refund,
        status: 'succeeded',
        gatewayReference: gatewayReference ?? null,
        completedAt,
      };
      bookings.set(reference, updatedBooking);
      refunds.set(reference, updatedRefund);
      return { booking: copy(updatedBooking), refund: copy(updatedRefund) };
    },
    async addWaitlistEntry(entry) {
      const tier = tiers.get(entry.tierId);
      if (!tier) throw new DomainError('NOT_FOUND', 'Ticket tier not found');
      if (tier.sold < tier.capacity) {
        throw new DomainError('NOT_SOLD_OUT', 'This ticket tier is not sold out');
      }
      const duplicate = [...waitlistEntries.values()].some(
        (existing) =>
          existing.attendeeId === entry.attendeeId &&
          existing.tierId === entry.tierId &&
          ['waiting', 'offered'].includes(existing.status),
      );
      if (duplicate) throw new DomainError('ALREADY_ON_WAITLIST', 'You are already on this waitlist');
      const saved = { id: newId(), ...copy(entry), status: 'waiting' };
      waitlistEntries.set(saved.id, saved);
      const position = [...waitlistEntries.values()].filter(
        (candidate) =>
          candidate.tierId === entry.tierId &&
          ['waiting', 'offered'].includes(candidate.status),
      ).length;
      return { ...copy(saved), position };
    },
    async listWaitingEntries(tierId) {
      return [...waitlistEntries.values()]
        .filter((entry) => entry.tierId === tierId && entry.status === 'waiting')
        .map(copy);
    },
    async createWaitlistOffer({ id, waitlistEntryId, expiresAt, createdAt }) {
      const entry = waitlistEntries.get(waitlistEntryId);
      const tier = entry && tiers.get(entry.tierId);
      if (
        !entry ||
        entry.status !== 'waiting' ||
        !tier ||
        [...waitlistOffers.values()].some(
          (offer) => offer.tierId === entry.tierId && offer.status === 'offered',
        ) ||
        tier.sold + entry.quantity > tier.capacity
      ) {
        return undefined;
      }
      const offer = {
        id,
        waitlistEntryId,
        tierId: entry.tierId,
        quantity: entry.quantity,
        status: 'offered',
        createdAt,
        expiresAt,
        acceptedAt: null,
        expiredAt: null,
      };
      tier.sold += entry.quantity;
      waitlistEntries.set(entry.id, { ...entry, status: 'offered' });
      waitlistOffers.set(id, offer);
      return { ...copy(offer), attendeeId: entry.attendeeId, eventId: entry.eventId };
    },
    async findWaitlistOfferById(id) {
      const offer = waitlistOffers.get(id);
      const entry = offer && waitlistEntries.get(offer.waitlistEntryId);
      return offer && entry ? { ...copy(offer), attendeeId: entry.attendeeId, eventId: entry.eventId } : undefined;
    },
    async listWaitlistOffersForAttendee(attendeeId) {
      return [...waitlistOffers.values()]
        .filter((offer) => {
          const entry = waitlistEntries.get(offer.waitlistEntryId);
          return entry?.attendeeId === attendeeId && offer.status === 'offered';
        })
        .map((offer) => {
          const entry = waitlistEntries.get(offer.waitlistEntryId);
          return { ...copy(offer), attendeeId: entry.attendeeId, eventId: entry.eventId };
        });
    },
    async listExpiredWaitlistOffers(now) {
      const nowMs = Date.parse(now);
      return [...waitlistOffers.values()]
        .filter((offer) => offer.status === 'offered' && Date.parse(offer.expiresAt) <= nowMs)
        .map((offer) => {
          const entry = waitlistEntries.get(offer.waitlistEntryId);
          return { ...copy(offer), attendeeId: entry.attendeeId, eventId: entry.eventId };
        });
    },
    async expireWaitlistOffer(id, now) {
      const offer = waitlistOffers.get(id);
      if (
        !offer ||
        offer.status !== 'offered' ||
        Date.parse(offer.expiresAt) > Date.parse(now)
      ) {
        return undefined;
      }
      const tier = tiers.get(offer.tierId);
      const entry = waitlistEntries.get(offer.waitlistEntryId);
      if (!tier || tier.sold < offer.quantity || !entry) {
        throw new Error('Waitlist offer inventory is inconsistent');
      }
      tier.sold -= offer.quantity;
      const expiredOffer = { ...offer, status: 'expired', expiredAt: now };
      waitlistOffers.set(id, expiredOffer);
      waitlistEntries.set(entry.id, { ...entry, status: 'expired' });
      return { ...copy(expiredOffer), attendeeId: entry.attendeeId, eventId: entry.eventId };
    },
    async acceptWaitlistOffer({ offerId, attendeeId, booking, now }) {
      const offer = waitlistOffers.get(offerId);
      const entry = offer && waitlistEntries.get(offer.waitlistEntryId);
      const tier = offer && tiers.get(offer.tierId);
      const event = entry && events.get(entry.eventId);
      if (
        !offer ||
        !entry ||
        offer.status !== 'offered' ||
        entry.status !== 'offered' ||
        entry.attendeeId !== attendeeId ||
        entry.tierId !== offer.tierId ||
        entry.quantity !== offer.quantity ||
        Date.parse(offer.expiresAt) <= Date.parse(now) ||
        booking.userId !== attendeeId ||
        booking.tierId !== offer.tierId ||
        booking.quantity !== offer.quantity ||
        booking.eventId !== entry.eventId ||
        booking.status !== 'pending' ||
        bookings.has(booking.reference) ||
        !tier ||
        tier.eventId !== entry.eventId ||
        tier.sold < offer.quantity ||
        !event ||
        event.status !== 'published'
      ) {
        return undefined;
      }
      const acceptedOffer = { ...offer, status: 'accepted', acceptedAt: now };
      waitlistOffers.set(offerId, acceptedOffer);
      waitlistEntries.set(entry.id, { ...entry, status: 'accepted' });
      ensureUser(attendeeId);
      bookings.set(booking.reference, copy(booking));
      return copy(booking);
    },
    async listWaitlistTierIdsWithWaiting() {
      return [...new Set(
        [...waitlistEntries.values()]
          .filter((entry) => entry.status === 'waiting')
          .map((entry) => entry.tierId),
      )];
    },
    async listExpiredPendingBookings(cutoff) {
      const cutoffMs = Date.parse(cutoff);
      return [...bookings.values()]
        .filter(
          (booking) =>
            booking.status === 'pending' &&
            !booking.operation &&
            Date.parse(booking.createdAt) < cutoffMs,
        )
        .map(copy);
    },

    close() {},
  };
}
