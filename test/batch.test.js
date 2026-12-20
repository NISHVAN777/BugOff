import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import './helpers.js';

const { createServer } = await import('../src/server.js');
const { openDb } = await import('../src/db.js');
const { RunQueue } = await import('../src/runner/queue.js');
const { runsRoutes } = await import('../src/routes/runs.js');
const { compareRuns } = await import('../src/compare.js');

const B = 'http://localhost:5050';
const page = (path, status = 200, final = path) => ({ url: B + path, finalUrl: B + final, status, loadMs: 50 });
const bug = (fingerprint, title, severity = 'high') => ({ fingerprint, category: 'Functional', severity, title, pageUrl: B + '/', viewport: 'desktop',
  steps: [], expected: '', actual: '', evidence: {}, screenshot: null, video: null, verified: true });

// Pretends to be a site where visitors are sent to /login, customers can't open /admin, and admins can.
const started = [];
let gate = Promise.resolve();
class RoleScan {
  constructor(opts) { this.who = opts.credential?.username ?? null; started.push(this.who); }
  async run() {
    await gate;
    const who = this.who;
    const pages = [page('/'), page('/pricing', 500),
      who ? page('/account') : page('/account', 200, '/login'),
      ...(who === 'admin@shop.test' ? [page('/admin'), page('/admin/export', 500)] : who ? [page('/admin', 403)] : [])];
    const bugs = [bug('f-pricing', 'Server error 500 on /pricing', 'critical'),
      ...(who === 'admin@shop.test' ? [bug('f-export', 'Server error 500 on /admin/export', 'critical')] : [])];
    return { bugs, summary: { score: 50, pagesTested: pages.length, viewports: ['desktop'], loggedIn: Boolean(who), bySeverity: { critical: bugs.length, high: 0, medium: 0, low: 0 }, verified: bugs.length, needsReview: 0, pages } };
  }
}

let base, server, appId;
const api = async (method, url, body) => {
  const res = await fetch(base + url, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  return { status: res.status, body: await res.json().catch(() => null) };
};
const waitFor = async (fn) => { for (let i = 0; i < 100; i++) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 20)); } throw new Error('timeout'); };

before(async () => {
  const db = openDb(':memory:');
  server = createServer({ db, extraRoutes: [runsRoutes(new RunQueue(db, { ScanClass: RoleScan, ai: false }))] }).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  appId = (await api('POST', '/api/apps', { name: 'Shop', baseUrl: B })).body.id;
});
after(() => server.close());

test('a comparison needs a verified domain and at least one login', async () => {
  assert.equal((await api('POST', `/api/apps/${appId}/batches`)).status, 403);
  await api('POST', `/api/apps/${appId}/verify`);
  assert.equal((await api('POST', `/api/apps/${appId}/batches`)).status, 409);
  assert.equal((await api('POST', `/api/apps/${appId}/batches`, { includePublic: 'yes' })).status, 400);
});

test('one run per login plus a visitor run, then a comparison of access and bugs', async () => {
  await api('POST', `/api/apps/${appId}/credentials`, { username: 'qa@shop.test', password: 'pw-1' });
  await api('POST', `/api/apps/${appId}/credentials`, { label: 'Admin', username: 'admin@shop.test', password: 'pw-2' });
  started.length = 0;
  let open;
  gate = new Promise((r) => { open = r; });
  const res = await api('POST', `/api/apps/${appId}/batches`);
  assert.equal(res.status, 202);
  assert.equal(res.body.runs.length, 3);
  assert.equal(res.body.comparison, null);
  // While it runs, single runs and other comparisons are refused.
  assert.equal((await api('POST', `/api/apps/${appId}/runs`)).status, 409);
  assert.equal((await api('POST', `/api/apps/${appId}/batches`)).status, 409);
  open();

  const done = await waitFor(async () => { const b = (await api('GET', `/api/batches/${res.body.id}`)).body; return b.status === 'completed' && b; });
  assert.deepEqual(started, [null, 'qa@shop.test', 'admin@shop.test']);
  assert.ok(done.runs.every((r) => r.batchId === res.body.id));
  const c = done.comparison;
  assert.deepEqual(c.identities.map((i) => i.label), ['Visitor (not signed in)', 'qa@shop.test', 'admin@shop.test']);

  const [visitor, qa, admin] = done.runs.map((r) => r.id);
  const row = (p) => c.pages.find((x) => x.path === p);
  assert.equal(row('/').differs, false);
  assert.equal(row('/account').results[visitor].kind, 'redirect');
  assert.equal(row('/account').results[visitor].to, '/login');
  assert.equal(row('/admin').results[qa].label, '403');
  assert.equal(row('/admin').results[visitor].kind, 'not-reached');
  assert.deepEqual(row('/admin').openedBy, [admin]);

  assert.equal(c.bugs.find((b) => b.fingerprint === 'f-pricing').everyone, true);
  const exp = c.bugs.find((b) => b.fingerprint === 'f-export');
  assert.equal(exp.everyone, false);
  assert.deepEqual(Object.keys(exp.found), [admin]);
  assert.equal(c.bugs[0].fingerprint, 'f-export', 'bugs that only some logins hit come first');
  assert.ok(c.highlights.some((h) => h.text === 'Only admin@shop.test opened /admin. Visitor (not signed in) had no link to it. qa@shop.test was blocked (403).'));
  assert.ok(c.highlights.some((h) => h.text.includes('only affects admin@shop.test')));
  assert.deepEqual(c.totals, { pages: 5, pagesThatDiffer: 3, bugs: 2, sharedBugs: 1 });
});

test('includePublic: false skips the visitor run', async () => {
  const res = await api('POST', `/api/apps/${appId}/batches`, { includePublic: false });
  assert.deepEqual(res.body.runs.map((r) => r.credential?.username), ['qa@shop.test', 'admin@shop.test']);
  await waitFor(async () => (await api('GET', `/api/batches/${res.body.id}`)).body.status === 'completed');
  assert.equal((await api('GET', '/api/batches/batch_nope')).status, 404);
});

test('compare: a login that could not sign in is called out, failed runs are left out', () => {
  const c = compareRuns([
    { id: 'r1', status: 'completed', credential: { username: 'a@x.test' }, summary: { loggedIn: false, pages: [page('/')] }, bugs: [] },
    { id: 'r2', status: 'failed', credential: { username: 'b@x.test' }, summary: null, bugs: [] },
  ]);
  assert.equal(c.identities.length, 1);
  assert.match(c.highlights[0].text, /a@x\.test could not sign in/);
});
