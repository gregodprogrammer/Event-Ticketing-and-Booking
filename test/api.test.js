// API-level tests: start the real server on a free port and talk to it with fetch.
// One test (or more) for every acceptance criterion of S02 to S07.
// Build 5: the whole suite runs twice, once per repository, so SQLite must
// behave exactly like the in-memory version.

import { after, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createTicketingServer } from '../src/server.js';
import { createMockPaymentGateway } from '../src/lib/mockPaymentGateway.js';
import { createMemoryRepository } from '../src/repositories/memory.js';
import { createSqliteRepository } from '../src/repositories/sqlite.js';
import { createAccessToken } from '../src/lib/token.js';

const ORGANIZER = 'org-1';
const OTHER_ORGANIZER = 'org-2';
const ADA = 'ada';
const BAYO = 'bayo';
const TOKEN_SECRET = 'test-only-access-token-secret';

const REPOSITORIES = { memory: createMemoryRepository, sqlite: createSqliteRepository };

for (const [name, makeRepository] of Object.entries(REPOSITORIES)) {
  describe(`REST API (${name} repository)`, () => {
    let server;
    let baseUrl;
    let gateway;
    let repository;

    // A fresh server for every test, so no test depends on another.
    beforeEach(async () => {
      if (server) await new Promise((resolve) => server.close(resolve));
      gateway = createMockPaymentGateway();
      repository = makeRepository();
      server = createTicketingServer({
        repository,
        paymentGateway: gateway,
        tokenSecret: TOKEN_SECRET,
      });
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      baseUrl = `http://127.0.0.1:${server.address().port}`;
    });

    after(async () => {
      if (server) await new Promise((resolve) => server.close(resolve));
    });

    async function call(method, path, { user, body, headers = {} } = {}) {
      const requestHeaders = { ...headers };
      if (user) {
        const principal =
          typeof user === 'string'
            ? {
                id: user,
                role: user === ORGANIZER || user === OTHER_ORGANIZER ? 'organizer' : 'attendee',
              }
            : user;
        if (!(await repository.findUserById(principal.id))) {
          await repository.createUser({
            id: principal.id,
            name: `Test ${principal.id}`,
            email: `${principal.id}@example.test`,
            passwordHash: 'test-password-hash',
            role: principal.role,
            status: 'active',
          });
        }

        requestHeaders.authorization = `Bearer ${createAccessToken(principal, TOKEN_SECRET)}`;
      }
      if (body !== undefined) requestHeaders['content-type'] = 'application/json';
      const response = await fetch(`${baseUrl}${path}`, {
        method,
        headers: requestHeaders,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: response.status, body: await response.json() };
    }

    const assertError = (result, status, code) => {
      assert.equal(result.status, status);
      // Every error has exactly the same shape.
      assert.deepEqual(Object.keys(result.body), ['error']);
      assert.deepEqual(Object.keys(result.body.error), ['code', 'message']);
      assert.equal(result.body.error.code, code);
    };

    async function createEvent(overrides = {}) {
      const result = await call('POST', '/api/events', {
        user: ORGANIZER,
        body: { title: 'Lagos Tech Meetup', city: 'Lagos', venue: 'Landmark Centre', startsAt: '2026-12-05T17:00:00Z', ...overrides },
      });
      assert.equal(result.status, 201);
      return result.body;
    }

    async function addTier(eventId, tier = {}) {
      const result = await call('POST', `/api/events/${eventId}/tiers`, {
        user: ORGANIZER,
        body: { name: 'General', priceCents: 500000, capacity: 100, ...tier },
      });
      assert.equal(result.status, 201);
      return result.body;
    }

    async function publishedEventWithTier(tier, event) {
      const created = await createEvent(event);
      const added = await addTier(created.id, tier);
      assert.equal((await call('POST', `/api/events/${created.id}/publish`, { user: ORGANIZER })).status, 200);
      return { event: created, tier: added };
    }

    async function book(user, tierId, quantity) {
      return call('POST', '/api/bookings', { user, body: { tierId, quantity } });
    }

    const pay = (user, reference, paymentToken = 'tok_success') =>
      call('POST', `/api/bookings/${reference}/pay`, { user, body: { paymentToken } });

    describe('provision Staff', () => {
      it('requires authentication', async () => {
        assertError(
          await call('POST', '/api/staff', {
            body: { name: 'Casey Staff', email: 'casey@example.test' },
          }),
          401,
          'UNAUTHENTICATED',
        );
      });

      it('rejects Attendees and Staff', async () => {
        assertError(
          await call('POST', '/api/staff', {
            user: ADA,
            body: { name: 'Casey Staff', email: 'casey@example.test' },
          }),
          403,
          'FORBIDDEN',
        );
        assertError(
          await call('POST', '/api/staff', {
            user: { id: 'existing-staff', role: 'staff' },
            body: { name: 'Casey Staff', email: 'casey@example.test' },
          }),
          403,
          'FORBIDDEN',
        );
      });

      it('allows an active Organizer and returns the token, expiry, and safe Staff summary', async () => {
        const startedAt = Date.now();
        const result = await call('POST', '/api/staff', {
          user: ORGANIZER,
          body: { name: 'Casey Staff', email: 'casey@example.test' },
        });
        const finishedAt = Date.now();

        assert.equal(result.status, 201);
        assert.deepEqual(Object.keys(result.body).sort(), [
          'expiresAt',
          'invitationToken',
          'staff',
        ]);
        assert.equal(typeof result.body.invitationToken, 'string');
        assert.match(result.body.invitationToken, /^[A-Za-z0-9_-]{43}$/);
        const expiry = Date.parse(result.body.expiresAt);
        assert.ok(Number.isFinite(expiry));
        assert.ok(expiry >= startedAt + 24 * 60 * 60 * 1000);
        assert.ok(expiry <= finishedAt + 24 * 60 * 60 * 1000);
        assert.equal(result.body.staff.name, 'Casey Staff');
        assert.equal(result.body.staff.email, 'casey@example.test');
        assert.equal(result.body.staff.role, 'staff');
        assert.equal(result.body.staff.status, 'pending');
        assert.equal('passwordHash' in result.body.staff, false);
        assert.equal('tokenHash' in result.body.staff, false);
        assert.equal(JSON.stringify(result.body).includes('passwordHash'), false);
        assert.equal(JSON.stringify(result.body).includes('tokenHash'), false);
      });

      it('uses the authenticated Organizer instead of privileged request fields', async () => {
        const result = await call('POST', '/api/staff', {
          user: ORGANIZER,
          body: {
            name: 'Spoofed Staff',
            email: 'spoofed-staff@example.test',
            organizerId: OTHER_ORGANIZER,
            createdByOrganizerId: OTHER_ORGANIZER,
            role: 'organizer',
            passwordHash: 'untrusted-password-hash',
          },
        });
        const storedStaff = await repository.findUserById(result.body.staff.id);

        assert.equal(result.status, 201);
        assert.equal(storedStaff.createdByOrganizerId, ORGANIZER);
        assert.equal(storedStaff.role, 'staff');
        assert.equal(storedStaff.status, 'pending');
        assert.equal(storedStaff.passwordHash, null);
      });

      it('allows an Organizer to renew an existing pending Staff invitation', async () => {
        const created = await call('POST', '/api/staff', {
          user: ORGANIZER,
          body: { name: 'Renewal Staff', email: 'renewal@example.test' },
        });

        const renewed = await call(
          'POST',
          `/api/staff/${created.body.staff.id}/invitation`,
          { user: ORGANIZER },
        );

        assert.equal(renewed.status, 200);
        assert.equal(renewed.body.staff.id, created.body.staff.id);
        assert.notEqual(
          renewed.body.invitationToken,
          created.body.invitationToken,
        );
        assert.equal(renewed.body.staff.status, 'pending');
      });

      it('requires authentication to renew a Staff invitation', async () => {
        assertError(
          await call('POST', '/api/staff/unknown-staff/invitation'),
          401,
          'UNAUTHENTICATED',
        );
      });

      it('prevents another Organizer from renewing a Staff invitation', async () => {
        const created = await call('POST', '/api/staff', {
          user: ORGANIZER,
          body: { name: 'Protected Staff', email: 'protected@example.test' },
        });

        assertError(
          await call(
            'POST',
            `/api/staff/${created.body.staff.id}/invitation`,
            { user: OTHER_ORGANIZER },
          ),
          403,
          'FORBIDDEN',
        );
      });

      it('rejects a disabled Organizer', async () => {
        await repository.createUser({
          id: 'disabled-staff-organizer',
          name: 'Disabled Organizer',
          email: 'disabled-staff-organizer@example.test',
          passwordHash: 'disabled-organizer-password-hash',
          role: 'organizer',
          status: 'disabled',
        });

        assertError(
          await call('POST', '/api/staff', {
            user: { id: 'disabled-staff-organizer', role: 'organizer' },
            body: { name: 'Casey Staff', email: 'casey@example.test' },
          }),
          401,
          'UNAUTHENTICATED',
        );
      });

      it('returns the established conflict for a duplicate email', async () => {
        const first = await call('POST', '/api/staff', {
          user: ORGANIZER,
          body: { name: 'First Staff', email: 'duplicate-staff@example.test' },
        });
        assert.equal(first.status, 201);

        assertError(
          await call('POST', '/api/staff', {
            user: ORGANIZER,
            body: { name: 'Second Staff', email: 'DUPLICATE-STAFF@example.test' },
          }),
          409,
          'EMAIL_TAKEN',
        );
      });

      it('returns the established validation response for invalid input', async () => {
        for (const body of [
          { name: ' ', email: 'casey@example.test' },
          { name: 'Casey Staff', email: 'not-an-email' },
        ]) {
          assertError(
            await call('POST', '/api/staff', { user: ORGANIZER, body }),
            400,
            'VALIDATION',
          );
        }
      });

      it('does not expose an unapproved Staff listing endpoint', async () => {
        assertError(await call('GET', '/api/staff'), 404, 'NOT_FOUND');
      });
    });

    describe('S02 create an event', () => {
      it('saves a draft with a new id that is not on the public list', async () => {
        const event = await createEvent();
        assert.equal(event.status, 'draft');
        assert.match(event.id, /^[0-9a-f-]{36}$/);
        assert.equal(event.organizerId, ORGANIZER);
        const list = await call('GET', '/api/events');
        assert.deepEqual(list.body.events, []);
      });

      for (const [label, body] of [
        ['a missing title', { title: '' }],
        ['a missing city', { city: undefined }],
        ['a date that is not a real date', { startsAt: 'not-a-date' }],
      ]) {
        it(`rejects ${label} with VALIDATION and saves nothing`, async () => {
          const result = await call('POST', '/api/events', {
            user: ORGANIZER,
            body: { title: 'T', city: 'Lagos', startsAt: '2026-12-05', ...body },
          });
          assertError(result, 400, 'VALIDATION');
          // Prove nothing was saved: a valid event can be created and is the only one.
          const event = await createEvent();
          await addTier(event.id);
          await call('POST', `/api/events/${event.id}/publish`, { user: ORGANIZER });
          assert.equal((await call('GET', '/api/events')).body.events.length, 1);
        });
      }

      it('requires a Bearer access token', async () => {
        const result = await call('POST', '/api/events', { body: { title: 'T', city: 'Lagos', startsAt: '2026-12-05' } });
        assertError(result, 401, 'UNAUTHENTICATED');
      });

      it('rejects invalid and expired Bearer tokens', async () => {
        const body = { title: 'T', city: 'Lagos', startsAt: '2026-12-05' };
        assertError(
          await call('POST', '/api/events', { headers: { authorization: 'Bearer invalid.token' }, body }),
          401,
          'UNAUTHENTICATED',
        );

        const expiredToken = createAccessToken(
          { id: ORGANIZER, role: 'organizer' },
          TOKEN_SECRET,
          60,
          1_000_000_000,
        );
        assertError(
          await call('POST', '/api/events', { headers: { authorization: `Bearer ${expiredToken}` }, body }),
          401,
          'UNAUTHENTICATED',
        );
      });

      it('allows only Organizers to create events and ignores a forged x-user-id', async () => {
        const body = { title: 'T', city: 'Lagos', startsAt: '2026-12-05' };
        const created = await call('POST', '/api/events', {
          user: ORGANIZER,
          headers: { 'x-user-id': 'forged-user' },
          body,
        });
        assert.equal(created.status, 201);
        assert.equal(created.body.organizerId, ORGANIZER);

        assertError(
          await call('POST', '/api/events', {
            user: ADA,
            headers: { 'x-user-id': ORGANIZER },
            body,
          }),
          403,
          'FORBIDDEN',
        );
        assertError(
          await call('POST', '/api/events', {
            user: { id: 'staff-1', role: 'staff' },
            body,
          }),
          403,
          'FORBIDDEN',
        );
      });

      it('rejects a body that is not a JSON object', async () => {
        assertError(await call('POST', '/api/events', { user: ORGANIZER, body: [1, 2] }), 400, 'VALIDATION');
        assertError(await call('POST', '/api/events', { user: ORGANIZER }), 400, 'VALIDATION');
      });
    });

    describe('S03 add ticket tiers', () => {
      it('saves a tier with 0 sold and every seat left', async () => {
        const event = await createEvent();
        const tier = await addTier(event.id, { name: 'General', priceCents: 500000, capacity: 100 });
        assert.equal(tier.sold, 0);
        assert.equal(tier.seatsLeft, 100);
        assert.equal(tier.priceCents, 500000);
      });

      it('rejects a price that is not a whole number, or a capacity below 1', async () => {
        const event = await createEvent();
        for (const body of [
          { name: 'VIP', priceCents: 199.99, capacity: 5 },
          { name: 'VIP', priceCents: '500', capacity: 5 },
          { name: 'VIP', priceCents: 500, capacity: 0 },
        ]) {
          assertError(await call('POST', `/api/events/${event.id}/tiers`, { user: ORGANIZER, body }), 400, 'VALIDATION');
        }
      });

      it('rejects an event id that does not exist with NOT_FOUND', async () => {
        const result = await call('POST', '/api/events/no-such-event/tiers', {
          user: ORGANIZER,
          body: { name: 'General', priceCents: 100, capacity: 1 },
        });
        assertError(result, 404, 'NOT_FOUND');
      });

      it('only lets the organizer of the event add tiers', async () => {
        const event = await createEvent();
        const result = await call('POST', `/api/events/${event.id}/tiers`, {
          user: ADA,
          body: { name: 'General', priceCents: 100, capacity: 1 },
        });
        assertError(result, 403, 'FORBIDDEN');
        assertError(
          await call('POST', `/api/events/${event.id}/tiers`, {
            user: OTHER_ORGANIZER,
            body: { name: 'General', priceCents: 100, capacity: 1 },
          }),
          403,
          'FORBIDDEN',
        );
      });
    });

    describe('S04 publish and unpublish', () => {
      it('publishing puts the event on the public list, unpublishing takes it off', async () => {
        const { event } = await publishedEventWithTier();
        assert.deepEqual((await call('GET', '/api/events')).body.events.map((e) => e.id), [event.id]);

        const result = await call('POST', `/api/events/${event.id}/unpublish`, { user: ORGANIZER });
        assert.equal(result.body.status, 'draft');
        assert.deepEqual((await call('GET', '/api/events')).body.events, []);
      });

      it('cannot publish an event with no tiers', async () => {
        const event = await createEvent();
        assertError(await call('POST', `/api/events/${event.id}/publish`, { user: ORGANIZER }), 409, 'INVALID_STATE');
      });

      it('only the organizer can publish', async () => {
        const event = await createEvent();
        await addTier(event.id);
        assertError(await call('POST', `/api/events/${event.id}/publish`, { user: ADA }), 403, 'FORBIDDEN');
      });

      it('keeps drafts private to their Organizer owner while published events remain public', async () => {
        const event = await createEvent();
        assertError(await call('GET', `/api/events/${event.id}`), 404, 'NOT_FOUND');
        assertError(await call('GET', `/api/events/${event.id}`, { user: ADA }), 404, 'NOT_FOUND');
        const staleRole = await call('GET', `/api/events/${event.id}`, {
          user: { id: ORGANIZER, role: 'attendee' },
        });
        assert.equal(staleRole.status, 200);
        assert.equal(staleRole.body.organizerId, ORGANIZER);
        assertError(await call('GET', `/api/events/${event.id}`, { user: OTHER_ORGANIZER }), 404, 'NOT_FOUND');
        assert.equal((await call('GET', `/api/events/${event.id}`, { user: ORGANIZER })).status, 200);

        const published = await publishedEventWithTier();
        assert.equal((await call('GET', `/api/events/${published.event.id}`)).status, 200);
      });

      it('rejects an invalid supplied token even when viewing a public event', async () => {
        const { event } = await publishedEventWithTier();
        assertError(
          await call('GET', `/api/events/${event.id}`, {
            headers: { authorization: 'Bearer invalid.token' },
          }),
          401,
          'UNAUTHENTICATED',
        );
      });
    });

    describe('S05 search, filter and sort', () => {
      beforeEach(async () => {
        await publishedEventWithTier({ priceCents: 300000 }, { title: 'Lagos Tech Meetup', city: 'Lagos', startsAt: '2026-12-05T17:00:00Z' });
        await publishedEventWithTier({ priceCents: 100000 }, { title: 'Abuja Jazz Night', city: 'Abuja', startsAt: '2026-12-05T19:00:00Z' });
        await publishedEventWithTier({ priceCents: 900000 }, { title: 'Lagos Art Fair', city: 'Lagos', startsAt: '2026-12-05T17:00:00Z' });
      });

      const titles = (result) => result.body.events.map((event) => event.title);

      it('searches by text, ignoring case', async () => {
        assert.deepEqual(titles(await call('GET', '/api/events?q=JAZZ')), ['Abuja Jazz Night']);
      });

      it('filters by city, ignoring case', async () => {
        assert.deepEqual(titles(await call('GET', '/api/events?city=lagos&sort=date')), ['Lagos Art Fair', 'Lagos Tech Meetup']);
      });

      it('filters by maximum price and sorts cheapest first', async () => {
        assert.deepEqual(titles(await call('GET', '/api/events?maxPriceCents=500000&sort=price')), [
          'Abuja Jazz Night',
          'Lagos Tech Meetup',
        ]);
      });

      it('sorts by date, with same-time events in title order', async () => {
        assert.deepEqual(titles(await call('GET', '/api/events?sort=date')), [
          'Lagos Art Fair',
          'Lagos Tech Meetup',
          'Abuja Jazz Night',
        ]);
      });

      it('includes the whole day when filtering up to a date', async () => {
        assert.equal(titles(await call('GET', '/api/events?to=2026-12-05')).length, 3);
        assert.equal(titles(await call('GET', '/api/events?to=2026-12-04')).length, 0);
      });

      for (const query of ['from=yesterday', 'maxPriceCents=12.5', 'maxPriceCents=abc', 'sort=random']) {
        it(`rejects ${query} with VALIDATION`, async () => {
          assertError(await call('GET', `/api/events?${query}`), 400, 'VALIDATION');
        });
      }
    });

    describe('S06 book tickets', () => {
      it('requires an authenticated Attendee and rejects an Organizer', async () => {
        const { tier } = await publishedEventWithTier();
        assertError(
          await call('POST', '/api/bookings', { body: { tierId: tier.id, quantity: 1 } }),
          401,
          'UNAUTHENTICATED',
        );
        assertError(await book(ORGANIZER, tier.id, 1), 403, 'FORBIDDEN');
      });

      it('creates a pending booking priced in whole cents and reduces the seats left', async () => {
        const { event, tier } = await publishedEventWithTier({ priceCents: 2500, capacity: 3 });
        const result = await book(ADA, tier.id, 2);
        assert.equal(result.status, 201);
        assert.equal(result.body.status, 'pending');
        assert.equal(result.body.quantity, 2);
        assert.equal(result.body.amountCents, 5000);
        assert.match(result.body.reference, /^[A-Z2-9]{8}$/);
        assert.equal('userId' in result.body, false);

        const view = await call('GET', `/api/events/${event.id}`);
        assert.equal(view.body.tiers[0].seatsLeft, 1);
      });

      it('uses the verified Attendee identity instead of a forged x-user-id when booking', async () => {
        const { tier } = await publishedEventWithTier();
        const booking = await call('POST', '/api/bookings', {
          user: ADA,
          headers: { 'x-user-id': BAYO },
          body: { tierId: tier.id, quantity: 1 },
        });
        assert.equal(booking.status, 201);
        assert.equal((await call('GET', `/api/bookings/${booking.body.reference}`, { user: ADA })).status, 200);
        assertError(
          await call('GET', `/api/bookings/${booking.body.reference}`, { user: BAYO }),
          403,
          'FORBIDDEN',
        );
      });

      it('rejects booking more seats than are left with SOLD_OUT and changes nothing', async () => {
        const { event, tier } = await publishedEventWithTier({ capacity: 3 });
        await book(ADA, tier.id, 2);
        assertError(await book(BAYO, tier.id, 2), 409, 'SOLD_OUT');
        assert.equal((await call('GET', `/api/events/${event.id}`)).body.tiers[0].seatsLeft, 1);
      });

      for (const quantity of [0, -1, 1.5, 11, '2']) {
        it(`rejects quantity ${JSON.stringify(quantity)} with VALIDATION`, async () => {
          const { tier } = await publishedEventWithTier();
          assertError(await book(ADA, tier.id, quantity), 400, 'VALIDATION');
        });
      }

      it('rejects an unknown tier with NOT_FOUND and a draft event with INVALID_STATE', async () => {
        assertError(await book(ADA, 'no-such-tier', 1), 404, 'NOT_FOUND');
        const draft = await createEvent();
        const tier = await addTier(draft.id);
        assertError(await book(ADA, tier.id, 1), 409, 'INVALID_STATE');
      });
    });

    describe('S07 pay for a booking (mock payment)', () => {
      async function pendingBooking() {
        const { tier } = await publishedEventWithTier({ priceCents: 2500, capacity: 5 });
        return (await book(ADA, tier.id, 2)).body;
      }

      it('a valid mock card makes the booking paid and shows the reference', async () => {
        const booking = await pendingBooking();
        const result = await pay(ADA, booking.reference);
        assert.equal(result.status, 200);
        assert.equal(result.body.status, 'paid');
        assert.equal(result.body.reference, booking.reference);
        assert.equal(gateway.chargeCount, 1);
      });

      it('a declined card returns PAYMENT_DECLINED, the booking stays pending, and a retry works', async () => {
        const booking = await pendingBooking();
        assertError(await pay(ADA, booking.reference, 'tok_declined'), 402, 'PAYMENT_DECLINED');
        assert.equal((await call('GET', `/api/bookings/${booking.reference}`, { user: ADA })).body.status, 'pending');
        assert.equal(gateway.chargeCount, 0);
        assert.equal((await pay(ADA, booking.reference)).body.status, 'paid');
      });

      it('paying a cancelled booking is rejected with INVALID_TRANSITION', async () => {
        const booking = await pendingBooking();
        assert.equal((await call('POST', `/api/bookings/${booking.reference}/cancel`, { user: ADA })).status, 200);
        assertError(await pay(ADA, booking.reference), 409, 'INVALID_TRANSITION');
        assert.equal(gateway.chargeCount, 0);
      });

      it('paying twice is rejected and the card is charged only once', async () => {
        const booking = await pendingBooking();
        await pay(ADA, booking.reference);
        assertError(await pay(ADA, booking.reference), 409, 'INVALID_TRANSITION');
        assert.equal(gateway.chargeCount, 1);
      });

      it('two pay requests at the same moment still charge only once', async () => {
        const slowGateway = createMockPaymentGateway({ delayMs: 20 });
        await new Promise((resolve) => server.close(resolve));
        repository = makeRepository();
        server = createTicketingServer({
          repository,
          paymentGateway: slowGateway,
          tokenSecret: TOKEN_SECRET,
        });
        await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
        baseUrl = `http://127.0.0.1:${server.address().port}`;

        const booking = await pendingBooking();
        const results = await Promise.all([pay(ADA, booking.reference), pay(ADA, booking.reference)]);
        assert.ok(results.every((result) => result.status === 200 || result.status === 409));
        assert.equal(slowGateway.chargeCount, 1);
      });

      it('only the person who made the booking can pay for it', async () => {
        const booking = await pendingBooking();
        assertError(await pay(BAYO, booking.reference), 403, 'FORBIDDEN');
        assertError(await pay(undefined, booking.reference), 401, 'UNAUTHENTICATED');
      });

      it('only the Attendee who made the booking can view it', async () => {
        const booking = await pendingBooking();
        assert.equal((await call('GET', `/api/bookings/${booking.reference}`, { user: ADA })).status, 200);
        assertError(await call('GET', `/api/bookings/${booking.reference}`, { user: BAYO }), 403, 'FORBIDDEN');
      });

      it('requires a payment token and an existing booking', async () => {
        const booking = await pendingBooking();
        assertError(await call('POST', `/api/bookings/${booking.reference}/pay`, { user: ADA, body: {} }), 400, 'VALIDATION');
        assertError(await pay(ADA, 'NOPE2345'), 404, 'NOT_FOUND');
      });
    });

    describe('cancel an unpaid booking', () => {
      it('cancels a pending booking and frees its seats', async () => {
        const { event, tier } = await publishedEventWithTier({ capacity: 3 });
        const booking = (await book(ADA, tier.id, 3)).body;
        const result = await call('POST', `/api/bookings/${booking.reference}/cancel`, { user: ADA });
        assert.equal(result.body.status, 'cancelled');
        assert.equal((await call('GET', `/api/events/${event.id}`)).body.tiers[0].seatsLeft, 3);
      });

      it('refunds a paid booking once and rejects a repeated cancellation', async () => {
        const startsAt = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000).toISOString();
        const { event, tier } = await publishedEventWithTier(
          { capacity: 3, priceCents: 2500 },
          { startsAt },
        );
        const paid = (await book(ADA, tier.id, 1)).body;
        await pay(ADA, paid.reference);
        const preview = await call('GET', `/api/bookings/${paid.reference}/refund-preview`, { user: ADA });
        assert.equal(preview.status, 200);
        assert.equal(preview.body.refundAmountCents, 2500);
        assert.equal(preview.body.policyTier, 'full');
        assert.equal(
          (await call('POST', `/api/bookings/${paid.reference}/cancel`, { user: ADA })).body.status,
          'refunded',
        );
        assertError(
          await call('POST', `/api/bookings/${paid.reference}/cancel`, { user: ADA }),
          409,
          'INVALID_TRANSITION',
        );
        assert.equal(gateway.refundCount, 1);
        assert.equal((await call('GET', `/api/events/${event.id}`)).body.tiers[0].seatsLeft, 3);

        const pending = (await book(ADA, tier.id, 1)).body;
        await call('POST', `/api/bookings/${pending.reference}/cancel`, { user: ADA });
        assertError(await call('POST', `/api/bookings/${pending.reference}/cancel`, { user: ADA }), 409, 'INVALID_TRANSITION');
      });

      it("refuses to cancel someone else's booking", async () => {
        const { tier } = await publishedEventWithTier();
        const booking = (await book(ADA, tier.id, 1)).body;
        assertError(await call('POST', `/api/bookings/${booking.reference}/cancel`, { user: BAYO }), 403, 'FORBIDDEN');
      });
    });

    async function provisionActiveStaff(organizerId, email) {
      const provisioned = await call('POST', '/api/staff', {
        user: organizerId,
        body: { name: 'Integration Test Staff', email },
      });
      assert.equal(provisioned.status, 201);

      const activated = await call('POST', '/api/auth/activate', {
        body: {
          invitationToken: provisioned.body.invitationToken,
          password: 'valid staff activation password',
        },
      });
      assert.equal(activated.status, 200);
      return provisioned.body.staff.id;
    }

    describe('assign Staff to an event', () => {
      it('requires authentication', async () => {
        assertError(
          await call('POST', '/api/staff/unknown-staff/events/unknown-event'),
          401,
          'UNAUTHENTICATED',
        );
      });

      it('rejects Attendees and Staff', async () => {
        const path = '/api/staff/unknown-staff/events/unknown-event';

        assertError(await call('POST', path, { user: ADA }), 403, 'FORBIDDEN');
        assertError(
          await call('POST', path, {
            user: { id: 'assignment-existing-staff', role: 'staff' },
          }),
          403,
          'FORBIDDEN',
        );
      });

      it('assigns active Staff created by the Organizer to the Organizer’s own event', async () => {
        const event = await createEvent();
        const staffId = await provisionActiveStaff(
          ORGANIZER,
          'assignment-success@example.test',
        );

        const result = await call(
          'POST',
          `/api/staff/${staffId}/events/${event.id}`,
          { user: ORGANIZER },
        );

        assert.equal(result.status, 201);
        assert.deepEqual(Object.keys(result.body).sort(), [
          'assignedAt',
          'eventId',
          'staffUserId',
        ]);
        assert.equal(result.body.staffUserId, staffId);
        assert.equal(result.body.eventId, event.id);
        assert.ok(Number.isFinite(Date.parse(result.body.assignedAt)));
      });

      it('rejects Staff whose account is still pending', async () => {
        const event = await createEvent();
        const provisioned = await call('POST', '/api/staff', {
          user: ORGANIZER,
          body: {
            name: 'Pending Integration Staff',
            email: 'assignment-pending@example.test',
          },
        });
        assert.equal(provisioned.status, 201);

        assertError(
          await call(
            'POST',
            `/api/staff/${provisioned.body.staff.id}/events/${event.id}`,
            { user: ORGANIZER },
          ),
          409,
          'INVALID_STATE',
        );
      });

      it('prevents an Organizer assigning Staff created by another Organizer', async () => {
        const event = await createEvent();
        const staffId = await provisionActiveStaff(
          OTHER_ORGANIZER,
          'assignment-other-creator@example.test',
        );

        assertError(
          await call(
            'POST',
            `/api/staff/${staffId}/events/${event.id}`,
            { user: ORGANIZER },
          ),
          403,
          'FORBIDDEN',
        );
      });

      it('prevents assigning Staff to another Organizer’s event', async () => {
        const staffId = await provisionActiveStaff(
          ORGANIZER,
          'assignment-other-event@example.test',
        );
        const otherEventResult = await call('POST', '/api/events', {
          user: OTHER_ORGANIZER,
          body: {
            title: 'Other Organizer Event',
            city: 'Lagos',
            venue: 'Test Venue',
            startsAt: '2027-01-15T17:00:00Z',
          },
        });
        assert.equal(otherEventResult.status, 201);

        assertError(
          await call(
            'POST',
            `/api/staff/${staffId}/events/${otherEventResult.body.id}`,
            { user: ORGANIZER },
          ),
          403,
          'FORBIDDEN',
        );
      });

      it('rejects duplicate assignments', async () => {
        const event = await createEvent();
        const staffId = await provisionActiveStaff(
          ORGANIZER,
          'assignment-duplicate@example.test',
        );
        const path = `/api/staff/${staffId}/events/${event.id}`;

        assert.equal((await call('POST', path, { user: ORGANIZER })).status, 201);
        assertError(
          await call('POST', path, { user: ORGANIZER }),
          409,
          'ASSIGNMENT_EXISTS',
        );
      });

      it('returns not found for unknown Staff or event records', async () => {
        const event = await createEvent();
        const staffId = await provisionActiveStaff(
          ORGANIZER,
          'assignment-not-found@example.test',
        );

        assertError(
          await call(
            'POST',
            `/api/staff/unknown-staff-id/events/${event.id}`,
            { user: ORGANIZER },
          ),
          404,
          'NOT_FOUND',
        );
        assertError(
          await call(
            'POST',
            `/api/staff/${staffId}/events/unknown-event-id`,
            { user: ORGANIZER },
          ),
          404,
          'NOT_FOUND',
        );
      });
    });

    describe('Build 8 waitlist API', () => {
      it('rejects unsold and duplicate entries, then offers and accepts a freed seat', async () => {
        const { event, tier } = await publishedEventWithTier({ capacity: 1 });
        const availableTier = await addTier(event.id, { capacity: 2 });
        const fullBooking = (await book(ADA, tier.id, 1)).body;

        assertError(
          await call('POST', '/api/waitlist', {
            user: BAYO,
            body: { tierId: availableTier.id, quantity: 1 },
          }),
          409,
          'NOT_SOLD_OUT',
        );
        const joined = await call('POST', '/api/waitlist', {
          user: BAYO,
          body: { tierId: tier.id, quantity: 1 },
        });
        assert.equal(joined.status, 201);
        assert.equal(joined.body.position, 1);
        assertError(
          await call('POST', '/api/waitlist', {
            user: BAYO,
            body: { tierId: tier.id, quantity: 1 },
          }),
          409,
          'ALREADY_ON_WAITLIST',
        );

        assert.equal((await call('POST', `/api/bookings/${fullBooking.reference}/cancel`, { user: ADA })).status, 200);
        const offers = await call('GET', '/api/waitlist/offers', { user: BAYO });
        assert.equal(offers.status, 200);
        assert.equal(offers.body.offers.length, 1);
        const offerId = offers.body.offers[0].id;
        assertError(
          await call('GET', `/api/waitlist/offers/${offerId}`, { user: ADA }),
          403,
          'FORBIDDEN',
        );
        assert.equal(
          (await call('POST', `/api/waitlist/offers/${offerId}/accept`, { user: BAYO })).body.status,
          'pending',
        );
        assert.equal((await call('GET', `/api/events/${event.id}`)).body.tiers[0].seatsLeft, 0);
      });
    });
  });
}

