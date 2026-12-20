// BugOff dashboard. Plain ES modules, no build step.
// Written for the customer, not the engineer: plain words, one clear next step per screen.
// Everything that comes from a tested site is untrusted: always render it through esc().

const $ = (sel, root = document) => root.querySelector(sel);
const view = $('#view');
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Same rule as the server: one ID per test account, no lists.
const MULTI_ID = /[,;\n\r\t|\s]/;
const MAX_ACCOUNTS = 10;

let pollTimer = null;

async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove('show'), 2800);
}

async function copyText(text, done = 'Copied') {
  try { await navigator.clipboard.writeText(text); toast(done); }
  catch { toast('Copy failed. Select the text and copy it yourself.'); }
}

// ---------- Plain-language vocabulary ----------
const parseDate = (s) => (s ? new Date(s.replace(' ', 'T') + 'Z') : null);
const fmtDate = (s) => (s ? parseDate(s).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
function ago(s) {
  const mins = Math.round((Date.now() - parseDate(s)) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} minute${mins === 1 ? '' : 's'} ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs} hour${hrs === 1 ? '' : 's'} ago`;
  const days = Math.round(hrs / 24);
  return days < 14 ? `${days} day${days === 1 ? '' : 's'} ago` : fmtDate(s);
}
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const DEVICE = { desktop: 'Computer', tablet: 'Tablet', mobile: 'Phone' };
const devices = (list = []) => {
  const names = list.map((v) => (DEVICE[v] ?? v).toLowerCase());
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0] ?? '';
};

// What a problem does to customers. The scanner's four severities map to three plain groups.
const IMPACT = {
  stop: { name: 'Blocks customers', count: 'blocking customers', about: 'Something breaks: an error page, a dead link, a crash or a failed sign-in. Fix these before launch.', cls: 'stop' },
  warn: { name: 'Hurts the experience', count: 'hurting the experience', about: 'The site works, but looks broken or feels slow on some screens.', cls: 'warn' },
  minor: { name: 'Polish', count: 'polish', about: 'Small fixes, mostly for people who use screen readers and for search engines.', cls: 'minor' },
};
const impactOf = (severity) => (severity === 'critical' || severity === 'high' ? 'stop' : severity === 'medium' ? 'warn' : 'minor');
function impactCounts(bySeverity = {}) {
  return { stop: (bySeverity.critical ?? 0) + (bySeverity.high ?? 0), warn: bySeverity.medium ?? 0, minor: bySeverity.low ?? 0 };
}

function verdict(summary) {
  const c = impactCounts(summary?.bySeverity);
  if (c.stop) return { cls: 'stop', title: 'Not ready to launch', short: 'Not ready', line: `${plural(c.stop, 'problem')} ${c.stop === 1 ? 'stops' : 'stop'} customers from using the site. Fix ${c.stop === 1 ? 'it' : 'those'} first.` };
  if (c.warn) return { cls: 'warn', title: 'Almost ready', short: 'Almost ready', line: `Nothing blocks customers, but ${plural(c.warn, 'problem')} ${c.warn === 1 ? 'makes' : 'make'} the site look or feel broken.` };
  if (c.minor) return { cls: 'minor', title: 'Ready, with small fixes', short: 'Ready, small fixes', line: `Only ${plural(c.minor, 'small fix', 'small fixes')} left, mostly accessibility.` };
  return { cls: 'pass', title: 'Ready to launch', short: 'Ready', line: 'We found no problems on the pages we tested.' };
}

// A sentence a non-developer understands, from the scanner's technical title.
const EXPLAIN = [
  [/^Server error/, 'This page crashes and shows an error instead of its content.'],
  [/^Broken link/, 'A link on your site leads to a page that does not exist.'],
  [/^Page failed to load/, 'This page did not load at all.'],
  [/^Uncaught JavaScript error/, 'Part of the page\'s code crashes, so some features may not work.'],
  [/^Request failed/, 'The page asks your server for data and gets an error back, so something on it is missing.'],
  [/^Console error/, 'The browser reports an error on this page. Visitors may not notice it.'],
  [/^Slow page/, 'This page takes a long time to load. Visitors may give up.'],
  [/^Horizontal scroll/, 'The page is wider than the screen, so visitors have to scroll sideways.'],
  [/^Broken image/, 'An image does not load and shows as a blank or broken icon.'],
  [/^Image without alt text/, 'People using screen readers cannot tell what this image shows.'],
  [/^Button or link without/, 'A button or link has no name, so screen-reader users cannot tell what it does.'],
  [/^Form field without a label/, 'A form field has no label, so screen-reader users do not know what to type.'],
  [/^Page has no <title>/, 'The page has no title in the browser tab or in search results.'],
  [/^Login failed/, 'We could not sign in with this test account, so pages behind sign-in were not tested.'],
  [/^Login page could not be used/, 'We could not find a sign-in form, so pages behind sign-in were not tested.'],
];
const explain = (b) => EXPLAIN.find(([re]) => re.test(b.title))?.[1] ?? '';
const pathOf = (u) => { try { const x = new URL(u); return x.pathname + x.search; } catch { return u; } };
const deviceOf = (v) => (v ? DEVICE[v] ?? v : 'Every screen size');

const whoRan = (r) => (r.credential ? `as ${r.credential.username}` : r.summary?.loggedIn ? 'with a test account' : 'as a visitor');

// ---------- Navigation ----------
function setNav(active) {
  const link = $('#nav-sites');
  if (active === 'sites') link.setAttribute('aria-current', 'page');
  else link.removeAttribute('aria-current');
}

async function latestRuns(apps) {
  return Promise.all(apps.map((a) => api('GET', `/api/apps/${a.id}/runs`).catch(() => [])));
}

// ---------- Your sites ----------
async function renderHome() {
  setNav('sites');
  const apps = await api('GET', '/api/apps');
  document.title = 'Your sites · BugOff';
  if (!apps.length) {
    view.innerHTML = `<section class="welcome">
      <h1>Find what's broken before your customers do.</h1>
      <p class="lede">BugOff opens your site the way a customer would, on a computer, a tablet and a phone. It clicks through your pages, checks every problem twice, records a short video of each one, and tells you what to fix first.</p>
      <ol class="how">
        <li><div><b>Add your site</b><span>The address of a test or staging copy.</span></div></li>
        <li><div><b>Prove it's yours</b><span>So nobody can use BugOff on a site they don't own.</span></div></li>
        <li><div><b>Add a test account, if your site has sign-in</b><span>Optional. Lets BugOff test the pages behind it.</span></div></li>
        <li><div><b>Run a test</b><span>About a minute later, you get a report in plain language.</span></div></li>
      </ol>
      <button class="btn btn-primary btn-lg" data-new-app>Add your site</button>
    </section>`;
    return;
  }
  const runs = await latestRuns(apps);
  view.innerHTML = `<div class="page-head"><div><h1>Your sites</h1></div>
      <button class="btn" data-new-app>Add a site</button></div>
    <div class="list">${apps.map((a, i) => siteRow(a, runs[i])).join('')}</div>`;
}

function siteStatus(app, runs) {
  const active = runs.find((r) => ['queued', 'running'].includes(r.status));
  if (!app.verified) return '<span class="status s-none">Prove you own this site to start testing</span>';
  if (active) return '<span class="status s-run">Testing now</span>';
  const last = runs.find((r) => r.status === 'completed');
  if (!last) return '<span class="status s-none">Not tested yet</span>';
  const v = verdict(last.summary);
  const c = impactCounts(last.summary.bySeverity);
  const detail = c.stop ? `${plural(c.stop, 'problem')} blocking customers` : c.warn ? plural(c.warn, 'problem') : c.minor ? plural(c.minor, 'small fix', 'small fixes') : 'no problems found';
  return `<span class="status s-${v.cls}">${esc(v.short)}</span> <span class="muted">${esc(detail)}, tested ${esc(ago(last.createdAt))}</span>`;
}

function siteRow(app, runs) {
  return `<a class="list-row" href="#/apps/${esc(app.id)}">
    <div><div class="row-title">${esc(app.name)}</div><div class="row-sub mono">${esc(app.baseUrl)}</div>
      <div class="row-status">${siteStatus(app, runs)}</div></div>
    <span class="btn">Open</span></a>`;
}

// ---------- A site ----------
async function renderApp(id, tab = 'results') {
  setNav('');
  // Keep what the user typed across re-renders (polling, saving another account).
  const oldForm = $('#acct-form');
  const draft = oldForm && oldForm.dataset.appId === id
    ? Object.fromEntries(['label', 'username', 'password', 'loginUrl'].map((k) => [k, oldForm[k].value])) : null;

  const [app, runs] = await Promise.all([api('GET', `/api/apps/${id}`), api('GET', `/api/apps/${id}/runs`)]);
  document.title = `${app.name} · BugOff`;
  const active = runs.find((r) => ['queued', 'running'].includes(r.status));
  const canRun = app.verified && !active;

  const head = `<a class="crumb" href="#/">Your sites</a>
    <div class="page-head">
      <div><h1>${esc(app.name)}</h1><div class="addr"><a href="${esc(app.baseUrl)}" target="_blank" rel="noopener">${esc(app.baseUrl)}</a></div></div>
      <div class="actions">
        ${active ? `<a class="btn" href="${active.batchId ? `#/batches/${esc(active.batchId)}` : `#/runs/${esc(active.id)}`}">See test in progress</a>` : ''}
        <button class="btn btn-primary btn-lg" id="run-btn" ${canRun ? '' : 'disabled'}
          ${!app.verified ? 'title="Prove you own this site first"' : active ? 'title="Wait for the current test to finish"' : ''}>Run a test</button>
      </div>
    </div>`;

  if (!app.verified) {
    view.innerHTML = `${head}${setupSteps(app)}`;
    bindSetup(app);
    return;
  }

  const tabs = [['results', 'Results'], ['accounts', 'Test accounts', app.credentials.length], ['settings', 'Settings']];
  const nav = `<nav class="tabs" aria-label="${esc(app.name)} sections">${tabs.map(([k, label, n]) =>
    `<a href="#/apps/${esc(id)}${k === 'results' ? '' : `/${k}`}" ${k === tab ? 'aria-current="page"' : ''}>${label}${n !== undefined ? `<span class="count">${n}</span>` : ''}</a>`).join('')}</nav>`;

  let body = '';
  if (tab === 'accounts') body = accountsTab(app);
  else if (tab === 'settings') body = settingsTab(app);
  else body = resultsTab(app, runs, active);
  view.innerHTML = `${head}${nav}${body}`;

  $('#run-btn').onclick = () => openRunDialog(app);
  $('#first-run')?.addEventListener('click', () => openRunDialog(app));
  if (tab === 'accounts') bindAccounts(app, draft);
  if (tab === 'settings') bindSettings(app);
  if (active && tab === 'results') pollTimer = setTimeout(() => renderApp(id, tab), 3000);
}

// Before the site is verified: the one-time setup, as a numbered sequence.
function setupSteps(app) {
  const fileUrl = new URL(app.verification.path, app.baseUrl + '/').href;
  return `<section class="panel" style="padding:0">
    <ol class="setup">
      <li class="current"><div>
        <h3>Prove this site is yours</h3>
        <p class="muted">BugOff only tests sites their owners have approved. Do one of these, then check.</p>
        <div class="choice-cols">
          <div class="panel"><b>Upload a small file</b>
            <p class="small muted">Create this file on your site:</p>
            <div class="copy-box"><code>${esc(fileUrl)}</code></div>
            <p class="small muted" style="margin-top:10px">Put only this text in it:</p>
            <div class="copy-box"><code>${esc(app.verification.token)}</code><button class="btn" data-copy-text="${esc(app.verification.token)}">Copy</button></div>
          </div>
          <div class="panel"><b>Or add a DNS record</b>
            <p class="small muted">Ask whoever manages your domain to add a TXT record with this value:</p>
            <div class="copy-box"><code>${esc(app.verification.dnsTxt)}</code><button class="btn" data-copy-text="${esc(app.verification.dnsTxt)}">Copy</button></div>
          </div>
        </div>
        <button class="btn btn-primary" id="verify-btn">Check now</button>
        <p class="form-error" role="alert" id="verify-error" style="margin-top:10px"></p>
      </div></li>
      <li class="later"><div><h3>Add a test account, if your site has sign-in</h3>
        <p>Optional. A test account lets BugOff check the pages behind sign-in.</p></div></li>
      <li class="later"><div><h3>Run your first test</h3>
        <p>Takes about a minute. You get a report with what to fix first.</p></div></li>
    </ol></section>`;
}

function bindSetup(app) {
  view.querySelectorAll('[data-copy-text]').forEach((b) => { b.onclick = () => copyText(b.dataset.copyText); });
  $('#verify-btn').onclick = async (e) => {
    e.target.disabled = true;
    $('#verify-error').textContent = '';
    try {
      await api('POST', `/api/apps/${app.id}/verify`);
      toast('Site verified. You can run a test now.');
      renderApp(app.id);
    } catch (err) {
      $('#verify-error').textContent = `${err.message} Files and DNS changes can take a few minutes to show up.`;
      e.target.disabled = false;
    }
  };
}

function resultsTab(app, runs, active) {
  const done = runs.filter((r) => r.status === 'completed');
  const last = done[0];
  let latest;
  if (active) {
    latest = `<div class="panel running"><div class="spinner"></div><div><b>A test is running ${esc(whoRan(active))}.</b>
      <div class="muted">${esc(active.progress || 'Starting')}</div></div>
      <a class="btn" style="margin-left:auto" href="${active.batchId ? `#/batches/${esc(active.batchId)}` : `#/runs/${esc(active.id)}`}">Watch</a></div>`;
  } else if (last) {
    const v = verdict(last.summary);
    const c = impactCounts(last.summary.bySeverity);
    latest = `<section class="panel latest" aria-label="Latest result">
      <div><div class="muted small">Latest test, ${esc(ago(last.createdAt))}, ${esc(whoRan(last))}</div>
        <div class="verdict-sm v-${v.cls}">${esc(v.title)}</div>
        <div class="muted">${esc(v.line)}</div>
        <div class="counts">${Object.entries(c).map(([k, n]) => `<span class="s-${IMPACT[k].cls}"><b>${n}</b>${esc(IMPACT[k].count)}</span>`).join('')}</div></div>
      <a class="btn btn-primary" href="#/runs/${esc(last.id)}">Open report</a></section>`;
  } else {
    latest = `<section class="panel"><h2>Run your first test</h2>
      <p class="muted">BugOff visits up to 25 pages on a computer, a tablet and a phone, checks every problem twice and records a video of each one. It takes about a minute.</p>
      <button class="btn btn-primary" id="first-run">Run a test</button></section>`;
  }

  // One row per single test; a comparison of several accounts is one row.
  const rows = [];
  const seen = new Set();
  for (const r of runs) {
    if (r.batchId) {
      if (seen.has(r.batchId)) continue;
      seen.add(r.batchId);
      const group = runs.filter((x) => x.batchId === r.batchId);
      const busy = group.some((x) => ['queued', 'running'].includes(x.status));
      rows.push(`<a class="list-row" href="#/batches/${esc(r.batchId)}">
        <div><div class="row-title">Compared ${plural(group.length, 'account')}</div>
          <div class="row-sub">${esc(fmtDate(r.createdAt))}, ${esc(group.map((x) => x.credential?.username ?? 'visitor').join(', '))}</div>
          <div class="row-status">${busy ? '<span class="status s-run">Testing now</span>' : '<span class="muted">See what each account can open, and which problems each one hits</span>'}</div></div>
        <span class="btn">Open comparison</span></a>`);
    } else rows.push(historyRow(r));
  }
  return `${latest}
    <section class="section"><h2>All tests</h2>
      ${rows.length ? `<div class="list">${rows.join('')}</div>` : '<p class="muted">No tests yet.</p>'}</section>`;
}

function historyRow(r) {
  let status;
  if (r.status === 'completed') {
    const v = verdict(r.summary);
    const c = impactCounts(r.summary.bySeverity);
    status = `<span class="status s-${v.cls}">${esc(v.short)}</span> <span class="muted">${c.stop} blocking, ${c.warn} experience, ${c.minor} polish, ${plural(r.summary.pagesTested, 'page')} tested</span>`;
  } else if (r.status === 'failed') status = `<span class="status s-stop">Did not finish</span> <span class="muted">${esc(r.error)}</span>`;
  else status = '<span class="status s-run">Testing now</span>';
  return `<a class="list-row" href="#/runs/${esc(r.id)}">
    <div><div class="row-title">Tested ${esc(whoRan(r))}</div><div class="row-sub">${esc(fmtDate(r.createdAt))}</div>
      <div class="row-status">${status}</div></div>
    <span class="btn">Open report</span></a>`;
}

// ---------- Test accounts (several per site, added one at a time) ----------
function accountsTab(app) {
  const list = app.credentials;
  const full = list.length >= MAX_ACCOUNTS;
  return `<p class="lede">If parts of your site need sign-in, give BugOff a test account so it can check those pages too. Add one per role, such as a customer and an admin, to compare what each can see.</p>
    <div class="list" style="margin-top:20px">
      ${list.map((c) => `<div class="acct">
        <div><div class="acct-name">${esc(c.username)}${c.label ? ` <span class="pill p-brand">${esc(c.label)}</span>` : ''}</div>
          <div class="acct-meta">Password saved${c.loginUrl ? `, signs in at ${esc(pathOf(c.loginUrl))}` : ''}</div></div>
        <button class="btn btn-danger" data-remove="${esc(c.id)}" data-username="${esc(c.username)}">Remove</button></div>`).join('')}
      ${full ? `<div class="empty-note">You've added the most accounts a site can have (${MAX_ACCOUNTS}). Remove one to add another.</div>` : `
      <form id="acct-form" class="acct-form" autocomplete="off" novalidate data-app-id="${esc(app.id)}">
        <h3 style="margin-bottom:14px">${list.length ? 'Add another test account' : 'Add a test account'}</h3>
        <div class="grid2">
          <label class="field"><span>Email or username</span>
            <input name="username" required maxlength="254" autocomplete="off" spellcheck="false" placeholder="tester@yoursite.com">
            <span class="hint">One account at a time. Never use a real person's account.</span></label>
          <label class="field"><span>Password</span>
            <input name="password" type="password" required maxlength="512" autocomplete="new-password"></label>
          <label class="field"><span>Role <span class="opt">Optional</span></span>
            <input name="label" maxlength="40" placeholder="Customer, Admin">
            <span class="hint">Shown next to the account in reports.</span></label>
          <label class="field"><span>Sign-in page <span class="opt">Optional</span></span>
            <input name="loginUrl" placeholder="/login">
            <span class="hint">Leave empty and BugOff looks for it.</span></label>
        </div>
        <p class="form-error" role="alert"></p>
        <button class="btn btn-primary" type="submit">Save account</button>
        <p class="note">Passwords are encrypted, never shown again, and only used during a test.</p>
      </form>`}
    </div>`;
}

function bindAccounts(app, draft) {
  view.querySelectorAll('[data-remove]').forEach((b) => {
    b.onclick = async () => {
      if (!confirm(`Remove the test account "${b.dataset.username}"? Past reports stay.`)) return;
      try { await api('DELETE', `/api/apps/${app.id}/credentials/${b.dataset.remove}`); toast('Test account removed'); renderApp(app.id, 'accounts'); }
      catch (err) { toast(err.message); }
    };
  });
  const form = $('#acct-form');
  if (!form) return;
  if (draft) Object.entries(draft).forEach(([k, v]) => { form[k].value = v; });
  const user = form.username;
  const err = $('.form-error', form);
  const check = () => {
    const bad = MULTI_ID.test(user.value.trim());
    user.classList.toggle('invalid', bad);
    err.textContent = bad ? 'Enter one account only. Save it, then add the next one.' : '';
    return !bad;
  };
  // Block pasting a list of accounts into the username field.
  user.addEventListener('paste', (e) => {
    const text = (e.clipboardData || window.clipboardData).getData('text').trim();
    if (MULTI_ID.test(text)) { e.preventDefault(); user.classList.add('invalid'); err.textContent = 'That looks like several accounts. Paste one, save it, then add the next.'; }
  });
  user.addEventListener('input', check);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!check()) return;
    if (!user.value.trim() || !form.password.value) { err.textContent = 'Enter the email or username and the password.'; return; }
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true; // prevents double-submits
    try {
      const body = { username: user.value.trim(), password: form.password.value };
      if (form.label.value.trim()) body.label = form.label.value.trim();
      if (form.loginUrl.value.trim()) body.loginUrl = form.loginUrl.value.trim();
      await api('POST', `/api/apps/${app.id}/credentials`, body);
      form.reset();
      toast('Account saved');
      renderApp(app.id, 'accounts');
    } catch (ex) { err.textContent = ex.message; btn.disabled = false; }
  });
}

function settingsTab(app) {
  return `<section class="panel"><h3>Ownership</h3>
      <p class="muted" style="margin:6px 0 0">Verified on ${esc(fmtDate(app.verifiedAt))}.</p></section>
    <section class="panel"><h3>Pages BugOff never opens</h3>
      ${app.avoidPaths.length ? `<p class="muted" style="margin:6px 0 0">${app.avoidPaths.map((p) => `<code>${esc(p)}</code>`).join(' ')}</p>`
        : '<p class="muted" style="margin:6px 0 0">None. BugOff already skips sign-out and delete links and never fills in forms other than sign-in.</p>'}
      ${app.description ? `<h3 style="margin-top:18px">What the site does</h3><p class="muted" style="margin:6px 0 0">${esc(app.description)}</p>` : ''}</section>
    <section class="panel danger"><h3>Delete this site</h3>
      <p class="muted" style="margin:6px 0 14px">Removes the site, its test accounts and every report. This can't be undone.</p>
      <button class="btn btn-danger" id="delete-app">Delete site</button></section>`;
}

function bindSettings(app) {
  $('#delete-app').onclick = async () => {
    if (!confirm(`Delete "${app.name}", its test accounts and all its reports? This can't be undone.`)) return;
    await api('DELETE', `/api/apps/${app.id}`);
    toast('Site deleted');
    location.hash = '#/';
  };
}

