import { DomainError } from './errors.js';

const DAY_MS = 24 * 60 * 60 * 1000;

function timestamp(value, field) {
  const result = value instanceof Date ? value.getTime() : Date.parse(value);
  if (!Number.isFinite(result)) {
    throw new DomainError('VALIDATION', `${field} must be a valid timestamp`);
  }
  return result;
}

export function calculateRefund({ amountCents, startsAt, now }) {
  if (!Number.isSafeInteger(amountCents) || amountCents < 0) {
    throw new DomainError('VALIDATION', 'amountCents must be a non-negative whole number');
  }

  const startsAtMs = timestamp(startsAt, 'startsAt');
  const nowMs = timestamp(now, 'now');
  const timeUntilStart = startsAtMs - nowMs;

  if (timeUntilStart <= 0) {
    throw new DomainError('EVENT_STARTED', 'This event has already started');
  }

  const percentage = timeUntilStart >= 7 * DAY_MS ? 100 : timeUntilStart >= 2 * DAY_MS ? 50 : 0;
  const policyTier = percentage === 100 ? 'full' : percentage === 50 ? 'partial' : 'none';
  const refundAmountCents =
    percentage === 100 ? amountCents : percentage === 50 ? Math.floor(amountCents / 2) : 0;

  return {
    refundAmountCents,
    percentage,
    policyTier,
  };
}
