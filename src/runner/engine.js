import { chromium } from 'playwright';
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';

export const VIEWPORTS = {
  desktop: { width: 1366, height: 768 },
  tablet: { width: 768, height: 1024 },
  mobile: { width: 375, height: 812 },
};

const SEVERITY_ORDER = ['critical', 'high', 'medium', 'low'];
const SKIP_LINK = /(log-?out|sign-?out|delete|remove|destroy|unsubscribe)/i;
const SKIP_EXT = /\.(pdf|zip|png|jpe?g|gif|svg|webp|mp4|mp3|docx?|xlsx?|csv)$/i;
const NAV_TIMEOUT = 20_000;

const fingerprint = (...parts) => crypto.createHash('sha1').update(parts.join('|')).digest('hex').slice(0, 16);
const vpLabel = (name) => `${name} (${VIEWPORTS[name].width}×${VIEWPORTS[name].height})`;
const pathOf = (u) => { const x = new URL(u); return x.pathname + x.search; };

/** In-page DOM checks. Runs inside the browser. */
function domChecks() {
  const out = [];
  const describe = (el) => {
    const id = el.id ? `#${el.id}` : '';
    const cls = typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.') : '';
    return `${el.tagName.toLowerCase()}${id}${cls}`;
  };
  const mark = (el) => { el.setAttribute('data-bugoff-flag', String(out.length)); return out.length; };
  // Opening tag of the element, for context (no children, capped).
  const snippet = (el) => el.outerHTML.replace(/>[\s\S]*$/, '>').replace(/ data-bugoff-[a-z]+="[^"]*"/g, '').slice(0, 240);
  const layout = (el) => {
    const cs = getComputedStyle(el);
    return { width: cs.width, minWidth: cs.minWidth, maxWidth: cs.maxWidth, display: cs.display, flexWrap: cs.flexWrap,
      gridTemplateColumns: cs.gridTemplateColumns === 'none' ? undefined : cs.gridTemplateColumns, inlineStyle: el.getAttribute('style') || undefined };
  };

  for (const img of document.images) {
    if (img.complete && img.naturalWidth === 0 && img.getAttribute('src')) {
      out.push({ flag: mark(img), kind: 'broken-image', selector: describe(img), detail: img.currentSrc || img.src, snippet: snippet(img) });
    }
  }
  const doc = document.documentElement;
  if (doc.scrollWidth > doc.clientWidth + 2) {
    const vw = doc.clientWidth;
    const culprit = [...document.body.querySelectorAll('*')].find((el) => {
      const r = el.getBoundingClientRect();
      return r.right > vw + 2 && r.width > 0 && getComputedStyle(el).position !== 'fixed';
    });
    out.push({ flag: culprit ? mark(culprit) : null, kind: 'overflow', selector: culprit ? describe(culprit) : 'body', detail: `Page is ${doc.scrollWidth}px wide in a ${vw}px viewport`,
      snippet: culprit ? snippet(culprit) : undefined, styles: culprit ? layout(culprit) : undefined });
  }
  for (const img of document.querySelectorAll('img:not([alt])')) {
    out.push({ flag: mark(img), kind: 'a11y-alt', selector: describe(img), detail: img.getAttribute('src') || '', snippet: snippet(img) });
  }
  for (const el of document.querySelectorAll('button, a[href]')) {
    const name = (el.innerText || el.getAttribute('aria-label') || el.getAttribute('title') || el.querySelector('img[alt]')?.alt || '').trim();
    if (!name && el.offsetParent !== null) { out.push({ flag: mark(el), kind: 'a11y-name', selector: describe(el), detail: el.outerHTML.slice(0, 120) }); }
  }
  for (const el of document.querySelectorAll('input:not([type=hidden]):not([type=submit]):not([type=button]), select, textarea')) {
    const labelled = el.labels?.length || el.getAttribute('aria-label') || el.getAttribute('aria-labelledby') || el.getAttribute('title');
    if (!labelled && el.offsetParent !== null) { out.push({ flag: mark(el), kind: 'a11y-label', selector: describe(el), detail: el.outerHTML.slice(0, 120) }); }
  }
  if (!document.title.trim()) out.push({ kind: 'no-title', selector: 'head > title', detail: '' });
  const links = [...document.querySelectorAll('a[href]')].map((a) => a.href);
  return { issues: out, links };
}

