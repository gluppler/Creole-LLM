import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { addUser, endSession, saveGraph, saveState, sessionDir } from '../lib/creole-core.mjs';

function sandbox(t) {
  const base = mkdtempSync(join(realpathSync(tmpdir()), 'creole-cli-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  return base;
}

function cli(env, ...args) {
  const result = spawnSync(process.execPath, ['scripts/creole-cli.mjs', ...args], { env, encoding: 'utf8' });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

test('status and clean preview each data folder in hook order, only --confirm deletes', t => {
  const home = sandbox(t);
  const dirs = ['claude', 'plugin', 'grok', '.creole'].map(name => join(home, name));
  const env = { HOME: home, CLAUDE_PLUGIN_DATA: dirs[0], PLUGIN_DATA: dirs[1], GROK_PLUGIN_DATA: dirs[2] };
  const sessions = dirs.map(base => sessionDir(base, 'abc'));
  for (const dir of sessions) {
    addUser(dir, 'private');
    saveState(dir, { armed: true });
    saveGraph(dir, { pass: 1, tokens: 100, time: '2026-10-11T10:00:00Z', nodes: { T: { text: 'Fix', links: [] }, L: { text: 'Started', links: [] } } }, { kind: 'graph', text: 'private' });
    endSession(dir);
  }
  for (const key of ['CLAUDE_PLUGIN_DATA', 'PLUGIN_DATA', 'GROK_PLUGIN_DATA', 'HOME']) {
    assert.match(cli(env, 'status'), /Eligible: 1/);
    assert.match(cli(env, 'clean'), /Dry run/);
    assert.ok(sessions.every(existsSync));
    assert.match(cli(env, 'clean', '--confirm'), /Removed: 1/);
    assert.ok(!existsSync(sessions.shift()));
    delete env[key];
  }
});

test('confirmed cleanup preserves damaged, mixed, busy and linked sessions', t => {
  const root = sandbox(t);
  const base = join(root, 'data');
  const outside = sessionDir(join(root, 'outside'), 'safe');
  const record = dir => join(dir, 'users.json');
  addUser(outside, 'keep');
  const kept = [record(outside)];
  for (const name of ['unknown', 'damaged', 'backup', 'busy', 'linked']) {
    const dir = sessionDir(base, name);
    addUser(dir, 'keep');
    kept.push(record(dir));
    if (name === 'busy') mkdirSync(join(dir, 'users.lock'));
    if (name === 'linked') symlinkSync(record(outside), join(dir, 'state.json'));
    if (name === 'unknown') writeFileSync(join(dir, 'notes.txt'), 'keep');
    if (name === 'damaged') writeFileSync(record(dir), '{}');
    if (name === 'backup') writeFileSync(join(dir, 'users.json.12.tmp'), '[]');
  }
  symlinkSync(outside, sessionDir(base, 'alias'));
  symlinkSync(join(root, 'outside'), join(root, 'alias'));
  mkdirSync(join(root, 'parent'));
  symlinkSync(join(root, 'outside', 'sessions'), join(root, 'parent', 'sessions'));
  for (const path of [base, join(root, 'alias'), join(root, 'parent')]) {
    assert.match(cli({ PLUGIN_DATA: path }, 'clean', '--confirm'), /Removed: 0/);
    assert.ok(kept.every(existsSync));
  }
});

test('chart repeats seeded paired intervals and escapes benchmark labels', t => {
  const dir = sandbox(t);
  const file = join(dir, 'rows.jsonl');
  const rows = [-2, -4, 1].flatMap((delta, run) => {
    const row = { agent: 'mock', model: '<script>&', task: run === 2 ? 'short' : 'long',
      host_class: 'cli', plain_compact_form: null, status: 'ok', seed: 7, run };
    return [{ ...row, arm: 'native', total_tokens: 10 }, { ...row, arm: 'creole', total_tokens: 10 + delta }];
  });
  writeFileSync(file, rows.map(row => JSON.stringify(row)).join('\n'));
  const render = () => execFileSync(process.execPath, ['scripts/render-charts.mjs', file], { encoding: 'utf8' });
  const svg = render();
  assert.equal(render(), svg);
  assert.match(svg, /mock \/ &lt;script&gt;&amp; .*long .*n=2/);
  assert.match(svg, /95% bootstrap CI/);
  assert.match(svg, /-3 \[-4, -2\]/);
  assert.match(svg, /M40 112H190/);
  assert.match(svg, /1 not powered/);
});
