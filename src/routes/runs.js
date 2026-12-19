import express from 'express';
import { newId } from '../crypto.js';
import { HttpError, serializeApp } from './apps.js';
import { runToMarkdown, bugToMarkdown } from '../report.js';

const serializeRun = (r) => ({
  id: r.id, appId: r.app_id, status: r.status, progress: r.progress, error: r.error,
  summary: r.summary ? JSON.parse(r.summary) : null,
  createdAt: r.created_at, startedAt: r.started_at, finishedAt: r.finished_at,
});
const serializeBug = (b) => ({
  id: b.id, fingerprint: b.fingerprint, category: b.category, severity: b.severity, title: b.title,
  pageUrl: b.page_url, viewport: b.viewport, steps: JSON.parse(b.steps), expected: b.expected, actual: b.actual,
  evidence: JSON.parse(b.evidence), screenshot: b.screenshot, verified: Boolean(b.verified),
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
      const id = newId('run');
      db.prepare('INSERT INTO runs (id, app_id, progress) VALUES (?, ?, ?)').run(id, a.id, 'Queued');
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

    r.get('/runs/:id/report.md', (req, res) => {
      const run = serializeRun(getRun(req.params.id));
      if (run.status !== 'completed') throw new HttpError(409, 'Run has not completed yet');
      const a = serializeApp(getApp(run.appId), null);
      const base = `${req.protocol}://${req.get('host')}/artifacts`;
      res.type('text/markdown').attachment(`bugoff-${run.id}.md`).send(runToMarkdown({ app: a, run, bugs: bugsOf(run.id) }, { screenshotBase: base }));
    });

    r.get('/bugs/:id/issue', (req, res) => {
      const row = db.prepare('SELECT * FROM bugs WHERE id = ?').get(req.params.id);
      if (!row) throw new HttpError(404, 'Bug not found');
      const b = serializeBug(row);
      res.json({ title: `[BugOff] ${b.title}`, body: bugToMarkdown(b) + '\n\n_Reported by BugOff_' });
    });

    app.use('/api', r);
  };
}
