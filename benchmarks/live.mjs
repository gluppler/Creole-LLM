// Local CLI invocations only. The raw transcript and credentials never enter the results.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { sumCosts } from './cost.mjs';
import { loadUsers, sessionDir } from '../lib/creole-core.mjs';

const root = resolve(import.meta.dirname, '..');

export function checkCodexProfile() {
  const home = process.env.CREOLE_BENCH_CODEX_HOME;
  const file = home && join(home, 'hooks.json');
  const expected = JSON.parse(readFileSync(join(root, 'hooks/codex-hooks.json')));
  if (!file || !existsSync(file) || !isDeepStrictEqual(JSON.parse(readFileSync(file)), expected))
    throw new Error('Set CREOLE_BENCH_CODEX_HOME to a profile with hooks/codex-hooks.json from this checkout as hooks.json');
}

export function checkPlugin(agent, arm, dir) {
  if (agent === 'grok') {
    if (process.env.CREOLE_BENCH_ADAPTER !== 'hooks') throw new Error('Confirm the Grok adapter before measuring');
    const { name } = JSON.parse(readFileSync(join(dir, 'plugin.json')));
    const { hooks } = JSON.parse(readFileSync(join(dir, 'hooks/hooks.json')));
    if (name !== arm || !['SessionStart', 'UserPromptSubmit'].some(event => hooks?.[event]?.some(group =>
      group.hooks?.some(h => h.type === 'command' && h.command?.trim()))))
      throw new Error('Expected a Grok plugin with command hooks: ' + arm);
    return;
  }
  if (!['codex', 'agy', 'opencode'].includes(agent)) throw new Error('Unsupported comparison host: ' + agent);
  const entry = join(dir, agent === 'opencode' ? 'index.mjs' : 'AGENTS.md');
  if (!readFileSync(entry, 'utf8').trim()) throw new Error('Empty comparison plugin: ' + entry);
}

function argsFor({ agent, arm, peer }, model, session, prompt, debug) {
  const plugin = arm === 'native' ? [] : ['--plugin-dir', peer ?? root];
  const resume = session ? ['--resume', session] : [];
  switch (agent) {
    case 'claude':
      return ['--model', model, '--output-format', 'json', '--debug-file', debug,
        '--permission-mode', 'acceptEdits', ...resume, ...plugin, '-p', prompt];
    case 'codex':
      return ['exec', '--sandbox', 'workspace-write', '--model', model, '--skip-git-repo-check', '--json',
        ...(session ? ['resume', session] : []), prompt];
    case 'opencode':
      return ['run', '--standalone', '--format', 'json', '--model', model, ...(session ? ['--session', session] : []), prompt];
    case 'grok':
      return ['--no-auto-update', '--sandbox', 'enabled', '--model', model, '--output-format', 'json',
        ...plugin, ...resume, '-p', prompt];
    case 'agy':
      return ['--sandbox', '--model', model, '--output-format', 'json', ...(session ? ['--conversation', session] : []), '-p', prompt];
  }
}

function environment({ agent, arm, effective_env, peer }, home, cwd, model) {
  mkdirSync(home);
  const env = { HOME: home, PATH: process.env.PATH, ...effective_env };
  const credentials = {
    claude: ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN'],
    codex: ['OPENAI_API_KEY', 'CODEX_API_KEY'], grok: ['XAI_API_KEY'], agy: ['GEMINI_API_KEY'],
    opencode: [{ openai: 'OPENAI_API_KEY', xai: 'XAI_API_KEY', google: 'GEMINI_API_KEY',
      anthropic: 'ANTHROPIC_API_KEY' }[model.split('/')[0]] ?? 'OPENCODE_API_KEY'],
  };
  for (const key of credentials[agent]) if (process.env[key]) env[key] = process.env[key];
  if (agent === 'codex') {
    // Use the same isolated settings in every arm. Never copy sessions, credentials or grant hook trust.
    const profile = process.env.CREOLE_BENCH_CODEX_HOME;
    env.CODEX_HOME = join(home, '.codex');
    mkdirSync(env.CODEX_HOME);
    if (profile && existsSync(join(profile, 'config.toml')))
      copyFileSync(join(profile, 'config.toml'), join(env.CODEX_HOME, 'config.toml'));
    if (arm === 'native') return env;
    if (peer) {
      copyFileSync(join(peer, 'AGENTS.md'), join(env.CODEX_HOME, 'AGENTS.md'));
      return env;
    }
    copyFileSync(join(profile, 'hooks.json'), join(env.CODEX_HOME, 'hooks.json'));
    env.PLUGIN_ROOT = root;
    env.PLUGIN_DATA = join(home, 'data');
  }
  if (arm === 'native') return env;
  if (agent === 'opencode') env.OPENCODE_CONFIG_CONTENT = JSON.stringify({ plugins: [peer ?? join(root, '.opencode/plugins/creole')] });
  if (agent === 'agy' && effective_env.CREOLE_LANGUAGE !== 'off') copyFileSync(join(peer ?? root, 'AGENTS.md'), join(cwd, 'AGENTS.md'));
  return env;
}

function measured(value, cost = false) {
  if (value == null) return null;
  if (!(cost ? Number.isFinite(value) : Number.isSafeInteger(value)) || value < 0)
    throw new Error('Invalid reported measurement');
  return value;
}

function sum(values, cost = false) {
  const checked = values.map(v => measured(v, cost));
  if (checked.includes(null)) return null;
  if (cost) return checked.includes(0) ? null : sumCosts(checked);
  return measured(checked.reduce((a, b) => a + b, 0));
}

