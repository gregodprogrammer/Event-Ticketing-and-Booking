import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createTicketToken, verifyTicketToken } from '../src/lib/ticketToken.js';

describe('ticket tokens', () => {
  const secret = 'test-ticket-secret-that-is-long-enough';

  it('creates and verifies a valid signed ticket', () => {
    const token = createTicketToken('a4wmmbbt', 1_700_000_000, secret);
    assert.deepEqual(verifyTicketToken(token, secret), {
      bookingReference: 'A4WMMBBT',
      issuedAtSeconds: 1_700_000_000,
    });
  });

  it('rejects malformed, modified, and forged tickets', () => {
    const token = createTicketToken('A4WMMBBT', 1_700_000_000, secret);
    assert.throws(() => verifyTicketToken(token.slice(0, -1) + 'A', secret));
    assert.throws(() => verifyTicketToken(`${token}.extra`, secret));
    assert.throws(() => verifyTicketToken(token, 'different-ticket-secret-long-enough'));
  });

  it('contains only reference and issued-at in the payload', () => {
    const token = createTicketToken('A4WMMBBT', 1_700_000_000, secret);
    const encodedPayload = token.split('.')[1];
    const payload = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'));
    assert.deepEqual(Object.keys(payload).sort(), ['iat', 'ref']);
  });
});
