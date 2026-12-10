import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryRepository } from '../src/repositories/memory.js';
import { createSqliteRepository } from '../src/repositories/sqlite.js';
import { createCheckinService } from '../src/services/checkinService.js';
import { createTicketToken } from '../src/lib/ticketToken.js';
import { createRateLimiter } from '../src/lib/rateLimit.js';
import { securityHeaders } from '../src/http/securityHeaders.js';
import { DomainError } from '../src/domain/errors.js';
import { spawnSync } from 'node:child_process';

const TICKET_SECRET = 'build9-test-ticket-secret-that-is-long';

async function paidFixture(repository) {
  await repository.createUser({ id: 'attendee', role: 'attendee', status: 'active', name: 'A', email: 'a@example.test', passwordHash: 'x' });
  await repository.createUser({ id: 'staff', role: 'staff', status: 'active', name: 'S', email: 's@example.test', passwordHash: 'x' });
  await repository.insertEvent({ id: 'event-1', organizerId: 'attendee', title: 'One', city: 'Test', venue: 'Hall', startsAt: '2027-01-01T00:00:00.000Z', status: 'published' });
  await repository.insertTier({ id: 'tier-1', eventId: 'event-1', name: 'General', priceCents: 100, capacity: 10, sold: 1 });
  await repository.insertBooking({ id: 'booking-1', reference: 'A4WMMBBT', userId: 'attendee', eventId: 'event-1', tierId: 'tier-1', quantity: 1, amountCents: 100, status: 'paid', createdAt: '2026-01-01T00:00:00.000Z', paidAt: '2026-01-01T00:01:00.000Z' });
  await repository.assignStaffToEvent({ staffUserId: 'staff', eventId: 'event-1' });
  return createCheckinService({
    repository,
    ticketTokenSecret: TICKET_SECRET,
    now: () => new Date('2026-01-02T10:00:00.000Z'),
  });
}

describe('Build 9 check-in', () => {
  it('rejects reusing the access-token secret for ticket signing', () => {
    const result = spawnSync(
      process.execPath,
      ['--input-type=module', '-e', "import('./src/config.js')"],
      {
        cwd: new URL('..', import.meta.url),
        encoding: 'utf8',
        env: {
          ...process.env,
          NODE_ENV: 'test',
          ACCESS_TOKEN_SECRET: 'same-test-secret',
          TICKET_TOKEN_SECRET: 'same-test-secret',
        },
      },
    );
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /must be different/);
  });

  it('admit paid tickets and reject duplicate, wrong event, cancelled and refunded tickets', async () => {
    const repository = createMemoryRepository();
    const service = await paidFixture(repository);
    const code = createTicketToken('A4WMMBBT', 1_767_000_000, TICKET_SECRET);

    const admitted = await service.checkIn('staff', { eventId: 'event-1', ticketCode: code });
    assert.equal(admitted.status, 'checked_in');
    assert.equal(admitted.checkedInAt, '2026-01-02T10:00:00.000Z');

    await assert.rejects(
      service.checkIn('staff', { eventId: 'event-1', ticketCode: code }),
      (error) => error instanceof DomainError && error.code === 'ALREADY_CHECKED_IN',
    );
    await assert.rejects(
      service.checkIn('staff', { eventId: 'event-2', ticketCode: code }),
      (error) => error instanceof DomainError && error.code === 'WRONG_EVENT',
    );

    const cancelled = await repository.findBookingByReference('A4WMMBBT');
    await repository.updateBooking({ ...cancelled, status: 'cancelled', checkedInAt: undefined, checkedInBy: undefined });
    await assert.rejects(
      service.checkIn('staff', { eventId: 'event-1', ticketCode: code }),
      (error) => error instanceof DomainError && error.code === 'INVALID_STATE',
    );

    const refunded = await repository.findBookingByReference('A4WMMBBT');
    await repository.updateBooking({ ...refunded, status: 'refunded' });
    await assert.rejects(
      service.checkIn('staff', { eventId: 'event-1', ticketCode: code }),
      (error) => error instanceof DomainError && error.code === 'INVALID_STATE',
    );
  });

  it('allows exactly one SQLite simultaneous check-in', async () => {
    const repository = createSqliteRepository();
    const service = await paidFixture(repository);
    const code = createTicketToken('A4WMMBBT', 1_767_000_000, TICKET_SECRET);
    const results = await Promise.allSettled([
      service.checkIn('staff', { eventId: 'event-1', ticketCode: code }),
      service.checkIn('staff', { eventId: 'event-1', ticketCode: code }),
    ]);
    assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
    assert.equal(results.filter((result) => result.status === 'rejected').length, 1);
    const rejected = results.find((result) => result.status === 'rejected');
    assert.equal(rejected.reason.code, 'ALREADY_CHECKED_IN');
    const booking = await repository.findBookingByReference('A4WMMBBT');
    assert.equal(booking.status, 'checked_in');
    assert.equal(booking.checkedInAt, '2026-01-02T10:00:00.000Z');
  });

  it('rejects staff who are not assigned to the event', async () => {
    const repository = createMemoryRepository();
    const service = await paidFixture(repository);
    const code = createTicketToken('A4WMMBBT', 1_767_000_000, TICKET_SECRET);
    await assert.rejects(
      service.checkIn('other-staff', { eventId: 'event-1', ticketCode: code }),
      (error) => error instanceof DomainError && error.code === 'FORBIDDEN',
    );
  });

  it('applies bounded IP rate limiting and security headers', () => {
    let now = 1000;
    const limiter = createRateLimiter({ limit: 2, windowMs: 10_000, now: () => now });
    assert.equal(limiter.consume('127.0.0.1').allowed, true);
    assert.equal(limiter.consume('127.0.0.1').allowed, true);
    assert.equal(limiter.consume('127.0.0.1').allowed, false);
    assert.equal(limiter.consume('127.0.0.2').allowed, true);
    now += 10_000;
    assert.equal(limiter.consume('127.0.0.1').allowed, true);

    const headers = securityHeaders();
    assert.match(headers['content-security-policy'], /script-src 'self'/);
    assert.equal(headers['x-content-type-options'], 'nosniff');
  });
});
