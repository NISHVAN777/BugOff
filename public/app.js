// BugOff dashboard. Plain ES modules, no build step.
// Everything that comes from a scanned site is untrusted: always render through esc().

const $ = (sel, root = document) => root.querySelector(sel);
const view = $('#view');
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const SEV = ['critical', 'high', 'medium', 'low'];
const SEV_COLOR = { critical: 'var(--critical)', high: 'var(--high)', medium: 'var(--medium)', low: 'var(--low)' };
// Same rule as the server: one ID only, no lists.
const MULTI_ID = /[,;\n\r\t|\s]/;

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
  toast.timer = setTimeout(() => t.classList.remove('show'), 2600);
}

const fmtDate = (s) => (s ? new Date(s.replace(' ', 'T') + 'Z').toLocaleString() : '—');
const scoreColor = (s) => (s >= 85 ? 'var(--ok)' : s >= 60 ? 'var(--medium)' : 'var(--critical)');

// ---------- Sidebar ----------
async function renderSidebar(activeId) {
  const apps = await api('GET', '/api/apps');
  $('#app-list').innerHTML = apps.length
    ? apps.map((a) => `<a class="app-link ${a.id === activeId ? 'active' : ''}" href="#/apps/${a.id}">
        <span>${esc(a.name)}</span>${a.verified ? '<span class="badge ok">✓</span>' : '<span class="badge warn">!</span>'}</a>`).join('')
    : '<p class="muted" style="font-size:13px">No apps yet.</p>';
  return apps;
}

// ---------- Home ----------
async function renderHome() {
  const apps = await renderSidebar();
  if (apps.length) { location.hash = `#/apps/${apps[0].id}`; return; }
  view.innerHTML = `<div class="empty">
    <h1>Ship it without the bugs.</h1>
    <p>Point BugOff at your staging app and get a verified bug report in minutes.</p>
    <div class="flow"><span>1 · Add your app</span><span>2 · Verify domain</span><span>3 · Add one test login</span><span>4 · Get the report</span></div>
    <button class="btn btn-primary btn-lg" data-new-app>+ Add your first app</button></div>`;
}

