import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase } from '../src/db/connection.js';
import { createSqliteRepository } from '../src/repositories/sqlite.js';
import { verifyPassword } from '../src/lib/password.js';
import { createOrganizerAccount } from '../scripts/create-organizer.js';

const SCRIPT_PATH = fileURLToPath(new URL('../scripts/create-organizer.js', import.meta.url));
const PASSWORD = 'development-only-password';

describe('development Organizer provisioning script', () => {
  let directory;
  let databasePath;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'ticketing-organizer-'));
    databasePath = join(directory, 'organizers.db');
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  function runScript(overrides = {}) {
    const env = {
      ...process.env,
      NODE_ENV: 'development',
      DATABASE_PATH: databasePath,
      ORGANIZER_NAME: 'Ada Lovelace',
      ORGANIZER_EMAIL: ' ADA@Example.Test ',
      ORGANIZER_PASSWORD: PASSWORD,
      ...overrides,
    };
    return spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', SCRIPT_PATH], {
      env,
      encoding: 'utf8',
    });
  }

  it('refuses to run outside development without opening the configured database', () => {
    for (const NODE_ENV of ['production', 'test', '']) {
      const result = runScript({ NODE_ENV });

      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /INVALID_STATE: Organizer provisioning is only enabled in development/);
      assert.equal(existsSync(databasePath), false);
      assert.equal(result.stdout.includes(PASSWORD), false);
    }
  });

  it('rejects missing required operator inputs before opening the database', () => {
    for (const [key, message] of [
      ['ORGANIZER_NAME', 'ORGANIZER_NAME is required'],
      ['ORGANIZER_EMAIL', 'ORGANIZER_EMAIL is required'],
      ['ORGANIZER_PASSWORD', 'ORGANIZER_PASSWORD is required'],
    ]) {
      const result = runScript({ [key]: '' });

      assert.notEqual(result.status, 0);
      assert.match(result.stderr, new RegExp(`VALIDATION: ${message}`));
      assert.equal(existsSync(databasePath), false);
      assert.equal(result.stdout.includes(PASSWORD), false);
    }
  });

  it('creates an active Organizer with a normalized email, hashed password, and safe output', async () => {
    const result = runScript();

    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');
    assert.equal(result.stdout.includes(PASSWORD), false);

    const output = JSON.parse(result.stdout);
    assert.deepEqual(Object.keys(output.user).sort(), [
      'createdAt',
      'email',
      'id',
      'name',
      'role',
      'status',
    ]);
    assert.equal(output.user.name, 'Ada Lovelace');
    assert.equal(output.user.email, 'ada@example.test');
    assert.equal(output.user.role, 'organizer');
    assert.equal(output.user.status, 'active');

    const repository = createSqliteRepository({ path: databasePath });
    try {
      const stored = await repository.findUserById(output.user.id);
      assert.equal(stored.createdByOrganizerId, null);
      assert.equal(stored.passwordHash === PASSWORD, false);
      assert.equal(await verifyPassword(PASSWORD, stored.passwordHash), true);
      assert.equal(result.stdout.includes(stored.passwordHash), false);
    } finally {
      repository.close();
    }
  });

  it('reports duplicate email using the repository domain error without exposing credentials', async () => {
    const first = runScript();
    assert.equal(first.status, 0, first.stderr);

    const duplicate = runScript({
      ORGANIZER_NAME: 'Another Organizer',
      ORGANIZER_PASSWORD: 'another-development-password',
    });
    assert.notEqual(duplicate.status, 0);
    assert.match(duplicate.stderr, /EMAIL_TAKEN: Email is already registered/);
    assert.equal(duplicate.stdout.includes(PASSWORD), false);
    assert.equal(duplicate.stderr.includes(PASSWORD), false);

    const repository = createSqliteRepository({ path: databasePath });
    try {
      const stored = await repository.findUserByEmail('ada@example.test');
      assert.equal(stored.name, 'Ada Lovelace');
      assert.equal(stored.role, 'organizer');
    } finally {
      repository.close();
    }
  });

  it('closes the opened database once if repository construction fails', async () => {
    // events is left untouched by the schema (it has no index of its own), so it
    // opens cleanly and the repository's prepared statements fail afterwards.
    const malformed = new DatabaseSync(databasePath);
    malformed.exec('CREATE TABLE events (id TEXT PRIMARY KEY)');
    malformed.close();

    let openedDatabase;
    let closeCount = 0;
    const openTrackedDatabase = (path) => {
      const database = openDatabase(path);
      openedDatabase = database;
      return new Proxy(database, {
        get(target, property) {
          if (property === 'close') {
            return () => {
              closeCount += 1;
              return target.close();
            };
          }
          const value = Reflect.get(target, property, target);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
    };

    await assert.rejects(
      createOrganizerAccount({
        env: {
          NODE_ENV: 'development',
          ORGANIZER_NAME: 'Ada Lovelace',
          ORGANIZER_EMAIL: 'ada@example.test',
          ORGANIZER_PASSWORD: PASSWORD,
        },
        databasePath,
        openDatabaseFn: openTrackedDatabase,
        writeOutput: () => {},
      }),
    );

    assert.equal(closeCount, 1);
    assert.ok(openedDatabase);
    assert.throws(() => openedDatabase.prepare('SELECT 1'));
  });
});
