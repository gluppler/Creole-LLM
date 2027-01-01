import { readFileSync, writeFileSync } from 'node:fs';
import catalog from './tasks/manifest.json' with { type: 'json' };

const resamples = 10_000;
const metrics = ['input_tokens', 'output_tokens', 'cache_read_tokens', 'total_tokens', 'cost_usd',
  'task_pass', 'hard_constraint_violations', 'compactions', 'wall_ms'];
const baselines = ['native', 'plain-compact', ...catalog.comparison_plugins];

export function readRows(file) {
  return readFileSync(file, 'utf8').split(/\r?\n/).filter(line => line.trim()).map(line => JSON.parse(line));
}

function validate(row) {
  const label = value => typeof value === 'string' && value.trim();
  if (!label(row?.agent) || !label(row.host_class) || !label(row.task) ||
      !(row.model === null || label(row.model)) ||
      !(row.plain_compact_form === null || label(row.plain_compact_form)) ||
      !Number.isSafeInteger(row.run) || !Number.isSafeInteger(row.seed) ||
      !['creole', ...baselines].includes(row.arm) || !['ok', 'error', 'unsupported'].includes(row.status))
    throw new Error('Invalid benchmark row or missing pairing key');
  if (row.status === 'unsupported' && !label(row.unsupported_reason)) throw new Error('Missing unsupported_reason');
  for (const key of metrics) {
    const value = row[key];
    if (value != null && (!Number.isFinite(value) || value < 0 || (key === 'task_pass' && ![0, 1].includes(value))))
      throw new Error(`Invalid ${key}`);
  }
}

function measured(pairs, key) {
  return pairs.filter(([a, b]) => a[key] != null && b[key] != null);
}

function savings(pairs, key) {
  let saved = 0, baseline = 0;
  for (const [a, b] of measured(pairs, key)) {
    saved += b[key] - a[key];
    baseline += b[key];
  }
  return baseline ? 100 * saved / baseline : null;
}

function estimate(pairs, key, seed) {
  const strata = Map.groupBy(measured(pairs, key), ([a]) => a.task);
  const groups = Array.from(strata.values(), rows => rows.map(([a, b]) => a[key] - b[key]));
  const values = groups.flat();
  const n = values.length;
  const sum = values.reduce((a, b) => a + b, 0);
  const result = { n, delta: n ? sum / n : null, ci95: null, p: null };
  if (!n) return { ...result, status: 'unavailable' };
  if (groups.some(group => group.length < 2)) return { ...result, status: 'not powered' };

  // Keep each task's weight fixed when resampling pooled pairs.
  let state = seed >>> 0;
  const random = () => ((state = (Math.imul(1664525, state) + 1013904223) >>> 0) / 2 ** 32);
  const means = new Float64Array(resamples);
  for (let i = 0; i < resamples; i++) {
    let total = 0;
    for (const group of groups) {
      for (let j = 0; j < group.length; j++) total += group[Math.floor(random() * group.length)];
    }
    means[i] = total / n;
  }
  means.sort();
  result.ci95 = [means[249], means[9749]];

  const nonzero = values.filter(value => value !== 0);
  const exact = nonzero.length <= 13;
  const trials = exact ? 2 ** nonzero.length : resamples;
  const tolerance = Number.EPSILON * n * values.reduce((acc, d) => acc + Math.abs(d), 0);
  let extreme = 0;
  for (let i = 0; i < trials; i++) {
    let flipped = 0;
    for (let j = 0; j < nonzero.length; j++) {
      const negate = exact ? (i >> j) & 1 : random() < 0.5;
      flipped += negate ? -nonzero[j] : nonzero[j];
    }
    if (Math.abs(flipped) >= Math.abs(sum) - tolerance) extreme++;
  }
  result.p = exact ? extreme / trials : (extreme + 1) / (trials + 1);
  return { ...result, status: exact ? 'exact' : 'Monte Carlo' };
}

