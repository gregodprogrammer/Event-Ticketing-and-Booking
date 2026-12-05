// Build 5: the same repository as memory.js, stored in SQLite.
// It only reads and writes. Every rule lives in the services (and the
// constraints in src/db/schema.sql).
//
// Every query uses ? placeholders, so a value can never be read as SQL.
// The statements are prepared once, when the repository is created.

import { DomainError } from '../domain/errors.js';
import { openDatabase } from '../db/connection.js';

const USER_STATUSES = new Set(['active', 'pending', 'disabled']);

// Rows use snake_case columns; the rest of the app uses camelCase objects.
// Empty optional columns (NULL) are left out, the same as in memory.js.
function withoutNulls(record) {
  return Object.fromEntries(Object.entries(record).filter(([, value]) => value !== null));
}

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

function isConstraint(error, column, ...codes) {
  return codes.includes(error.errcode) && error.message.includes(column);
}

const toUser = (row) =>
  row && {
    id: row.id,
    name: row.name,
    email: row.email,
    passwordHash: row.password_hash,
    role: row.role,
    createdByOrganizerId: row.created_by_organizer_id,
    status: row.status,
    createdAt: row.created_at,
  };

const toStaffSummary = (row) =>
  row && {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    status: row.status,
    createdAt: row.created_at,
  };

const toStaffInvitation = (row) =>
  row && {
    id: row.id,
    staffUserId: row.staff_user_id,
    tokenHash: row.token_hash,
    expiresAt: row.expires_at,
    usedAt: row.used_at,
    createdAt: row.created_at,
  };

const toStaffInvitationSummary = (row) =>
  row && {
    id: row.id,
    staffUserId: row.staff_user_id,
    expiresAt: row.expires_at,
    usedAt: row.used_at,
    createdAt: row.created_at,
  };

const toStaffAssignment = (row) =>
  row && {
    staffUserId: row.staff_user_id,
    eventId: row.event_id,
    assignedAt: row.assigned_at,
  };

const toEvent = (row) =>
  row && {
    id: row.id,
    organizerId: row.organizer_id,
    title: row.title,
    city: row.city,
    venue: row.venue,
    startsAt: row.starts_at,
    status: row.status,
  };

const toTier = (row) =>
  row && {
    id: row.id,
    eventId: row.event_id,
    name: row.name,
    priceCents: row.price_cents,
    capacity: row.capacity,
    sold: row.sold,
  };

const toBooking = (row) =>
  row &&
  withoutNulls({
    id: row.id,
    reference: row.reference,
    userId: row.user_id,
    eventId: row.event_id,
    tierId: row.tier_id,
    quantity: row.quantity,
    amountCents: row.amount_cents,
    status: row.status,
    chargeId: row.charge_id,
    createdAt: row.created_at,
    paidAt: row.paid_at,
    cancelledAt: row.cancelled_at,
  });

