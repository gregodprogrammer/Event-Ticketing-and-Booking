// Build 10: the attendee, organizer and admin booking dashboards, exercised
// through the real HTTP server. Like the Build 5 API tests, every case runs
// twice: once against the memory repository and once against SQLite, so the two
// implementations cannot drift apart.

import { after, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createTicketingServer } from '../src/server.js';
import { createMemoryRepository } from '../src/repositories/memory.js';
import { createSqliteRepository } from '../src/repositories/sqlite.js';
import { createAccessToken } from '../src/lib/token.js';
import { openDatabase } from '../src/db/connection.js';

const TOKEN_SECRET = 'test-only-access-token-secret';
const REPOSITORIES = { memory: createMemoryRepository, sqlite: createSqliteRepository };

const USERS = [
  ['ada', 'attendee', 'Ada Att', 'ada@example.test'],
  ['bayo', 'attendee', 'Bayo Bello', 'bayo@example.test'],
  ['org-1', 'organizer', 'Organizer One', 'org1@example.test'],
  ['org-2', 'organizer', 'Organizer Two', 'org2@example.test'],
  ['admin-1', 'admin', 'Platform Admin', 'admin@example.test'],
  ['staff-1', 'staff', 'Door Staff', 'staff@example.test'],
];

// Five bookings across two organizers. Timestamps are deliberately out of
// insertion order so sorting cannot pass by accident.
const BOOKINGS = [
  ['AAAA1111', 'ada', 'event-1', 'tier-1', 1, 1000, 'paid', '2026-01-01T10:00:00.000Z', '2026-01-01T10:05:00.000Z'],
  ['BBBB2222', 'ada', 'event-1', 'tier-1', 2, 2000, 'pending', '2026-01-02T10:00:00.000Z'],
  ['CCCC3333', 'bayo', 'event-2', 'tier-2', 1, 3000, 'refunded', '2026-01-03T10:00:00.000Z'],
  ['DDDD4444', 'ada', 'event-2', 'tier-2', 2, 6000, 'cancelled', '2026-01-04T10:00:00.000Z'],
  ['EEEE5555', 'bayo', 'event-1', 'tier-1', 1, 1000, 'paid', '2026-01-05T10:00:00.000Z'],
];

async function seedRepository(repository) {
  for (const [id, role, name, email] of USERS) {
    await repository.createUser({
      id,
      role,
      name,
      email,
      passwordHash: 'test-password-hash',
      status: 'active',
    });
  }
  await repository.insertEvent({
    id: 'event-1',
    organizerId: 'org-1',
    title: 'Lagos Tech Meetup',
    city: 'Lagos',
    venue: 'Landmark Centre',
    startsAt: '2027-01-01T00:00:00.000Z',
    status: 'published',
  });
  await repository.insertEvent({
    id: 'event-2',
    organizerId: 'org-2',
    title: 'Abuja Design Summit',
    city: 'Abuja',
    venue: 'Transcorp Hilton',
    startsAt: '2027-02-01T00:00:00.000Z',
    status: 'published',
  });
  await repository.insertTier({
    id: 'tier-1',
    eventId: 'event-1',
    name: 'General',
    priceCents: 1000,
    capacity: 100,
    sold: 0,
  });
  await repository.insertTier({
    id: 'tier-2',
    eventId: 'event-2',
    name: 'VIP',
    priceCents: 3000,
    capacity: 100,
    sold: 0,
  });

  for (const [reference, userId, eventId, tierId, quantity, amountCents, status, createdAt, paidAt] of BOOKINGS) {
    await repository.insertBooking({
      id: `id-${reference}`,
      reference,
      userId,
      eventId,
      tierId,
      quantity,
      amountCents,
      status,
      createdAt,
      ...(paidAt ? { paidAt } : {}),
    });
  }
  // A real Build 9 check-in, so the checked_in state and its timestamp are real.
  await repository.checkInBooking('EEEE5555', 'event-1', 'staff-1', '2026-01-05T12:00:00.000Z');
}

