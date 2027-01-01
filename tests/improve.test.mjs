import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';

function fixture(t, mode = 'repair') {
  const home = mkdtempSync(join(tmpdir(), 'creole-improve-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const cwd = join(home, 'repo');
  const script = 'scripts/improve.mjs';
  const benchmarks = readdirSync(new URL('../benchmarks/', import.meta.url)).filter(f => f.endsWith('.mjs'));
  for (const file of [script, 'scripts/local-loop.mjs', 'scripts/savings.mjs', 'scripts/sync-rules.mjs',
    'lib', ...benchmarks.map(f => 'benchmarks/' + f), 'benchmarks/tasks'])
    cpSync(new URL('../' + file, import.meta.url), join(cwd, file), { recursive: true });

  writeFileSync(join(cwd, '.gitignore'), '/benchmarks/results/\n');
  writeFileSync(join(cwd, 'package.json'), '{"name":"creole-llm","type":"module"}');
  writeFileSync(join(cwd, 'lib/candidate.mjs'), '// base');
  writeFileSync(join(cwd, 'prompt'), 'Improve candidate');
  const config = {};
  const log = join(home, 'calls');
  for (const name of ['codex', 'grok', 'npm']) {
    if (name !== 'npm') config[name] = [name, '{prompt}'];
    writeFileSync(join(home, name), `#!/usr/bin/env node
      const { appendFileSync, readFileSync, writeFileSync } = require('node:fs');
      const name = '${name}', mode = '${mode}', file = 'lib/candidate.mjs';
      const before = readFileSync(file, 'utf8');
      const args = process.argv.slice(2);
      appendFileSync(process.env.HOME + '/calls', JSON.stringify({ name, args, before, cwd: process.cwd() }) + '\\n');
      if (name === 'npm') {
        if (args.join(' ') !== 'run verify') process.exit(9);
        if (before === '// broken') {
          console.log('ok 3 - ignores other failures');
          console.log('  failureType: testCodeFailure');
          console.error('FAIL: fix-receipts');
          process.exit(1);
        }
      } else if (mode !== 'unchanged') {
        if (mode === 'protected') appendFileSync('scripts/savings.mjs', '\\n// changed');
        const fail = mode === 'fail' || (mode === 'repair' && name === 'codex' && before === '// base');
        writeFileSync(file, fail ? '// broken' : '// ' + name);
      }
    `, { mode: 0o755 });
  }
  writeFileSync(join(cwd, 'scripts/local-loop.agents.json'), JSON.stringify(config));
  const env = { HOME: home, TMPDIR: home, PATH: home + delimiter + process.env.PATH };
  const git = (...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('add', '.');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'base');
  const run = (agent, ...args) => spawnSync(process.execPath, [script, '--agent', agent, '--prompt', 'prompt', ...args],
    { cwd, env, encoding: 'utf8' });
  const calls = () => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map(s => JSON.parse(s)) : [];
  return { run, env, git, calls, home };
}

test('improve refuses CI even on dry runs and previews both agents without changes', t => {
  const { run, env, git, calls } = fixture(t);
  const trees = git('worktree', 'list');
  env.CI = '';
  const refused = run('codex,grok', '--dry-run');
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /CI/);
  delete env.CI;
  const plan = run('codex,grok', '--dry-run');
  assert.equal(plan.status, 0, plan.stderr);
  assert.match(plan.stdout, /codex/);
  assert.match(plan.stdout, /grok/);
  assert.match(run('grok', '--measure', 'opencode', '--dry-run').stdout, /up to 120 benchmark sessions/);
  assert.match(run('grok', '--measure', 'opencode').stderr, /CREOLE_BENCH_PLUGINS/);
  env.CREOLE_BENCH_MODEL = 'test';
  env.CREOLE_BENCH_PLUGINS = 'missing';
  assert.match(run('codex', '--measure', 'grok').stderr, /missing.*ponytail/);
  assert.deepEqual(calls(), []);
  assert.equal(git('worktree', 'list'), trees);
  assert.equal(git('branch', '--list'), '* main');
  assert.equal(git('status', '--porcelain'), '');
});

test('improve repairs only the failing candidate and leaves savings pending without measurement', t => {
  const { run, git, calls } = fixture(t);
  const result = run('codex,grok');
  assert.equal(result.status, 2, result.stderr);
  assert.match(result.stdout + result.stderr, /pending/i);
  const trees = [...result.stdout.matchAll(/^Worktree: (.+)$/gm)].map(m => m[1]);
  assert.equal(trees.length, 2);
  assert.equal(new Set(trees).size, 2);
  const log = calls();
  assert.equal(log.length, 6);
  for (const name of ['codex', 'grok']) {
    const first = log.find(call => call.name === name);
    assert.ok(trees.includes(first.cwd));
    assert.match(first.args[0], /Improve candidate/);
    assert.equal(first.before, '// base');
    const steps = log.filter(call => call.cwd === first.cwd);
    assert.deepEqual(steps.map(call => call.name), name === 'codex' ? [name, 'npm', name, 'npm'] : [name, 'npm']);
    if (name === 'codex') {
      assert.match(steps[2].args[0], /FAIL: fix-receipts/);
      assert.doesNotMatch(steps[2].args[0], /ignores other failures|testCodeFailure/);
    }
    assert.equal(steps.at(-1).before, '// ' + name);
    assert.equal(readFileSync(join(first.cwd, 'lib/candidate.mjs'), 'utf8'), '// ' + name);
  }
  assert.equal(git('status', '--porcelain'), '');
});

for (const mode of ['protected', 'unchanged', 'fail']) {
  test('improve rejects candidate when ' + mode, t => {
    const { run, calls } = fixture(t, mode);
    const result = run('codex');
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.ok(calls().some(call => call.name === 'codex'));
    if (mode === 'fail') {
      assert.deepEqual(calls().map(call => call.name), ['codex', 'npm', 'codex']);
      assert.match(result.stderr, /No new candidate/);
    } else assert.deepEqual(calls().map(call => call.name), ['codex']);
  });
}

function measured(t, cost) {
  const { run, env, calls, home } = fixture(t, 'ok');
  const meter = join(home, 'meter');
  env.CREOLE_BENCH_MODEL = 'test/model';
  env.CREOLE_BENCH_PLUGINS = '..';
  for (const arm of ['ponytail', 'i-have-adhd', 'caveman']) {
    mkdirSync(join(home, arm));
    writeFileSync(join(home, arm, 'index.mjs'), 'export default ' + JSON.stringify(arm));
  }
  writeFileSync(join(home, 'opencode'), `#!/usr/bin/env node
    const { appendFileSync, writeFileSync } = require('node:fs');
    appendFileSync(${JSON.stringify(meter)}, '1');
    writeFileSync('retry.json', '{"retries":2,"delayMs":250,"status":409}');
    console.log(JSON.stringify({sessionID:crypto.randomUUID(),model:'test/model',cost_usd:${JSON.stringify(cost)},
      usage:{input_tokens:40,cached_input_tokens:8,output_tokens:5}}));
  `, { mode: 0o755 });
  const result = run('grok', '--measure', 'opencode');
  return { result, calls: calls().map(c => c.name), sessions: readFileSync(meter, 'utf8').length };
}

test('a missing charge stops the measured loop at the first session, before any retry', t => {
  const { result, calls, sessions } = measured(t, null);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /reported USD cost required/);
  assert.equal(sessions, 1);
  assert.deepEqual(calls, ['grok', 'npm']);
});

test('a tied comparison stops the first task and triggers only one repair', t => {
  const { result, calls, sessions } = measured(t, 0.01);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /No reduction: short-bugfix\/1/);
  assert.match(result.stderr, /No new candidate/);
  assert.ok(sessions >= 2 && sessions <= 5);
  assert.deepEqual(calls, ['grok', 'npm', 'grok']);
});