// ---------- App ----------
async function renderApp(id) {
  // Keep whatever the user has typed in the login form across re-renders (verify, polling).
  const oldForm = $('#cred-form');
  const draft = oldForm && oldForm.dataset.appId === id
    ? { username: oldForm.username.value, password: oldForm.password.value, loginUrl: oldForm.loginUrl.value } : null;
  await renderSidebar(id);
  const [app, runs] = await Promise.all([api('GET', `/api/apps/${id}`), api('GET', `/api/apps/${id}/runs`)]);
  const active = runs.find((r) => ['queued', 'running'].includes(r.status));
  const canRun = app.verified && !active;

  view.innerHTML = `
    <div class="page-head">
      <div><h1>${esc(app.name)}</h1><div class="url">${esc(app.baseUrl)}</div></div>
      <button class="btn btn-danger no-print" id="delete-app">Delete app</button>
    </div>

    <div class="steps">
      <section class="card step ${app.verified ? 'done' : ''}">
        <div class="step-num"><i>${app.verified ? '✓' : '1'}</i> STEP 1</div>
        <h3>Verify you own this domain</h3>
        ${app.verified
          ? `<p>Verified ${esc(fmtDate(app.verifiedAt))}.</p>`
          : `<p>Serve this token at <span class="mono">${esc(app.verification.path)}</span>, or add a DNS TXT record:</p>
             <div class="code">${esc(app.verification.dnsTxt)}</div>
             <button class="btn" id="verify-btn">Check verification</button>`}
      </section>

      <section class="card step ${app.credential ? 'done' : ''}">
        <div class="step-num"><i>${app.credential ? '✓' : '2'}</i> STEP 2</div>
        <h3>Test login</h3>
        ${app.credential ? credentialView(app.credential) : credentialForm()}
      </section>

      <section class="card step ${canRun ? '' : 'locked'}">
        <div class="step-num"><i>3</i> STEP 3</div>
        <h3>Run the tests</h3>
        <p>Crawls up to 25 pages on desktop, tablet and mobile, then re-checks every finding before reporting it.</p>
        <button class="btn btn-primary btn-lg" id="run-btn" ${canRun ? '' : 'disabled'}>
          ${active ? 'Run in progress…' : '▶ Start test run'}</button>
        ${!app.verified ? '<p>Verify the domain first.</p>' : !app.credential ? '<p>Optional: add a test login to test pages behind sign-in.</p>' : ''}
      </section>
    </div>

    <div class="section-title">Test runs</div>
    ${runs.length ? `<table class="runs"><thead><tr><th>Started</th><th>Status</th><th>Score</th><th>Verified bugs</th><th>Pages</th></tr></thead><tbody>
      ${runs.map((r) => `<tr data-run="${esc(r.id)}">
        <td>${esc(fmtDate(r.createdAt))}</td>
        <td>${runStatusBadge(r)}</td>
        <td class="mono">${r.summary ? `<b style="color:${scoreColor(r.summary.score)}">${r.summary.score}</b>/100` : '—'}</td>
        <td>${r.summary ? SEV.filter((s) => r.summary.bySeverity[s]).map((s) => `<span class="badge ${s}">${r.summary.bySeverity[s]} ${s}</span>`).join(' ') || '<span class="badge ok">none</span>' : '—'}</td>
        <td class="mono">${r.summary?.pagesTested ?? '—'}</td></tr>`).join('')}
      </tbody></table>` : '<p class="muted">No runs yet.</p>'}`;

  $('#delete-app').onclick = async () => {
    if (!confirm(`Delete "${app.name}", its saved test login and all its reports?`)) return;
    await api('DELETE', `/api/apps/${id}`);
    toast('App deleted');
    location.hash = '#/';
  };
  $('#verify-btn')?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    try { await api('POST', `/api/apps/${id}/verify`); toast('Domain verified'); renderApp(id); }
    catch (err) { toast(err.message); e.target.disabled = false; }
  });
  $('#run-btn').onclick = async () => {
    try { const run = await api('POST', `/api/apps/${id}/runs`); location.hash = `#/runs/${run.id}`; }
    catch (err) { toast(err.message); }
  };
  view.querySelectorAll('[data-run]').forEach((tr) => { tr.onclick = () => { location.hash = `#/runs/${tr.dataset.run}`; }; });
  if (app.credential) bindCredentialRemove(id);
  else {
    const form = $('#cred-form');
    form.dataset.appId = id;
    if (draft) Object.entries(draft).forEach(([k, v]) => { form[k].value = v; });
    bindCredentialForm(id);
  }
  if (active) pollTimer = setTimeout(() => renderApp(id), 3000);
}

function runStatusBadge(r) {
  if (r.status === 'completed') return '<span class="badge ok">completed</span>';
  if (r.status === 'failed') return `<span class="badge critical" title="${esc(r.error)}">failed</span>`;
  return `<span class="badge warn">${esc(r.status)}</span>`;
}

// ---------- Single credential ----------
function credentialForm() {
  return `<p>Add <b>one</b> test account for BugOff to sign in with. Use a test account, never a real admin.</p>
    <form id="cred-form" autocomplete="off" novalidate>
      <label class="field"><span>Username or email</span>
        <input name="username" required maxlength="254" autocomplete="off" spellcheck="false" placeholder="qa@yourapp.test">
        <span class="hint">One ID only. Lists of IDs are not accepted.</span>
      </label>
      <label class="field"><span>Password</span>
        <input name="password" type="password" required maxlength="512" autocomplete="new-password">
      </label>
      <label class="field"><span>Login page <span class="muted">(optional)</span></span>
        <input name="loginUrl" placeholder="/login">
      </label>
      <p class="form-error" role="alert"></p>
      <button class="btn btn-primary" type="submit">Save test login</button>
    </form>`;
}

