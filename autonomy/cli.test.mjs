// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { initialize } from './mission.mjs';
import { isolate } from './isolate.mjs';
import config from './example.json' with { type: 'json' };

const cli = fileURLToPath(new URL('../run.mjs', import.meta.url));
function setup(t, example = config) {
  const cwd = mkdtempSync(join(tmpdir(), 'opdis-owner-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const save = (name, data) => writeFileSync(join(cwd, name), JSON.stringify(data));
  save('mission.json', example);
  function call(command, arg, status = 0, id = 'mission') {
    const result = spawnSync(process.execPath, [cli, 'autonomy', command, id, ...(arg === undefined ? [] : [arg])],
      { cwd, encoding: 'utf8', timeout: 10000 });
    assert.equal(result.status, status, result.stderr + result.stdout);
    return status === 1 ? result.stderr : JSON.parse(result.stdout);
  }
  return { cwd, call, save };
}

test('OPD-013 resumes across processes with evidence, budget and completed stages intact', t => {
  const { call, cwd, save } = setup(t);
  const start = call('init', 'mission.json');
  assert.equal(start.paused, true);
  const { suites, ...scope } = config;
  save('mission.json', { changed: true });
  assert.deepEqual(call('plan'), scope);
  assert.match(call('run', undefined, 1), /stopped/);
  assert.equal(statSync(join(cwd, 'results/autonomy/mission.sqlite')).mode & 0o777, 0o600);
  call('resume');
  const learned = call('step');
  assert.equal(learned.remaining, 5);
  assert.equal(learned.phase, 'propose');
  assert.equal(learned.evidence.length, 1);
  assert.deepEqual(call('status'), learned);
  call('stop');
  assert.match(call('step', undefined, 1), /stopped/);
  assert.deepEqual(call('resume'), learned);
  const completed = call('run');
  assert.deepEqual(completed.evidence, learned.evidence);
  assert.equal(completed.remaining, 3);
  assert.equal(completed.phase, 'review');
  const proposed = call('review');
  assert.equal(proposed.proposal.report.repairedStep, 2);
  assert.equal(proposed.proposal.report.gains, 6);
  assert.equal(proposed.active, start.active);
  assert.equal(call('history').filter(e => e.action === 'learn').length, 1);
  for (const value of [config.objective, config.sources[0].text, cwd])
    assert.ok(!JSON.stringify(call('history')).includes(value));
  call('approve', proposed.approvalId);
  assert.equal(call('apply', '20').output, 68);
  const restored = call('rollback');
  assert.equal(restored.active, start.active);
  assert.equal(restored.remaining, 2);
  assert.match(call('apply', '20', 1), /No dispatch/);
});

test('a later regression is audited and cannot replace the last approved version', t => {
  const { call, save } = setup(t);
  call('init', 'mission.json');
  call('resume');
  call('run');
  const ticket = call('review').approvalId;
  const approved = call('approve', ticket);
  save('wrong.json', config.base);
  call('submit', 'wrong.json');
  const result = call('run', undefined, 2);
  assert.equal(result.phase, 'rejected');
  assert.equal(result.active, approved.active);
  assert.equal(call('review').proposal.report.regressions, 6);
  assert.equal(call('history').at(-1).decision, 'rejected');
  assert.match(call('approve', ticket, 1), /verified proposal/);
  assert.equal(call('apply', '0').output, 32);
  assert.equal(call('apply', '20').remaining, 0);
  assert.match(call('apply', '1', 1), /exhausted/);
  call('stop');
  assert.equal(call('rollback').paused, true);
});

test('approval IDs are mission specific and initialization cannot overwrite saved work', t => {
  const { call } = setup(t);
  const other = (op, arg, code) => call(op, arg, code, 'other');
  for (const invoke of [call, other]) {
    invoke('init', 'mission.json');
    invoke('resume');
    invoke('run');
  }
  const a = call('review'), b = other('review');
  assert.notEqual(a.approvalId, b.approvalId);
  other('approve', a.approvalId, 1);
  call('init', 'mission.json', 1);
  call('status', undefined, 1, '../other');
  assert.deepEqual(call('review'), a);
  assert.deepEqual(other('review'), b);
});

test('unusable proposals can be discarded without retrying or refunding spent work', t => {
  const { call, save } = setup(t);
  call('init', 'mission.json');
  call('resume');
  call('run');
  const { approvalId, proposal } = call('review');
  call('reject', approvalId);
  save('overflow.json', { steps: [{ op: 'multiply', value: 1e12 }] });
  call('submit', 'overflow.json');
  assert.match(call('step', undefined, 1), /failed during verify/);
  assert.ok(call('status').paused);
  call('resume');
  call('discard');
  save('fixed.json', proposal.candidate);
  call('submit', 'fixed.json');
  assert.equal(call('run').remaining, 1);
  assert.equal(call('review').phase, 'review');
});

test('invalid owner configuration is rejected before creating a mission', () => {
  for (const edit of [{ budget: { steps: 25, timeoutMs: 1000 } }, { budget: { steps: 5, timeoutMs: 0 } },
    { objective: ' ' }, { permissions: ['all'] }, { peers: [{}] }, { sources: [{ id: 'a', text: 'none' }] },
    { sources: [{ id: 'a', text: JSON.stringify({ observations: config.suites.final }) }] }])
    assert.throws(() => initialize({ ...config, ...edit }));
});

test('the restricted interpreter rejects unknown jobs, oversized requests and cancelled work', async () => {
  const signal = new AbortController().signal;
  await assert.rejects(isolate('unknown', {}, signal));
  await assert.rejects(isolate('apply', { tool: { steps: [{ op: 'write', value: 1 }] }, input: 2 }, signal));
  assert.throws(() => isolate('fit', 'x'.repeat(140000), signal), /too large/);
  assert.throws(() => isolate('fit', [], AbortSignal.abort()));
});

test('a second mission creates and applies a text label extractor', async t => {
  const { default: labels } = await import('./labels.json', { with: { type: 'json' } });
  const { call } = setup(t, labels);
  call('init', 'mission.json');
  call('resume');
  assert.equal(call('run').phase, 'review');
  const { approvalId, proposal } = call('review');
  assert.equal(proposal.report.gains, 6);
  call('approve', approvalId);
  assert.equal(call('apply', 'Route 8, BIN B-98 before noon.').output, 'B-98');
  assert.equal(call('apply', 'No label here.').output, '');
});
