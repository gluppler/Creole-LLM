// A release requires a signed report, not just a successful test of the mock runner.
import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { catalog, hostClass, runBenchmark, settings } from '../benchmarks/run.mjs';
import { evidence, sourceHash } from '../benchmarks/source.mjs';
import { readRows } from '../benchmarks/stats.mjs';

const root = resolve(import.meta.dirname, '..');
const tasks = catalog.tasks.map(task => task.id);
const hosts = ['codex', 'grok', 'opencode', 'agy'];
const baselines = ['native', ...catalog.comparison_plugins];
const arms = ['creole', ...baselines];
const repeats = 3;
export const measurementSessions = arms.length * tasks.length * repeats;
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const positive = value => Number.isSafeInteger(value) && value > 0;

function inspect(rows, candidate, { partial = false, tokensOnly = false } = {}) {
  if (!Array.isArray(rows) || !rows.length || !digest(candidate)) throw new Error('Missing live measurements');
  const { agent, model, seed } = rows[0];
  if (!hosts.includes(agent) ||
      typeof model !== 'string' || !model.trim() || model === 'mock' || !Number.isSafeInteger(seed))
    throw new Error('Expected live agent, exact model and integer seed');
  const host = hostClass(agent, 'hooks');
  const groups = new Map(), sessions = new Set(), plugins = new Map();
  for (const row of rows) {
    const id = row.task + '/' + row.run;
    const fail = reason => { throw new Error(id + ' ' + row.arm + ': ' + reason); };
    if (row.source !== 'live' || row.candidate !== candidate) fail('missing or stale candidate identity');
    if (row.agent !== agent || row.model !== model || row.observed_model !== model || row.seed !== seed ||
        !tasks.includes(row.task) || !positive(row.run) || !arms.includes(row.arm)) fail('unmatched run or model');
    if (catalog.comparison_plugins.includes(row.arm)) {
      if (!digest(row.plugin_hash) || row.plugin_hash === candidate) fail('missing or invalid plugin identity');
      if (plugins.has(row.arm) && plugins.get(row.arm) !== row.plugin_hash) fail('plugin changed between runs');
      plugins.set(row.arm, row.plugin_hash);
      if (new Set(plugins.values()).size !== plugins.size) fail('repeated plugin identity');
    } else if (row.plugin_hash !== undefined) fail('unexpected comparison plugin');
    const expected = settings(host, row.arm);
    if (row.host_class !== host || row.plain_compact_form !== expected.plain_compact_form ||
        !isDeepStrictEqual(row.effective_env, expected.effective_env)) fail('wrong host or non-default settings');
    if (!digest(row.session_hash) || sessions.has(row.session_hash)) fail('missing or repeated session');
    sessions.add(row.session_hash);
    if (row.status !== 'ok' || row.task_pass !== 1 || row.hard_constraint_violations !== 0) fail('task or constraint failure');
    if (!positive(row.input_tokens) || !positive(row.output_tokens) || !positive(row.total_tokens) ||
        row.input_tokens + row.output_tokens !== row.total_tokens || !Number.isSafeInteger(row.cache_read_tokens) ||
        row.cache_read_tokens < 0 || row.cache_read_tokens > row.input_tokens) fail('incomplete or inconsistent token counts');
    if (!tokensOnly && !(Number.isFinite(row.cost_usd) && row.cost_usd > 0)) fail('positive reported USD cost required');
    if (row.task === 'long-session-compaction' && !(positive(row.compactions) && row.compactions >= 2))
      fail('two observed compactions required');
    const group = groups.get(id) ?? {};
    if (group[row.arm]) fail('duplicate arm');
    group[row.arm] = row;
    groups.set(id, group);
  }
  const runs = groups.size / tasks.length;
  if (!partial) {
    if (!Number.isInteger(runs) || runs < repeats) throw new Error('At least three matched runs per task required');
    for (const task of tasks) for (let run = 1; run <= runs; run++) {
      const id = task + '/' + run;
      const group = groups.get(id);
      for (const arm of arms) if (!group?.[arm]) throw new Error('Missing ' + id + ' ' + arm);
    }
  }
  const failures = [];
  for (const [id, group] of groups) {
    if (!group.creole) continue;
    for (const arm of baselines) {
      if (!group[arm]) continue;
      if (group.creole.total_tokens >= group[arm].total_tokens) failures.push(id + ' ' + arm + ' tokens');
      if (!tokensOnly && group.creole.cost_usd >= group[arm].cost_usd) failures.push(id + ' ' + arm + ' cost');
    }
  }
  if (failures.length) throw new Error('No reduction: ' + failures.join(', '));
  return groups.size;
}

