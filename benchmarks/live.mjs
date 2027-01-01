// Local CLI invocations only. The raw transcript and credentials never enter the results.
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');

function argsFor({ agent, arm }, model, session, prompt, debug) {
  const plugin = arm === 'native' ? [] : ['--plugin-dir', root];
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

function environment({ agent, arm, effective_env }, home, cwd) {
  mkdirSync(home);
  const env = { HOME: home, PATH: process.env.PATH, ...effective_env };
  for (const key of ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'OPENAI_API_KEY', 'CODEX_API_KEY',
    'XAI_API_KEY', 'GEMINI_API_KEY', 'OPENCODE_API_KEY']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  if (arm === 'native') return env;
  if (agent === 'codex') {
    // Hook approval belongs to the user. Never grant trust or edit a global Codex profile here.
    const profile = process.env.CREOLE_BENCH_CODEX_HOME;
    if (!profile || !existsSync(join(profile, 'hooks.json'))) throw new Error('Set CREOLE_BENCH_CODEX_HOME to an isolated profile with trusted Creole hooks');
    env.CODEX_HOME = resolve(profile);
    env.PLUGIN_ROOT = root;
    env.PLUGIN_DATA = join(home, 'data');
  }
  if (agent === 'opencode') env.OPENCODE_CONFIG_CONTENT = JSON.stringify({ plugins: [join(root, '.opencode/plugins/creole')] });
  if (agent === 'agy' && effective_env.CREOLE_LANGUAGE !== 'off') copyFileSync(join(root, 'AGENTS.md'), join(cwd, 'AGENTS.md'));
  return env;
}

export function telemetry(agent, text) {
  let events;
  try {
    events = [JSON.parse(text)];
  } catch {
    events = text.trim().split(/\r?\n/).map(line => JSON.parse(line));
  }
  if (events.some(e => e.is_error || e.type === 'turn.failed' || e.type === 'error')) throw new Error(agent + ' reported an error');
  const session = events.find(e => e.thread_id || e.session_id || e.sessionID || e.conversation_id);
  const result = events.at(-1);
  const steps = events.filter(e => e.type === 'step_finish').map(e => e.part);
  const usage = result.usage ?? {};
  // Codex includes cache reads in input. Claude reports them separately, including cache creation.
  let input = usage.input_tokens, output = usage.output_tokens;
  const cache = usage.cached_input_tokens ?? usage.cache_read_input_tokens;
  if (agent === 'claude') input += (cache ?? 0) + (usage.cache_creation_input_tokens ?? 0);
  const sum = fn => steps.reduce((n, step) => n + fn(step), 0);
  const number = x => Number.isFinite(x) && x >= 0 ? x : null;
  if (steps.length) {
    input = sum(s => s.tokens.input + s.tokens.cache.read + s.tokens.cache.write);
    output = sum(s => s.tokens.output + s.tokens.reasoning);
  }
  return {
    session: session?.thread_id ?? session?.session_id ?? session?.sessionID ?? session?.conversation_id,
    input_tokens: number(input), output_tokens: number(output),
    cache_read_tokens: number(steps.length ? sum(s => s.tokens.cache.read) : cache),
    total_tokens: number(usage.total_tokens ?? (input + output)),
    cost_usd: number(steps.length ? sum(s => s.cost) : result.total_cost_usd ?? result.cost_usd),
    compactions: number(result.compactions),
  };
}

export function runLive(row, prompts, dir, cwd) {
  const model = process.env.CREOLE_BENCH_MODEL;
  if (!model) throw new Error('Set CREOLE_BENCH_MODEL to the exact model to compare');
  const env = environment(row, join(dir, 'home'), cwd);
  const turns = [];
  const start = performance.now();
  for (const [i, prompt] of prompts.entries()) {
    const session = turns.at(-1)?.session;
    if (i && (!session || !/^[\w.-]+$/.test(session))) throw new Error('Missing or invalid session ID for resume');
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
    turns.push(turn);
  }
  if (row.agent === 'codex' && row.arm !== 'native' && !existsSync(join(env.PLUGIN_DATA, 'sessions')))
    throw new Error('Codex did not record a Creole session');
  const result = { model, wall_ms: Math.round(performance.now() - start) };
  for (const key of ['input_tokens', 'output_tokens', 'cache_read_tokens', 'total_tokens', 'cost_usd', 'compactions']) {
    result[key] = turns.some(t => t[key] === null) ? null : turns.reduce((n, t) => n + t[key], 0);
  }
  return result;
}
