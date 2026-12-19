import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.js';
import { encrypt, decrypt } from '../src/crypto.js';

let ctx;
before(async () => { ctx = await startTestServer(); });
after(() => ctx.close());

test('encrypt/decrypt round-trip and tamper detection', () => {
  const enc = encrypt('hunter2');
  assert.equal(decrypt(enc), 'hunter2');
  const buf = Buffer.from(enc, 'base64'); buf[buf.length - 1] ^= 1;
  assert.throws(() => decrypt(buf.toString('base64')));
});

test('creates an app and validates the URL', async () => {
  assert.equal((await ctx.api('POST', '/api/apps', { name: 'x', baseUrl: 'ftp://nope' })).status, 400);
  const res = await ctx.api('POST', '/api/apps', { name: 'Demo', baseUrl: 'http://localhost:5050/' });
  assert.equal(res.status, 201);
  assert.equal(res.body.baseUrl, 'http://localhost:5050');
  assert.equal(res.body.verified, false);
  assert.deepEqual(res.body.credentials, []);
});

test('localhost apps verify when allowed', async () => {
  const { body: appRow } = await ctx.api('POST', '/api/apps', { name: 'Local', baseUrl: 'http://127.0.0.1:5050' });
  const res = await ctx.api('POST', `/api/apps/${appRow.id}/verify`);
  assert.equal(res.status, 200);
  assert.equal(res.body.verified, true);
});
