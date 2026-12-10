// Build 5: open a SQLite database with node:sqlite (built into Node 22.13+).
//
// openDatabase(':memory:') gives a fresh, empty database that disappears when it
// is closed. Tests use that. The server passes a file path, so data survives a
// restart.

import { mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const SCHEMA = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');

export const MEMORY = ':memory:';

function migrateUserColumns(db) {
  const columns = new Set(db.prepare('PRAGMA table_info(users)').all().map((column) => column.name));

  if (!columns.has('password_hash')) {
    db.exec('ALTER TABLE users ADD COLUMN password_hash TEXT');
  }
  if (!columns.has('created_by_organizer_id')) {
    db.exec('ALTER TABLE users ADD COLUMN created_by_organizer_id TEXT REFERENCES users (id)');
  }
  if (!columns.has('status')) {
    db.exec(
      "ALTER TABLE users ADD COLUMN status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'pending', 'disabled'))",
    );
  }
}

function migrateBookingColumns(db) {
  const table = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'bookings'")
    .get();
  if (!table) return;

  const columns = new Set(db.prepare('PRAGMA table_info(bookings)').all().map((column) => column.name));
  if (!columns.has('operation')) {
    db.exec("ALTER TABLE bookings ADD COLUMN operation TEXT CHECK (operation IN ('paying', 'refunding'))");
  }
  if (!columns.has('expired_at')) {
    db.exec('ALTER TABLE bookings ADD COLUMN expired_at TEXT');
  }
  if (!columns.has('checked_in_at')) {
    db.exec('ALTER TABLE bookings ADD COLUMN checked_in_at TEXT');
  }
  if (!columns.has('checked_in_by')) {
    db.exec('ALTER TABLE bookings ADD COLUMN checked_in_by TEXT REFERENCES users (id)');
  }
}

const USER_TABLE_COLUMNS = Object.freeze([
  'id',
  'name',
  'email',
  'password_hash',
  'role',
  'created_by_organizer_id',
  'status',
  'created_at',
]);

function usersTableAllowsAdmin(db) {
  const table = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'")
    .get();
  // No table yet: schema.sql creates it with the new constraint.
  if (!table) return true;
  return /['"]admin['"]/.test(table.sql ?? '');
}

// Build 10. SQLite cannot add a value to an existing CHECK constraint, so the
// only way to admit a new role on an existing database is to rebuild the table:
// create the new shape, copy every row in its original order, drop the old
// table, rename. PRAGMA foreign_keys is a no-op inside a transaction, so it is
// switched off around the swap and every relationship is checked again with
// PRAGMA foreign_key_check before COMMIT. A failure rolls back and leaves the
// original table exactly as it was.
function migrateUserRoleConstraint(db) {
  if (usersTableAllowsAdmin(db)) return false;

  const columns = new Set(
    db.prepare('PRAGMA table_info(users)').all().map((column) => column.name),
  );
  // Only a real users table is rebuilt. A malformed or unrelated table is left
  // alone so the rest of startup fails exactly as it did before Build 10.
  const required = ['id', 'name', 'email', 'role', 'created_at'];
  if (!required.every((column) => columns.has(column))) return false;

  const selectList = USER_TABLE_COLUMNS.map((column) => {
    if (columns.has(column)) return column;
    if (column === 'status') return "'active'";
    if (column === 'created_at') return "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";
    return 'NULL';
  }).join(', ');

  db.exec('PRAGMA foreign_keys = OFF');
  try {
    db.exec('BEGIN IMMEDIATE');
    try {
      const before = db.prepare('SELECT COUNT(*) AS count FROM users').get().count;
      db.exec(`
        CREATE TABLE users_role_migration (
          id          TEXT PRIMARY KEY,
          name        TEXT,
          email       TEXT UNIQUE,
          password_hash TEXT,
          role        TEXT CHECK (role IN ('organizer', 'attendee', 'staff', 'admin')),
          created_by_organizer_id TEXT REFERENCES users (id),
          status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'pending', 'disabled')),
          created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
        )
      `);
      db.exec(
        `INSERT INTO users_role_migration (${USER_TABLE_COLUMNS.join(', ')})
         SELECT ${selectList} FROM users ORDER BY rowid`,
      );
      db.exec('DROP TABLE users');
      db.exec('ALTER TABLE users_role_migration RENAME TO users');

      const after = db.prepare('SELECT COUNT(*) AS count FROM users').get().count;
      if (after !== before) {
        throw new Error('The admin role migration changed the number of users');
      }
      const violations = db.prepare('PRAGMA foreign_key_check').all();
      if (violations.length > 0) {
        throw new Error('Foreign key check failed after the admin role migration');
      }
      db.exec('COMMIT');
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // The transaction may already have been rolled back by SQLite.
      }
      throw error;
    }
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
  return true;
}

function initializeDatabase(db) {
  db.exec('BEGIN IMMEDIATE');
  try {
    migrateBookingColumns(db);
    db.exec(SCHEMA);
    migrateUserColumns(db);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  // Runs after the schema transaction, so every users column exists by now.
  migrateUserRoleConstraint(db);
}

export function openDatabase(path = MEMORY) {
  if (path !== MEMORY) mkdirSync(dirname(path), { recursive: true });

  const db = new DatabaseSync(path);
  try {
    // SQLite does not check FOREIGN KEY constraints unless it is asked to.
    db.exec('PRAGMA foreign_keys = ON;');
    if (path !== MEMORY) {
      // Readers do not block the writer, and a second process waits up to 5 s
      // for a lock instead of failing at once.
      db.exec('PRAGMA journal_mode = WAL;');
      db.exec('PRAGMA busy_timeout = 5000;');
    }
    initializeDatabase(db);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
