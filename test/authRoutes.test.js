import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMemoryRepository } from '../src/repositories/memory.js';
import { createSqliteRepository } from '../src/repositories/sqlite.js';
import { createTicketingServer } from '../src/server.js';
import { verifyAccessToken } from '../src/lib/token.js';

const TOKEN_SECRET = 'test-only-access-token-secret';

describe('authentication HTTP routes', () => {
  let server;
  let baseUrl;
  let repository;

  beforeEach(async () => {
    repository = createMemoryRepository();
    server = createTicketingServer({
      repository,
      tokenSecret: TOKEN_SECRET,
    });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  afterEach(async () => {
    if (server?.listening) await new Promise((resolve) => server.close(resolve));
  });

  async function post(path, body) {
    const response = await fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  }

  async function createStaffInvitation({
    suffix,
    status = 'pending',
    expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
  }) {
    const organizerId = `http-activation-organizer-${suffix}`;
    const staffId = `http-activation-staff-${suffix}`;
    const invitationToken = `http-activation-token-${suffix}`;

    await repository.createUser({
      id: organizerId,
      name: 'Activation Organizer',
      email: `${organizerId}@example.test`,
      passwordHash: 'organizer-password-hash',
      role: 'organizer',
      status: 'active',
    });
    await repository.createUser({
      id: staffId,
      name: 'Activation Staff',
      email: `${staffId}@example.test`,
      passwordHash: null,
      role: 'staff',
      status,
      createdByOrganizerId: organizerId,
    });

    const tokenHash = createHash('sha256').update(invitationToken).digest('hex');
    await repository.createStaffInvitation({
      id: `http-activation-invitation-${suffix}`,
      staffUserId: staffId,
      tokenHash,
      expiresAt,
    });

    return { staffId, invitationToken, tokenHash };
  }

  it('registers an attendee and returns an access token', async () => {
    const result = await post('/api/auth/register', {
      name: 'Ada Lovelace',
      email: ' ADA@Example.Test ',
      password: 'correct horse battery staple',
      role: 'staff',
    });

    assert.equal(result.status, 201);
    assert.equal(result.body.user.email, 'ada@example.test');
    assert.equal(result.body.user.role, 'attendee');
    assert.equal('passwordHash' in result.body.user, false);
    assert.equal(verifyAccessToken(result.body.accessToken, TOKEN_SECRET).sub, result.body.user.id);
  });

  it('logs in and rejects incorrect credentials generically', async () => {
    await post('/api/auth/register', {
      name: 'Ada Lovelace',
      email: 'ada@example.test',
      password: 'correct horse battery staple',
    });

    const loggedIn = await post('/api/auth/login', {
      email: ' ADA@EXAMPLE.TEST ',
      password: 'correct horse battery staple',
    });
    assert.equal(loggedIn.status, 200);
    assert.equal(loggedIn.body.user.email, 'ada@example.test');
    assert.equal('passwordHash' in loggedIn.body.user, false);

    const wrongPassword = await post('/api/auth/login', {
      email: 'ada@example.test',
      password: 'incorrect password',
    });
    const unknownEmail = await post('/api/auth/login', {
      email: 'unknown@example.test',
      password: 'incorrect password',
    });
    assert.equal(wrongPassword.status, 401);
    assert.equal(unknownEmail.status, 401);
    assert.deepEqual(wrongPassword.body, unknownEmail.body);
    assert.equal(wrongPassword.body.error.code, 'INVALID_CREDENTIALS');
  });

  it('reports validation and duplicate-email errors with appropriate HTTP statuses', async () => {
    const invalid = await post('/api/auth/register', {
      name: 'Ada',
      email: 'invalid',
      password: 'short',
    });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.body.error.code, 'VALIDATION');

    const registration = {
      name: 'Ada Lovelace',
      email: 'ada@example.test',
      password: 'correct horse battery staple',
    };
    assert.equal((await post('/api/auth/register', registration)).status, 201);
    const duplicate = await post('/api/auth/register', registration);
    assert.equal(duplicate.status, 409);
    assert.equal(duplicate.body.error.code, 'EMAIL_TAKEN');
  });

  it('activates Staff publicly and returns only the safe user without a JWT', async () => {
    const { staffId, invitationToken, tokenHash } = await createStaffInvitation({
      suffix: 'success',
    });
    const password = 'valid staff activation password';

    const result = await post('/api/auth/activate', { invitationToken, password });
    const storedUser = await repository.findUserById(staffId);
    const storedInvitation = await repository.findStaffInvitationByTokenHash(tokenHash);

    assert.equal(result.status, 200);
    assert.deepEqual(Object.keys(result.body), ['user']);
    assert.deepEqual(Object.keys(result.body.user).sort(), [
      'createdAt',
      'email',
      'id',
      'name',
      'role',
    ]);
    assert.equal(result.body.user.id, staffId);
    assert.equal(result.body.user.role, 'staff');
    assert.equal('accessToken' in result.body, false);
    assert.equal('passwordHash' in result.body.user, false);
    assert.equal('tokenHash' in result.body.user, false);
    assert.equal(storedUser.status, 'active');
    assert.equal(storedInvitation.usedAt !== null, true);
  });

  it('rejects missing invitation tokens and passwords with validation responses', async () => {
    for (const body of [
      { password: 'valid staff activation password' },
      { invitationToken: 'present-token' },
    ]) {
      const result = await post('/api/auth/activate', body);
      assert.equal(result.status, 400);
      assert.equal(result.body.error.code, 'VALIDATION');
    }
  });

  it('returns the same generic response for unusable invitations', async () => {
    const unknownToken = 'unknown-http-activation-token';
    const expired = await createStaffInvitation({
      suffix: 'expired',
      expiresAt: new Date(Date.now() - 1000).toISOString(),
    });
    const used = await createStaffInvitation({ suffix: 'used' });
    const ineligible = await createStaffInvitation({
      suffix: 'ineligible',
      status: 'disabled',
    });

    const usedHash = createHash('sha256').update(used.invitationToken).digest('hex');
    const activated = await repository.activateStaffFromInvitation({
      tokenHash: usedHash,
      passwordHash: 'already-set-password-hash',
      now: new Date().toISOString(),
    });
    assert.ok(activated);

    const responses = [];
    for (const invitationToken of [
      unknownToken,
      expired.invitationToken,
      used.invitationToken,
      ineligible.invitationToken,
    ]) {
      responses.push(
        await post('/api/auth/activate', {
          invitationToken,
          password: 'valid staff activation password',
        }),
      );
    }

    assert.deepEqual(responses[0], {
      status: 400,
      body: {
        error: {
          code: 'INVALID_INVITATION',
          message: 'Invitation is invalid or expired',
        },
      },
    });
    for (const response of responses.slice(1)) {
      assert.deepEqual(response, responses[0]);
    }
  });

  it('returns a generic internal error when activation persistence fails', async () => {
    const internalError = 'private activation database detail';
    repository.activateStaffFromInvitation = async () => {
      throw new Error(internalError);
    };

    const result = await post('/api/auth/activate', {
      invitationToken: 'valid-looking-token',
      password: 'valid staff activation password',
    });

    assert.equal(result.status, 500);
    assert.deepEqual(result.body, {
      error: {
        code: 'INTERNAL_ERROR',
        message: 'An unexpected error occurred',
      },
    });
    assert.equal(JSON.stringify(result.body).includes(internalError), false);
  });

  it('leaves existing event routes available', async () => {
    const response = await fetch(`${baseUrl}/api/events`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { events: [] });
  });
});

describe('SQLite-backed Staff activation HTTP route', () => {
  it('activates Staff through the real service and repository without a Bearer token', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'ticketing-activation-http-'));
    let repository;
    let server;

    try {
      repository = createSqliteRepository({ path: join(directory, 'activation.db') });
      const organizerId = 'sqlite-activation-organizer';
      const staffId = 'sqlite-activation-staff';
      const invitationToken = randomBytes(32).toString('base64url');
      const tokenHash = createHash('sha256').update(invitationToken).digest('hex');

      await repository.createUser({
        id: organizerId,
        name: 'SQLite Activation Organizer',
        email: 'sqlite-activation-organizer@example.test',
        passwordHash: 'organizer-password-hash',
        role: 'organizer',
        status: 'active',
      });
      await repository.createUser({
        id: staffId,
        name: 'SQLite Activation Staff',
        email: 'sqlite-activation-staff@example.test',
        passwordHash: null,
        role: 'staff',
        status: 'pending',
        createdByOrganizerId: organizerId,
      });
      await repository.createStaffInvitation({
        id: 'sqlite-activation-invitation',
        staffUserId: staffId,
        tokenHash,
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      });

      server = createTicketingServer({ repository, tokenSecret: TOKEN_SECRET });
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });

      const headers = { 'content-type': 'application/json' };
      assert.equal('authorization' in headers, false);
      const request = () =>
        fetch(`http://127.0.0.1:${server.address().port}/api/auth/activate`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            invitationToken,
            password: 'valid SQLite activation password',
          }),
        });
      const response = await request();
      const body = await response.json();
      const storedUser = await repository.findUserById(staffId);
      const storedInvitation = await repository.findStaffInvitationByTokenHash(tokenHash);

      assert.equal(response.status, 200);
      assert.deepEqual(Object.keys(body), ['user']);
      assert.deepEqual(Object.keys(body.user).sort(), [
        'createdAt',
        'email',
        'id',
        'name',
        'role',
      ]);
      assert.equal(body.user.id, staffId);
      assert.equal(body.user.role, 'staff');
      assert.equal('accessToken' in body, false);
      assert.equal('passwordHash' in body.user, false);
      assert.equal('tokenHash' in body.user, false);
      assert.equal(storedUser.status, 'active');
      assert.equal(storedUser.role, 'staff');
      assert.equal(storedInvitation.tokenHash, tokenHash);
      assert.notEqual(storedInvitation.usedAt, null);
      assert.equal(await repository.findStaffInvitationByTokenHash(invitationToken), undefined);

      const reusedResponse = await request();
      assert.equal(reusedResponse.status, 400);
      assert.deepEqual(await reusedResponse.json(), {
        error: {
          code: 'INVALID_INVITATION',
          message: 'Invitation is invalid or expired',
        },
      });
    } finally {
      try {
        if (server?.listening) {
          await new Promise((resolve) => server.close(resolve));
        }
      } finally {
        try {
          repository?.close();
        } finally {
          rmSync(directory, { recursive: true, force: true });
        }
      }
    }
  });
});
