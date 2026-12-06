// A pretend payment provider. No real money moves.
//
// It never sees a card number. In a real shop the browser sends the card to the
// provider and gets back a token; we only ever pass that token along.
// For the mock, the token decides the outcome:
//   'tok_success'  -> the charge succeeds
//   'tok_declined' -> the charge is declined
// Any other token is treated as declined as well.
//
// charge() is idempotent: a second successful call with the same key returns the
// first charge instead of charging again. A declined attempt is not remembered,
// so the attendee can try again with another card.

import { newId } from '../domain/ids.js';

export const SUCCESS_TOKEN = 'tok_success';
export const DECLINED_TOKEN = 'tok_declined';

export function createMockPaymentGateway({ delayMs = 0, refundFailures = 0 } = {}) {
  const chargesByKey = new Map();
  const chargesById = new Map();
  const refundsByKey = new Map();
  let chargeCount = 0;
  let refundCount = 0;

  if (!Number.isSafeInteger(refundFailures) || refundFailures < 0) {
    throw new TypeError('refundFailures must be a non-negative integer');
  }

  return {
    async charge({ amountCents, paymentToken, idempotencyKey }) {
      if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));

      const previous = chargesByKey.get(idempotencyKey);
      if (previous) return previous;

      if (paymentToken !== SUCCESS_TOKEN) {
        return { status: 'declined', reason: 'Card declined' };
      }

      chargeCount += 1;
      const result = { status: 'succeeded', chargeId: `ch_${newId()}`, amountCents };
      chargesByKey.set(idempotencyKey, result);
      chargesById.set(result.chargeId, result);
      return result;
    },

    async refund({ chargeId, amountCents, idempotencyKey }) {
      if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));

      const previous = refundsByKey.get(idempotencyKey);
      if (previous) return previous;

      const charge = chargesById.get(chargeId);
      if (
        !charge ||
        !Number.isSafeInteger(amountCents) ||
        amountCents < 0 ||
        amountCents > charge.amountCents ||
        typeof idempotencyKey !== 'string' ||
        idempotencyKey.trim() === ''
      ) {
        throw new TypeError('Refund details do not match a successful charge');
      }

      if (refundFailures > 0) {
        refundFailures -= 1;
        throw new Error('Mock refund provider is temporarily unavailable');
      }

      refundCount += 1;
      const result = {
        status: 'succeeded',
        refundId: `re_${newId()}`,
        chargeId,
        amountCents,
      };
      refundsByKey.set(idempotencyKey, result);
      return result;
    },

    get chargeCount() {
      return chargeCount;
    },
    get refundCount() {
      return refundCount;
    },
  };
}