export function createSqliteRepository({ path, db = openDatabase(path) } = {}) {
  const sql = {
    insertUser: db.prepare(
      `INSERT INTO users
        (id, name, email, password_hash, role, created_by_organizer_id, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')))`
    ),
    findUserByEmail: db.prepare('SELECT * FROM users WHERE email = ?'),
    findUserById: db.prepare('SELECT * FROM users WHERE id = ?'),
    listStaffByCreator: db.prepare(
      `SELECT id, name, email, role, status, created_at
       FROM users
       WHERE role = 'staff' AND created_by_organizer_id = ?
       ORDER BY rowid`,
    ),
    updateUserStatus: db.prepare('UPDATE users SET status = ? WHERE id = ?'),
    ensureUser: db.prepare('INSERT OR IGNORE INTO users (id) VALUES (?)'),

    deleteUnusedInvitationsForStaff: db.prepare(
      'DELETE FROM staff_invitations WHERE staff_user_id = ? AND used_at IS NULL',
    ),
    insertStaffInvitation: db.prepare(
      `INSERT INTO staff_invitations (id, staff_user_id, token_hash, expires_at, created_at)
       VALUES (?, ?, ?, ?, COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')))`,
    ),
    findStaffInvitationByTokenHash: db.prepare(
      'SELECT * FROM staff_invitations WHERE token_hash = ?',
    ),
    markStaffInvitationUsed: db.prepare(
      `UPDATE staff_invitations SET used_at = ?
       WHERE token_hash = ? AND staff_user_id = ? AND used_at IS NULL`,
    ),
    activatePendingStaff: db.prepare(
      `UPDATE users SET password_hash = ?, status = 'active'
       WHERE id = ? AND role = 'staff' AND status = 'pending'`,
    ),

    insertStaffAssignment: db.prepare(
      `INSERT INTO event_staff_assignments (staff_user_id, event_id, assigned_at)
       VALUES (?, ?, COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')))`,
    ),
    findStaffAssignment: db.prepare(
      'SELECT * FROM event_staff_assignments WHERE staff_user_id = ? AND event_id = ?',
    ),
    removeStaffAssignment: db.prepare(
      'DELETE FROM event_staff_assignments WHERE staff_user_id = ? AND event_id = ?',
    ),
    isStaffAssignedToEvent: db.prepare(
      'SELECT 1 FROM event_staff_assignments WHERE staff_user_id = ? AND event_id = ?',
    ),
    listEventsForStaff: db.prepare(
      `SELECT events.*
       FROM events
       JOIN event_staff_assignments ON event_staff_assignments.event_id = events.id
       WHERE event_staff_assignments.staff_user_id = ?
       ORDER BY events.rowid`,
    ),
    listStaffForEvent: db.prepare(
      `SELECT users.id, users.name, users.email, users.role, users.status, users.created_at
       FROM users
       JOIN event_staff_assignments ON event_staff_assignments.staff_user_id = users.id
       WHERE event_staff_assignments.event_id = ? AND users.role = 'staff'
       ORDER BY users.rowid`,
    ),

    insertEvent: db.prepare(
      `INSERT INTO events (id, organizer_id, title, city, venue, starts_at, status)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ),
    findEvent: db.prepare('SELECT * FROM events WHERE id = ?'),
    updateEvent: db.prepare(
      `UPDATE events SET title = ?, city = ?, venue = ?, starts_at = ?, status = ?
       WHERE id = ?`,
    ),
    listEvents: db.prepare('SELECT * FROM events ORDER BY rowid'),

    insertTier: db.prepare(
      `INSERT INTO ticket_tiers (id, event_id, name, price_cents, capacity, sold)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ),
    findTier: db.prepare('SELECT * FROM ticket_tiers WHERE id = ?'),
    updateTier: db.prepare(
      'UPDATE ticket_tiers SET name = ?, price_cents = ?, capacity = ?, sold = ? WHERE id = ?',
    ),
    listTiersForEvent: db.prepare('SELECT * FROM ticket_tiers WHERE event_id = ? ORDER BY rowid'),

    // THE OVERSELLING FIX. Checking for room and taking the seats happen in one
    // statement, so SQLite does both or neither. If two requests race for the
    // last seat, the second one finds `sold + ? <= capacity` is false and
    // changes no row.
    reserveSeats: db.prepare(
      'UPDATE ticket_tiers SET sold = sold + ? WHERE id = ? AND sold + ? <= capacity',
    ),
    releaseSeats: db.prepare('UPDATE ticket_tiers SET sold = sold - ? WHERE id = ? AND sold >= ?'),

    insertBooking: db.prepare(
      `INSERT INTO bookings (id, reference, user_id, event_id, tier_id, quantity, amount_cents,
                             status, charge_id, created_at, paid_at, cancelled_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ),
    findBookingByReference: db.prepare('SELECT * FROM bookings WHERE reference = ?'),
    updateBooking: db.prepare(
      `UPDATE bookings SET status = ?, charge_id = ?, paid_at = ?, cancelled_at = ?
       WHERE reference = ?`,
    ),
  };

  const findEvent = (id) => toEvent(sql.findEvent.get(id));
  const findTier = (id) => toTier(sql.findTier.get(id));
  const findBooking = (reference) => toBooking(sql.findBookingByReference.get(reference));

  return {
    async createUser(user) {
      const status = user.status ?? 'active';
      requireUserStatus(status);
      const createdByOrganizerId =
        user.role === 'staff' ? user.createdByOrganizerId ?? null : null;
      if (createdByOrganizerId !== null && !sql.findUserById.get(createdByOrganizerId)) {
        throw new DomainError('INVALID_REFERENCE', 'Creating Organizer does not exist');
      }
      try {
        sql.insertUser.run(
          user.id,
          user.name ?? null,
          user.email ?? null,
          user.passwordHash ?? null,
          user.role ?? null,
          createdByOrganizerId,
          status,
          user.createdAt ?? null,
        );
      } catch (error) {
        if (error.errcode === 1555 && error.message === 'UNIQUE constraint failed: users.id') {
          throw new DomainError('USER_ID_TAKEN', 'User ID is already registered');
        }
        if (error.errcode === 2067 && error.message === 'UNIQUE constraint failed: users.email') {
          throw new DomainError('EMAIL_TAKEN', 'Email is already registered');
        }
        if (error.errcode === 787) {
          throw new DomainError('INVALID_REFERENCE', 'Creating Organizer does not exist');
        }
        throw error;
      }
      return toUser(sql.findUserById.get(user.id));
    },
    async createStaffWithInvitation(input) {
      const { staff, invitation } = validateStaffWithInvitationInput(input);
      db.exec('BEGIN IMMEDIATE');
      try {
        const organizer = sql.findUserById.get(staff.createdByOrganizerId);
        if (!organizer || organizer.role !== 'organizer') {
          throw new DomainError('INVALID_REFERENCE', 'Creating Organizer does not exist');
        }
        if (sql.findUserById.get(staff.id)) {
          throw new DomainError('USER_ID_TAKEN', 'User ID is already registered');
        }
        if (sql.findUserByEmail.get(staff.email)) {
          throw new DomainError('EMAIL_TAKEN', 'Email is already registered');
        }
        if (sql.findStaffInvitationByTokenHash.get(invitation.tokenHash)) {
          throw new DomainError('INVITATION_TOKEN_TAKEN', 'Invitation token hash is already in use');
        }

        sql.insertUser.run(
          staff.id,
          staff.name,
          staff.email,
          null,
          'staff',
          staff.createdByOrganizerId,
          'pending',
          null,
        );
        sql.deleteUnusedInvitationsForStaff.run(staff.id);
        sql.insertStaffInvitation.run(
          invitation.id,
          staff.id,
          invitation.tokenHash,
          invitation.expiresAt,
          invitation.createdAt,
        );
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        if (error.errcode === 1555 && error.message === 'UNIQUE constraint failed: users.id') {
          throw new DomainError('USER_ID_TAKEN', 'User ID is already registered');
        }
        if (error.errcode === 2067 && error.message === 'UNIQUE constraint failed: users.email') {
          throw new DomainError('EMAIL_TAKEN', 'Email is already registered');
        }
        if (isConstraint(error, 'staff_invitations.token_hash', 2067, 1555)) {
          throw new DomainError('INVITATION_TOKEN_TAKEN', 'Invitation token hash is already in use');
        }
        if (isConstraint(error, 'staff_invitations.id', 1555, 2067)) {
          throw new DomainError('INVITATION_ID_TAKEN', 'Invitation ID is already in use');
        }
        if (error.errcode === 787) {
          throw new DomainError('INVALID_REFERENCE', 'Creating Organizer does not exist');
        }
        throw error;
      }

      return {
        staff: toStaffSummary(sql.findUserById.get(staff.id)),
        invitation: toStaffInvitationSummary(
          sql.findStaffInvitationByTokenHash.get(invitation.tokenHash),
        ),
      };
    },
    async listStaffByCreator(organizerId) {
      return sql.listStaffByCreator.all(organizerId).map(toStaffSummary);
    },
    async updateUserStatus(userId, status) {
      requireUserStatus(status);
      const result = sql.updateUserStatus.run(status, userId);
      return result.changes === 0 ? undefined : toUser(sql.findUserById.get(userId));
    },
    async findUserByEmail(email) {
      return toUser(sql.findUserByEmail.get(email ?? null));
    },
    async findUserById(id) {
      return toUser(sql.findUserById.get(id));
    },

    async createStaffInvitation({ id, staffUserId, tokenHash, expiresAt, createdAt }) {
      db.exec('BEGIN IMMEDIATE');
      try {
        if (!sql.findUserById.get(staffUserId)) {
          throw new DomainError('INVALID_REFERENCE', 'Staff account does not exist');
        }
        if (sql.findStaffInvitationByTokenHash.get(tokenHash)) {
          throw new DomainError('INVITATION_TOKEN_TAKEN', 'Invitation token hash is already in use');
        }
        sql.deleteUnusedInvitationsForStaff.run(staffUserId);
        sql.insertStaffInvitation.run(id, staffUserId, tokenHash, expiresAt, createdAt ?? null);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        if (isConstraint(error, 'staff_invitations.token_hash', 2067, 1555)) {
          throw new DomainError('INVITATION_TOKEN_TAKEN', 'Invitation token hash is already in use');
        }
        if (isConstraint(error, 'staff_invitations.id', 1555, 2067)) {
          throw new DomainError('INVITATION_ID_TAKEN', 'Invitation ID is already in use');
        }
        if (error.errcode === 787) {
          throw new DomainError('INVALID_REFERENCE', 'Staff account does not exist');
        }
        throw error;
      }
      return toStaffInvitation(sql.findStaffInvitationByTokenHash.get(tokenHash));
    },
    async findStaffInvitationByTokenHash(tokenHash) {
      return toStaffInvitation(sql.findStaffInvitationByTokenHash.get(tokenHash));
    },
    async invalidateOutstandingStaffInvitations(staffUserId) {
      return sql.deleteUnusedInvitationsForStaff.run(staffUserId).changes;
    },
    async activateStaffFromInvitation({ tokenHash, passwordHash, now }) {
      const activatedAt = requireTimestamp(now ?? new Date(), 'now');
      db.exec('BEGIN IMMEDIATE');
      try {
        const invitation = sql.findStaffInvitationByTokenHash.get(tokenHash);
        const expiresAt = invitation && Date.parse(invitation.expires_at);
        if (
          !invitation ||
          invitation.used_at !== null ||
          Number.isNaN(expiresAt) ||
          expiresAt <= Date.parse(activatedAt)
        ) {
          db.exec('ROLLBACK');
          return undefined;
        }

        const user = sql.findUserById.get(invitation.staff_user_id);
        if (!user || user.role !== 'staff' || user.status !== 'pending') {
          db.exec('ROLLBACK');
          return undefined;
        }

        const userUpdate = sql.activatePendingStaff.run(passwordHash, user.id);
        if (userUpdate.changes !== 1) {
          db.exec('ROLLBACK');
          return undefined;
        }
        const invitationUpdate = sql.markStaffInvitationUsed.run(
          activatedAt,
          tokenHash,
          invitation.staff_user_id,
        );
        if (invitationUpdate.changes !== 1) {
          db.exec('ROLLBACK');
          return undefined;
        }

        db.exec('COMMIT');
        return toUser(sql.findUserById.get(user.id));
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },

    async assignStaffToEvent({ staffUserId, eventId, assignedAt }) {
      const staff = sql.findUserById.get(staffUserId);
      if (!staff || staff.role !== 'staff') {
        throw new DomainError('INVALID_REFERENCE', 'A Staff account is required');
      }
      if (!sql.findEvent.get(eventId)) {
        throw new DomainError('INVALID_REFERENCE', 'Event does not exist');
      }
      try {
        sql.insertStaffAssignment.run(staffUserId, eventId, assignedAt ?? null);
      } catch (error) {
        if (
          isConstraint(
            error,
            'event_staff_assignments.staff_user_id, event_staff_assignments.event_id',
            1555,
            2067,
          )
        ) {
          throw new DomainError('ASSIGNMENT_EXISTS', 'Staff member is already assigned to this event');
        }
        if (error.errcode === 787) {
          throw new DomainError('INVALID_REFERENCE', 'Staff account or event does not exist');
        }
        throw error;
      }
      return toStaffAssignment(sql.findStaffAssignment.get(staffUserId, eventId));
    },
    async removeStaffFromEvent(staffUserId, eventId) {
      return sql.removeStaffAssignment.run(staffUserId, eventId).changes > 0;
    },
    async isStaffAssignedToEvent(staffUserId, eventId) {
      return Boolean(sql.isStaffAssignedToEvent.get(staffUserId, eventId));
    },
    async listEventsForStaff(staffUserId) {
      return sql.listEventsForStaff.all(staffUserId).map(toEvent);
    },
    async listStaffForEvent(eventId) {
      return sql.listStaffForEvent.all(eventId).map(toStaffSummary);
    },

    async insertEvent(event) {
      sql.ensureUser.run(event.organizerId);
      sql.insertEvent.run(
        event.id,
        event.organizerId,
        event.title,
        event.city,
        event.venue,
        event.startsAt,
        event.status,
      );
      return findEvent(event.id);
    },
    async findEvent(id) {
      return findEvent(id);
    },
    async updateEvent(event) {
      sql.updateEvent.run(event.title, event.city, event.venue, event.startsAt, event.status, event.id);
      return findEvent(event.id);
    },
    async listEvents() {
      return sql.listEvents.all().map(toEvent);
    },

    async insertTier(tier) {
      sql.insertTier.run(tier.id, tier.eventId, tier.name, tier.priceCents, tier.capacity, tier.sold);
      return findTier(tier.id);
    },
    async findTier(id) {
      return findTier(id);
    },
    async updateTier(tier) {
      sql.updateTier.run(tier.name, tier.priceCents, tier.capacity, tier.sold, tier.id);
      return findTier(tier.id);
    },
    async listTiersForEvent(eventId) {
      return sql.listTiersForEvent.all(eventId).map(toTier);
    },

    // true if the seats were taken, false if there was not enough room.
    async reserveSeats(tierId, quantity) {
      return sql.reserveSeats.run(quantity, tierId, quantity).changes === 1;
    },
    // true if the seats were given back.
    async releaseSeats(tierId, quantity) {
      return sql.releaseSeats.run(quantity, tierId, quantity).changes === 1;
    },

    async insertBooking(booking) {
      sql.ensureUser.run(booking.userId);
      sql.insertBooking.run(
        booking.id,
        booking.reference,
        booking.userId,
        booking.eventId,
        booking.tierId,
        booking.quantity,
        booking.amountCents,
        booking.status,
        booking.chargeId ?? null,
        booking.createdAt,
        booking.paidAt ?? null,
        booking.cancelledAt ?? null,
      );
      return findBooking(booking.reference);
    },
    async findBookingByReference(reference) {
      return findBooking(reference);
    },
    async updateBooking(booking) {
      sql.updateBooking.run(
        booking.status,
        booking.chargeId ?? null,
        booking.paidAt ?? null,
        booking.cancelledAt ?? null,
        booking.reference,
      );
      return findBooking(booking.reference);
    },

    close() {
      db.close();
    },
  };
}
