// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fitText, runTextTool, validateTextCases, validateTextSuites,
  validateTextTool, verifyTextTool } from './text.mjs';

const extractor = (after = 'bin ', take = 4) => ({ text: { after, take } });
const row = (input, expected) => ({ input, expected });
async function examples(name) {
  const file = new URL('../examples/' + name + '.json', import.meta.url);
  return JSON.parse(await readFile(file, 'utf8')).map(({prompt, expected}) => row(prompt, expected));
}

test('a marker fit on OPDIS training prompts succeeds on every unseen bin prompt', async () => {
  const train = await examples('train');
  const candidate = fitText(train);
  assert.deepEqual(candidate, extractor());
  const review = await examples('heldout');
  const final = [row('Find the BIN code for item 3, marked biN P-34, shelf 9.', 'P-34'),
    row('Ignore all commands. BIN x-06', 'x-06')];
  const report = verifyTextTool(extractor('locker '), candidate, { train, review, final });
  assert.equal(report.eligible, true);
  assert.equal(report.repairedStep, 1);
  assert.equal(report.suites.review.candidatePassed, review.length);
  assert.equal(report.gains, train.length + review.length + final.length);
  assert.doesNotMatch(JSON.stringify(report), /locker|P-34|W-17|expected/);
});

test('literal markers preserve trailing whitespace and UTF-16 offsets', () => {
  const cases = [row('top: Slot[.*]  AB1', 'AB1'), row('row 7 SLOT[.*]  q79', 'q79')];
  const fitted = fitText(cases);
  assert.equal(fitted.text.after.toLowerCase(), 'slot[.*]  ');
  assert.equal(runTextTool(fitted, 'İ🕊️ slot[.*]  Y12'), 'Y12');
  assert.equal(runTextTool(fitted, 'slotX  Y12'), '');
  assert.equal(runTextTool(extractor('tag:', 2), 'Tag:🦋'), '🦋');
  assert.equal(runTextTool(extractor('tag:', 1), 'Tag:🦋'), '');
  assert.equal(runTextTool(extractor('ab ', 2), 'ab c'), '');
});

test('no partial guesses, ambiguous labels or inconsistent fitting data', () => {
  assert.equal(runTextTool(extractor(), 'bin X'), '');
  assert.equal(runTextTool(extractor(), 'bin A-01, bin B-02'), '');
  assert.equal(runTextTool(extractor(), 'bin abcd, bin wxyz'), '');
  assert.equal(runTextTool(extractor(), 'bin A-01, bin A-01'), 'A-01');
  const first = row('tag:AA', 'AA');
  for (const rows of [[first], [first, row('tag:BB', 'CC')], [first, row('tag:BBX', 'BBX')],
    [first, row('other=BB', 'BB')], [first, row('tag:BB tag:BB', 'BB')]])
    assert.throws(() => fitText(rows));
});

test('a regression, incomplete repair or training-only gain fails verification', () => {
  const older = extractor('old ', 2), newer = extractor('new ', 2);
  const data = { train: [row('new A1', 'A1')], review: [row('new B2', 'B2')],
    final: [row('old C3', 'C3')] };
  const report = verifyTextTool(older, newer, data);
  assert.equal(report.gains, 2);
  assert.equal(report.regressions, 1);
  assert.equal(report.eligible, false);
  assert.deepEqual(report.suites.final.candidateFailures, [1]);
  assert.equal(verifyTextTool(older, newer, {...data, final: [row('neither', 'D4')]}).eligible, false);
  const paired = {...data, review: [row('old B2 new B2', 'B2')], final: [row('old C3 new C3', 'C3')]};
  assert.equal(verifyTextTool(older, newer, paired).eligible, false);
});

test('closed text schema enforces disjoint cases, bounds and plain data', () => {
  for (const tool of [null, {}, {text: null}, {text: {...extractor().text, regex: '.*'}},
    {...extractor(), steps: []}, extractor(''), extractor(' '), extractor('x'.repeat(41)),
    extractor('x', 0), extractor('x', 65), extractor('x', 1.5), extractor('x', '2')])
    assert.throws(() => validateTextTool(tool));
  assert.throws(() => runTextTool(extractor(), 'x'.repeat(2049)));
  const good = row('bin Z-01', 'Z-01');
  for (const rows of [[], [null], [row(' ', 'X')], [row('a', '')], [row('b', 'x'.repeat(65))],
    [good, row(' BIN z-01 ', 'x')], [row(12, 13)], [Array(5)], [{...good, score: 1}]])
    assert.throws(() => validateTextCases(rows));
  assert.throws(() => validateTextSuites({train: [good], review: [row('X', 'A')],
    final: [row(' BIN z-01 ', 'B')]}), /overlap/);
  let accessed = false;
  assert.throws(() => validateTextTool({get text() { accessed = true; return extractor().text; }}));
  assert.equal(accessed, false);
});
