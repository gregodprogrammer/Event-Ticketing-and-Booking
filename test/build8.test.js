import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase } from '../src/db/connection.js';
import { createMaintenanceJob, startMaintenanceRunner } from '../src/jobs/maintenance.js';
import { createMockPaymentGateway } from '../src/lib/mockPaymentGateway.js';
import { createMemoryRepository } from '../src/repositories/memory.js';
import { createSqliteRepository } from '../src/repositories/sqlite.js';
import { createBookingService } from '../src/services/bookingService.js';
import { createEventService } from '../src/services/eventService.js';
import { createWaitlistService } from '../src/services/waitlistService.js';

const STARTS_AT = Date.parse('2027-01-20T12:00:00.000Z');
const BASE_TIME = Date.parse('2027-01-01T12:00:00.000Z');
const repositories = [
  ['memory', () => createMemoryRepository()],
  ['SQLite', () => createSqliteRepository()],
];

function system(repository, {
  initialTime = BASE_TIME,
  bookingHoldDurationMs = 1000,
  offerDurationMs = 1000,
  paymentDelayMs = 0,
  refundFailures = 0,
  paymentGateway: suppliedPaymentGateway,
} = {}) {
  let time = initialTime;
  const now = () => new Date(time);
  const paymentGateway = suppliedPaymentGateway ?? createMockPaymentGateway({
    delayMs: paymentDelayMs,
    refundFailures,
  });
  const events = createEventService({ repository });
  const waitlist = createWaitlistService({ repository, now, offerDurationMs });
  const bookings = createBookingService({
    repository,
    paymentGateway,
    now,
    onSeatsFreed: waitlist.offerAvailable,
  });
  const maintenance = createMaintenanceJob({
    repository,
    bookingService: bookings,
    waitlistService: waitlist,
    now,
    bookingHoldDurationMs,
  });

  return {
    repository,
    paymentGateway,
    events,
    waitlist,
    bookings,
    maintenance,
    now,
    setTime(value) {
      time = value instanceof Date ? value.getTime() : value;
    },
  };
}

async function publishedTier(app, { capacity = 5, priceCents = 101, startsAt = STARTS_AT } = {}) {
  const event = await app.events.createEvent('organizer', {
    title: 'Build 8 Event',
    city: 'Lagos',
    startsAt: new Date(startsAt).toISOString(),
  });
  const tier = await app.events.addTier('organizer', event.id, {
    name: 'General',
    priceCents,
    capacity,
  });
  await app.events.publishEvent('organizer', event.id);
  return { event, tier };
}

async function withSystem(makeRepository, options, run) {
  const repository = makeRepository();
  const app = system(repository, options);
  try {
    await run(app);
  } finally {
    repository.close();
  }
}

