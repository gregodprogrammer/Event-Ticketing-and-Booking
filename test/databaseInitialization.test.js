// Build 10 regression tests for src/db/connection.js.
//
// They pin the Build 5 to Build 9 start-up order (booking columns, then the
// schema, then user columns) and prove the Build 10 admin-role rebuild runs only
// afterwards, inside its own transaction. A failure must leave the original
// database byte-for-byte usable, and reopening a migrated database must be a
// no-op.

import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase } from '../src/db/connection.js';
import { createSqliteRepository } from '../src/repositories/sqlite.js';

const directories = [];
after(() => {
  for (const directory of directories) rmSync(directory, { recursive: true, force: true });
});

function databasePath(prefix) {
  const directory = mkdtempSync(join(tmpdir(), prefix));
  directories.push(directory);
  return join(directory, 'ticketing.db');
}

// The Build 9 schema: today's schema with the admin role removed from the CHECK
// constraint and without the Build 10 dashboard indexes.
function build9Schema({ uniqueEmail = true } = {}) {
  const schema = readFileSync(new URL('../src/db/schema.sql', import.meta.url), 'utf8')
    .replace("'organizer', 'attendee', 'staff', 'admin'", "'organizer', 'attendee', 'staff'")
    .replace(
      /^CREATE INDEX IF NOT EXISTS bookings_(event_id|user_created|event_created|created_at) .*\n/gm,
      '',
    );
  return uniqueEmail ? schema : schema.replace('email       TEXT UNIQUE,', 'email       TEXT,');
}

function usersSql(database) {
  return database.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'").get()
    .sql;
}

function indexNames(database) {
  return new Set(
    database
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index'")
      .all()
      .map((index) => index.name),
  );
}

function triggerNames(database) {
  return new Set(
    database
      .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'")
      .all()
      .map((trigger) => trigger.name),
  );
}

function tableNames(database) {
  return new Set(
    database
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((table) => table.name),
  );
}

const CORE_TABLES = [
  'users',
  'events',
  'ticket_tiers',
  'bookings',
  'refund_records',
  'waitlist_entries',
  'waitlist_offers',
  'staff_invitations',
  'event_staff_assignments',
];

const DASHBOARD_INDEXES = [
  'bookings_event_id',
  'bookings_user_created',
  'bookings_event_created',
  'bookings_created_at',
];

// A Build 9 database with real rows, a custom index and two custom triggers.
function createPopulatedBuild9Database(path, { uniqueEmail = true } = {}) {
  const legacy = new DatabaseSync(path);
  try {
    legacy.exec('PRAGMA foreign_keys = ON;');
    legacy.exec(build9Schema({ uniqueEmail }));
    legacy.exec(`
      CREATE TABLE user_audit (id TEXT, at TEXT);
      CREATE TABLE booking_audit (reference TEXT, at TEXT);
      CREATE INDEX users_custom_status_idx ON users (status);
      CREATE TRIGGER users_custom_audit AFTER UPDATE ON users
      BEGIN
        INSERT INTO user_audit (id, at) VALUES (NEW.id, 'touched');
      END;
      CREATE TRIGGER bookings_custom_audit AFTER UPDATE ON bookings
      BEGIN
        INSERT INTO booking_audit (reference, at) VALUES (NEW.reference, 'touched');
      END;
    `);
    legacy.exec(`
      INSERT INTO users (id, name, email, password_hash, role, status, created_at) VALUES
        ('org-1', 'Organizer One', 'org1@example.test', 'org-hash', 'organizer', 'active', '2025-01-01T00:00:00.000Z'),
        ('ada', 'Ada Att', 'ada@example.test', 'ada-hash', 'attendee', 'active', '2025-01-02T00:00:00.000Z'),
        ('staff-1', 'Door Staff', 'staff@example.test', 'staff-hash', 'staff', 'pending', '2025-01-03T00:00:00.000Z');
      INSERT INTO events (id, organizer_id, title, city, venue, starts_at, status)
        VALUES ('event-1', 'org-1', 'Build 9 Event', 'Lagos', 'Hall', '2027-01-01T00:00:00.000Z', 'published');
      INSERT INTO ticket_tiers (id, event_id, name, price_cents, capacity, sold)
        VALUES ('tier-1', 'event-1', 'General', 2500, 10, 2);
      INSERT INTO bookings
        (id, reference, user_id, event_id, tier_id, quantity, amount_cents, status,
         charge_id, created_at, paid_at, checked_in_at, checked_in_by)
        VALUES
        ('booking-1', 'LEGACY22', 'ada', 'event-1', 'tier-1', 1, 2500, 'checked_in',
         'charge-1', '2026-01-01T00:00:00.000Z', '2026-01-01T00:05:00.000Z',
         '2026-01-02T10:00:00.000Z', 'staff-1'),
        ('booking-2', 'PENDING2', 'ada', 'event-1', 'tier-1', 1, 2500, 'pending',
         NULL, '2026-01-02T00:00:00.000Z', NULL, NULL, NULL);
      INSERT INTO refund_records
        (id, booking_reference, amount_cents, status, idempotency_key, gateway_reference, created_at, completed_at)
        VALUES ('refund-1', 'LEGACY22', 2500, 'succeeded', 'refund:LEGACY22', 'gateway-1',
                '2026-01-03T00:00:00.000Z', '2026-01-03T00:00:01.000Z');
      INSERT INTO event_staff_assignments (staff_user_id, event_id)
        VALUES ('staff-1', 'event-1');
    `);
  } finally {
    legacy.close();
  }
}