function single(name, values) {
  const known = new Set(values.filter(v => v != null));
  if (known.size > 1) throw new Error('Conflicting ' + name);
  return known.values().next().value ?? null;
}

function counts(input, output, cache, total, cost) {
  const calculated = sum([input, output]);
  if (cache != null && input != null && cache > input) throw new Error('Cache exceeds input');
  if (total != null && [input, output, cache].some(n => n > total)) throw new Error('Count exceeds total');
  return {
    input_tokens: measured(input), output_tokens: measured(output), cache_read_tokens: measured(cache),
    total_tokens: measured(single('total tokens', [total, calculated])), cost_usd: measured(cost, true),
  };
}

function aggregate(rows) {
  const totals = {};
  for (const key of ['input_tokens', 'output_tokens', 'cache_read_tokens', 'total_tokens', 'cost_usd'])
    totals[key] = sum(rows.map(r => r[key]), key === 'cost_usd');
  return totals;
}

export function telemetry(agent, text) {
  let events;
  try {
    events = [JSON.parse(text)];
  } catch {
    events = text.trim().split(/\r?\n/).map(line => JSON.parse(line));
  }
  if (events.some(e => e.is_error || e.type === 'turn.failed' || e.type === 'error')) throw new Error(agent + ' reported an error');
  const session = single('sessions', events.flatMap(e => [e.thread_id, e.session_id, e.sessionID, e.conversation_id, e.part?.sessionID]));
  if (session != null && (typeof session !== 'string' || !/^[\w][\w.-]{0,127}$/.test(session)))
    throw new Error('Invalid session ID');
  const labels = [];
  for (const { model, modelID, providerID } of events.flatMap(e => e.part ? [e, e.part] : [e])) {
    for (const label of [model, modelID, providerID]) {
      if (label != null && (typeof label !== 'string' || !label.trim())) throw new Error('Invalid model');
    }
    labels.push(model, providerID && modelID ? providerID + '/' + modelID : modelID);
  }
  const observed_model = single('models', labels);
  const result = events.at(-1);
  const meta = { session, observed_model, compactions: measured(result.compactions) };
  const steps = events.filter(e => e.type === 'step_finish');
  if (events.some(e => e.usage != null && (e !== result || steps.length))) throw new Error('Ambiguous usage');
  if (steps.length) {
    if (!steps.every(e => e.model || e.modelID || e.part?.model || e.part?.modelID)) meta.observed_model = null;
    const rows = steps.map(({ part }) => {
      const t = part.tokens;
      return counts(sum([t.input, t.cache?.read, t.cache?.write]), sum([t.output, t.reasoning]),
        t.cache?.read, t.total, part.cost);
    });
    return { ...meta, ...aggregate(rows) };
  }
  const usage = result.usage ?? {};
  // Codex includes cache reads in input. Claude reports them separately, including cache creation.
  let input = usage.input_tokens;
  const cache = single('cache reads', [usage.cached_input_tokens, usage.cache_read_input_tokens]);
  if (agent === 'claude') input = sum([input, cache ?? 0, usage.cache_creation_input_tokens ?? 0]);
  const cost = single('costs', [result.total_cost_usd, result.cost_usd]);
  return { ...meta, ...counts(input, usage.output_tokens, cache, usage.total_tokens, cost) };
}

export function runLive(row, prompts, dir, cwd) {
  if (!row.peer && !['native', 'creole', 'plain-compact'].includes(row.arm))
    throw new Error('Missing comparison plugin: ' + row.arm);
  const model = process.env.CREOLE_BENCH_MODEL;
  if (!model) throw new Error('Set CREOLE_BENCH_MODEL to the exact model to compare');
  const env = environment(row, join(dir, 'home'), cwd, model);
  const turns = [];
  const start = performance.now();
  for (const [i, prompt] of prompts.entries()) {
    const session = turns.at(-1)?.session;
    if (i && !session) throw new Error('Missing or invalid session ID for resume');
    const debug = join(dir, 'turn-' + i + '.log');
    const args = argsFor(row, model, session, prompt, debug);
    const child = spawnSync(row.agent, args, { cwd, env, encoding: 'utf8', timeout: 1_800_000, maxBuffer: 16 << 20 });
    if (child.error || child.status !== 0) throw new Error(row.agent + ' failed: ' + (child.error?.code ?? child.status));
    const turn = telemetry(row.agent, child.stdout);
    if (session && turn.session !== session) throw new Error('The agent switched sessions');
    if (row.agent === 'claude' && row.arm !== 'native') {
      const log = readFileSync(debug, 'utf8');
      const module = /creole-turn \{/.test(log);
      if (module !== (row.host_class === 'claude-module')) throw new Error('Claude adapter mismatch. Check CREOLE_BENCH_ADAPTER');
      if (module) turn.compactions = log.match(/creole-compaction \{/g)?.length ?? 0;
    }
    if (row.agent === 'codex' && env.PLUGIN_DATA) {
      const path = sessionDir(env.PLUGIN_DATA, turn.session);
      const users = path && loadUsers(path);
      if (users?.length !== i + 1 || users[i] !== prompt) throw new Error('Codex did not record this Creole prompt');
    }
    turns.push(turn);
  }
  const session = turns[0].session;
  const observed = single('models', turns.map(t => t.observed_model));
  return {
    model, wall_ms: Math.round(performance.now() - start),
    observed_model: turns.every(t => t.observed_model) ? observed : null,
    session_hash: session ? createHash('sha256').update(session).digest('hex') : null,
    ...aggregate(turns), compactions: sum(turns.map(t => t.compactions)),
  };
}
