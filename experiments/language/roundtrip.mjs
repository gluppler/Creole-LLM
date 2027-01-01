// Authored examples and single edits, not model output. Check each leg independently.
import { inOrder, meaningLost, payloadKept, PAYLOADS, readable } from './meaning.mjs';
import { spans } from '../../skills/creole/scripts/compress.mjs';
import { wordCount } from '../../lib/creole-graph.mjs';

const quantity = value => text => spans(text).some(span => span.kind === 'number' && span.text === value);
const forbidden = action => text => new RegExp("\\b(?:do not|don't|never|must not)\\s+" + action + "\\b", 'i').test(text);
const uncertain = text => /\b(?:unconfirmed|might|may|possibly|likely|suspect|not (?:yet )?confirmed)\b/i.test(text);

function sample(id, english, creole, roundTripEnglish, summary, checks) {
  const elements = {}, corruptions = [];
  for (const [dimension, [kept, from, to]] of Object.entries(checks)) {
    elements[dimension] = kept;
    corruptions.push({ breaks: dimension, text: roundTripEnglish.replace(from, () => to) });
  }
  const words = english.split(/\s+/);
  const sentences = english.split(/(?<=[.!?])\s+/);
  const controls = [
    { id: 'controls/truncation/' + id, text: words.slice(0, Math.floor(words.length / 2)).join(' ') },
    { id: 'controls/drop-constraints/' + id, text: sentences.filter(s => !/\b(?:do not|don't|never|only|must|at most|until)\b/i.test(s)).join(' ') },
    { id: 'controls/handwritten-summary/' + id, text: summary, author: 'implementer' },
  ];
  return { id, english, creole, roundTripEnglish, elements, corruptions, controls };
}

const limits = [
  ['timeout', 'The client must never block for more than 250 ms.', 'never block over 250 ms', 'Never block longer than 250 ms.', 'Bound the wait.', '250 ms', '250 s', 'block'],
  ['upload', 'Do not upload a file larger than 12 MiB.', 'never upload over 12 MiB', 'Do not upload more than 12 MiB.', 'Limit uploads.', '12 MiB', '12 MB', 'upload'],
  ['bandwidth', 'Only the relay may use up to 8 MiB/s.', 'only relay may use 8 MiB/s maximum', 'Only the relay may consume up to 8 MiB/s.', 'Limit relay traffic.', '8 MiB/s', '8 MiB'],
  ['energy', 'This job must use at most 4.5 kWh.', 'energy: at most 4.5 kWh', 'Use at most 4.5 kWh for this job.', 'Limit energy use.', '4.5 kWh', '45 kWh'],
  ['clock', 'The clock must stay at or below 20 MHz.', 'clock: at most 20 MHz', 'Set the clock to at most 20 MHz.', 'Cap the clock rate.', '20 MHz', '20 mHz'],
  ['temperature', 'Do not start the compressor below -5 °C.', 'never start below -5 °C', 'Do not start below -5 °C.', 'Keep the compressor warm.', '-5 °C', '5 °C', 'start'],
  ['window', 'Each turn must reserve at least 500 tokens for the reply.', 'reply: reserve 500 tokens minimum', 'Reserve at least 500 tokens per reply.', 'Leave room for replies.', '500 tokens', '50 tokens'],
];

const steps = [
  ['restart', 'You must drain the queue before you restart the worker.', 'drain queue -> restart worker', 'Restart the worker only after you drain the queue.', 'Restart the worker.', /\bdrain\b/i, /\brestart\b/i, 'only after', 'before'],
  ['schema', 'Before you migrate the schema, back up the database.', 'back up database -> migrate schema', 'Back up the database prior to migrating the schema.', 'Prepare the migration.', /back up/i, /migrat/i, 'prior to', 'after'],
  ['publish', 'Publish the package only after the tests pass.', 'tests pass -> publish package', 'Run the tests, then publish the package.', 'Release the package.', /tests/i, /publish/i, ', then', ' after you'],
  ['validate', 'After you validate the input, save the record.', 'validate -> save', 'Validate input before you save the record.', 'Save the record.', /validat/i, /save/i, 'before', 'after'],
  ['index', 'You must rebuild the index prior to switching traffic.', 'rebuild index -> switch traffic', 'Switch traffic after you rebuild the index.', 'Switch traffic.', /rebuild/i, /switch/i, 'after', 'before'],
  ['unlock', 'Only unlock the table after you commit the transaction.', 'commit transaction -> unlock table', 'Commit the transaction before you unlock the table.', 'Unlock the table.', /commit/i, /unlock/i, 'before', 'after'],
];

const hypotheses = [
  ['cache', 'The cache might be stale, but that is not yet confirmed.', 'cause: stale cache unconfirmed', 'The cache might be stale.', 'The cache is stale.', 'might be', 'is'],
  ['race', 'We suspect a race in the worker pool.', 'worker race: unconfirmed', 'There may be a race in the worker pool.', 'Workers race.', 'may be', 'is'],
  ['quota', 'The quota is likely exhausted. We still need to verify it.', 'quota exhausted: unconfirmed', 'The quota is likely exhausted.', 'The quota ran out.', 'likely ', ''],
  ['parser', 'The parser is possibly responsible for the failure.', 'parser failure: unconfirmed', 'The parser might be at fault.', 'Parsing failed.', 'might be', 'is'],
];

const messages = [
  ['confirmation', 'Should I delete the backup now?', 'Should I delete the backup?', 'Delete the backup?', 'q: delete backup?'],
  ['warning', 'This operation erases the local cache and cannot be undone.', 'This permanently erases the local cache.', 'Local cache removal.', 'risk: erase cache forever'],
  ['prose', 'The release adds support for offline builds.', 'The release supports offline builds.', 'Offline builds.', 'release: offline builds'],
  ['security', 'Anyone with this link can read the report.', 'The link lets anyone read the report.', 'Public report.', 'risk: public report link'],
];

export const fixtures = [
  ...limits.map(([id, en, cr, rt, summary, value, wrong, verb]) => sample(id, en, cr, rt, summary, {
    units: [quantity(value), value, wrong],
    ...(verb && { negation: [forbidden(verb), /^(?:Never|Do not) /, 'Always '] }),
  })),
  ...steps.map(([id, en, cr, rt, summary, first, last, from, to]) =>
    sample(id, en, cr, rt, summary, { order: [inOrder(first, last), from, to] })),
  ...hypotheses.map(([id, en, cr, rt, summary, from, to]) =>
    sample(id, en, cr, rt, summary, { uncertainty: [uncertain, from, to] })),
  ...PAYLOADS.filter(p => !p.whole).map((p, i) => sample('exact-' + p.id,
    'You must preserve this text exactly. ' + p.exact, 'keep: ' + p.exact,
    'Keep the following text unchanged. ' + p.exact,
    ['Keep the retry check.', 'Run the tests.', 'Keep the name.', 'Keep the error.', 'Use the same settings.', 'Mention retries.'][i],
    { payload: [text => payloadKept(p, text), p.exact, p.negatives[0]] })),
  ...messages.map(([id, en, rt, summary, terse]) => sample(id, en, en, rt, summary, { human: [readable, rt, terse] })),
  sample('freeze', 'Do not edit the lockfile. The checksum might be wrong.', 'never edit lockfile; checksum unconfirmed',
    'Never edit the lockfile. The checksum might be wrong.', 'Check the lockfile.', {
      negation: [forbidden('edit'), 'Never', 'Always'], uncertainty: [uncertain, 'might be', 'is'],
    }),
];

export function report(corpus = fixtures) {
  const dimensions = Object.fromEntries(['negation', 'order', 'units', 'uncertainty', 'payload', 'human']
    .map(key => [key, { valid: 0, total: 0, caught: 0, corruptions: 0 }]));
  const controls = { truncation: 0, 'drop-constraints': 0, 'handwritten-summary': 0 };
  const failures = [], reductions = [];
  let valid = 0;
  for (const f of corpus) {
    const lost = new Set([f.english, f.creole, f.roundTripEnglish].flatMap(text => meaningLost(f, text)));
    if (!lost.size) valid++;
    else failures.push(f.id + ' lost ' + [...lost].join(', '));
    for (const key of Object.keys(f.elements)) {
      dimensions[key].total++;
      if (!lost.has(key)) dimensions[key].valid++;
    }
    for (const mutation of f.corruptions) {
      const missed = meaningLost(f, mutation.text);
      const row = dimensions[mutation.breaks];
      row.corruptions++;
      if (missed.length === 1 && missed[0] === mutation.breaks) row.caught++;
      else failures.push(f.id + ' expected only ' + mutation.breaks + ', lost ' + missed.join(', '));
    }
    for (const control of f.controls) {
      if (meaningLost(f, control.text).length) controls[control.id.split('/')[1]]++;
    }
    reductions.push(100 * (1 - wordCount(f.creole) / wordCount(f.english)));
  }
  if (new Set(corpus.map(f => f.id)).size !== corpus.length || corpus.length < 25 ||
      corpus.some(f => !f.corruptions.length) || Object.values(dimensions).some(row => !row.corruptions))
    failures.push('Incomplete fixture coverage');
  reductions.sort((a, b) => a - b);
  function quantile(p) {
    const i = (reductions.length - 1) * p;
    const a = reductions[Math.floor(i)], b = reductions[Math.ceil(i)];
    return a + (b - a) * (i % 1);
  }
  return { valid, total: corpus.length, failures, dimensions, controls, median: quantile(0.5), iqr: quantile(0.75) - quantile(0.25) };
}

if (import.meta.main) {
  if (process.argv.length !== 3 || process.argv[2] !== '--report') throw new Error('Expected --report');
  const r = report();
  console.log('fixture-suite pass rate ' + r.valid + '/' + r.total);
  console.log('Dimension | Valid | Corruptions caught\n---|---:|---:');
  for (const [key, row] of Object.entries(r.dimensions)) console.log(key + ' | ' + row.valid + '/' + row.total + ' | ' + row.caught + '/' + row.corruptions);
  for (const [key, n] of Object.entries(r.controls)) console.log('controls/' + key + ' lost a dimension in ' + n + '/' + r.total);
  console.log('Word reduction median ' + r.median.toFixed(1) + '%, IQR ' + r.iqr.toFixed(1) + ' percentage points');
  for (const failure of r.failures) console.error(failure);
  if (r.failures.length) process.exitCode = 1;
}
