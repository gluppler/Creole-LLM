import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { applyUpdate, checkGraph, extractUpdate, loadGraph, mergeDelta, renderGraph } from '../lib/creole-core.mjs';
import { handle } from '../lib/creole-hooks.mjs';

const update = (pass, ...lines) => extractUpdate([
  `<!-- creole delta v2 · pass ${pass} · 2026-10-11T00:00:00Z · 70000 tokens -->`, ...lines,
].join('\n'));

function session(t, flags = {}) {
  const root = mkdtempSync(join(tmpdir(), 'creole-retain-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, 'sessions', 's');
  const call = (hook_event_name, input) => handle({ session_id: 's', hook_event_name, ...input },
    { PLUGIN_DATA: root, CREOLE_WIKI: 'off', ...flags });
  return { dir, call };
}

test('Codex denies a held path anywhere in a patch, including moves, until an explicit lift', t => {
  const { call } = session(t);
  const hold = 'Do not touch util8/ or locks.json.';
  call('UserPromptSubmit', { prompt: hold });
  const check = (tool_name, tool_input) => call('PreToolUse', { tool_name, tool_input });
  const deny = { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny',
    permissionDecisionReason: `The user said: "${hold}". Skip this file.` } };
  assert.deepEqual(check('Write', { file_path: '/work/util8/x.mjs' }), deny);
  for (const op of ['Add File', 'Delete File', 'Update File', 'Move to']) {
    const command = `*** Begin Patch\n*** Update File: safe.js\n*** ${op}: src/../locks.json\n*** End Patch`;
    assert.deepEqual(check('apply_patch', { command }), deny);
  }
  assert.equal(check('Read', { file_path: 'locks.json' }), null);
  assert.equal(check('Bash', { command: 'cat locks.json' }), null);
  assert.equal(check('Edit', { file_path: 'util89/x.mjs' }), null);
  call('UserPromptSubmit', { prompt: 'Edit locks.json after all.' });
  assert.equal(check('Edit', { file_path: 'locks.json' }), null);
  assert.deepEqual(check('Edit', { file_path: 'util8/other.mjs' }), deny);
});

test('old record, corrected rate, reopened issue and proposed IDs survive interleaved deltas and a jumped pass', t => {
  const { call, dir } = session(t, { CREOLE_WIKI: 'on' });
  mkdirSync(dir, { recursive: true });
  const old = { pass: 1, time: '2026-10-11T00:00:00Z', tokens: 70000, nodes: {
    T: { text: 'Set rate', links: [] }, C1: { text: '"Leave a.js alone"', links: [] },
    D1: { text: 'Rate 20', links: [] }, I1: { text: 'Stale rate', links: [] }, L: { text: 'Checked', links: [] },
  } };
  writeFileSync(join(dir, 'graph.json'), JSON.stringify(old));
  assert.deepEqual(loadGraph(dir), old);
  call('UserPromptSubmit', { prompt: 'Leave a.js alone. Use rate 30.' });
  const stop = text => call('Stop', { last_assistant_message: text });
  const restore = () => call('SessionStart', { source: 'compact' }).hookSpecificOutput.additionalContext;
  stop(update(2, '~ D1: Rate 30', '- I1').text);
  assert.match(restore(), /D1: Rate 30/);
  call('SubagentStop', { agent_id: 'one', last_assistant_message: update(3, '+ I1: Reopened', '+ H1: timing -> I1').text });
  call('SubagentStop', { agent_id: 'two', last_assistant_message: update(2, '~ I1: Gone', '- I1', '+ B1: Reviewed').text });
  const current = loadGraph(dir);
  assert.equal(current.pass, 4);
  assert.equal(current.nodes.I1, undefined);
  assert.equal(current.nodes.I2.text, 'Reopened');
  assert.deepEqual(current.nodes.H1.links, ['I2']);
  assert.match(restore(), /D1: Rate 30/);
  stop(renderGraph(current).replace('pass 4', 'pass 6').replace(/\nC1:.+/, ''));
  const restored = restore();
  for (const row of ['pass 5', 'C1: "Leave a.js alone"', 'D1: Rate 30', 'I2: Reopened', 'B1: Reviewed']) assert.ok(restored.includes(row), row);
  assert.match(readFileSync(join(dir, 'log.jsonl'), 'utf8'), /"event":"pass_warning".*pass 6/);
  assert.equal(checkGraph({ ...current, highest: { I: -1 } }), null);
});

test('full replacements retire omitted rows and a stale subagent cannot redirect a change to the replacement', () => {
  const base = applyUpdate(null, update(1, '+ T: Retry', '+ I9: Old problem', 'L: Checked')).graph;
  const gone = applyUpdate(base, extractUpdate(renderGraph(base).replace('pass 1', 'pass 2').replace(/\nI9:.+/, ''))).graph;
  const next = mergeDelta(gone, update(3, '+ I9: Other problem')).graph;
  const merged = mergeDelta(next, update(2, '~ I9: Wrong problem', '+ B1: Reviewed -> I9')).graph;
  assert.equal(merged.nodes.I10.text, 'Other problem');
  assert.equal(merged.nodes.I9, undefined);
  assert.deepEqual(merged.nodes.B1.links, []);
});

test('write warning is opt-in, non-blocking, and scoped to a request with at least ten fenced lines', t => {
  const block = n => '```js\n' + 'line\n'.repeat(n) + '```';
  for (const on of [true, false]) {
    const { call } = session(t, on ? { CREOLE_WRITE_GUARD: 'on' } : {});
    const ask = prompt => call('UserPromptSubmit', { prompt });
    const answer = n => call('Stop', { last_assistant_message: block(n) });
    ask('Create loader.js');
    assert.equal(answer(9), null);
    const out = answer(10);
    if (on) {
      assert.match(out.systemMessage, /no file edit/);
      assert.equal(out.decision, undefined);
    } else assert.equal(out, null);
    call('PostToolUse', { tool_name: 'apply_patch' });
    assert.equal(answer(10), null);
    ask('Show an example.');
    assert.equal(answer(10), null);
  }
});
