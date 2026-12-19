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
const MAX_LOGINS = 10;

async function renderApp(id) {
  // Keep what the user typed / picked across re-renders (verify, polling, saving another login).
  const oldForm = $('#cred-form');
  const draft = oldForm && oldForm.dataset.appId === id && !oldForm.hidden
    ? Object.fromEntries(['label', 'username', 'password', 'loginUrl'].map((k) => [k, oldForm[k].value])) : null;
  const oldPick = $('#run-as')?.dataset.appId === id ? $('#run-as').value : undefined;

  await renderSidebar(id);
  const [app, runs] = await Promise.all([api('GET', `/api/apps/${id}`), api('GET', `/api/apps/${id}/runs`)]);
  const active = runs.find((r) => ['queued', 'running'].includes(r.status));
  const canRun = app.verified && !active;
  const logins = app.credentials;
  const full = logins.length >= MAX_LOGINS;
  const formHidden = logins.length > 0 && !draft;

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

      <section class="card step ${logins.length ? 'done' : ''}">
        <div class="step-num"><i>${logins.length ? '✓' : '2'}</i> STEP 2</div>
        <h3>Test logins <span class="muted mono" style="font-size:12px">${logins.length}/${MAX_LOGINS}</span></h3>
        <p>Add test accounts one at a time, e.g. one per role. Never use a real admin.</p>
        ${logins.length ? `<div class="cred-list">${logins.map(credentialItem).join('')}</div>
          <div class="one-only">🔒 Encrypted at rest · passwords are never shown again</div>` : ''}
        ${full ? '<p>Login limit reached. Remove one to add another.</p>'
          : `<button class="btn" id="add-login" ${formHidden ? '' : 'hidden'}>+ Add another login</button>
             ${credentialForm(formHidden)}`}
      </section>

      <section class="card step ${canRun ? '' : 'locked'}">
        <div class="step-num"><i>3</i> STEP 3</div>
        <h3>Run the tests</h3>
        <p>Crawls up to 25 pages on desktop, tablet and mobile, then re-checks every finding before reporting it.</p>
        <label class="field"><span>Test as</span>
          <select id="run-as" data-app-id="${esc(id)}" ${canRun ? '' : 'disabled'}>
            ${logins.map((c) => `<option value="${esc(c.id)}">${esc(c.label ? `${c.label} · ${c.username}` : c.username)}</option>`).join('')}
            <option value="">No login (public pages only)</option>
          </select>
        </label>
        <div class="row run-actions">
          <button class="btn btn-primary btn-lg" id="run-btn" ${canRun ? '' : 'disabled'}>
            ${active ? 'Run in progress…' : '▶ Start test run'}</button>
          ${logins.length ? `<button class="btn btn-lg" id="batch-btn" aria-describedby="batch-help" ${canRun ? '' : 'disabled'}>⇄ Compare every login</button>` : ''}
        </div>
        ${logins.length ? `<p class="muted batch-help" id="batch-help">Compare runs the same scan once per saved login, then shows what each one could open and which bugs each hit.</p>
          <label class="check"><input type="checkbox" id="batch-public" ${canRun ? '' : 'disabled'} checked>
          Also test as a visitor with no login <span class="muted">(${logins.length + 1} runs, one after another)</span></label>` : ''}
        ${!app.verified ? '<p>Verify the domain first.</p>' : !logins.length ? '<p>Optional: add a test login to test pages behind sign-in.</p>' : ''}
      </section>
    </div>

    <div class="section-title">Test runs</div>
    ${runs.length ? `<table class="runs"><thead><tr><th>Started</th><th>Tested as</th><th>Status</th><th>Score</th><th>Verified bugs</th><th>Pages</th></tr></thead><tbody>
      ${runs.map((r) => `<tr data-run="${esc(r.id)}">
        <td>${esc(fmtDate(r.createdAt))}</td>
        <td class="mono">${r.credential ? esc(r.credential.username) : r.summary?.loggedIn ? '<span class="muted">test login</span>' : '<span class="muted">no login</span>'}
          ${r.batchId ? `<a class="compare-link" href="#/batches/${esc(r.batchId)}" title="Open the login comparison this run belongs to">⇄ compare</a>` : ''}</td>
        <td>${runStatusBadge(r)}</td>
        <td class="mono">${r.summary ? `<b style="color:${scoreColor(r.summary.score)}">${r.summary.score}</b>/100` : '—'}</td>
        <td>${r.summary ? SEV.filter((s) => r.summary.bySeverity[s]).map((s) => `<span class="badge ${s}">${r.summary.bySeverity[s]} ${s}</span>`).join(' ') || '<span class="badge ok">none</span>' : '—'}</td>
        <td class="mono">${r.summary?.pagesTested ?? '—'}</td></tr>`).join('')}
      </tbody></table>` : '<p class="muted">No runs yet.</p>'}`;

  $('#delete-app').onclick = async () => {
    if (!confirm(`Delete "${app.name}", its saved test logins and all its reports?`)) return;
    await api('DELETE', `/api/apps/${id}`);
    toast('App deleted');
    location.hash = '#/';
  };
  $('#verify-btn')?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    try { await api('POST', `/api/apps/${id}/verify`); toast('Domain verified'); renderApp(id); }
    catch (err) { toast(err.message); e.target.disabled = false; }
  });

  const pick = $('#run-as');
  if (oldPick !== undefined && [...pick.options].some((o) => o.value === oldPick)) pick.value = oldPick;
  $('#run-btn').onclick = async () => {
    try {
      const run = await api('POST', `/api/apps/${id}/runs`, { credentialId: pick.value || null });
      location.hash = `#/runs/${run.id}`;
    } catch (err) { toast(err.message); }
  };
  $('#batch-btn')?.addEventListener('click', async () => {
    try {
      const batch = await api('POST', `/api/apps/${id}/batches`, { includePublic: $('#batch-public').checked });
      location.hash = `#/batches/${batch.id}`;
    } catch (err) { toast(err.message); }
  });
  view.querySelectorAll('[data-run]').forEach((tr) => {
    tr.onclick = (e) => { if (!e.target.closest('a')) location.hash = `#/runs/${tr.dataset.run}`; };
  });

  view.querySelectorAll('[data-remove-login]').forEach((b) => {
    b.onclick = async () => {
      if (!confirm(`Remove the test login "${b.dataset.username}"?`)) return;
      await api('DELETE', `/api/apps/${id}/credentials/${b.dataset.removeLogin}`);
      toast('Test login removed');
      renderApp(id);
    };
  });
  const form = $('#cred-form');
  if (form) {
    form.dataset.appId = id;
    if (draft) Object.entries(draft).forEach(([k, v]) => { form[k].value = v; });
    $('#add-login').onclick = (e) => { e.target.hidden = true; form.hidden = false; form.label.focus(); };
    bindCredentialForm(id);
  }
  if (active) pollTimer = setTimeout(() => renderApp(id), 3000);
}

