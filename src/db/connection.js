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