function credentialView(c) {
  return `<p>BugOff signs in with this account. Only one test login per app.</p>
    <div class="cred-box"><span aria-hidden="true">🔒</span>
      <div class="who"><div><b>${esc(c.username)}</b></div><div class="muted mono">••••••••${c.loginUrl ? ` · ${esc(new URL(c.loginUrl).pathname)}` : ''}</div></div>
    </div>
    <div class="one-only">Encrypted at rest · the password is never shown again</div>
    <button class="btn btn-danger" id="cred-remove">Remove to replace it</button>`;
}

function bindCredentialForm(appId) {
  const form = $('#cred-form');
  const user = form.username;
  const err = $('.form-error', form);
  const check = () => {
    const bad = MULTI_ID.test(user.value.trim());
    user.classList.toggle('invalid', bad);
    err.textContent = bad ? 'Only one ID is allowed. Remove commas, spaces or extra lines.' : '';
    return !bad;
  };
  // Block pasting a list of accounts into the username field.
  user.addEventListener('paste', (e) => {
    const text = (e.clipboardData || window.clipboardData).getData('text').trim();
    if (MULTI_ID.test(text)) { e.preventDefault(); err.textContent = 'That looks like several IDs. Paste a single username or email.'; user.classList.add('invalid'); }
  });
  user.addEventListener('input', check);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!check()) return;
    if (!user.value.trim() || !form.password.value) { err.textContent = 'Username and password are required.'; return; }
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true; // prevents double-submits creating a race
    try {
      const body = { username: user.value.trim(), password: form.password.value };
      if (form.loginUrl.value.trim()) body.loginUrl = form.loginUrl.value.trim();
      await api('POST', `/api/apps/${appId}/credential`, body);
      toast('Test login saved');
      renderApp(appId);
    } catch (ex) { err.textContent = ex.message; btn.disabled = false; }
  });
}

function bindCredentialRemove(appId) {
  $('#cred-remove').onclick = async () => {
    if (!confirm('Remove the saved test login? You can then add a different one.')) return;
    await api('DELETE', `/api/apps/${appId}/credential`);
    toast('Test login removed');
    renderApp(appId);
  };
}

// ---------- Run / report ----------
async function renderRun(id, filter = 'verified') {
  const run = await api('GET', `/api/runs/${id}`);
  const app = await api('GET', `/api/apps/${run.appId}`);
  await renderSidebar(app.id);
  const head = `<div class="page-head">
      <div><a href="#/apps/${esc(app.id)}" class="muted no-print">← ${esc(app.name)}</a>
        <h1 style="margin-top:6px">Test report</h1><div class="url">${esc(app.baseUrl)} · ${esc(fmtDate(run.createdAt))}</div></div>
      ${run.status === 'completed' ? `<div class="row no-print">
        <a class="btn" href="/api/runs/${esc(run.id)}/report.md">⬇ Markdown</a>
        <button class="btn" id="print-btn">⎙ Save as PDF</button></div>` : ''}
    </div>`;

  if (run.status === 'queued' || run.status === 'running') {
    view.innerHTML = `${head}<div class="card progress"><div class="spinner"></div>
      <div><b>${run.status === 'queued' ? 'Waiting to start' : 'Testing your app'}</b><div class="muted mono">${esc(run.progress || '')}</div></div></div>`;
    pollTimer = setTimeout(() => renderRun(id, filter), 1500);
    return;
  }
  if (run.status === 'failed') {
    view.innerHTML = `${head}<div class="card"><h3>Run failed</h3><p class="muted mono">${esc(run.error)}</p></div>`;
    return;
  }

  const s = run.summary;
  const verified = run.bugs.filter((b) => b.verified);
  const groups = {
    verified: verified,
    ...Object.fromEntries(SEV.map((sev) => [sev, verified.filter((b) => b.severity === sev)])),
    review: run.bugs.filter((b) => !b.verified),
  };
  const shown = groups[filter] ?? verified;

  view.innerHTML = `${head}
    <div class="summary">
      <div class="score" style="--score:${s.score};--score-color:${scoreColor(s.score)}"><div><div><b>${s.score}</b><span>Quality score</span></div></div></div>
      <div>
        <div class="stats">${SEV.map((sev) => `<div class="stat" style="--c:${SEV_COLOR[sev]}"><b>${s.bySeverity[sev]}</b><span>${sev}</span></div>`).join('')}</div>
        <div class="meta">${s.pagesTested} pages · ${s.viewports.join(', ')} · ${s.loggedIn ? 'signed in with the test login' : 'not signed in'} · ${s.verified} verified bug${s.verified === 1 ? '' : 's'}${s.needsReview ? `, ${s.needsReview} need review` : ''}</div>
      </div>
    </div>
    <div class="filters no-print">
      ${[['verified', 'All verified'], ...SEV.map((x) => [x, x[0].toUpperCase() + x.slice(1)]), ['review', 'Needs review']]
        .map(([k, label]) => `<button class="btn" data-filter="${k}" aria-pressed="${k === filter}">${label} <span class="muted">${groups[k].length}</span></button>`).join('')}
    </div>
    ${shown.length ? shown.map(bugCard).join('') : `<div class="card empty" style="padding:40px">${filter === 'verified' ? '🎉 No verified bugs found.' : 'Nothing in this group.'}</div>`}`;

  view.querySelectorAll('[data-filter]').forEach((b) => { b.onclick = () => renderRun(id, b.dataset.filter); });
  view.querySelectorAll('[data-copy]').forEach((b) => {
    b.onclick = async () => {
      const issue = await api('GET', `/api/bugs/${b.dataset.copy}/issue`);
      await navigator.clipboard.writeText(`${issue.title}\n\n${issue.body}`);
      toast('Copied, ready to paste into Jira, GitHub or Linear');
    };
  });
  $('#print-btn')?.addEventListener('click', () => {
    view.querySelectorAll('details.bug').forEach((d) => { d.open = true; });
    window.print();
  });
}

