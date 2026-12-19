import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Minimal .env loader (no dependency).
const envFile = path.join(ROOT, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}

const DATA_DIR = process.env.BUGOFF_DATA_DIR || path.join(ROOT, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

function loadSecretKey() {
  const fromEnv = process.env.BUGOFF_SECRET_KEY;
  if (fromEnv) {
    if (!/^[0-9a-fA-F]{64}$/.test(fromEnv)) throw new Error('BUGOFF_SECRET_KEY must be 64 hex characters');
    return Buffer.from(fromEnv, 'hex');
  }
  // Dev fallback: generate once and keep it in the data dir (never committed).
  const keyFile = path.join(DATA_DIR, '.secret-key');
  if (!fs.existsSync(keyFile)) {
    fs.writeFileSync(keyFile, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
    console.warn('[bugoff] BUGOFF_SECRET_KEY not set; generated a local dev key in data/.secret-key');
  }
  return Buffer.from(fs.readFileSync(keyFile, 'utf8').trim(), 'hex');
}

export const config = {
  port: Number(process.env.PORT || 4000),
  host: process.env.HOST || '127.0.0.1',
  dataDir: DATA_DIR,
  dbFile: path.join(DATA_DIR, 'bugoff.db'),
  artifactsDir: path.join(DATA_DIR, 'artifacts'),
  allowLocalhost: (process.env.BUGOFF_ALLOW_LOCALHOST ?? 'true') === 'true',
  maxPages: Number(process.env.BUGOFF_MAX_PAGES || 25),
  // Record a video clip of each bug being reproduced (WebM, a few seconds each).
  recordVideo: (process.env.BUGOFF_RECORD_VIDEO ?? 'true') === 'true',
  // AI-written summaries and fix hints (Claude). Needs ANTHROPIC_API_KEY or an `ant auth login` profile.
  ai: (process.env.BUGOFF_AI ?? 'true') === 'true',
  aiModel: process.env.BUGOFF_AI_MODEL || 'claude-opus-5-5',
  secretKey: loadSecretKey(),
};
fs.mkdirSync(config.artifactsDir, { recursive: true });
