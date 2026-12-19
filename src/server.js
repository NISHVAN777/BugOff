import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config, ROOT } from './config.js';
import { openDb } from './db.js';
import { appsRouter, HttpError } from './routes/apps.js';
import { credentialRouter } from './routes/credential.js';
import { runsRoutes } from './routes/runs.js';
import { RunQueue } from './runner/queue.js';

export function createServer({ db = openDb(), extraRoutes = [] } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer' });
    next();
  });

  // Credential route is mounted first with its own tiny JSON limit.
  app.use('/api/apps/:id/credentials', credentialRouter(db));
  app.use(express.json({ limit: '64kb' }));
  app.use('/api/apps', appsRouter(db));
  for (const mount of extraRoutes) mount(app, db);

  app.use('/artifacts', express.static(config.artifactsDir, { fallthrough: false }));
  app.use(express.static(path.join(ROOT, 'public')));

  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Not found')));
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Payload too large. Send one credential at a time.' });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON body' });
    const status = err.status || 500;
    if (status >= 500) console.error(err);
    res.status(status).json({ error: status >= 500 ? 'Internal server error' : err.message });
  });
  return app;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const db = openDb();
  createServer({ db, extraRoutes: [runsRoutes(new RunQueue(db))] }).listen(config.port, config.host, () => {
    console.log(`BugOff running at http://${config.host}:${config.port}`);
  });
}
