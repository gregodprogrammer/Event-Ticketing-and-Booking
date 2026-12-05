// Build 5: the SQLite repository and the constraints in src/db/schema.sql.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../src/db/connection.js';
import { createMockPaymentGateway } from '../src/lib/mockPaymentGateway.js';
import { createSqliteRepository } from '../src/repositories/sqlite.js';
import { createBookingService } from '../src/services/bookingService.js';
import { createEventService } from '../src/services/eventService.js';

function services(repository) {
  return {
    events: createEventService({ repository }),
    bookings: createBookingService({ repository, paymentGateway: createMockPaymentGateway() }),
  };
}

async function publishedTier(events, tier = {}) {
  const event = await events.createEvent('org-1', { title: 'Lagos Tech Meetup', city: 'Lagos', startsAt: '2026-12-05T17:00:00Z' });
  const added = await events.addTier('org-1', event.id, { name: 'General', priceCents: 500000, capacity: 5, ...tier });
  await events.publishEvent('org-1', event.id);
  return { event, tier: added };
}

describe('SQLite repository', () => {
  it('keeps its data after the database is closed and opened again (a server restart)', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'ticketing-'));
    const path = join(directory, 'ticketing.db');
    try {
      const first = createSqliteRepository({ path });
      const { events, bookings } = services(first);
      const { event, tier } = await publishedTier(events);
      const booking = await bookings.book('ada', { tierId: tier.id, quantity: 2 });
      await bookings.pay('ada', booking.reference, { paymentToken: 'tok_success' });
      first.close();

      const second = createSqliteRepository({ path });
      const again = services(second);
      const view = await again.events.getEvent('someone', event.id);
      assert.equal(view.title, 'Lagos Tech Meetup');
      assert.equal(view.tiers[0].seatsLeft, 3);
      const saved = await again.bookings.getBooking('ada', booking.reference);
      assert.equal(saved.status, 'paid');
      assert.equal(saved.quantity, 2);
      second.close();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('returns records shaped like the in-memory repository, without empty fields', async () => {
    const repository = createSqliteRepository();
    const { events, bookings } = services(repository);
    const { tier } = await publishedTier(events);
    const booking = await bookings.book('ada', { tierId: tier.id, quantity: 1 });
    const stored = await repository.findBookingByReference(booking.reference);
    assert.deepEqual(Object.keys(stored).sort(), [
      'amountCents', 'createdAt', 'eventId', 'id', 'quantity', 'reference', 'status', 'tierId', 'userId',
    ]);
    assert.equal(await repository.findTier('missing'), undefined);
    repository.close();
  });

  it('treats a value that looks like SQL as plain text (placeholders, not string joining)', async () => {
    const repository = createSqliteRepository();
    const { events } = services(repository);
    const title = "Robert'); DROP TABLE events; --";
    const created = await events.createEvent('org-1', { title, city: 'Lagos', startsAt: '2026-12-05T17:00:00Z' });
    assert.equal((await repository.findEvent(created.id)).title, title);
    assert.equal(await repository.findEvent("' OR '1'='1"), undefined);
    assert.equal((await repository.listEvents()).length, 1);
    repository.close();
  });

  it('reserveSeats takes seats only while there is room, and releaseSeats gives them back', async () => {
    const repository = createSqliteRepository();
    const { events } = services(repository);
    const { tier } = await publishedTier(events, { capacity: 3 });
    assert.equal(await repository.reserveSeats(tier.id, 2), true);
    assert.equal(await repository.reserveSeats(tier.id, 2), false);
    assert.equal(await repository.reserveSeats(tier.id, 1), true);
    assert.equal((await repository.findTier(tier.id)).sold, 3);
    assert.equal(await repository.releaseSeats(tier.id, 3), true);
    assert.equal(await repository.releaseSeats(tier.id, 1), false); // never below 0
    assert.equal((await repository.findTier(tier.id)).sold, 0);
    repository.close();
  });
});

