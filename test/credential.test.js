import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.js';

let ctx, appId;
before(async () => {
  ctx = await startTestServer();
  const res = await ctx.api('POST', '/api/apps', { name: 'Shop', baseUrl: 'http://localhost:5050' });
  appId = res.body.id;
});
after(() => ctx.close());

const url = () => `/api/apps/${appId}/credential`;

test('rejects an array of credentials (bulk upload)', async () => {
  const res = await ctx.api('POST', url(), [{ username: 'a@x.com', password: 'p' }, { username: 'b@x.com', password: 'p' }]);
  assert.equal(res.status, 400);
  assert.match(res.body.error, /one credential/i);
});

for (const username of ['a@x.com,b@x.com', 'a@x.com; b@x.com', 'a@x.com\nb@x.com', 'a@x.com b@x.com', 'a|b']) {
  test(`rejects multiple IDs in one username: ${JSON.stringify(username)}`, async () => {
    const res = await ctx.api('POST', url(), { username, password: 'secret' });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /single ID/i);
  });
}

test('rejects extra fields such as a second user', async () => {
  const res = await ctx.api('POST', url(), { username: 'a@x.com', password: 'p', username2: 'b@x.com' });
  assert.equal(res.status, 400);
});

test('rejects a loginUrl on another domain', async () => {
  const res = await ctx.api('POST', url(), { username: 'a@x.com', password: 'p', loginUrl: 'https://evil.example/login' });
  assert.equal(res.status, 400);
});

test('accepts one credential and never returns the password', async () => {
  const res = await ctx.api('POST', url(), { username: 'qa@shop.test', password: 'S3cret!,;', loginUrl: '/login' });
  assert.equal(res.status, 201);
  assert.equal(res.body.username, 'qa@shop.test');
  assert.equal(res.body.loginUrl, 'http://localhost:5050/login');
  assert.notEqual(res.body.password, 'S3cret!,;');
  const row = ctx.db.prepare('SELECT secret_enc FROM credentials WHERE app_id = ?').get(appId);
  assert.ok(!row.secret_enc.includes('S3cret'), 'password is stored encrypted');
});

test('rejects a second credential for the same app (409)', async () => {
  const res = await ctx.api('POST', url(), { username: 'other@shop.test', password: 'x' });
  assert.equal(res.status, 409);
});

test('database enforces one credential per app even if the API is bypassed', () => {
  assert.throws(() => ctx.db.prepare('INSERT INTO credentials (app_id, username, secret_enc) VALUES (?, ?, ?)').run(appId, 'x', 'y'));
});

test('after removing the credential, a new single one can be added', async () => {
  assert.equal((await ctx.api('DELETE', url())).status, 204);
  assert.equal((await ctx.api('POST', url(), { username: 'new@shop.test', password: 'p' })).status, 201);
});

test('oversized payloads are refused', async () => {
  const res = await ctx.api('POST', url(), { username: 'a', password: 'x'.repeat(10_000) });
  assert.equal(res.status, 413);
});
