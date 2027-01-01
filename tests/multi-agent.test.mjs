import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { dataDir } from '../lib/creole-core.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = name => readFileSync(join(root, name), 'utf8');

test('Grok runs the packaged command and stores messages under GROK_PLUGIN_DATA, after both older roots', t => {
  const data = mkdtempSync(join(tmpdir(), 'creole-grok-'));
  t.after(() => rmSync(data, { recursive: true, force: true }));
  const env = { PATH: process.env.PATH, GROK_PLUGIN_ROOT: root, GROK_PLUGIN_DATA: data };
  assert.equal(dataDir(env), data);
  assert.equal(dataDir({ ...env, PLUGIN_DATA: 'codex' }), 'codex');
  assert.equal(dataDir({ ...env, PLUGIN_DATA: 'codex', CLAUDE_PLUGIN_DATA: 'claude' }), 'claude');
  const { hooks } = JSON.parse(read('hooks/hooks.json'));
  const command = hooks.UserPromptSubmit[0].hooks[0].command;
  assert.match(command, /CLAUDE_PLUGIN_ROOT\|\|process.env.PLUGIN_ROOT\|\|process.env.GROK_PLUGIN_ROOT;/);
  for (const event of Object.values(hooks)) assert.equal(event[0].hooks[0].command, command);
  const input = JSON.stringify({ session_id: 'g', hook_event_name: 'UserPromptSubmit', prompt: 'keep it' });
  const r = spawnSync('sh', ['-c', command], { env, input, encoding: 'utf8' });
  assert.deepEqual([r.status, r.stderr], [0, '']);
  assert.deepEqual(JSON.parse(readFileSync(join(data, 'sessions/g/users.json'), 'utf8')), ['keep it']);
});

test('OpenCode directory and npm entrypoints share both APIs', async () => {
  const v2 = (await import('../.opencode/plugins/creole/index.mjs')).default;
  assert.equal(v2, (await import('../.opencode/plugins/creole.mjs')).default);
  assert.equal(typeof v2.setup, 'function');
  assert.equal(typeof v2.server, 'function');
  assert.ok(existsSync(join(root, JSON.parse(read('package.json')).main)));
});

test('Antigravity gets an always-on rule with the exact AGENTS.md body', () => {
  assert.equal(read('.agents/rules/creole.md'), '---\ntrigger: always_on\n---\n\n' + read('AGENTS.md'));
});

test('Codex guards direct edits, never asks PreCompact for output', () => {
  const { hooks } = JSON.parse(read(JSON.parse(read('.codex-plugin/plugin.json')).hooks));
  assert.match(hooks.PreToolUse[0].hooks[0].command, /creole-hook\.mjs/);
  assert.equal(Object.hasOwn(hooks, 'PreCompact'), false);
});