for (const [name, makeRepository] of repositories) {
  describe(`Build 8 services (${name} repository)`, () => {
    it('releases a payment claim after a gateway exception and allows retry', async () => {
      const gateway = createMockPaymentGateway();
      const idempotencyKeys = [];
      let calls = 0;
      const paymentGateway = {
        async charge(input) {
          idempotencyKeys.push(input.idempotencyKey);
          calls += 1;
          if (calls === 1) throw new Error('gateway unavailable');
          return gateway.charge(input);
        },
      };

      await withSystem(makeRepository, { paymentGateway }, async (app) => {
        const { tier } = await publishedTier(app, { capacity: 1 });
        const booking = await app.bookings.book('ada', { tierId: tier.id, quantity: 1 });

        await assert.rejects(
          app.bookings.pay('ada', booking.reference, { paymentToken: 'tok_success' }),
          { code: 'PAYMENT_UNAVAILABLE' },
        );
        const pending = await app.repository.findBookingByReference(booking.reference);
        assert.equal(pending.status, 'pending');
        assert.notEqual(pending.operation, 'paying');

        const paid = await app.bookings.pay('ada', booking.reference, { paymentToken: 'tok_success' });
        assert.equal(paid.status, 'paid');
        assert.deepEqual(idempotencyKeys, [booking.reference, booking.reference]);
        assert.equal(gateway.chargeCount, 1);
      });
    });

    it('retries an uncertain successful gateway call with the same idempotency key', async () => {
      const gateway = createMockPaymentGateway();
      const idempotencyKeys = [];
      let calls = 0;
      const paymentGateway = {
        async charge(input) {
          idempotencyKeys.push(input.idempotencyKey);
          const result = await gateway.charge(input);
          calls += 1;
          if (calls === 1) throw new Error('gateway response lost');
          return result;
        },
      };

      await withSystem(makeRepository, { paymentGateway }, async (app) => {
        const { tier } = await publishedTier(app, { capacity: 1 });
        const booking = await app.bookings.book('ada', { tierId: tier.id, quantity: 1 });

        await assert.rejects(
          app.bookings.pay('ada', booking.reference, { paymentToken: 'tok_success' }),
          { code: 'PAYMENT_UNAVAILABLE' },
        );
        const pending = await app.repository.findBookingByReference(booking.reference);
        assert.equal(pending.status, 'pending');
        assert.notEqual(pending.operation, 'paying');

        const paid = await app.bookings.pay('ada', booking.reference, { paymentToken: 'tok_success' });
        assert.equal(paid.status, 'paid');
        assert.deepEqual(idempotencyKeys, [booking.reference, booking.reference]);
        assert.equal(gateway.chargeCount, 1);
        assert.equal((await app.repository.findBookingByReference(booking.reference)).status, 'paid');
      });
    });

    it('rejects waitlist acceptance details that do not match the offer', async () => {
      await withSystem(makeRepository, {}, async (app) => {
        const { event, tier } = await publishedTier(app, { capacity: 1 });
        const holder = await app.bookings.book('holder', { tierId: tier.id, quantity: 1 });
        await app.waitlist.join('ada', { tierId: tier.id, quantity: 1 });
        await app.bookings.cancel('holder', holder.reference);
        const offer = (await app.repository.listWaitlistOffersForAttendee('ada'))[0];
        const base = {
          id: 'booking-mismatch',
          reference: 'MISMATCH1',
          userId: offer.attendeeId,
          eventId: offer.eventId,
          tierId: offer.tierId,
          quantity: offer.quantity,
          amountCents: tier.priceCents * offer.quantity,
          status: 'pending',
          createdAt: app.now().toISOString(),
        };

        assert.equal(await app.repository.acceptWaitlistOffer({
          offerId: offer.id,
          attendeeId: 'bayo',
          booking: base,
          now: app.now().toISOString(),
        }), undefined);
        assert.equal(await app.repository.acceptWaitlistOffer({
          offerId: offer.id,
          attendeeId: 'ada',
          booking: { ...base, userId: 'bayo', reference: 'MISMATCH2' },
          now: app.now().toISOString(),
        }), undefined);
        assert.equal(await app.repository.acceptWaitlistOffer({
          offerId: offer.id,
          attendeeId: 'ada',
          booking: { ...base, tierId: 'other-tier', reference: 'MISMATCH3' },
          now: app.now().toISOString(),
        }), undefined);
        assert.equal(await app.repository.acceptWaitlistOffer({
          offerId: offer.id,
          attendeeId: 'ada',
          booking: { ...base, quantity: 2, reference: 'MISMATCH4' },
          now: app.now().toISOString(),
        }), undefined);
        assert.equal(await app.repository.acceptWaitlistOffer({
          offerId: offer.id,
          attendeeId: 'ada',
          booking: { ...base, eventId: 'other-event', reference: 'MISMATCH5' },
          now: app.now().toISOString(),
        }), undefined);
        await app.repository.insertBooking({
          ...base,
          id: 'existing-booking',
          reference: 'DUPLICATE1',
        });
        assert.equal(await app.repository.acceptWaitlistOffer({
          offerId: offer.id,
          attendeeId: 'ada',
          booking: { ...base, id: 'duplicate-booking', reference: 'DUPLICATE1' },
          now: app.now().toISOString(),
        }), undefined);

        assert.equal((await app.repository.findTier(tier.id)).sold, 1);
        assert.equal((await app.repository.findWaitlistOfferById(offer.id)).status, 'offered');
        assert.equal((await app.repository.listWaitingEntries(tier.id)).length, 0);
      });
    });

    it('rejects expired, duplicate, and already accepted waitlist offers without inventory changes', async () => {
      await withSystem(makeRepository, {}, async (app) => {
        const { tier } = await publishedTier(app, { capacity: 1 });
        const holder = await app.bookings.book('holder', { tierId: tier.id, quantity: 1 });
        await app.waitlist.join('ada', { tierId: tier.id, quantity: 1 });
        await app.bookings.cancel('holder', holder.reference);
        const offer = (await app.repository.listWaitlistOffersForAttendee('ada'))[0];
        const booking = {
          id: 'accepted-booking',
          reference: 'ACCEPTED1',
          userId: 'ada',
          eventId: offer.eventId,
          tierId: offer.tierId,
          quantity: offer.quantity,
          amountCents: tier.priceCents,
          status: 'pending',
          createdAt: app.now().toISOString(),
        };

        app.setTime(app.now().getTime() + 1001);
        assert.equal(await app.repository.acceptWaitlistOffer({
          offerId: offer.id,
          attendeeId: 'ada',
          booking,
          now: app.now().toISOString(),
        }), undefined);
        assert.equal((await app.repository.findTier(tier.id)).sold, 1);

        app.setTime(app.now().getTime() - 1001);
        const accepted = await app.repository.acceptWaitlistOffer({
          offerId: offer.id,
          attendeeId: 'ada',
          booking,
          now: app.now().toISOString(),
        });
        assert.ok(accepted);
        assert.equal((await app.repository.findTier(tier.id)).sold, 1);
        assert.equal((await app.repository.findWaitlistOfferById(offer.id)).status, 'accepted');

        assert.equal(await app.repository.acceptWaitlistOffer({
          offerId: offer.id,
          attendeeId: 'ada',
          booking: { ...booking, id: 'second', reference: 'ACCEPTED2' },
          now: app.now().toISOString(),
        }), undefined);
        assert.equal(await app.repository.acceptWaitlistOffer({
          offerId: 'missing',
          attendeeId: 'ada',
          booking,
          now: app.now().toISOString(),
        }), undefined);
        assert.equal((await app.repository.findTier(tier.id)).sold, 1);
      });
    });

    it('retries a failed refund with the same idempotency key and releases seats once', async () => {
      await withSystem(makeRepository, {
        initialTime: STARTS_AT - 2 * 24 * 60 * 60 * 1000,
        refundFailures: 1,
      }, async (app) => {
        const { tier } = await publishedTier(app, { capacity: 1 });
        const booking = await app.bookings.book('ada', { tierId: tier.id, quantity: 1 });
        await app.bookings.pay('ada', booking.reference, { paymentToken: 'tok_success' });

        await assert.rejects(
          app.bookings.cancel('ada', booking.reference),
          { code: 'REFUND_PENDING' },
        );
        assert.equal((await app.repository.findTier(tier.id)).sold, 1);
        assert.equal(
          (await app.repository.findBookingByReference(booking.reference)).status,
          'paid',
        );

        const result = await app.maintenance.run();
        assert.equal(result.recoveredRefundsCount, 1);
        assert.equal((await app.repository.findTier(tier.id)).sold, 0);
        assert.equal(app.paymentGateway.refundCount, 1);
        assert.equal(
          (await app.repository.findRefundByBookingReference(booking.reference)).status,
          'succeeded',
        );
        await assert.rejects(
          app.bookings.cancel('ada', booking.reference),
          { code: 'INVALID_TRANSITION' },
        );
        assert.equal(app.paymentGateway.refundCount, 1);
      });
    });

    it('cancels a paid booking with zero refund and still releases its seats', async () => {
      await withSystem(makeRepository, {
        initialTime: STARTS_AT - 24 * 60 * 60 * 1000,
      }, async (app) => {
        const { tier } = await publishedTier(app, { capacity: 1 });
        const booking = await app.bookings.book('ada', { tierId: tier.id, quantity: 1 });
        await app.bookings.pay('ada', booking.reference, { paymentToken: 'tok_success' });

        const result = await app.bookings.cancel('ada', booking.reference);
        assert.equal(result.status, 'cancelled');
        assert.equal(result.refundAmountCents, 0);
        assert.equal(app.paymentGateway.refundCount, 0);
        assert.equal((await app.repository.findTier(tier.id)).sold, 0);
      });
    });

    it('atomically resolves concurrent cancellation and payment attempts', async () => {
      await withSystem(makeRepository, { paymentDelayMs: 10 }, async (app) => {
        const { tier } = await publishedTier(app, { capacity: 1 });
        const booking = await app.bookings.book('ada', { tierId: tier.id, quantity: 1 });
        const outcomes = await Promise.allSettled([
          app.bookings.pay('ada', booking.reference, { paymentToken: 'tok_success' }),
          app.bookings.cancel('ada', booking.reference),
        ]);
        const saved = await app.repository.findBookingByReference(booking.reference);
        const sold = (await app.repository.findTier(tier.id)).sold;

        if (saved.status === 'paid') {
          assert.equal(sold, 1);
          assert.equal(app.paymentGateway.chargeCount, 1);
          assert.equal(outcomes.filter((result) => result.status === 'fulfilled').length, 1);
        } else {
          assert.equal(saved.status, 'cancelled');
          assert.equal(sold, 0);
          assert.equal(app.paymentGateway.chargeCount, 0);
          assert.equal(outcomes.filter((result) => result.status === 'fulfilled').length, 1);
        }
      });
    });

    it('releases pending seats once under concurrent cancellation requests', async () => {
      await withSystem(makeRepository, {}, async (app) => {
        const { tier } = await publishedTier(app, { capacity: 1 });
        const booking = await app.bookings.book('ada', { tierId: tier.id, quantity: 1 });
        const results = await Promise.allSettled([
          app.bookings.cancel('ada', booking.reference),
          app.bookings.cancel('ada', booking.reference),
        ]);
        assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
        assert.equal(results.filter((result) => result.status === 'rejected').length, 1);
        assert.equal((await app.repository.findTier(tier.id)).sold, 0);
      });
    });

    it('processes concurrent paid cancellations through one idempotent refund', async () => {
      await withSystem(makeRepository, {
        initialTime: STARTS_AT - 2 * 24 * 60 * 60 * 1000,
        paymentDelayMs: 10,
      }, async (app) => {
        const { tier } = await publishedTier(app, { capacity: 1 });
        const booking = await app.bookings.book('ada', { tierId: tier.id, quantity: 1 });
        await app.bookings.pay('ada', booking.reference, { paymentToken: 'tok_success' });

        const results = await Promise.allSettled([
          app.bookings.cancel('ada', booking.reference),
          app.bookings.cancel('ada', booking.reference),
        ]);
        assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
        assert.equal(app.paymentGateway.refundCount, 1);
        assert.equal((await app.repository.findTier(tier.id)).sold, 0);
      });
    });

    it('holds an offer seat, expires it once, and passes it to the next attendee', async () => {
      await withSystem(makeRepository, {}, async (app) => {
        const { tier } = await publishedTier(app, { capacity: 1 });
        const soldBooking = await app.bookings.book('holder', { tierId: tier.id, quantity: 1 });
        const first = await app.waitlist.join('ada', { tierId: tier.id, quantity: 1 });
        const second = await app.waitlist.join('bayo', { tierId: tier.id, quantity: 1 });
        await app.bookings.cancel('holder', soldBooking.reference);

        const firstOffer = (await app.repository.listWaitlistOffersForAttendee('ada'))[0];
        assert.equal(firstOffer.status, 'offered');
        assert.equal((await app.repository.findTier(tier.id)).sold, 1);
        await assert.rejects(
          app.waitlist.join('ada', { tierId: tier.id, quantity: 1 }),
          { code: 'ALREADY_ON_WAITLIST' },
        );
        await assert.rejects(
          app.bookings.book('chidi', { tierId: tier.id, quantity: 1 }),
          { code: 'SOLD_OUT' },
        );

        app.setTime(app.now().getTime() + 1000);
        assert.equal(await app.waitlist.expireDueOffers(app.now()), 1);
        assert.equal(await app.waitlist.expireDueOffers(app.now()), 0);
        await assert.rejects(
          app.waitlist.acceptOffer('ada', firstOffer.id),
          { code: 'OFFER_EXPIRED' },
        );
        const secondOffer = (await app.repository.listWaitlistOffersForAttendee('bayo'))[0];
        assert.equal(secondOffer.status, 'offered');
        assert.equal(second.position, 2);

        const acceptances = await Promise.allSettled([
          app.waitlist.acceptOffer('bayo', secondOffer.id),
          app.waitlist.acceptOffer('bayo', secondOffer.id),
        ]);
        assert.equal(acceptances.filter((result) => result.status === 'fulfilled').length, 1);
        const accepted = acceptances.find((result) => result.status === 'fulfilled').value;
        assert.equal(accepted.status, 'pending');
        assert.equal((await app.repository.findWaitlistOfferById(secondOffer.id)).status, 'accepted');
        assert.equal((await app.repository.findTier(tier.id)).sold, 1);
        await assert.rejects(
          app.waitlist.acceptOffer('bayo', secondOffer.id),
          { code: 'INVALID_TRANSITION' },
        );
      });
    });

    it('expires only old unpaid bookings and rejects their later payment', async () => {
      await withSystem(makeRepository, {}, async (app) => {
        const { tier } = await publishedTier(app, { capacity: 2 });
        const pending = await app.bookings.book('ada', { tierId: tier.id, quantity: 1 });
        const paid = await app.bookings.book('bayo', { tierId: tier.id, quantity: 1 });
        await app.bookings.pay('bayo', paid.reference, { paymentToken: 'tok_success' });
        await app.waitlist.join('chidi', { tierId: tier.id, quantity: 1 });

        app.setTime(app.now().getTime() + 1000);
        assert.equal((await app.maintenance.run()).expiredBookingsCount, 0);
        app.setTime(app.now().getTime() + 1);
        const result = await app.maintenance.run();
        assert.equal(result.expiredBookingsCount, 1);
        assert.equal((await app.repository.findBookingByReference(pending.reference)).status, 'cancelled');
        assert.ok((await app.repository.findBookingByReference(pending.reference)).expiredAt);
        assert.equal((await app.repository.findBookingByReference(paid.reference)).status, 'paid');
        assert.equal((await app.repository.findTier(tier.id)).sold, 2);
        assert.equal((await app.repository.listWaitlistOffersForAttendee('chidi')).length, 1);
        await assert.rejects(
          app.bookings.pay('ada', pending.reference, { paymentToken: 'tok_success' }),
          { code: 'BOOKING_EXPIRED' },
        );

        const repeated = await app.maintenance.run();
        assert.equal(repeated.expiredBookingsCount, 0);
        assert.equal((await app.repository.findTier(tier.id)).sold, 2);
      });
    });

    it('does not partially cancel a booking when seat release fails', async () => {
      await withSystem(makeRepository, {}, async (app) => {
        const { tier } = await publishedTier(app, { capacity: 1 });
        const booking = await app.bookings.book('ada', { tierId: tier.id, quantity: 1 });
        await app.repository.updateTier({ ...tier, sold: 0 });

        await assert.rejects(
          app.repository.cancelPendingBooking(
            booking.reference,
            app.now().toISOString(),
          ),
          /inventory is inconsistent/,
        );
        assert.equal(
          (await app.repository.findBookingByReference(booking.reference)).status,
          'pending',
        );
      });
    });

    it('recovers an overdue booking and offers its released seat immediately in startup maintenance', async () => {
      await withSystem(makeRepository, {
        initialTime: STARTS_AT - 24 * 60 * 60 * 1000,
        bookingHoldDurationMs: 1000,
      }, async (app) => {
        const { tier } = await publishedTier(app, { capacity: 1 });
        const pending = await app.bookings.book('ada', { tierId: tier.id, quantity: 1 });
        await app.waitlist.join('bayo', { tierId: tier.id, quantity: 1 });
        app.setTime(app.now().getTime() + 2001);

        let intervalCallback;
        const timer = { unref() {} };
        const stop = startMaintenanceRunner(app.maintenance, {
          intervalMs: 1000,
          setIntervalFn(callback) {
            intervalCallback = callback;
            return timer;
          },
          clearIntervalFn() {},
        });
        await new Promise((resolve) => setImmediate(resolve));
        await new Promise((resolve) => setImmediate(resolve));

        assert.equal((await app.repository.findBookingByReference(pending.reference)).status, 'cancelled');
        assert.equal((await app.repository.findTier(tier.id)).sold, 1);
        assert.equal((await app.repository.listWaitlistOffersForAttendee('bayo')).length, 1);
        assert.ok(intervalCallback);
        stop();
      });
    });

    it('passes a startup-expired offer to the next waiting attendee exactly once', async () => {
      await withSystem(makeRepository, {
        offerDurationMs: 1000,
      }, async (app) => {
        const { tier } = await publishedTier(app, { capacity: 1 });
        const holder = await app.bookings.book('holder', { tierId: tier.id, quantity: 1 });
        await app.waitlist.join('ada', { tierId: tier.id, quantity: 1 });
        await app.waitlist.join('bayo', { tierId: tier.id, quantity: 1 });
        await app.bookings.cancel('holder', holder.reference);
        const firstOffer = (await app.repository.listWaitlistOffersForAttendee('ada'))[0];
        app.setTime(app.now().getTime() + 1001);

        let intervalCallback;
        const stop = startMaintenanceRunner(app.maintenance, {
          intervalMs: 1000,
          setIntervalFn(callback) {
            intervalCallback = callback;
            return { unref() {} };
          },
          clearIntervalFn() {},
        });
        await new Promise((resolve) => setImmediate(resolve));
        await new Promise((resolve) => setImmediate(resolve));

        const secondOffers = await app.repository.listWaitlistOffersForAttendee('bayo');
        assert.equal((await app.repository.findWaitlistOfferById(firstOffer.id)).status, 'expired');
        assert.equal(secondOffers[0].status, 'offered');
        assert.equal((await app.repository.findTier(tier.id)).sold, 1);
        assert.ok(intervalCallback);
        stop();
      });
    });
  });
}