function runStatusBadge(r) {
  if (r.status === 'completed') return '<span class="badge ok">completed</span>';
  if (r.status === 'failed') return `<span class="badge critical" title="${esc(r.error)}">failed</span>`;
  return `<span class="badge warn">${esc(r.status)}</span>`;
}

// ---------- Test logins (several per app, added one at a time) ----------
function credentialItem(c) {
  const path = c.loginUrl ? new URL(c.loginUrl).pathname : '';
  return `<div class="cred-box">
      <div class="who">
        <div>${c.label ? `<span class="badge low">${esc(c.label)}</span> ` : ''}<b>${esc(c.username)}</b></div>
        <div class="muted mono">••••••••${path ? ` · ${esc(path)}` : ''}</div>
      </div>
      <button class="btn btn-danger" data-remove-login="${esc(c.id)}" data-username="${esc(c.username)}" aria-label="Remove ${esc(c.username)}">✕</button>
    </div>`;
}

function credentialForm(hidden) {
  return `<form id="cred-form" autocomplete="off" novalidate ${hidden ? 'hidden' : ''}>
      <label class="field"><span>Role / label <span class="muted">(optional)</span></span>
        <input name="label" maxlength="40" placeholder="Admin, Customer…">
      </label>
      <label class="field"><span>Username or email</span>
        <input name="username" required maxlength="254" autocomplete="off" spellcheck="false" placeholder="qa@yourapp.test">
        <span class="hint">One ID per login. Add more logins one at a time.</span>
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

function bindCredentialForm(appId) {
  const form = $('#cred-form');
  const user = form.username;
  const err = $('.form-error', form);
  const check = () => {
    const bad = MULTI_ID.test(user.value.trim());
    user.classList.toggle('invalid', bad);
    err.textContent = bad ? 'One ID per login. Save this one, then add the next.' : '';
    return !bad;
  };
  // Block pasting a list of accounts into the username field.
  user.addEventListener('paste', (e) => {
    const text = (e.clipboardData || window.clipboardData).getData('text').trim();
    if (MULTI_ID.test(text)) { e.preventDefault(); err.textContent = 'That looks like several IDs. Paste one, save it, then add the next.'; user.classList.add('invalid'); }
  });
  user.addEventListener('input', check);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!check()) return;
    if (!user.value.trim() || !form.password.value) { err.textContent = 'Username and password are required.'; return; }
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true; // prevents double-submits
    try {
      const body = { username: user.value.trim(), password: form.password.value };
      if (form.label.value.trim()) body.label = form.label.value.trim();
      if (form.loginUrl.value.trim()) body.loginUrl = form.loginUrl.value.trim();
      await api('POST', `/api/apps/${appId}/credentials`, body);
      form.reset();
      form.hidden = true; // collapse; "+ Add another login" brings it back
      toast('Test login saved');
      renderApp(appId);
    } catch (ex) { err.textContent = ex.message; btn.disabled = false; }
  });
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
        <div class="meta">${s.pagesTested} pages · ${s.viewports.join(', ')} · ${s.loggedIn ? 'signed in as ' + esc(run.credential?.username ?? 'test login') : run.credential ? '<b style="color:var(--critical)">could not sign in as ' + esc(run.credential.username) + '</b>' : 'not signed in'} · ${s.verified} verified bug${s.verified === 1 ? '' : 's'}${s.needsReview ? `, ${s.needsReview} need review` : ''}</div>
      </div>
    </div>
    ${aiPanel(run)}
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
  $('#ai-retry')?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    try { await api('POST', `/api/runs/${id}/ai`); renderRun(id, filter); }
    catch (err) { toast(err.message); e.target.disabled = false; }
  });
  view.querySelectorAll('[data-goto-bug]').forEach((a) => {
    a.onclick = (e) => {
      e.preventDefault();
      const card = document.getElementById(`bug-${a.dataset.gotoBug}`);
      if (!card) return renderRun(id, 'verified');
      card.open = true;
      card.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
  });
  if (run.ai?.status === 'running') pollTimer = setTimeout(() => renderRun(id, filter), 3000);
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
    return `<div class="card ai-panel progress"><div class="spinner"></div><div><b>✦ Claude is writing summaries and fix hints…</b>
      <div class="muted">The report is ready below; this adds to it in about a minute.</div></div></div>`;
  }
  if (ai.status === 'unavailable') {
    return `<div class="card ai-panel ai-muted"><b>✦ AI summaries are not set up</b>
      <p class="muted">${esc(ai.message)} Then restart BugOff and click below.</p>${retry('Write AI summaries')}</div>`;
  }
  if (ai.status === 'failed') {
    return `<div class="card ai-panel ai-muted"><b>✦ AI summaries failed</b><p class="muted">${esc(ai.message)}</p>${retry('Try again')}</div>`;
  }
  if (ai.status !== 'done') return '';
  const byId = new Map(run.bugs.map((b) => [b.id, b]));
  return `<section class="card ai-panel" aria-label="AI overview">
    <div class="ai-head"><b>✦ AI overview</b><span class="muted ai-note">Written by Claude${ai.model ? ` (${esc(ai.model)})` : ''}. Check before acting.</span></div>
    <p>${richText(ai.overview)}</p>
    ${ai.priorities?.length ? `<h4>Fix first</h4><ol class="ai-priorities">${ai.priorities.map((p) => {
      const b = byId.get(p.bugId);
      return b ? `<li><a href="#" data-goto-bug="${esc(b.id)}"><span class="badge ${b.severity}">${b.severity}</span> ${esc(b.title)}</a><div class="muted">${esc(p.reason)}</div></li>` : '';
    }).join('')}</ol>` : ''}
    <div class="row no-print">${retry('↻ Regenerate')}</div>
  </section>`;
}

function aiBox(ai) {
  if (!ai) return '';
  return `<div class="ai-box">
      <div class="ai-head"><b>✦ AI summary</b><span class="badge ai-conf-${esc(ai.confidence)}" title="How strongly the evidence supports this">${esc(ai.confidence)} confidence</span></div>
      <p>${richText(ai.summary)}</p>
      <h4>Likely cause</h4><p>${richText(ai.likelyCause)}</p>
      <h4>How to fix</h4><div class="ai-fix">${richText(ai.fixHint)}</div>
    </div>`;
}

function bugMedia(b) {
  const shot = b.screenshot ? `/artifacts/${esc(b.screenshot)}` : '';
  const video = b.video ? `/artifacts/${esc(b.video)}` : '';
  return [
    video ? `<div class="media no-print"><h4>Reproduction video</h4>
      <video controls preload="metadata" playsinline ${shot ? `poster="${shot}"` : ''} src="${video}" aria-label="Video of BugOff reproducing: ${esc(b.title)}"></video>
      <a class="muted media-link" href="${video}" download>⬇ Download clip</a></div>` : '',
    shot ? `<div class="media"><h4>Screenshot</h4><a href="${shot}" target="_blank" rel="noopener"><img src="${shot}" alt="Screenshot of: ${esc(b.title)}" loading="lazy"></a></div>` : '',
  ].join('');
}

function bugCard(b) {
  return `<details class="bug" id="bug-${esc(b.id)}" style="--sev:${SEV_COLOR[b.severity]}">
    <summary>
      <span class="badge ${b.severity}">${b.severity}</span>
      <span class="t">${esc(b.title)}${b.ai ? `<span class="ai-line">${esc(b.ai.summary)}</span>` : ''}</span>
      <span class="where">${esc(b.category)}${b.viewport ? ` · ${esc(b.viewport)}` : ''}</span>
      ${b.video ? '<span class="has-video" title="Has a reproduction video" aria-label="Has video">🎬</span>' : ''}
      ${b.verified ? '' : '<span class="badge warn" title="Did not reproduce on the second run">flaky?</span>'}
    </summary>
    <div class="bug-body">
      <div>
        ${aiBox(b.ai)}
        <h4>Page</h4><p class="mono" style="word-break:break-all">${esc(b.pageUrl)}</p>
        <h4>Steps to reproduce</h4><ol>${b.steps.map((st) => `<li>${esc(st)}</li>`).join('')}</ol><br>
        <h4>Expected</h4><p>${esc(b.expected)}</p>
        <h4>Actual</h4><p>${esc(b.actual)}</p>
        <button class="btn no-print" data-copy="${esc(b.id)}">Copy as issue</button>
      </div>
      <div>${bugMedia(b)}</div>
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

// ---------- Login comparison ("run with every login") ----------
const OUTCOME = {
  ok: (o) => `<span class="oc ok" title="Opened (HTTP ${esc(o.status)})">✓ ${esc(o.label)}</span>`,
  redirect: (o) => `<span class="oc redirect" title="Redirected">↪ ${esc(o.to)}</span>`,
  error: (o) => `<span class="oc error" title="Error response">✖ ${esc(o.label)}</span>`,
  'not-reached': () => '<span class="oc none" title="No link led this login here">—</span>',
};
const who = (i) => (i.public ? `<span class="muted">${esc(i.label)}</span>` : esc(i.label));

async function renderBatch(id, onlyDiff) {
  const batch = await api('GET', `/api/batches/${id}`);
  const app = await api('GET', `/api/apps/${batch.appId}`);
  await renderSidebar(app.id);
  const head = `<div class="page-head">
      <div><a href="#/apps/${esc(app.id)}" class="muted no-print">← ${esc(app.name)}</a>
        <h1 style="margin-top:6px">Login comparison</h1>
        <div class="url">${esc(app.baseUrl)} · ${esc(fmtDate(batch.createdAt))} · ${batch.runs.length} runs</div></div>
    </div>`;
  const runLabel = (r) => (r.credential ? esc(r.credential.username) : '<span class="muted">Visitor (no login)</span>');

  if (!batch.comparison) {
    view.innerHTML = `${head}<div class="card batch-progress">
      <p class="muted">Each login gets its own full scan, one after another. The comparison appears when all of them finish.</p>
      ${batch.runs.map((r) => `<div class="batch-run">
        ${r.status === 'running' ? '<div class="spinner sm"></div>' : runStatusBadge(r)}
        <b class="mono">${runLabel(r)}</b>
        <span class="muted mono">${r.status === 'running' ? esc(r.progress || '') : r.status === 'queued' ? 'waiting' : ''}</span>
      </div>`).join('')}</div>`;
    pollTimer = setTimeout(() => renderBatch(id, onlyDiff), 2000);
    return;
  }

  const c = batch.comparison;
  const failed = batch.runs.filter((r) => r.status === 'failed');
  const show = onlyDiff ?? c.totals.pagesThatDiffer > 0;
  const rows = show ? c.pages.filter((p) => p.differs) : c.pages;
  const cols = c.identities;

  view.innerHTML = `${head}
    <div class="who-grid">${cols.map((i) => `<a class="card who" href="#/runs/${esc(i.runId)}">
      <div class="mono who-name">${who(i)}</div>
      <div class="who-score" style="color:${scoreColor(i.score)}">${i.score}<span class="muted">/100</span></div>
      <div class="muted">${i.verified} verified bug${i.verified === 1 ? '' : 's'} · ${i.public ? 'no login' : i.loggedIn ? 'signed in' : '<b style="color:var(--critical)">could not sign in</b>'}</div>
      <div class="muted who-open">Open report →</div></a>`).join('')}</div>
    ${failed.length ? `<div class="card"><b>${failed.length} run${failed.length === 1 ? '' : 's'} failed and ${failed.length === 1 ? 'is' : 'are'} left out:</b>
      ${failed.map((r) => `<div class="mono muted">${runLabel(r)}: ${esc(r.error)}</div>`).join('')}</div>` : ''}

    <section class="card">
      <h3>What's different</h3>
      ${c.highlights.length ? `<ul class="highlights">${c.highlights.map((h) => `<li class="hl-${esc(h.kind)}">${h.severity ? `<span class="badge ${esc(h.severity)}">${esc(h.severity)}</span> ` : ''}${esc(h.text)}</li>`).join('')}</ul>`
        : '<p class="muted">Every login opened the same pages and ran into the same bugs.</p>'}
    </section>

    <div class="section-title row-between"><span>What each login can open <span class="muted">· ${c.totals.pagesThatDiffer} of ${c.totals.pages} pages differ</span></span>
      <label class="check no-print"><input type="checkbox" id="only-diff" ${show ? 'checked' : ''}> Only pages that differ</label></div>
    ${rows.length ? `<div class="table-wrap"><table class="matrix"><thead><tr><th>Page</th>${cols.map((i) => `<th class="mono">${who(i)}</th>`).join('')}</tr></thead><tbody>
      ${rows.map((p) => `<tr class="${p.differs ? 'differs' : ''}"><td class="mono">${esc(p.path)}</td>${cols.map((i) => `<td>${OUTCOME[p.results[i.runId].kind](p.results[i.runId])}</td>`).join('')}</tr>`).join('')}
      </tbody></table></div>` : '<p class="muted">No pages differ between logins.</p>'}
    <p class="muted legend">✓ opened · ↪ redirected (often to the login page) · ✖ error or access denied · — no link led there</p>

    <div class="section-title">Bugs by login <span class="muted">· ${c.totals.bugs - c.totals.sharedBugs} only some logins hit, ${c.totals.sharedBugs} everyone hit</span></div>
    ${c.bugs.length ? `<div class="table-wrap"><table class="matrix"><thead><tr><th>Bug</th>${cols.map((i) => `<th class="mono">${who(i)}</th>`).join('')}</tr></thead><tbody>
      ${c.bugs.map((b) => `<tr class="${b.everyone ? '' : 'differs'}"><td><span class="badge ${esc(b.severity)}">${esc(b.severity)}</span> ${esc(b.title)} <span class="muted mono bug-path">${esc(b.path)}</span></td>
        ${cols.map((i) => `<td>${b.found[i.runId] ? `<a class="oc error" href="#/runs/${esc(i.runId)}" title="Open this login's report">● found</a>` : '<span class="oc none">—</span>'}</td>`).join('')}</tr>`).join('')}
      </tbody></table></div>` : '<p class="muted">No verified bugs in any run. 🎉</p>'}`;

  $('#only-diff').onchange = (e) => renderBatch(id, e.target.checked);
}

// ---------- Router ----------
async function route() {
  clearTimeout(pollTimer);
  const [, kind, id] = location.hash.replace(/^#\/?/, '/').split('/');
  try {
    if (kind === 'apps' && id) await renderApp(id);
    else if (kind === 'runs' && id) await renderRun(id);
    else if (kind === 'batches' && id) await renderBatch(id);
    else await renderHome();
  } catch (err) {
    view.innerHTML = `<div class="empty"><h1>Something went wrong</h1><p>${esc(err.message)}</p><a class="btn" href="#/">Back</a></div>`;
  }
}
window.addEventListener('hashchange', route);
route();