function bugCard(b) {
  return `<details class="bug" style="--sev:${SEV_COLOR[b.severity]}">
    <summary>
      <span class="badge ${b.severity}">${b.severity}</span>
      <span class="t">${esc(b.title)}</span>
      <span class="where">${esc(b.category)}${b.viewport ? ` · ${esc(b.viewport)}` : ''}</span>
      ${b.verified ? '' : '<span class="badge warn" title="Did not reproduce on the second run">flaky?</span>'}
    </summary>
    <div class="bug-body">
      <div>
        <h4>Page</h4><p class="mono" style="word-break:break-all">${esc(b.pageUrl)}</p>
        <h4>Steps to reproduce</h4><ol>${b.steps.map((st) => `<li>${esc(st)}</li>`).join('')}</ol><br>
        <h4>Expected</h4><p>${esc(b.expected)}</p>
        <h4>Actual</h4><p>${esc(b.actual)}</p>
        <button class="btn no-print" data-copy="${esc(b.id)}">Copy as issue</button>
      </div>
      <div>${b.screenshot ? `<h4>Screenshot</h4><a href="/artifacts/${esc(b.screenshot)}" target="_blank" rel="noopener"><img src="/artifacts/${esc(b.screenshot)}" alt="Screenshot of: ${esc(b.title)}" loading="lazy"></a>` : ''}</div>
    </div>
  </details>`;
}

// ---------- New app dialog ----------
const dialog = $('#new-app-dialog');
const newForm = $('#new-app-form');
document.addEventListener('click', (e) => {
  if (e.target.closest('#new-app-btn, [data-new-app]')) { newForm.reset(); $('.form-error', newForm).textContent = ''; dialog.showModal(); }
  if (e.target.closest('[data-close]')) dialog.close();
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
  const [, kind, id] = location.hash.replace(/^#\/?/, '/').split('/');
  try {
    if (kind === 'apps' && id) await renderApp(id);
    else if (kind === 'runs' && id) await renderRun(id);
    else await renderHome();
  } catch (err) {
    view.innerHTML = `<div class="empty"><h1>Something went wrong</h1><p>${esc(err.message)}</p><a class="btn" href="#/">Back</a></div>`;
  }
}
window.addEventListener('hashchange', route);
route();
