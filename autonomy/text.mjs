// SPDX-License-Identifier: MIT
import { list, record, verificationReport } from './tool.mjs';

export const textKey = input => input.trim().toLowerCase();

function bounded(value, limit) {
  if (typeof value !== 'string' || value.length > limit || !value.trim() || !value.isWellFormed())
    throw new Error('Expected nonblank, well-formed text within the length limit.');
}

export function validateTextTool(tool) {
  record(tool, ['text']);
  record(tool.text, ['after', 'take']);
  bounded(tool.text.after, 40);
  const { take } = tool.text;
  if (!Number.isInteger(take) || take < 1 || take > 64)
    throw new Error('Label length must be between 1 and 64.');
  return tool;
}

export function validateTextCases(rows) {
  list(rows, 128);
  const seen = new Set();
  for (const row of rows) {
    record(row, ['input', 'expected']);
    bounded(row.input, 2048);
    bounded(row.expected, 64);
    const key = textKey(row.input);
    if (seen.has(key)) throw new Error('Repeated text input in a suite.');
    seen.add(key);
  }
  return rows;
}

export function validateTextSuites(data) {
  const names = ['train', 'review', 'final'];
  record(data, names);
  const seen = new Set();
  for (const name of names) {
    for (const { input } of validateTextCases(data[name])) {
      const key = textKey(input);
      if (seen.has(key)) throw new Error('Training, review and final text inputs overlap.');
      seen.add(key);
    }
  }
  return data;
}

function extract({ after, take }, input) {
  const marker = after.toLowerCase();
  const labels = new Set();
  // Case-fold each fixed-width slice. Folding a whole string can shift Unicode offsets.
  for (let i = after.length; i + take <= input.length; i++) {
    if (input.slice(i - after.length, i).toLowerCase() !== marker) continue;
    const value = input.slice(i, i + take);
    if (value.trim() && value.isWellFormed()) labels.add(value);
  }
  // A prompt can say both "bin code" and "bin W-17". Require a unique code.
  if (labels.size === 1) return labels.values().next().value;
  const numbered = [...labels].filter(label => /[0-9]/.test(label));
  return numbered.length === 1 ? numbered[0] : '';
}

export function runTextTool(tool, input) {
  validateTextTool(tool);
  bounded(input, 2048);
  return extract(tool.text, input);
}

export function fitText(rows) {
  validateTextCases(rows);
  const failure = new Error('Need consistent observations with a shared literal marker.');
  if (rows.length < 2) throw failure;
  const take = rows[0].expected.length;
  let after;
  for (const { input, expected } of rows) {
    const end = input.indexOf(expected);
    if (expected.length !== take || end < 1 || end !== input.lastIndexOf(expected)) throw failure;
    const context = input.slice(Math.max(0, end - 40), end);
    after ??= context;
    while (after && (after.length > context.length || !after.isWellFormed() ||
        context.slice(-after.length).toLowerCase() !== after.toLowerCase())) after = after.slice(1);
  }
  after = after.trimStart();
  if (!after) throw failure;
  const tool = validateTextTool({ text: { after, take } });
  if (rows.some(row => extract(tool.text, row.input) !== row.expected)) throw failure;
  return tool;
}

export function verifyTextTool(base, candidate, data) {
  validateTextTool(base);
  validateTextTool(candidate);
  validateTextSuites(data);
  const changed = base.text.take !== candidate.text.take || base.text.after !== candidate.text.after;
  return verificationReport(base, candidate, data,
    (tool, input, expected) => extract(tool.text, input) === expected, changed ? [1] : []);
}
