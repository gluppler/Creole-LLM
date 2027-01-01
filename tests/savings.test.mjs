import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { catalog, settings } from '../benchmarks/run.mjs';
import { evidence, sourceHash } from '../benchmarks/source.mjs';
import { checkSavings, requireEvidence, verifyEvidence } from '../scripts/savings.mjs';

const id = 'e'.repeat(64);
const arms = ['native', 'creole', 'ponytail', 'i-have-adhd', 'caveman'];
// Synthetic data exercises the boundary only. Ephemeral keys never enter a release.
function examples(candidate = id) {
  const rows = [];
  for (const { id: task } of catalog.tasks) for (const run of [1, 2, 3]) for (const arm of arms) {
    const creole = arm === 'creole';
    rows.push({ source: 'live', candidate, agent: 'opencode', model: 'fixture', observed_model: 'fixture',
      ...(arms.indexOf(arm) >= 2 && { plugin_hash: createHash('sha256').update(arm).digest('hex') }),
      task, arm, run, seed: 42, ...settings('opencode', arm), status: 'ok', task_pass: 1, hard_constraint_violations: 0,
      session_hash: createHash('sha256').update(String(rows.length)).digest('hex'), compactions: 2,
      input_tokens: creole ? 1899 : 1900, output_tokens: 100, cache_read_tokens: 10,
      total_tokens: creole ? 1999 : 2000, cost_usd: creole ? 0.29999999999999993 : 0.3 });
  }
  return rows;
}

test('a one-token and sub-cent reduction passes, a tie or loss against any baseline fails', () => {
  const rows = examples();
  assert.equal(checkSavings(rows, id), 12);
  rows[1].cost_usd = 0.000001;
  for (const arm of arms.filter(a => a !== 'creole')) {
    const base = rows.findLast(row => row.arm === arm);
    for (const delta of [0, 1]) {
      base.cost_usd = 0.29999999999999993 - delta / 100;
      assert.throws(() => checkSavings(rows, id), new RegExp(arm + ' cost'));
      base.cost_usd = 0.3;
      base.total_tokens = 1999 - delta;
      base.input_tokens = base.total_tokens - 100;
      assert.throws(() => checkSavings(rows, id), new RegExp(arm + ' tokens'));
      base.total_tokens = 2000;
      base.input_tokens = 1900;
    }
  }
});

test('unknown USD skips the cost comparison for that pair only and still requires fewer tokens', () => {
  const rows = examples();
  delete rows[0].cost_usd;
  rows[arms.length + 1].cost_usd = null;
  assert.equal(checkSavings(rows, id), 12);
  rows[2].cost_usd = rows[1].cost_usd;
  assert.throws(() => checkSavings(rows, id), /ponytail cost/);
  rows[2].cost_usd = null;
  rows[0].input_tokens--;
  rows[0].total_tokens--;
  assert.throws(() => checkSavings(rows, id), /native tokens/);
});

test('only complete comparisons against distinct, pinned plugins qualify', () => {
  const rows = examples();
  for (const arm of arms) {
    assert.throws(() => checkSavings(rows.filter(r => r.arm !== arm), id), /Missing/);
  }
  for (const changes of [{ arm: 'plain-compact' }, { plugin_hash: undefined }, { plugin_hash: rows[3].plugin_hash },
    { plugin_hash: 'a'.repeat(64) }]) {
    const changed = examples();
    Object.assign(changed[2], changes);
    assert.throws(() => checkSavings(changed, id));
  }
  rows[0].plugin_hash = rows[2].plugin_hash;
  assert.throws(() => checkSavings(rows, id));
});

