import { DatabaseSync } from 'node:sqlite';
import { config } from './config.js';

export function openDb(file = config.dbFile) {
  const db = new DatabaseSync(file);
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

    -- Exactly one test credential per app: app_id is the PRIMARY KEY,
    -- so the database itself rejects a second row for the same app.
    CREATE TABLE IF NOT EXISTS credentials (
      app_id      TEXT PRIMARY KEY REFERENCES apps(id) ON DELETE CASCADE,
      login_url   TEXT,
      username    TEXT NOT NULL,
      secret_enc  TEXT NOT NULL,
      created_at  TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS runs (
      id           TEXT PRIMARY KEY,
      app_id       TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
      status       TEXT NOT NULL DEFAULT 'queued',
      progress     TEXT,
      summary      TEXT,
      error        TEXT,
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
      verified      INTEGER NOT NULL DEFAULT 0,
      UNIQUE (run_id, fingerprint)
    );
  `);
  return db;
}
