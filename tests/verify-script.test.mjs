import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkManifests } from '../scripts/manifests.mjs';
import { RULES } from '../scripts/sync-rules.mjs';

function fixture(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'creole-verify-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const file of files) cpSync(new URL('../' + file, import.meta.url), join(root, file), { recursive: true });
  return root;
}

test('rules check rejects stale AGENTS.md', t => {
  const root = fixture(t, ['scripts/sync-rules.mjs', 'lib/creole-graph.mjs', 'skills/creole/SKILL.md', ...Object.keys(RULES)]);
  writeFileSync(join(root, 'AGENTS.md'), 'stale');
  const result = spawnSync(process.execPath, ['scripts/sync-rules.mjs', '--check'], { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /out of date: AGENTS\.md;/);
});

test('manifest version may be absent but must match when present', t => {
  const root = fixture(t, ['package.json', 'plugin.json', '.codex-plugin/plugin.json', 'hooks', 'skills']);
  const file = join(root, '.codex-plugin/plugin.json');
  const plugin = JSON.parse(readFileSync(file));
  delete plugin.version;
  writeFileSync(file, JSON.stringify(plugin));
  checkManifests(root);
  writeFileSync(file, JSON.stringify({ ...plugin, version: '0.0.0' }));
  assert.throws(() => checkManifests(root), /\.codex-plugin[/\\]plugin\.json: version 0\.0\.0/);
});

test('check each hook path and nested marketplace source', t => {
  const root = fixture(t, ['package.json', '.agents/plugins/marketplace.json', 'hooks']);
  checkManifests(root);
  for (const [path, from, to] of [
    ['.agents/plugins/marketplace.json', './', './missing'],
    ['hooks/hooks.json', 'creole-module.mjs', 'missing.mjs'],
    ['hooks/codex-hooks.json', 'creole-hook.mjs', 'missing.mjs'],
    ['hooks/codex-hooks.json', 'PLUGIN_ROOT', 'OTHER_ROOT'],
    ['hooks/codex-hooks.json', ' codex', ''],
    ['hooks/cursor-hooks.json', 'creole-hook.mjs', 'missing.mjs'],
    ['hooks/qoder-hooks.json', 'creole-hook.mjs', 'missing.mjs'],
    ['hooks/copilot-hooks.json', '$PLUGIN_ROOT/hooks', '$PLUGIN_ROOT/missing'],
    ['hooks/copilot-hooks.json', '$env:PLUGIN_ROOT/hooks', '$env:PLUGIN_ROOT/missing'],
    ['hooks/gemini-hooks.json', 'CREOLE_DIR/hooks', 'CREOLE_DIR/..'],
    ['hooks/gemini-hooks.json', 'CREOLE_DIR', 'UNKNOWN'],
  ]) {
    const file = join(root, path);
    const original = readFileSync(file, 'utf8');
    writeFileSync(file, original.replace(from, to));
    assert.throws(() => checkManifests(root), /missing|invalid relative path|unrecognized hook command/, path);
    writeFileSync(file, original);
  }
});

test('an empty hook event cannot silently disconnect a validator', t => {
  const root = fixture(t, ['package.json', 'hooks']);
  writeFileSync(join(root, 'hooks/test.json'), JSON.stringify({ hooks: { PreToolUse: [] } }));
  assert.throws(() => checkManifests(root), /Empty hook event/);
});
