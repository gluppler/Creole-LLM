import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadGraph, loadState, transcriptSource } from '../lib/creole-core.mjs';
import { handle } from '../lib/creole-hooks.mjs';

const graph = '<!-- creole graph v2 · pass 1 · 2026-10-11T00:00:00Z · 130000 tokens -->\nT: Check receipts\nB1: `src/pay.js`: totals\nL: Read code';
function fixture(t, settings = {}) {
  const data = mkdtempSync(join(tmpdir(), 'creole-fail-'));
  t.after(() => rmSync(data, { recursive: true, force: true }));
  const dir = join(data, 'sessions', 's');
  const file = join(data, 'errors.jsonl');
  const transcript = join(data, 'log.jsonl');
  const env = { CLAUDE_PLUGIN_DATA: data, ...settings };
  const call = (hook_event_name, extra) => handle({ session_id: 's', hook_event_name, transcript_path: transcript, ...extra }, env);
  const usage = (tokens, content = '') => {
    writeFileSync(transcript, JSON.stringify({ type: 'assistant', message: { content, usage: { input_tokens: tokens } } }));
    return call('PostToolUse');
  };
  const log = () => existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map(JSON.parse) : [];
  return { data, dir, file, transcript, env, call, usage, log };
}

test('hook failures are quiet, bounded, redacted, and leave corrupt records intact', t => {
  const { dir, file, env, log } = fixture(t);
  const run = (input, overrides) => {
    const p = spawnSync(process.execPath, ['hooks/creole-hook.mjs'], { input, encoding: 'utf8', env: { ...env, ...overrides } });
    assert.deepEqual([p.status, p.stdout, p.stderr], [0, '', '']);
  };
  const event = JSON.stringify({ hook_event_name: 'PostToolUse', session_id: 's' });
  run('bad-FAKEsecret0123456789');
  mkdirSync(dir, { recursive: true });
  const state = join(dir, 'state.json');
  writeFileSync(state, 'bad-FAKEsecret');
  run(event);
  assert.equal(readFileSync(state, 'utf8'), 'bad-FAKEsecret');
  writeFileSync(state, '{}');
  mkdirSync(join(dir, 'users.lock'));
  run(event);
  assert.deepEqual(log().map(e => [e.hook, e.message]), [['unknown', 'invalid JSON'], ['PostToolUse', 'invalid JSON'], ['PostToolUse', 'session busy']]);
  assert.ok(log().every(e => e.event === 'hook_error' && Date.parse(e.time)));
  assert.doesNotMatch(readFileSync(file, 'utf8'), /secret/);
  writeFileSync(file, '{"prior":"é"}\n'.repeat(6000));
  run('bad');
  assert.ok(readFileSync(file).length <= 65536);
  assert.ok(log().length > 100 && log().at(-1).event === 'hook_error');
  run('bad', { CLAUDE_PLUGIN_DATA: state }); // a file instead of a directory
});

test('a readable transcript grounds paths in messages or tools, never in the proposed graph', t => {
  const { call, usage, dir, transcript } = fixture(t);
  assert.ok(usage(130000, 'Reviewed files.\n' + graph));
  assert.match(call('Stop', { last_assistant_message: graph }).reason, /not in the conversation.*src\/pay.js/);
  assert.equal(loadGraph(dir), null);
  writeFileSync(transcript, [
    { type: 'response_item', payload: { type: 'function_call', arguments: '{"path":"src/pay.js"}' } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ text: 'receipt' }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', content: 'totals' }] } },
  ].map(e => JSON.stringify(e)).join('\n'));
  assert.match(transcriptSource(transcript), /src\/pay.js.*receipt.*totals/s);
  assert.ok(call('Stop', { last_assistant_message: graph, stop_hook_active: true }).systemMessage);
  const missing = fixture(t);
  assert.ok(missing.call('Stop', { last_assistant_message: graph }).systemMessage);
});

test('fallback stops after exactly two rejected requests including the correction, only when enabled', t => {
  for (const enabled of [false, true]) {
    const { call, usage, dir, log } = fixture(t, enabled ? { CREOLE_FALLBACK: 'on' } : {});
    assert.ok(usage(130000));
    assert.equal(call('Stop', { last_assistant_message: 'no graph' }).decision, 'block');
    assert.equal(log().length, 0);
    assert.equal(call('Stop', { last_assistant_message: 'no graph', stop_hook_active: true }), null);
    assert.equal(Boolean(loadState(dir).fallback), enabled);
    for (let i = 0; i < 2; i++) {
      assert.equal(usage(10000), null);
      assert.equal(Boolean(usage(130000)), !enabled);
      call('Stop', { last_assistant_message: 'no graph', stop_hook_active: true });
    }
    assert.deepEqual(log().map(x => [x.event, x.reason]), enabled ? [['fallback_tripped', 'rejections']] : []);
  }
});

test('a valid retry resets rejections, healthy restores reset degradation, two later gaps trip once', t => {
  const { call, usage, dir, log } = fixture(t, { CREOLE_FALLBACK: 'on' });
  assert.ok(usage(130000, 'Read src/pay.js'));
  assert.equal(call('Stop', {}).decision, 'block');
  call('Stop', { last_assistant_message: graph, stop_hook_active: true });
  assert.equal(loadState(dir).rejections, 0);
  const restore = value => {
    writeFileSync(join(dir, 'users.json'), value);
    call('SessionStart', { source: 'compact' });
  };
  restore('bad');
  restore('[]');
  restore('bad');
  assert.equal(log().length, 0);
  restore('bad');
  restore('bad');
  assert.deepEqual(log().map(x => x.reason), ['degraded']);
  assert.equal(usage(5000), null);
  assert.equal(usage(130000), null);
  assert.doesNotMatch(call('SubagentStart').hookSpecificOutput.additionalContext, /src\/pay.js/);
});

test('a subagent cannot introduce an unsupported path through a delta', t => {
  const { call, dir, transcript } = fixture(t);
  call('Stop', { last_assistant_message: graph });
  const delta = '<!-- creole delta v2 · pass 2 · 2026-10-11T00:01:00Z · 130000 tokens -->\n+ B2: `src/other.js`: refund\nL: Read code';
  const event = { agent_id: 'worker', last_assistant_message: delta, agent_transcript_path: transcript };
  const save = text => writeFileSync(transcript, JSON.stringify({ type: 'assistant', isSidechain: true, message: { content: text } }));
  save(delta);
  assert.match(call('SubagentStop', event).reason, /not in the conversation/);
  assert.equal(loadGraph(dir).pass, 1);
  save('Read src/other.js\n' + delta);
  assert.equal(call('SubagentStop', event), null);
  assert.equal(loadGraph(dir).pass, 2);
});
