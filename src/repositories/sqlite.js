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
    operation: row.operation,
    expiredAt: row.expired_at,
    checkedInAt: row.checked_in_at,
    checkedInBy: row.checked_in_by,
  });

// Build 10: the one SELECT every booking dashboard uses. Events and tiers are
// joined so the response can show names instead of ids, and the attendee user
// is LEFT joined because old placeholder users may have no name or email.
const BOOKING_LIST_SELECT = `
  SELECT bookings.reference      AS reference,
         bookings.status         AS status,
         bookings.quantity       AS quantity,
         bookings.amount_cents   AS amount_cents,
         bookings.created_at     AS created_at,
         bookings.paid_at        AS paid_at,
         bookings.cancelled_at   AS cancelled_at,
         bookings.expired_at     AS expired_at,
         bookings.checked_in_at  AS checked_in_at,
         bookings.event_id       AS event_id,
         events.title            AS event_title,
         events.starts_at        AS event_starts_at,
         events.organizer_id     AS organizer_id,
         bookings.tier_id        AS tier_id,
         ticket_tiers.name       AS tier_name,
         bookings.user_id        AS attendee_id,
         users.name              AS attendee_name,
         users.email             AS attendee_email
    FROM bookings
    JOIN events ON events.id = bookings.event_id
    JOIN ticket_tiers ON ticket_tiers.id = bookings.tier_id
    LEFT JOIN users ON users.id = bookings.user_id`;

// Whitelisted sort columns. A query string can never name a column itself.
const BOOKING_SORT_COLUMNS = Object.freeze({
  createdAt: 'bookings.created_at',
  paidAt: 'bookings.paid_at',
  amountCents: 'bookings.amount_cents',
});

const toBookingListRow = (row) =>
  row && {
    reference: row.reference,
    status: row.status,
    quantity: row.quantity,
    amountCents: row.amount_cents,
    createdAt: row.created_at,
    paidAt: row.paid_at,
    cancelledAt: row.cancelled_at,
    expiredAt: row.expired_at,
    checkedInAt: row.checked_in_at,
    eventId: row.event_id,
    eventTitle: row.event_title,
    eventStartsAt: row.event_starts_at,
    organizerId: row.organizer_id,
    tierId: row.tier_id,
    tierName: row.tier_name,
    attendeeId: row.attendee_id,
    attendeeName: row.attendee_name,
    attendeeEmail: row.attendee_email,
  };

// A prefix search has to be able to use the index on bookings.reference. LIKE
// cannot: SQLite only applies its LIKE index optimisation when
// case_sensitive_like is ON, which is not the default, so LIKE would scan the
// table. GLOB compares with BINARY collation, so a literal prefix becomes a
// range search on the index. GLOB is also case-sensitive, which matches the
// domain layer: booking references are generated in upper case and the parser
// upper-cases the query. The parser only lets letters and digits through, but
// the metacharacters are neutralised here so a future caller cannot widen the
// pattern into a wildcard match.
function globPrefixPattern(value) {
  return `${value.replace(/[*?[\]]/g, (character) => `[${character}]`)}*`;
}

const toRefund = (row) =>
  row &&
  withoutNulls({
    id: row.id,
    bookingReference: row.booking_reference,
    amountCents: row.amount_cents,
    status: row.status,
    idempotencyKey: row.idempotency_key,
    gatewayReference: row.gateway_reference,
    createdAt: row.created_at,
    completedAt: row.completed_at,
  });

const toWaitlistEntry = (row) =>
  row &&
  withoutNulls({
    id: row.id,
    attendeeId: row.attendee_id,
    eventId: row.event_id,
    tierId: row.tier_id,
    quantity: row.quantity,
    status: row.status,
    createdAt: row.created_at,
  });

const toWaitlistOffer = (row) =>
  row &&
  withoutNulls({
    id: row.id,
    waitlistEntryId: row.waitlist_entry_id,
    tierId: row.tier_id,
    quantity: row.quantity,
    status: row.status,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    acceptedAt: row.accepted_at,
    expiredAt: row.expired_at,
    attendeeId: row.attendee_id,
    eventId: row.event_id,
  });

