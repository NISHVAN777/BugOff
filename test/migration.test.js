import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import './helpers.js';

const { openDb } = await import('../src/db.js');

test('v0.1 databases (one login per app) migrate without losing the login', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'bugoff-mig-')), 'old.db');
  const old = new DatabaseSync(file);
  old.exec(`
    CREATE TABLE apps (id TEXT PRIMARY KEY, name TEXT NOT NULL, base_url TEXT NOT NULL, description TEXT,
      avoid_paths TEXT NOT NULL DEFAULT '[]', verify_token TEXT NOT NULL, verified_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE credentials (app_id TEXT PRIMARY KEY REFERENCES apps(id) ON DELETE CASCADE, login_url TEXT,
      username TEXT NOT NULL, secret_enc TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE runs (id TEXT PRIMARY KEY, app_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'queued', progress TEXT,
      summary TEXT, error TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), started_at TEXT, finished_at TEXT);
    CREATE TABLE bugs (id TEXT PRIMARY KEY, run_id TEXT NOT NULL, fingerprint TEXT NOT NULL, category TEXT NOT NULL, severity TEXT NOT NULL,
      title TEXT NOT NULL, page_url TEXT NOT NULL, viewport TEXT, steps TEXT NOT NULL, expected TEXT, actual TEXT,
      evidence TEXT NOT NULL DEFAULT '{}', screenshot TEXT, verified INTEGER NOT NULL DEFAULT 0, UNIQUE (run_id, fingerprint));
    INSERT INTO apps (id, name, base_url, verify_token) VALUES ('app_1', 'Old', 'http://localhost:1', 't');
    INSERT INTO credentials (app_id, username, secret_enc) VALUES ('app_1', 'qa@old.test', 'enc');
  `);
  old.close();

  const db = openDb(file);
  const rows = db.prepare('SELECT * FROM credentials').all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].username, 'qa@old.test');
  assert.equal(rows[0].secret_enc, 'enc');
  assert.match(rows[0].id, /^cred_/);
  db.prepare("INSERT INTO credentials (id, app_id, username, secret_enc) VALUES ('cred_2', 'app_1', 'admin@old.test', 'x')").run();
  assert.ok(db.prepare('PRAGMA table_info(runs)').all().some((c) => c.name === 'credential_id'));
  assert.ok(db.prepare('PRAGMA table_info(bugs)').all().some((c) => c.name === 'video'), 'bugs.video column added');
  assert.ok(db.prepare('PRAGMA table_info(bugs)').all().some((c) => c.name === 'ai'), 'bugs.ai column added');
  assert.ok(db.prepare('PRAGMA table_info(runs)').all().some((c) => c.name === 'ai'), 'runs.ai column added');
  assert.ok(db.prepare('PRAGMA table_info(runs)').all().some((c) => c.name === 'batch_id'), 'runs.batch_id column added');
  db.close();
  openDb(file).close(); // second open is a no-op
});