// ---------- Run a test: one button, one question ----------
function openRunDialog(app) {
  const dlg = $('#run-dialog');
  const accts = app.credentials;
  const opt = (value, title, sub, checked) => `<label class="choice"><input type="radio" name="who" value="${esc(value)}" ${checked ? 'checked' : ''}>
    <span><b>${title}</b><span class="muted">${sub}</span></span></label>`;
  dlg.innerHTML = `<form method="dialog" id="run-form">
    <h2 id="run-title">Run a test</h2>
    <p class="muted">BugOff visits up to 25 pages on a computer, a tablet and a phone, then checks each problem a second time.</p>
    <fieldset class="choices"><legend>Who should BugOff be?</legend>
      ${accts.map((c, i) => opt(`acct:${c.id}`, `Signed in as ${esc(c.username)}`, c.label ? esc(c.label) : 'Tests the pages this account can see.', i === 0)).join('')}
      ${opt('visitor', 'A visitor who isn\'t signed in', 'Tests only the public pages.', !accts.length)}
      ${accts.length ? `${opt('everyone', 'Everyone, and compare', 'One test per account, then a side-by-side view of what each can open and which problems each hits.', false)}
        <label class="sub-check" id="include-visitor-wrap" hidden><input type="checkbox" id="include-visitor" checked> Include a visitor who isn't signed in</label>` : ''}
    </fieldset>
    <p class="muted small" id="run-time"></p>
    <p class="form-error" role="alert"></p>
    <div class="dialog-actions"><button type="button" class="btn" data-close>Cancel</button><button class="btn btn-primary" type="submit">Start test</button></div>
  </form>`;
  const form = $('#run-form', dlg);
  const update = () => {
    const who = form.who.value;
    const wrap = $('#include-visitor-wrap', dlg);
    if (wrap) wrap.hidden = who !== 'everyone';
    const n = who === 'everyone' ? accts.length + ($('#include-visitor', dlg)?.checked ? 1 : 0) : 1;
    $('#run-time', dlg).textContent = n > 1 ? `${n} tests, one after another. Takes about ${n} minutes. You can leave this page.` : 'Takes about a minute. You can leave this page.';
  };
  form.addEventListener('change', update);
  update();
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const who = form.who.value;
    const btn = form.querySelector('[type=submit]');
    btn.disabled = true;
    try {
      if (who === 'everyone') {
        const batch = await api('POST', `/api/apps/${app.id}/batches`, { includePublic: $('#include-visitor', dlg).checked });
        dlg.close();
        location.hash = `#/batches/${batch.id}`;
      } else {
        const run = await api('POST', `/api/apps/${app.id}/runs`, { credentialId: who === 'visitor' ? null : who.slice(5) });
        dlg.close();
        location.hash = `#/runs/${run.id}`;
      }
    } catch (err) { $('.form-error', form).textContent = err.message; btn.disabled = false; }
  });
  dlg.showModal();
}

