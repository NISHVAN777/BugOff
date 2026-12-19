import path from 'node:path';
import { Scan } from './engine.js';
import { decrypt, newId } from '../crypto.js';
import { config } from '../config.js';

/** Runs scans one at a time in-process. Swap for BullMQ/Redis workers when scaling out. */
export class RunQueue {
  constructor(db, { ScanClass = Scan } = {}) {
    this.db = db;
    this.ScanClass = ScanClass;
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
      db.prepare("UPDATE runs SET status = 'completed', progress = 'Done', summary = ?, finished_at = datetime('now') WHERE id = ?")
        .run(JSON.stringify(summary), runId);
    } catch (e) {
      console.error(`[run ${runId}]`, e);
      db.prepare("UPDATE runs SET status = 'failed', error = ?, finished_at = datetime('now') WHERE id = ?").run(e.message, runId);
    }
  }
}