export function createSqliteRepository({ path, db = openDatabase(path) } = {}) {
  function transaction(callback) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = callback();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch (rollbackError) {
        throw new AggregateError([error, rollbackError], 'Database transaction and rollback failed');
      }
      throw error;
    }
  }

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

    insertBooking: db.prepare(
      `INSERT INTO bookings (id, reference, user_id, event_id, tier_id, quantity, amount_cents,
                             status, charge_id, created_at, paid_at, cancelled_at, operation, expired_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ),
    findBookingByReference: db.prepare('SELECT * FROM bookings WHERE reference = ?'),
    updateBooking: db.prepare(
      `UPDATE bookings SET status = ?, charge_id = ?, paid_at = ?, cancelled_at = ?,
                           operation = ?, expired_at = ?
       WHERE reference = ?`,
    ),
    claimPayment: db.prepare(
      `UPDATE bookings SET operation = 'paying'
       WHERE reference = ? AND status = 'pending' AND operation IS NULL AND expired_at IS NULL`,
    ),
    completePayment: db.prepare(
      `UPDATE bookings SET status = 'paid', charge_id = ?, paid_at = ?, operation = NULL
       WHERE reference = ? AND status = 'pending' AND operation = 'paying'`,
    ),
    releasePaymentClaim: db.prepare(
      `UPDATE bookings SET operation = NULL
       WHERE reference = ? AND status = 'pending' AND operation = 'paying'`,
    ),
    releaseSeats: db.prepare(
      'UPDATE ticket_tiers SET sold = sold - ? WHERE id = ? AND sold >= ?',
    ),
    findRefundByBookingReference: db.prepare(
      'SELECT * FROM refund_records WHERE booking_reference = ?',
    ),
    insertRefund: db.prepare(
      `INSERT INTO refund_records
         (id, booking_reference, amount_cents, status, idempotency_key, gateway_reference, created_at, completed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ),
    updateRefundSucceeded: db.prepare(
      `UPDATE refund_records SET status = 'succeeded', gateway_reference = ?, completed_at = ?
       WHERE booking_reference = ? AND status = 'pending'`,
    ),
    listPendingRefunds: db.prepare(
      `SELECT refund_records.*, bookings.reference AS joined_booking_reference
       FROM refund_records JOIN bookings ON bookings.reference = refund_records.booking_reference
       WHERE refund_records.status = 'pending' AND bookings.operation = 'refunding'
       ORDER BY refund_records.created_at, refund_records.rowid`,
    ),
    insertWaitlistEntry: db.prepare(
      `INSERT INTO waitlist_entries (id, attendee_id, event_id, tier_id, quantity, status, created_at)
       VALUES (?, ?, ?, ?, ?, 'waiting', ?)`,
    ),
    findWaitlistEntryById: db.prepare('SELECT * FROM waitlist_entries WHERE id = ?'),
    findActiveWaitlistEntry: db.prepare(
      `SELECT * FROM waitlist_entries
       WHERE attendee_id = ? AND tier_id = ? AND status IN ('waiting', 'offered')`,
    ),
    countActiveWaitlistEntries: db.prepare(
      `SELECT COUNT(*) AS count FROM waitlist_entries
       WHERE tier_id = ? AND status IN ('waiting', 'offered')`,
    ),
    listWaitingEntries: db.prepare(
      `SELECT * FROM waitlist_entries WHERE tier_id = ? AND status = 'waiting'
       ORDER BY rowid`,
    ),
    listWaitlistTierIdsWithWaiting: db.prepare(
      `SELECT DISTINCT tier_id FROM waitlist_entries WHERE status = 'waiting' ORDER BY tier_id`,
    ),
    insertWaitlistOffer: db.prepare(
      `INSERT INTO waitlist_offers
         (id, waitlist_entry_id, tier_id, quantity, status, created_at, expires_at)
       VALUES (?, ?, ?, ?, 'offered', ?, ?)`,
    ),
    findWaitlistOfferById: db.prepare(
      `SELECT waitlist_offers.*, waitlist_entries.attendee_id, waitlist_entries.event_id
       FROM waitlist_offers
       JOIN waitlist_entries ON waitlist_entries.id = waitlist_offers.waitlist_entry_id
       WHERE waitlist_offers.id = ?`,
    ),
    listWaitlistOffersForAttendee: db.prepare(
      `SELECT waitlist_offers.*, waitlist_entries.attendee_id, waitlist_entries.event_id
       FROM waitlist_offers
       JOIN waitlist_entries ON waitlist_entries.id = waitlist_offers.waitlist_entry_id
       WHERE waitlist_entries.attendee_id = ? AND waitlist_offers.status = 'offered'
       ORDER BY waitlist_offers.created_at, waitlist_offers.rowid`,
    ),
    findActiveWaitlistOfferForTier: db.prepare(
      `SELECT * FROM waitlist_offers WHERE tier_id = ? AND status = 'offered'`,
    ),
    listExpiredWaitlistOffers: db.prepare(
      `SELECT waitlist_offers.*, waitlist_entries.attendee_id, waitlist_entries.event_id
       FROM waitlist_offers
       JOIN waitlist_entries ON waitlist_entries.id = waitlist_offers.waitlist_entry_id
       WHERE waitlist_offers.status = 'offered' AND waitlist_offers.expires_at <= ?
       ORDER BY waitlist_offers.expires_at, waitlist_offers.rowid`,
    ),
    markWaitlistEntryOffered: db.prepare(
      `UPDATE waitlist_entries SET status = 'offered' WHERE id = ? AND status = 'waiting'`,
    ),
    markWaitlistEntryAccepted: db.prepare(
      `UPDATE waitlist_entries SET status = 'accepted' WHERE id = ? AND status = 'offered'`,
    ),
    markWaitlistEntryExpired: db.prepare(
      `UPDATE waitlist_entries SET status = 'expired' WHERE id = ? AND status = 'offered'`,
    ),
    markWaitlistOfferAccepted: db.prepare(
      `UPDATE waitlist_offers SET status = 'accepted', accepted_at = ?
       WHERE id = ? AND status = 'offered' AND expires_at > ?`,
    ),
    markWaitlistOfferExpired: db.prepare(
      `UPDATE waitlist_offers SET status = 'expired', expired_at = ?
       WHERE id = ? AND status = 'offered' AND expires_at <= ?`,
    ),
    listExpiredPendingBookings: db.prepare(
      `SELECT * FROM bookings
       WHERE status = 'pending' AND operation IS NULL AND created_at < ?
       ORDER BY created_at, rowid`,
    ),
  };

  const findEvent = (id) => toEvent(sql.findEvent.get(id));
  const findTier = (id) => toTier(sql.findTier.get(id));
  const findBooking = (reference) => toBooking(sql.findBookingByReference.get(reference));
  const insertBookingRecord = (booking) => {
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
      booking.operation ?? null,
      booking.expiredAt ?? null,
    );
    return findBooking(booking.reference);
  };

  // Builds a fully parameterised booking-list query. Scope (the authenticated
  // caller's own id) and filters are always SQL conditions, so an organizer's
  // rows are limited by events.organizer_id in the database itself.
  function bookingListStatement(scope, query) {
    const conditions = [];
    const parameters = [];

    if (scope.userId !== undefined) {
      conditions.push('bookings.user_id = ?');
      parameters.push(scope.userId);
    }
    if (scope.organizerId !== undefined) {
      conditions.push('events.organizer_id = ?');
      parameters.push(scope.organizerId);
    }
    if (scope.eventId !== undefined) {
      conditions.push('bookings.event_id = ?');
      parameters.push(scope.eventId);
    }

    const { filters = {} } = query;
    if (filters.status !== undefined) {
      conditions.push('bookings.status = ?');
      parameters.push(filters.status);
    }
    if (filters.eventId !== undefined) {
      conditions.push('bookings.event_id = ?');
      parameters.push(filters.eventId);
    }
    if (filters.organizerId !== undefined) {
      conditions.push('events.organizer_id = ?');
      parameters.push(filters.organizerId);
    }
    if (filters.attendeeId !== undefined) {
      conditions.push('bookings.user_id = ?');
      parameters.push(filters.attendeeId);
    }
    if (filters.from !== undefined) {
      conditions.push('bookings.created_at >= ?');
      parameters.push(filters.from);
    }
    if (filters.to !== undefined) {
      conditions.push('bookings.created_at <= ?');
      parameters.push(filters.to);
    }
    if (filters.referencePrefix !== undefined) {
      // Index-friendly prefix search: `bookings.reference GLOB 'ABCD*'`.
      conditions.push('bookings.reference GLOB ?');
      parameters.push(globPrefixPattern(filters.referencePrefix));
    }

    // Object.hasOwn, not a plain lookup: a key such as constructor or toString
    // exists on the prototype chain, and interpolating it would put a function
    // into the SQL. Only own, whitelisted keys may name a column.
    const orderColumn = Object.hasOwn(BOOKING_SORT_COLUMNS, query.sort)
      ? BOOKING_SORT_COLUMNS[query.sort]
      : BOOKING_SORT_COLUMNS.createdAt;
    const direction = query.order === 'asc' ? 'ASC' : 'DESC';
    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    return {
      statement: `${BOOKING_LIST_SELECT}
        ${where}
        ORDER BY (${orderColumn} IS NULL) ASC, ${orderColumn} ${direction}, bookings.reference ASC
        LIMIT ? OFFSET ?`,
      parameters: [...parameters, query.limit, query.offset],
    };
  }

  function listBookings(scope, query) {
    const { statement, parameters } = bookingListStatement(scope, query);
    return db.prepare(statement).all(...parameters).map(toBookingListRow);
  }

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
      return insertBookingRecord(booking);
    },
    async insertBookingWithReservation(booking) {
      return transaction(() => {
        const reserved = sql.reserveSeats.run(
          booking.quantity,
          booking.tierId,
          booking.quantity,
        ).changes;
        if (reserved !== 1) return undefined;
        return insertBookingRecord(booking);
      });
    },
    async findBookingByReference(reference) {
      return findBooking(reference);
    },
    // Build 10 dashboard reads. Each returns at most `query.limit` rows, so the
    // service can detect a further page without a second COUNT query.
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
    async updateBooking(booking) {
      sql.updateBooking.run(
        booking.status,
        booking.chargeId ?? null,
        booking.paidAt ?? null,
        booking.cancelledAt ?? null,
        booking.operation ?? null,
        booking.expiredAt ?? null,
        booking.reference,
      );
      return findBooking(booking.reference);
    },
    async checkInBooking(reference, eventId, staffUserId, checkedInAt) {
      const changed = db.prepare(
        `UPDATE bookings
         SET status = 'checked_in', checked_in_at = ?, checked_in_by = ?
         WHERE reference = ? AND event_id = ? AND status = 'paid'`,
      ).run(checkedInAt, staffUserId, reference, eventId).changes;
      return { updated: changed === 1 };
    },
    async claimPayment(reference) {
      return sql.claimPayment.run(reference).changes === 1;
    },
    async completePayment(reference, chargeId, paidAt) {
      return sql.completePayment.run(chargeId, paidAt, reference).changes === 1;
    },
    async releasePaymentClaim(reference) {
      return sql.releasePaymentClaim.run(reference).changes === 1;
    },
    async cancelPendingBooking(reference, cancelledAt, expiredAt = null) {
      return transaction(() => {
        const booking = findBooking(reference);
        if (!booking || booking.status !== 'pending' || booking.operation || booking.expiredAt) {
          return undefined;
        }
        const transitioned = db.prepare(
          `UPDATE bookings SET status = 'cancelled', cancelled_at = ?, expired_at = ?
           WHERE reference = ? AND status = 'pending' AND operation IS NULL AND expired_at IS NULL`,
        ).run(cancelledAt, expiredAt, reference).changes;
        if (transitioned !== 1) return undefined;
        const released = sql.releaseSeats.run(
          booking.quantity,
          booking.tierId,
          booking.quantity,
        ).changes;
        if (released !== 1) throw new Error('Booking inventory is inconsistent');
        return findBooking(reference);
      });
    },
    async beginRefundCancellation(reference, refund) {
      return transaction(() => {
        const booking = findBooking(reference);
        if (!booking || booking.status !== 'paid') return undefined;
        if (booking.operation === 'refunding') {
          return toRefund(sql.findRefundByBookingReference.get(reference));
        }
        if (booking.operation) return undefined;

        const claimed = db.prepare(
          `UPDATE bookings SET operation = 'refunding'
           WHERE reference = ? AND status = 'paid' AND operation IS NULL`,
        ).run(reference).changes;
        if (claimed !== 1) return undefined;
        sql.insertRefund.run(
          refund.id,
          reference,
          refund.amountCents,
          refund.status ?? 'pending',
          refund.idempotencyKey,
          null,
          refund.createdAt,
          null,
        );
        return toRefund(sql.findRefundByBookingReference.get(reference));
      });
    },
    async findRefundByBookingReference(reference) {
      return toRefund(sql.findRefundByBookingReference.get(reference));
    },
    async listPendingRefunds() {
      return sql.listPendingRefunds.all().map((row) => ({
        booking: findBooking(row.joined_booking_reference),
        refund: toRefund(row),
      }));
    },
    async completeRefundCancellation(reference, gatewayReference, completedAt) {
      return transaction(() => {
        const booking = findBooking(reference);
        const refund = toRefund(sql.findRefundByBookingReference.get(reference));
        if (
          !booking ||
          !refund ||
          booking.status !== 'paid' ||
          booking.operation !== 'refunding' ||
          refund.status !== 'pending'
        ) {
          return undefined;
        }
        const nextStatus = refund.amountCents > 0 ? 'refunded' : 'cancelled';
        const transitioned = db.prepare(
          `UPDATE bookings SET status = ?, cancelled_at = ?, operation = NULL
           WHERE reference = ? AND status = 'paid' AND operation = 'refunding'`,
        ).run(nextStatus, completedAt, reference).changes;
        if (transitioned !== 1) return undefined;
        const released = sql.releaseSeats.run(
          booking.quantity,
          booking.tierId,
          booking.quantity,
        ).changes;
        if (released !== 1) throw new Error('Booking inventory is inconsistent');
        const updatedRefund = sql.updateRefundSucceeded.run(
          gatewayReference ?? null,
          completedAt,
          reference,
        ).changes;
        if (updatedRefund !== 1) throw new Error('Refund state is inconsistent');
        return {
          booking: findBooking(reference),
          refund: toRefund(sql.findRefundByBookingReference.get(reference)),
        };
      });
    },
    async addWaitlistEntry(entry) {
      return transaction(() => {
        const tier = sql.findTier.get(entry.tierId);
        if (!tier) throw new DomainError('NOT_FOUND', 'Ticket tier not found');
        if (tier.sold < tier.capacity) {
          throw new DomainError('NOT_SOLD_OUT', 'This ticket tier is not sold out');
        }
        if (sql.findActiveWaitlistEntry.get(entry.attendeeId, entry.tierId)) {
          throw new DomainError('ALREADY_ON_WAITLIST', 'You are already on this waitlist');
        }
        sql.ensureUser.run(entry.attendeeId);
        sql.insertWaitlistEntry.run(
          entry.id,
          entry.attendeeId,
          entry.eventId,
          entry.tierId,
          entry.quantity,
          entry.createdAt,
        );
        const position = sql.countActiveWaitlistEntries.get(entry.tierId).count;
        return { ...entry, status: 'waiting', position };
      });
    },
    async listWaitingEntries(tierId) {
      return sql.listWaitingEntries.all(tierId).map(toWaitlistEntry);
    },
    async createWaitlistOffer({ id, waitlistEntryId, expiresAt, createdAt }) {
      return transaction(() => {
        const entryRow = sql.findWaitlistEntryById.get(waitlistEntryId);
        if (!entryRow || entryRow.status !== 'waiting') return undefined;
        if (sql.findActiveWaitlistOfferForTier.get(entryRow.tier_id)) return undefined;

        const reserved = sql.reserveSeats.run(
          entryRow.quantity,
          entryRow.tier_id,
          entryRow.quantity,
        ).changes;
        if (reserved !== 1) return undefined;
        const updatedEntry = sql.markWaitlistEntryOffered.run(waitlistEntryId).changes;
        if (updatedEntry !== 1) throw new Error('Waitlist entry state is inconsistent');
        sql.insertWaitlistOffer.run(
          id,
          waitlistEntryId,
          entryRow.tier_id,
          entryRow.quantity,
          createdAt,
          expiresAt,
        );
        return toWaitlistOffer(sql.findWaitlistOfferById.get(id));
      });
    },
    async findWaitlistOfferById(id) {
      return toWaitlistOffer(sql.findWaitlistOfferById.get(id));
    },
    async listWaitlistOffersForAttendee(attendeeId) {
      return sql.listWaitlistOffersForAttendee.all(attendeeId).map(toWaitlistOffer);
    },
    async listExpiredWaitlistOffers(now) {
      return sql.listExpiredWaitlistOffers.all(now).map(toWaitlistOffer);
    },
    async expireWaitlistOffer(id, now) {
      return transaction(() => {
        const offer = toWaitlistOffer(sql.findWaitlistOfferById.get(id));
        if (!offer || offer.status !== 'offered' || Date.parse(offer.expiresAt) > Date.parse(now)) {
          return undefined;
        }
        const expired = sql.markWaitlistOfferExpired.run(now, id, now).changes;
        if (expired !== 1) return undefined;
        const entryExpired = sql.markWaitlistEntryExpired.run(offer.waitlistEntryId).changes;
        if (entryExpired !== 1) throw new Error('Waitlist entry state is inconsistent');
        const released = sql.releaseSeats.run(offer.quantity, offer.tierId, offer.quantity).changes;
        if (released !== 1) throw new Error('Waitlist offer inventory is inconsistent');
        return toWaitlistOffer(sql.findWaitlistOfferById.get(id));
      });
    },
    async acceptWaitlistOffer({ offerId, attendeeId, booking, now }) {
      return transaction(() => {
        const offer = toWaitlistOffer(sql.findWaitlistOfferById.get(offerId));
        if (!offer) return undefined;
        const entry = sql.findWaitlistEntryById.get(offer.waitlistEntryId);
        if (!entry) return undefined;
        const tier = sql.findTier.get(offer.tierId);
        const event = sql.findEvent.get(offer.eventId);
        if (
          offer.status !== 'offered' ||
          entry.status !== 'offered' ||
          offer.attendeeId !== attendeeId ||
          entry.attendee_id !== attendeeId ||
          entry.attendee_id !== offer.attendeeId ||
          entry.event_id !== offer.eventId ||
          entry.tier_id !== offer.tierId ||
          entry.quantity !== offer.quantity ||
          Date.parse(offer.expiresAt) <= Date.parse(now) ||
          booking.userId !== offer.attendeeId ||
          booking.tierId !== offer.tierId ||
          booking.quantity !== offer.quantity ||
          booking.eventId !== entry.event_id ||
          booking.status !== 'pending' ||
          sql.findBookingByReference.get(booking.reference) ||
          !tier ||
          tier.event_id !== entry.event_id ||
          tier.sold < offer.quantity ||
          !event ||
          event.status !== 'published'
        ) {
          return undefined;
        }
        insertBookingRecord(booking);
        const accepted = sql.markWaitlistOfferAccepted.run(now, offerId, now).changes;
        const entryAccepted = sql.markWaitlistEntryAccepted.run(offer.waitlistEntryId).changes;
        if (accepted !== 1 || entryAccepted !== 1) {
          throw new Error('Waitlist offer state is inconsistent');
        }
        return findBooking(booking.reference);
      });
    },
    async listWaitlistTierIdsWithWaiting() {
      return sql.listWaitlistTierIdsWithWaiting.all().map((row) => row.tier_id);
    },
    async listExpiredPendingBookings(cutoff) {
      return sql.listExpiredPendingBookings.all(cutoff).map(toBooking);
    },

    close() {
      db.close();
    },
  };
}
