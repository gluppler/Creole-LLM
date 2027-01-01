import { createHash } from 'node:crypto';
import { closeSync, cpSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { runLive } from './live.mjs';
import { sourceHash } from './source.mjs';

const root = join(import.meta.dirname, 'tasks');
export const catalog = JSON.parse(readFileSync(join(root, 'manifest.json')));
const tasks = new Map(catalog.tasks.map(t => [t.id, t]));
const arms = Object.keys(catalog.arms);
const hosts = catalog.arms['plain-compact'].hosts;

export function hostClass(agent, adapter) {
  if (agent === 'mock' || (agent === 'claude' && adapter === 'module')) return 'claude-module';
  if (['codex', 'cursor', 'qoder'].includes(agent) || (['claude', 'grok'].includes(agent) && adapter === 'hooks'))
    return 'command-hook';
  if (agent === 'agy') return 'instruction';
  return ['omp', 'pi', 'opencode'].includes(agent) ? agent : 'unknown';
}

export function settings(host, arm, env = {}) {
  const form = hosts[host];
  const effective_env = {};
  if (arm !== 'native') {
    // Only record recognized settings. Never serialize the caller's environment.
    for (const key of ['LANGUAGE', 'WIKI', 'LANGUAGE_TIER', 'ACTIVATE_TOKENS', 'CODEX_MODE', 'MAX_WORDS',
      'HEADROOM_TOKENS', 'THRESHOLD_PERCENT', 'CONTEXT_WINDOW_TOKENS', 'WRITE_GUARD', 'FALLBACK', 'AUTO_COMPACT']) {
      const name = 'CREOLE_' + key;
      if (env[name] !== undefined) effective_env[name] = env[name];
    }
    if (arm === 'plain-compact') Object.assign(effective_env, form?.env);
  }
  const info = { host_class: host, plain_compact_form: form?.plain_compact_form ?? null, effective_env };
  if (arm === 'plain-compact' && !form)
    return { ...info, status: 'unsupported', unsupported_reason: catalog.arms[arm].unsupported_reason };
  return info;
}

export function fixtureHash(dir) {
  const hash = createHash('sha256');
  for (const file of readdirSync(dir, { recursive: true }).sort()) {
    const path = join(dir, file);
    const stat = lstatSync(path);
    if (stat.isDirectory()) continue;
    if (!stat.isFile()) throw new Error('Expected a regular file: ' + path);
    hash.update(file.replaceAll('\\', '/')).update('\0').update(readFileSync(path)).update('\0');
  }
  return hash.digest('hex');
}

function select(list, choices) {
  const items = list.split(',');
  if (new Set(items).size !== items.length || items.some(item => !choices.includes(item)))
    throw new Error('Expected unique names from ' + choices.join(', '));
  return items;
}

function plan(argv) {
  const string = { type: 'string' };
  const { values: args } = parseArgs({ args: argv, options: {
    agent: string, arms: string, tasks: string, runs: string, seed: string, out: string, 'dry-run': { type: 'boolean' },
  }, allowNegative: false });
  const agent = args.agent ?? 'mock';
  if (!['mock', 'claude', 'codex', 'grok', 'opencode', 'agy'].includes(agent)) throw new Error('Unknown agent: ' + agent);
  const runs = Number(args.runs ?? 1);
  const seed = Number(args.seed ?? 42);
  if (!Number.isSafeInteger(runs) || runs < 1 || !Number.isSafeInteger(seed) || args.seed === '')
    throw new Error('Expected positive integer --runs and integer --seed');
  const selected = select(args.arms ?? arms.join(','), arms);
  const ids = !args.tasks || args.tasks === 'all' ? [...tasks.keys()] : select(args.tasks, [...tasks.keys()]);
  for (const id of ids) {
    if (!/^[a-z0-9-]+$/.test(id) || fixtureHash(join(root, id)) !== tasks.get(id).sha256)
      throw new Error('Fixture hash mismatch: ' + id);
  }
  const host = hostClass(agent, process.env.CREOLE_BENCH_ADAPTER ?? (agent === 'claude' ? 'module' : null));
  const rows = [];
  for (let run = 1; run <= runs; run++) {
    for (const task of ids) {
      const order = selected.map(arm => [createHash('sha256').update(JSON.stringify([seed, run, task, arm])).digest('hex'), arm]);
      for (const [, arm] of order.sort()) {
        rows.push({ agent, task, arm, run, seed, ...settings(host, arm, agent === 'mock' ? {} : process.env) });
      }
    }
  }
  return { rows, out: args.out, dry: args['dry-run'] };
}

function mock(task, oracle, cwd, row) {
  oracle.mock(cwd);
  // Synthetic counters only exercise pairing and reports. They never qualify as savings evidence.
  const input_tokens = task.prompts.join('\n').length + row.run + arms.indexOf(row.arm);
  const output_tokens = 100;
  return { model: 'mock', input_tokens, output_tokens, cache_read_tokens: 0, total_tokens: input_tokens + output_tokens,
    cost_usd: null, compactions: task.prompts.length - 1, wall_ms: 1 };
}

async function execute(row) {
  if (row.status === 'unsupported') return { ...row, model: null };
  const task = tasks.get(row.task);
  const oracle = await import('./tasks/' + task.id + '/oracle.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'creole-bench-'));
  const cwd = join(dir, 'work');
  try {
    cpSync(join(root, task.id, 'fixture'), cwd, { recursive: true });
    const metrics = row.agent === 'mock' ? mock(task, oracle, cwd, row) : runLive(row, task.prompts, dir, cwd);
    return { ...row, ...metrics, ...oracle.check(cwd), status: 'ok' };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function runBenchmark(argv, observe) {
  const { rows, out, dry } = plan(argv);
  if (dry) {
    for (const row of rows) console.log(JSON.stringify(row));
    return;
  }
  if (rows[0].agent !== 'mock' && 'CI' in process.env) throw new Error('Live benchmarks are local only');
  const live = rows[0].agent !== 'mock';
  const candidate = live && sourceHash();
  const file = out ?? join(import.meta.dirname, 'results', Date.now() + '-' + process.pid + '.jsonl');
  mkdirSync(dirname(file), { recursive: true });
  const fd = openSync(file, 'wx', 0o600);
  try {
    for (const row of rows) {
      if (live) Object.assign(row, { source: 'live', candidate });
      let result;
      try {
        result = await execute(row);
      } catch (error) {
        writeFileSync(fd, JSON.stringify({ ...row, status: 'error', model: null, task_pass: 0 }) + '\n');
        throw error;
      }
      writeFileSync(fd, JSON.stringify(result) + '\n');
      observe?.(result);
      if (result.task_pass === 0) process.exitCode = 1;
    }
  } finally {
    closeSync(fd);
  }
  if (live && candidate !== sourceHash()) throw new Error('Candidate changed during benchmarking');
  console.log(rows.length + ' records in ' + file);
}

if (import.meta.main) runBenchmark(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
