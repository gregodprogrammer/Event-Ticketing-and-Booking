import { createHmac } from 'node:crypto';
import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError } from '../src/domain/errors.js';
import { createAccessToken, verifyAccessToken } from '../src/lib/token.js';
import { createAuthGuards } from '../src/http/guards.js';
import { createMemoryRepository } from '../src/repositories/memory.js';

const TOKEN_SECRET = 'test-only-access-token-secret';
const NOW = 1_798_000_000;

function makeToken({ id = 'verified-user', role = 'attendee', issuedAt = NOW, expiresAt = NOW + 60 } = {}) {
  return createAccessToken({ id, role }, TOKEN_SECRET, expiresAt - issuedAt, issuedAt);
}

function makeContext(token, overrides = {}) {
  return {
    request: {
      headers: {
        authorization: token === undefined ? undefined : `Bearer ${token}`,
        ...overrides.headers,
      },
    },
    params: {},
    query: {},
    body: {},
    ...overrides.context,
  };
}

function makeUnsupportedAlgorithmToken() {
  const header = Buffer.from(JSON.stringify({ alg: 'HS512', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      sub: 'verified-user',
      role: 'attendee',
      iat: NOW,
      exp: NOW + 60,
    }),
  ).toString('base64url');
  const signingInput = `${header}.${payload}`;
  const signature = createHmac('sha512', TOKEN_SECRET).update(signingInput).digest('base64url');
  return `${signingInput}.${signature}`;
}

async function makeRepository(users = []) {
  const repository = createMemoryRepository();
  for (const { id, role, status = 'active' } of users) {
    await repository.createUser({
      id,
      name: `Test ${id}`,
      email: `${id}@example.test`,
      passwordHash: 'secret-hash-that-must-not-reach-context',
      role,
      status,
    });
  }
  return repository;
}

function makeGuards(repository) {
  return createAuthGuards({ repository, tokenSecret: TOKEN_SECRET, now: NOW });
}

function assertUnauthenticated(promise) {
  return assert.rejects(
    promise,
    (error) => error instanceof DomainError && error.code === 'UNAUTHENTICATED',
  );
}

