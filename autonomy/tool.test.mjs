// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { validateTool, validateCases, validateSuites, runTool, verifyTool } from './tool.mjs';

// Original Celsius to Fahrenheit examples. Only the train group goes to a proposer.
const examples = {
  train: [{input: 0, expected: 32}, {input: 100, expected: 212}],
  review: [{input: 20, expected: 68}, {input: -40, expected: -40}],
  final: [{input: 37, expected: 98.6}, {input: -17.5, expected: 0.5}]
};
const converter = (divisor, offset = 32) => ({steps: [
  {op: 'multiply', value: 9}, {op: 'divide', value: divisor}, {op: 'add', value: offset}
]});
const faulty = converter(4), fixed = converter(5);
const single = (op, value) => ({steps: [{op, value}]});

test('OPD-014 reproduces the error, isolates the wrong divisor and checks unseen cases', () => {
  assert.equal(runTool(faulty, 100), 257);
  assert.equal(runTool(fixed, 100), 212);
  const report = verifyTool(faulty, fixed, examples);
  assert.equal(report.eligible, true);
  assert.equal(report.repairedStep, 2);
  assert.deepEqual(report.changedSteps, [2]);
  assert.deepEqual(report.suites.train.baselineFailures, [2]);
  assert.equal(report.gains, 5);
  assert.equal(report.regressions, 0);
  for (const suite of Object.values(report.suites)) assert.equal(suite.candidatePassed, 2);
  assert.doesNotMatch(JSON.stringify(report), /-17\.5|98\.6|212|"input"|"expected"/);
});

test('a regression on a previously correct case or a missing improvement blocks review', () => {
  const regressed = verifyTool(faulty, converter(5, 31), examples);
  assert.equal(regressed.eligible, false);
  assert.equal(regressed.repairedStep, null);
  assert.equal(regressed.regressions, 1);
  assert.deepEqual(regressed.suites.train.candidateFailures, [1, 2]);
  assert.equal(verifyTool(fixed, fixed, examples).eligible, false);
  const partial = structuredClone(examples);
  partial.final[0].expected = 99;
  const report = verifyTool(faulty, fixed, partial);
  assert.equal(report.gains, 4);
  assert.equal(report.regressions, 0);
  assert.equal(report.eligible, false);
  assert.deepEqual(report.suites.final.candidateFailures, [1]);
});

test('training-only improvements are insufficient', () => {
  const data = {
    train: [{input: 1, expected: 0}],
    review: [{input: 1000, expected: 999}],
    final: [{input: 2000, expected: 1999}]
  };
  const result = verifyTool(single('subtract', 1 + Number.EPSILON), single('subtract', 1), data);
  assert.equal(result.gains, 1);
  assert.equal(result.eligible, false);
});

test('tools have a bounded plain JSON grammar and reject injected or missing fields', () => {
  const step = {op: 'add', value: 1};
  for (const tool of [null, [], 'text', {}, {steps: []}, {steps: [null]}, {steps: Array(1)},
    {steps: Array(17).fill(step)}, {steps: [step], command: 'other'}, {steps: [{...step, code: ''}]},
    single('constructor', 1), single('divide', -0), single('add', '2'), single('multiply', NaN),
    single('subtract', Infinity), single('add', 1e13), JSON.parse('{"steps":[],"__proto__":{}}')])
    assert.throws(() => validateTool(tool));
  assert.equal(runTool({steps: Array(16).fill(step)}, 1), 17);
  let called = false;
  const getter = {get steps() { called = true; return [step]; }};
  const proxy = new Proxy(step, { get() { called = true; return 1; } });
  assert.throws(() => runTool(getter, 1));
  assert.throws(() => runTool({steps: [proxy]}, 1));
  assert.equal(called, false);
});

test('invalid and intermediate out-of-bounds results fail closed', () => {
  assert.throws(() => runTool(fixed, '3'));
  assert.throws(() => runTool(fixed, Infinity));
  assert.throws(() => runTool({steps: [{op: 'multiply', value: 2}, {op: 'divide', value: 2}]}, 1e12));
  assert.throws(() => runTool(single('divide', 2), Number.MIN_VALUE), /underflow/);
  assert.throws(() => verifyTool(faulty, single('divide', Number.MIN_VALUE), examples));
});

test('owner cases must be complete, finite, bounded and distinct across every split', () => {
  const row = {input: 1, expected: 2};
  for (const rows of [[], 'data', [row, row], [null], [{input: 1}], [{...row, score: true}],
    [{...row, input: '1'}], [{...row, expected: NaN}], [{...row, expected: 1e13}],
    Array.from({length: 129}, (_, input) => ({input, expected: 0}))])
    assert.throws(() => validateCases(rows));
  assert.throws(() => validateSuites({train: [row], review: examples.review}));
  assert.throws(() => validateSuites({...examples, final: [{input: -0, expected: 0}]}), /overlap/);
  assert.throws(() => validateSuites({...examples, review: examples.final}), /overlap/);
});
