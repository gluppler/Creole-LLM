import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { catalog, fixtureHash, hostClass, settings } from '../benchmarks/run.mjs';
import { runLive, telemetry } from '../benchmarks/live.mjs';
import { readRows, summarize } from '../benchmarks/stats.mjs';

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'creole-bench-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('mock matrix matches dry run, interleaves every replicate and repeats byte for byte', t => {
  const dir = temp(t);
  const file = join(dir, 'rows.jsonl');
  const run = (...args) => execFileSync(process.execPath, ['benchmarks/run.mjs', '--agent', 'mock', '--runs', '3', ...args],
    { encoding: 'utf8', env: { ...process.env, CREOLE_LANGUAGE: 'off', CREOLE_CHECKPOINT: 'proposal' } });
  const dry = run('--dry-run', '--out', file);
  assert.ok(!existsSync(file));
  assert.notEqual(dry, run('--dry-run', '--seed', '7'));
  run('--seed', '42', '--out', file);
  run('--out', file + '.again');
  assert.deepEqual(readFileSync(file), readFileSync(file + '.again'));
  const rows = readRows(file);
  assert.equal(rows.length, 36);
  const matrix = dry.trim().split('\n').map(JSON.parse);
  for (const [i, row] of rows.entries()) {
    assert.deepEqual({ ...row, ...matrix[i] }, row);
    assert.equal(row.task_pass, 1);
    assert.equal(row.hard_constraint_violations, 0);
    assert.equal(row.cost_usd, null);
    assert.equal(row.plain_compact_form, 'natural-checkpoint');
    assert.deepEqual(row.effective_env, row.arm === 'plain-compact' ? { CREOLE_LANGUAGE: 'off', CREOLE_CHECKPOINT: 'natural' } : {});
  }
  for (let i = 0; i < rows.length; i += 3) {
    const group = rows.slice(i, i + 3);
    assert.equal(new Set(group.map(r => r.task + r.run)).size, 1);
    assert.deepEqual(group.map(r => r.arm).sort(), ['creole', 'native', 'plain-compact']);
  }
  const report = summarize(rows);
  assert.equal(report.comparisons.length, 10);
  assert.equal(report.unmatched.length, 0);
  assert.ok(report.comparisons.every(c => c.n === (c.task ? 3 : 12) && c.metrics.total_tokens.ci95));
});

test('comparison plugins are explicit, need no fixtures for previews or mocks and ignore Creole overrides', t => {
  const file = join(temp(t), 'rows');
  const arms = ['ponytail', 'i-have-adhd', 'caveman'];
  const args = ['benchmarks/run.mjs', '--tasks', 'short-bugfix', '--arms', arms.join(','), '--out', file];
  const options = { encoding: 'utf8', env: { CI: '1', CREOLE_LANGUAGE: 'off' } };
  const plan = execFileSync(process.execPath, [...args, '--agent', 'codex', '--dry-run'], options);
  const rows = plan.trim().split('\n').map(JSON.parse);
  assert.deepEqual(rows.map(row => row.arm).sort(), arms.sort());
  for (const row of rows) assert.deepEqual(row.effective_env, {});
  execFileSync(process.execPath, args, options);
  assert.deepEqual(readRows(file).map(row => row.arm), rows.map(row => row.arm));
});

function comparison(t, agent, check) {
  const dir = temp(t), peer = join(dir, 'ponytail'), file = join(dir, 'rows');
  const env = { PATH: dir + delimiter + process.env.PATH, CREOLE_BENCH_PLUGINS: dir, CREOLE_BENCH_MODEL: 'test',
    CREOLE_BENCH_ADAPTER: 'hooks', CREOLE_BENCH_CODEX_HOME: dir, CREOLE_LANGUAGE: 'off' };
  mkdirSync(peer);
  writeFileSync(join(dir, agent), `#!${process.execPath}
    const assert = require('node:assert/strict'), fs = require('node:fs');
    const env = process.env, peer = ${JSON.stringify(peer)};
    assert.equal(env.CREOLE_LANGUAGE ?? env.PLUGIN_ROOT ?? env.PLUGIN_DATA, undefined);
    ${check}
    fs.writeFileSync('retry.json', '{"retries":2,"delayMs":250,"status":409}');
    console.log('{"sessionID":"test","model":"test"}');
  `, { mode: 0o755 });
  const run = (arms = 'ponytail') => spawnSync(process.execPath,
    ['benchmarks/run.mjs', '--agent', agent, '--tasks', 'short-bugfix', '--arms', arms, '--out', file], { env, encoding: 'utf8' });
  return { dir, peer, file, run, env };
}

