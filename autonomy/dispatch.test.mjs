// SPDX-License-Identifier: MIT
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pair } from './mock-peers.mjs';
import { control, dispatch, initialize, review, run, status } from './mission.mjs';
import { openMission } from './store.mjs';
import example from './example.json' with { type: 'json' };

const cwd = process.cwd();
let dir;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'opdis-dispatch-'));
  process.chdir(dir);
});
afterEach(() => {
  process.chdir(cwd);
  rmSync(dir, { recursive: true, force: true });
});

const fix = { steps: [{ op: 'multiply', value: 1.8 }, { op: 'add', value: 32 }] };

// Separate SQLite connections exercise the same owner controls that a second CLI process uses.
async function mission(t, { endorse = true, holds = [], timeoutMs = 10000 } = {}) {
  const { peers, requests } = await pair(t, ({ path, role, res, reply }) => {
    if (path !== '/api/generate') return;
    reply.response = JSON.stringify(role ? { endorse } : fix);
    if (role || !holds.length) return;
    res.write('{');
    const closed = new Promise(resolve => res.once('close', resolve));
    holds.shift().resolve({ closed, finish: () => res.end(JSON.stringify(reply).slice(1)) });
    return true;
  });
  const config = structuredClone(example);
  config.peers = peers;
  config.budget.timeoutMs = timeoutMs;
  const worker = openMission('example', initialize(config));
  const owner = openMission('example');
  t.after(() => { worker.close(); owner.close(); });
  control(owner, 'resume');
  return { worker, owner, signal: new AbortController().signal,
    calls: () => requests.filter(r => r.path === '/api/generate') };
}

test('even a verified, endorsed proposal waits for the exact owner authorization', async t => {
  const { worker, owner, signal, calls } = await mission(t);
  const outcome = await run(worker, signal);
  const { activeTool, proposal, approvalId } = review(owner.read());
  assert.equal(outcome.phase, 'review');
  assert.deepEqual(activeTool, example.base);
  assert.equal(proposal.origin, 'peers');
  assert.equal(proposal.report.eligible, true);
  const data = { objective: example.objective, sources: example.sources.map(s => s.text),
    train: example.suites.train, base: example.base };
  assert.deepEqual(calls().map(r => JSON.parse(r.body.prompt)), [data, { ...data, candidate: fix }]);
  await assert.rejects(dispatch(worker, signal, 20), /No dispatch/);
  assert.throws(() => control(owner, 'approve', 'different'));
  assert.equal(control(owner, 'approve', approvalId).version, 1);
  assert.equal((await dispatch(worker, signal, 20)).output, 68);
  assert.equal(control(owner, 'rollback').version, 0);
  assert.deepEqual(review(worker.read()).activeTool, example.base);
});

for (const decline of ['peer', 'owner']) {
  test(decline + ' refusal prevents promotion despite passing all arithmetic cases', async t => {
    const { owner, worker, signal } = await mission(t, { endorse: decline === 'owner' });
    await run(worker, signal);
    const { proposal, approvalId } = review(owner.read());
    assert.equal(proposal.report.eligible, true);
    if (decline === 'owner') control(owner, 'reject', approvalId);
    else assert.equal(approvalId, null);
    assert.equal(status(worker.read()).phase, 'rejected');
    assert.throws(() => control(owner, 'approve', approvalId));
    assert.deepEqual(review(worker.read()).activeTool, example.base);
  });
}

test('stop revokes an in-flight request and its late cleanup cannot erase a replacement lease',
  { timeout: 15000 }, async t => {
    const first = Promise.withResolvers(), second = Promise.withResolvers();
    const { worker, owner, signal, calls } = await mission(t, { holds: [first, second] });
    const learned = await dispatch(worker, signal);
    const interrupted = assert.rejects(dispatch(worker, signal), /interrupted during propose/);
    const old = await first.promise;
    assert.equal(status(owner.read()).inFlight, 'propose');
    await assert.rejects(dispatch(owner, signal), /reserved/);
    const stopped = control(owner, 'stop');
    assert.equal(stopped.remaining, learned.remaining - 1);
    await assert.rejects(dispatch(worker, signal), /stopped/);
    control(owner, 'resume');
    const fresh = dispatch(owner, signal);
    const next = await second.promise;
    await Promise.all([interrupted, old.closed]);
    const inFlight = status(worker.read());
    assert.equal(inFlight.inFlight, 'propose');
    assert.equal(inFlight.paused, false);
    assert.equal(worker.read().proposal, null);
    assert.deepEqual(inFlight.evidence, learned.evidence);
    next.finish();
    assert.equal((await fresh).phase, 'verify');
    assert.equal((await dispatch(worker, signal)).phase, 'review');
    assert.deepEqual(calls().map(r => r.role), [0, 0, 1]);
    assert.equal(status(owner.read()).remaining, learned.remaining - 3);
  });

test('deadline closes a stalled reply and pauses work until an explicit resume', { timeout: 10000 }, async t => {
  const hold = Promise.withResolvers();
  const { worker, owner, signal, calls } = await mission(t, { holds: [hold], timeoutMs: 1000 });
  const learned = await dispatch(worker, signal);
  await assert.rejects(dispatch(worker, signal), /interrupted during propose/);
  await (await hold.promise).closed;
  const paused = status(owner.read());
  assert.equal(paused.paused, true);
  assert.equal(paused.inFlight, null);
  assert.equal(paused.remaining, learned.remaining - 1);
  assert.equal(owner.read().history.at(-1).action, 'interrupted');
  await assert.rejects(run(worker, signal), /stopped/);
  assert.deepEqual(calls().map(r => r.role), [0]);
  control(owner, 'resume');
  assert.equal((await run(worker, signal)).phase, 'review');
  assert.deepEqual(calls().map(r => r.role), [0, 0, 1]);
  assert.equal(owner.read().history.filter(e => e.action === 'learn').length, 1);
});

test('a terminated coordinator leaves a charged lease requiring owner recovery',
  { timeout: 15000 }, async t => {
    const { spawn } = await import('node:child_process');
    const { once } = await import('node:events');
    const { fileURLToPath } = await import('node:url');
    const hold = Promise.withResolvers();
    const { owner, worker, signal } = await mission(t, { holds: [hold] });
    await dispatch(worker, signal);
    const child = spawn(process.execPath, [fileURLToPath(new URL('../run.mjs', import.meta.url)),
      'autonomy', 'step', 'example'], { stdio: 'ignore' });
    t.after(() => { if (!child.signalCode && child.exitCode === null) child.kill('SIGKILL'); });
    const ended = once(child, 'exit');
    await Promise.race([hold.promise, ended.then(() => { throw new Error('Coordinator stopped early.'); })]);
    assert.equal(owner.read().remaining, 4);
    assert.ok(child.kill('SIGKILL'));
    await ended;
    await assert.rejects(dispatch(owner, signal), /reserved/);
    control(owner, 'stop');
    control(owner, 'resume');
    const result = await run(owner, signal);
    assert.equal(result.phase, 'review');
    assert.equal(result.remaining, 2);
    assert.equal(owner.read().history.filter(e => e.action === 'learn').length, 1);
  });