// ---------- Test in progress ----------
const STAGES = [
  ['signin', 'Signing in', /Logging in|Logged in/],
  ['visit', 'Visiting your pages', /Testing page/],
  ['screens', 'Checking tablet and phone layouts', /Checking .* layout/],
  ['confirm', 'Checking each problem again and recording videos', /Re-running/],
  ['ai', 'Writing summaries and fix hints', /Writing/],
];
function stageList(run) {
  const stages = STAGES.filter(([k]) => (k !== 'signin' || run.credential) && (k !== 'ai' || /Writing/.test(run.progress ?? '')));
  const now = run.status === 'queued' ? -1 : Math.max(0, stages.findIndex(([, , re]) => re.test(run.progress ?? '')));
  return `<ol class="stages">${stages.map(([, label], i) => `<li class="${i < now ? 'done' : i === now ? 'now' : ''}"><span class="mark" aria-hidden="true"></span>
    <span>${label}${i === now && run.progress ? `<span class="detail">${esc(run.progress)}</span>` : ''}${i < now ? '<span class="sr-only"> (done)</span>' : ''}</span></li>`).join('')}</ol>`;
}

// ---------- Report ----------
async function renderRun(id) {
  setNav('');
  const run = await api('GET', `/api/runs/${id}`);
  const app = await api('GET', `/api/apps/${run.appId}`);
  document.title = `Report for ${app.name} · BugOff`;
  const crumb = `<a class="crumb" href="#/apps/${esc(app.id)}">${esc(app.name)}</a>`;

  if (run.status === 'queued' || run.status === 'running') {
    view.innerHTML = `${crumb}<section class="progress">
      <h1>${run.status === 'queued' ? 'Waiting for the test before this one to finish' : `Testing ${esc(app.name)}`}</h1>
      <p class="lede" style="margin-top:10px">${run.credential ? `Signed in as ${esc(run.credential.username)}. ` : 'As a visitor who isn\'t signed in. '}This usually takes about a minute. You can leave this page; the report will be here.</p>
      ${stageList(run)}</section>`;
    pollTimer = setTimeout(() => renderRun(id), 1500);
    return;
  }
  if (run.status === 'failed') {
    view.innerHTML = `${crumb}<h1>This test didn't finish</h1>
      <div class="alert" style="margin-top:16px"><b>What happened:</b> ${esc(run.error)}</div>
      <p class="muted">Check that the site is running and reachable, then run the test again from the site page.</p>
      <a class="btn btn-primary" href="#/apps/${esc(app.id)}">Back to ${esc(app.name)}</a>`;
    return;
  }

  const s = run.summary;
  const v = verdict(s);
  const verified = run.bugs.filter((b) => b.verified);
  const unsure = run.bugs.filter((b) => !b.verified);
  const groups = Object.keys(IMPACT).map((k) => [k, verified.filter((b) => impactOf(b.severity) === k)]);
  const signInFailed = run.credential && !s.loggedIn;

  view.innerHTML = `${crumb}
    <div class="facts">
      <span>Tested <b>${esc(fmtDate(run.createdAt))}</b></span>
      <span>${run.credential ? `Signed in as <b>${esc(run.credential.username)}</b>` : s.loggedIn ? 'Signed in with a test account' : 'As a visitor, not signed in'}</span>
      <span><b>${plural(s.pagesTested, 'page')}</b> on ${esc(devices(s.viewports))}</span>
    </div>
    <section class="verdict v-${v.cls}" aria-label="Verdict"><h1>${esc(v.title)}</h1><p>${esc(v.line)}</p></section>
    ${signInFailed ? `<div class="alert"><b>We couldn't sign in as ${esc(run.credential.username)}.</b> Only public pages were tested. Check the password under Test accounts, or whether a CAPTCHA or two-step sign-in blocks automated sign-in.</div>` : ''}
    <div class="actions no-print">
      ${groups.filter(([, list]) => list.length).map(([k, list]) => `<a class="pill p-${IMPACT[k].cls}" href="#group-${k}" data-jump="group-${k}">${list.length} ${esc(IMPACT[k].count)}</a>`).join('')}
      <span style="flex:1"></span>
      <button class="btn" id="copy-summary">Copy summary</button>
      <a class="btn" href="/api/runs/${esc(run.id)}/report.md" title="A Markdown file with every detail, for your developers">Download for developers</a>
      <button class="btn" id="print-btn">Save as PDF</button>
    </div>
    ${run.ai?.status === 'done' || run.ai?.status === 'running' ? aiPanel(run) : ''}
    ${groups.map(([k, list]) => list.length ? `<section class="group" id="group-${k}">
      <div class="group-head"><h2>${esc(IMPACT[k].name)}</h2><span class="muted">${list.length}</span></div>
      <p class="muted">${esc(IMPACT[k].about)}</p>
      <div class="list">${list.map(problem).join('')}</div></section>` : '').join('')}
    ${!verified.length ? '<section class="group"><p class="lede">Nothing to fix on the pages we tested.</p></section>' : ''}
    ${unsure.length ? `<section class="group" id="group-unsure"><div class="group-head"><h2>Worth a second look</h2><span class="muted">${unsure.length}</span></div>
      <p class="muted">These happened once but not when we checked again, so they may come and go. They don't count toward the verdict.</p>
      <div class="list">${unsure.map(problem).join('')}</div></section>` : ''}
    ${run.ai && !['done', 'running'].includes(run.ai.status) ? aiPanel(run) : ''}
    <p class="muted small" style="margin-top:32px" title="Starts at 100. Each critical problem costs 25 points, high 10, medium 4 and low 1.">Quality score: ${s.score} out of 100.</p>`;

  bindReport(run, app, v, groups);
  if (run.ai?.status === 'running') pollTimer = setTimeout(() => renderRun(id), 3000);
}

function problem(b) {
  const k = impactOf(b.severity);
  const plain = b.ai?.summary || explain(b);
  // Lead with what it means for customers; keep the exact technical title underneath.
  return `<details class="problem" id="bug-${esc(b.id)}">
    <summary>
      <span class="dot s-${IMPACT[k].cls}" aria-hidden="true"></span>
      <span>${plain ? `<span class="p-title">${esc(plain)}</span><span class="p-plain">${esc(b.title)}</span>` : `<span class="p-title">${esc(b.title)}</span>`}</span>
      <span class="p-where">${esc(pathOf(b.pageUrl))}, ${esc(deviceOf(b.viewport).toLowerCase())}${b.video ? '<span class="vid">Video</span>' : ''}</span>
    </summary>
    <div class="problem-body">
      <div>
        ${aiBox(b.ai)}
        <h4>What we saw</h4><p>${esc(b.actual)}</p>
        <h4>What should happen</h4><p>${esc(b.expected)}</p>
        <h4>See it yourself</h4><ol>${b.steps.map((st) => `<li>${esc(st)}</li>`).join('')}</ol>
        <div class="actions no-print"><button class="btn" data-copy-issue="${esc(b.id)}">Copy for your developer</button></div>
        <details class="tech"><summary>Technical details</summary><dl>
          <dt>Page</dt><dd>${esc(b.pageUrl)}</dd>
          <dt>Severity</dt><dd>${esc(b.severity)}</dd>
          <dt>Type</dt><dd>${esc(b.category)}</dd>
          ${Object.entries(b.evidence ?? {}).filter(([, val]) => val !== undefined && val !== null && val !== '').map(([key, val]) =>
            `<dt>${esc(key)}</dt><dd>${esc((typeof val === 'string' ? val : JSON.stringify(val)).slice(0, 4000))}</dd>`).join('')}
        </dl></details>
      </div>
      <div>${media(b)}</div>
    </div>
  </details>`;
}

function media(b) {
  const shot = b.screenshot ? `/artifacts/${esc(b.screenshot)}` : '';
  const video = b.video ? `/artifacts/${esc(b.video)}` : '';
  return [
    video ? `<div class="media no-print"><h4>Video of the problem</h4>
      <video controls preload="metadata" playsinline ${shot ? `poster="${shot}"` : ''} src="${video}" aria-label="Video showing: ${esc(b.title)}"></video>
      <a class="small" href="${video}" download>Download video</a></div>` : '',
    shot ? `<div class="media"><h4>Screenshot</h4><a href="${shot}" target="_blank" rel="noopener"><img src="${shot}" alt="Screenshot showing: ${esc(b.title)}" loading="lazy"></a></div>` : '',
  ].join('');
}

function bindReport(run, app, v, groups) {
  view.querySelectorAll('[data-copy-issue]').forEach((b) => {
    b.onclick = async () => {
      const issue = await api('GET', `/api/bugs/${b.dataset.copyIssue}/issue`);
      copyText(`${issue.title}\n\n${issue.body}`, 'Copied. Paste it into your bug tracker or an email.');
    };
  });
  $('#copy-summary').onclick = () => {
    const lines = [`${app.name}: ${v.title}`, v.line, ''];
    for (const [k, list] of groups) {
      if (!list.length) continue;
      lines.push(`${IMPACT[k].name} (${list.length}):`);
      for (const b of list) lines.push(`- ${b.title} (${pathOf(b.pageUrl)})`);
      lines.push('');
    }
    lines.push(`Full report: ${location.href}`);
    copyText(lines.join('\n'), 'Summary copied');
  };
  $('#print-btn').onclick = () => {
    view.querySelectorAll('details.problem').forEach((d) => { d.open = true; });
    window.print();
  };
  view.querySelectorAll('[data-jump]').forEach((a) => {
    a.onclick = (e) => { e.preventDefault(); document.getElementById(a.dataset.jump)?.scrollIntoView({ behavior: 'smooth' }); };
  });
  view.querySelectorAll('[data-goto-bug]').forEach((a) => {
    a.onclick = (e) => {
      e.preventDefault();
      const el = document.getElementById(`bug-${a.dataset.gotoBug}`);
      if (!el) return;
      el.open = true;
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
  });
  $('#ai-retry')?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    try { await api('POST', `/api/runs/${run.id}/ai`); renderRun(run.id); }
    catch (err) { toast(err.message); e.target.disabled = false; }
  });
}

// Escapes, then renders `code` and ```blocks``` from AI text. Nothing else is interpreted.
function richText(text) {
  return esc(text)
    .replace(/```[a-z]*\n?([\s\S]*?)```/g, (_, code) => `<pre class="ai-code">${code.replace(/\n$/, '')}</pre>`)
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\n/g, '<br>');
}

function aiPanel(run) {
  const ai = run.ai;
  if (!ai) return '';
  const retry = (label) => `<button class="btn no-print" id="ai-retry">${label}</button>`;
  if (ai.status === 'running') {
    return `<div class="panel ai-panel running"><div class="spinner"></div><div><b>Writing a summary and fix hints for each problem.</b>
      <div class="muted">The report below is complete. This adds to it in about a minute.</div></div></div>`;
  }
  if (ai.status === 'unavailable') {
    return `<details class="tech ai-off no-print"><summary>Want a fix hint for each problem?</summary>
      <p class="muted" style="margin-top:8px">BugOff can explain the likely cause of each problem and how to fix it, using Claude. Whoever runs BugOff needs to connect it first: ${esc(ai.message)}</p>${retry('Try again')}</details>`;
  }
  if (ai.status === 'failed') {
    return `<div class="panel ai-panel ai-muted no-print"><b>The summaries couldn't be written</b><p class="muted" style="margin-top:6px">${esc(ai.message)}</p>${retry('Try again')}</div>`;
  }
  if (ai.status !== 'done') return '';
  const byId = new Map(run.bugs.map((b) => [b.id, b]));
  return `<section class="ai ai-panel" aria-label="Summary">
    <div class="ai-head"><b>In short</b><span class="ai-note">Written by Claude${ai.model ? ` (${esc(ai.model)})` : ''}. Check before acting.</span></div>
    <p>${richText(ai.overview)}</p>
    ${ai.priorities?.length ? `<h4>Fix first</h4><ol>${ai.priorities.map((p) => {
      const b = byId.get(p.bugId);
      return b ? `<li><a href="#bug-${esc(b.id)}" data-goto-bug="${esc(b.id)}">${esc(b.title)}</a><div class="muted small">${esc(p.reason)}</div></li>` : '';
    }).join('')}</ol>` : ''}
    <div class="actions no-print" style="margin-top:12px">${retry('Write again')}</div>
  </section>`;
}

