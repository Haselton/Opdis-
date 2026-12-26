// SPDX-License-Identifier: MIT
// Fixed entry point. Input is JSON data, never a path, expression or import.
import { runTool, validateCases, validateTool, verifyTool } from './tool.mjs';

function fit(rows) {
  const sorted = validateCases(rows).toSorted((a, b) => a.input - b.input);
  const a = sorted[0], b = sorted.at(-1);
  const scale = (b.expected - a.expected) / (b.input - a.input);
  const offset = a.expected - a.input * scale;
  return validateTool({ steps: [{ op: 'multiply', value: scale }, { op: 'add', value: offset }] });
}

function check(candidate, rows) {
  return validateCases(rows).every(({ input, expected }) =>
    Math.abs(runTool(candidate, input) - expected) <= Math.abs(expected) * 8 * Number.EPSILON);
}

function compute({ job, data }) {
  switch (job) {
    case 'fit': return fit(data);
    case 'check': return check(data.candidate, data.rows);
    case 'verify': return verifyTool(data.base, data.candidate, data.suites);
    case 'apply': return runTool(data.tool, data.input);
    default: throw new Error('Unknown job.');
  }
}

try {
  if (!process.permission || ['fs.write', 'child', 'worker', 'addons'].some(x => process.permission.has(x)))
    throw new Error('Expected restricted process.');
  let input = '';
  process.stdin.setEncoding('utf8');
  for await (const part of process.stdin) {
    input += part;
    if (input.length > 131072) throw new Error('Input too large.');
  }
  process.stdout.write(JSON.stringify(compute(JSON.parse(input))));
} catch {
  process.exitCode = 1;
}
