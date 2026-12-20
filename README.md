# BugOff

**Automated QA for web apps.** Register your staging app, prove you own the domain, add test logins (one at a time, e.g. one per role), pick which one to test as, and BugOff crawls the app on desktop, tablet and mobile, then produces a verified bug report with steps to reproduce and highlighted screenshots.

## The dashboard

Written for the people who own the site, not only its developers:

- **Your sites** lists each site with its latest verdict ("Not ready", "Almost ready", "Ready").
- **Setup** is a short numbered checklist: prove the site is yours, add test accounts if the site has sign-in, run the first test.
- **Run a test** asks one question, who BugOff should be: a test account, a visitor who isn't signed in, or everyone, compared side by side.
- **The report** opens with a verdict and groups problems by what they do to customers: *blocks customers* (critical and high), *hurts the experience* (medium) and *polish* (low). Each problem leads with a plain sentence, then what we saw, what should happen, steps to see it yourself, the video and screenshot, and a "Copy for your developer" button. Problems that didn't happen twice sit under "Worth a second look" and don't count toward the verdict.
- Works on a phone; light theme; keyboard focus is visible and motion respects reduced-motion settings.

## What it finds

| Category | Checks |
|---|---|
| Functional | HTTP 5xx / 4xx pages, broken links, uncaught JavaScript errors, failed API requests, broken images, failed login |
| Visual | Horizontal overflow / broken layout on desktop (1366), tablet (768) and mobile (375) |
| Performance | Pages slower than 5 s |
| Accessibility | Images without alt, unlabelled buttons/links, unlabelled form fields |

Every finding is **re-run in a fresh browser** before it is reported. Bugs that reproduce are *verified*; ones that don't go to *Needs review*.

**Video for every bug.** The re-run is recorded, so each bug comes with a short WebM clip of it being reproduced:
- Broken links are replayed by clicking the link on the page that contains it, with the link outlined first.
- The offending element (overflowing layout, broken image, unlabelled field…) is outlined and scrolled into view.
- A caption at the bottom names the bug being reproduced.
- A failed login keeps its recording of the attempt.

Clips are a few seconds and roughly 100 KB each. Bugs on the same page share one clip. Set `BUGOFF_RECORD_VIDEO=false` to turn recording off.

## Compare every login

"Run a test", then "Everyone, and compare", runs the same scan once per saved login, plus once as a visitor with no login (optional), one after another. When all of them finish, the comparison shows:

- each login's score and bug count, linking to its full report;
- **What's different**, in plain words: pages only some logins could open (and what the others got: a redirect to the login page, a 403, or no link to it), logins that could not sign in, and bugs only some logins hit;
- **What each login can open**: every page any login reached, with ✓ opened, ↪ redirected, ✖ error/denied or — not reached, per login;
- **Bugs by login**: every verified bug, matched across runs, and which logins hit it.

The demo site has a second role for trying this: `admin@demo.test` / `admin-pass` also sees an Admin page with its own bugs.

## AI summaries and fix hints

After a run, BugOff sends the verified bugs to Claude (`claude-opus-5-5`) in one request and adds to the report:

- an **overview** for product owners and the **three bugs to fix first**, with reasons;
- per bug, a **plain-language summary**, the **likely cause**, a **fix hint** (often with a CSS or code snippet), and a **confidence** level.

To make the hints specific, the scanner records extra evidence: JavaScript stack traces with the source lines around the throw (same-origin code only), the offending element's HTML tag, and its key layout styles. Screenshots are attached for visual bugs only.

The write-up shows in the report, the Markdown download and "Copy for your developer". It's labelled as AI-written; check it before acting.

**Setup:** run `ant auth login` (or set `ANTHROPIC_API_KEY`) where BugOff runs. Without credentials the run still completes and the report says AI summaries aren't set up. Once credentials are in place, restart BugOff and click "Try again" at the bottom of any finished report (`POST /api/runs/:id/ai`).

**Data:** bug details (URLs, errors, HTML snippets, screenshots of visual bugs) go to the Claude API. Test-login usernames and the run's password are replaced with `<test account>` before sending. Set `BUGOFF_AI=false` to turn the feature off, or `BUGOFF_AI_MODEL` to pick another model. Server-side refusal fallbacks are enabled.

## Rules that protect users

- **Domain verification is required** before any test run (file at `/.well-known/bugoff-verify.txt` or DNS TXT `bugoff-verify=<token>`), so BugOff can't be aimed at someone else's site.
- **Several test logins per app (up to 10), added one at a time.**
  - Each request adds exactly one `{ label?, username, password, loginUrl? }` object. Arrays, extra fields and usernames containing lists of IDs (commas, semicolons, spaces, new lines) are rejected with `400`. There is no bulk import.
  - The same username can't be saved twice for an app (case-insensitive, also enforced by a DB unique index). An 11th login returns `409`.
  - The dashboard blocks typing or pasting multiple IDs; each save adds one account to the list (Test accounts tab).
  - Each run uses one login, chosen in the "Run a test" dialog, or none for public pages only.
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
npm run demo-site                    # http://127.0.0.1:5050, logins qa@demo.test / demo-pass, admin@demo.test / admin-pass
```

Add a site with address `http://127.0.0.1:5050` (localhost is verified automatically in dev), add the test accounts under Test accounts with sign-in page `/login`, then click "Run a test".

> On Windows machines where Smart App Control blocks Playwright's bundled Chromium (`spawn UNKNOWN`), set `BUGOFF_BROWSER_CHANNEL=msedge`.

## API

| Method | Path | Description |
|---|---|---|
| `GET/POST` | `/api/apps` | List / create apps |
| `GET/DELETE` | `/api/apps/:id` | Get / delete an app |
| `POST` | `/api/apps/:id/verify` | Check domain ownership |
| `GET/POST` | `/api/apps/:id/credentials` | List the app's test logins / add one |
| `DELETE` | `/api/apps/:id/credentials/:credId` | Remove a test login |
| `GET/POST` | `/api/apps/:id/runs` | List / start runs. Body `{ credentialId }`: a login id, `null` for no login, omitted for the first login |
| `POST` | `/api/apps/:id/batches` | Run the same scan with every saved login. Body `{ includePublic }` (default `true`) adds a no-login run |
| `GET` | `/api/batches/:id` | Status of each run and, once all finish, the comparison |
| `GET` | `/api/runs/:id` | Run status, summary and bugs |
| `POST` | `/api/runs/:id/ai` | (Re)write the AI summaries for a finished run |
| `GET` | `/api/runs/:id/report.md` | Markdown report |
| `GET` | `/api/bugs/:id/issue` | Issue title and body for Jira / GitHub / Linear |

## Project layout

```
src/
  server.js            Express app and wiring
  config.js, db.js     Settings and SQLite schema (node:sqlite)
  crypto.js            AES-256-GCM credential encryption
  verify.js            Domain ownership checks
  routes/              apps, credential (one-at-a-time login rules), runs
  errors.js            HttpError
  runner/engine.js     Playwright scan: login, crawl, checks, re-verification
  runner/queue.js      In-process run queue
  report.js            Markdown export
  ai.js                Claude summaries and fix hints (structured output)
  compare.js           Compares the runs of a "compare every login" batch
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
- CI GitHub Action, Jira/Linear/GitHub push, Slack notifications
- Access probe: retry pages one login found with every other login, to catch pages a lower role can open by URL
- Saved user journeys, regression diff between runs, TOTP 2FA for test logins
- Redis-backed worker pool for parallel runs