describe('Staff provisioning HTTP error handling', () => {
  it('returns a sanitized generic 500 when Staff persistence fails', async () => {
    const repository = createMemoryRepository();
    const organizerId = 'staff-provisioning-error-organizer';
    const repositoryError = 'private Staff invitation persistence detail';
    await repository.createUser({
      id: organizerId,
      name: 'Active Organizer',
      email: 'staff-provisioning-error-organizer@example.test',
      passwordHash: 'organizer-password-hash',
      role: 'organizer',
      status: 'active',
    });

    const createStaffWithInvitation = repository.createStaffWithInvitation;
    repository.createStaffWithInvitation = async () => {
      throw new Error(repositoryError);
    };

    let server;
    try {
      server = createTicketingServer({ repository, tokenSecret: TOKEN_SECRET });
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });

      const token = createAccessToken({ id: organizerId, role: 'organizer' }, TOKEN_SECRET);
      const response = await fetch(
        `http://127.0.0.1:${server.address().port}/api/staff`,
        {
          method: 'POST',
          headers: {
            authorization: `Bearer ${token}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            name: 'Casey Staff',
            email: 'casey-staff@example.test',
          }),
        },
      );
      const body = await response.json();

      assert.equal(response.status, 500);
      assert.deepEqual(body, {
        error: {
          code: 'INTERNAL_ERROR',
          message: 'An unexpected error occurred',
        },
      });
      assert.equal(JSON.stringify(body).includes(repositoryError), false);
    } finally {
      try {
        if (server?.listening) {
          await new Promise((resolve) => server.close(resolve));
        }
      } finally {
        repository.createStaffWithInvitation = createStaffWithInvitation;
      }
    }
  });
});

describe('authentication guard HTTP error handling', () => {
  it('returns a sanitized generic 500 when the account lookup fails', async () => {
    const repositoryError = 'private database connection detail';
    const repository = {
      async findUserById() {
        throw new Error(repositoryError);
      },
    };
    const server = createTicketingServer({ repository, tokenSecret: TOKEN_SECRET });

    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });

    try {
      const token = createAccessToken(
        { id: 'organizer-error-test', role: 'organizer' },
        TOKEN_SECRET,
      );
      const response = await fetch(`http://127.0.0.1:${server.address().port}/api/events`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ title: 'T', city: 'Lagos', startsAt: '2026-12-05' }),
      });
      const body = await response.json();

      assert.equal(response.status, 500);
      assert.deepEqual(body, {
        error: {
          code: 'INTERNAL_ERROR',
          message: 'An unexpected error occurred',
        },
      });
      assert.equal(JSON.stringify(body).includes(repositoryError), false);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
