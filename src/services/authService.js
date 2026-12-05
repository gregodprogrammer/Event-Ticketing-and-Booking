import { createHash } from 'node:crypto';
import { DomainError } from '../domain/errors.js';
import { newId } from '../domain/ids.js';
import { createAccessToken } from '../lib/token.js';
import { hashPassword, verifyPassword } from '../lib/password.js';

const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 1024;
const MAX_NAME_LENGTH = 100;
const MAX_EMAIL_LENGTH = 254;
const INVALID_CREDENTIALS_MESSAGE = 'Invalid email or password';

function validationError(message) {
  return new DomainError('VALIDATION', message);
}

function requireObject(input) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw validationError('Request body must be a JSON object');
  }
  return input;
}

function normalizeEmail(value) {
  if (typeof value !== 'string') {
    throw validationError('email must be a valid email address');
  }
  const email = value.trim().toLowerCase();
  if (
    email.length > MAX_EMAIL_LENGTH ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
  ) {
    throw validationError('email must be a valid email address');
  }
  return email;
}

function requireName(value) {
  if (typeof value !== 'string') {
    throw validationError('name must be a non-empty string');
  }
  const name = value.trim();
  if (name.length === 0 || name.length > MAX_NAME_LENGTH) {
    throw validationError(`name must be between 1 and ${MAX_NAME_LENGTH} characters`);
  }
  return name;
}

function requirePassword(value) {
  if (
    typeof value !== 'string' ||
    value.length < MIN_PASSWORD_LENGTH ||
    value.length > MAX_PASSWORD_LENGTH
  ) {
    throw validationError(
      `password must be between ${MIN_PASSWORD_LENGTH} and ${MAX_PASSWORD_LENGTH} characters`,
    );
  }
  return value;
}

function requireInvitationToken(value) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw validationError('invitationToken is required');
  }
  return value;
}

function toSafeUser(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    createdAt: user.createdAt,
  };
}

function invalidCredentialsError() {
  return new DomainError('INVALID_CREDENTIALS', INVALID_CREDENTIALS_MESSAGE);
}

function invalidInvitationError() {
  return new DomainError('INVALID_INVITATION', 'Invitation is invalid or expired');
}

export function createAuthService({ repository, tokenSecret, expiresInSeconds } = {}) {
  return {
    async register(input) {
      const { name, email, password } = requireObject(input);
      const user = await repository.createUser({
        id: newId(),
        name: requireName(name),
        email: normalizeEmail(email),
        passwordHash: await hashPassword(requirePassword(password)),
        role: 'attendee',
      });

      return {
        user: toSafeUser(user),
        accessToken: createAccessToken(user, tokenSecret, expiresInSeconds),
      };
    },

    async activateStaff(input) {
      const { invitationToken, password } = requireObject(input);
      const token = requireInvitationToken(invitationToken);
      const validPassword = requirePassword(password);
      const tokenHash = createHash('sha256').update(token).digest('hex');
      const passwordHash = await hashPassword(validPassword);
      const now = new Date().toISOString();
      const user = await repository.activateStaffFromInvitation({
        tokenHash,
        passwordHash,
        now,
      });

      if (!user) throw invalidInvitationError();
      return { user: toSafeUser(user) };
    },

    async login(input) {
      const { email, password } = requireObject(input);
      const normalizedEmail = normalizeEmail(email);
      const validPassword = requirePassword(password);
      const user = await repository.findUserByEmail(normalizedEmail);

      if (
        !user ||
        user.status !== 'active' ||
        typeof user.passwordHash !== 'string' ||
        !(await verifyPassword(validPassword, user.passwordHash))
      ) {
        throw invalidCredentialsError();
      }

      return {
        user: toSafeUser(user),
        accessToken: createAccessToken(user, tokenSecret, expiresInSeconds),
      };
    },
  };
}
