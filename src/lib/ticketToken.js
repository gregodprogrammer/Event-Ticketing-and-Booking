import { createHmac, timingSafeEqual } from 'node:crypto';
import { TextDecoder } from 'node:util';
import { DomainError } from '../domain/errors.js';

const ALGORITHM = 'HS256';
const SIGNATURE_LENGTH = 32;
const MAX_TOKEN_LENGTH = 8192;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;
const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

function invalidTokenError() {
  return new DomainError('INVALID_TICKET', 'The ticket code is invalid');
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function requireSecret(secret) {
  if (!isNonEmptyString(secret)) {
    throw new TypeError('ticket signing secret must be a non-empty string');
  }
}

function encodeJson(value) {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function decodeJsonSegment(segment) {
  if (!BASE64URL_PATTERN.test(segment)) return null;
  const bytes = Buffer.from(segment, 'base64url');
  if (bytes.toString('base64url') !== segment) return null;
  try {
    const value = JSON.parse(utf8Decoder.decode(bytes));
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

export function createTicketToken(bookingReference, issuedAtSeconds, secret) {
  requireSecret(secret);
  if (!isNonEmptyString(bookingReference)) {
    throw new TypeError('bookingReference must be a non-empty string');
  }
  if (!Number.isSafeInteger(issuedAtSeconds) || issuedAtSeconds < 0) {
    throw new TypeError('issuedAtSeconds must be a non-negative integer');
  }

  const header = encodeJson({ alg: ALGORITHM, typ: 'TICKET' });
  const payload = encodeJson({
    ref: bookingReference.trim().toUpperCase(),
    iat: issuedAtSeconds,
  });
  const signingInput = `${header}.${payload}`;
  const signature = createHmac('sha256', secret).update(signingInput).digest();
  return `${signingInput}.${signature.toString('base64url')}`;
}

export function verifyTicketToken(token, secret) {
  if (
    !isNonEmptyString(secret) ||
    !isNonEmptyString(token) ||
    token.length > MAX_TOKEN_LENGTH
  ) {
    throw invalidTokenError();
  }

  const segments = token.split('.');
  if (segments.length !== 3 || segments.some((segment) => segment.length === 0)) {
    throw invalidTokenError();
  }
  const [encodedHeader, encodedPayload, encodedSignature] = segments;
  const header = decodeJsonSegment(encodedHeader);
  if (!header || header.alg !== ALGORITHM || header.typ !== 'TICKET') {
    throw invalidTokenError();
  }

  const providedSignature = BASE64URL_PATTERN.test(encodedSignature)
    ? Buffer.from(encodedSignature, 'base64url')
    : Buffer.alloc(0);
  if (
    providedSignature.length !== SIGNATURE_LENGTH ||
    providedSignature.toString('base64url') !== encodedSignature
  ) {
    throw invalidTokenError();
  }

  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const expectedSignature = createHmac('sha256', secret).update(signingInput).digest();
  if (!timingSafeEqual(expectedSignature, providedSignature)) {
    throw invalidTokenError();
  }

  const payload = decodeJsonSegment(encodedPayload);
  if (
    !payload ||
    !isNonEmptyString(payload.ref) ||
    !Number.isSafeInteger(payload.iat) ||
    payload.iat < 0 ||
    Object.keys(payload).sort().join(',') !== 'iat,ref'
  ) {
    throw invalidTokenError();
  }
  return { bookingReference: payload.ref.toUpperCase(), issuedAtSeconds: payload.iat };
}