describe('database initialisation', () => {
  it('initialises a fresh in-memory database in the Build 5 order and then migrates roles', () => {
    const database = openDatabase();
    try {
      const tables = tableNames(database);
      for (const table of CORE_TABLES) assert.ok(tables.has(table), `${table} should exist`);
      assert.equal(database.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
      assert.match(usersSql(database), /'admin'/);

      const indexes = indexNames(database);
      for (const index of DASHBOARD_INDEXES) assert.ok(indexes.has(index), `${index} should exist`);

      // The role CHECK accepts admin, which is the whole point of the rebuild.
      database
        .prepare("INSERT INTO users (id, name, email, role, status) VALUES ('a1', 'A', 'a@example.test', 'admin', 'active')")
        .run();
      assert.equal(database.prepare("SELECT role FROM users WHERE id = 'a1'").get().role, 'admin');
      assert.throws(
        () =>
          database
            .prepare("INSERT INTO users (id, role) VALUES ('a2', 'superuser')")
            .run(),
        /CHECK constraint failed/,
      );
      assert.equal(
        database
          .prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE name = 'users_role_migration'")
          .get().count,
        0,
      );
    } finally {
      database.close();
    }
  });

  it('initialises and persists a fresh file-backed database across a reopen', () => {
    const path = databasePath('ticketing-init-fresh-file-');
    assert.equal(existsSync(path), false);

    const first = openDatabase(path);
    try {
      assert.equal(first.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
      assert.match(usersSql(first), /'admin'/);
      first.exec(`
        INSERT INTO users (id, name, email, role, status) VALUES ('u1', 'U', 'u@example.test', 'attendee', 'active');
        INSERT INTO events (id, organizer_id, title, city, starts_at, status)
          VALUES ('e1', 'u1', 'Fresh', 'Lagos', '2027-01-01T00:00:00.000Z', 'published');
        INSERT INTO ticket_tiers (id, event_id, name, price_cents, capacity, sold)
          VALUES ('t1', 'e1', 'General', 100, 5, 1);
        INSERT INTO bookings (id, reference, user_id, event_id, tier_id, quantity, amount_cents, status, created_at)
          VALUES ('b1', 'FRESH111', 'u1', 'e1', 't1', 1, 100, 'paid', '2026-01-01T00:00:00.000Z');
      `);
    } finally {
      first.close();
    }

    assert.ok(statSync(path).size > 0);

    const second = openDatabase(path);
    try {
      assert.equal(second.prepare('SELECT COUNT(*) AS count FROM users').get().count, 1);
      assert.equal(second.prepare('SELECT reference FROM bookings').get().reference, 'FRESH111');
      assert.match(usersSql(second), /'admin'/);
      second
        .prepare("INSERT INTO users (id, name, email, role, status) VALUES ('a1', 'A', 'a@example.test', 'admin', 'active')")
        .run();
    } finally {
      second.close();
    }
  });

  it('migrates an existing Build 9 database and preserves data, indexes, triggers and foreign keys', () => {
    const path = databasePath('ticketing-init-build9-');
    createPopulatedBuild9Database(path);

    const before = new DatabaseSync(path);
    let rowIdsBefore;
    try {
      rowIdsBefore = before.prepare('SELECT rowid, id FROM users ORDER BY rowid').all();
      assert.throws(
        () => before.prepare("INSERT INTO users (id, role) VALUES ('x', 'admin')").run(),
        /CHECK constraint failed/,
      );
    } finally {
      before.close();
    }

    const database = openDatabase(path);
    try {
      // Every row survived, in its original order.
      assert.deepEqual(
        database.prepare('SELECT rowid, id FROM users ORDER BY rowid').all(),
        rowIdsBefore,
      );
      assert.deepEqual(
        database.prepare('SELECT id, role, status, password_hash FROM users ORDER BY rowid').all().map((user) => ({
          id: user.id,
          role: user.role,
          status: user.status,
          hash: user.password_hash,
        })),
        [
          { id: 'org-1', role: 'organizer', status: 'active', hash: 'org-hash' },
          { id: 'ada', role: 'attendee', status: 'active', hash: 'ada-hash' },
          { id: 'staff-1', role: 'staff', status: 'pending', hash: 'staff-hash' },
        ],
      );

      // Bookings, charges and check-in links survived.
      const bookings = database
        .prepare('SELECT reference, status, charge_id, checked_in_by, checked_in_at FROM bookings ORDER BY rowid')
        .all()
        .map((booking) => ({ ...booking }));
      assert.deepEqual(bookings, [
        {
          reference: 'LEGACY22',
          status: 'checked_in',
          charge_id: 'charge-1',
          checked_in_by: 'staff-1',
          checked_in_at: '2026-01-02T10:00:00.000Z',
        },
        {
          reference: 'PENDING2',
          status: 'pending',
          charge_id: null,
          checked_in_by: null,
          checked_in_at: null,
        },
      ]);
      assert.equal(
        database.prepare('SELECT COUNT(*) AS count FROM refund_records').get().count,
        1,
      );
      assert.equal(
        database.prepare('SELECT COUNT(*) AS count FROM event_staff_assignments').get().count,
        1,
      );

      // The role constraint changed; the custom index and triggers did not.
      assert.match(usersSql(database), /'admin'/);
      const indexes = indexNames(database);
      assert.ok(indexes.has('users_custom_status_idx'), 'custom users index should survive');
      for (const index of DASHBOARD_INDEXES) assert.ok(indexes.has(index), `${index} should exist`);
      const triggers = triggerNames(database);
      assert.ok(triggers.has('users_custom_audit'), 'custom users trigger should survive');
      assert.ok(triggers.has('bookings_custom_audit'), 'bookings trigger should be untouched');

      // The recreated trigger still fires.
      database.prepare("UPDATE users SET name = 'Ada Updated' WHERE id = 'ada'").run();
      assert.equal(
        database.prepare("SELECT COUNT(*) AS count FROM user_audit WHERE id = 'ada'").get().count,
        1,
      );

      // Relationships and the new role still work.
      assert.deepEqual(database.prepare('PRAGMA foreign_key_check').all(), []);
      database
        .prepare("INSERT INTO users (id, name, email, role, status) VALUES ('admin-1', 'Admin', 'admin@example.test', 'admin', 'active')")
        .run();
      assert.equal(database.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
      assert.equal(
        database.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE name = 'users_role_migration'").get().count,
        0,
      );
    } finally {
      database.close();
    }
  });

  it('rolls back a failed role migration and leaves the original database intact', () => {
    const path = databasePath('ticketing-init-failure-');
    // No UNIQUE constraint on email, so the rebuild's UNIQUE(email) must fail.
    createPopulatedBuild9Database(path, { uniqueEmail: false });

    const before = new DatabaseSync(path);
    let usersSqlBefore;
    let usersBefore;
    try {
      before.prepare("UPDATE users SET email = 'duplicate@example.test' WHERE id IN ('ada', 'staff-1')").run();
      usersSqlBefore = usersSql(before);
      usersBefore = before.prepare('SELECT id, email, role FROM users ORDER BY rowid').all();
      assert.equal(usersBefore.length, 3);
    } finally {
      before.close();
    }

    assert.throws(() => openDatabase(path), /UNIQUE constraint failed: users(_role_migration)?\.email/);

    const afterFailure = new DatabaseSync(path);
    try {
      // The original users table, its constraint and every row are still there.
      assert.equal(usersSql(afterFailure), usersSqlBefore);
      assert.doesNotMatch(usersSql(afterFailure), /'admin'/);
      assert.deepEqual(
        afterFailure.prepare('SELECT id, email, role FROM users ORDER BY rowid').all(),
        usersBefore,
      );
      assert.equal(
        afterFailure
          .prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE name = 'users_role_migration'")
          .get().count,
        0,
      );
      // The rest of the database was not touched either.
      assert.equal(afterFailure.prepare('SELECT COUNT(*) AS count FROM bookings').get().count, 2);
      assert.equal(afterFailure.prepare('SELECT COUNT(*) AS count FROM refund_records').get().count, 1);
      assert.deepEqual(afterFailure.prepare('PRAGMA foreign_key_check').all(), []);
      assert.throws(
        () => afterFailure.prepare("INSERT INTO users (id, role) VALUES ('x', 'admin')").run(),
        /CHECK constraint failed/,
      );
    } finally {
      afterFailure.close();
    }

    // It fails the same way again: nothing was left half-migrated.
    assert.throws(() => openDatabase(path), /UNIQUE constraint failed: users(_role_migration)?\.email/);
  });

  it('reopens a migrated database without rebuilding or duplicating anything', async () => {
    const path = databasePath('ticketing-init-reopen-');
    createPopulatedBuild9Database(path);

    const first = openDatabase(path);
    let snapshot;
    let schemaAfterFirstOpen;
    try {
      const repository = createSqliteRepository({ db: first });
      const admin = await repository.createUser({
        id: 'admin-1',
        name: 'Admin',
        email: 'admin@example.test',
        passwordHash: 'hash',
        role: 'admin',
        status: 'active',
      });
      assert.equal(admin.role, 'admin');

      snapshot = {
        users: first.prepare('SELECT rowid, id, role FROM users ORDER BY rowid').all(),
        bookings: first.prepare('SELECT reference, status FROM bookings ORDER BY rowid').all(),
      };
      schemaAfterFirstOpen = usersSql(first);
    } finally {
      first.close();
    }

    const second = openDatabase(path);
    try {
      // No second rebuild: the schema text, rowids, rows and counts are identical.
      assert.equal(usersSql(second), schemaAfterFirstOpen);
      assert.deepEqual(
        second.prepare('SELECT rowid, id, role FROM users ORDER BY rowid').all(),
        snapshot.users,
      );
      assert.deepEqual(
        second.prepare('SELECT reference, status FROM bookings ORDER BY rowid').all(),
        snapshot.bookings,
      );
      assert.equal(second.prepare('SELECT COUNT(*) AS count FROM users').get().count, 4);
      assert.equal(
        second.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE name = 'users_role_migration'")
          .get().count,
        0,
      );
      assert.equal(
        second.prepare("SELECT role FROM users WHERE id = 'admin-1'").get().role,
        'admin',
      );
      assert.deepEqual(second.prepare('PRAGMA foreign_key_check').all(), []);
    } finally {
      second.close();
    }
  });
});

// ---------------------------------------------------------------------------
// Build 10 migration safeguards: fail-closed on unknown columns, and an admin
// check that reads the role constraint instead of searching the whole statement.
// ---------------------------------------------------------------------------

const BUILD9_USERS_TABLE = `CREATE TABLE users (
  id          TEXT PRIMARY KEY,
  name        TEXT,
  email       TEXT UNIQUE,
  password_hash TEXT,
  role        TEXT CHECK (role IN ('organizer', 'attendee', 'staff')),
  created_by_organizer_id TEXT REFERENCES users (id),
  status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'pending', 'disabled')),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
)`;

function createUsersOnlyDatabase(path, ddl, statements = []) {
  const database = new DatabaseSync(path);
  try {
    database.exec('PRAGMA foreign_keys = ON;');
    database.exec(ddl);
    for (const statement of statements) database.exec(statement);
  } finally {
    database.close();
  }
}

function columnNames(database) {
  return database.prepare('PRAGMA table_info(users)').all().map((column) => column.name);
}

// The values of the role CHECK constraint, read the same narrow way the
// migration reads them.
function roleAllowlist(database) {
  const sql = usersSql(database)
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ');
  const match = /role\s+TEXT\s+CHECK\s*\(\s*role\s+IN\s*\(([^)]*)\)/i.exec(sql);
  if (!match) return null;
  return match[1].split(',').map((value) => value.trim().replace(/^['"]|['"]$/g, ''));
}

function openAndCatch(path) {
  try {
    openDatabase(path);
    return null;
  } catch (error) {
    return error;
  }
}

describe('users table migration safeguards', () => {
  it('refuses to migrate a users table with an unexpected column and changes nothing', () => {
    const path = databasePath('ticketing-safeguard-extra-column-');
    createPopulatedBuild9Database(path);

    const prepared = new DatabaseSync(path);
    let usersBefore;
    let columnsBefore;
    let indexesBefore;
    let triggersBefore;
    try {
      prepared.exec('ALTER TABLE users ADD COLUMN last_login TEXT');
      prepared
        .prepare("UPDATE users SET last_login = '2026-03-01T00:00:00.000Z' WHERE id = 'org-1'")
        .run();
      usersBefore = usersSql(prepared);
      columnsBefore = columnNames(prepared);
      indexesBefore = [...indexNames(prepared)].sort();
      triggersBefore = [...triggerNames(prepared)].sort();
    } finally {
      prepared.close();
    }

    const error = openAndCatch(path);
    assert.ok(error, 'the migration should have been refused');
    assert.match(
      error.message,
      /users table has column\(s\) this build does not know about \(last_login\)/,
    );
    assert.match(error.message, /Nothing was changed/);

    // The original table, its extra column, its data and the rest of the
    // database are exactly as they were. Not even a schema index was added.
    const afterFailure = new DatabaseSync(path);
    try {
      assert.equal(usersSql(afterFailure), usersBefore);
      assert.deepEqual(columnNames(afterFailure), columnsBefore);
      assert.ok(columnsBefore.includes('last_login'));
      assert.equal(
        afterFailure.prepare("SELECT last_login FROM users WHERE id = 'org-1'").get().last_login,
        '2026-03-01T00:00:00.000Z',
      );
      assert.deepEqual(columnNames(afterFailure), [
        'id',
        'name',
        'email',
        'password_hash',
        'role',
        'created_by_organizer_id',
        'status',
        'created_at',
        'last_login',
      ]);
      assert.equal(afterFailure.prepare('SELECT COUNT(*) AS count FROM users').get().count, 3);
      assert.deepEqual([...indexNames(afterFailure)].sort(), indexesBefore);
      assert.deepEqual([...triggerNames(afterFailure)].sort(), triggersBefore);
      assert.equal(
        afterFailure
          .prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE name = 'users_role_migration'")
          .get().count,
        0,
      );
      assert.equal(afterFailure.prepare('SELECT COUNT(*) AS count FROM bookings').get().count, 2);
      assert.equal(afterFailure.prepare('SELECT COUNT(*) AS count FROM refund_records').get().count, 1);
      assert.deepEqual(afterFailure.prepare('PRAGMA foreign_key_check').all(), []);
      assert.throws(
        () =>
          afterFailure
            .prepare("INSERT INTO users (id, email, role) VALUES ('x', 'x@example.test', 'admin')")
            .run(),
        /CHECK constraint failed/,
      );
    } finally {
      afterFailure.close();
    }

    // The refusal is repeatable and still lossless.
    const secondAttempt = openAndCatch(path);
    assert.match(secondAttempt.message, /last_login/);
  });

  it('migrates when admin only appears in another column default', () => {
    const path = databasePath('ticketing-safeguard-admin-in-default-');
    createUsersOnlyDatabase(
      path,
      `CREATE TABLE users (
        id          TEXT PRIMARY KEY,
        name        TEXT,
        email       TEXT UNIQUE,
        password_hash TEXT,
        role        TEXT CHECK (role IN ('organizer', 'attendee', 'staff')),
        created_by_organizer_id TEXT REFERENCES users (id),
        status      TEXT NOT NULL DEFAULT 'admin' CHECK (status IN ('active', 'pending', 'disabled')),
        created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      )`,
      [
        "INSERT INTO users (id, name, email, role, status) VALUES ('org-1', 'Org', 'org@example.test', 'organizer', 'active')",
      ],
    );

    const before = new DatabaseSync(path);
    try {
      // The word is in the statement, but not in the role constraint.
      assert.match(usersSql(before), /DEFAULT 'admin'/);
      assert.deepEqual(roleAllowlist(before), ['organizer', 'attendee', 'staff']);
      assert.throws(
        () =>
          before
            .prepare("INSERT INTO users (id, email, role) VALUES ('x', 'x@example.test', 'admin')")
            .run(),
        /CHECK constraint failed/,
      );
    } finally {
      before.close();
    }

    const database = openDatabase(path);
    try {
      assert.deepEqual(roleAllowlist(database), ['organizer', 'attendee', 'staff', 'admin']);
      assert.equal(database.prepare('SELECT COUNT(*) AS count FROM users').get().count, 1);
      database
        .prepare("INSERT INTO users (id, email, role) VALUES ('admin-1', 'admin@example.test', 'admin')")
        .run();
    } finally {
      database.close();
    }
  });

  it('migrates when a comment mentions admin but the role constraint does not allow it', () => {
    const path = databasePath('ticketing-safeguard-admin-in-comment-');
    createUsersOnlyDatabase(
      path,
      `CREATE TABLE users (
        id          TEXT PRIMARY KEY,
        name        TEXT,
        email       TEXT UNIQUE,
        password_hash TEXT,
        -- admin accounts are provisioned out of band by an operator
        role        TEXT CHECK (role IN ('organizer', 'attendee', 'staff')),
        created_by_organizer_id TEXT REFERENCES users (id),
        status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'pending', 'disabled')),
        created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      )`,
      [
        "INSERT INTO users (id, name, email, role) VALUES ('ada', 'Ada', 'ada@example.test', 'attendee')",
      ],
    );

    const before = new DatabaseSync(path);
    try {
      // SQLite keeps the comment in the stored statement, which is why the
      // detection cannot simply search the text for 'admin'.
      assert.match(usersSql(before), /-- admin accounts are provisioned out of band/);
      assert.deepEqual(roleAllowlist(before), ['organizer', 'attendee', 'staff']);
    } finally {
      before.close();
    }

    const database = openDatabase(path);
    try {
      assert.deepEqual(roleAllowlist(database), ['organizer', 'attendee', 'staff', 'admin']);
      assert.equal(database.prepare("SELECT id FROM users ORDER BY id").get().id, 'ada');
      database
        .prepare("INSERT INTO users (id, email, role) VALUES ('admin-1', 'admin@example.test', 'admin')")
        .run();
    } finally {
      database.close();
    }
  });

  it('does not rebuild a users table whose role constraint already allows admin', () => {
    const path = databasePath('ticketing-safeguard-already-admin-');
    // Deliberately not in canonical column order: a rebuild would normalise the
    // order, so an unchanged definition proves the rebuild was skipped.
    createUsersOnlyDatabase(
      path,
      `CREATE TABLE users (
        id          TEXT PRIMARY KEY,
        name        TEXT,
        email       TEXT UNIQUE,
        role        TEXT CHECK (role IN ('organizer', 'attendee', 'staff', 'admin')),
        password_hash TEXT,
        created_by_organizer_id TEXT REFERENCES users (id),
        status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'pending', 'disabled')),
        created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      )`,
      [
        "INSERT INTO users (id, name, email, role) VALUES ('admin-1', 'Admin', 'admin@example.test', 'admin')",
      ],
    );

    const before = new DatabaseSync(path);
    let definitionBefore;
    let columnsBefore;
    try {
      definitionBefore = usersSql(before);
      columnsBefore = columnNames(before);
      assert.equal(columnsBefore.indexOf('role'), 3);
    } finally {
      before.close();
    }

    const database = openDatabase(path);
    try {
      assert.equal(usersSql(database), definitionBefore);
      assert.deepEqual(columnNames(database), columnsBefore);
      assert.equal(database.prepare('SELECT COUNT(*) AS count FROM users').get().count, 1);
      database
        .prepare("INSERT INTO users (id, email, role) VALUES ('admin-2', 'second@example.test', 'admin')")
        .run();
    } finally {
      database.close();
    }
  });

  it('still starts when an already-migrated users table has an extra column', () => {
    // No rebuild is needed, so an unknown column must not stop start-up: the
    // fail-closed guard only applies to a table that would be rebuilt.
    const path = databasePath('ticketing-safeguard-extra-column-already-admin-');
    createUsersOnlyDatabase(
      path,
      `CREATE TABLE users (
        id          TEXT PRIMARY KEY,
        name        TEXT,
        email       TEXT UNIQUE,
        password_hash TEXT,
        role        TEXT CHECK (role IN ('organizer', 'attendee', 'staff', 'admin')),
        created_by_organizer_id TEXT REFERENCES users (id),
        status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'pending', 'disabled')),
        created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        last_login  TEXT
      )`,
      [
        "INSERT INTO users (id, name, email, role, last_login) VALUES ('admin-1', 'Admin', 'admin@example.test', 'admin', '2026-05-05T00:00:00.000Z')",
      ],
    );

    const database = openDatabase(path);
    try {
      assert.ok(columnNames(database).includes('last_login'));
      assert.equal(
        database.prepare("SELECT last_login FROM users WHERE id = 'admin-1'").get().last_login,
        '2026-05-05T00:00:00.000Z',
      );
      assert.equal(database.prepare("SELECT COUNT(*) AS count FROM users").get().count, 1);
      assert.ok(indexNames(database).has('bookings_event_id'), 'the schema step still runs');
    } finally {
      database.close();
    }
  });

  it('migrates a genuine Build 9 role constraint that does not allow admin', () => {
    const path = databasePath('ticketing-safeguard-genuine-build9-');
    createUsersOnlyDatabase(path, BUILD9_USERS_TABLE, [
      "INSERT INTO users (id, name, email, role) VALUES ('org-1', 'Org', 'org@example.test', 'organizer')",
      "INSERT INTO users (id, name, email, role) VALUES ('ada', 'Ada', 'ada@example.test', 'attendee')",
    ]);

    const before = new DatabaseSync(path);
    try {
      assert.deepEqual(roleAllowlist(before), ['organizer', 'attendee', 'staff']);
      assert.throws(
        () =>
          before
            .prepare("INSERT INTO users (id, email, role) VALUES ('x', 'x@example.test', 'admin')")
            .run(),
        /CHECK constraint failed/,
      );
    } finally {
      before.close();
    }

    const database = openDatabase(path);
    try {
      assert.deepEqual(roleAllowlist(database), ['organizer', 'attendee', 'staff', 'admin']);
      assert.deepEqual(
        database.prepare('SELECT id FROM users ORDER BY rowid').all().map((user) => user.id),
        ['org-1', 'ada'],
      );
      database
        .prepare("INSERT INTO users (id, email, role) VALUES ('admin-1', 'admin@example.test', 'admin')")
        .run();
      assert.equal(database.prepare("SELECT role FROM users WHERE id = 'admin-1'").get().role, 'admin');
    } finally {
      database.close();
    }
  });
});

// ---------------------------------------------------------------------------
// The rebuilt table must be exactly the table schema.sql creates for a fresh
// database. Comments, the IF NOT EXISTS clause and the quoting SQLite adds when
// it renames a table are the only differences that may be ignored.
// ---------------------------------------------------------------------------

function normalizeUsersDefinition(sql) {
  return sql
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/CREATE TABLE (?:IF NOT EXISTS )?["'`]?users["'`]?/i, 'CREATE TABLE users')
    .replace(/\s+/g, ' ')
    .replace(/\s*([(),])\s*/g, '$1')
    .trim();
}

describe('users table definition consistency', () => {
  it('rebuilds users into exactly the definition a fresh database receives', () => {
    const fresh = openDatabase();
    let freshSql;
    try {
      freshSql = usersSql(fresh);
    } finally {
      fresh.close();
    }

    const path = databasePath('ticketing-schema-consistency-');
    createPopulatedBuild9Database(path);

    const build9 = new DatabaseSync(path);
    let build9Sql;
    try {
      build9Sql = usersSql(build9);
    } finally {
      build9.close();
    }

    const migrated = openDatabase(path);
    let migratedSql;
    try {
      migratedSql = usersSql(migrated);
    } finally {
      migrated.close();
    }

    // Columns, types, NOT NULL, UNIQUE, CHECK, defaults and the foreign key all
    // have to match; only the differences listed above are normalised away.
    assert.equal(normalizeUsersDefinition(migratedSql), normalizeUsersDefinition(freshSql));

    // The comparison is sensitive rather than vacuous: the pre-migration Build 9
    // definition must not normalise to the same text.
    assert.notEqual(normalizeUsersDefinition(build9Sql), normalizeUsersDefinition(freshSql));

    const definition = normalizeUsersDefinition(freshSql);
    assert.ok(definition.startsWith('CREATE TABLE users('), definition);
    for (const column of [
      'id',
      'name',
      'email',
      'password_hash',
      'role',
      'created_by_organizer_id',
      'status',
      'created_at',
    ]) {
      assert.match(definition, new RegExp(`\\b${column}\\b`));
    }
    assert.match(definition, /'admin'/);
    assert.match(definition, /REFERENCES users\(id\)/);
    assert.match(definition, /NOT NULL DEFAULT 'active'/);
  });
});

describe('users table preflight', () => {
  function tableNamesOf(database) {
    return database
      .prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'index', 'trigger') ORDER BY type, name")
      .all()
      .map((object) => `${object.type}:${object.name}`);
  }

  it('fails startup when the users table is missing required columns and changes nothing', () => {
    const path = databasePath('ticketing-preflight-missing-columns-');
    createUsersOnlyDatabase(
      path,
      `CREATE TABLE users (
        id   TEXT PRIMARY KEY,
        role TEXT CHECK (role IN ('organizer', 'attendee', 'staff'))
      )`,
      ["INSERT INTO users (id, role) VALUES ('org-1', 'organizer')"],
    );

    const before = new DatabaseSync(path);
    let definitionBefore;
    let columnsBefore;
    let objectsBefore;
    let journalModeBefore;
    try {
      definitionBefore = usersSql(before);
      columnsBefore = columnNames(before);
      objectsBefore = tableNamesOf(before);
      journalModeBefore = before.prepare('PRAGMA journal_mode').get().journal_mode;
    } finally {
      before.close();
    }
    assert.equal(journalModeBefore, 'delete');

    const error = openAndCatch(path);
    assert.ok(error, 'startup should have been refused');
    assert.match(
      error.message,
      /The users table is missing required column\(s\): name, email(, created_at)?/,
    );
    assert.match(error.message, /Nothing was changed/);

    // Not a silent skip: nothing was added, rebuilt, renamed or rolled forward.
    const afterFailure = new DatabaseSync(path);
    try {
      assert.equal(usersSql(afterFailure), definitionBefore);
      assert.deepEqual(columnNames(afterFailure), columnsBefore);
      assert.deepEqual(tableNamesOf(afterFailure), objectsBefore);
      assert.equal(afterFailure.prepare("SELECT role FROM users WHERE id = 'org-1'").get().role, 'organizer');
      assert.equal(afterFailure.prepare('PRAGMA journal_mode').get().journal_mode, 'delete');
      assert.equal(
        afterFailure
          .prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE name = 'users_role_migration'")
          .get().count,
        0,
      );
      assert.equal(
        afterFailure
          .prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE name = 'bookings_event_id'")
          .get().count,
        0,
      );
    } finally {
      afterFailure.close();
    }

    // Repeatable, with the same message.
    assert.match(openAndCatch(path).message, /missing required column\(s\)/);
  });

  it('checks the users table before it switches the journal mode to WAL', () => {
    // Both unmigratable shapes are refused before any persistent setting, so the
    // file keeps its original journal mode and no schema object is created.
    const fixtures = [
      {
        prefix: 'ticketing-preflight-wal-missing-',
        ddl: `CREATE TABLE users (
          id   TEXT PRIMARY KEY,
          role TEXT CHECK (role IN ('organizer', 'attendee', 'staff'))
        )`,
      },
      {
        prefix: 'ticketing-preflight-wal-extra-',
        ddl: `${BUILD9_USERS_TABLE.slice(0, -1)}, last_login TEXT )`,
      },
    ];

    for (const fixture of fixtures) {
      const path = databasePath(fixture.prefix);
      createUsersOnlyDatabase(path, fixture.ddl, []);

      const before = new DatabaseSync(path);
      const journalModeBefore = before.prepare('PRAGMA journal_mode').get().journal_mode;
      const objectsBefore = tableNamesOf(before);
      before.close();
      assert.equal(journalModeBefore, 'delete');

      assert.ok(openAndCatch(path), 'startup should have been refused');

      const afterFailure = new DatabaseSync(path);
      try {
        assert.equal(afterFailure.prepare('PRAGMA journal_mode').get().journal_mode, 'delete');
        assert.deepEqual(tableNamesOf(afterFailure), objectsBefore);
      } finally {
        afterFailure.close();
      }
    }

    // Control: a database that passes the preflight does get WAL, so the check
    // above is proving an ordering rather than an unrelated failure.
    const migratablePath = databasePath('ticketing-preflight-wal-migratable-');
    createUsersOnlyDatabase(migratablePath, BUILD9_USERS_TABLE, []);
    const migrated = openDatabase(migratablePath);
    try {
      assert.equal(migrated.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
    } finally {
      migrated.close();
    }
  });
});