test('missing, synthetic, unsupported, duplicated and failed sessions cannot satisfy a gate', () => {
  const original = examples();
  for (const changes of [{ source: 'mock' }, { agent: 'mock' }, { observed_model: null }, { model: 'other' },
    { seed: 99 }, { host_class: 'command-hook' }, { plain_compact_form: null }, { effective_env: { CREOLE_LANGUAGE: 'off' } },
    { status: 'unsupported' }, { status: 'error' }, { task_pass: 0 }, { hard_constraint_violations: 1 }, { candidate: 'a'.repeat(64) },
    { session_hash: original[0].session_hash }, { session_hash: null }, { arm: 'native' }, { run: 7 }, { task: 'other' },
    { cache_read_tokens: null }, { cache_read_tokens: original[1].input_tokens + 1 }, { input_tokens: 0 }, { total_tokens: 1 }]) {
    const rows = examples();
    Object.assign(rows[1], changes);
    assert.throws(() => checkSavings(rows, id), JSON.stringify(changes));
  }
  original.find(r => r.task === 'long-session-compaction').compactions = 1;
  assert.throws(() => checkSavings(original, id), /compactions/);
  assert.throws(() => checkSavings(examples().slice(1), id), /Missing/);
  assert.throws(() => checkSavings(examples().filter(r => r.run !== 3), id), /three/);
  assert.throws(() => checkSavings(examples().slice(arms.length * 3), id), /three/);
  const missing = examples();
  missing[1].cost_usd = null;
  for (const cost of [-1, 0, Infinity, NaN, '0.30', false]) {
    missing[0].cost_usd = cost;
    assert.throws(() => checkSavings(missing, id), /USD/);
  }
});

test('release evidence binds a trusted signer and exact file content, including untracked additions', t => {
  const root = mkdtempSync(join(tmpdir(), 'creole-savings-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', root]);
  const pkg = join(root, 'package.json');
  writeFileSync(pkg, '{}');
  mkdirSync(join(root, 'benchmarks'));
  assert.throws(() => requireEvidence(root), /Missing/);
  const candidate = sourceHash(root);
  const rows = examples(candidate);
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const key = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  const signature = sign(null, Buffer.from(JSON.stringify({ schema: 'creole-live-1', rows })), privateKey).toString('base64');
  const report = { rows, signature };
  writeFileSync(join(root, evidence), JSON.stringify(report));
  assert.equal(requireEvidence(root, key), 12);
  assert.throws(() => verifyEvidence(report, '', candidate), /PUBLIC_KEY/);
  assert.throws(() => verifyEvidence({ ...report, signature: '' }, key, candidate), /signature/);
  rows[0].cost_usd++;
  assert.throws(() => verifyEvidence(report, key, candidate), /signature/);
  writeFileSync(pkg, '{"name":"other"}');
  assert.throws(() => requireEvidence(root, key), /stale/);
  writeFileSync(pkg, '{}');
  writeFileSync(join(root, 'new.mjs'), 'changed');
  assert.throws(() => requireEvidence(root, key), /stale/);
});

test('only the local signer can attach a passing report and raw extra fields stay private', t => {
  const home = mkdtempSync(join(tmpdir(), 'creole-sign-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const cwd = join(home, 'repo');
  for (const path of ['package.json', 'scripts/savings.mjs', 'lib', 'benchmarks/run.mjs', 'benchmarks/live.mjs',
    'benchmarks/source.mjs', 'benchmarks/stats.mjs', 'benchmarks/cost.mjs', 'benchmarks/tasks/manifest.json'])
    cpSync(path, join(cwd, path), { recursive: true });
  execFileSync('git', ['init', '-q', cwd]);
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const env = { PATH: process.env.PATH, HOME: home, CREOLE_BENCHMARK_PUBLIC_KEY: publicKey.export({ format: 'der', type: 'spki' }).toString('base64') };
  const key = join(home, 'test.key'), file = join(home, 'measurements.jsonl');
  writeFileSync(key, privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600 });
  const rows = examples(sourceHash(cwd));
  writeFileSync(file, rows.map(row => JSON.stringify({ ...row, cost_usd: null })).join('\n'));
  const run = (...args) => execFileSync(process.execPath, ['scripts/savings.mjs', ...args], { cwd, env, encoding: 'utf8', stdio: 'pipe' });
  const checked = run('--check', file);
  assert.match(checked, /^PASS: 12 .*fewer total tokens/);
  assert.match(checked, /USD checked only when both sessions reported a cost/);
  assert.equal(run('--sign', file, key), checked);
  assert.equal(run(), checked);
  writeFileSync(file, rows.map(row => JSON.stringify({ ...row, extra: 'private' })).join('\n'));
  assert.match(run('--sign', file, key), /PASS: 12/);
  assert.doesNotMatch(readFileSync(join(cwd, evidence), 'utf8'), /private/);
  env.CI = 'true';
  assert.throws(() => run('--sign', file, key), /Local only/);
  assert.match(run(), /PASS: 12/);
});
