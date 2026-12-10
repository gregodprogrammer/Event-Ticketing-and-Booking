// Run with: ADMIN_NAME=... ADMIN_EMAIL=... ADMIN_PASSWORD=... npm run create:admin
//
// Provisioning an admin is deliberately an out-of-band operator action. There is
// no HTTP route that can create an admin, and no request body anywhere sets a
// role: registration always creates an attendee, Staff are invited by an
// organizer, and this script is the only path to the admin role.
//
// The script refuses to run unless NODE_ENV is `development` or the operator
// explicitly sets ADMIN_PROVISIONING_ENABLED=true. It prints only the safe user
// fields and never the password or its hash.

import { DomainError } from '../src/domain/errors.js';
import { newId } from '../src/domain/ids.js';
import { hashPassword } from '../src/lib/password.js';
import { openDatabase } from '../src/db/connection.js';
import { createSqliteRepository } from '../src/repositories/sqlite.js';
import { pathToFileURL } from 'node:url';

const MAX_NAME_LENGTH = 100;
const MAX_EMAIL_LENGTH = 254;
const MIN_PASSWORD_LENGTH = 12;
const MAX_PASSWORD_LENGTH = 1024;

function assertProvisioningEnabled(env) {
  const explicitlyEnabled = String(env.ADMIN_PROVISIONING_ENABLED ?? '').toLowerCase() === 'true';
  if (env.NODE_ENV !== 'development' && !explicitlyEnabled) {
    throw new DomainError(
      'INVALID_STATE',
      'Admin provisioning is disabled outside development unless ADMIN_PROVISIONING_ENABLED=true',
    );
  }
}

function requiredInput(env, key) {
  const value = env[key];
  if (typeof value !== 'string' || value.trim() === '') {
    throw new DomainError('VALIDATION', `${key} is required`);
  }
  return value;
}

function normalizeName(value) {
  const name = value.trim();
  if (name.length > MAX_NAME_LENGTH) {
    throw new DomainError(
      'VALIDATION',
      `ADMIN_NAME must be at most ${MAX_NAME_LENGTH} characters`,
    );
  }
  return name;
}

function normalizeEmail(value) {
  const email = value.trim().toLowerCase();
  if (email.length > MAX_EMAIL_LENGTH || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new DomainError('VALIDATION', 'ADMIN_EMAIL must be a valid email address');
  }
  return email;
}

function validatePassword(password) {
  if (password.length < MIN_PASSWORD_LENGTH || password.length > MAX_PASSWORD_LENGTH) {
    throw new DomainError(
      'VALIDATION',
      `ADMIN_PASSWORD must be between ${MIN_PASSWORD_LENGTH} and ${MAX_PASSWORD_LENGTH} characters`,
    );
  }
  return password;
}

export async function createAdminAccount({
  env = process.env,
  databasePath,
  openDatabaseFn = openDatabase,
  writeOutput = console.log,
} = {}) {
  assertProvisioningEnabled(env);

  const name = normalizeName(requiredInput(env, 'ADMIN_NAME'));
  const email = normalizeEmail(requiredInput(env, 'ADMIN_EMAIL'));
  const password = validatePassword(requiredInput(env, 'ADMIN_PASSWORD'));

  const targetDatabasePath =
    databasePath ?? (await import('../src/config.js')).DATABASE_PATH;
  let database;
  let repository;

  try {
    database = openDatabaseFn(targetDatabasePath);
    repository = createSqliteRepository({ db: database });
    const user = await repository.createUser({
      id: newId(),
      name,
      email,
      passwordHash: await hashPassword(password),
      // The only place in the codebase that assigns the admin role.
      role: 'admin',
      createdByOrganizerId: null,
      status: 'active',
    });

    writeOutput(
      JSON.stringify(
        {
          user: {
            id: user.id,
            name: user.name,
            email: user.email,
            role: user.role,
            status: user.status,
            createdAt: user.createdAt,
          },
        },
        null,
        2,
      ),
    );
  } finally {
    if (repository) {
      repository.close();
    } else if (database) {
      database.close();
    }
  }
}

async function main() {
  try {
    await createAdminAccount();
  } catch (error) {
    if (error instanceof DomainError) {
      console.error(`${error.code}: ${error.message}`);
    } else {
      console.error(`Admin creation failed: ${error.message}`);
    }
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