const DOM_RULES = {
  'broken-image': { category: 'Functional', severity: 'medium', title: (i) => `Broken image: ${i.detail.split('/').pop() || i.detail}`, expected: 'The image loads.', actual: (i) => `Image failed to load (${i.detail}).` },
  overflow: { category: 'Visual', severity: 'medium', title: (i, vp) => `Horizontal scroll / layout overflow on ${vp}`, expected: 'Content fits the screen width without sideways scrolling.', actual: (i) => `${i.detail}. Widest element: ${i.selector}.` },
  'a11y-alt': { category: 'Accessibility', severity: 'low', title: () => 'Image without alt text', expected: 'Every image has an alt attribute (empty for decorative images).', actual: (i) => `${i.selector} has no alt attribute.` },
  'a11y-name': { category: 'Accessibility', severity: 'low', title: () => 'Button or link without an accessible name', expected: 'Screen readers can announce what the control does.', actual: (i) => `Control has no text or aria-label: ${i.detail}` },
  'a11y-label': { category: 'Accessibility', severity: 'low', title: () => 'Form field without a label', expected: 'Each form field has a <label> or aria-label.', actual: (i) => `Unlabelled field: ${i.detail}` },
  'no-title': { category: 'SEO', severity: 'low', title: () => 'Page has no <title>', expected: 'Each page has a descriptive title.', actual: () => 'The <title> element is empty or missing.' },
};

export class Scan {
  constructor({ app, credential, artifactsDir, maxPages = 25, recordVideo = true, onProgress = () => {} }) {
    this.recordVideo = recordVideo;
    this.app = app;
    this.credential = credential; // { username, password, loginUrl } | null
    this.base = new URL(app.baseUrl);
    this.avoid = app.avoidPaths || [];
    this.maxPages = maxPages;
    this.dir = artifactsDir;
    this.onProgress = onProgress;
    this.findings = new Map();
    this.pages = [];
    this.loginState = null;
    fs.mkdirSync(this.dir, { recursive: true });
  }

  progress(msg) { this.onProgress(msg); }

  inScope(u) {
    let x; try { x = new URL(u); } catch { return false; }
    if (x.origin !== this.base.origin) return false;
    if (!x.pathname.startsWith(this.base.pathname)) return false;
    if (SKIP_EXT.test(x.pathname) || SKIP_LINK.test(x.pathname)) return false;
    return !this.avoid.some((p) => x.pathname.startsWith(p));
  }

  add(f) {
    const fp = fingerprint(f.category, f.kind, f.title, f.pagePath ?? pathOf(f.pageUrl), f.viewport ?? '');
    if (this.findings.has(fp)) return;
    this.findings.set(fp, { fingerprint: fp, verified: false, evidence: {}, ...f });
  }

  steps(url, viewport, extra) {
    const s = [`Open a ${vpLabel(viewport)} browser window.`];
    if (this.credential) s.push(`Log in as "${this.credential.username}" using the saved test credential.`);
    s.push(`Go to ${url}`);
    return s.concat(extra);
  }

  async newContext(browser, viewport, { video = false } = {}) {
    return browser.newContext({
      viewport: VIEWPORTS[viewport],
      recordVideo: video && this.recordVideo ? { dir: this.dir, size: VIEWPORTS[viewport] } : undefined,
      storageState: this.loginState ?? undefined,
      ignoreHTTPSErrors: true,
      userAgent: `BugOffBot/0.1 (+verified owner scan) ${viewport}`,
    });
  }

