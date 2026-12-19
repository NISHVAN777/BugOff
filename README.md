# BugOff

**Automated QA for web apps.** Register your staging app, prove you own the domain, add **one** test login, and BugOff crawls the app on desktop, tablet and mobile, then produces a verified bug report with steps to reproduce and highlighted screenshots.

## What it finds

| Category | Checks |
|---|---|
| Functional | HTTP 5xx / 4xx pages, broken links, uncaught JavaScript errors, failed API requests, broken images, failed login |
| Visual | Horizontal overflow / broken layout on desktop (1366), tablet (768) and mobile (375) |
| Performance | Pages slower than 5 s |
| Accessibility | Images without alt, unlabelled buttons/links, unlabelled form fields |

Every finding is **re-run in a fresh browser** before it is reported. Bugs that reproduce are *verified*; ones that don't go to *Needs review*.

## Rules that protect users

- **Domain verification is required** before any test run (file at `/.well-known/bugoff-verify.txt` or DNS TXT `bugoff-verify=<token>`), so BugOff can't be aimed at someone else's site.
- **One test credential per app, added one at a time.**
  - The API accepts a single `{ username, password, loginUrl? }` object. Arrays, extra fields and usernames containing lists of IDs (commas, semicolons, spaces, new lines) are rejected.
  - A second credential returns `409`. Remove the existing one to replace it.
  - The database enforces it too: `credentials.app_id` is the primary key.
  - The dashboard blocks typing or pasting multiple IDs and hides the form once a login is saved.
- Passwords are encrypted with AES-256-GCM, never returned by the API, and decrypted only in memory during a run.
- The crawler stays on the app's origin, skips `logout`/`delete`-style links and any "paths to avoid", and never submits forms other than the login.

## Quick start

```bash
npm install
npx playwright install chromium      # or set BUGOFF_BROWSER_CHANNEL=msedge / chrome
cp .env.example .env                 # set BUGOFF_SECRET_KEY for anything beyond local dev
npm start                            # http://127.0.0.1:4000
```

Try it against the bundled demo site, which has planted bugs:

```bash
npm run demo-site                    # http://127.0.0.1:5050, login qa@demo.test / demo-pass
```

Add an app with base URL `http://127.0.0.1:5050`, verify it (localhost is auto-verified in dev), add the test login with login page `/login`, and start a run.

> On Windows machines where Smart App Control blocks Playwright's bundled Chromium (`spawn UNKNOWN`), set `BUGOFF_BROWSER_CHANNEL=msedge`.

## API

| Method | Path | Description |
|---|---|---|
| `GET/POST` | `/api/apps` | List / create apps |
| `GET/DELETE` | `/api/apps/:id` | Get / delete an app |
| `POST` | `/api/apps/:id/verify` | Check domain ownership |
| `GET/POST/DELETE` | `/api/apps/:id/credential` | The app's single test login |
| `GET/POST` | `/api/apps/:id/runs` | List / start runs |
| `GET` | `/api/runs/:id` | Run status, summary and bugs |
| `GET` | `/api/runs/:id/report.md` | Markdown report |
| `GET` | `/api/bugs/:id/issue` | Issue title and body for Jira / GitHub / Linear |

## Project layout

```
src/
  server.js            Express app and wiring
  config.js, db.js     Settings and SQLite schema (node:sqlite)
  crypto.js            AES-256-GCM credential encryption
  verify.js            Domain ownership checks
  routes/              apps, credential (single-login rules), runs
  runner/engine.js     Playwright scan: login, crawl, checks, re-verification
  runner/queue.js      In-process run queue
  report.js            Markdown export
public/                Dashboard (vanilla JS, no build step)
examples/demo-site/    Target app with known bugs
test/                  node:test suites
```

## Development

```bash
npm test
```

Branching: see [docs/BRANCHING.md](docs/BRANCHING.md) (`main` ← `develop` ← `feature/*`).

## Roadmap

- User accounts and teams (the server binds to 127.0.0.1 until then)
- AI-written bug summaries and fix hints
- Video recording per bug, CI GitHub Action, Jira/Linear/GitHub push, Slack notifications
- Saved user journeys, regression diff between runs, TOTP 2FA for test logins
- Redis-backed worker pool for parallel runs