describe('HTTP authentication guards', () => {
  let repository;
  let guards;

  beforeEach(async () => {
    repository = await makeRepository([
      { id: 'verified-user', role: 'attendee' },
      { id: 'attendee-17', role: 'attendee' },
      { id: 'organizer-1', role: 'organizer' },
      { id: 'staff-1', role: 'staff' },
    ]);
    guards = makeGuards(repository);
  });

  it('authenticates an active Attendee and exposes no repository secrets', async () => {
    const token = makeToken({ id: 'attendee-17', role: 'attendee' });
    const result = await guards.requireUser(async ({ user }) => user)(makeContext(token));

    assert.deepEqual(result, { id: 'attendee-17', role: 'attendee' });
  });

  it('authenticates an active Organizer using the persisted role', async () => {
    const token = makeToken({ id: 'organizer-1', role: 'organizer' });
    const result = await guards.requireUser(async ({ user }) => user)(makeContext(token));

    assert.deepEqual(result, { id: 'organizer-1', role: 'organizer' });
  });

  it('authenticates an active Staff member using the persisted role', async () => {
    const token = makeToken({ id: 'staff-1', role: 'staff' });
    const result = await guards.requireUser(async ({ user }) => user)(makeContext(token));

    assert.deepEqual(result, { id: 'staff-1', role: 'staff' });
  });

  it('rejects a missing Authorization header', async () => {
    await assertUnauthenticated(guards.requireUser(() => {})(makeContext()));
  });

  it('rejects the wrong authentication scheme', async () => {
    const token = makeToken();
    const context = makeContext(token, { headers: { authorization: `Basic ${token}` } });

    await assertUnauthenticated(guards.requireUser(() => {})(context));
  });

  it('rejects an empty Bearer token', async () => {
    const context = makeContext(undefined, { headers: { authorization: 'Bearer   ' } });

    await assertUnauthenticated(guards.requireUser(() => {})(context));
  });

  it('rejects malformed Authorization headers', async () => {
    const token = makeToken();
    for (const authorization of ['Bearer', `Bearer ${token} extra`, `Bearer\t${token}\n`]) {
      const context = makeContext(undefined, { headers: { authorization } });
      await assertUnauthenticated(guards.requireUser(() => {})(context));
    }
  });

  it('rejects an invalid JWT', async () => {
    await assertUnauthenticated(guards.requireUser(() => {})(makeContext('not-a-jwt')));
  });

  it('rejects a tampered JWT', async () => {
    const token = makeToken();
    const [header, payload, signature] = token.split('.');
    const changedSignature = `${signature[0] === 'A' ? 'B' : 'A'}${signature.slice(1)}`;

    await assertUnauthenticated(
      guards.requireUser(() => {})(makeContext(`${header}.${payload}.${changedSignature}`)),
    );
  });

  it('rejects an expired JWT', async () => {
    const token = makeToken({ issuedAt: NOW - 120, expiresAt: NOW - 60 });

    await assertUnauthenticated(guards.requireUser(() => {})(makeContext(token)));
  });

  it('rejects a JWT with an unsupported algorithm', async () => {
    await assertUnauthenticated(
      guards.requireUser(() => {})(makeContext(makeUnsupportedAlgorithmToken())),
    );
  });

  it('does not let x-user-id override the verified identity', async () => {
    const token = makeToken({ id: 'verified-user', role: 'attendee' });
    const context = makeContext(token, { headers: { 'x-user-id': 'spoofed-user' } });
    const result = await guards.requireUser(async ({ user }) => user)(context);

    assert.deepEqual(result, { id: 'verified-user', role: 'attendee' });
  });

  it('does not let a body userId override the verified identity', async () => {
    const token = makeToken({ id: 'verified-user', role: 'attendee' });
    const context = makeContext(token, { context: { body: { userId: 'spoofed-user' } } });
    const result = await guards.requireUser(async ({ user }) => user)(context);

    assert.deepEqual(result, { id: 'verified-user', role: 'attendee' });
  });

  it('does not let a body role override the persisted role', async () => {
    const token = makeToken({ id: 'verified-user', role: 'attendee' });
    const context = makeContext(token, { context: { body: { role: 'organizer' } } });
    const result = await guards.requireUser(async ({ user }) => user)(context);

    assert.deepEqual(result, { id: 'verified-user', role: 'attendee' });
  });

  it('does not let query parameters override the persisted identity or role', async () => {
    const token = makeToken({ id: 'verified-user', role: 'attendee' });
    const context = makeContext(token, {
      context: { query: { userId: 'spoofed-user', role: 'organizer' } },
    });
    const result = await guards.requireUser(async ({ user }) => user)(context);

    assert.deepEqual(result, { id: 'verified-user', role: 'attendee' });
  });

  it('enriches a copy of the handler context without mutating its request data', async () => {
    const token = makeToken();
    const context = makeContext(token, {
      headers: { 'x-user-id': 'spoofed-user' },
      context: { body: { userId: 'spoofed-user', role: 'organizer' }, user: { id: 'forged' } },
    });
    const originalHeaders = { ...context.request.headers };
    const originalBody = { ...context.body };
    let receivedContext;

    await guards.requireUser(async (enrichedContext) => {
      receivedContext = enrichedContext;
    })(context);

    assert.notEqual(receivedContext, context);
    assert.equal(receivedContext.request, context.request);
    assert.deepEqual(receivedContext.user, { id: 'verified-user', role: 'attendee' });
    assert.deepEqual(context.request.headers, originalHeaders);
    assert.deepEqual(context.body, originalBody);
    assert.deepEqual(context.user, { id: 'forged' });
  });
});

