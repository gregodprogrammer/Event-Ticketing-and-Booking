import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DomainError } from '../src/domain/errors.js';
import { createMemoryRepository } from '../src/repositories/memory.js';
import { createAuthService } from '../src/services/authService.js';
import { hashPassword, verifyPassword } from '../src/lib/password.js';
import { verifyAccessToken } from '../src/lib/token.js';

const TOKEN_SECRET = 'test-only-access-token-secret';
const VALID_REGISTRATION = {
  name: ' Ada Lovelace ',
  email: '  ADA@Example.Test ',
  password: 'correct horse battery staple',
};

describe('authentication service', () => {
  let repository;
  let authService;

  beforeEach(() => {
    repository = createMemoryRepository();
    authService = createAuthService({ repository, tokenSecret: TOKEN_SECRET });
  });

  async function createStaffInvitation({
    suffix,
    status = 'pending',
    expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
  }) {
    const organizerId = `activation-owner-${suffix}`;
    const staffId = `activation-staff-${suffix}`;
    const rawToken = `raw-invitation-token-${suffix}`;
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
      name: 'Pending Staff',
      email: `${staffId}@example.test`,
      passwordHash: null,
      role: 'staff',
      status,
      createdByOrganizerId: organizerId,
    });
    const tokenHash = createHash('sha256').update(rawToken).digest('hex');
    const invitation = await repository.createStaffInvitation({
      id: `activation-invitation-${suffix}`,
      staffUserId: staffId,
      tokenHash,
      expiresAt,
    });
    return { staffId, rawToken, tokenHash, invitation };
  }

  it('registers a normalized attendee with a hashed password and safe response', async () => {
    const result = await authService.register({ ...VALID_REGISTRATION, role: 'organizer' });
    const stored = await repository.findUserByEmail('ada@example.test');

    assert.equal(result.user.name, 'Ada Lovelace');
    assert.equal(result.user.email, 'ada@example.test');
    assert.equal(result.user.role, 'attendee');
    assert.notEqual(stored.passwordHash, VALID_REGISTRATION.password);
    assert.equal(await verifyPassword(VALID_REGISTRATION.password, stored.passwordHash), true);
    assert.deepEqual(Object.keys(result.user).sort(), ['createdAt', 'email', 'id', 'name', 'role']);
    assert.equal('password' in result.user, false);
    assert.equal('passwordHash' in result.user, false);
    assert.equal('password_hash' in result.user, false);

    const claims = verifyAccessToken(result.accessToken, TOKEN_SECRET);
    assert.equal(claims.sub, stored.id);
    assert.equal(claims.role, 'attendee');
  });

  it('rejects duplicate email addresses with EMAIL_TAKEN', async () => {
    await authService.register(VALID_REGISTRATION);

    await assert.rejects(
      authService.register({ ...VALID_REGISTRATION, email: 'ada@example.test' }),
      (error) => error instanceof DomainError && error.code === 'EMAIL_TAKEN',
    );
  });

  it('validates registration fields and reasonable lengths', async () => {
    for (const input of [
      null,
      [],
      { ...VALID_REGISTRATION, name: ' ' },
      { ...VALID_REGISTRATION, name: 'a'.repeat(101) },
      { ...VALID_REGISTRATION, email: 'not-an-email' },
      { ...VALID_REGISTRATION, email: 'a'.repeat(250) + '@example.test' },
      { ...VALID_REGISTRATION, password: 'short' },
      { ...VALID_REGISTRATION, password: 'x'.repeat(1025) },
    ]) {
      await assert.rejects(
        authService.register(input),
        (error) => error instanceof DomainError && error.code === 'VALIDATION',
      );
    }

    assert.equal(await repository.findUserByEmail('ada@example.test'), undefined);
  });

  it('logs in with a normalized email and returns a valid token and safe user', async () => {
    const registered = await authService.register(VALID_REGISTRATION);
    const result = await authService.login({
      email: ' ADA@EXAMPLE.TEST ',
      password: VALID_REGISTRATION.password,
    });

    assert.deepEqual(result.user, registered.user);
    assert.equal(verifyAccessToken(result.accessToken, TOKEN_SECRET).sub, registered.user.id);
    assert.equal('passwordHash' in result.user, false);
    assert.equal('password_hash' in result.user, false);
  });

  it('activates the invited Staff account with a hashed password and safe result', async () => {
    const { staffId, rawToken, tokenHash } = await createStaffInvitation({
      suffix: 'success',
    });
    const password = 'new staff password';
    const activate = repository.activateStaffFromInvitation.bind(repository);
    let receivedInput;
    repository.activateStaffFromInvitation = async (input) => {
      receivedInput = input;
      return activate(input);
    };

    const result = await authService.activateStaff({
      invitationToken: rawToken,
      password,
      staffId: 'untrusted-staff',
      email: 'untrusted@example.test',
      role: 'organizer',
      createdByOrganizerId: 'untrusted-owner',
      status: 'active',
    });
    const storedUser = await repository.findUserById(staffId);
    const storedInvitation = await repository.findStaffInvitationByTokenHash(tokenHash);

    assert.deepEqual(Object.keys(receivedInput).sort(), ['now', 'passwordHash', 'tokenHash']);
    assert.equal(receivedInput.tokenHash, tokenHash);
    assert.notEqual(receivedInput.tokenHash, rawToken);
    assert.equal(await verifyPassword(password, receivedInput.passwordHash), true);
    assert.equal(storedUser.passwordHash, receivedInput.passwordHash);
    assert.equal(storedUser.status, 'active');
    assert.equal(storedUser.role, 'staff');
    assert.equal(storedInvitation.usedAt, receivedInput.now);
    assert.equal(storedInvitation.tokenHash, tokenHash);
    assert.equal(await repository.findStaffInvitationByTokenHash(rawToken), undefined);
    assert.deepEqual(Object.keys(result), ['user']);
    assert.deepEqual(Object.keys(result.user).sort(), [
      'createdAt',
      'email',
      'id',
      'name',
      'role',
    ]);
    assert.equal(result.user.id, staffId);
    assert.equal('passwordHash' in result.user, false);
    assert.equal('tokenHash' in result.user, false);
    assert.equal('invitationToken' in result, false);
    assert.equal('accessToken' in result, false);

    const loggedIn = await authService.login({
      email: storedUser.email,
      password,
    });
    assert.equal(loggedIn.user.id, staffId);
    assert.equal(loggedIn.user.role, 'staff');
  });

  it('validates activation token and password before calling the repository', async () => {
    let activationCalls = 0;
    repository.activateStaffFromInvitation = async () => {
      activationCalls += 1;
    };

    for (const input of [
      null,
      { password: 'valid password' },
      { invitationToken: '', password: 'valid password' },
      { invitationToken: '   ', password: 'valid password' },
      { invitationToken: 'token-without-password' },
      { invitationToken: 'token-with-short-password', password: 'short' },
      { invitationToken: 'token-with-long-password', password: 'x'.repeat(1025) },
    ]) {
      await assert.rejects(
        authService.activateStaff(input),
        (error) => error instanceof DomainError && error.code === 'VALIDATION',
      );
    }

    assert.equal(activationCalls, 0);
  });

  it('uses one generic activation error for unknown, expired, used and ineligible invitations', async () => {
    const password = 'valid activation password';
    const unknownToken = 'unknown-activation-token';
    const fixtures = [
      {
        rawToken: unknownToken,
        tokenHash: createHash('sha256').update(unknownToken).digest('hex'),
      },
      await createStaffInvitation({
        suffix: 'expired',
        expiresAt: new Date(Date.now() - 1000).toISOString(),
      }),
      await createStaffInvitation({ suffix: 'used' }),
      await createStaffInvitation({ suffix: 'not-pending', status: 'disabled' }),
    ];

    const usedFixture = fixtures[2];
    const alreadyUsed = await repository.activateStaffFromInvitation({
      tokenHash: usedFixture.tokenHash,
      passwordHash: 'existing-password-hash',
      now: new Date().toISOString(),
    });
    assert.ok(alreadyUsed);

    const errors = [];
    for (const fixture of fixtures) {
      await assert.rejects(
        authService.activateStaff({
          invitationToken: fixture.rawToken,
          password,
        }),
        (error) => {
          errors.push(error);
          return error instanceof DomainError && error.code === 'INVALID_INVITATION';
        },
      );
      assert.equal(errors.at(-1).message, 'Invitation is invalid or expired');
      assert.equal(errors.at(-1).message.includes(fixture.rawToken), false);
      assert.equal(errors.at(-1).message.includes(fixture.tokenHash), false);
    }
    assert.equal(new Set(errors.map((error) => error.message)).size, 1);
  });

  it('propagates activation repository failures without a success result', async () => {
    const repositoryError = new DomainError('INVALID_REFERENCE', 'Repository failure');
    const failingService = createAuthService({
      repository: {
        activateStaffFromInvitation: async () => {
          throw repositoryError;
        },
      },
      tokenSecret: TOKEN_SECRET,
    });

    await assert.rejects(
      failingService.activateStaff({
        invitationToken: 'valid-looking-token',
        password: 'valid password',
      }),
      (error) => error === repositoryError,
    );
  });

  it('allows active Organizers to log in', async () => {
    const password = 'organizer login password';
    await repository.createUser({
      id: 'login-organizer',
      name: 'Active Organizer',
      email: 'active-organizer@example.test',
      passwordHash: await hashPassword(password),
      role: 'organizer',
      status: 'active',
    });

    const result = await authService.login({
      email: 'active-organizer@example.test',
      password,
    });
    assert.equal(result.user.role, 'organizer');
    assert.equal(result.user.id, 'login-organizer');
  });

  it('rejects pending and disabled Staff using generic invalid credentials', async () => {
    const password = 'correct staff password';
    const passwordHash = await hashPassword(password);
    for (const status of ['pending', 'disabled']) {
      await repository.createUser({
        id: `login-${status}-staff`,
        name: `${status} Staff`,
        email: `${status}-staff@example.test`,
        passwordHash,
        role: 'staff',
        status,
      });
    }

    const errors = [];
    for (const email of ['pending-staff@example.test', 'disabled-staff@example.test']) {
      await assert.rejects(
        authService.login({ email, password }),
        (error) => {
          errors.push(error);
          return error instanceof DomainError && error.code === 'INVALID_CREDENTIALS';
        },
      );
    }
    await assert.rejects(
      authService.login({ email: 'missing-staff@example.test', password }),
      (error) => {
        errors.push(error);
        return error instanceof DomainError && error.code === 'INVALID_CREDENTIALS';
      },
    );

    assert.equal(errors[0].message, errors[1].message);
    assert.equal(errors[1].message, errors[2].message);
    assert.equal(errors[1].message, 'Invalid email or password');
  });

  it('uses the same generic authentication error for unknown email and wrong password', async () => {
    await authService.register(VALID_REGISTRATION);

    const attempts = [
      { email: 'missing@example.test', password: VALID_REGISTRATION.password },
      { email: VALID_REGISTRATION.email, password: 'a different valid password' },
    ];
    const errors = [];
    for (const input of attempts) {
      await assert.rejects(authService.login(input), (error) => {
        errors.push(error);
        return error instanceof DomainError && error.code === 'INVALID_CREDENTIALS';
      });
    }
    assert.equal(errors[0].message, errors[1].message);
  });

  it('does not authenticate placeholder users', async () => {
    await repository.insertEvent({
      id: 'event-1',
      organizerId: 'placeholder-user',
      title: 'Test event',
      city: 'Lagos',
      venue: '',
      startsAt: '2026-12-05T17:00:00.000Z',
      status: 'draft',
    });

    await assert.rejects(
      authService.login({ email: 'placeholder@example.test', password: 'valid password' }),
      (error) => error instanceof DomainError && error.code === 'INVALID_CREDENTIALS',
    );
  });
});
