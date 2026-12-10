// Build 10: the pure rules that every booking dashboard query goes through.
// No HTTP and no database: just parsing, refusal and the ordering rule that the
// memory and SQLite repositories must agree on.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
  parseBookingQuery,
  matchesBookingFilters,
  sortBookingRows,
} from '../src/domain/bookingQuery.js';
import { DomainError } from '../src/domain/errors.js';

const isValidation = (error) => error instanceof DomainError && error.code === 'VALIDATION';

function assertValidation(fn, pattern) {
  assert.throws(fn, (error) => {
    assert.ok(isValidation(error), `expected VALIDATION, got ${error?.code}`);
    if (pattern) assert.match(error.message, pattern);
    return true;
  });
}

const row = (overrides = {}) => ({
  reference: 'AAAA1111',
  status: 'paid',
  eventId: 'event-1',
  organizerId: 'org-1',
  attendeeId: 'ada',
  createdAt: '2026-01-01T00:00:00.000Z',
  paidAt: '2026-01-01T00:05:00.000Z',
  amountCents: 1000,
  ...overrides,
});

describe('parseBookingQuery', () => {
  it('applies the documented defaults', () => {
    const query = parseBookingQuery({});
    assert.deepEqual(query.filters, {});
    assert.equal(query.sort, 'createdAt');
    assert.equal(query.order, 'desc');
    assert.equal(query.page, 1);
    assert.equal(query.pageSize, DEFAULT_PAGE_SIZE);
    assert.equal(query.pageSize, 20);
    assert.equal(query.limit, 21);
    assert.equal(query.offset, 0);
  });

  it('computes the offset and fetches one extra row', () => {
    const query = parseBookingQuery({ page: '3', pageSize: '25' });
    assert.equal(query.page, 3);
    assert.equal(query.pageSize, 25);
    assert.equal(query.offset, 50);
    assert.equal(query.limit, 26);
  });

  it('accepts the maximum page size and refuses one more', () => {
    assert.equal(parseBookingQuery({ pageSize: String(MAX_PAGE_SIZE) }).pageSize, 100);
    assertValidation(() => parseBookingQuery({ pageSize: '101' }), /pageSize/);
  });

  it('validates page and pageSize as whole numbers', () => {
    for (const page of ['0', '-1', '1.5', 'abc', '']) {
      if (page === '') {
        assert.equal(parseBookingQuery({ page }).page, 1);
        continue;
      }
      assertValidation(() => parseBookingQuery({ page }), /page/);
    }
    for (const pageSize of ['0', '-5', '2.5', 'many']) {
      assertValidation(() => parseBookingQuery({ pageSize }), /pageSize/);
    }
    assertValidation(() => parseBookingQuery({ page: '10001' }), /page/);
  });

  it('refuses unknown parameters instead of ignoring them', () => {
    assertValidation(() => parseBookingQuery({ limit: '10' }), /Unknown query parameter/);
    assertValidation(() => parseBookingQuery({ offset: '10' }), /Unknown query parameter/);
    assertValidation(() => parseBookingQuery({ userId: 'ada' }), /Unknown query parameter/);
  });

  it('refuses filters that the endpoint does not allow', () => {
    assertValidation(
      () => parseBookingQuery({ organizerId: 'org-1' }, { allowed: ['status'] }),
      /not supported for this endpoint/,
    );
  });

  it('validates the booking status', () => {
    for (const status of ['pending', 'paid', 'cancelled', 'refunded', 'checked_in']) {
      assert.equal(parseBookingQuery({ status }).filters.status, status);
    }
    assertValidation(() => parseBookingQuery({ status: 'paid; DROP TABLE bookings' }), /status/);
  });

  it('normalises dates and refuses a reversed range', () => {
    const query = parseBookingQuery({
      from: '2026-01-01',
      to: '2026-02-01T12:30:00Z',
    });
    assert.equal(query.filters.from, '2026-01-01T00:00:00.000Z');
    assert.equal(query.filters.to, '2026-02-01T12:30:00.000Z');

    assertValidation(() => parseBookingQuery({ from: 'not-a-date' }), /from/);
    assertValidation(() => parseBookingQuery({ to: 'yesterday' }), /to/);
    assertValidation(
      () => parseBookingQuery({ from: '2026-02-01T00:00:00Z', to: '2026-01-01T00:00:00Z' }),
      /earlier/,
    );
  });

  it('normalises a reference search and refuses wildcards', () => {
    assert.equal(parseBookingQuery({ q: ' ab12 ' }).filters.referencePrefix, 'AB12');
    assertValidation(() => parseBookingQuery({ q: '%' }), /q must be/);
    assertValidation(() => parseBookingQuery({ q: '_' }), /q must be/);
    assertValidation(() => parseBookingQuery({ q: 'A'.repeat(33) }), /q must be/);
  });

  it('refuses identifiers with whitespace or no content', () => {
    assertValidation(() => parseBookingQuery({ eventId: '   ' }), /eventId/);
    assertValidation(() => parseBookingQuery({ eventId: 'event 1' }), /eventId/);
    assertValidation(() => parseBookingQuery({ attendeeId: 'a'.repeat(129) }), /attendeeId/);
  });

  it('whitelists sort keys and directions', () => {
    assert.equal(parseBookingQuery({ sort: 'amountCents' }).sort, 'amountCents');
    assert.equal(parseBookingQuery({ sort: 'paidAt', order: 'ASC' }).order, 'asc');
    for (const sort of ['created_at', 'amount_cents', 'createdAt; --', 'reference']) {
      assertValidation(() => parseBookingQuery({ sort }), /sort/);
    }
    for (const order of ['down', 'DESC; --', '1']) {
      assertValidation(() => parseBookingQuery({ order }), /order/);
    }
  });

  it('treats empty values as absent, the way browsers send an empty field', () => {
    const query = parseBookingQuery({ status: '', page: '', pageSize: '', q: '' });
    assert.deepEqual(query.filters, {});
    assert.equal(query.page, 1);
    assert.equal(query.pageSize, DEFAULT_PAGE_SIZE);
  });
});

