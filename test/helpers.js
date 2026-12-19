import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';

process.env.BUGOFF_DATA_DIR ??= fs.mkdtempSync(path.join(os.tmpdir(), 'bugoff-test-'));
process.env.BUGOFF_SECRET_KEY ??= 'a'.repeat(64);
process.env.BUGOFF_ALLOW_LOCALHOST = 'true';
// Never call the real Claude API from tests (it costs money); tests inject a fake summarizer.
process.env.BUGOFF_AI = 'false';

export async function startTestServer() {
  const { createServer } = await import('../src/server.js');
  const { openDb } = await import('../src/db.js');
  const db = openDb(':memory:');
  const server = createServer({ db }).listen(0);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const api = async (method, url, body) => {
    const res = await fetch(base + url, {
      method,
      headers: body !== undefined ? { 'content-type': 'application/json' } : {},
      body: body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  return { db, api, close: () => server.close() };
}