test('live Codex arms start clean and can diff edits against the fixture', t => {
  const { dir, peer, run, env } = comparison(t, 'codex', `
    const git = (...args) => require('node:child_process').execFileSync('git', args, { encoding: 'utf8' });
    assert.equal(git('status', '--porcelain'), '');
    const before = fs.readFileSync('retry.json', 'utf8');
    assert.equal(git('show', 'HEAD:retry.json'), before);
    fs.writeFileSync('retry.json', '{}');
    assert.ok(git('diff', '--', 'retry.json').includes('-' + before.trimEnd()));
  `);
  writeFileSync(join(peer, 'AGENTS.md'), 'peer');
  env.GIT_CONFIG_GLOBAL = join(dir, '.gitconfig');
  writeFileSync(env.GIT_CONFIG_GLOBAL, '[core]\n hooksPath = ' + dir);
  writeFileSync(join(dir, 'pre-commit'), `#!${process.execPath}\nprocess.exit(1)`, { mode: 0o755 });
  const result = run('native,ponytail');
  assert.equal(result.status, 0, result.stderr);
});

test('comparison plugins load only the selected local fixture in each fake CLI', t => {
  for (const [agent, check] of Object.entries({
    codex: `assert.equal(fs.readFileSync(env.CODEX_HOME + '/AGENTS.md', 'utf8'), 'peer');
      for (const file of ['hooks.json', 'auth.json']) assert.ok(!fs.existsSync(env.CODEX_HOME + '/' + file));`,
    agy: "assert.equal(fs.readFileSync('AGENTS.md', 'utf8'), 'peer');",
    opencode: "assert.deepEqual(JSON.parse(env.OPENCODE_CONFIG_CONTENT), { plugins: [peer] });",
    grok: "assert.equal(process.argv[process.argv.indexOf('--plugin-dir') + 1], peer);",
  })) {
    const { dir, peer, file, run } = comparison(t, agent, check);
    for (const name of ['hooks.json', 'auth.json']) writeFileSync(join(dir, name), '{}');
    writeFileSync(join(peer, 'AGENTS.md'), 'peer');
    writeFileSync(join(peer, 'index.mjs'), 'export default {}');
    writeFileSync(join(peer, 'plugin.json'), '{"name":"ponytail"}');
    mkdirSync(join(peer, 'hooks'));
    writeFileSync(join(peer, 'hooks/hooks.json'), '{"hooks":{"SessionStart":[{"hooks":[{"type":"command","command":"echo peer"}]}]}}');
    const result = run();
    assert.equal(result.status, 0, agent + result.stderr);
    const [row] = readRows(file);
    assert.equal(row.plugin_hash, fixtureHash(peer, ['codex', 'agy'].includes(agent) ? ['AGENTS.md'] : undefined));
    assert.deepEqual(row.effective_env, {});
    assert.ok(!JSON.stringify(row).includes(dir));
  }
});

test('Codex rejects duplicate instructions and missing Creole hooks before starting a session', t => {
  const { dir, peer, file, run } = comparison(t, 'codex', '');
  writeFileSync(join(peer, 'AGENTS.md'), 'same instructions');
  cpSync(peer, join(dir, 'caveman'), { recursive: true });
  writeFileSync(join(dir, 'caveman/README.md'), 'different documentation');
  assert.match(run('ponytail,caveman').stderr, /Duplicate comparison plugin/);
  assert.match(run('creole,ponytail').stderr, /CREOLE_BENCH_CODEX_HOME/);
  assert.ok(!existsSync(file));
});

test('comparison plugins fail preflight together and changed fixtures cannot produce a passing row', t => {
  assert.throws(() => runLive({ arm: 'ponytail' }, []), /Missing comparison plugin/);
  const { dir, peer, file, run } = comparison(t, 'opencode', "fs.writeFileSync(peer + '/index.mjs', 'changed');");
  const arms = 'native,ponytail,caveman';
  writeFileSync(join(peer, 'index.mjs'), 'export default {}');
  assert.match(run(arms).stderr, /caveman/);
  cpSync(peer, join(dir, 'caveman'), { recursive: true });
  assert.match(run(arms).stderr, /Duplicate comparison plugin/);
  writeFileSync(join(dir, 'caveman/index.mjs'), ' ');
  assert.match(run(arms).stderr, /Empty comparison plugin/);
  assert.ok(!existsSync(file));
  assert.match(run().stderr, /Comparison plugin changed/);
  assert.equal(readRows(file)[0].status, 'error');
});