describe('HTTP authorization guards', () => {
  let repository;
  let guards;

  beforeEach(async () => {
    repository = await makeRepository([
      { id: 'verified-user', role: 'attendee' },
      { id: 'organizer-1', role: 'organizer' },
    ]);
    guards = makeGuards(repository);
  });

  it('invokes the protected handler for an explicitly allowed persisted role', async () => {
    const token = makeToken({ id: 'organizer-1', role: 'organizer' });
    let receivedUser;
    const handler = guards.requireRole(['organizer'], async ({ user }) => {
      receivedUser = user;
      return 'allowed';
    });

    assert.equal(await handler(makeContext(token)), 'allowed');
    assert.deepEqual(receivedUser, { id: 'organizer-1', role: 'organizer' });
  });

  it('rejects a disallowed persisted role and does not invoke the protected handler', async () => {
    const token = makeToken({ id: 'verified-user', role: 'attendee' });
    let handlerCalled = false;
    const handler = guards.requireRole(['organizer'], async () => {
      handlerCalled = true;
    });

    await assert.rejects(
      handler(makeContext(token)),
      (error) => error instanceof DomainError && error.code === 'FORBIDDEN',
    );
    assert.equal(handlerCalled, false);
  });

  it('does not grant roles implicitly through a hierarchy', async () => {
    const cases = [
      { actualRole: 'organizer', allowedRoles: ['staff'] },
      { actualRole: 'staff', allowedRoles: ['organizer'] },
      { actualRole: 'attendee', allowedRoles: ['organizer'] },
    ];

    for (const { actualRole, allowedRoles } of cases) {
      const id = `role-${actualRole}`;
      const roleRepository = await makeRepository([{ id, role: actualRole }]);
      const token = makeToken({ id, role: actualRole });
      await assert.rejects(
        makeGuards(roleRepository).requireRole(allowedRoles, () => {})(makeContext(token)),
        (error) => error instanceof DomainError && error.code === 'FORBIDDEN',
      );
    }
  });

  it('returns UNAUTHENTICATED before checking roles and does not invoke the handler', async () => {
    let handlerCalled = false;
    const handler = guards.requireRole(['organizer'], async () => {
      handlerCalled = true;
    });

    await assertUnauthenticated(handler(makeContext()));
    assert.equal(handlerCalled, false);
  });

  it('rejects empty or invalid role allowlists', () => {
    const handler = () => {};

    assert.throws(() => guards.requireRole([], handler), TypeError);
    assert.throws(() => guards.requireRole('organizer', handler), TypeError);
    assert.throws(() => guards.requireRole(['unknown'], handler), TypeError);
    assert.throws(() => guards.requireRole([,], handler), TypeError);
  });
});