const references = (body) => body.bookings.map((booking) => booking.reference);

const INTERNAL_FIELDS = [
  'id',
  'userId',
  'organizerId',
  'chargeId',
  'operation',
  'checkedInBy',
  'passwordHash',
];

function assertNoInternalFields(body) {
  for (const booking of body.bookings) {
    for (const field of INTERNAL_FIELDS) {
      assert.equal(field in booking, false, `${field} must never be exposed`);
    }
  }
}

for (const [name, makeRepository] of Object.entries(REPOSITORIES)) {
  describe(`Booking dashboards (${name} repository)`, () => {
    let server;
    let baseUrl;
    let repository;

    beforeEach(async () => {
      if (server) await new Promise((resolve) => server.close(resolve));
      repository = makeRepository();
      await seedRepository(repository);
      server = createTicketingServer({ repository, tokenSecret: TOKEN_SECRET });
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      baseUrl = `http://127.0.0.1:${server.address().port}`;
    });

    after(async () => {
      if (server) await new Promise((resolve) => server.close(resolve));
    });

    async function call(userId, path) {
      const account = await repository.findUserById(userId);
      const token = createAccessToken({ id: account.id, role: account.role }, TOKEN_SECRET);
      const response = await fetch(`${baseUrl}${path}`, {
        headers: { authorization: `Bearer ${token}` },
      });
      return { status: response.status, body: await response.json() };
    }

    async function anonymous(path) {
      const response = await fetch(`${baseUrl}${path}`);
      return { status: response.status, body: await response.json() };
    }

    const assertError = (result, status, code) => {
      assert.equal(result.status, status);
      assert.deepEqual(Object.keys(result.body), ['error']);
      assert.deepEqual(Object.keys(result.body.error), ['code', 'message']);
      assert.equal(result.body.error.code, code);
    };

    describe('GET /api/bookings (attendee)', () => {
      it('returns only the caller’s own bookings, newest first, in a paginated envelope', async () => {
        const result = await call('ada', '/api/bookings');
        assert.equal(result.status, 200);
        assert.deepEqual(Object.keys(result.body).sort(), ['bookings', 'hasMore', 'page', 'pageSize']);
        assert.equal(result.body.page, 1);
        assert.equal(result.body.pageSize, 20);
        assert.equal(result.body.hasMore, false);
        assert.deepEqual(references(result.body), ['DDDD4444', 'BBBB2222', 'AAAA1111']);
        assertNoInternalFields(result.body);
      });

      it('joins event and tier details and hides attendee identity from the attendee view', async () => {
        const result = await call('ada', '/api/bookings');
        const booking = result.body.bookings.find((item) => item.reference === 'AAAA1111');
        assert.equal(booking.eventTitle, 'Lagos Tech Meetup');
        assert.equal(booking.eventStartsAt, '2027-01-01T00:00:00.000Z');
        assert.equal(booking.tierName, 'General');
        assert.equal(booking.status, 'paid');
        assert.equal(booking.amountCents, 1000);
        assert.equal(booking.paidAt, '2026-01-01T10:05:00.000Z');
        assert.equal('attendeeName' in booking, false);
        assert.equal('attendeeEmail' in booking, false);
        assert.equal('organizerId' in booking, false);
      });

      it('filters by status, event, date range and reference prefix', async () => {
        assert.deepEqual(
          references((await call('ada', '/api/bookings?status=paid')).body),
          ['AAAA1111'],
        );
        assert.deepEqual(
          references((await call('ada', '/api/bookings?eventId=event-2')).body),
          ['DDDD4444'],
        );
        assert.deepEqual(
          references((await call('ada', '/api/bookings?q=bb')).body),
          ['BBBB2222'],
        );
        assert.deepEqual(
          references((await call('ada', '/api/bookings?from=2026-01-02T00:00:00.000Z')).body),
          ['DDDD4444', 'BBBB2222'],
        );
        assert.deepEqual(
          references(
            (await call('ada', '/api/bookings?from=2026-01-01T00:00:00.000Z&to=2026-01-02T23:59:59.000Z')).body,
          ),
          ['BBBB2222', 'AAAA1111'],
        );
      });

      it('matches a reference prefix whatever its case, and returns an empty page when nothing matches', async () => {
        // The parser upper-cases the prefix, so a lower-case query still matches
        // the upper-case reference that was stored.
        assert.deepEqual(references((await call('ada', '/api/bookings?q=aaa')).body), ['AAAA1111']);
        assert.deepEqual(references((await call('ada', '/api/bookings?q=AAAA')).body), ['AAAA1111']);
        // Every reference starting with B, not only the caller's first row.
        assert.deepEqual(references((await call('ada', '/api/bookings?q=b')).body), ['BBBB2222']);
        // No dashboard error and no stray rows when the prefix matches nothing.
        const empty = await call('ada', '/api/bookings?q=ZZZZ');
        assert.equal(empty.status, 200);
        assert.deepEqual(empty.body, { bookings: [], page: 1, pageSize: 20, hasMore: false });
        // The prefix never widens the scope: ada has no C booking, Bayo does.
        assert.deepEqual((await call('ada', '/api/bookings?q=C')).body.bookings, []);
        assert.deepEqual(references((await call('bayo', '/api/bookings?q=C')).body), ['CCCC3333']);
      });

      it('pages through the history without gaps or duplicates', async () => {
        const first = await call('ada', '/api/bookings?pageSize=2&page=1');
        assert.deepEqual(references(first.body), ['DDDD4444', 'BBBB2222']);
        assert.equal(first.body.pageSize, 2);
        assert.equal(first.body.hasMore, true);

        const second = await call('ada', '/api/bookings?pageSize=2&page=2');
        assert.deepEqual(references(second.body), ['AAAA1111']);
        assert.equal(second.body.hasMore, false);
      });

      it('validates every query parameter', async () => {
        assertError(await call('ada', '/api/bookings?pageSize=101'), 400, 'VALIDATION');
        assertError(await call('ada', '/api/bookings?pageSize=2.5'), 400, 'VALIDATION');
        assertError(await call('ada', '/api/bookings?page=0'), 400, 'VALIDATION');
        assertError(await call('ada', '/api/bookings?status=unknown'), 400, 'VALIDATION');
        assertError(await call('ada', '/api/bookings?q=%25'), 400, 'VALIDATION');
        assertError(await call('ada', '/api/bookings?from=not-a-date'), 400, 'VALIDATION');
        assertError(await call('ada', '/api/bookings?sort=password_hash'), 400, 'VALIDATION');
        assertError(await call('ada', '/api/bookings?limit=5'), 400, 'VALIDATION');
        // Organizer scoping is implicit and must not be selectable by an attendee.
        assertError(await call('ada', '/api/bookings?organizerId=org-2'), 400, 'VALIDATION');
      });

      it('is Attendee-only and requires authentication', async () => {
        for (const other of ['org-1', 'staff-1', 'admin-1']) {
          assertError(await call(other, '/api/bookings'), 403, 'FORBIDDEN');
        }
        assertError(await anonymous('/api/bookings'), 401, 'UNAUTHENTICATED');
      });

      it('still serves the single-booking route with the same reference', async () => {
        const result = await call('ada', '/api/bookings/AAAA1111');
        assert.equal(result.status, 200);
        assert.equal(result.body.reference, 'AAAA1111');
        assert.equal(result.body.status, 'paid');
      });
    });

    describe('GET /api/organizer/bookings', () => {
      it('returns bookings only for events the organizer owns', async () => {
        const result = await call('org-1', '/api/organizer/bookings');
        assert.equal(result.status, 200);
        assert.deepEqual(references(result.body), ['EEEE5555', 'BBBB2222', 'AAAA1111']);
        assert.equal(result.body.page, 1);
        assert.equal(result.body.pageSize, 20);
        assert.equal(result.body.hasMore, false);
        assertNoInternalFields(result.body);
      });

      it('includes attendee name and email but no payment or ordering internals', async () => {
        const result = await call('org-1', '/api/organizer/bookings?status=paid');
        const booking = result.body.bookings.find((item) => item.reference === 'AAAA1111');
        assert.equal(booking.attendeeName, 'Ada Att');
        assert.equal(booking.attendeeEmail, 'ada@example.test');
        assert.equal(booking.eventId, 'event-1');
        assert.equal(booking.tierName, 'General');
        assert.equal('attendeeId' in booking, false);
        assert.equal('organizerId' in booking, false);
      });

      it('keeps each organizer to their own events', async () => {
        const second = await call('org-2', '/api/organizer/bookings');
        assert.deepEqual(references(second.body), ['DDDD4444', 'CCCC3333']);
      });

      it('filters, sorts and pages within the organizer’s scope', async () => {
        assert.deepEqual(
          references((await call('org-1', '/api/organizer/bookings?eventId=event-2')).body),
          [],
        );
        assert.deepEqual(
          references((await call('org-1', '/api/organizer/bookings?status=checked_in')).body),
          ['EEEE5555'],
        );
        assert.deepEqual(
          references((await call('org-1', '/api/organizer/bookings?sort=amountCents&order=asc')).body),
          ['AAAA1111', 'EEEE5555', 'BBBB2222'],
        );
        const first = await call('org-1', '/api/organizer/bookings?pageSize=2');
        assert.deepEqual(references(first.body), ['EEEE5555', 'BBBB2222']);
        assert.equal(first.body.hasMore, true);
        const second = await call('org-1', '/api/organizer/bookings?pageSize=2&page=2');
        assert.deepEqual(references(second.body), ['AAAA1111']);
        assert.equal(second.body.hasMore, false);
      });

      it('refuses organizer-supplied scoping and bad input', async () => {
        assertError(
          await call('org-1', '/api/organizer/bookings?organizerId=org-2'),
          400,
          'VALIDATION',
        );
        assertError(await call('org-1', '/api/organizer/bookings?pageSize=0'), 400, 'VALIDATION');
        assertError(
          await call('org-1', '/api/organizer/bookings?sort=created_at'),
          400,
          'VALIDATION',
        );
      });

      it('is Organizer-only and requires authentication', async () => {
        for (const other of ['ada', 'staff-1', 'admin-1']) {
          assertError(await call(other, '/api/organizer/bookings'), 403, 'FORBIDDEN');
        }
        assertError(await anonymous('/api/organizer/bookings'), 401, 'UNAUTHENTICATED');
      });
    });

    describe('GET /api/organizer/events/:eventId/bookings', () => {
      it('returns the owned event’s bookings', async () => {
        const result = await call('org-1', '/api/organizer/events/event-1/bookings');
        assert.equal(result.status, 200);
        assert.deepEqual(references(result.body), ['EEEE5555', 'BBBB2222', 'AAAA1111']);
        assert.equal(result.body.bookings[0].attendeeEmail, 'bayo@example.test');
      });

      it('rejects another organizer’s event with FORBIDDEN and an unknown event with NOT_FOUND', async () => {
        assertError(
          await call('org-1', '/api/organizer/events/event-2/bookings'),
          403,
          'FORBIDDEN',
        );
        assertError(
          await call('org-1', '/api/organizer/events/does-not-exist/bookings'),
          404,
          'NOT_FOUND',
        );
      });

      it('supports the same filters and pagination', async () => {
        const result = await call(
          'org-1',
          '/api/organizer/events/event-1/bookings?status=paid&pageSize=1',
        );
        assert.deepEqual(references(result.body), ['AAAA1111']);
        assert.equal(result.body.hasMore, false);

        const checkedIn = await call(
          'org-1',
          '/api/organizer/events/event-1/bookings?status=checked_in',
        );
        assert.deepEqual(references(checkedIn.body), ['EEEE5555']);
        assertError(
          await call('org-1', '/api/organizer/events/event-1/bookings?eventId=event-2'),
          400,
          'VALIDATION',
        );
      });

      it('is Organizer-only and requires authentication', async () => {
        for (const other of ['ada', 'staff-1', 'admin-1']) {
          assertError(
            await call(other, '/api/organizer/events/event-1/bookings'),
            403,
            'FORBIDDEN',
          );
        }
        assertError(
          await anonymous('/api/organizer/events/event-1/bookings'),
          401,
          'UNAUTHENTICATED',
        );
      });
    });

    describe('GET /api/admin/bookings', () => {
      it('returns every booking on the platform, newest first', async () => {
        const result = await call('admin-1', '/api/admin/bookings');
        assert.equal(result.status, 200);
        assert.deepEqual(references(result.body), [
          'EEEE5555',
          'DDDD4444',
          'CCCC3333',
          'BBBB2222',
          'AAAA1111',
        ]);
        assert.equal(result.body.page, 1);
        assert.equal(result.body.pageSize, 20);
        assert.equal(result.body.hasMore, false);
        assertNoInternalFields(result.body);
      });

      it('includes attendee identity but never the organizer id', async () => {
        const result = await call('admin-1', '/api/admin/bookings?q=CCCC');
        const booking = result.body.bookings[0];
        assert.equal(booking.attendeeName, 'Bayo Bello');
        assert.equal(booking.attendeeEmail, 'bayo@example.test');
        assert.equal('organizerId' in booking, false);
        assert.equal(booking.eventTitle, 'Abuja Design Summit');
      });

      it('filters by organizer, attendee, event, status and date', async () => {
        assert.deepEqual(
          references((await call('admin-1', '/api/admin/bookings?organizerId=org-2')).body),
          ['DDDD4444', 'CCCC3333'],
        );
        assert.deepEqual(
          references((await call('admin-1', '/api/admin/bookings?attendeeId=bayo')).body),
          ['EEEE5555', 'CCCC3333'],
        );
        assert.deepEqual(
          references(
            (await call('admin-1', '/api/admin/bookings?eventId=event-1&status=paid')).body,
          ),
          ['AAAA1111'],
        );
        assert.deepEqual(
          references(
            (await call('admin-1', '/api/admin/bookings?from=2026-01-03T00:00:00.000Z')).body,
          ),
          ['EEEE5555', 'DDDD4444', 'CCCC3333'],
        );
      });

      it('sorts by a whitelisted amount and pages correctly', async () => {
        assert.deepEqual(
          references((await call('admin-1', '/api/admin/bookings?sort=amountCents&order=asc')).body),
          ['AAAA1111', 'EEEE5555', 'BBBB2222', 'CCCC3333', 'DDDD4444'],
        );
        const first = await call('admin-1', '/api/admin/bookings?pageSize=2&page=1');
        assert.deepEqual(references(first.body), ['EEEE5555', 'DDDD4444']);
        assert.equal(first.body.hasMore, true);
        const last = await call('admin-1', '/api/admin/bookings?pageSize=2&page=3');
        assert.deepEqual(references(last.body), ['AAAA1111']);
        assert.equal(last.body.hasMore, false);
      });

      it('refuses attendee, organizer and staff accounts', async () => {
        for (const other of ['ada', 'org-1', 'staff-1']) {
          assertError(await call(other, '/api/admin/bookings'), 403, 'FORBIDDEN');
        }
        assertError(await anonymous('/api/admin/bookings'), 401, 'UNAUTHENTICATED');
      });

      it('validates pagination and sorting', async () => {
        assertError(await call('admin-1', '/api/admin/bookings?pageSize=101'), 400, 'VALIDATION');
        assertError(await call('admin-1', '/api/admin/bookings?page=-1'), 400, 'VALIDATION');
        assertError(
          await call('admin-1', '/api/admin/bookings?sort=reference%3B%20DROP'),
          400,
          'VALIDATION',
        );
        assertError(await call('admin-1', '/api/admin/bookings?order=sideways'), 400, 'VALIDATION');
      });
    });
  });
}

