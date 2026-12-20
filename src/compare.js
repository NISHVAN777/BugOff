// Compares the runs of one "run with every login" batch: what each login could open, and
// which bugs each login ran into. Pure functions over stored runs, no browser involved.

const SEVERITY_ORDER = ['critical', 'high', 'medium', 'low'];

const pathKey = (u) => {
  try { const x = new URL(u); return x.pathname + x.search; } catch { return u; }
};

/** What one login got when it opened a page. */
function outcome(page) {
  if (!page) return { kind: 'not-reached' };
  if (!page.status) return { kind: 'error', status: null, label: 'no response' };
  if (page.status >= 400) return { kind: 'error', status: page.status, label: `${page.status}` };
  const from = pathKey(page.url);
  const to = pathKey(page.finalUrl ?? page.url);
  if (to !== from) return { kind: 'redirect', status: page.status, to, label: `→ ${to}` };
  return { kind: 'ok', status: page.status, label: `${page.status}` };
}

/**
 * @param runs [{ id, status, credential: { username } | null, summary: { pages, loggedIn }, bugs: [...] }]
 *             in the batch's order. Only completed runs are compared.
 */
export function compareRuns(runs) {
  const done = runs.filter((r) => r.status === 'completed' && r.summary);
  const identities = done.map((r) => ({
    runId: r.id,
    label: r.credential ? r.credential.username : 'Visitor (not signed in)',
    public: !r.credential,
    loggedIn: Boolean(r.summary.loggedIn),
    score: r.summary.score,
    verified: r.summary.verified,
  }));

  // Pages: every path any login reached, with what each login got there.
  const byRun = new Map(done.map((r) => [r.id, new Map((r.summary.pages ?? []).map((p) => [pathKey(p.url), p]))]));
  const order = [];
  for (const r of done) for (const p of r.summary.pages ?? []) { const k = pathKey(p.url); if (!order.includes(k)) order.push(k); }
  const pages = order.map((path) => {
    const results = Object.fromEntries(done.map((r) => [r.id, outcome(byRun.get(r.id).get(path))]));
    const kinds = new Set(Object.values(results).map((o) => `${o.kind}:${o.status ?? ''}:${o.to ?? ''}`));
    const openedBy = done.filter((r) => results[r.id].kind === 'ok').map((r) => r.id);
    return { path, results, differs: kinds.size > 1, openedBy };
  });

  // Bugs: matched across runs by fingerprint (same check, page and viewport).
  const groups = new Map();
  for (const r of done) {
    for (const b of r.bugs.filter((x) => x.verified)) {
      const g = groups.get(b.fingerprint) ?? { fingerprint: b.fingerprint, title: b.title, severity: b.severity, category: b.category, pageUrl: b.pageUrl, path: pathKey(b.pageUrl), found: {} };
      // Keep the most severe version if the same fingerprint differs in severity between runs.
      if (SEVERITY_ORDER.indexOf(b.severity) < SEVERITY_ORDER.indexOf(g.severity)) g.severity = b.severity;
      g.found[r.id] = b.id;
      groups.set(b.fingerprint, g);
    }
  }
  const bugs = [...groups.values()]
    .map((g) => ({ ...g, everyone: Object.keys(g.found).length === done.length }))
    .sort((a, b) => (a.everyone - b.everyone) || SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity));

  // Plain-language highlights, most useful first.
  const name = (id) => identities.find((i) => i.runId === id).label;
  const join = (list) => (list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : list[0]);
  const highlights = [];
  for (const i of identities) if (!i.public && !i.loggedIn) highlights.push({ kind: 'login-failed', text: `${i.label} could not sign in, so its results only cover public pages.` });
  if (done.length > 1) {
    for (const p of pages.filter((x) => x.differs && x.openedBy.length && x.openedBy.length < done.length)) {
      const others = done.filter((r) => !p.openedBy.includes(r.id)).map((r) => {
        const o = p.results[r.id];
        if (o.kind === 'not-reached') return `${name(r.id)} had no link to it.`;
        if (o.kind === 'redirect') return `${name(r.id)} was sent to ${o.to}.`;
        if (o.status === 401 || o.status === 403) return `${name(r.id)} was blocked (${o.label}).`;
        return `${name(r.id)} got an error (${o.label}).`;
      });
      highlights.push({ kind: 'access', path: p.path, text: `Only ${join(p.openedBy.map(name))} opened ${p.path}. ${others.join(' ')}` });
    }
    for (const b of bugs.filter((x) => !x.everyone)) {
      highlights.push({ kind: 'bug', severity: b.severity, text: `"${b.title}" on ${b.path} only affects ${Object.keys(b.found).map(name).join(', ')}.` });
    }
  }

  return {
    identities,
    pages,
    bugs,
    highlights,
    totals: {
      pages: pages.length,
      pagesThatDiffer: pages.filter((p) => p.differs).length,
      bugs: bugs.length,
      sharedBugs: bugs.filter((b) => b.everyone).length,
    },
  };
}
