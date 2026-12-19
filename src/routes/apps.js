import express from 'express';
import crypto from 'node:crypto';
import { newId } from '../crypto.js';
import { verifyOwnership, VERIFY_PATH } from '../verify.js';
import { config } from '../config.js';

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export function parseBaseUrl(raw) {
  let url;
  try { url = new URL(String(raw ?? '').trim()); } catch { throw new HttpError(400, 'baseUrl must be a valid URL, e.g. https://staging.example.com'); }
  if (!['http:', 'https:'].includes(url.protocol)) throw new HttpError(400, 'baseUrl must use http or https');
  return url.origin + (url.pathname.replace(/\/+$/, '') || '');
}

export function serializeApp(row, credential) {
  return {
    id: row.id,
    name: row.name,
    baseUrl: row.base_url,
    description: row.description,
    avoidPaths: JSON.parse(row.avoid_paths),
    verified: Boolean(row.verified_at),
    verifiedAt: row.verified_at,
    verification: { token: row.verify_token, path: VERIFY_PATH, dnsTxt: `bugoff-verify=${row.verify_token}` },
    credential: credential ? { username: credential.username, loginUrl: credential.login_url, createdAt: credential.created_at } : null,
    createdAt: row.created_at,
  };
}

export function appsRouter(db) {
  const r = express.Router();
  const getApp = (id) => {
    const row = db.prepare('SELECT * FROM apps WHERE id = ?').get(id);
    if (!row) throw new HttpError(404, 'App not found');
    return row;
  };
  const getCred = (id) => db.prepare('SELECT app_id, username, login_url, created_at FROM credentials WHERE app_id = ?').get(id);

  r.get('/', (_req, res) => {
    const rows = db.prepare('SELECT * FROM apps ORDER BY created_at DESC').all();
    res.json(rows.map((row) => serializeApp(row, getCred(row.id))));
  });

  r.post('/', (req, res) => {
    const { name, baseUrl, description = '', avoidPaths = [] } = req.body ?? {};
    if (!name || typeof name !== 'string' || name.length > 100) throw new HttpError(400, 'name is required (max 100 characters)');
    if (!Array.isArray(avoidPaths) || avoidPaths.some((p) => typeof p !== 'string')) throw new HttpError(400, 'avoidPaths must be a list of paths');
    const row = {
      id: newId('app'),
      name: name.trim(),
      base_url: parseBaseUrl(baseUrl),
      description: String(description).slice(0, 2000),
      avoid_paths: JSON.stringify(avoidPaths.map((p) => p.trim()).filter(Boolean)),
      verify_token: crypto.randomBytes(16).toString('hex'),
    };
    db.prepare('INSERT INTO apps (id, name, base_url, description, avoid_paths, verify_token) VALUES (?, ?, ?, ?, ?, ?)')
      .run(row.id, row.name, row.base_url, row.description, row.avoid_paths, row.verify_token);
    res.status(201).json(serializeApp(getApp(row.id), null));
  });

  r.get('/:id', (req, res) => res.json(serializeApp(getApp(req.params.id), getCred(req.params.id))));

  r.delete('/:id', (req, res) => {
    getApp(req.params.id);
    db.prepare('DELETE FROM apps WHERE id = ?').run(req.params.id);
    res.status(204).end();
  });

  r.post('/:id/verify', async (req, res) => {
    const app = getApp(req.params.id);
    const result = await verifyOwnership(app.base_url, app.verify_token, { allowLocalhost: config.allowLocalhost });
    if (!result.ok) throw new HttpError(422, result.reason);
    db.prepare("UPDATE apps SET verified_at = datetime('now') WHERE id = ?").run(app.id);
    res.json({ ...serializeApp(getApp(app.id), getCred(app.id)), verifiedBy: result.method });
  });

  return r;
}
