// SPDX-License-Identifier: MIT
// All pool interactions and inference are local fixtures. No network, assets or GPU needed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runWorker } from './worker.mjs';

const node = 'a'.repeat(16), key = 'b'.repeat(64), token = node + '.' + key;
const lease = 'c'.repeat(64);
const spec = {
  style: 'private test style', lyrics: 'private test lyrics',
  seconds: 30, seed: 2147483646, instrumental: false
};
const nextTurn = () => new Promise(resolve => setImmediate(resolve));

function sample(frames = 100000) {
  const b = Buffer.alloc(44 + frames * 4, 0x38);
  b.write('RIFF');
  b.writeUInt32LE(b.length - 8, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(2, 22);
  b.writeUInt32LE(48000, 24);
  b.writeUInt32LE(192000, 28);
  b.writeUInt16LE(4, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(b.length - 44, 40);
  return b;
}

// Record assertions outside the injected functions: production deliberately
// hides errors raised by network and GPU providers, even assertion failures.
function fixture({ fields, response, render, ready } = {}) {
  const requests = [], actions = [], renders = [], logs = [], events = [];
  const quit = new AbortController();
  const run = options => runWorker({ token, signal: quit.signal, maxJobs: 1, ...options }, {
    async request(url, init) {
      const body = JSON.parse(init.body);
      requests.push({ url, init, body });
      actions.push(body.action);
      events.push(body.action);
      return await response?.(body, init.signal) ?? Response.json(
        body.action === 'claim' ? { job: { lease, ...spec, ...fields } } : { ok: true }
      );
    },
    async checkEngine({ signal }) {
      events.push('health');
      return ready ? ready(signal) : true;
    },
    async synthesize(input, { signal }) {
      events.push('render');
      renders.push(input);
      return render ? render(signal) : sample();
    },
    log: msg => logs.push(msg)
  });
  return { requests, actions, renders, logs, events, run, quit };
}

test('only verified, bounded jobs reach the engine and the fixed private pool', async () => {
  const f = fixture({ fields: { url: 'https://example.invalid', command: 'ignored', path: '/ignored' } });
  assert.deepEqual(await f.run(), { claimed: 1, done: 1, failed: 0, cancelled: 0 });
  assert.deepEqual(f.events, ['health', 'claim', 'render', 'part', 'part', 'part', 'finish', 'offline']);
  assert.deepEqual(f.renders, [spec]);
  const chunks = [];
  for (const { url, init, body } of f.requests) {
    assert.equal(url, 'https://haseltonmediagroup.com/wp-json/opdis-music/v1/worker');
    assert.equal(init.method, 'POST');
    assert.equal(init.headers['Content-Type'], 'application/json');
    assert.equal(init.credentials, 'omit');
    assert.equal(init.cache, 'no-store');
    assert.equal(init.redirect, 'error');
    assert.equal(init.referrerPolicy, 'no-referrer');
    assert.ok(init.signal instanceof AbortSignal);
    const expected = { node, key, version: 2, action: body.action };
    if (['part', 'finish'].includes(body.action)) expected.lease = lease;
    if (body.action === 'part') {
      expected.data = body.data;
      expected.index = chunks.length;
      chunks.push(Buffer.from(body.data, 'base64'));
    }
    if (body.action === 'finish') expected.chunks = 3;
    assert.deepEqual(body, expected);
  }
  assert.deepEqual(chunks.map(c => c.length), [196608, 196608, 6828]);
  assert.deepEqual(Buffer.concat(chunks), sample());
  for (const text of [node, key, lease, spec.style, spec.lyrics]) {
    assert.ok(!f.logs.join('').includes(text));
  }
});

test('token, time, job and engine readiness checks fail closed before registration', async () => {
  const f = fixture();
  for (const options of [{ token: '' }, { token: token.toUpperCase() }, { token: token + ' ' },
    { hours: 0 }, { hours: 25 }, { hours: Infinity }, { maxJobs: 0 }, { maxJobs: 101 },
    { jobMinutes: 0.5 }, { jobMinutes: 46 }]) {
    await assert.rejects(f.run(options), /pairing|limits/);
  }
  assert.deepEqual(f.events, []);
  for (const ready of [() => false, () => 'ok', () => { throw new Error(token); }]) {
    const g = fixture({ ready });
    await assert.rejects(g.run(), { message: 'OPDIS music worker: engine' });
    assert.deepEqual(g.events, ['health']);
    assert.deepEqual(g.logs, []);
  }
});

test('instrumentals and Unicode code point bounds are supported', async () => {
  const fields = { style: '🎹'.repeat(480), instrumental: true, lyrics: '', seed: 1, seconds: 90 };
  const f = fixture({ fields });
  assert.equal((await f.run()).done, 1);
  assert.deepEqual(f.renders, [fields]);
});

test('rejects untrusted malformed jobs, before inference or upload', async () => {
  for (const fields of [
    { style: '\0' }, { style: ' ' }, { style: '\ud800' }, { style: '🎹'.repeat(481) },
    { lyrics: 'x'.repeat(2801) }, { lyrics: '' }, { lyrics: null },
    { instrumental: true }, { instrumental: 1 }, { seed: 0 }, { seed: 2147483647 },
    { seed: '5' }, { seconds: 91 }, { seconds: '60' }
  ]) {
    const f = fixture({ fields });
    assert.equal((await f.run()).failed, 1);
    assert.deepEqual(f.events, ['health', 'claim', 'fail', 'offline']);
  }
  const g = fixture({ fields: { lease: '../not-a-lease' } });
  await assert.rejects(g.run(), /protocol/);
  assert.deepEqual(g.events, ['health', 'claim', 'offline']);
});

test('a malformed or oversized coordinator reply cannot dispatch a render', async () => {
  for (const payload of [{ unexpected: true }, { job: null, text: 'a'.repeat(65536) }]) {
    const f = fixture({ response: b => b.action === 'claim' ? Response.json(payload) : null });
    await assert.rejects(f.run(), /protocol/);
    assert.deepEqual(f.actions, ['claim', 'offline']);
  }
});

test('only canonical, length-checked stereo PCM WAV is uploaded', async () => {
  for (const render of [
    () => null, () => sample(0), () => sample(30 * 48000 + 1),
    () => sample().subarray(0, 500), () => { throw new Error(token + lease + spec.lyrics); },
    ...[0, 4, 8, 12, 16, 20, 22, 24, 28, 32, 34, 36, 40].map(i => () => {
      const b = sample(1);
      b[i] ^= 1;
      return b;
    })
  ]) {
    const f = fixture({ render });
    assert.equal((await f.run()).failed, 1);
    assert.deepEqual(f.actions, ['claim', 'fail', 'offline']);
    assert.equal(f.requests[1].body.lease, lease);
    for (const secret of [token, lease, spec.lyrics]) assert.ok(!f.logs.join('').includes(secret));
  }
});

test('a lost lease or revoked pairing stops the active upload immediately', async () => {
  for (const status of [409, 403]) {
    const f = fixture({ response: b => b.action === 'part' ? new Response(key, { status }) : null });
    if (status === 409) {
      assert.equal((await f.run()).cancelled, 1);
      assert.deepEqual(f.actions, ['claim', 'part', 'offline']);
    } else {
      await assert.rejects(f.run(), { message: 'OPDIS music worker: 403' });
      assert.deepEqual(f.actions, ['claim', 'part']);
    }
    assert.ok(!f.logs.join('').includes(key));
  }
});

test('transient upload errors retry only the same chunk with backoff', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let parts = 0;
  const f = fixture({ response: b => {
    if (b.action === 'part' && ++parts === 1) return new Response(null, { status: 503 });
  } });
  const work = f.run();
  await nextTurn();
  assert.deepEqual(f.actions, ['claim', 'part']);
  t.mock.timers.tick(1000);
  assert.equal((await work).done, 1);
  assert.deepEqual(f.actions, ['claim', 'part', 'part', 'part', 'part', 'finish', 'offline']);
  assert.deepEqual(f.requests[1].body, f.requests[2].body);
});

test('idle and unavailable polls check the engine again before claiming', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let n = 0;
  const f = fixture({ response: b => {
    if (b.action !== 'claim') return;
    n++;
    if (n === 1) throw new Error(token);
    if (n === 2) return Response.json({ job: null });
  } });
  const work = f.run();
  await nextTurn();
  t.mock.timers.tick(14999);
  await nextTurn();
  assert.deepEqual(f.events, ['health', 'claim']);
  t.mock.timers.tick(1);
  await nextTurn();
  t.mock.timers.tick(11999);
  await nextTurn();
  assert.deepEqual(f.events, ['health', 'claim', 'health', 'claim']);
  t.mock.timers.tick(6001);
  assert.equal((await work).done, 1);
  assert.ok(!f.logs.join('').includes(token));
});