describe('matchesBookingFilters', () => {
  it('matches every filter it is given', () => {
    const value = row();
    assert.equal(matchesBookingFilters(value, {}), true);
    assert.equal(matchesBookingFilters(value, { status: 'paid' }), true);
    assert.equal(matchesBookingFilters(value, { status: 'cancelled' }), false);
    assert.equal(matchesBookingFilters(value, { eventId: 'event-1' }), true);
    assert.equal(matchesBookingFilters(value, { organizerId: 'org-2' }), false);
    assert.equal(matchesBookingFilters(value, { attendeeId: 'ada' }), true);
    assert.equal(matchesBookingFilters(value, { from: '2026-01-01T00:00:00.000Z' }), true);
    assert.equal(matchesBookingFilters(value, { from: '2026-01-02T00:00:00.000Z' }), false);
    assert.equal(matchesBookingFilters(value, { to: '2026-01-01T00:00:00.000Z' }), true);
    assert.equal(matchesBookingFilters(value, { referencePrefix: 'AAA' }), true);
    assert.equal(matchesBookingFilters(value, { referencePrefix: 'BBB' }), false);
  });
});

describe('sortBookingRows', () => {
  it('sorts newest first by default and breaks ties by reference', () => {
    const rows = [
      row({ reference: 'BBBB2222', createdAt: '2026-01-02T00:00:00.000Z' }),
      row({ reference: 'CCCC3333', createdAt: '2026-01-02T00:00:00.000Z' }),
      row({ reference: 'AAAA1111', createdAt: '2026-01-03T00:00:00.000Z' }),
    ];
    assert.deepEqual(
      sortBookingRows(rows).map((item) => item.reference),
      ['AAAA1111', 'BBBB2222', 'CCCC3333'],
    );
    assert.deepEqual(
      sortBookingRows(rows, 'createdAt', 'asc').map((item) => item.reference),
      ['BBBB2222', 'CCCC3333', 'AAAA1111'],
    );
  });

  it('puts missing values last in both directions', () => {
    const rows = [
      row({ reference: 'PAID0001', paidAt: '2026-01-02T00:00:00.000Z' }),
      row({ reference: 'UNPAID01', paidAt: null }),
      row({ reference: 'PAID0002', paidAt: '2026-01-01T00:00:00.000Z' }),
    ];
    assert.deepEqual(
      sortBookingRows(rows, 'paidAt', 'desc').map((item) => item.reference),
      ['PAID0001', 'PAID0002', 'UNPAID01'],
    );
    assert.deepEqual(
      sortBookingRows(rows, 'paidAt', 'asc').map((item) => item.reference),
      ['PAID0002', 'PAID0001', 'UNPAID01'],
    );
  });

  it('sorts numbers and does not mutate the input array', () => {
    const rows = [
      row({ reference: 'BBBB2222', amountCents: 500 }),
      row({ reference: 'AAAA1111', amountCents: 100 }),
      row({ reference: 'CCCC3333', amountCents: 900 }),
    ];
    const snapshot = rows.map((item) => item.reference);
    assert.deepEqual(
      sortBookingRows(rows, 'amountCents', 'asc').map((item) => item.amountCents),
      [100, 500, 900],
    );
    assert.deepEqual(rows.map((item) => item.reference), snapshot);
  });
});
