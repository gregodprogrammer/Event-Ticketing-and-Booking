// Build 4: a repository that keeps everything in memory.
// It only reads and writes. Every rule lives in the services.
// Build 5 adds src/repositories/sqlite.js with the same async methods. The
// server uses SQLite; this one stays for fast tests and comparison.
//
// Records are copied in and out, so a caller can never change stored data by
// editing an object it was handed. That is how a real database behaves too.

import { DomainError } from '../domain/errors.js';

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
    async findBookingByReference(reference) {
      return copy(bookings.get(reference));
    },
    async updateBooking(booking) {
      bookings.set(booking.reference, copy(booking));
      return copy(booking);
    },

    close() {},
  };
}
