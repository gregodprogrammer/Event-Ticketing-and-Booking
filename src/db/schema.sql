-- Build 5: the database schema. Run by src/db/connection.js every time it
-- opens a database. Every statement is IF NOT EXISTS, so running it again on a
-- database that already has data changes nothing.
--
-- The rules that must never be broken live here as constraints, so even a bug
-- in the JavaScript cannot store a booking for a tier that does not exist, or
-- sell more seats than a tier has.

-- Existing event/booking flows may create placeholder users. Their nullable
-- email and password_hash distinguish them from registered accounts.
CREATE TABLE IF NOT EXISTS users (
  id          TEXT PRIMARY KEY,
  name        TEXT,
  email       TEXT UNIQUE,
  password_hash TEXT,
  -- Build 10 adds the platform admin role. Existing databases are rebuilt by
  -- src/db/connection.js, because SQLite cannot alter a CHECK constraint.
  role        TEXT CHECK (role IN ('organizer', 'attendee', 'staff', 'admin')),
  created_by_organizer_id TEXT REFERENCES users (id),
  status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'pending', 'disabled')),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS events (
  id            TEXT PRIMARY KEY,
  organizer_id  TEXT NOT NULL REFERENCES users (id),
  title         TEXT NOT NULL CHECK (length(trim(title)) > 0),
  city          TEXT NOT NULL CHECK (length(trim(city)) > 0),
  venue         TEXT NOT NULL DEFAULT '',
  starts_at     TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published'))
);