// Records the SQL the repository builds, and the values it binds, without
// changing what the repository does.
function trackingDatabase(database) {
  const statements = [];
  const proxy = new Proxy(database, {
    get(target, property) {
      if (property !== 'prepare') {
        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      }
      return (sql) => {
        const statement = target.prepare(sql);
        const record = { sql, parameters: [] };
        statements.push(record);
        return {
          all: (...parameters) => {
            record.parameters = parameters;
            return statement.all(...parameters);
          },
          get: (...parameters) => statement.get(...parameters),
          run: (...parameters) => statement.run(...parameters),
        };
      };
    },
  });
  return { proxy, statements };
}

const SORT_QUERY = {
  filters: {},
  sort: 'createdAt',
  order: 'desc',
  limit: 21,
  offset: 0,
};

describe('booking dashboard indexes', () => {
  it('creates the list indexes on a fresh database', () => {
    const database = openDatabase();
    try {
      const indexes = new Set(
        database
          .prepare("SELECT name FROM sqlite_master WHERE type = 'index'")
          .all()
          .map((index) => index.name),
      );
      for (const name of [
        'bookings_event_id',
        'bookings_user_created',
        'bookings_event_created',
        'bookings_created_at',
      ]) {
        assert.ok(indexes.has(name), `${name} should exist`);
      }
    } finally {
      database.close();
    }
  });

  it('uses the reference index for a prefix search instead of scanning bookings', async () => {
    const database = openDatabase();
    try {
      const { proxy, statements } = trackingDatabase(database);
      const repository = createSqliteRepository({ db: proxy });

      await repository.listBookingsForAdmin({
        ...SORT_QUERY,
        filters: { referencePrefix: 'AAAA' },
      });

      const prefixQueries = statements.filter((record) => record.sql.includes('GLOB'));
      assert.equal(prefixQueries.length, 1, 'the prefix filter should build one GLOB query');
      const [{ sql, parameters }] = prefixQueries;

      // The repository asks for a literal prefix with the index-friendly
      // operator, not a case-insensitive LIKE scan.
      assert.match(sql, /bookings\.reference GLOB \?/);
      assert.doesNotMatch(sql, /\bLIKE\b/);
      assert.equal(parameters[0], 'AAAA*');

      // The plan below is the plan for the statement and the values above.
      const plan = database
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all(...parameters)
        .map((row) => row.detail);

      assert.ok(
        plan.some(
          (detail) => /SEARCH bookings USING INDEX/.test(detail) && /reference>\?/.test(detail),
        ),
        `expected an index range search on reference, got: ${plan.join(' | ')}`,
      );
      assert.equal(
        plan.some((detail) => /^SCAN bookings$/i.test(detail)),
        false,
        `the prefix search must not scan bookings: ${plan.join(' | ')}`,
      );
    } finally {
      database.close();
    }
  });

  it('never turns an unknown sort key into a SQL column', async () => {
    const database = openDatabase();
    try {
      const { proxy, statements } = trackingDatabase(database);
      const repository = createSqliteRepository({ db: proxy });

      for (const sort of ['constructor', 'toString', '__proto__']) {
        statements.length = 0;
        await repository.listBookingsForAdmin({ ...SORT_QUERY, sort });

        const [query] = statements.filter((record) => record.sql.includes('ORDER BY'));
        assert.ok(query, `a list query should run for sort=${sort}`);
        // Inherited keys are ignored and the default column is used instead.
        assert.match(
          query.sql,
          /ORDER BY \(bookings\.created_at IS NULL\) ASC, bookings\.created_at DESC/,
        );
        for (const forbidden of ['constructor', 'toString', '__proto__', 'function']) {
          assert.doesNotMatch(query.sql, new RegExp(forbidden));
        }
      }
    } finally {
      database.close();
    }
  });
});
