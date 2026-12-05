import { createHmac } from 'node:crypto';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError } from '../src/domain/errors.js';
import { createAccessToken, verifyAccessToken } from '../src/lib/token.js';

const SECRET = 'a-test-secret-that-is-long-enough';
const NOW = 1_798_000_000;
const USER = {
  id: 'user-123',
  role: 'attendee',
  password: 'must-not-be-included',
  passwordHash: 'must-not-be-included-either',
};

function encodeJson(value) {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function makeToken(payload, header = { alg: 'HS256', typ: 'JWT' }, secret = SECRET) {
  const signingInput = `${encodeJson(header)}.${encodeJson(payload)}`;
  const signature = createHmac('sha256', secret).update(signingInput).digest('base64url');
  return `${signingInput}.${signature}`;
}

function assertUnauthenticated(callback) {
  assert.throws(
    callback,
    (error) => error instanceof DomainError && error.code === 'UNAUTHENTICATED',
  );
}

describe('access tokens', () => {
  it('creates a three-segment HS256 JWT', () => {
    const token = createAccessToken(USER, SECRET, 900, NOW);
    const [header, payload, signature] = token.split('.');

    assert.equal(token.split('.').length, 3);
    assert.deepEqual(JSON.parse(Buffer.from(header, 'base64url').toString('utf8')), {
      alg: 'HS256',
      typ: 'JWT',
    });
    assert.ok(payload.length > 0);
    assert.ok(signature.length > 0);
  });

  it('verifies a valid token', async () => {
    const token = createAccessToken(USER, SECRET, 900, NOW);

    assert.deepEqual(await verifyAccessToken(token, SECRET, NOW), {
      sub: USER.id,
      role: USER.role,
      iat: NOW,
      exp: NOW + 900,
    });
  });

  it('includes the user ID and role claims', async () => {
    const token = createAccessToken({ id: 'organizer-7', role: 'organizer' }, SECRET, 60, NOW);

    const claims = await verifyAccessToken(token, SECRET, NOW);
    assert.equal(claims.sub, 'organizer-7');
    assert.equal(claims.role, 'organizer');
  });

  it('sets issued-at and expiration claims from the supplied duration and time', async () => {
    const token = createAccessToken(USER, SECRET, 120, NOW);
    const claims = await verifyAccessToken(token, SECRET, NOW);

    assert.equal(claims.iat, NOW);
    assert.equal(claims.exp, NOW + 120);
  });

  it('rejects an expired token', async () => {
    const token = createAccessToken(USER, SECRET, 60, NOW);

    assertUnauthenticated(() => verifyAccessToken(token, SECRET, NOW + 60));
  });

  it('rejects an invalid signature', async () => {
    const token = createAccessToken(USER, SECRET, 60, NOW);
    const [header, payload, signature] = token.split('.');
    const changedSignature = `${signature[0] === 'A' ? 'B' : 'A'}${signature.slice(1)}`;

    assertUnauthenticated(() => verifyAccessToken(`${header}.${payload}.${changedSignature}`, SECRET, NOW));
  });

  it('rejects malformed tokens', async () => {
    for (const token of ['', 'one.two', 'one.two.three.four', 'a.b.c', 'eyJhbGciOiJIUzI1NiJ9.@@.abc']) {
      assertUnauthenticated(() => verifyAccessToken(token, SECRET, NOW));
    }
  });

  it('rejects a missing secret', async () => {
    assert.throws(
      () => createAccessToken(USER, '', 60, NOW),
      (error) => error instanceof DomainError && error.code === 'VALIDATION',
    );
    assertUnauthenticated(() => verifyAccessToken('a.b.c', '', NOW));
  });

  it('rejects unsupported algorithms', async () => {
    const token = makeToken(
      { sub: USER.id, role: USER.role, iat: NOW, exp: NOW + 60 },
      { alg: 'HS512', typ: 'JWT' },
    );

    assertUnauthenticated(() => verifyAccessToken(token, SECRET, NOW));
  });

  it('rejects a missing subject', async () => {
    const token = makeToken({ role: USER.role, iat: NOW, exp: NOW + 60 });

    assertUnauthenticated(() => verifyAccessToken(token, SECRET, NOW));
  });

  it('does not include password or passwordHash in the JWT payload', () => {
    const token = createAccessToken(USER, SECRET, 60, NOW);
    const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));

    assert.deepEqual(Object.keys(payload).sort(), ['exp', 'iat', 'role', 'sub']);
    assert.equal(JSON.stringify(payload).includes(USER.password), false);
    assert.equal(JSON.stringify(payload).includes(USER.passwordHash), false);
  });

  it('rejects invalid creation inputs', () => {
    for (const user of [
      null,
      {},
      { id: 'user-123' },
      { id: ' ', role: 'attendee' },
      { id: 'user-123', role: 'unknown' },
    ]) {
      assert.throws(
        () => createAccessToken(user, SECRET, 60, NOW),
        (error) => error instanceof DomainError && error.code === 'VALIDATION',
      );
    }
    assert.throws(
      () => createAccessToken(USER, SECRET, 0, NOW),
      (error) => error instanceof DomainError && error.code === 'VALIDATION',
    );
  });
});
