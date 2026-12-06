import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { calculateRefund } from '../src/domain/refundPolicy.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const START = Date.parse('2027-01-20T12:00:00.000Z');

describe('refund policy', () => {
  it('uses the full-refund tier at exactly seven days', () => {
    assert.deepEqual(
      calculateRefund({
        amountCents: 101,
        startsAt: new Date(START),
        now: new Date(START - 7 * DAY_MS),
      }),
      { refundAmountCents: 101, percentage: 100, policyTier: 'full' },
    );
  });

  it('uses the half-refund tier just under seven days', () => {
    assert.deepEqual(
      calculateRefund({
        amountCents: 101,
        startsAt: new Date(START),
        now: new Date(START - 7 * DAY_MS + 60 * 60 * 1000),
      }),
      { refundAmountCents: 50, percentage: 50, policyTier: 'partial' },
    );
  });

  it('uses the half-refund tier at exactly two days', () => {
    assert.deepEqual(
      calculateRefund({
        amountCents: 101,
        startsAt: new Date(START),
        now: new Date(START - 2 * DAY_MS),
      }),
      { refundAmountCents: 50, percentage: 50, policyTier: 'partial' },
    );
  });

  it('uses the zero-refund tier just under two days', () => {
    assert.deepEqual(
      calculateRefund({
        amountCents: 101,
        startsAt: new Date(START),
        now: new Date(START - 2 * DAY_MS + 60 * 60 * 1000),
      }),
      { refundAmountCents: 0, percentage: 0, policyTier: 'none' },
    );
  });

  it('rejects events that have started and invalid money values', () => {
    assert.throws(
      () => calculateRefund({ amountCents: 100, startsAt: new Date(START), now: new Date(START) }),
      { code: 'EVENT_STARTED' },
    );
    assert.throws(
      () => calculateRefund({
        amountCents: 1.5,
        startsAt: new Date(START),
        now: new Date(START - DAY_MS),
      }),
      { code: 'VALIDATION' },
    );
  });
});
