import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { summarize } from '../benchmarks/stats.mjs';

function pair(run, delta, task = 'short') {
  const common = { agent: 'mock', model: 'fake', host_class: 'claude-module', plain_compact_form: 'natural-checkpoint',
    status: 'ok', seed: 3, task, run, task_pass: 1, cost_usd: null };
  return [{ ...common, arm: 'native', total_tokens: 100 }, { ...common, arm: 'creole', total_tokens: 100 + delta }];
}

test('paired estimates keep task weights fixed, include ties and count only reported costs', () => {
  const rows = [...pair(1, -2), ...pair(2, -4), ...pair(1, -10, 'long'), ...pair(2, -10, 'long')];
  Object.assign(rows[1], { task_pass: 0, status: 'error', cost_usd: 0 });
  rows[0].cost_usd = 0.02;
  const { comparisons, counts } = summarize(rows);
  assert.deepEqual(counts, { ok: 7, error: 1, unsupported: 0 });
  const short = comparisons.find(c => c.task === 'short').metrics;
  assert.deepEqual(short.total_tokens, { n: 2, delta: -3, ci95: [-4, -2], p: 0.5, status: 'exact' });
  assert.equal(short.task_pass.delta, -0.5);
  assert.equal(short.task_pass.p, 1);
  assert.deepEqual(short.cost_usd, { n: 1, delta: -0.02, ci95: null, p: null, status: 'not powered' });
  const pooled = comparisons.find(c => c.task === null).metrics;
  assert.deepEqual(pooled.total_tokens, { n: 4, delta: -6.5, ci95: [-7, -6], p: 0.125, status: 'exact' });
  assert.equal(pooled.wall_ms.delta, null);
});

test('plugin savings compare paired totals and omit percentages for missing or zero baselines', () => {
  const [native, creole] = pair(1, -20);
  const rows = [native, { ...creole, cost_usd: 1 },
    { ...native, arm: 'ponytail', cost_usd: 2 },
    { ...native, arm: 'i-have-adhd', total_tokens: 40, cost_usd: 0 },
    { ...native, arm: 'caveman', total_tokens: 80 },
    { ...creole, run: 2, total_tokens: 220 },
    { ...native, run: 2, arm: 'ponytail', total_tokens: 300, cost_usd: 3 }];
  const { comparisons } = summarize(rows);
  const pooled = arm => comparisons.find(c => c.task === null && c.baseline === arm).savings_percent;
  assert.deepEqual(pooled('native'), { total_tokens: 20, cost_usd: null });
  assert.deepEqual(pooled('ponytail'), { total_tokens: 25, cost_usd: 50 });
  assert.deepEqual(pooled('i-have-adhd'), { total_tokens: -100, cost_usd: null });
  assert.deepEqual(pooled('caveman'), { total_tokens: 0, cost_usd: null });
});

test('do not pair across identities, runs, seeds or tasks, or silently overwrite a duplicate', () => {
  const [a, b] = pair(1, 1);
  for (const key of ['agent', 'model', 'host_class', 'plain_compact_form', 'candidate', 'source', 'task', 'run', 'seed']) {
    const result = summarize([a, { ...b, [key]: typeof b[key] === 'number' ? 7 : 'different' }]);
    assert.equal(result.comparisons.length, 0, key);
    assert.equal(result.unmatched.length, 2, key);
  }
  assert.throws(() => summarize([a, a, b]), /Duplicate/);
  const peer = { ...a, arm: 'ponytail', plugin_hash: 'a'.repeat(64) };
  assert.throws(() => summarize([b, peer, { ...peer, run: 2, plugin_hash: 'b'.repeat(64) }]), /plugin changed/);
  assert.throws(() => summarize([{ ...a, seed: null }, b]), /pairing key/);
  assert.throws(() => summarize([a, { ...b, task_pass: 2 }]), /task_pass/);
});

test('one pair per task cannot support pooled inference, and unsupported rows keep their reason', t => {
  const dir = mkdtempSync(join(process.cwd(), 'benchmark-test-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const file = join(dir, 'test.jsonl');
  const rows = [...pair(1, -1), ...pair(1, 3, 'long')];
  rows.push({ ...rows[0], arm: 'plain-compact', status: 'unsupported', unsupported_reason: 'unknown adapter' });
  writeFileSync(file, rows.map(row => JSON.stringify(row)).join('\n'));
  const run = () => execFileSync(process.execPath, ['benchmarks/stats.mjs', file, '--seed', '-1'], { encoding: 'utf8' });
  const markdown = run();
  const report = JSON.parse(readFileSync(file + '.stats.json', 'utf8'));
  assert.equal(run(), markdown);
  assert.match(markdown, /pooled .*not powered/);
  assert.match(markdown, /pooled .*total_tokens \| 2 \| 1 \| -1% \| not powered/);
  assert.match(markdown, /unknown adapter/);
  assert.equal(report.seed, -1);
  assert.equal(report.unsupported.length, 1);
  assert.equal(report.comparisons.length, 3);
  assert.deepEqual(report.comparisons.find(c => c.task === null).metrics.total_tokens,
    { n: 2, delta: 1, ci95: null, p: null, status: 'not powered' });
});

test('seeded bootstrap and sampled sign flips repeat with more than 13 nonzero differences', () => {
  const rows = Array.from({ length: 18 }, (_, i) => pair(i, i % 2 ? -i : i + 1)).flat();
  const result = summarize(rows, 7);
  assert.deepEqual(result, summarize(rows, 7));
  assert.equal(result.resamples, 10000);
  const metric = result.comparisons[0].metrics.total_tokens;
  assert.equal(metric.status, 'Monte Carlo');
  assert.equal(metric.p, 1);
  assert.ok(metric.ci95[0] < 0 && metric.ci95[1] > 0);
});
