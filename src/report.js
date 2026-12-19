const ICON = { critical: '🔴', high: '🟠', medium: '🟡', low: '⚪' };

export function bugToMarkdown(b, { screenshotBase } = {}) {
  const lines = [
    `### ${ICON[b.severity]} ${b.title}`,
    '',
    `**Severity:** ${b.severity} · **Category:** ${b.category}${b.viewport ? ` · **Viewport:** ${b.viewport}` : ''} · **Verified:** ${b.verified ? 'yes (reproduced twice)' : 'needs review'}`,
    `**Page:** ${b.pageUrl}`,
    '',
    ...(b.ai ? [
      `> **AI summary** (${b.ai.confidence} confidence): ${b.ai.summary}`,
      '',
      `**Likely cause:** ${b.ai.likelyCause}`,
      '',
      '**How to fix**',
      '',
      b.ai.fixHint,
      '',
    ] : []),
    '**Steps to reproduce**',
    ...b.steps.map((s, i) => `${i + 1}. ${s}`),
    '',
    `**Expected:** ${b.expected ?? '-'}`,
    '',
    `**Actual:** ${b.actual ?? '-'}`,
  ];
  if (b.screenshot && screenshotBase) lines.push('', `![screenshot](${screenshotBase}/${b.screenshot})`);
  if (b.video && screenshotBase) lines.push('', `🎬 [Watch the reproduction video](${screenshotBase}/${b.video})`);
  return lines.join('\n');
}

export function runToMarkdown({ app, run, bugs }, opts) {
  const s = run.summary;
  const verified = bugs.filter((b) => b.verified);
  const review = bugs.filter((b) => !b.verified);
  return [
    `# BugOff report: ${app.name}`,
    '',
    `- **Target:** ${app.baseUrl}`,
    `- **Run:** ${run.id} · finished ${run.finishedAt ?? '-'} UTC`,
    `- **Quality score:** ${s.score}/100`,
    `- **Pages tested:** ${s.pagesTested} across ${s.viewports.join(', ')} · logged in: ${s.loggedIn ? `yes, as ${run.credential?.username ?? 'test login'}` : 'no'}`,
    `- **Verified bugs:** ${s.verified} (critical ${s.bySeverity.critical}, high ${s.bySeverity.high}, medium ${s.bySeverity.medium}, low ${s.bySeverity.low}) · needs review: ${s.needsReview}`,
    '',
    ...(run.ai?.status === 'done' ? [
      '## AI overview',
      '',
      run.ai.overview,
      '',
      ...(run.ai.priorities?.length ? ['**Fix first:**', ...run.ai.priorities.map((p, i) => {
        const b = bugs.find((x) => x.id === p.bugId);
        return b ? `${i + 1}. ${b.title} — ${p.reason}` : null;
      }).filter(Boolean), ''] : []),
      `_Written by Claude${run.ai.model ? ` (${run.ai.model})` : ''}. Check before acting._`,
      '',
    ] : []),
    '## Verified bugs',
    '',
    ...(verified.length ? verified.map((b) => bugToMarkdown(b, opts) + '\n') : ['No verified bugs. 🎉', '']),
    ...(review.length ? ['## Needs review (did not reproduce on re-run)', '', ...review.map((b) => bugToMarkdown(b, opts) + '\n')] : []),
  ].join('\n');
}
