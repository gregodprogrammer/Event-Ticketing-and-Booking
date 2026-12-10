import { createHmac, timingSafeEqual } from 'node:crypto';
import { TextDecoder } from 'node:util';
import { DomainError } from '../domain/errors.js';

const ALGORITHM = 'HS256';
const DEFAULT_EXPIRY_SECONDS = 60 * 60;
const SIGNATURE_LENGTH = 32;
const MAX_TOKEN_LENGTH = 8192;
const USER_ROLES = new Set(['attendee', 'organizer', 'staff', 'admin']);
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;
const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

function validationError() {
  return new DomainError('VALIDATION', 'Invalid access-token input');
}

function unauthenticatedError() {
  return new DomainError('UNAUTHENTICATED', 'Invalid or expired access token');
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function requireSecret(secret) {
  if (!isNonEmptyString(secret)) throw validationError();
}

function encodeJson(value) {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function decodeJsonSegment(segment) {
  if (!BASE64URL_PATTERN.test(segment)) return null;

  const bytes = Buffer.from(segment, 'base64url');
  if (bytes.toString('base64url') !== segment) return null;

  try {
    const text = utf8Decoder.decode(bytes);
    const value = JSON.parse(text);
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

function sign(input, secret) {
  return createHmac('sha256', secret).update(input).digest();
}

export function createAccessToken(
  user,
  secret,
  expiresInSeconds = DEFAULT_EXPIRY_SECONDS,
  now = Math.floor(Date.now() / 1000),
) {
  requireSecret(secret);
  if (
    !isRecord(user) ||
    !isNonEmptyString(user.id) ||
    !USER_ROLES.has(user.role) ||
    !Number.isSafeInteger(expiresInSeconds) ||
    expiresInSeconds <= 0 ||
    !Number.isSafeInteger(now) ||
    now < 0 ||
    !Number.isSafeInteger(now + expiresInSeconds)
  ) {
    throw validationError();
  }

  const header = encodeJson({ alg: ALGORITHM, typ: 'JWT' });
  const payload = encodeJson({
    sub: user.id,
    role: user.role,
    iat: now,
    exp: now + expiresInSeconds,
  });
  const signingInput = `${header}.${payload}`;
  const signature = sign(signingInput, secret).toString('base64url');

  return `${signingInput}.${signature}`;
}

export function verifyAccessToken(token, secret, now = Math.floor(Date.now() / 1000)) {
  if (
    !isNonEmptyString(secret) ||
    !isNonEmptyString(token) ||
    token.length > MAX_TOKEN_LENGTH ||
    !Number.isSafeInteger(now) ||
    now < 0
  ) {
    throw unauthenticatedError();
  }

  const segments = token.split('.');
  if (segments.length !== 3 || segments.some((segment) => segment.length === 0)) {
    throw unauthenticatedError();
  }

  const [encodedHeader, encodedPayload, encodedSignature] = segments;
  const header = decodeJsonSegment(encodedHeader);
  if (!header || header.alg !== ALGORITHM || (header.typ !== undefined && header.typ !== 'JWT')) {
    throw unauthenticatedError();
  }

  const providedSignature = BASE64URL_PATTERN.test(encodedSignature)
    ? Buffer.from(encodedSignature, 'base64url')
    : Buffer.alloc(0);
  if (
    providedSignature.length !== SIGNATURE_LENGTH ||
    providedSignature.toString('base64url') !== encodedSignature
  ) {
    throw unauthenticatedError();
  }

  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const expectedSignature = sign(signingInput, secret);
  if (!timingSafeEqual(expectedSignature, providedSignature)) {
    throw unauthenticatedError();
  }

  const payload = decodeJsonSegment(encodedPayload);
  if (
    !payload ||
    !isNonEmptyString(payload.sub) ||
    !USER_ROLES.has(payload.role) ||
    !Number.isSafeInteger(payload.iat) ||
    payload.iat < 0 ||
    payload.iat > now ||
    !Number.isSafeInteger(payload.exp) ||
    payload.exp <= payload.iat ||
    payload.exp <= now
  ) {
    throw unauthenticatedError();
  }

  return {
    sub: payload.sub,
    role: payload.role,
    iat: payload.iat,
    exp: payload.exp,
  };
}