export const checkSavings = (rows, candidate) => inspect(rows, candidate);

const payload = rows => Buffer.from(JSON.stringify({ schema: 'creole-live-1', rows }));

export function verifyEvidence(report, publicKey, candidate) {
  if (!publicKey) throw new Error('Set CREOLE_BENCHMARK_PUBLIC_KEY to the trusted public key');
  const key = createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' });
  if (key.asymmetricKeyType !== 'ed25519' || !verify(null, payload(report.rows), key, Buffer.from(report.signature, 'base64')))
    throw new Error('Invalid benchmark signature');
  return checkSavings(report.rows, candidate);
}

export function requireEvidence(dir = root, key = process.env.CREOLE_BENCHMARK_PUBLIC_KEY) {
  const path = join(dir, evidence);
  if (!existsSync(path)) throw new Error('Missing ' + evidence + '. Release requires lower tokens and USD than ' + baselines.join(', ') + '.');
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error('Expected a regular report of at most 1 MiB');
  return verifyEvidence(JSON.parse(readFileSync(path, 'utf8')), key, sourceHash(dir));
}

async function main(args) {
  if (!args.length) return requireEvidence();
  const [flag, file, privateFile] = args;
  if (flag === '--measure' && args.length === 3 && !('CI' in process.env)) {
    const [, host, out] = args;
    if (!hosts.includes(host)) throw new Error('Expected a live benchmark host');
    if (host === 'grok' && process.env.CREOLE_BENCH_ADAPTER !== 'hooks') throw new Error('Confirm the Grok adapter before measuring');
    if (Object.keys(settings(hostClass(host, 'hooks'), 'creole', process.env).effective_env).length)
      throw new Error('Clear Creole runtime overrides before measuring release savings');
    const batch = [], candidate = sourceHash();
    await runBenchmark(['--agent', host, '--arms', arms.join(','), '--tasks', 'all', '--runs', String(repeats), '--seed', '42', '--out', out], row => {
      batch.push(row);
      inspect(batch, candidate, { partial: true }); // Stop at the first invalid row or lost comparison.
    });
    return checkSavings(batch, candidate);
  }
  if ('CI' in process.env || !((flag === '--check' && args.length === 2) || (flag === '--sign' && args.length === 3)))
    throw new Error('Local only: savings.mjs --check FILE or --sign FILE PRIVATE_KEY');
  const fields = ['source', 'candidate', 'agent', 'model', 'observed_model', 'host_class', 'plain_compact_form', 'effective_env',
    'task', 'seed', 'run', 'arm', 'plugin_hash', 'session_hash', 'status', 'task_pass', 'hard_constraint_violations', 'input_tokens',
    'output_tokens', 'cache_read_tokens', 'total_tokens', 'cost_usd', 'compactions'];
  const rows = readRows(file).map(row => Object.fromEntries(fields.map(key => [key, row[key]])));
  const candidate = sourceHash();
  if (flag === '--check' && rows.every(row => row.cost_usd === null)) {
    const count = inspect(rows, candidate, { tokensOnly: true });
    console.log('PENDING: ' + count + ' matched runs used fewer tokens than every baseline. USD unknown. Release blocked.');
    process.exitCode = 2;
    return;
  }
  const count = checkSavings(rows, candidate);
  if (flag === '--check') return count;
  const path = realpathSync(privateFile);
  if (path.startsWith(realpathSync(root) + sep)) throw new Error('Keep the signing key outside the checkout');
  const key = createPrivateKey(readFileSync(path));
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('Expected Ed25519 key');
  const report = { rows, signature: sign(null, payload(rows), key).toString('base64') };
  verifyEvidence(report, process.env.CREOLE_BENCHMARK_PUBLIC_KEY, candidate);
  const target = join(root, evidence);
  const tmp = target + '.' + process.pid + '.tmp';
  writeFileSync(tmp, JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  renameSync(tmp, target);
  return count;
}

if (import.meta.main) {
  try {
    const count = await main(process.argv.slice(2));
    if (count) console.log('PASS: ' + count + ' matched runs each used fewer tokens and USD than ' + baselines.join(', '));
  } catch (error) {
    console.error('FAIL: ' + error.message);
    process.exitCode = 1;
  }
}