describe('database constraints', () => {
  function seededDatabase() {
    const db = openDatabase();
    db.prepare('INSERT INTO users (id) VALUES (?)').run('org-1');
    db.prepare(
      "INSERT INTO events (id, organizer_id, title, city, starts_at) VALUES ('e1', 'org-1', 'T', 'Lagos', '2026-12-05')",
    ).run();
    db.prepare(
      "INSERT INTO ticket_tiers (id, event_id, name, price_cents, capacity) VALUES ('t1', 'e1', 'General', 100, 2)",
    ).run();
    return db;
  }

  it('CHECK refuses to store more seats sold than the capacity, or fewer than 0', () => {
    const db = seededDatabase();
    assert.throws(() => db.prepare("UPDATE ticket_tiers SET sold = 3 WHERE id = 't1'").run(), /CHECK constraint failed/);
    assert.throws(() => db.prepare("UPDATE ticket_tiers SET sold = -1 WHERE id = 't1'").run(), /CHECK constraint failed/);
    db.close();
  });

  it('CHECK refuses money that is not whole cents, and unknown statuses', () => {
    const db = seededDatabase();
    assert.throws(
      () => db.prepare("INSERT INTO ticket_tiers (id, event_id, name, price_cents, capacity) VALUES ('t2', 'e1', 'X', 9.99, 1)").run(),
      /CHECK constraint failed/,
    );
    assert.throws(() => db.prepare("UPDATE events SET status = 'archived' WHERE id = 'e1'").run(), /CHECK constraint failed/);
    db.close();
  });

  it('FOREIGN KEY refuses a booking for a tier that does not exist', () => {
    const db = seededDatabase();
    db.prepare('INSERT INTO users (id) VALUES (?)').run('ada');
    assert.throws(
      () =>
        db
          .prepare(
            `INSERT INTO bookings (id, reference, user_id, event_id, tier_id, quantity, amount_cents, status, created_at)
             VALUES ('b1', 'ABCDEFGH', 'ada', 'e1', 'no-such-tier', 1, 100, 'pending', '2026-01-01')`,
          )
          .run(),
      /FOREIGN KEY constraint failed/,
    );
    db.close();
  });

  it('UNIQUE refuses two bookings with the same reference', () => {
    const db = seededDatabase();
    db.prepare('INSERT INTO users (id) VALUES (?)').run('ada');
    const insert = db.prepare(
      `INSERT INTO bookings (id, reference, user_id, event_id, tier_id, quantity, amount_cents, status, created_at)
       VALUES (?, 'ABCDEFGH', 'ada', 'e1', 't1', 1, 100, 'pending', '2026-01-01')`,
    );
    insert.run('b1');
    assert.throws(() => insert.run('b2'), /UNIQUE constraint failed/);
    db.close();
  });
});