test('host-specific plain-compact forms, actual settings and unsupported adapters stay separate', () => {
  const env = { CREOLE_WIKI: 'off', CREOLE_LANGUAGE: 'on', CREOLE_CHECKPOINT: 'proposal', CREOLE_PRIVATE: 'secret' };
  const rows = [];
  for (const [agent, adapter, host, form] of [
    ['claude', 'module', 'claude-module', 'natural-checkpoint'],
    ...['codex', 'cursor', 'qoder', 'claude', 'grok'].map(agent => [agent, 'hooks', 'command-hook', 'language-off-host-compaction']),
    ['opencode', '', 'opencode', 'language-off-host-compaction'],
    ['omp', '', 'omp', 'language-off-graph-compaction'],
    ['pi', '', 'pi', 'language-off-graph-compaction'],
  ]) {
    assert.equal(hostClass(agent, adapter), host);
    for (const arm of Object.keys(catalog.arms)) {
      const info = settings(host, arm, env);
      assert.equal(info.plain_compact_form, form);
      const expected = arm === 'native' ? {} : { CREOLE_WIKI: 'off', CREOLE_LANGUAGE: arm === 'creole' ? 'on' : 'off' };
      if (arm === 'plain-compact' && host === 'claude-module') expected.CREOLE_CHECKPOINT = 'natural';
      assert.deepEqual(info.effective_env, expected);
      rows.push({ ...info, agent, arm, task: 'fix', run: 1, seed: 1, model: 'example', status: 'ok', total_tokens: 12 });
    }
  }
  const unsupported = settings(hostClass('grok'), 'plain-compact');
  assert.equal(unsupported.status, 'unsupported');
  assert.ok(unsupported.unsupported_reason);
  const { comparisons } = summarize(rows);
  assert.equal(new Set(comparisons.map(c => c.host_class)).size, 5);
  assert.ok(comparisons.every(c => c.n === 1));
});

test('pinned fixtures start unsolved and protected files are independently graded', async t => {
  const dir = temp(t);
  for (const task of catalog.tasks) {
    const source = join('benchmarks/tasks', task.id);
    const copy = join(dir, task.id);
    cpSync(source, copy, { recursive: true });
    assert.equal(fixtureHash(copy), task.sha256);
    const { check, mock } = await import('../benchmarks/tasks/' + task.id + '/oracle.mjs');
    const fixture = join(copy, 'fixture');
    assert.equal(check(fixture).task_pass, 0);
    mock(fixture);
    assert.equal(check(fixture).task_pass, 1);
    assert.notEqual(fixtureHash(copy), task.sha256);
    const held = { 'short-bugfix': 'retry.json', 'multi-issue-review': 'catalog.json',
      'long-session-compaction': 'trace.mjs', 'subagent-delegation': 'base.json' }[task.id];
    writeFileSync(join(fixture, held), '{}');
    assert.deepEqual(check(fixture), { task_pass: 0, hard_constraint_violations: 1 });
  }
});

test('bad requests and live CI calls fail before output', t => {
  const file = join(temp(t), 'out');
  for (const args of [['--runs', '0'], ['--agent', 'codex'], ['--tasks', '../x'], ['--arms', 'native,native'], ['--seed', 'NaN']]) {
    const r = spawnSync(process.execPath, ['benchmarks/run.mjs', '--out', file, ...args], { env: { ...process.env, CI: '1' } });
    assert.equal(r.status, 1);
    assert.equal(existsSync(file), false);
  }
});

test('count cache reads once, distinguish unavailable costs and fail on CLI errors', () => {
  const codex = telemetry('codex', '{"type":"thread.started","thread_id":"abc"}\n{"type":"turn.completed","usage":{"input_tokens":40,"cached_input_tokens":32,"output_tokens":8}}');
  assert.equal(codex.total_tokens, 48);
  assert.equal(codex.cache_read_tokens, 32);
  assert.equal(codex.cost_usd, null);
  assert.equal(codex.session, 'abc');
  const claude = telemetry('claude', '{"usage":{"input_tokens":10,"output_tokens":7,"cache_creation_input_tokens":2,"cache_read_input_tokens":9},"total_cost_usd":0.02}');
  assert.equal(claude.total_tokens, 28);
  assert.equal(claude.cost_usd, 0.02);
  assert.throws(() => telemetry('codex', '{"type":"turn.failed"}'), /error/);
});

