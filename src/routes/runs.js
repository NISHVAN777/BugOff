import express from 'express';
import { newId, decrypt } from '../crypto.js';
import { serializeApp } from './apps.js';
import { HttpError } from '../errors.js';
import { runToMarkdown, bugToMarkdown } from '../report.js';

const serializeRun = (r) => ({
  id: r.id, appId: r.app_id, status: r.status, progress: r.progress, error: r.error,
  credential: r.credential_username ? { id: r.credential_id, username: r.credential_username } : null,
  summary: r.summary ? JSON.parse(r.summary) : null,
  ai: r.ai ? JSON.parse(r.ai) : null,
  createdAt: r.created_at, startedAt: r.started_at, finishedAt: r.finished_at,
});
const serializeBug = (b) => ({
  id: b.id, fingerprint: b.fingerprint, category: b.category, severity: b.severity, title: b.title,
  pageUrl: b.page_url, viewport: b.viewport, steps: JSON.parse(b.steps), expected: b.expected, actual: b.actual,
  evidence: JSON.parse(b.evidence), screenshot: b.screenshot, video: b.video, verified: Boolean(b.verified),
  ai: b.ai ? JSON.parse(b.ai) : null,
});

export function runsRoutes(queue) {
  return (app, db) => {
    const r = express.Router();
    const getApp = (id) => {
      const row = db.prepare('SELECT * FROM apps WHERE id = ?').get(id);
      if (!row) throw new HttpError(404, 'App not found');
      return row;
    };
    const getRun = (id) => {
      const row = db.prepare('SELECT * FROM runs WHERE id = ?').get(id);
      if (!row) throw new HttpError(404, 'Run not found');
      return row;
    };
    const bugsOf = (runId) => db.prepare(`SELECT * FROM bugs WHERE run_id = ?
      ORDER BY verified DESC, CASE severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END`).all(runId).map(serializeBug);

    r.post('/apps/:id/runs', (req, res) => {
      const a = getApp(req.params.id);
      if (!a.verified_at) throw new HttpError(403, 'Verify that you own this domain before running tests.');
      const active = db.prepare("SELECT id FROM runs WHERE app_id = ? AND status IN ('queued', 'running')").get(a.id);
      if (active) throw new HttpError(409, 'A run for this app is already in progress.');
      // Which saved login to test with. Omitted → the first saved login; null → public pages only.
      const body = req.body ?? {};
      let cred = null;
      if (body.credentialId === undefined) {
        cred = db.prepare('SELECT id, username FROM credentials WHERE app_id = ? ORDER BY created_at, rowid LIMIT 1').get(a.id) ?? null;
      } else if (body.credentialId !== null) {
        if (typeof body.credentialId !== 'string') throw new HttpError(400, 'credentialId must be one login id (or null)');
        cred = db.prepare('SELECT id, username FROM credentials WHERE id = ? AND app_id = ?').get(body.credentialId, a.id);
        if (!cred) throw new HttpError(404, 'That test login does not belong to this app');
      }
      const id = newId('run');
      db.prepare('INSERT INTO runs (id, app_id, progress, credential_id, credential_username) VALUES (?, ?, ?, ?, ?)')
        .run(id, a.id, 'Queued', cred?.id ?? null, cred?.username ?? null);
      queue.enqueue(id);
      res.status(202).json(serializeRun(getRun(id)));
    });

    r.get('/apps/:id/runs', (req, res) => {
      getApp(req.params.id);
      res.json(db.prepare('SELECT * FROM runs WHERE app_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 50').all(req.params.id).map(serializeRun));
    });

    r.get('/runs/:id', (req, res) => {
      const run = getRun(req.params.id);
      res.json({ ...serializeRun(run), bugs: bugsOf(run.id) });
    });

    // (Re)generate AI summaries, e.g. after Claude credentials were set up. Runs in the background.
    r.post('/runs/:id/ai', (req, res) => {
      const run = getRun(req.params.id);
      if (run.status !== 'completed') throw new HttpError(409, 'The run has not finished yet');
      if (!queue.aiEnabled) throw new HttpError(409, 'AI summaries are turned off on this server (BUGOFF_AI=false)');
      if (queue.enriching.has(run.id)) throw new HttpError(409, 'AI summaries are already being written');
      const cred = run.credential_id ? db.prepare('SELECT secret_enc FROM credentials WHERE id = ?').get(run.credential_id) : null;
      queue.enrich(run.id, { password: cred ? decrypt(cred.secret_enc) : null });
      res.status(202).json({ status: 'running' });
    });

    r.get('/runs/:id/report.md', (req, res) => {
      const run = serializeRun(getRun(req.params.id));
      if (run.status !== 'completed') throw new HttpError(409, 'Run has not completed yet');
      const a = serializeApp(getApp(run.appId));
      const base = `${req.protocol}://${req.get('host')}/artifacts`;
      res.type('text/markdown').attachment(`bugoff-${run.id}.md`).send(runToMarkdown({ app: a, run, bugs: bugsOf(run.id) }, { screenshotBase: base }));
    });

    r.get('/bugs/:id/issue', (req, res) => {
      const row = db.prepare('SELECT * FROM bugs WHERE id = ?').get(req.params.id);
      if (!row) throw new HttpError(404, 'Bug not found');
      const b = serializeBug(row);
      const base = `${req.protocol}://${req.get('host')}/artifacts`;
      res.json({ title: `[BugOff] ${b.title}`, body: bugToMarkdown(b, { screenshotBase: base }) + '\n\n_Reported by BugOff_' });
    });

    app.use('/api', r);
  };
}