describe('Staff schema', () => {
  it('creates the user lifecycle fields, related tables, foreign keys, and lookup indexes', () => {
    const db = openDatabase();
    try {
      const userColumns = new Map(
        db.prepare('PRAGMA table_info(users)').all().map((column) => [column.name, column]),
      );
      assert.equal(userColumns.get('created_by_organizer_id').notnull, 0);
      assert.equal(userColumns.get('status').notnull, 1);
      assert.equal(userColumns.get('status').dflt_value, "'active'");
      db.prepare("INSERT INTO users (id, role) VALUES ('default-user', 'attendee')").run();
      assert.equal(
        db.prepare("SELECT status FROM users WHERE id = 'default-user'").get().status,
        'active',
      );

      const invitationColumns = db
        .prepare('PRAGMA table_info(staff_invitations)')
        .all()
        .map((column) => column.name);
      assert.deepEqual(invitationColumns, [
        'id',
        'staff_user_id',
        'token_hash',
        'expires_at',
        'used_at',
        'created_at',
      ]);

      const assignmentColumns = db
        .prepare('PRAGMA table_info(event_staff_assignments)')
        .all()
        .map((column) => column.name);
      assert.deepEqual(assignmentColumns, ['staff_user_id', 'event_id', 'assigned_at']);

      const indexes = new Set(
        db
          .prepare("SELECT name FROM sqlite_master WHERE type = 'index'")
          .all()
          .map((index) => index.name),
      );
      assert.ok(indexes.has('staff_invitations_staff_user_id'));
      assert.ok(indexes.has('event_staff_assignments_staff_user_id'));
      assert.ok(indexes.has('event_staff_assignments_event_id'));

      const invitationForeignKeys = db.prepare('PRAGMA foreign_key_list(staff_invitations)').all();
      assert.ok(
        invitationForeignKeys.some(
          (foreignKey) => foreignKey.table === 'users' && foreignKey.from === 'staff_user_id',
        ),
      );

      const assignmentForeignKeys = db.prepare('PRAGMA foreign_key_list(event_staff_assignments)').all();
      assert.ok(
        assignmentForeignKeys.some(
          (foreignKey) => foreignKey.table === 'users' && foreignKey.from === 'staff_user_id',
        ),
      );
      assert.ok(
        assignmentForeignKeys.some(
          (foreignKey) => foreignKey.table === 'events' && foreignKey.from === 'event_id',
        ),
      );
    } finally {
      db.close();
    }
  });

  it('rejects duplicate invitation hashes and invalid invitation foreign keys', () => {
    const db = openDatabase();
    try {
      db.prepare("INSERT INTO users (id, role) VALUES ('staff-1', 'staff')").run();
      const insert = db.prepare(
        `INSERT INTO staff_invitations (id, staff_user_id, token_hash, expires_at)
         VALUES (?, ?, ?, ?)`,
      );
      insert.run('invite-1', 'staff-1', 'hash-1', '2027-01-01T00:00:00.000Z');
      const invitation = db
        .prepare("SELECT used_at, created_at FROM staff_invitations WHERE id = 'invite-1'")
        .get();
      assert.equal(invitation.used_at, null);
      assert.match(invitation.created_at, /^\d{4}-\d{2}-\d{2}T/);

      assert.throws(
        () => insert.run('invite-2', 'staff-1', 'hash-1', '2027-01-01T00:00:00.000Z'),
        /UNIQUE constraint failed/,
      );
      assert.throws(
        () => insert.run('invite-3', 'missing-staff', 'hash-3', '2027-01-01T00:00:00.000Z'),
        /FOREIGN KEY constraint failed/,
      );
    } finally {
      db.close();
    }
  });

  it('rejects duplicate Staff/event pairs and invalid assignment foreign keys', () => {
    const db = openDatabase();
    try {
      db.prepare("INSERT INTO users (id, role) VALUES ('organizer-1', 'organizer')").run();
      db.prepare("INSERT INTO users (id, role) VALUES ('staff-1', 'staff')").run();
      db.prepare(
        `INSERT INTO events (id, organizer_id, title, city, starts_at)
         VALUES ('event-1', 'organizer-1', 'Test event', 'Lagos', '2026-12-05')`,
      ).run();
      const insert = db.prepare(
        `INSERT INTO event_staff_assignments (staff_user_id, event_id)
         VALUES (?, ?)`,
      );
      insert.run('staff-1', 'event-1');
      assert.match(
        db.prepare("SELECT assigned_at FROM event_staff_assignments WHERE staff_user_id = 'staff-1'").get()
          .assigned_at,
        /^\d{4}-\d{2}-\d{2}T/,
      );

      assert.throws(() => insert.run('staff-1', 'event-1'), /UNIQUE constraint failed/);
      assert.throws(() => insert.run('missing-staff', 'event-1'), /FOREIGN KEY constraint failed/);
      assert.throws(() => insert.run('staff-1', 'missing-event'), /FOREIGN KEY constraint failed/);
    } finally {
      db.close();
    }
  });

  it('enforces valid user statuses and the creator foreign key', () => {
    const db = openDatabase();
    try {
      db.prepare("INSERT INTO users (id, role) VALUES ('organizer-1', 'organizer')").run();
      db.prepare(
        `INSERT INTO users (id, role, created_by_organizer_id, status)
         VALUES ('staff-1', 'staff', 'organizer-1', 'pending')`,
      ).run();

      assert.throws(
        () => db.prepare("INSERT INTO users (id, status) VALUES ('bad-status', 'unknown')").run(),
        /CHECK constraint failed/,
      );
      assert.throws(
        () =>
          db
            .prepare(
              `INSERT INTO users (id, role, created_by_organizer_id)
               VALUES ('orphan-staff', 'staff', 'missing-organizer')`,
            )
            .run(),
        /FOREIGN KEY constraint failed/,
      );
    } finally {
      db.close();
    }
  });
});