export function summarize(rows, seed = 42) {
  if (!Number.isSafeInteger(seed)) throw new Error('Expected an integer seed');
  if (!rows.length) throw new Error('Empty benchmark');
  const counts = { ok: 0, error: 0, unsupported: 0 };
  for (const row of rows) {
    validate(row);
    counts[row.status]++;
  }
  const unsupported = rows.filter(r => r.status === 'unsupported');
  const errors = rows.filter(r => r.status === 'error');
  const comparisons = [], unmatched = [];
  const hosts = Map.groupBy(rows, r => JSON.stringify([r.agent, r.model, r.host_class, r.plain_compact_form, r.source, r.candidate]));
  for (const host of hosts.values()) {
    const { agent, model, host_class, plain_compact_form, candidate } = host[0];
    const identity = { agent, model, host_class, plain_compact_form, candidate };
    const runs = Map.groupBy(host, r => JSON.stringify([r.task, r.run, r.seed]));
    const attempts = [];
    for (const run of runs.values()) {
      const arms = new Map(run.map(row => [row.arm, row]));
      if (arms.size !== run.length) throw new Error('Duplicate benchmark arm for the same run and seed');
      attempts.push(arms);
    }
    for (const baseline of baselines) {
      if (!rows.some(row => row.arm === baseline)) continue;
      const versions = new Set(host.filter(row => row.arm === baseline).map(row => row.plugin_hash));
      if (versions.size > 1) throw new Error('Comparison plugin changed: ' + baseline);
      const pairs = [];
      for (const arms of attempts) {
        const a = arms.get('creole'), b = arms.get(baseline);
        if (a?.status === 'unsupported' || b?.status === 'unsupported' || (!a && !b)) continue;
        if (a && b) pairs.push([a, b]);
        else {
          const { task, run, seed } = a ?? b;
          unmatched.push({ ...identity, task, run, seed, baseline, missing: a ? baseline : 'creole' });
        }
      }
      if (!pairs.length) continue;
      const cells = Map.groupBy(pairs, ([a]) => a.task);
      cells.set(null, pairs);
      for (const [task, cell] of cells) {
        const attemptsFor = arm => host.filter(r => r.arm === arm && r.status !== 'unsupported' && (task === null || r.task === task)).length;
        comparisons.push({ ...identity, task, baseline, n: cell.length,
          creole_runs: attemptsFor('creole'), baseline_runs: attemptsFor(baseline),
          savings_percent: { total_tokens: savings(cell, 'total_tokens'), cost_usd: savings(cell, 'cost_usd') },
          metrics: Object.fromEntries(metrics.map(key => [key, estimate(cell, key, seed)])) });
      }
    }
  }
  return { seed, resamples, counts, comparisons, unsupported, errors, unmatched };
}

function markdown({ seed, counts, comparisons, unsupported, unmatched }) {
  const lines = [
    `Rows by status | ok ${counts.ok} | error ${counts.error} | unsupported ${counts.unsupported} | unmatched comparisons ${unmatched.length}`,
    '',
    `Mean paired deltas. Pooled estimates weight each observed pair equally. Bootstrap within task, 10,000 resamples, seed ${seed}.`,
    'Two-sided paired sign-flip p-values are exact through 13 nonzero deltas, then use 10,000 random flips.',
    'Only reported measurements enter each metric. A task with one measured pair makes inference unavailable (not powered).',
    'Savings use paired totals. Positive percentages mean Creole used fewer tokens or cost less.',
    '',
    '| Agent | Model | Host class | Plain compact form | Task | Comparison | Metric | n | Mean delta | Savings | 95% bootstrap CI | p-value |',
    '|---|---|---|---|---|---|---|---:|---:|---:|---|---:|',
  ];
  const clean = text => String(text ?? 'unknown').replaceAll('|', '\\|').replace(/[\r\n]/g, ' ');
  const format = x => Number(x.toPrecision(6));
  for (const row of comparisons) {
    for (const key of ['total_tokens', 'cost_usd', 'task_pass']) {
      const { n, delta, ci95, p, status } = row.metrics[key];
      const percent = row.savings_percent[key];
      const fields = [row.agent, row.model, row.host_class, row.plain_compact_form, row.task ?? 'pooled',
        `creole - ${row.baseline}`, key, n, n ? format(delta) : '-', percent == null ? '-' : format(percent) + '%',
        ci95 ? ci95.map(format).join(' to ') : status, p == null ? '-' : format(p)];
      lines.push('| ' + fields.map(clean).join(' | ') + ' |');
    }
  }
  if (unsupported.length) lines.push('', '### Unsupported', '');
  for (const r of unsupported) {
    lines.push('- ' + [r.agent, r.model, r.host_class, r.plain_compact_form, r.task, r.arm,
      `run ${r.run}`, `seed ${r.seed}`, r.unsupported_reason].map(clean).join(' / '));
  }
  return lines.join('\n');
}

if (import.meta.main) {
  const [file, flag, seed] = process.argv.slice(2);
  if (!file || (process.argv.length !== 3 && (process.argv.length !== 5 || flag !== '--seed' || !/^-?[0-9]+$/.test(seed))))
    throw new Error('Usage: node benchmarks/stats.mjs file.jsonl [--seed 42]');
  const result = summarize(readRows(file), Number(seed ?? 42));
  writeFileSync(file + '.stats.json', JSON.stringify(result, null, 2) + '\n');
  console.log(markdown(result));
}
