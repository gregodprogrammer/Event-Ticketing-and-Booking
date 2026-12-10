// Build 10: the admin role itself — the schema constraint, the token and guard
// allowlists, the migration that admits the new role on an existing Build 9
// database, and the out-of-band provisioning script.

import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase } from '../src/db/connection.js';
import { DomainError } from '../src/domain/errors.js';
import { createAuthGuards } from '../src/http/guards.js';
import { createAccessToken, verifyAccessToken } from '../src/lib/token.js';
import { createMemoryRepository } from '../src/repositories/memory.js';
import { createSqliteRepository } from '../src/repositories/sqlite.js';
import { createTicketingServer } from '../src/server.js';
import { createAdminAccount } from '../scripts/create-admin.js';

const TOKEN_SECRET = 'test-only-access-token-secret';
const ADMIN_PASSWORD = 'a-long-admin-password';

const directories = [];
after(() => {
  for (const directory of directories) rmSync(directory, { recursive: true, force: true });
});

function temporaryDatabase() {
  const directory = mkdtempSync(join(tmpdir(), 'ticketing-admin-'));
  directories.push(directory);
  return { directory, path: join(directory, 'ticketing.db') };
}

// The Build 9 schema exactly as it shipped, produced by taking today's schema
// and putting the old three-role CHECK back.
function legacySchema() {
  return (
    readFileSync(new URL('../src/db/schema.sql', import.meta.url), 'utf8')
      .replace("'organizer', 'attendee', 'staff', 'admin'", "'organizer', 'attendee', 'staff'")
      // The Build 10 dashboard indexes did not exist in Build 9 either.
      .replace(
        /^CREATE INDEX IF NOT EXISTS bookings_(event_id|user_created|event_created|created_at) .*\n/gm,
        '',
      )
  );
}

function createLegacyDatabase(path) {
  const legacy = new DatabaseSync(path);
  try {
    legacy.exec('PRAGMA foreign_keys = ON;');
    legacy.exec(legacySchema());
  } finally {
    legacy.close();
  }
}