describe('SQLite Staff persistence', () => {
  it('creates Staff and invalidates only unused invitations within the transaction', async () => {
    const db = openDatabase();
    const repository = createSqliteRepository({ db });
    try {
      await repository.createUser({
        id: 'provision-owner',
        name: 'Provision Owner',
        email: 'provision-owner@example.test',
        passwordHash: 'owner-hash',
        role: 'organizer',
        createdByOrganizerId: null,
        status: 'active',
      });
      db.exec(`
        CREATE TRIGGER seed_staff_invitations
        AFTER INSERT ON users
        WHEN NEW.id = 'provision-trigger-staff'
        BEGIN
          INSERT INTO staff_invitations
            (id, staff_user_id, token_hash, expires_at, used_at, created_at)
          VALUES
            ('trigger-unused', NEW.id, 'trigger-unused-hash', '2027-01-01T00:00:00.000Z',
             NULL, '2026-12-04T10:00:00.000Z'),
            ('trigger-used', NEW.id, 'trigger-used-hash', '2027-01-01T00:00:00.000Z',
             '2026-12-04T11:00:00.000Z', '2026-12-04T10:00:00.000Z');
        END;
      `);

      const result = await repository.createStaffWithInvitation({
        staff: {
          id: 'provision-trigger-staff',
          name: 'Provisioned Staff',
          email: 'provision-trigger-staff@example.test',
          createdByOrganizerId: 'provision-owner',
          passwordHash: null,
          role: 'staff',
          status: 'pending',
        },
        invitation: {
          id: 'provision-trigger-invitation',
          tokenHash: 'provision-trigger-hash',
          expiresAt: '2027-01-01T00:00:00.000Z',
          createdAt: '2026-12-04T10:00:00.000Z',
        },
      });

      assert.equal(result.staff.status, 'pending');
      assert.equal('passwordHash' in result.staff, false);
      assert.equal('tokenHash' in result.invitation, false);
      assert.equal(
        await repository.findStaffInvitationByTokenHash('trigger-unused-hash'),
        undefined,
      );
      assert.equal(
        (await repository.findStaffInvitationByTokenHash('trigger-used-hash')).usedAt,
        '2026-12-04T11:00:00.000Z',
      );
      assert.ok(
        await repository.findStaffInvitationByTokenHash('provision-trigger-hash'),
      );
    } finally {
      repository.close();
    }
  });

  it('rolls back Staff creation when inserting its invitation fails', async () => {
    const db = openDatabase();
    const repository = createSqliteRepository({ db });
    try {
      await repository.createUser({
        id: 'rollback-owner',
        name: 'Rollback Owner',
        email: 'rollback-owner@example.test',
        passwordHash: 'owner-hash',
        role: 'organizer',
        createdByOrganizerId: null,
        status: 'active',
      });
      db.exec(`
        CREATE TRIGGER reject_staff_invitation
        BEFORE INSERT ON staff_invitations
        BEGIN
          SELECT RAISE(ABORT, 'intentional Staff invitation insert failure');
        END;
      `);

      await assert.rejects(
        repository.createStaffWithInvitation({
          staff: {
            id: 'rollback-staff',
            name: 'Rollback Staff',
            email: 'rollback-staff@example.test',
            createdByOrganizerId: 'rollback-owner',
            passwordHash: null,
            role: 'staff',
            status: 'pending',
          },
          invitation: {
            id: 'rollback-invitation',
            tokenHash: 'rollback-token-hash',
            expiresAt: '2027-01-01T00:00:00.000Z',
            createdAt: '2026-12-04T10:00:00.000Z',
          },
        }),
        /intentional Staff invitation insert failure/,
      );
      assert.equal(await repository.findUserById('rollback-staff'), undefined);
      assert.equal(
        await repository.findStaffInvitationByTokenHash('rollback-token-hash'),
        undefined,
      );
    } finally {
      repository.close();
    }
  });

  it('rolls back account activation if consuming the invitation fails', async () => {
    const db = openDatabase();
    const repository = createSqliteRepository({ db });
    try {
      await repository.createUser({
        id: 'atomic-staff',
        name: 'Atomic Staff',
        email: 'atomic-staff@example.test',
        passwordHash: null,
        role: 'staff',
        createdByOrganizerId: null,
        status: 'pending',
      });
      await repository.createStaffInvitation({
        id: 'atomic-invitation',
        staffUserId: 'atomic-staff',
        tokenHash: 'atomic-hash',
        expiresAt: '2027-01-01T00:00:00.000Z',
      });
      db.exec(`
        CREATE TRIGGER reject_invitation_use
        BEFORE UPDATE OF used_at ON staff_invitations
        BEGIN
          SELECT RAISE(ABORT, 'intentional invitation update failure');
        END;
      `);

      await assert.rejects(
        repository.activateStaffFromInvitation({
          tokenHash: 'atomic-hash',
          passwordHash: 'new-password-hash',
          now: '2026-12-04T12:00:00.000Z',
        }),
        /intentional invitation update failure/,
      );
      assert.equal((await repository.findUserById('atomic-staff')).status, 'pending');
      assert.equal((await repository.findUserById('atomic-staff')).passwordHash, null);
      assert.equal(
        (await repository.findStaffInvitationByTokenHash('atomic-hash')).usedAt,
        null,
      );
    } finally {
      repository.close();
    }
  });
});
