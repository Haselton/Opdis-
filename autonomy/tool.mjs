// SPDX-License-Identifier: MIT
import { types } from 'node:util';

const suites = ['train', 'review', 'final'];
const operations = ['add', 'subtract', 'multiply', 'divide'];

// Accept data only, including for callers that didn't go through JSON.parse.
function dataField(value, field) {
  const descriptor = Object.getOwnPropertyDescriptor(value, field);
  return descriptor?.enumerable && Object.hasOwn(descriptor, 'value');
}

export function record(value, fields) {
  if (!value || typeof value !== 'object' || types.isProxy(value) ||
      Object.getPrototypeOf(value) !== Object.prototype ||
      Reflect.ownKeys(value).length !== fields.length ||
      fields.some(field => !dataField(value, field)))
    throw new Error('Expected a plain record with only ' + fields.join(', ') + '.');
}

export function list(rows, limit) {
  if (types.isProxy(rows) || !Array.isArray(rows) || Object.getPrototypeOf(rows) !== Array.prototype ||
      !rows.length || rows.length > limit || Reflect.ownKeys(rows).length !== rows.length + 1)
    throw new Error('Expected a dense array of 1 to ' + limit + ' items.');
  for (let i = 0; i < rows.length; i++)
    if (!dataField(rows, i))
      throw new Error('Expected data at every array position.');
}

function bounded(value) {
  if (!Number.isFinite(value) || Math.abs(value) > 1e12)
    throw new Error('Arithmetic value exceeds the numeric limits.');
  return value;
}

export function validateTool(tool) {
  record(tool, ['steps']);
  list(tool.steps, 16);
  for (const step of tool.steps) {
    record(step, ['op', 'value']);
    if (!operations.includes(step.op)) throw new Error('Unknown arithmetic operation.');
    if (step.op === 'divide' && step.value === 0) throw new Error('Division by zero.');
    bounded(step.value);
  }
  return tool;
}

export function validateCases(rows) {
  list(rows, 128);
  const inputs = new Set();
  for (const row of rows) {
    record(row, ['input', 'expected']);
    bounded(row.input);
    bounded(row.expected);
    if (inputs.has(row.input)) throw new Error('Repeated input in a suite.');
    inputs.add(row.input);
  }
  return rows;
}

export function validateSuites(data) {
  record(data, suites);
  const seen = new Set();
  for (const name of suites) {
    for (const { input } of validateCases(data[name])) {
      if (seen.has(input)) throw new Error('Training, review and final inputs overlap.');
      seen.add(input);
    }
  }
  return data;
}

function evaluate(steps, input) {
  let result = bounded(input);
  for (const { op, value } of steps) {
    const previous = result;
    switch (op) {
      case 'add': result += value; break;
      case 'subtract': result -= value; break;
      case 'multiply': result *= value; break;
      case 'divide': result /= value; break;
    }
    bounded(result);
    if (result === 0 && previous !== 0 && value !== 0 && (op === 'multiply' || op === 'divide'))
      throw new Error('Arithmetic underflow.');
  }
  return result;
}

export function runTool(tool, input) {
  return evaluate(validateTool(tool).steps, input);
}

function score(base, candidate, cases, passes) {
  const baselineFailures = [], candidateFailures = [];
  let gains = 0, regressions = 0;
  cases.forEach(({ input, expected }, index) => {
    const before = passes(base, input, expected), after = passes(candidate, input, expected);
    if (!before) baselineFailures.push(index + 1);
    if (!after) candidateFailures.push(index + 1);
    if (!before && after) gains++;
    if (before && !after) regressions++;
  });
  return { total: cases.length, baselinePassed: cases.length - baselineFailures.length,
    candidatePassed: cases.length - candidateFailures.length,
    baselineFailures, candidateFailures, gains, regressions };
}

// Both programs run against the owner's outcomes. No program supplies its own verdict.
// Diagnostics use one-based positions only. Evaluation errors abort verification.
export function verifyTool(base, candidate, data) {
  validateTool(base);
  validateTool(candidate);
  validateSuites(data);
  const changedSteps = [];
  for (let i = 0; i < Math.max(base.steps.length, candidate.steps.length); i++) {
    const a = base.steps[i], b = candidate.steps[i];
    if (a?.op !== b?.op || a?.value !== b?.value) changedSteps.push(i + 1);
  }
  // Allow a small floating-point rounding error. A zero target requires exact zero.
  const passes = (tool, input, expected) =>
    Math.abs(evaluate(tool.steps, input) - expected) <= Math.abs(expected) * (8 * Number.EPSILON);
  return verificationReport(base, candidate, data, passes, changedSteps,
    base.steps.length === candidate.steps.length);
}

// Both closed tool families use this same gate after validating the programs and splits.
export function verificationReport(base, candidate, data, passes, changedSteps, sameLength = true) {
  const results = {};
  let gains = 0, regressions = 0;
  for (const name of suites) {
    const result = score(base, candidate, data[name], passes);
    results[name] = result;
    gains += result.gains;
    regressions += result.regressions;
  }
  const eligible = results.review.gains + results.final.gains > 0 && regressions === 0 &&
    suites.every(name => results[name].candidatePassed === results[name].total);
  const repairedStep = eligible && changedSteps.length === 1 && sameLength
    ? changedSteps[0] : null;
  return { eligible, gains, regressions, changedSteps, repairedStep, suites: results };
}