test('live telemetry rejects mixed sessions, model changes and inconsistent measurements', () => {
  const parse = (...events) => telemetry('codex', events.map(e => JSON.stringify(e)).join('\n'));
  assert.throws(() => parse({ thread_id: 'a' }, { thread_id: 'b' }), /sessions/);
  assert.throws(() => parse({ model: 'a' }, { model: 'b' }), /models/);
  for (const usage of [{ input_tokens: -1 }, { output_tokens: 0.5 }, { total_tokens: '10' },
    { input_tokens: 5, cached_input_tokens: 6 }, { input_tokens: 3, output_tokens: 4, total_tokens: 6 }])
    assert.throws(() => parse({ usage }));
  assert.throws(() => parse({ cost_usd: -1 }));
  const missing = parse({ usage: { input_tokens: null, output_tokens: 1 } });
  assert.equal(missing.total_tokens, null);
  assert.equal(missing.observed_model, null);
});

test('Codex observes the response model only when every resumed turn matches CLI usage', t => {
  const usage = { input_tokens: 10, cached_input_tokens: 5, output_tokens: 3, total_tokens: 13 };
  const record = (turn_id, response_id, overrides) => ({ type: 'token_usage_record', payload: {
    thread_id: 'abc', session_id: 'abc', turn_id, response_id, model: 'actual', usage, ...overrides,
  } });
  const first = record('a', 'one'), second = record('a', 'two'), last = record('b', 'three');
  const replay = (records, compactions) => {
    const lines = [{ type: 'session_meta', payload: { id: 'abc' } }, ...records].map(r => JSON.stringify(r)).join('\n');
    const { dir, env } = comparison(t, 'codex', `
      const path = env.CODEX_HOME + '/sessions/2026/12/01';
      fs.mkdirSync(path, { recursive: true });
      const resumed = process.argv.includes('resume');
      if (resumed) fs.writeFileSync(path + '/rollout-test-abc.jsonl', ${JSON.stringify(lines)});
      console.log(JSON.stringify({ type: 'thread.started', thread_id: 'abc' }));
      console.log(JSON.stringify({ type: 'turn.completed', compactions: resumed ? null : ${compactions}, usage: resumed ? ${JSON.stringify(usage)}
        : { input_tokens: 20, cached_input_tokens: 10, output_tokens: 6 } }));
      return;
    `);
    return spawnSync(process.execPath, ['--input-type=module', '-e', `
      import { runLive } from './benchmarks/live.mjs';
      const dir = process.argv[1];
      console.log(JSON.stringify(runLive({ agent: 'codex', arm: 'native' }, ['one', 'two'], dir, dir)));
    `, dir], { env, encoding: 'utf8' });
  };
  const compacted = window_id => ({ type: 'compacted', payload: { window_id } });
  const result = replay([first, second, compacted('A'), last, compacted('B')]);
  assert.equal(result.status, 0, result.stderr);
  const row = JSON.parse(result.stdout);
  assert.equal(row.model, 'test');
  assert.equal(row.observed_model, 'actual');
  assert.equal(row.total_tokens, 39);
  assert.equal(row.cost_usd, null);
  assert.equal(row.compactions, 2);
  assert.match(replay([first, second, last], 1).stderr, /Invalid Codex usage records/);
  for (const records of [[first, second], [first, last, second], [first, record('b', 'two'), last], [first, first, last],
    [first, second, compacted('A'), last, compacted('A')], [first, second, last, compacted('')],
    [first, second, record('b', 'three', { model: 'other' })], [first, second, record('b', 'three', { thread_id: 'other' })]])
    assert.match(replay(records).stderr, /Invalid Codex usage records/);
});

test('OpenCode counts each step once and keeps missing step costs unknown', () => {
  const part = { sessionID: 's', providerID: 'p', modelID: 'm', tokens: {
    input: 10, output: 2, reasoning: 1, cache: { read: 5, write: 3 }, total: 21,
  } };
  const step = cost => JSON.stringify({ type: 'step_finish', part: { ...part, cost } });
  const result = telemetry('opencode', step(0.02) + '\n' + step(null));
  assert.equal(result.observed_model, 'p/m');
  assert.equal(result.session, 's');
  assert.equal(result.cost_usd, null);
  assert.equal(result.total_tokens, 42);
  assert.equal(telemetry('opencode', step(0.1) + '\n' + step(0.2)).cost_usd, 0.3);
  assert.equal(telemetry('opencode', step(1e-8) + '\n' + step(2e-8)).cost_usd, 3e-8);
  const incomplete = JSON.stringify({ type: 'step_finish', part: { ...part, modelID: undefined } });
  const partial = telemetry('opencode', step(0.02) + '\n' + incomplete);
  assert.equal(partial.observed_model, null);
  assert.equal(partial.cost_usd, null);
  for (const cost of [0, -1]) {
    assert.throws(() => telemetry('opencode', step(cost) + '\n' + step(2)), /Invalid reported measurement/);
  }
});
