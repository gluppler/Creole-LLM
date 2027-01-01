import { globSync } from 'node:fs';
import { join } from 'node:path';
import { readRows, summarize } from '../benchmarks/stats.mjs';

const root = join(import.meta.dirname, '..');
const files = process.argv.slice(2);
if (!files.length) files.push(...globSync('benchmarks/results/*.jsonl', { cwd: root }).sort().map(file => join(root, file)));
if (!files.length) throw new Error('No benchmarks/results/*.jsonl found. Supply a benchmark JSONL file.');
const { comparisons } = summarize(files.flatMap(readRows));
const rows = comparisons.filter(c => c.task !== null && c.baseline === 'native').map(c => {
  const { n, delta, ci95, status } = c.metrics.total_tokens;
  const identity = [c.agent, c.model ?? 'unknown model', c.host_class, c.plain_compact_form, c.task].filter(Boolean);
  const label = identity.join(' / ') + ' | n=' + n;
  return { label, delta, ci95, status };
});

const escape = text => text.replace(/[\x00-\x1f]/g, ' ').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const limit = Math.ceil(Math.max(1, ...rows.flatMap(r => [r.delta, ...(r.ci95 ?? [])]).map(Math.abs)));
const x = value => 340 + 300 * value / limit;
const height = 104 + 62 * rows.length;
const width = Math.max(1040, ...rows.map(r => 40 + r.label.length * 9));
const svg = [
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="monospace" font-size="14" fill="#162638">`,
  '<rect width="100%" height="100%" fill="white"/>',
  '<text x="20" y="26" font-weight="bold">Mean paired total tokens (Creole - native) | 95% bootstrap CI</text>',
];
if (!rows.length) svg.push('<text x="20" y="64">Insufficient data: no native pairs</text>');
else for (const tick of [-limit, 0, limit]) {
  svg.push(`<text x="${x(tick)}" y="56" text-anchor="middle">${tick}</text>`,
    `<path d="M${x(tick)} 64V${height - 20}" stroke="${tick ? '#dae1e8' : '#8496a6'}"/>`);
}
for (const [i, { label, delta, ci95, status }] of rows.entries()) {
  const y = 112 + i * 62;
  svg.push(`<text x="20" y="${y - 23}">${escape(label)}</text>`);
  if (ci95) {
    const [a, b] = ci95.map(x);
    svg.push(`<path d="M${a} ${y}H${b}M${a} ${y - 6}v12M${b} ${y - 6}v12" stroke="#006960" stroke-width="2"/>`);
  }
  if (delta !== null) svg.push(`<circle cx="${x(delta)}" cy="${y}" r="5" fill="#006960"/>`);
  const format = value => Number(value.toPrecision(6));
  const mean = delta === null ? '-' : format(delta);
  svg.push(`<text x="670" y="${y + 5}">${mean} ${ci95 ? '[' + ci95.map(format).join(', ') + ']' : status}</text>`);
}
console.log([...svg, '</svg>'].join('\n'));
