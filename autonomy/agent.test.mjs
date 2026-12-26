// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { openMission } from './store.mjs';
import { initialize, control, review, dispatch } from './mission.mjs';
import { pair } from './mock-peers.mjs';
import config from './example.json' with { type: 'json' };
import labels from './labels.json' with { type: 'json' };

const cli = fileURLToPath(new URL('../run.mjs', import.meta.url));
const unpack = result => JSON.parse(result.content[0].text);
const timeout = { timeout: 15000 };

async function client(t, plan = config, protocolVersion = '2025-11-25') {
  const cwd = process.cwd();
  const dir = mkdtempSync(join(tmpdir(), 'opdis-agent-'));
  process.chdir(dir);
  const store = openMission('private', initialize(plan));
  process.chdir(cwd);
  assert.equal(statSync(join(dir, 'results/autonomy/private.sqlite')).mode & 0o777, 0o600);
  const proc = spawn(process.execPath, [cli, 'autonomy', 'agent', 'private'], { cwd: dir });
  const exit = once(proc, 'exit');
  t.after(async () => {
    if (proc.exitCode === null && !proc.signalCode) proc.kill('SIGKILL');
    await exit;
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const lines = createInterface({ input: proc.stdout })[Symbol.asyncIterator]();
  let counter = 0;
  const send = (method, params, id) =>
    proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  const read = async () => JSON.parse((await lines.next()).value);
  async function request(method, params) {
    const id = ++counter;
    send(method, params, id);
    const reply = await read();
    assert.equal(reply.id, id);
    return reply;
  }
  const call = (name, args = {}) => request('tools/call', { name, arguments: args });
  const invoke = async (...args) => (await call(...args)).result;
  const init = await request('initialize', { protocolVersion, capabilities: {},
    clientInfo: { name: 'test', version: '1' } });
  assert.equal(init.result.protocolVersion, protocolVersion);
  assert.equal((await call('opdis_step')).error.code, -32002);
  send('notifications/initialized');
  return { store, proc, request, call, invoke, read, exit, send };
}

test('stdio MCP only offers scoped tools and cannot approve or spend a paused mission', timeout, async t => {
  const { store, call, invoke, request, send } = await client(t);
  const tools = (await request('tools/list')).result.tools;
  assert.deepEqual(tools.map(x => x.name), ['opdis_status', 'opdis_step', 'opdis_apply']);
  assert.equal(tools[2].inputSchema.properties.input.type, 'number');
  for (const name of ['approve', 'stop', 'submit', 'review', 'resume', 'plan', 'rollback', 'init', 'history'])
    assert.equal((await call('opdis_' + name)).error.code, -32602);
  assert.equal((await invoke('opdis_step')).isError, true);
  const initial = unpack(await invoke('opdis_status'));
  assert.deepEqual(initial, { paused: true, phase: 'learn', remaining: 6, inFlight: null,
    leaseExpired: false, version: 0 });
  control(store, 'resume');
  send('tools/call', { name: 'opdis_step' }); // Notifications cannot dispatch work.
  assert.equal((await call('opdis_step', { mission: 'other' })).error.code, -32602);
  assert.equal((await invoke('opdis_apply', { input: 20 })).isError, true);
  for (const phase of ['propose', 'verify', 'review']) {
    const result = unpack(await invoke('opdis_step'));
    assert.deepEqual(Object.keys(result), Object.keys(initial));
    assert.equal(result.phase, phase);
  }
  assert.equal((await invoke('opdis_step')).isError, true);
  assert.equal(store.read().remaining, 3);
  control(store, 'approve', review(store.read()).approvalId);
  for (const args of [{}, { input: '20' }, { input: 1e13 }, { input: 0, id: 'other' }])
    assert.equal((await call('opdis_apply', args)).error.code, -32602);
  assert.equal(unpack(await invoke('opdis_apply', { input: 20 })).output, 68);
  control(store, 'stop');
  assert.equal((await invoke('opdis_apply', { input: 20 })).isError, true);
  assert.equal(store.read().remaining, 2);
});

test('earlier MCP version, malformed frames and strict text inputs', timeout, async t => {
  const { store, proc, request, call, invoke, read, exit } = await client(t, labels, '2025-03-26');
  proc.stdin.write('bad json\n' + 'x'.repeat(20000) + '\n');
  assert.equal((await read()).error.code, -32700);
  assert.equal((await read()).error.code, -32600);
  assert.deepEqual((await request('ping')).result, {});
  assert.equal((await request('tools/list')).result.tools[2].inputSchema.properties.input.type, 'string');
  control(store, 'resume');
  for (let i = 0; i < 3; i++) await invoke('opdis_step');
  control(store, 'approve', review(store.read()).approvalId);
  for (const input of [null, 5, '', '  ', 'x'.repeat(2049)])
    assert.equal((await call('opdis_apply', { input })).error.code, -32602);
  assert.equal(unpack(await invoke('opdis_apply', { input: 'Look in bin K-22.' })).output, 'K-22');
  proc.stdin.end();
  assert.equal((await exit)[0], 0);
});

for (const mode of ['EOF', 'SIGTERM', 'cancel']) {
  test(mode + ' cancels a blocked dispatch, releases its lease and preserves the debit', timeout, async t => {
    const held = Promise.withResolvers();
    const { peers } = await pair(t, ({ path, res }) => {
      if (path !== '/api/generate') return;
      res.write('{');
      held.resolve();
      return true;
    });
    const { proc, store, exit, send, invoke } = await client(t, { ...config, peers });
    control(store, 'resume');
    await dispatch(store, new AbortController().signal);
    send('tools/call', { name: 'opdis_step' }, 'pending');
    await held.promise;
    assert.equal((await invoke('opdis_step')).isError, true);
    if (mode === 'EOF') proc.stdin.end();
    else if (mode === 'SIGTERM') proc.kill('SIGTERM');
    else {
      send('notifications/cancelled', { requestId: 'pending' });
      while (store.read().lease) await new Promise(resolve => setTimeout(resolve, 10));
      assert.equal(unpack(await invoke('opdis_status')).paused, true);
      proc.stdin.end();
    }
    await exit;
    const state = store.read();
    assert.equal(state.paused, true);
    assert.equal(state.lease, null);
    assert.equal(state.remaining, 4);
    assert.equal(state.proposal, null);
  });
}