function aiBox(ai) {
  if (!ai) return '';
  const conf = { high: 'p-pass', medium: 'p-warn', low: 'p-minor' }[ai.confidence] ?? 'p-minor';
  return `<div class="ai">
      <div class="ai-head"><b>Why it happens and how to fix it</b><span class="pill ${conf}" title="How strongly the evidence supports this explanation">${esc(ai.confidence)} confidence</span></div>
      <h4>Likely cause</h4><p>${richText(ai.likelyCause)}</p>
      <h4>How to fix</h4><div>${richText(ai.fixHint)}</div>
      <p class="ai-note" style="margin:10px 0 0">Written by Claude. Check before acting.</p>
    </div>`;
}

// ---------- Compare accounts ----------
const OUTCOME = {
  ok: () => '<span class="oc ok">Opens</span>',
  redirect: (o) => `<span class="oc redirect">Sent to ${esc(o.to)}</span>`,
  error: (o) => `<span class="oc error">${o.status === 401 || o.status === 403 ? `Blocked (${esc(o.status)})` : o.status ? `Error ${esc(o.status)}` : 'No response'}</span>`,
  'not-reached': () => '<span class="oc none">Not linked</span>',
};

async function renderBatch(id, onlyDiff) {
  setNav('');
  const batch = await api('GET', `/api/batches/${id}`);
  const app = await api('GET', `/api/apps/${batch.appId}`);
  document.title = `Account comparison for ${app.name} · BugOff`;
  const crumb = `<a class="crumb" href="#/apps/${esc(app.id)}">${esc(app.name)}</a>`;
  const label = (r) => (r.credential ? esc(r.credential.username) : 'Visitor (not signed in)');

  if (!batch.comparison) {
    const done = batch.runs.filter((r) => ['completed', 'failed'].includes(r.status)).length;
    view.innerHTML = `${crumb}<section class="progress">
      <h1>Comparing ${plural(batch.runs.length, 'account')}</h1>
      <p class="lede" style="margin-top:10px">Each account gets its own full test, one after another. ${done} of ${batch.runs.length} done. You can leave this page.</p>
      <ol class="stages">${batch.runs.map((r) => {
        const state = ['completed', 'failed'].includes(r.status) ? 'done' : r.status === 'running' ? 'now' : '';
        return `<li class="${state}"><span class="mark" aria-hidden="true"></span><span>${label(r)}${r.status === 'running' && r.progress ? `<span class="detail">${esc(r.progress)}</span>` : r.status === 'failed' ? '<span class="detail">Did not finish</span>' : r.status === 'queued' ? '<span class="detail">Waiting</span>' : ''}</span></li>`;
      }).join('')}</ol></section>`;
    pollTimer = setTimeout(() => renderBatch(id, onlyDiff), 2000);
    return;
  }

  const c = batch.comparison;
  const failed = batch.runs.filter((r) => r.status === 'failed');
  const show = onlyDiff ?? c.totals.pagesThatDiffer > 0;
  const rows = show ? c.pages.filter((p) => p.differs) : c.pages;
  const cols = c.identities;
  const runById = new Map(batch.runs.map((r) => [r.id, r]));

  view.innerHTML = `${crumb}
    <h1>What each account can see</h1>
    <p class="lede" style="margin-top:10px">Tested ${esc(fmtDate(batch.createdAt))} with ${plural(cols.length, 'account')}. Each one got the same test, so differences come from what each account is allowed to see.</p>

    <div class="list who-row" style="margin-top:24px">${cols.map((i) => {
      const v = verdict(runById.get(i.runId)?.summary);
      return `<a href="#/runs/${esc(i.runId)}"><div class="row-title">${esc(i.label)}</div>
        <div class="verdict-xs v-${v.cls}">${esc(v.title)}</div>
        <div class="muted small">${i.public ? 'Not signed in' : i.loggedIn ? 'Signed in' : '<b class="s-stop">Could not sign in</b>'}, ${plural(i.verified, 'problem')}</div>
        <div class="small" style="margin-top:6px;color:var(--brand)">Open report</div></a>`;
    }).join('')}</div>
    ${failed.length ? `<div class="alert"><b>${plural(failed.length, 'test')} didn't finish and ${failed.length === 1 ? 'is' : 'are'} left out:</b> ${failed.map((r) => `${label(r)} (${esc(r.error)})`).join('; ')}</div>` : ''}

    <section class="section"><h2>What's different</h2>
      ${differences(c).length ? `<ul class="diffs">${differences(c).map((t) => `<li>${t}</li>`).join('')}</ul>`
        : '<p class="muted">Every account opened the same pages and ran into the same problems.</p>'}</section>

    <section class="section">
      <div class="group-head" style="justify-content:space-between"><h2>Pages each account can open</h2>
        <label class="check no-print"><input type="checkbox" id="only-diff" ${show ? 'checked' : ''}> Only pages that differ (${c.totals.pagesThatDiffer} of ${c.totals.pages})</label></div>
      ${rows.length ? `<div class="table-wrap" style="margin-top:12px"><table class="matrix"><thead><tr><th scope="col">Page</th>${cols.map((i) => `<th scope="col">${esc(i.label)}</th>`).join('')}</tr></thead><tbody>
        ${rows.map((p) => `<tr class="${p.differs ? 'differs' : ''}"><th scope="row" class="mono" style="font-weight:500">${esc(p.path)}</th>${cols.map((i) => `<td>${OUTCOME[p.results[i.runId].kind](p.results[i.runId])}</td>`).join('')}</tr>`).join('')}
        </tbody></table></div>` : '<p class="muted">No pages differ between accounts.</p>'}
      <p class="legend">"Not linked" means no link led that account to the page. It doesn't prove the account is blocked from it.</p>
    </section>

    <section class="section"><h2>Problems each account ran into</h2>
      <p class="muted">${c.totals.bugs - c.totals.sharedBugs} only affect some accounts. ${c.totals.sharedBugs} affect everyone.</p>
      ${c.bugs.length ? `<div class="table-wrap"><table class="matrix"><thead><tr><th scope="col">Problem</th>${cols.map((i) => `<th scope="col">${esc(i.label)}</th>`).join('')}</tr></thead><tbody>
        ${c.bugs.map((b) => `<tr class="${b.everyone ? '' : 'differs'}"><th scope="row" style="font-weight:500"><span class="idot s-${IMPACT[impactOf(b.severity)].cls}" aria-hidden="true"></span>${esc(explain(b) || b.title)} <span class="muted mono small">${esc(b.path)}</span></th>
          ${cols.map((i) => `<td>${b.found[i.runId] ? `<a class="oc error" href="#/runs/${esc(i.runId)}">Affected</a>` : '<span class="oc none">No</span>'}</td>`).join('')}</tr>`).join('')}
        </tbody></table></div>` : '<p class="muted">No problems for any account.</p>'}
    </section>`;

  $('#only-diff').onchange = (e) => renderBatch(id, e.target.checked);
}

// Plain-language differences: access first, then problems only some accounts hit,
// with repeats of the same problem on several pages merged into one line.
function differences(c) {
  const name = new Map(c.identities.map((i) => [i.runId, i.label]));
  const join = (list) => (list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : list[0]);
  const out = c.highlights.filter((h) => h.kind !== 'bug').map((h) => esc(h.text));
  const merged = new Map();
  for (const b of c.bugs.filter((x) => !x.everyone)) {
    const who = Object.keys(b.found);
    const what = explain(b) || b.title;
    const key = `${who.sort().join('|')}|${what}`;
    const m = merged.get(key) ?? { who, what, paths: [], severity: b.severity };
    m.paths.push(b.path);
    merged.set(key, m);
  }
  for (const m of merged.values()) {
    out.push(`<span class="idot s-${IMPACT[impactOf(m.severity)].cls}" aria-hidden="true"></span>Only <b>${esc(join(m.who.map((id) => name.get(id))))}</b>: ${esc(m.what.replace(/\.$/, '').replace(/^./, (ch) => ch.toLowerCase()))} (${esc(join(m.paths))}).`);
  }
  return out;
}

// ---------- Add a site ----------
const dialog = $('#new-app-dialog');
const newForm = $('#new-app-form');
document.addEventListener('click', (e) => {
  if (e.target.closest('#new-app-btn, [data-new-app]')) { newForm.reset(); $('.form-error', newForm).textContent = ''; dialog.showModal(); }
  if (e.target.closest('[data-close]')) e.target.closest('dialog')?.close();
});
newForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = new FormData(newForm);
  try {
    const app = await api('POST', '/api/apps', {
      name: f.get('name'),
      baseUrl: f.get('baseUrl'),
      description: f.get('description'),
      avoidPaths: String(f.get('avoidPaths')).split('\n').map((p) => p.trim()).filter(Boolean),
    });
    dialog.close();
    location.hash = `#/apps/${app.id}`;
  } catch (err) { $('.form-error', newForm).textContent = err.message; }
});

// ---------- Router ----------
async function route() {
  clearTimeout(pollTimer);
  const [, kind, id, sub] = location.hash.replace(/^#\/?/, '/').split('/');
  try {
    if (kind === 'apps' && id) await renderApp(id, sub || 'results');
    else if (kind === 'runs' && id) await renderRun(id);
    else if (kind === 'batches' && id) await renderBatch(id);
    else await renderHome();
  } catch (err) {
    view.innerHTML = `<h1>That page couldn't be loaded</h1><p class="lede" style="margin-top:10px">${esc(err.message)}</p><a class="btn" href="#/">Back to your sites</a>`;
  }
}
window.addEventListener('hashchange', () => { route(); view.focus({ preventScroll: true }); window.scrollTo(0, 0); });
route();