describe('admin role plumbing', () => {
  it('signs and verifies an admin access token', () => {
    const token = createAccessToken({ id: 'admin-1', role: 'admin' }, TOKEN_SECRET);
    const claims = verifyAccessToken(token, TOKEN_SECRET);
    assert.equal(claims.sub, 'admin-1');
    assert.equal(claims.role, 'admin');
  });

  it('lets only an admin through requireRole(["admin"])', async () => {
    const repository = createMemoryRepository();
    for (const role of ['admin', 'organizer', 'attendee', 'staff']) {
      await repository.createUser({
        id: `user-${role}`,
        role,
        name: role,
        email: `${role}@example.test`,
        passwordHash: 'x',
        status: 'active',
      });
    }
    const guards = createAuthGuards({ repository, tokenSecret: TOKEN_SECRET });
    const handler = guards.requireRole(['admin'], async ({ user }) => user);

    const context = (role) => ({
      request: {
        headers: {
          authorization: `Bearer ${createAccessToken({ id: `user-${role}`, role }, TOKEN_SECRET)}`,
        },
      },
    });

    assert.deepEqual(await handler(context('admin')), { id: 'user-admin', role: 'admin' });
    for (const role of ['organizer', 'attendee', 'staff']) {
      await assert.rejects(
        handler(context(role)),
        (error) => error instanceof DomainError && error.code === 'FORBIDDEN',
      );
    }
  });

  it('still refuses roles outside the allowlist', async () => {
    const repository = createMemoryRepository();
    await repository.createUser({
      id: 'unknown-role',
      role: 'superuser',
      name: 'Unknown',
      email: 'unknown@example.test',
      passwordHash: 'x',
      status: 'active',
    });
    // A token cannot even be minted for an unsupported role, so no such
    // account can ever authenticate.
    assert.throws(
      () => createAccessToken({ id: 'unknown-role', role: 'superuser' }, TOKEN_SECRET),
      (error) => error instanceof DomainError && error.code === 'VALIDATION',
    );

    // A signed admin token whose account no longer exists is still rejected:
    // the database row, not the token, is the authority.
    const guards = createAuthGuards({ repository, tokenSecret: TOKEN_SECRET });
    const handler = guards.requireRole(['admin'], async () => 'reached');
    await assert.rejects(
      handler({
        request: {
          headers: {
            authorization: `Bearer ${createAccessToken({ id: 'ghost-admin', role: 'admin' }, TOKEN_SECRET)}`,
          },
        },
      }),
      (error) => error instanceof DomainError && error.code === 'UNAUTHENTICATED',
    );
  });

  it('never grants admin through public registration', async () => {
    const repository = createMemoryRepository();
    const server = createTicketingServer({ repository, tokenSecret: TOKEN_SECRET });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    try {
      const response = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'Sneaky',
          email: 'sneaky@example.test',
          password: 'password123',
          role: 'admin',
          status: 'active',
        }),
      });
      assert.equal(response.status, 201);
      const payload = await response.json();
      assert.equal(payload.user.role, 'attendee');
      assert.equal((await repository.findUserById(payload.user.id)).role, 'attendee');
      assert.equal(verifyAccessToken(payload.accessToken, TOKEN_SECRET).role, 'attendee');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

describe('admin role schema and migration', () => {
  it('creates a fresh database that accepts the admin role', async () => {
    const repository = createSqliteRepository();
    try {
      const user = await repository.createUser({
        id: 'fresh-admin',
        name: 'Fresh Admin',
        email: 'fresh@example.test',
        passwordHash: 'x',
        role: 'admin',
        status: 'active',
      });
      assert.equal(user.role, 'admin');
    } finally {
      repository.close();
    }
  });

  it('migrates a Build 9 database, preserving users, bookings and relationships', async () => {
    const { path } = temporaryDatabase();
    createLegacyDatabase(path);

    const legacy = new DatabaseSync(path);
    try {
      legacy.exec('PRAGMA foreign_keys = ON;');
      legacy.exec(`
        INSERT INTO users (id, name, email, password_hash, role, status, created_at) VALUES
          ('legacy-org', 'Legacy Organizer', 'org@example.test', 'org-hash', 'organizer', 'active', '2025-01-01T00:00:00.000Z'),
          ('legacy-attendee', 'Legacy Attendee', 'attendee@example.test', 'attendee-hash', 'attendee', 'active', '2025-01-02T00:00:00.000Z'),
          ('legacy-staff', 'Legacy Staff', 'staff@example.test', 'staff-hash', 'staff', 'pending', '2025-01-03T00:00:00.000Z');
        INSERT INTO events (id, organizer_id, title, city, venue, starts_at, status)
          VALUES ('legacy-event', 'legacy-org', 'Legacy Event', 'Lagos', 'Hall', '2027-01-01T00:00:00.000Z', 'published');
        INSERT INTO ticket_tiers (id, event_id, name, price_cents, capacity, sold)
          VALUES ('legacy-tier', 'legacy-event', 'General', 2500, 10, 1);
        INSERT INTO bookings
          (id, reference, user_id, event_id, tier_id, quantity, amount_cents, status, created_at, paid_at, checked_in_at, checked_in_by)
          VALUES
          ('legacy-booking', 'LEGACY22', 'legacy-attendee', 'legacy-event', 'legacy-tier', 1, 2500, 'checked_in',
           '2026-01-01T00:00:00.000Z', '2026-01-01T00:05:00.000Z', '2026-01-02T10:00:00.000Z', 'legacy-staff');
        INSERT INTO event_staff_assignments (staff_user_id, event_id) VALUES ('legacy-staff', 'legacy-event');
      `);
      // Proof that this really is a pre-Build-10 database.
      assert.throws(
        () =>
          legacy
            .prepare("INSERT INTO users (id, name, email, role) VALUES ('x', 'X', 'x@example.test', 'admin')")
            .run(),
        /CHECK constraint failed/,
      );
    } finally {
      legacy.close();
    }

    const database = openDatabase(path);
    try {
      const users = database
        .prepare('SELECT id, name, email, password_hash, role, status, created_at FROM users ORDER BY rowid')
        .all();
      assert.deepEqual(users.map((user) => user.id), [
        'legacy-org',
        'legacy-attendee',
        'legacy-staff',
      ]);
      assert.deepEqual(users.map((user) => user.role), ['organizer', 'attendee', 'staff']);
      assert.deepEqual(users.map((user) => user.password_hash), [
        'org-hash',
        'attendee-hash',
        'staff-hash',
      ]);
      assert.equal(users[2].status, 'pending');
      assert.equal(users[0].created_at, '2025-01-01T00:00:00.000Z');

      // The whole point of the migration.
      database
        .prepare("INSERT INTO users (id, name, email, role, status) VALUES ('migrated-admin', 'Admin', 'admin@example.test', 'admin', 'active')")
        .run();
      assert.equal(
        database.prepare("SELECT role FROM users WHERE id = 'migrated-admin'").get().role,
        'admin',
      );

      // Bookings, their status and their foreign keys survive.
      const booking = database
        .prepare('SELECT * FROM bookings WHERE reference = ?')
        .get('LEGACY22');
      assert.equal(booking.status, 'checked_in');
      assert.equal(booking.checked_in_by, 'legacy-staff');
      assert.equal(booking.event_id, 'legacy-event');
      assert.equal(
        database
          .prepare('SELECT COUNT(*) AS count FROM bookings JOIN users ON users.id = bookings.user_id WHERE users.email = ?')
          .get('attendee@example.test').count,
        1,
      );
      assert.deepEqual(database.prepare('PRAGMA foreign_key_check').all(), []);

      const selfReference = database
        .prepare('PRAGMA foreign_key_list(users)')
        .all()
        .some((key) => key.table === 'users' && key.from === 'created_by_organizer_id');
      assert.equal(selfReference, true);

      // The temporary table is gone and nothing is left behind.
      assert.equal(
        database
          .prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE name = 'users_role_migration'")
          .get().count,
        0,
      );
      assert.match(
        database.prepare("SELECT sql FROM sqlite_master WHERE name = 'users'").get().sql,
        /.admin./,
      );

      // Additive dashboard indexes are applied to an existing database too.
      const indexes = new Set(
        database
          .prepare("SELECT name FROM sqlite_master WHERE type = 'index'")
          .all()
          .map((index) => index.name),
      );
      for (const name of ['bookings_event_id', 'bookings_event_created']) {
        assert.ok(indexes.has(name), `${name} should exist after migration`);
      }
    } finally {
      database.close();
    }

    // Reopening must not rebuild anything or duplicate rows.
    const reopened = openDatabase(path);
    try {
      assert.equal(reopened.prepare('SELECT COUNT(*) AS count FROM users').get().count, 4);
      assert.equal(reopened.prepare('SELECT COUNT(*) AS count FROM bookings').get().count, 1);
      assert.deepEqual(reopened.prepare('PRAGMA foreign_key_check').all(), []);
    } finally {
      reopened.close();
    }
  });

  it('keeps the existing rollback behaviour when schema initialisation fails', () => {
    const { path } = temporaryDatabase();
    const legacy = new DatabaseSync(path);
    legacy.exec(`
      CREATE TABLE users (
        id TEXT PRIMARY KEY,
        name TEXT,
        email TEXT UNIQUE,
        password_hash TEXT,
        role TEXT CHECK (role IN ('organizer', 'attendee', 'staff')),
        created_by_organizer_id TEXT REFERENCES users (id),
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'pending', 'disabled')),
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );
      CREATE TABLE staff_invitations (id TEXT PRIMARY KEY);
    `);
    const usersBefore = legacy
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'")
      .get().sql;
    legacy.close();

    assert.throws(() => openDatabase(path), /no such column: staff_user_id/);

    const after = new DatabaseSync(path);
    try {
      const columns = after.prepare('PRAGMA table_info(users)').all().map((column) => column.name);
      assert.equal(columns.length, 8);
      assert.equal(
        after.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'").get().sql,
        usersBefore,
      );
      assert.doesNotMatch(usersBefore, /'admin'/);
      assert.equal(
        after.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE name = 'users_role_migration'")
          .get().count,
        0,
      );
    } finally {
      after.close();
    }
  });
});

describe('admin provisioning script', () => {
  const baseEnv = {
    NODE_ENV: 'development',
    ADMIN_NAME: 'Platform Admin',
    ADMIN_EMAIL: 'admin@example.test',
    ADMIN_PASSWORD,
  };

  it('refuses to run in production unless explicitly enabled', async () => {
    const { path } = temporaryDatabase();
    await assert.rejects(
      createAdminAccount({
        env: { ...baseEnv, NODE_ENV: 'production', ADMIN_PROVISIONING_ENABLED: 'false' },
        databasePath: path,
        writeOutput: () => {},
      }),
      (error) => error instanceof DomainError && error.code === 'INVALID_STATE',
    );
    await assert.rejects(
      createAdminAccount({
        env: { ...baseEnv, NODE_ENV: 'test' },
        databasePath: path,
        writeOutput: () => {},
      }),
      (error) => error instanceof DomainError && error.code === 'INVALID_STATE',
    );
  });

  it('creates an admin in development and prints no secrets', async () => {
    const { path } = temporaryDatabase();
    const output = [];
    await createAdminAccount({
      env: baseEnv,
      databasePath: path,
      writeOutput: (line) => output.push(line),
    });

    const payload = JSON.parse(output.join('\n'));
    assert.deepEqual(Object.keys(payload.user).sort(), [
      'createdAt',
      'email',
      'id',
      'name',
      'role',
      'status',
    ]);
    assert.equal(payload.user.role, 'admin');
    assert.equal(payload.user.email, 'admin@example.test');
    assert.equal(output.join('\n').includes('password'), false);

    const repository = createSqliteRepository({ path });
    try {
      const stored = await repository.findUserByEmail('admin@example.test');
      assert.equal(stored.role, 'admin');
      assert.equal(stored.status, 'active');
      assert.equal(typeof stored.passwordHash, 'string');
      assert.notEqual(stored.passwordHash, ADMIN_PASSWORD);
    } finally {
      repository.close();
    }
  });

  it('can be enabled explicitly in production', async () => {
    const { path } = temporaryDatabase();
    await createAdminAccount({
      env: {
        ...baseEnv,
        NODE_ENV: 'production',
        ADMIN_PROVISIONING_ENABLED: 'true',
        ADMIN_EMAIL: 'production-admin@example.test',
      },
      databasePath: path,
      writeOutput: () => {},
    });
    const database = openDatabase(path);
    try {
      assert.equal(
        database.prepare("SELECT role FROM users WHERE email = 'production-admin@example.test'").get().role,
        'admin',
      );
    } finally {
      database.close();
    }
  });

  it('rejects a short password, a bad email and a duplicate account', async () => {
    const { path } = temporaryDatabase();
    await assert.rejects(
      createAdminAccount({
        env: { ...baseEnv, ADMIN_PASSWORD: 'short' },
        databasePath: path,
        writeOutput: () => {},
      }),
      (error) => error instanceof DomainError && error.code === 'VALIDATION',
    );
    await assert.rejects(
      createAdminAccount({
        env: { ...baseEnv, ADMIN_EMAIL: 'not-an-email' },
        databasePath: path,
        writeOutput: () => {},
      }),
      (error) => error instanceof DomainError && error.code === 'VALIDATION',
    );
    await createAdminAccount({ env: baseEnv, databasePath: path, writeOutput: () => {} });
    await assert.rejects(
      createAdminAccount({ env: baseEnv, databasePath: path, writeOutput: () => {} }),
      (error) => error instanceof DomainError && error.code === 'EMAIL_TAKEN',
    );
  });
});
