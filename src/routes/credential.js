import express from 'express';
import { encrypt } from '../crypto.js';
import { HttpError } from './apps.js';

const ALLOWED_FIELDS = new Set(['username', 'password', 'loginUrl']);
// Characters that indicate someone pasted a list of accounts into one field.
const LIST_SEPARATORS = /[,;\n\r\t|]/;
const LINE_BREAK = /[\r\n]/;

/**
 * Validates a credential payload. Rules:
 *  - exactly ONE credential object per request (arrays / bulk payloads are rejected)
 *  - the username must be a single ID (no comma/semicolon/newline/space separated lists)
 *  - loginUrl, if given, must be on the app's own origin
 */
export function validateCredential(body, appBaseUrl) {
  if (Array.isArray(body)) throw new HttpError(400, 'Only one credential can be added at a time. Bulk uploads are not allowed.');
  if (!body || typeof body !== 'object') throw new HttpError(400, 'Send a single credential: { username, password, loginUrl? }');

  const unknown = Object.keys(body).filter((k) => !ALLOWED_FIELDS.has(k));
  if (unknown.length) throw new HttpError(400, `Unexpected field(s): ${unknown.join(', ')}. Only one credential (username, password, loginUrl) is accepted.`);

  const { username, password, loginUrl } = body;
  if (typeof username !== 'string' || !username.trim()) throw new HttpError(400, 'username is required');
  if (typeof password !== 'string' || !password) throw new HttpError(400, 'password is required');

  const user = username.trim();
  if (user.length > 254) throw new HttpError(400, 'username is too long');
  if (password.length > 512) throw new HttpError(400, 'password is too long');
  if (LIST_SEPARATORS.test(user) || /\s/.test(user)) {
    throw new HttpError(400, 'username must be a single ID. Multiple IDs are not allowed — add one credential only.');
  }
  if (LINE_BREAK.test(password)) throw new HttpError(400, 'password must be a single value (no line breaks).');

  let login = null;
  if (loginUrl) {
    let u;
    try { u = new URL(loginUrl, appBaseUrl); } catch { throw new HttpError(400, 'loginUrl is not a valid URL'); }
    if (u.origin !== new URL(appBaseUrl).origin) throw new HttpError(400, 'loginUrl must be on the same domain as the app');
    login = u.href;
  }
  return { username: user, password, loginUrl: login };
}

export function credentialRouter(db) {
  const r = express.Router({ mergeParams: true });
  // Small body limit: a single credential never needs more.
  const json = express.json({ limit: '4kb' });

  const appOr404 = (id) => {
    const app = db.prepare('SELECT id, base_url FROM apps WHERE id = ?').get(id);
    if (!app) throw new HttpError(404, 'App not found');
    return app;
  };
  const view = (row) => ({ username: row.username, loginUrl: row.login_url, createdAt: row.created_at, password: '••••••••' });

  r.get('/', (req, res) => {
    appOr404(req.params.id);
    const row = db.prepare('SELECT * FROM credentials WHERE app_id = ?').get(req.params.id);
    if (!row) throw new HttpError(404, 'No credential added yet');
    res.json(view(row));
  });

  r.post('/', json, (req, res) => {
    const app = appOr404(req.params.id);
    const cred = validateCredential(req.body, app.base_url);
    const existing = db.prepare('SELECT 1 FROM credentials WHERE app_id = ?').get(app.id);
    if (existing) throw new HttpError(409, 'This app already has a test credential. Remove it before adding a different one.');
    db.prepare('INSERT INTO credentials (app_id, login_url, username, secret_enc) VALUES (?, ?, ?, ?)')
      .run(app.id, cred.loginUrl, cred.username, encrypt(cred.password));
    res.status(201).json(view(db.prepare('SELECT * FROM credentials WHERE app_id = ?').get(app.id)));
  });

  r.delete('/', (req, res) => {
    appOr404(req.params.id);
    db.prepare('DELETE FROM credentials WHERE app_id = ?').run(req.params.id);
    res.status(204).end();
  });

  return r;
}
