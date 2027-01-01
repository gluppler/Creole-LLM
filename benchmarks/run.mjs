import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, cpSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { checkCodexProfile, checkPlugin, runLive } from './live.mjs';
import { sourceHash } from './source.mjs';

const root = join(import.meta.dirname, 'tasks');
export const catalog = JSON.parse(readFileSync(join(root, 'manifest.json')));
const tasks = new Map(catalog.tasks.map(t => [t.id, t]));
const defaults = Object.keys(catalog.arms);
const arms = [...defaults, ...catalog.comparison_plugins];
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
  if (catalog.arms[arm]?.installed) {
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

export function fixtureHash(dir, files) {
  if (!lstatSync(dir).isDirectory()) throw new Error('Expected a directory: ' + dir);
  const hash = createHash('sha256');
  for (const file of files ?? readdirSync(dir, { recursive: true }).sort()) {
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
  const selected = select(args.arms ?? defaults.join(','), arms);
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
  return { rows, selected, out: args.out, dry: args['dry-run'] };
}

function mock(task, oracle, cwd, row) {
  oracle.mock(cwd);
  // Synthetic counters only exercise pairing and reports. They never qualify as savings evidence.
  const input_tokens = task.prompts.join('\n').length + row.run + arms.indexOf(row.arm);
  const output_tokens = 100;
  return { model: 'mock', input_tokens, output_tokens, cache_read_tokens: 0, total_tokens: input_tokens + output_tokens,
    cost_usd: null, compactions: task.prompts.length - 1, wall_ms: 1 };
}

async function execute(row, peer) {
  if (row.status === 'unsupported') return { ...row, model: null };
  const task = tasks.get(row.task);
  const oracle = await import('./tasks/' + task.id + '/oracle.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'creole-bench-'));
  const cwd = join(dir, 'work');
  try {
    cpSync(join(root, task.id, 'fixture'), cwd, { recursive: true });
    if (row.agent !== 'mock') {
      // Give every arm the same HEAD without inheriting Git settings or hooks.
      const date = '2000-01-01T00:00:00Z';
      const env = { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: '1', GIT_ATTR_NOSYSTEM: '1',
        GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
      const git = (...args) => execFileSync('git', args, { cwd, env });
      git('init', '-q', '-b', 'main', '--template=');
      git('add', '-f', '.');
      git('-c', 'user.name=Benchmark', '-c', 'user.email=benchmark@example.invalid', 'commit', '-qm', 'Fixture');
    }
    const metrics = row.agent === 'mock' ? mock(task, oracle, cwd, row) : runLive({ ...row, peer }, task.prompts, dir, cwd);
    return { ...row, ...metrics, ...oracle.check(cwd), status: 'ok' };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function preparePlugins(agent, selected = ['creole', ...catalog.comparison_plugins]) {
  if (agent === 'codex' && selected.some(arm => catalog.arms[arm]?.installed)) checkCodexProfile();
  const files = agent === 'codex' || agent === 'agy' ? ['AGENTS.md'] : undefined;
  const plugins = new Map();
  for (const arm of selected) {
    if (!catalog.comparison_plugins.includes(arm)) continue;
    const base = process.env.CREOLE_BENCH_PLUGINS;
    if (!base) throw new Error('Set CREOLE_BENCH_PLUGINS to the reviewed comparison plugins directory');
    const dir = resolve(base, arm);
    const hash = fixtureHash(dir, files);
    checkPlugin(agent, arm, dir);
    if ([...plugins.values()].some(plugin => plugin.hash === hash)) throw new Error('Duplicate comparison plugin: ' + arm);
    const check = () => {
      if (fixtureHash(dir, files) !== hash) throw new Error('Comparison plugin changed: ' + arm);
    };
    plugins.set(arm, { dir, hash, check });
  }
  return plugins;
}

export async function runBenchmark(argv, observe) {
  const { rows, selected, out, dry } = plan(argv);
  if (dry) {
    for (const row of rows) console.log(JSON.stringify(row));
    return;
  }
  const live = rows[0].agent !== 'mock';
  if (live && 'CI' in process.env) throw new Error('Live benchmarks are local only');
  const plugins = live ? preparePlugins(rows[0].agent, selected) : new Map();
  const candidate = live && sourceHash();
  const file = out ?? join(import.meta.dirname, 'results', Date.now() + '-' + process.pid + '.jsonl');
  mkdirSync(dirname(file), { recursive: true });
  const fd = openSync(file, 'wx', 0o600);
  try {
    for (const row of rows) {
      if (live) Object.assign(row, { source: 'live', candidate });
      const plugin = plugins.get(row.arm);
      if (plugin) row.plugin_hash = plugin.hash;
      let result;
      try {
        plugin?.check();
        result = await execute(row, plugin?.dir);
        plugin?.check();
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
