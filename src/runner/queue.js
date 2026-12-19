import path from 'node:path';
import { Scan } from './engine.js';
import { decrypt, newId } from '../crypto.js';
import { config } from '../config.js';
import { summarizeBugs, AiUnavailableError } from '../ai.js';

const setRunAi = (db, runId, ai) => db.prepare('UPDATE runs SET ai = ? WHERE id = ?').run(JSON.stringify(ai), runId);

/** Runs scans one at a time in-process. Swap for BullMQ/Redis workers when scaling out. */
export class RunQueue {
  constructor(db, { ScanClass = Scan, summarize = summarizeBugs, ai = config.ai } = {}) {
    this.db = db;
    this.ScanClass = ScanClass;
    this.summarize = summarize;
    this.aiEnabled = ai;
    this.enriching = new Set();
    this.pending = [];
    this.busy = false;
    // Runs interrupted by a restart can't resume.
    db.prepare("UPDATE runs SET status = 'failed', error = 'Interrupted by server restart', finished_at = datetime('now') WHERE status IN ('queued', 'running')").run();
  }

  enqueue(runId) { this.pending.push(runId); this.#next(); }

  async #next() {
    if (this.busy || !this.pending.length) return;
    this.busy = true;
    const runId = this.pending.shift();
    try { await this.#execute(runId); } finally { this.busy = false; this.#next(); }
  }

  async #execute(runId) {
    const { db } = this;
    const run = db.prepare('SELECT * FROM runs WHERE id = ?').get(runId);
    const appRow = db.prepare('SELECT * FROM apps WHERE id = ?').get(run.app_id);
    const cred = run.credential_id ? db.prepare('SELECT * FROM credentials WHERE id = ?').get(run.credential_id) : null;
    const setProgress = db.prepare('UPDATE runs SET progress = ? WHERE id = ?');
    db.prepare("UPDATE runs SET status = 'running', started_at = datetime('now') WHERE id = ?").run(runId);
    try {
      // credential_id is set to NULL if the login is deleted; credential_username remembers it was chosen.
      if (run.credential_username && !cred) throw new Error(`The test login "${run.credential_username}" was removed before the run started`);
      const scan = new this.ScanClass({
        app: { baseUrl: appRow.base_url, avoidPaths: JSON.parse(appRow.avoid_paths) },
        // Decrypted only here, in memory, for the duration of the run.
        credential: cred ? { username: cred.username, password: decrypt(cred.secret_enc), loginUrl: cred.login_url } : null,
        artifactsDir: path.join(config.artifactsDir, runId),
        maxPages: config.maxPages,
        recordVideo: config.recordVideo,
        onProgress: (msg) => setProgress.run(msg, runId),
      });
      const { bugs, summary } = await scan.run();
      const insert = db.prepare(`INSERT INTO bugs (id, run_id, fingerprint, category, severity, title, page_url, viewport, steps, expected, actual, evidence, screenshot, video, verified)
                                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      for (const b of bugs) {
        insert.run(newId('bug'), runId, b.fingerprint, b.category, b.severity, b.title, b.pageUrl, b.viewport || null,
          JSON.stringify(b.steps), b.expected ?? null, b.actual ?? null, JSON.stringify(b.evidence ?? {}),
          b.screenshot ? `${runId}/${b.screenshot}` : null, b.video ? `${runId}/${b.video}` : null, b.verified ? 1 : 0);
      }
      db.prepare('UPDATE runs SET summary = ? WHERE id = ?').run(JSON.stringify(summary), runId);
      if (this.aiEnabled) {
        setProgress.run('Writing bug summaries and fix hints with Claude', runId);
        await this.enrich(runId, { password: cred ? decrypt(cred.secret_enc) : null });
      }
      db.prepare("UPDATE runs SET status = 'completed', progress = 'Done', finished_at = datetime('now') WHERE id = ?").run(runId);
    } catch (e) {
      console.error(`[run ${runId}]`, e);
      db.prepare("UPDATE runs SET status = 'failed', error = ?, finished_at = datetime('now') WHERE id = ?").run(e.message, runId);
    }
  }

  /**
   * Adds AI summaries and fix hints to a run's verified bugs. Never throws: a failure is recorded
   * on the run (ai.status = unavailable | failed) and the report stays usable without it.
   */
  async enrich(runId, { password = null } = {}) {
    const { db } = this;
    if (this.enriching.has(runId)) return null;
    this.enriching.add(runId);
    try {
      const run = db.prepare('SELECT * FROM runs WHERE id = ?').get(runId);
      const appRow = db.prepare('SELECT * FROM apps WHERE id = ?').get(run.app_id);
      const bugs = db.prepare('SELECT * FROM bugs WHERE run_id = ? AND verified = 1').all(runId).map((b) => ({
        id: b.id, title: b.title, severity: b.severity, category: b.category, pageUrl: b.page_url, viewport: b.viewport,
        steps: JSON.parse(b.steps), expected: b.expected, actual: b.actual, evidence: JSON.parse(b.evidence), screenshot: b.screenshot,
      }));
      // Every saved username for this app, and the run's password, are redacted before anything is sent.
      const usernames = db.prepare('SELECT username FROM credentials WHERE app_id = ?').all(run.app_id).map((c) => c.username);
      const secrets = [...usernames, run.credential_username, password].filter(Boolean);
      setRunAi(db, runId, { status: 'running' });
      try {
        const res = await this.summarize({
          app: { name: appRow.name, baseUrl: appRow.base_url, description: appRow.description },
          bugs, secrets, artifactsDir: config.artifactsDir, model: config.aiModel,
        });
        const save = db.prepare('UPDATE bugs SET ai = ? WHERE id = ?');
        for (const [bugId, insight] of res.insights) save.run(JSON.stringify(insight), bugId);
        const ai = {
          status: bugs.length ? 'done' : 'empty', model: res.model, overview: res.overview,
          priorities: res.priorities.map((p) => ({ bugId: p.bugKey, reason: p.reason })), generatedAt: new Date().toISOString(),
        };
        setRunAi(db, runId, ai);
        return ai;
      } catch (e) {
        const ai = { status: e instanceof AiUnavailableError ? 'unavailable' : 'failed', message: e.message };
        if (ai.status === 'failed') console.error(`[run ${runId}] AI summaries failed:`, e);
        setRunAi(db, runId, ai);
        return ai;
      }
    } finally {
      this.enriching.delete(runId);
    }
  }
}