describe('current account authentication checks', () => {
  it('looks up the verified subject exactly once per authenticated request', async () => {
    const calls = [];
    const repository = {
      async findUserById(id) {
        calls.push(id);
        return { id, role: 'staff', status: 'active' };
      },
    };
    const token = makeToken({ id: 'staff-1', role: 'staff' });
    const result = await makeGuards(repository).requireUser(
      async ({ user }) => user,
    )(makeContext(token));

    assert.deepEqual(calls, ['staff-1']);
    assert.deepEqual(result, { id: 'staff-1', role: 'staff' });
  });

  for (const role of ['staff', 'organizer', 'attendee']) {
    it(`invalidates the same unexpired ${role} JWT after account disablement`, async () => {
      const id = `disable-${role}`;
      const repository = await makeRepository([{ id, role }]);
      const guards = makeGuards(repository);
      const originalToken = makeToken({ id, role });
      const claims = verifyAccessToken(originalToken, TOKEN_SECRET, NOW);
      const protectedRequest = guards.requireUser(async ({ user }) => ({
        status: 200,
        user,
      }));

      assert.equal(claims.sub, id);
      assert.ok(claims.exp > NOW);
      assert.deepEqual(await protectedRequest(makeContext(originalToken)), {
        status: 200,
        user: { id, role },
      });

      await repository.updateUserStatus(id, 'disabled');

      await assertUnauthenticated(protectedRequest(makeContext(originalToken)));
      assert.ok(verifyAccessToken(originalToken, TOKEN_SECRET, NOW).exp > NOW);
    });
  }

  it('rejects pending Staff with a valid JWT', async () => {
    const repository = await makeRepository([{ id: 'pending-staff', role: 'staff', status: 'pending' }]);
    const token = makeToken({ id: 'pending-staff', role: 'staff' });

    await assertUnauthenticated(makeGuards(repository).requireUser(() => {})(makeContext(token)));
  });

  it('rejects a previously issued valid JWT when its user no longer exists', async () => {
    const token = makeToken({ id: 'deleted-user', role: 'staff' });

    await assertUnauthenticated(
      makeGuards(await makeRepository()).requireUser(() => {})(makeContext(token)),
    );
  });

  it('uses the persisted role when a JWT has a stale Organizer claim', async () => {
    const repository = await makeRepository([{ id: 'role-changed', role: 'attendee' }]);
    const token = makeToken({ id: 'role-changed', role: 'organizer' });
    const guards = makeGuards(repository);
    let receivedUser;

    const handler = guards.requireRole(['organizer'], async ({ user }) => {
      receivedUser = user;
      return 'allowed';
    });

    await assert.rejects(
      handler(makeContext(token)),
      (error) => error instanceof DomainError && error.code === 'FORBIDDEN',
    );
    assert.deepEqual(receivedUser, undefined);
  });

  it('does not deny permissions based on a stale JWT role when persisted role allows them', async () => {
    const repository = await makeRepository([{ id: 'role-changed', role: 'organizer' }]);
    const token = makeToken({ id: 'role-changed', role: 'attendee' });
    const result = await makeGuards(repository).requireRole(
      ['organizer'],
      async ({ user }) => user,
    )(makeContext(token));

    assert.deepEqual(result, { id: 'role-changed', role: 'organizer' });
  });

  it('propagates repository lookup failures for the HTTP error handler', async () => {
    const repositoryError = new Error('database unavailable');
    const repository = {
      async findUserById() {
        throw repositoryError;
      },
    };
    const token = makeToken();

    await assert.rejects(
      makeGuards(repository).requireUser(() => {})(makeContext(token)),
      (error) => error === repositoryError,
    );
  });
});

describe('optional HTTP authentication guard', () => {
  it('passes an anonymous context when Authorization is absent', async () => {
    const repository = await makeRepository();
    const guards = makeGuards(repository);
    const context = makeContext(undefined, {
      context: { user: { id: 'forged-user', role: 'organizer' } },
    });
    const result = await guards.withOptionalUser(async ({ user }) => user)(context);

    assert.equal(result, null);
    assert.deepEqual(context.user, { id: 'forged-user', role: 'organizer' });
  });

  it('supplies the current persisted principal when a valid Bearer token is present', async () => {
    const repository = await makeRepository([{ id: 'organizer-1', role: 'organizer' }]);
    const guards = makeGuards(repository);
    const token = makeToken({ id: 'organizer-1', role: 'organizer' });
    const result = await guards.withOptionalUser(async ({ user }) => user)(makeContext(token));

    assert.deepEqual(result, { id: 'organizer-1', role: 'organizer' });
  });

  it('rejects invalid supplied credentials rather than treating the request as anonymous', async () => {
    const guards = makeGuards(await makeRepository());
    const context = makeContext(undefined, {
      headers: { authorization: 'Bearer invalid.token' },
    });
    await assertUnauthenticated(guards.withOptionalUser(() => {})(context));

    const expiredToken = makeToken({ issuedAt: NOW - 120, expiresAt: NOW - 60 });
    await assertUnauthenticated(guards.withOptionalUser(() => {})(makeContext(expiredToken)));
  });
});
