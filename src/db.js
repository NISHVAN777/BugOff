import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import { config } from './config.js';

const hasColumn = (db, table, col) => db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col);
const hasTable = (db, table) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table));

/** v0.1 stored one credential per app (app_id was the primary key). Move to many-per-app. */
function migrate(db) {
  if (hasTable(db, 'credentials') && !hasColumn(db, 'credentials', 'id')) {
    db.exec('BEGIN');
    db.exec('ALTER TABLE credentials RENAME TO credentials_v1');
    db.exec(CREDENTIALS_DDL);
    const insert = db.prepare('INSERT INTO credentials (id, app_id, label, login_url, username, secret_enc, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
    for (const c of db.prepare('SELECT * FROM credentials_v1').all()) {
      insert.run(`cred_${crypto.randomBytes(8).toString('hex')}`, c.app_id, '', c.login_url, c.username, c.secret_enc, c.created_at);
    }
    db.exec('DROP TABLE credentials_v1');
    db.exec('COMMIT');
  }
  if (hasTable(db, 'bugs') && !hasColumn(db, 'bugs', 'video')) db.exec('ALTER TABLE bugs ADD COLUMN video TEXT');
  if (hasTable(db, 'bugs') && !hasColumn(db, 'bugs', 'ai')) db.exec('ALTER TABLE bugs ADD COLUMN ai TEXT');
  if (hasTable(db, 'runs') && !hasColumn(db, 'runs', 'ai')) db.exec('ALTER TABLE runs ADD COLUMN ai TEXT');
  if (hasTable(db, 'runs') && !hasColumn(db, 'runs', 'batch_id')) db.exec('ALTER TABLE runs ADD COLUMN batch_id TEXT');
  if (hasTable(db, 'runs') && !hasColumn(db, 'runs', 'credential_id')) {
    db.exec('ALTER TABLE runs ADD COLUMN credential_id TEXT REFERENCES credentials(id) ON DELETE SET NULL');
    db.exec('ALTER TABLE runs ADD COLUMN credential_username TEXT');
  }
}

// Several test logins per app (e.g. one per role), each added individually.
// The same username can't be saved twice for one app.
const CREDENTIALS_DDL = `
    CREATE TABLE IF NOT EXISTS credentials (
      id          TEXT PRIMARY KEY,
      app_id      TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
      label       TEXT NOT NULL DEFAULT '',
      login_url   TEXT,
      username    TEXT NOT NULL,
      secret_enc  TEXT NOT NULL,
      created_at  TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (app_id, username COLLATE NOCASE)
    );`;

export function openDb(file = config.dbFile) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = OFF');
  migrate(db);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS apps (
      id                 TEXT PRIMARY KEY,
      name               TEXT NOT NULL,
      base_url           TEXT NOT NULL,
      description        TEXT,
      avoid_paths        TEXT NOT NULL DEFAULT '[]',
      verify_token       TEXT NOT NULL,
      verified_at        TEXT,
      created_at         TEXT NOT NULL DEFAULT (datetime('now'))
    );

${CREDENTIALS_DDL}

    CREATE TABLE IF NOT EXISTS runs (
      id           TEXT PRIMARY KEY,
      app_id       TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
      status       TEXT NOT NULL DEFAULT 'queued',
      progress     TEXT,
      summary      TEXT,
      error        TEXT,
      credential_id       TEXT REFERENCES credentials(id) ON DELETE SET NULL,
      credential_username TEXT,
      ai                  TEXT,
      batch_id            TEXT, -- set when the run is one of a "run with every login" comparison
      created_at   TEXT NOT NULL DEFAULT (datetime('now')),
      started_at   TEXT,
      finished_at  TEXT
    );

    CREATE TABLE IF NOT EXISTS bugs (
      id            TEXT PRIMARY KEY,
      run_id        TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
      fingerprint   TEXT NOT NULL,
      category      TEXT NOT NULL,
      severity      TEXT NOT NULL,
      title         TEXT NOT NULL,
      page_url      TEXT NOT NULL,
      viewport      TEXT,
      steps         TEXT NOT NULL,
      expected      TEXT,
      actual        TEXT,
      evidence      TEXT NOT NULL DEFAULT '{}',
      screenshot    TEXT,
      video         TEXT,
      ai            TEXT,
      verified      INTEGER NOT NULL DEFAULT 0,
      UNIQUE (run_id, fingerprint)
    );

    CREATE INDEX IF NOT EXISTS runs_batch ON runs (batch_id);
  `);
  return db;
}