function waitAbort(signal) {
  return new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(new Error('interrupted')), { once: true });
  });
}

test('pulses renew the lease and stop inference or pending uploads on cancellation', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const uploading of [false, true]) {
    let pulses = 0;
    const f = fixture({
      render: uploading ? undefined : waitAbort,
      response: (b, signal) => {
        if (b.action === 'part') return waitAbort(signal);
        if (b.action === 'pulse' && ++pulses === 2) return new Response(null, { status: 409 });
      }
    });
    const work = f.run();
    await nextTurn();
    t.mock.timers.tick(15000);
    await nextTurn();
    assert.equal(pulses, 1);
    assert.equal(f.requests.at(-1).body.lease, lease);
    t.mock.timers.tick(15000);
    assert.equal((await work).cancelled, 1);
    assert.deepEqual(f.actions, ['claim', ...(uploading ? ['part'] : []), 'pulse', 'pulse', 'offline']);
  }
});

test('job timeout reports failure, voluntary shutdown releases work for reassignment', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const manual of [false, true]) {
    const f = fixture({ render: waitAbort });
    const work = f.run({ jobMinutes: 1 });
    await nextTurn();
    if (manual) f.quit.abort();
    else t.mock.timers.tick(60000);
    const counts = await work;
    assert.equal(counts.failed, manual ? 0 : 1);
    assert.deepEqual(f.actions.filter(a => a !== 'pulse'), manual ?
      ['claim', 'offline'] : ['claim', 'fail', 'offline']);
  }
});

test('time budget ends the session even when the queue stays empty', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture({ response: b => b.action === 'claim' ? Response.json({ job: null }) : null });
  const work = f.run({ hours: 1 });
  await nextTurn();
  t.mock.timers.tick(3600000);
  assert.equal((await work).claimed, 0);
  assert.deepEqual(f.actions, ['claim', 'offline']);
});
