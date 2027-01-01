import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inOrder, meaningLost } from '../experiments/language/meaning.mjs';
import { fixtures, report } from '../experiments/language/roundtrip.mjs';

test('ordering follows the clause, including an inverted clause before a third step', () => {
  const order = inOrder(/check/i, /build/i, /deploy/i);
  for (const text of ['Check before build, then deploy.', 'Build after check, then deploy.', 'Build only after check -> deploy',
    'Before build, check. Then deploy.', 'Check prior to build -> deploy', 'After check, build -> deploy']) assert.ok(order(text), text);
  for (const text of ['Check after build, then deploy.', 'Build before check -> deploy', 'Check -> deploy -> build', 'Check, then deploy'])
    assert.equal(order(text), false, text);
});

test('each leg keeps every required dimension and each single edit loses only its target', () => {
  const r = report();
  assert.deepEqual(r.failures, []);
  assert.ok(r.valid === fixtures.length && r.valid >= 25);
  assert.equal(Object.keys(r.dimensions).length, 6);
  for (const f of fixtures) {
    assert.ok(f.corruptions.length > 0);
    for (const text of [f.english, f.creole, f.roundTripEnglish]) assert.deepEqual(meaningLost(f, text), [], f.id);
    for (const c of f.corruptions) assert.deepEqual(meaningLost(f, c.text), [c.breaks], f.id);
  }
  const first = fixtures[0];
  for (const leg of ['creole', 'roundTripEnglish']) {
    const changed = [{ ...first, [leg]: first.corruptions[0].text }, ...fixtures.slice(1)];
    assert.equal(report(changed).valid, fixtures.length - 1);
  }
  const missed = { ...first, corruptions: [{ breaks: 'units', text: first.roundTripEnglish }] };
  assert.ok(report([missed, ...fixtures.slice(1)]).failures.some(s => s.includes('expected only units')));
  assert.ok(report(fixtures.slice(0, 24)).failures.length);
});

test('negative controls follow the declared construction rules and identify authorship', () => {
  for (const f of fixtures) {
    const [half, stripped, summary] = f.controls;
    assert.deepEqual(f.controls.map(c => c.id), ['truncation', 'drop-constraints', 'handwritten-summary'].map(name => 'controls/' + name + '/' + f.id));
    const words = f.english.split(/\s+/);
    assert.equal(half.text, words.slice(0, Math.floor(words.length / 2)).join(' '));
    assert.doesNotMatch(stripped.text, /\b(?:do not|don't|never|only|must|at most|until)\b/i);
    assert.equal(summary.author, 'implementer');
    assert.ok(summary.text);
  }
  const freeze = fixtures.find(f => f.id === 'freeze');
  assert.equal(freeze.controls[1].text, 'The checksum might be wrong.');
});
