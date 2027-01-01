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
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const positive = value => Number.isSafeInteger(value) && value > 0;

// Compare the decimal amounts written to JSON exactly, including exponent notation.
function amount(value) {
  const [mantissa, exponent] = String(value).split('e');
  const scale = (mantissa.split('.')[1]?.length ?? 0) - Number(exponent ?? 0);
  return [BigInt(mantissa.replace('.', '')), scale];
}
function withinBudget(candidate, native) {
  const [a, x] = amount(candidate), [b, y] = amount(native);
  return 20n * a * 10n ** BigInt(Math.max(0, y - x)) <= b * 10n ** BigInt(Math.max(0, x - y));
}

function inspect(rows, candidate, complete) {
  if (!Array.isArray(rows) || !rows.length || !digest(candidate)) throw new Error('Missing live measurements');
  const { agent, model, seed } = rows[0];
  if (!['codex', 'opencode', 'grok', 'agy', 'claude'].includes(agent) ||
      typeof model !== 'string' || !model.trim() || model === 'mock' || !Number.isSafeInteger(seed))
    throw new Error('Expected live agent, exact model and integer seed');
  const host = hostClass(agent, rows[0].host_class === 'claude-module' ? 'module' : 'hooks');
  const pairs = new Map(), sessions = new Set();
  for (const row of rows) {
    const id = row.task + '/' + row.run;
    const fail = reason => { throw new Error(id + ' ' + row.arm + ': ' + reason); };
    if (row.source !== 'live' || row.candidate !== candidate) fail('missing or stale candidate identity');
    if (row.agent !== agent || row.model !== model || row.observed_model !== model || row.seed !== seed ||
        !tasks.includes(row.task) || !positive(row.run) || !['native', 'creole'].includes(row.arm)) fail('unmatched run or model');
    const expected = settings(host, row.arm);
    if (row.host_class !== host || row.plain_compact_form !== expected.plain_compact_form ||
        !isDeepStrictEqual(row.effective_env, expected.effective_env)) fail('wrong host or non-default settings');
    if (!digest(row.session_hash) || sessions.has(row.session_hash)) fail('missing or repeated session');
    sessions.add(row.session_hash);
    if (row.status !== 'ok' || row.task_pass !== 1 || row.hard_constraint_violations !== 0) fail('task or constraint failure');
    if (!positive(row.input_tokens) || !positive(row.output_tokens) || !positive(row.total_tokens) ||
        row.input_tokens + row.output_tokens !== row.total_tokens || !Number.isSafeInteger(row.cache_read_tokens) ||
        row.cache_read_tokens < 0 || row.cache_read_tokens > row.input_tokens) fail('incomplete or inconsistent token counts');
    if (!(Number.isFinite(row.cost_usd) && row.cost_usd > 0)) fail('positive reported USD cost required');
    if (row.task === 'long-session-compaction' && !(positive(row.compactions) && row.compactions >= 2))
      fail('two observed compactions required');
    const pair = pairs.get(id) ?? {};
    if (pair[row.arm]) fail('duplicate arm');
    pair[row.arm] = row;
    pairs.set(id, pair);
  }
  const runs = pairs.size / tasks.length;
  if (complete) {
    if (!Number.isInteger(runs) || runs < 3) throw new Error('At least three matched runs per task required');
    for (const task of tasks) for (let run = 1; run <= runs; run++) {
      const id = task + '/' + run;
      const pair = pairs.get(id);
      if (!pair?.native || !pair.creole) throw new Error('Missing pair ' + id);
    }
  }
  const failures = [];
  for (const [id, { native, creole }] of pairs) {
    if (!native || !creole) continue;
    if (BigInt(creole.total_tokens) * 20n > BigInt(native.total_tokens)) failures.push(id + ' tokens');
    if (!withinBudget(creole.cost_usd, native.cost_usd)) failures.push(id + ' cost');
  }
  if (failures.length) throw new Error('Below 95% savings: ' + failures.join(', '));
  return pairs.size;
}

export const checkSavings = (rows, candidate) => inspect(rows, candidate, true);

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
  if (!existsSync(path)) throw new Error('Missing ' + evidence + '. Release blocked until live token and USD savings both reach 95%.');
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error('Expected a regular report of at most 1 MiB');
  return verifyEvidence(JSON.parse(readFileSync(path, 'utf8')), key, sourceHash(dir));
}

async function main(args) {
  if (!args.length) return requireEvidence();
  const [flag, file, privateFile] = args;
  if (flag === '--measure' && args.length === 3 && !('CI' in process.env)) {
    const [, host, out] = args;
    if (!['codex', 'grok', 'opencode', 'agy'].includes(host)) throw new Error('Expected a live benchmark host');
    if (host === 'grok' && process.env.CREOLE_BENCH_ADAPTER !== 'hooks') throw new Error('Confirm the Grok adapter before measuring');
    if (host === 'codex' && !process.env.CREOLE_BENCH_CODEX_HOME) throw new Error('Missing CREOLE_BENCH_CODEX_HOME');
    const batch = [], candidate = sourceHash();
    await runBenchmark(['--agent', host, '--arms', 'native,creole', '--tasks', 'all', '--runs', '3', '--seed', '42', '--out', out], row => {
      batch.push(row);
      inspect(batch, candidate, false); // stop spending at the first invalid row or failed pair
    });
    return checkSavings(batch, candidate);
  }
  if ('CI' in process.env || !((flag === '--check' && args.length === 2) || (flag === '--sign' && args.length === 3)))
    throw new Error('Local only: savings.mjs --check FILE or --sign FILE PRIVATE_KEY');
  const fields = ['source', 'candidate', 'agent', 'model', 'observed_model', 'host_class', 'plain_compact_form', 'effective_env',
    'task', 'seed', 'run', 'arm', 'session_hash', 'status', 'task_pass', 'hard_constraint_violations', 'input_tokens',
    'output_tokens', 'cache_read_tokens', 'total_tokens', 'cost_usd', 'compactions'];
  const rows = readRows(file).map(row => Object.fromEntries(fields.map(key => [key, row[key]])));
  const candidate = sourceHash();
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
    const pairs = await main(process.argv.slice(2));
    console.log('PASS: ' + pairs + ' live pairs each saved at least 95% in total tokens and USD');
  } catch (error) {
    console.error('FAIL: ' + error.message);
    process.exitCode = 1;
  }
}
