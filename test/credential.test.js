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

const url = () => `/api/apps/${appId}/credentials`;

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
  const res = await ctx.api('POST', url(), { label: 'Customer', username: 'qa@shop.test', password: 'S3cret!,;', loginUrl: '/login' });
  assert.equal(res.status, 201);
  assert.equal(res.body.username, 'qa@shop.test');
  assert.equal(res.body.label, 'Customer');
  assert.equal(res.body.loginUrl, 'http://localhost:5050/login');
  assert.notEqual(res.body.password, 'S3cret!,;');
  const row = ctx.db.prepare('SELECT secret_enc FROM credentials WHERE username = ?').get('qa@shop.test');
  assert.ok(!row.secret_enc.includes('S3cret'), 'password is stored encrypted');
});

test('several logins can be added, one request each', async () => {
  const res = await ctx.api('POST', url(), { label: 'Admin', username: 'admin@shop.test', password: 'x' });
  assert.equal(res.status, 201);
  const list = await ctx.api('GET', url());
  assert.deepEqual(list.body.map((c) => c.username), ['qa@shop.test', 'admin@shop.test']);
  assert.ok(list.body.every((c) => c.password === '••••••••'));
  const app = await ctx.api('GET', `/api/apps/${appId}`);
  assert.equal(app.body.credentials.length, 2);
});

test('the same username cannot be saved twice (case-insensitive)', async () => {
  const res = await ctx.api('POST', url(), { username: 'QA@shop.test', password: 'y' });
  assert.equal(res.status, 409);
  assert.throws(() => ctx.db.prepare("INSERT INTO credentials (id, app_id, username, secret_enc) VALUES ('c', ?, 'qa@SHOP.test', 'x')").run(appId));
});

test('a login can be removed by id', async () => {
  const [first] = (await ctx.api('GET', url())).body;
  assert.equal((await ctx.api('DELETE', `${url()}/${first.id}`)).status, 204);
  assert.equal((await ctx.api('DELETE', `${url()}/${first.id}`)).status, 404);
  assert.equal((await ctx.api('GET', url())).body.length, 1);
});

test('at most 10 logins per app', async () => {
  const { body: other } = await ctx.api('POST', '/api/apps', { name: 'Cap', baseUrl: 'http://localhost:6060' });
  for (let i = 0; i < 10; i++) {
    assert.equal((await ctx.api('POST', `/api/apps/${other.id}/credentials`, { username: `u${i}@cap.test`, password: 'p' })).status, 201);
  }
  const res = await ctx.api('POST', `/api/apps/${other.id}/credentials`, { username: 'u10@cap.test', password: 'p' });
  assert.equal(res.status, 409);
  assert.match(res.body.error, /at most 10/);
});

test('oversized payloads are refused', async () => {
  const res = await ctx.api('POST', url(), { username: 'a', password: 'x'.repeat(10_000) });
  assert.equal(res.status, 413);
});