  async run() {
    // BUGOFF_BROWSER_CHANNEL=msedge|chrome uses an installed browser instead of Playwright's bundled Chromium.
    const channel = process.env.BUGOFF_BROWSER_CHANNEL || undefined;
    const browser = await chromium.launch({ channel });
    try {
      if (this.credential) await this.login(browser);
      await this.crawl(browser, 'desktop');
      for (const vp of ['tablet', 'mobile']) await this.layoutPass(browser, vp);
      await this.confirm(browser);
    } finally {
      await browser.close();
    }
    return this.result();
  }

  async login(browser) {
    this.progress('Logging in with the test credential');
    const ctx = await this.newContext(browser, 'desktop', { video: true });
    const page = await ctx.newPage();
    const target = this.credential.loginUrl || this.base.href;
    let failed = true;
    try {
      await page.goto(target, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT });
      const pwd = page.locator('input[type=password]:visible').first();
      if (!(await pwd.count())) {
        this.addLoginFailure(target, 'No password field was found on the login page.', page);
        return;
      }
      const userField = page.locator(
        'input[type=email]:visible, input[autocomplete=username]:visible, input[name*=user i]:visible, input[name*=email i]:visible, input[name*=login i]:visible, input[type=text]:visible',
      ).first();
      await userField.fill(this.credential.username);
      await pwd.fill(this.credential.password);
      await Promise.all([
        page.waitForLoadState('networkidle', { timeout: NAV_TIMEOUT }).catch(() => {}),
        pwd.press('Enter'),
      ]);
      await page.waitForTimeout(800);
      const stillOnLogin = await page.locator('input[type=password]:visible').count();
      if (stillOnLogin) {
        const shot = await this.screenshot(page, 'login-failed');
        this.add({
          kind: 'login', category: 'Functional', severity: 'critical',
          title: `Login failed for test account "${this.credential.username}"`,
          pageUrl: page.url(), viewport: 'desktop',
          steps: [`Open ${target}`, `Enter username "${this.credential.username}" and the saved password`, 'Submit the form'],
          expected: 'The user is signed in and leaves the login page.',
          actual: 'The login form is still shown after submitting. Check the credential, or whether a CAPTCHA or 2FA blocks automated login.',
          screenshot: shot, verified: true,
        });
        return;
      }
      this.loginState = await ctx.storageState();
      failed = false;
      this.progress(`Logged in, landed on ${pathOf(page.url())}`);
    } catch (e) {
      this.addLoginFailure(target, e.message, page);
    } finally {
      // Keep the recording only when the login failed: it is the evidence for that bug.
      const video = await this.finishVideo(ctx, page, failed);
      const bug = [...this.findings.values()].find((f) => f.kind === 'login');
      if (bug && video) bug.video = video;
    }
  }

  addLoginFailure(target, reason) {
    this.add({
      kind: 'login', category: 'Functional', severity: 'critical', title: 'Login page could not be used',
      pageUrl: target, viewport: 'desktop', steps: [`Open ${target}`], expected: 'A login form with a password field.',
      actual: reason, verified: true,
    });
  }

  /** Visits one page and records everything that went wrong. */
  async visit(ctx, url, viewport, { collectLinks = false, domOnly = false, via = null } = {}) {
    const page = await ctx.newPage();
    const consoleErrors = [];
    const pageErrors = [];
    const badResponses = [];
    page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
    const stacks = {};
    page.on('pageerror', (e) => { pageErrors.push(e.message); stacks[e.message] ??= e.stack; });
    page.on('response', (r) => {
      if (r.status() >= 400 && r.request().resourceType() !== 'document') badResponses.push({ url: r.url(), status: r.status(), method: r.request().method() });
    });
    page.on('requestfailed', (r) => {
      const failure = r.failure()?.errorText || 'failed';
      if (!/ERR_ABORTED/.test(failure)) badResponses.push({ url: r.url(), status: failure, method: r.method() });
    });

    let status = null;
    let error = null;
    let html = null;
    const started = Date.now();
    try {
      const resp = (via && (await this.clickThrough(page, via, url))) || (await page.goto(url, { waitUntil: 'load', timeout: NAV_TIMEOUT }));
      status = resp?.status() ?? null;
      // Keep the document source so JS errors can be shown with the lines that threw.
      if (resp && status < 400) html = await resp.text().then((t) => (t.length <= 500_000 ? t : null)).catch(() => null);
      await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
    } catch (e) { error = e.message.split('\n')[0]; }
    const loadMs = Date.now() - started;

    let dom = { issues: [], links: [] };
    // Skip DOM checks on error pages: the HTTP error is the bug, the error page's markup is not.
    if (!error && !(status >= 400)) dom = await page.evaluate(domChecks).catch(() => dom);
    return { page, status, error, loadMs, consoleErrors, pageErrors, stacks, html, badResponses, dom, collectLinks, domOnly };
  }

  async crawl(browser, viewport) {
    const ctx = await this.newContext(browser, viewport);
    const queue = [{ url: this.base.href, from: null }];
    const seen = new Set([this.norm(this.base.href)]);
    while (queue.length && this.pages.length < this.maxPages) {
      const { url, from } = queue.shift();
      this.progress(`Testing page ${this.pages.length + 1}/${this.maxPages}: ${pathOf(url)}`);
      const v = await this.visit(ctx, url, viewport);
      const finalUrl = v.page.url();
      this.pages.push({ url, finalUrl, status: v.status, loadMs: v.loadMs });
      await this.record(v, url, from, viewport);
      for (const link of v.dom.links) {
        const n = this.norm(link);
        if (this.inScope(link) && !seen.has(n)) { seen.add(n); queue.push({ url: n, from: url }); }
      }
      await v.page.close();
    }
    await ctx.close();
  }

  async layoutPass(browser, viewport) {
    const ctx = await this.newContext(browser, viewport);
    const pages = this.pages.filter((p) => p.status && p.status < 400).slice(0, 10);
    for (const p of pages) {
      this.progress(`Checking ${viewport} layout: ${pathOf(p.url)}`);
      const v = await this.visit(ctx, p.url, viewport);
      for (const issue of v.dom.issues.filter((i) => i.kind === 'overflow')) {
        await this.addDomIssue(v.page, issue, p.url, viewport);
      }
      await v.page.close();
    }
    await ctx.close();
  }

  async record(v, url, from, viewport) {
    const { page } = v;
    if (v.error) {
      this.add({
        kind: 'nav-error', category: 'Functional', severity: 'high', title: `Page failed to load: ${pathOf(url)}`,
        pageUrl: url, viewport, steps: this.steps(url, viewport, []), expected: 'The page loads.', actual: v.error,
        evidence: { linkedFrom: from },
      });
      return;
    }
    if (v.status >= 400) {
      const server = v.status >= 500;
      this.add({
        kind: 'http', category: 'Functional', severity: server ? 'critical' : 'high',
        title: server ? `Server error ${v.status} on ${pathOf(url)}` : `Broken link: ${pathOf(url)} returns ${v.status}`,
        pageUrl: url, viewport,
        steps: from ? this.steps(from, viewport, [`Click the link to ${pathOf(url)}`]) : this.steps(url, viewport, []),
        expected: 'The page responds with 200 OK.', actual: `HTTP ${v.status}.`,
        evidence: { linkedFrom: from, status: v.status }, screenshot: await this.screenshot(page, 'http'),
      });
    }
    for (const msg of new Set(v.pageErrors)) {
      this.add({
        kind: 'js-exception', category: 'Functional', severity: 'high', title: `Uncaught JavaScript error: ${msg.slice(0, 80)}`,
        pageUrl: url, viewport, steps: this.steps(url, viewport, ['Open the browser developer console']),
        expected: 'No uncaught errors.', actual: msg,
        evidence: { error: msg, stack: v.stacks[msg]?.slice(0, 1500), source: await this.sourceContext(v.stacks[msg], url, v.html, page) },
        screenshot: await this.screenshot(page, 'js'),
      });
    }
    for (const msg of new Set(v.consoleErrors)) {
      if (v.pageErrors.some((e) => msg.includes(e))) continue;
      if (/Failed to load resource/.test(msg)) continue; // already reported by the HTTP / network / broken-image checks
      this.add({
        kind: 'console', category: 'Functional', severity: 'medium', title: `Console error: ${msg.slice(0, 80)}`,
        pageUrl: url, viewport, steps: this.steps(url, viewport, ['Open the browser developer console']),
        expected: 'No errors in the console.', actual: msg, evidence: { console: msg },
      });
    }
    for (const r of v.badResponses) {
      if (r.url.match(/\.(png|jpe?g|gif|webp|svg)(\?|$)/i)) continue; // covered by broken-image check
      const server = typeof r.status === 'number' && r.status >= 500;
      this.add({
        kind: 'network', category: 'Functional', severity: server ? 'high' : 'medium',
        title: `Request failed (${r.status}): ${r.method} ${pathOfSafe(r.url)}`,
        pageUrl: url, viewport, steps: this.steps(url, viewport, ['Open the Network tab of the developer tools']),
        expected: 'All requests made by the page succeed.', actual: `${r.method} ${r.url} → ${r.status}`, evidence: { request: r },
      });
    }
    if (v.loadMs > 5000) {
      this.add({
        kind: 'slow', category: 'Performance', severity: 'medium', title: `Slow page: ${pathOf(url)} took ${(v.loadMs / 1000).toFixed(1)}s`,
        pageUrl: url, viewport, steps: this.steps(url, viewport, []), expected: 'The page loads in under 3 seconds.',
        actual: `Load took ${v.loadMs} ms.`, evidence: { loadMs: v.loadMs },
      });
    }
    for (const issue of v.dom.issues) await this.addDomIssue(page, issue, url, viewport);
  }

  async addDomIssue(page, issue, url, viewport) {
    const rule = DOM_RULES[issue.kind];
    if (!rule) return;
    const vp = vpLabel(viewport);
    const title = rule.title(issue, vp);
    const fp = fingerprint(rule.category, issue.kind, title, pathOf(url), issue.kind === 'overflow' ? viewport : '');
    if (this.findings.has(fp)) return;
    this.add({
      kind: issue.kind, category: rule.category, severity: rule.severity, title,
      pageUrl: url, viewport: issue.kind === 'overflow' ? viewport : '',
      steps: this.steps(url, viewport, [`Look at ${issue.selector}`]),
      expected: rule.expected, actual: rule.actual(issue), evidence: { selector: issue.selector, detail: issue.detail, snippet: issue.snippet, styles: issue.styles },
      screenshot: rule.severity !== 'low' ? await this.screenshot(page, issue.kind, issue) : null,
    });
  }

  /**
   * The lines around where a JS error was thrown (top two stack frames), for same-origin
   * code only: the inline page source, or a same-origin script fetched in the page's context.
   */
  async sourceContext(stack, pageUrl, html, page) {
    if (!stack) return undefined;
    const frames = [...stack.matchAll(/(https?:\/\/[^\s)]+?):(\d+):(\d+)/g)].slice(0, 2);
    const out = [];
    for (const [, file, line] of frames) {
      if (new URL(file).origin !== this.base.origin) continue; // never fetch third-party code
      let text = null;
      if (this.norm(file) === this.norm(pageUrl)) text = html;
      else text = await page.evaluate((u) => fetch(u).then((r) => (r.ok ? r.text() : null)).catch(() => null), file).catch(() => null);
      if (!text || text.length > 2_000_000) continue;
      const lines = text.split(/\r?\n/);
      const n = Number(line);
      const from = Math.max(1, n - 4), to = Math.min(lines.length, n + 4);
      const excerpt = lines.slice(from - 1, to).map((l, i) => `${String(from + i).padStart(5)}${from + i === n ? ' >' : '  '} ${l.slice(0, 200)}`).join('\n');
      out.push(`${pathOfSafe(file)}:${n}\n${excerpt}`);
    }
    return out.length ? out.join('\n\n').slice(0, 2500) : undefined;
  }

  async screenshot(page, label, issue) {
    try {
      if (issue) {
        await page.evaluate((flag) => {
          const el = flag == null ? null : document.querySelector(`[data-bugoff-flag="${flag}"]`);
          document.querySelectorAll('[data-bugoff-outline]').forEach((e) => { e.style.outline = ''; e.removeAttribute('data-bugoff-outline'); });
          if (el) { el.style.outline = '3px solid #ff2d55'; el.style.outlineOffset = '2px'; el.setAttribute('data-bugoff-outline', ''); el.scrollIntoView({ block: 'center' }); }
        }, issue.flag);
      }
      const file = `${label}-${crypto.randomBytes(5).toString('hex')}.png`;
      await page.screenshot({ path: path.join(this.dir, file), fullPage: false });
      return file;
    } catch { return null; }
  }

  /**
   * Opens `from`, then clicks the link that points to `to`, like a user would.
   * Returns the final (non-redirect) document response, or null if the link wasn't found.
   */
  async clickThrough(page, from, to) {
    try {
      await page.goto(from, { waitUntil: 'load', timeout: NAV_TIMEOUT });
      const found = await page.evaluate((href) => {
        const a = [...document.querySelectorAll('a[href]')].find((x) => x.href.split('#')[0] === href);
        if (!a) return false;
        a.setAttribute('data-bugoff-target', '');
        a.style.outline = '3px solid #ff2d55';
        a.scrollIntoView({ block: 'center' });
        return true;
      }, to);
      if (!found) return null;
      await page.waitForTimeout(900); // let the viewer see which link is about to be clicked
      const [resp] = await Promise.all([
        page.waitForResponse((r) => r.request().isNavigationRequest() && r.frame() === page.mainFrame()
          && !(r.status() >= 300 && r.status() < 400), { timeout: NAV_TIMEOUT }),
        page.locator('[data-bugoff-target]').first().click(),
      ]);
      await page.waitForLoadState('load', { timeout: NAV_TIMEOUT }).catch(() => {});
      return resp;
    } catch { return null; }
  }

  /** Closes a recorded context and returns the clip's file name (or null), deleting it if not kept. */
  async finishVideo(ctx, page, keep) {
    await ctx.close();
    const video = page.video();
    if (!video) return null;
    try {
      const src = await video.path();
      if (!keep) { fs.rmSync(src, { force: true }); return null; }
      const file = `video-${crypto.randomBytes(5).toString('hex')}.webm`;
      fs.renameSync(src, path.join(this.dir, file));
      return file;
    } catch { return null; }
  }

  /** Shows what is being reproduced in the recording: outlines the element and adds a caption. */
  async narrate(page, findings, issues) {
    await page.evaluate((titles) => {
      const bar = document.createElement('div');
      bar.textContent = `BugOff · reproducing: ${titles.join(' · ')}`;
      bar.style.cssText = 'position:fixed;left:8px;right:8px;bottom:8px;z-index:2147483647;pointer-events:none;'
        + 'background:rgba(14,15,18,.88);color:#fff;font:600 13px/1.4 system-ui,sans-serif;padding:8px 12px;border-radius:8px;'
        + 'border-left:4px solid #ff4f2b;white-space:nowrap;overflow:hidden;text-overflow:ellipsis';
      document.body?.appendChild(bar);
    }, findings.map((f) => f.title)).catch(() => {});
    await page.waitForTimeout(1200);
    for (const f of findings) {
      const issue = issues.find((i) => i.kind === f.kind && i.selector === f.evidence.selector);
      if (issue?.flag == null) continue;
      await page.evaluate((flag) => {
        const el = document.querySelector(`[data-bugoff-flag="${flag}"]`);
        if (el) { el.style.outline = '3px solid #ff2d55'; el.style.outlineOffset = '2px'; el.scrollIntoView({ block: 'center', inline: 'nearest' }); }
      }, issue.flag).catch(() => {});
      await page.waitForTimeout(1300);
    }
  }

  /**
   * Re-checks each finding in a fresh, recorded browser context. Only reproducible bugs are
   * marked verified, and each bug gets the clip of the re-run that reproduced it.
   */
  async confirm(browser) {
    const toCheck = [...this.findings.values()].filter((f) => !f.verified);
    const byPage = new Map();
    for (const f of toCheck) {
      const key = `${f.viewport || 'desktop'}|${f.pageUrl}`;
      if (!byPage.has(key)) byPage.set(key, []);
      byPage.get(key).push(f);
    }
    this.progress(`Re-running ${byPage.size} page(s) to confirm ${toCheck.length} finding(s)`);
    let n = 0;
    for (const [key, findings] of byPage) {
      const [viewport, url] = [key.slice(0, key.indexOf('|')), key.slice(key.indexOf('|') + 1)];
      this.progress(`Re-running and recording ${++n}/${byPage.size}: ${pathOf(url)} (${viewport})`);
      // A fresh context per page, so each clip shows exactly one reproduction.
      const ctx = await this.newContext(browser, viewport, { video: true });
      // Broken links are replayed by clicking them on the page that links to them.
      const via = findings.find((f) => f.kind === 'http' && f.evidence.linkedFrom)?.evidence.linkedFrom ?? null;
      const v = await this.visit(ctx, url, viewport, { via });
      const domKinds = new Set(v.dom.issues.map((i) => `${i.kind}|${i.selector}`));
      for (const f of findings) {
        f.verified = Boolean(
          (f.kind === 'nav-error' && v.error) ||
          (f.kind === 'http' && v.status === f.evidence.status) ||
          (f.kind === 'js-exception' && v.pageErrors.includes(f.evidence.error)) ||
          (f.kind === 'console' && v.consoleErrors.includes(f.evidence.console)) ||
          (f.kind === 'network' && v.badResponses.some((r) => r.url === f.evidence.request.url)) ||
          (f.kind === 'slow' && v.loadMs > 3000) ||
          (DOM_RULES[f.kind] && domKinds.has(`${f.kind}|${f.evidence.selector}`)),
        );
      }
      await this.narrate(v.page, findings, v.dom.issues);
      const video = await this.finishVideo(ctx, v.page, true);
      if (video) for (const f of findings) f.video = video;
    }
  }

  norm(u) { const x = new URL(u); x.hash = ''; return x.href; }

  result() {
    const bugs = [...this.findings.values()].sort((a, b) =>
      (b.verified - a.verified) || SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity));
    const verified = bugs.filter((b) => b.verified);
    const bySeverity = Object.fromEntries(SEVERITY_ORDER.map((s) => [s, verified.filter((b) => b.severity === s).length]));
    const penalty = bySeverity.critical * 25 + bySeverity.high * 10 + bySeverity.medium * 4 + bySeverity.low * 1;
    return {
      bugs,
      summary: {
        score: Math.max(0, 100 - penalty),
        pagesTested: this.pages.length,
        viewports: Object.keys(VIEWPORTS),
        loggedIn: Boolean(this.loginState),
        bySeverity,
        verified: verified.length,
        needsReview: bugs.length - verified.length,
        pages: this.pages,
      },
    };
  }
}

function pathOfSafe(u) { try { return pathOf(u); } catch { return u; } }
