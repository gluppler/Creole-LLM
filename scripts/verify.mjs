// Offline checks only. Any skipped test other than the optional host CLI fails the gate.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkManifests } from './manifests.mjs';
import { readRows } from '../benchmarks/stats.mjs';

const root = join(import.meta.dirname, '..');
const env = { ...process.env, CI: '1', NO_COLOR: '1' };
for (const name of Object.keys(env)) {
  if (/^(CREOLE_|CLAUDE_PLUGIN_|PLUGIN_|GROK_PLUGIN_|COPILOT_PLUGIN_|NODE_TEST_CONTEXT|FORCE_COLOR)/.test(name)) delete env[name];
}

function run(...args) {
  const p = spawnSync(process.execPath, args, { cwd: root, env, encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 ** 2 });
  if (p.error) throw p.error;
  if (p.status !== 0) throw new Error([args.join(' '), p.stdout, p.stderr, p.signal].filter(Boolean).join('\n'));
  return p.stdout;
}

function tests() {
  const files = readdirSync(join(root, 'tests')).filter(f => f.endsWith('.test.mjs')).sort();
  assert.ok(files.length, 'No test files');
  const tap = run('--test', '--test-reporter=tap', ...files.map(f => join('tests', f)));
  const skipped = tap.split('\n').filter(line => / # (SKIP|TODO)\b/i.test(line));
  assert.ok(skipped.length === 0 || (skipped.length === 1 && /claude plugin validate .* # SKIP no claude CLI/i.test(skipped[0])),
    'Unexpected skip or TODO: ' + skipped.join('\n'));
  const count = Number(/^# pass (\d+)$/m.exec(tap)?.[1]);
  assert.ok(count > 0 && /^# fail 0$/m.test(tap), 'No passing test report');
  return count + ' passed' + (skipped.length ? ', Claude CLI unavailable' : '');
}

function benchmark() {
  const dir = mkdtempSync(join(tmpdir(), 'creole-verify-'));
  try {
    const out = join(dir, 'mock.jsonl');
    const args = ['benchmarks/run.mjs', '--agent', 'mock', '--tasks', 'all', '--runs', '3', '--seed', '42'];
    const plan = run(...args, '--dry-run').trim().split('\n').map(JSON.parse);
    run(...args, '--out', out);
    const rows = readRows(out);
    assert.equal(rows.length, 36);
    assert.equal(plan.length, rows.length);
    for (const [i, row] of rows.entries()) {
      assert.deepEqual(row, { ...row, ...plan[i], agent: 'mock', status: 'ok', task_pass: 1, hard_constraint_violations: 0 });
    }
    const report = () => run('benchmarks/stats.mjs', out, '--seed', '42');
    const first = report();
    const stats = () => readFileSync(out + '.stats.json', 'utf8');
    const json = stats();
    assert.equal(report(), first);
    assert.equal(stats(), json);
    const { counts, comparisons, unmatched } = JSON.parse(json);
    assert.deepEqual(counts, { ok: 36, error: 0, unsupported: 0 });
    assert.equal(unmatched.length, 0);
    assert.equal(comparisons.length, 10);
    assert.ok(comparisons.every(row => row.n === (row.task ? 3 : 12) && row.metrics.total_tokens.ci95));
    return '36 mock rows, reproducible statistics';
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const checks = [
  ['Rules', () => run('scripts/sync-rules.mjs', '--check')],
  ['Manifests and hooks', () => checkManifests(root)],
  ['Tests', tests],
  ['Round trips', () => {
    const report = run('experiments/language/roundtrip.mjs', '--report');
    assert.match(report, /^fixture-suite pass rate (\d+)\/\1$/m);
    return report.split('\n')[0];
  }],
  ['Benchmark', benchmark],
];

console.log('Result  Time (ms)  Check');
for (const [name, check] of checks) {
  const start = performance.now();
  let detail;
  try {
    detail = check();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
  const ms = Math.round(performance.now() - start);
  console.log((process.exitCode ? 'FAIL' : 'PASS') + String(ms).padStart(12) + '   ' + name + (detail ? ' - ' + detail : ''));
  if (process.exitCode) break;
}
