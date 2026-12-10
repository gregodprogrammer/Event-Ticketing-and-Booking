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

// Columns Build 10 must find (or be able to add) before it can rebuild users.
const REQUIRED_USER_COLUMNS = Object.freeze(['id', 'name', 'email', 'role', 'created_at']);

function usersTableDefinition(db) {
  return db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'")
    .get();
}

// SQLite stores the CREATE TABLE statement as it was written, including
// comments. Strip them before reading a constraint so prose can never be
// mistaken for SQL.
function stripSqlComments(sql) {
  return sql.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ');
}

// The role allowlist of the role column's own CHECK constraint. It is matched
// deliberately narrowly: 'admin' may legitimately appear elsewhere in the table
// definition (another column's DEFAULT, a comment) without the constraint
// allowing the role, and a rebuild that is skipped for that reason leaves an
// admin that can never be provisioned.
const ROLE_CHECK =
  /(?:^|[(,\s])role\s+TEXT\s+(?:NOT\s+NULL\s+)?CHECK\s*\(\s*role\s+IN\s*\(([^)]*)\)/i;

function usersTableAllowsAdmin(db) {
  const table = usersTableDefinition(db);
  // No table yet: schema.sql creates it with the new constraint.
  if (!table) return true;
  const roleCheck = ROLE_CHECK.exec(stripSqlComments(table.sql ?? ''));
  // No role CHECK at all: not the Build 9 contract, so the rebuild adds it.
  if (!roleCheck) return false;
  // Case matters: the CHECK itself compares case-sensitively.
  return /'admin'|"admin"/.test(roleCheck[1]);
}

// Build 10 knows the Build 9 users table and nothing more. The rebuild copies a
// fixed list of columns, so it can neither repair a table that is missing a
// required column nor keep a column it does not know about. Both cases are
// refused here, before anything is written: a silently skipped migration would
// leave an admin that can never be provisioned, and a rebuild would drop the
// unknown column and its data.
function userTableColumns(db) {
  return db.prepare('PRAGMA table_info(users)').all().map((column) => column.name);
}

function assertUsersTableIsMigratable(db) {
  const table = usersTableDefinition(db);
  // A fresh database has no users table yet; schema.sql creates it correctly.
  if (!table) return;

  const columns = userTableColumns(db);
  const missing = REQUIRED_USER_COLUMNS.filter((column) => !columns.includes(column));
  if (missing.length > 0) {
    throw new Error(
      `The users table is missing required column(s): ${missing.join(', ')}. Nothing was changed. Restore the table from a backup, or recreate it with the Build 9 definition, and start again.`,
    );
  }

  // No rebuild is needed, so an unknown column is harmless and must not stop the
  // application from starting.
  if (usersTableAllowsAdmin(db)) return;

  const unexpected = columns.filter((column) => !USER_TABLE_COLUMNS.includes(column));
  if (unexpected.length > 0) {
    throw new Error(
      `The admin role migration cannot run: the users table has column(s) this build does not know about (${unexpected.join(', ')}). Nothing was changed. Move or remove the extra column(s), take a backup, and start again.`,
    );
  }
}

// Build 10. SQLite cannot add a value to an existing CHECK constraint, so the
// only way to admit a new role on an existing database is to rebuild the table:
// create the new shape, copy every row in its original order, drop the old
// table, rename. PRAGMA foreign_keys is a no-op inside a transaction, so it is
// switched off around the swap and every relationship is checked again with
// PRAGMA foreign_key_check before COMMIT. A failure rolls back and leaves the
// original table exactly as it was.
function migrateUserRoleConstraint(db) {
  // belt and braces: openDatabase() runs this before anything else, but the
  // rebuild itself must never be lossy or work on a table it cannot understand.
  assertUsersTableIsMigratable(db);
  if (usersTableAllowsAdmin(db)) return false;

  const columns = new Set(userTableColumns(db));

  const selectList = USER_TABLE_COLUMNS.map((column) => {
    if (columns.has(column)) return column;
    if (column === 'status') return "'active'";
    if (column === 'created_at') return "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";
    return 'NULL';
  }).join(', ');

  // Dropping the old table also drops any index or trigger attached to it.
  // Capture their definitions first and recreate them against the new table, so
  // an operator's own objects survive and only the CHECK constraint changes.
  const tableObjects = db
    .prepare(
      `SELECT type, name, sql
         FROM sqlite_master
        WHERE tbl_name = 'users' AND type IN ('index', 'trigger') AND sql IS NOT NULL
        ORDER BY type, name`,
    )
    .all();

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

      // Recreate the indexes and triggers that belonged to the old users table.
      for (const object of tableObjects) {
        db.exec(object.sql);
      }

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

// The Build 5 to Build 9 initialisation sequence, unchanged. The order matters:
//   1. add the booking columns that predate the schema file (Build 8 added
//      operation, expired_at and the check-in columns to existing bookings);
//   2. run schema.sql, which creates every missing table and index;
//   3. add the user columns that predate the schema file (Build 7 added
//      password_hash, created_by_organizer_id and status).
// The three steps share one transaction, so a failure leaves the database
// exactly as it was.
function migrateSchema(db) {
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
}

// Build 10. Widening the users.role CHECK requires a table rebuild, so it runs
// only after migrateSchema(): by then the users table exists and every column
// the copy reads is present. It keeps its own transaction and its own rollback,
// so a failure leaves a valid Build 9 database rather than a half-migrated one.
// The preflight runs first: a users table that cannot be migrated is rejected
// before the schema step writes even an index, so a refused migration changes
// nothing at all.
function initializeDatabase(db) {
  assertUsersTableIsMigratable(db);
  migrateSchema(db);
  migrateUserRoleConstraint(db);
}

export function openDatabase(path = MEMORY) {
  if (path !== MEMORY) mkdirSync(dirname(path), { recursive: true });

  const db = new DatabaseSync(path);
  try {
    // Build 10: refuse a users table that cannot be migrated before anything
    // persistent happens. `PRAGMA journal_mode = WAL` rewrites the database
    // header, so it must come after this check: a refused database is then left
    // with its original journal mode, schema and bytes.
    assertUsersTableIsMigratable(db);

    // SQLite does not check FOREIGN KEY constraints unless it is asked to.
    db.exec('PRAGMA foreign_keys = ON;');
    if (path !== MEMORY) {
      // Readers do not block the writer, and a second process waits up to 5 s
      // for a lock instead of failing at once. WAL is turned on before the
      // schema work on purpose: the one-time users rebuild is safer under WAL,
      // and a refused migration never reaches this point.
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