CREATE TABLE IF NOT EXISTS staff_invitations (
  id            TEXT PRIMARY KEY,
  staff_user_id TEXT NOT NULL REFERENCES users (id),
  token_hash    TEXT NOT NULL UNIQUE,
  expires_at    TEXT NOT NULL,
  used_at       TEXT,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS event_staff_assignments (
  staff_user_id TEXT NOT NULL REFERENCES users (id),
  event_id      TEXT NOT NULL REFERENCES events (id),
  assigned_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (staff_user_id, event_id)
);

CREATE TABLE IF NOT EXISTS ticket_tiers (
  id           TEXT PRIMARY KEY,
  event_id     TEXT NOT NULL REFERENCES events (id) ON DELETE CASCADE,
  name         TEXT NOT NULL CHECK (length(trim(name)) > 0),
  -- Money is always whole cents.
  price_cents  INTEGER NOT NULL CHECK (typeof(price_cents) = 'integer' AND price_cents >= 0),
  capacity     INTEGER NOT NULL CHECK (typeof(capacity) = 'integer' AND capacity >= 1),
  sold         INTEGER NOT NULL DEFAULT 0,
  -- The last line of defence against overselling.
  CHECK (sold >= 0 AND sold <= capacity)
);

CREATE TABLE IF NOT EXISTS bookings (
  id            TEXT PRIMARY KEY,
  reference     TEXT NOT NULL UNIQUE,
  user_id       TEXT NOT NULL REFERENCES users (id),
  event_id      TEXT NOT NULL REFERENCES events (id),
  tier_id       TEXT NOT NULL REFERENCES ticket_tiers (id),
  quantity      INTEGER NOT NULL CHECK (typeof(quantity) = 'integer' AND quantity BETWEEN 1 AND 10),
  amount_cents  INTEGER NOT NULL CHECK (typeof(amount_cents) = 'integer' AND amount_cents >= 0),
  status        TEXT NOT NULL CHECK (status IN ('pending', 'paid', 'cancelled', 'refunded', 'checked_in')),
  charge_id     TEXT,
  created_at    TEXT NOT NULL,
  paid_at       TEXT,
  cancelled_at  TEXT,
  operation     TEXT CHECK (operation IN ('paying', 'refunding')),
  expired_at    TEXT,
  checked_in_at TEXT,
  checked_in_by TEXT REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS refund_records (
  id                 TEXT PRIMARY KEY,
  booking_reference  TEXT NOT NULL UNIQUE REFERENCES bookings (reference),
  amount_cents       INTEGER NOT NULL CHECK (typeof(amount_cents) = 'integer' AND amount_cents >= 0),
  status             TEXT NOT NULL CHECK (status IN ('pending', 'succeeded')),
  idempotency_key    TEXT NOT NULL UNIQUE,
  gateway_reference  TEXT UNIQUE,
  created_at         TEXT NOT NULL,
  completed_at       TEXT
);

CREATE TABLE IF NOT EXISTS waitlist_entries (
  id          TEXT PRIMARY KEY,
  attendee_id TEXT NOT NULL REFERENCES users (id),
  event_id    TEXT NOT NULL REFERENCES events (id),
  tier_id     TEXT NOT NULL REFERENCES ticket_tiers (id),
  quantity    INTEGER NOT NULL CHECK (typeof(quantity) = 'integer' AND quantity BETWEEN 1 AND 10),
  status      TEXT NOT NULL CHECK (status IN ('waiting', 'offered', 'accepted', 'expired', 'cancelled')),
  created_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS waitlist_offers (
  id                TEXT PRIMARY KEY,
  waitlist_entry_id TEXT NOT NULL UNIQUE REFERENCES waitlist_entries (id),
  tier_id           TEXT NOT NULL REFERENCES ticket_tiers (id),
  quantity          INTEGER NOT NULL CHECK (typeof(quantity) = 'integer' AND quantity BETWEEN 1 AND 10),
  status            TEXT NOT NULL CHECK (status IN ('offered', 'accepted', 'expired')),
  created_at        TEXT NOT NULL,
  expires_at        TEXT NOT NULL,
  accepted_at       TEXT,
  expired_at        TEXT
);

CREATE INDEX IF NOT EXISTS ticket_tiers_event_id ON ticket_tiers (event_id);
CREATE INDEX IF NOT EXISTS bookings_tier_id ON bookings (tier_id);
CREATE INDEX IF NOT EXISTS bookings_user_id ON bookings (user_id);
-- Build 10: the booking dashboards scope by attendee or organizer and order
-- by creation time. These are additive, so an older database gains them on
-- the next startup without any data change.
CREATE INDEX IF NOT EXISTS bookings_event_id ON bookings (event_id);
CREATE INDEX IF NOT EXISTS bookings_user_created ON bookings (user_id, created_at);
CREATE INDEX IF NOT EXISTS bookings_event_created ON bookings (event_id, created_at);
CREATE INDEX IF NOT EXISTS bookings_created_at ON bookings (created_at);
CREATE INDEX IF NOT EXISTS bookings_pending_created_at ON bookings (created_at)
  WHERE status = 'pending' AND operation IS NULL;
CREATE INDEX IF NOT EXISTS refund_records_pending ON refund_records (created_at)
  WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS waitlist_entries_tier_order ON waitlist_entries (tier_id, created_at)
  WHERE status = 'waiting';
CREATE UNIQUE INDEX IF NOT EXISTS waitlist_entries_one_active_per_attendee_tier
  ON waitlist_entries (attendee_id, tier_id)
  WHERE status IN ('waiting', 'offered');
CREATE UNIQUE INDEX IF NOT EXISTS waitlist_offers_one_active_per_tier
  ON waitlist_offers (tier_id)
  WHERE status = 'offered';
CREATE INDEX IF NOT EXISTS waitlist_offers_expiration ON waitlist_offers (expires_at)
  WHERE status = 'offered';
CREATE INDEX IF NOT EXISTS staff_invitations_staff_user_id ON staff_invitations (staff_user_id);
CREATE INDEX IF NOT EXISTS event_staff_assignments_staff_user_id ON event_staff_assignments (staff_user_id);
CREATE INDEX IF NOT EXISTS event_staff_assignments_event_id ON event_staff_assignments (event_id);