describe('maintenance runner recovery', () => {
  function fakeTimers() {
    let callback;
    let cleared = false;
    return {
      timer: { unref() {} },
      setIntervalFn(nextCallback) {
        callback = nextCallback;
        return this.timer;
      },
      clearIntervalFn() {
        cleared = true;
      },
      trigger() {
        if (typeof callback === 'function') callback();
      },
      isCleared() {
        return cleared;
      },
    };
  }

  it('logs an initial failure and allows a later scheduled run', async () => {
    const timers = fakeTimers();
    let calls = 0;
    const errors = [];
    const stop = startMaintenanceRunner({
      run: async () => {
        calls += 1;
        if (calls === 1) throw new Error('initial failure');
        return { skipped: false };
      },
    }, {
      intervalMs: 100,
      logger: { error: (...args) => errors.push(args) },
      setIntervalFn: timers.setIntervalFn.bind(timers),
      clearIntervalFn: timers.clearIntervalFn.bind(timers),
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls, 1);
    assert.equal(errors.length, 1);

    timers.trigger();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls, 2);
    stop();
  });

  it('prevents overlapping runs and stops scheduled runs', async () => {
    const timers = fakeTimers();
    let calls = 0;
    let resolveRun;
    const stop = startMaintenanceRunner({
      run: () => {
        calls += 1;
        return new Promise((resolve) => {
          resolveRun = resolve;
        });
      },
    }, {
      intervalMs: 100,
      setIntervalFn: timers.setIntervalFn.bind(timers),
      clearIntervalFn: timers.clearIntervalFn.bind(timers),
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls, 1);

    timers.trigger();
    assert.equal(calls, 1);
    resolveRun({ skipped: false });
    await new Promise((resolve) => setImmediate(resolve));
    timers.trigger();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls, 2);

    stop();
    assert.equal(timers.isCleared(), true);
    timers.trigger();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls, 2);
  });
});

