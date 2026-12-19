import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import './helpers.js';

const { createServer } = await import('../src/server.js');
const { openDb } = await import('../src/db.js');
const { RunQueue } = await import('../src/runner/queue.js');
const { runsRoutes } = await import('../src/routes/runs.js');

let seenCredential;
class FakeScan {
  constructor(opts) { seenCredential = opts.credential; }
  async run() {
    return {
      bugs: [{ fingerprint: 'f1', category: 'Functional', severity: 'critical', title: 'Server error 500 on /pricing', pageUrl: 'http://localhost:5050/pricing',
        viewport: 'desktop', steps: ['Go to /pricing'], expected: '200', actual: '500', evidence: { status: 500 }, screenshot: 'http-1.png', video: 'video-1.webm', verified: true }],
      summary: { score: 75, pagesTested: 3, viewports: ['desktop'], loggedIn: true, bySeverity: { critical: 1, high: 0, medium: 0, low: 0 }, verified: 1, needsReview: 0, pages: [] },
    };
  }
}

let base, server, appId;
const api = async (method, url, body) => {
  const res = await fetch(base + url, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, body: text && res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text };
};
const waitFor = async (fn) => { for (let i = 0; i < 50; i++) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 20)); } throw new Error('timeout'); };

before(async () => {
  const db = openDb(':memory:');
  server = createServer({ db, extraRoutes: [runsRoutes(new RunQueue(db, { ScanClass: FakeScan }))] }).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  appId = (await api('POST', '/api/apps', { name: 'Shop', baseUrl: 'http://localhost:5050' })).body.id;
});
after(() => server.close());

test('runs are refused until the domain is verified', async () => {
  assert.equal((await api('POST', `/api/apps/${appId}/runs`)).status, 403);
});

const finish = (runId) => waitFor(async () => { const r = (await api('GET', `/api/runs/${runId}`)).body; return ['completed', 'failed'].includes(r.status) && r; });
let adminId;

test('a run completes, stores bugs, and decrypts the credential only for the scanner', async () => {
  await api('POST', `/api/apps/${appId}/verify`);
  await api('POST', `/api/apps/${appId}/credentials`, { username: 'qa@shop.test', password: 'pw-123' });
  adminId = (await api('POST', `/api/apps/${appId}/credentials`, { label: 'Admin', username: 'admin@shop.test', password: 'adm-456' })).body.id;
  // No credentialId → the first saved login.
  const run = (await api('POST', `/api/apps/${appId}/runs`)).body;
  const done = await waitFor(async () => { const r = (await api('GET', `/api/runs/${run.id}`)).body; return r.status === 'completed' && r; });
  assert.equal(done.summary.score, 75);
  assert.equal(done.bugs.length, 1);
  assert.equal(done.bugs[0].severity, 'critical');
  assert.equal(done.bugs[0].video, `${run.id}/video-1.webm`);
  assert.deepEqual(seenCredential, { username: 'qa@shop.test', password: 'pw-123', loginUrl: null });
  assert.equal(done.credential.username, 'qa@shop.test');

  const md = await api('GET', `/api/runs/${run.id}/report.md`);
  assert.match(md.body, /# BugOff report: Shop/);
  assert.match(md.body, /Server error 500 on \/pricing/);
  assert.match(md.body, new RegExp(`\\[Watch the reproduction video\\]\\(http://[^)]+/artifacts/${run.id}/video-1\\.webm\\)`));
  const issue = (await api('GET', `/api/bugs/${done.bugs[0].id}/issue`)).body;
  assert.match(issue.title, /^\[BugOff\]/);
});

test('a run can use a chosen login, or no login', async () => {
  const asAdmin = (await api('POST', `/api/apps/${appId}/runs`, { credentialId: adminId })).body;
  await finish(asAdmin.id);
  assert.equal(seenCredential.username, 'admin@shop.test');
  assert.equal(seenCredential.password, 'adm-456');

  const anon = (await api('POST', `/api/apps/${appId}/runs`, { credentialId: null })).body;
  const done = await finish(anon.id);
  assert.equal(seenCredential, null);
  assert.equal(done.credential, null);
});

test('a login from another app is refused', async () => {
  const other = (await api('POST', '/api/apps', { name: 'Other', baseUrl: 'http://localhost:7070' })).body;
  const foreign = (await api('POST', `/api/apps/${other.id}/credentials`, { username: 'x@other.test', password: 'p' })).body;
  assert.equal((await api('POST', `/api/apps/${appId}/runs`, { credentialId: foreign.id })).status, 404);
  assert.equal((await api('POST', `/api/apps/${appId}/runs`, { credentialId: ['a', 'b'] })).status, 400);
});
