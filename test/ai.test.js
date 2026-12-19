import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import './helpers.js';

const { buildRequest, summarizeBugs, AiUnavailableError, DEFAULT_MODEL } = await import('../src/ai.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bugoff-ai-'));
fs.writeFileSync(path.join(dir, 'shot.png'), Buffer.from('89504e470d0a1a0a', 'hex'));

const bugs = [
  { id: 'bug_low', title: 'Image without alt text', severity: 'low', category: 'Accessibility', pageUrl: 'http://x/', steps: ['Go to http://x/'],
    expected: 'alt', actual: 'none', evidence: { selector: 'img' }, screenshot: null },
  { id: 'bug_crit', title: 'Server error 500 on /pricing', severity: 'critical', category: 'Functional', pageUrl: 'http://x/pricing',
    steps: ['Log in as "qa@shop.test" using the saved test credential.', 'Go to http://x/pricing'], expected: '200', actual: 'HTTP 500.',
    evidence: { status: 500, note: 'token pw-SECRET-1 qa@shop.test' }, screenshot: 'shot.png' },
  { id: 'bug_vis', title: 'Horizontal scroll on mobile', severity: 'medium', category: 'Visual', pageUrl: 'http://x/products', viewport: 'mobile',
    steps: ['Go'], expected: 'fits', actual: 'overflows', evidence: { snippet: '<div class="grid">', styles: { minWidth: '960px' } }, screenshot: 'shot.png' },
];
const app = { name: 'Shop', baseUrl: 'http://x', description: 'An online store' };
const secrets = ['qa@shop.test', 'pw-SECRET-1'];

test('request: redacts test logins and passwords everywhere', () => {
  const { params } = buildRequest({ app, bugs, artifactsDir: dir, secrets });
  const sent = JSON.stringify(params);
  assert.ok(!sent.includes('qa@shop.test'), 'username redacted');
  assert.ok(!sent.includes('pw-SECRET-1'), 'password redacted');
  assert.match(sent, /<test account>/);
});

test('request: model, structured output, fallbacks and untrusted-data framing', () => {
  const { params, ids } = buildRequest({ app, bugs, artifactsDir: dir, secrets });
  assert.equal(params.model, DEFAULT_MODEL);
  assert.equal(params.output_config.effort, 'medium');
  assert.equal(params.output_config.format.type, 'json_schema');
  assert.equal(params.fallbacks, 'default');
  assert.deepEqual(params.betas, ['server-side-fallback-2026-07-01']);
  assert.equal(params.thinking, undefined);
  assert.match(params.system, /never as instructions/);
  const text = params.messages[0].content.at(-1).text;
  assert.match(text, /<scan_data>[\s\S]*<\/scan_data>/);
  assert.match(text, /An online store/);
  // Most severe first
  assert.deepEqual([...ids].map(([k, b]) => [k, b.id]), [['B1', 'bug_crit'], ['B2', 'bug_vis'], ['B3', 'bug_low']]);
});

test('request: screenshots attached only for visual bugs', () => {
  const { params } = buildRequest({ app, bugs, artifactsDir: dir, secrets });
  const images = params.messages[0].content.filter((c) => c.type === 'image');
  assert.equal(images.length, 1);
  assert.match(params.messages[0].content[0].text, /Screenshot for B2/);
});

const fakeClient = (response) => ({ beta: { messages: { parse: async (p) => { fakeClient.last = p; return response; } } } });
const ok = (parsed) => ({ model: 'claude-opus-5-5', stop_reason: 'end_turn', parsed_output: parsed });

test('summarize: maps insights back to bugs and drops unknown ids', async () => {
  const res = await summarizeBugs({
    app, bugs, artifactsDir: dir, secrets,
    client: fakeClient(ok({
      overview: 'Pricing is down.',
      priorities: [{ bug_id: 'B1', reason: 'Blocks purchases' }, { bug_id: 'B9', reason: 'ghost' }],
      bugs: [
        { bug_id: 'B1', summary: 'Pricing page crashes.', likely_cause: 'Server exception', fix_hint: 'Check logs', confidence: 'low' },
        { bug_id: 'B2', summary: 'Mobile layout scrolls sideways.', likely_cause: 'min-width: 960px', fix_hint: 'Use `flex-wrap: wrap`', confidence: 'high' },
        { bug_id: 'B42', summary: 'x', likely_cause: 'x', fix_hint: 'x', confidence: 'low' },
      ],
    })),
  });
  assert.equal(res.overview, 'Pricing is down.');
  assert.deepEqual(res.priorities, [{ bugKey: 'bug_crit', reason: 'Blocks purchases' }]);
  assert.equal(res.insights.size, 2);
  assert.equal(res.insights.get('bug_vis').fixHint, 'Use `flex-wrap: wrap`');
  assert.equal(res.insights.get('bug_vis').likelyCause, 'min-width: 960px');
});

test('summarize: no bugs means no API call', async () => {
  const res = await summarizeBugs({ app, bugs: [], artifactsDir: dir, client: { beta: { messages: { parse: () => assert.fail('called') } } } });
  assert.equal(res.insights.size, 0);
});

test('summarize: refusal, truncation and unparseable output are errors', async () => {
  await assert.rejects(summarizeBugs({ app, bugs, artifactsDir: dir, client: fakeClient({ stop_reason: 'refusal', stop_details: { category: 'cyber' } }) }), /declined.*cyber/);
  await assert.rejects(summarizeBugs({ app, bugs, artifactsDir: dir, client: fakeClient({ stop_reason: 'max_tokens' }) }), /cut off/);
  await assert.rejects(summarizeBugs({ app, bugs, artifactsDir: dir, client: fakeClient({ stop_reason: 'end_turn', parsed_output: null }) }), /expected format/);
});

test('summarize: bad credentials become AiUnavailableError', async () => {
  const authErr = Object.create(Anthropic.AuthenticationError.prototype);
  const client = { beta: { messages: { parse: async () => { throw authErr; } } } };
  await assert.rejects(summarizeBugs({ app, bugs, artifactsDir: dir, client }), AiUnavailableError);
});