describe('SQLite Build 8 persistence', () => {
  it('rolls back a waitlist acceptance completely when a state update fails', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'ticketing-build8-rollback-'));
    const path = join(directory, 'ticketing.db');
    let repository;
    try {
      const db = openDatabase(path);
      db.exec(`
        CREATE TRIGGER force_waitlist_accept_failure
        BEFORE UPDATE OF status ON waitlist_offers
        WHEN NEW.status = 'accepted'
        BEGIN
          SELECT RAISE(ABORT, 'forced waitlist failure');
        END;
      `);
      repository = createSqliteRepository({ db });
      const app = system(repository);
      const { tier } = await publishedTier(app, { capacity: 1 });
      const holder = await app.bookings.book('holder', { tierId: tier.id, quantity: 1 });
      await app.waitlist.join('ada', { tierId: tier.id, quantity: 1 });
      await app.bookings.cancel('holder', holder.reference);
      const offer = (await app.repository.listWaitlistOffersForAttendee('ada'))[0];
      const booking = {
        id: 'rollback-booking',
        reference: 'ROLLBACK1',
        userId: 'ada',
        eventId: offer.eventId,
        tierId: offer.tierId,
        quantity: offer.quantity,
        amountCents: tier.priceCents,
        status: 'pending',
        createdAt: app.now().toISOString(),
      };

      await assert.rejects(
        app.repository.acceptWaitlistOffer({
          offerId: offer.id,
          attendeeId: 'ada',
          booking,
          now: app.now().toISOString(),
        }),
        /forced waitlist failure/,
      );
      assert.equal(await app.repository.findBookingByReference('ROLLBACK1'), undefined);
      assert.equal((await app.repository.findWaitlistOfferById(offer.id)).status, 'offered');
      assert.equal((await app.repository.findTier(tier.id)).sold, 1);
    } finally {
      repository?.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('migrates existing bookings without dropping their data', () => {
    const directory = mkdtempSync(join(tmpdir(), 'ticketing-build8-migration-'));
    const path = join(directory, 'ticketing.db');
    const legacy = new DatabaseSync(path);
    try {
      legacy.exec(`
        CREATE TABLE bookings (
          id TEXT PRIMARY KEY,
          reference TEXT NOT NULL UNIQUE,
          user_id TEXT NOT NULL,
          event_id TEXT NOT NULL,
          tier_id TEXT NOT NULL,
          quantity INTEGER NOT NULL,
          amount_cents INTEGER NOT NULL,
          status TEXT NOT NULL,
          charge_id TEXT,
          created_at TEXT NOT NULL,
          paid_at TEXT,
          cancelled_at TEXT
        );
        INSERT INTO bookings
          (id, reference, user_id, event_id, tier_id, quantity, amount_cents, status, created_at)
        VALUES
          ('legacy', 'LEGACY22', 'attendee', 'event', 'tier', 1, 100, 'pending', '2026-01-01T00:00:00.000Z');
      `);
    } finally {
      legacy.close();
    }

    try {
      const database = openDatabase(path);
      const columns = new Set(
        database.prepare('PRAGMA table_info(bookings)').all().map((column) => column.name),
      );
      assert.ok(columns.has('operation'));
      assert.ok(columns.has('expired_at'));
      assert.equal(
        database.prepare("SELECT status FROM bookings WHERE reference = 'LEGACY22'").get().status,
        'pending',
      );
      database.close();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('preserves waitlist order and entries after reopening the database', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'ticketing-build8-'));
    const path = join(directory, 'ticketing.db');
    let repository;
    try {
      repository = createSqliteRepository({ path });
      const app = system(repository);
      const { tier } = await publishedTier(app, { capacity: 1 });
      await app.bookings.book('holder', { tierId: tier.id, quantity: 1 });
      const first = await app.waitlist.join('ada', { tierId: tier.id, quantity: 1 });
      const second = await app.waitlist.join('bayo', { tierId: tier.id, quantity: 1 });
      repository.close();

      repository = createSqliteRepository({ path });
      const entries = await repository.listWaitingEntries(tier.id);
      assert.deepEqual(entries.map((entry) => entry.id), [
        first.waitlistEntryId,
        second.waitlistEntryId,
      ]);
      assert.deepEqual(entries.map((entry) => entry.attendeeId), ['ada', 'bayo']);
    } finally {
      repository?.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('preserves active offers and completed refund records after reopening', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'ticketing-build8-'));
    const path = join(directory, 'ticketing.db');
    let repository;
    try {
      repository = createSqliteRepository({ path });
      const app = system(repository, {
        initialTime: STARTS_AT - 2 * 24 * 60 * 60 * 1000,
      });
      const { event, tier } = await publishedTier(app, { capacity: 1 });
      const holder = await app.bookings.book('holder', { tierId: tier.id, quantity: 1 });
      await app.waitlist.join('waiter', { tierId: tier.id, quantity: 1 });
      await app.bookings.cancel('holder', holder.reference);
      const activeOffer = (await repository.listWaitlistOffersForAttendee('waiter'))[0];

      const refundTier = await app.events.addTier('organizer', event.id, {
        name: 'Premium',
        priceCents: 1001,
        capacity: 1,
      });
      const paid = await app.bookings.book('payer', {
        tierId: refundTier.id,
        quantity: 1,
      });
      await app.bookings.pay('payer', paid.reference, { paymentToken: 'tok_success' });
      await app.bookings.cancel('payer', paid.reference);
      repository.close();

      repository = createSqliteRepository({ path });
      assert.equal(
        (await repository.findWaitlistOfferById(activeOffer.id)).status,
        'offered',
      );
      assert.equal(
        (await repository.findRefundByBookingReference(paid.reference)).status,
        'succeeded',
      );
      assert.equal(
        (await repository.findBookingByReference(paid.reference)).status,
        'refunded',
      );
    } finally {
      repository?.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
