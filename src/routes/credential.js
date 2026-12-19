import express from 'express';
import { encrypt, newId } from '../crypto.js';
import { HttpError } from '../errors.js';

const ALLOWED_FIELDS = new Set(['label', 'username', 'password', 'loginUrl']);
export const MAX_CREDENTIALS_PER_APP = 10;
// Characters that indicate someone pasted a list of accounts into one field.
const LIST_SEPARATORS = /[,;\n\r\t|]/;
const LINE_BREAK = /[\r\n]/;

/**
 * Validates a credential payload. An app can hold several logins, but they are added
 * one per request. Rules:
 *  - exactly ONE credential object per request (arrays / bulk payloads are rejected)
 *  - the username must be a single ID (no comma/semicolon/newline/space separated lists)
 *  - loginUrl, if given, must be on the app's own origin
 */
export function validateCredential(body, appBaseUrl) {
  if (Array.isArray(body)) throw new HttpError(400, 'Only one credential can be added at a time. Bulk uploads are not allowed.');
  if (!body || typeof body !== 'object') throw new HttpError(400, 'Send a single credential: { label?, username, password, loginUrl? }');

  const unknown = Object.keys(body).filter((k) => !ALLOWED_FIELDS.has(k));
  if (unknown.length) throw new HttpError(400, `Unexpected field(s): ${unknown.join(', ')}. Send one credential (label, username, password, loginUrl) per request.`);

  const { label = '', username, password, loginUrl } = body;
  if (typeof label !== 'string' || label.length > 40 || LINE_BREAK.test(label)) throw new HttpError(400, 'label must be a short name (max 40 characters), e.g. "Admin"');
  if (typeof username !== 'string' || !username.trim()) throw new HttpError(400, 'username is required');
  if (typeof password !== 'string' || !password) throw new HttpError(400, 'password is required');

  const user = username.trim();
  if (user.length > 254) throw new HttpError(400, 'username is too long');
  if (password.length > 512) throw new HttpError(400, 'password is too long');
  if (LIST_SEPARATORS.test(user) || /\s/.test(user)) {
    throw new HttpError(400, 'username must be a single ID. To test several accounts, add them one at a time.');
  }
  if (LINE_BREAK.test(password)) throw new HttpError(400, 'password must be a single value (no line breaks).');

  let login = null;
  if (loginUrl) {
    let u;
    try { u = new URL(loginUrl, appBaseUrl); } catch { throw new HttpError(400, 'loginUrl is not a valid URL'); }
    if (u.origin !== new URL(appBaseUrl).origin) throw new HttpError(400, 'loginUrl must be on the same domain as the app');
    login = u.href;
  }
  return { label: label.trim(), username: user, password, loginUrl: login };
}

export const serializeCredential = (row) => ({
  id: row.id, label: row.label, username: row.username, loginUrl: row.login_url, createdAt: row.created_at, password: '••••••••',
});

export function listCredentials(db, appId) {
  return db.prepare('SELECT id, label, username, login_url, created_at FROM credentials WHERE app_id = ? ORDER BY created_at, rowid').all(appId);
}

/** /api/apps/:id/credentials — several logins per app, one added per request. */
export function credentialRouter(db) {
  const r = express.Router({ mergeParams: true });
  // Small body limit: a single credential never needs more.
  const json = express.json({ limit: '4kb' });

  const appOr404 = (id) => {
    const app = db.prepare('SELECT id, base_url FROM apps WHERE id = ?').get(id);
    if (!app) throw new HttpError(404, 'App not found');
    return app;
  };

  r.get('/', (req, res) => {
    appOr404(req.params.id);
    res.json(listCredentials(db, req.params.id).map(serializeCredential));
  });

  r.post('/', json, (req, res) => {
    const app = appOr404(req.params.id);
    const cred = validateCredential(req.body, app.base_url);
    const existing = listCredentials(db, app.id);
    if (existing.length >= MAX_CREDENTIALS_PER_APP) throw new HttpError(409, `An app can have at most ${MAX_CREDENTIALS_PER_APP} test logins. Remove one first.`);
    if (existing.some((c) => c.username.toLowerCase() === cred.username.toLowerCase())) {
      throw new HttpError(409, `"${cred.username}" is already saved for this app.`);
    }
    const id = newId('cred');
    db.prepare('INSERT INTO credentials (id, app_id, label, login_url, username, secret_enc) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, app.id, cred.label, cred.loginUrl, cred.username, encrypt(cred.password));
    res.status(201).json(serializeCredential(db.prepare('SELECT * FROM credentials WHERE id = ?').get(id)));
  });

  r.delete('/:credId', (req, res) => {
    appOr404(req.params.id);
    const { changes } = db.prepare('DELETE FROM credentials WHERE id = ? AND app_id = ?').run(req.params.credId, req.params.id);
    if (!changes) throw new HttpError(404, 'Test login not found');
    res.status(204).end();
  });

  return r;
}
