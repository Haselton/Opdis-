// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { candidate, pair } from './mock-peers.mjs';
import { collaborate, validatePeers } from './peers.mjs';

const base = { steps: [{ op: 'multiply', value: 3 }] };
const briefing = { objective: 'Double the input.', sources: ['Two per item.'],
  train: [{ input: 1, expected: 2 }, { input: 4, expected: 8 }], base };

test('only two explicit, distinct, loopback peers with pinned local tags qualify', () => {
  const first = { url: 'http://127.0.0.1:11434', model: 'example:1', digest: 'c'.repeat(64) };
  const second = { ...first, url: 'http://localhost:11435/' };
  assert.equal(validatePeers([first, second])[1].url, 'http://127.0.0.1:11435');
  for (const peers of [[], [first], [first, second, first], [first, first]]) {
    assert.throws(() => validatePeers(peers), /distinct/);
  }
  for (const change of [{ model: 'a:cloud' }, { model: 'a:4b-CLOUD' }, { model: 'no-tag' },
    { digest: 'short' }, { url: 'http://localhost:11434' }, { url: 'http://[::1]:11434' },
    { url: 'https://example.invalid:11435' }, { url: 'http://user:pass@localhost:1234' },
    { url: 'http://127.0.0.1:11435/path' }, { url: 'http://localhost:99999' }, { auth: 'secret' }]) {
    assert.throws(() => validatePeers([first, { ...second, ...change }]), /distinct/);
  }
});

test('author and reviewer exchange only task data and a validated candidate, serially', async t => {
  const { peers, requests } = await pair(t);
  const mission = { ...briefing, review: ['private'], final: ['private'], permissions: 'private' };
  assert.deepEqual(await collaborate(peers, mission), { candidate, endorse: true });
  const expected = ['/api/status', '/api/tags', '/api/generate', '/api/tags'];
  assert.deepEqual(requests.map(r => r.path), [...expected, ...expected]);
  const calls = requests.filter(r => r.path === '/api/generate');
  assert.deepEqual(calls.map(r => r.role), [0, 1]);
  assert.deepEqual(calls.map(r => JSON.parse(r.body.prompt)), [briefing, { ...briefing, candidate }]);
  assert.equal(calls[0].body.format.properties.steps.maxItems, 1);
  assert.deepEqual(calls.map(r => r.body.format.required), [['steps'], ['endorse']]);
  assert.deepEqual(calls.map(r => r.body.options.num_predict), [256, 32]);
  assert.ok(calls.every(r => !r.body.stream && r.body.keep_alive === 0 && !r.body.tools &&
    r.body.options.seed === 23 && r.body.format.additionalProperties === false));
});

test('reviewer may decline, and a consent change cannot be smuggled into either answer', async t => {
  for (const [role, result] of [[1, { endorse: false }], [0, { ...candidate, approve: true }],
    [1, { endorse: true, budget: 100 }], [1, { endorse: 'true' }]]) {
    const { peers, requests } = await pair(t, r => {
      if (r.role === role && r.path === '/api/generate') r.reply.response = JSON.stringify(result);
    });
    if (result.endorse === false) assert.deepEqual(await collaborate(peers, briefing), { candidate, endorse: false });
    else await assert.rejects(collaborate(peers, briefing), /invalid/i);
    if (role === 0) assert.ok(requests.every(r => !r.role));
  }
});

test('cloud, remote aliases, unpinned or missing models and oversized input stop before inference', async t => {
  const { peers, requests } = await pair(t);
  await assert.rejects(collaborate(peers, { ...briefing, sources: ['x'.repeat(4097)] }));
  assert.equal(requests.length, 0);
  for (const change of [{ cloud: { disabled: false } }, { remote_host: 'private' },
    { digest: 'f'.repeat(64) }, { details: {} }, { model: 'other', name: 'other' }]) {
    const pairInfo = await pair(t, ({ path, reply }) => {
      if (path === '/api/status' && change.cloud) reply.cloud = change.cloud;
      if (path === '/api/tags') Object.assign(reply.models[0], change);
    });
    await assert.rejects(collaborate(pairInfo.peers, briefing), /Local-only|unavailable/);
    assert.ok(pairInfo.requests.every(r => r.path !== '/api/generate'));
  }
});

test('pin drift, unfinished answers, excessive output, redirects and malformed data fail closed', async t => {
  for (const scenario of ['drift', 'incomplete', 'tokens', 'bytes', 'redirect', 'parse']) {
    const { peers, requests } = await pair(t, ({ path, reply, res, requests }) => {
      if (scenario === 'drift' && requests.length === 4) reply.models = [];
      if (path !== '/api/generate') return;
      if (scenario === 'incomplete') reply.done = false;
      if (scenario === 'tokens') reply.eval_count = 257;
      if (scenario === 'bytes') reply.response = 'x'.repeat(262145);
      if (scenario === 'parse') reply.response = 'private data';
      if (scenario === 'redirect') {
        res.writeHead(302, { location: '/private' }).end();
        return true;
      }
    });
    await assert.rejects(collaborate(peers, briefing), error => !/private|127\.0|author:2/.test(error.message));
    assert.ok(requests.every(r => r.role === 0 && r.path !== '/private'));
  }
});

test('owner cancellation interrupts a partial reply and prevents subsequent dispatch', { timeout: 5000 }, async t => {
  const owner = new AbortController();
  const { peers, requests } = await pair(t, ({ path, res }) => {
    if (path !== '/api/generate') return;
    res.write('{');
    setTimeout(() => owner.abort('private reason'), 10);
    return true;
  });
  await assert.rejects(collaborate(peers, briefing, owner.signal), { name: 'AbortError', message: 'Collaboration cancelled.' });
  await assert.rejects(collaborate(peers, briefing, owner.signal), { name: 'AbortError' });
  assert.equal(requests.length, 3);
});

test('repeated operations over the owner budget are refused before review', async t => {
  const { peers, requests } = await pair(t, ({ path, reply }) => {
    if (path === '/api/generate')
      reply.response = JSON.stringify({ steps: Array(16).fill({ op: 'multiply', value: 2 }) });
  });
  await assert.rejects(collaborate(peers, briefing), /step limit/);
  assert.ok(requests.every(r => r.role === 0));
});

const extractionTask = {
  objective: 'Extract the four-character bin label.', sources: ['Each label starts after bin and a space.'],
  train: [{ input: 'Bin a123 shelf 4', expected: 'a123' }, { input: 'Find BIN b892.', expected: 'b892' }],
  base: { text: { after: 'bin ', take: 3 } }
};

test('text proposals use a separate constrained schema and preserve literal spaces for review', async t => {
  const fix = { text: { after: 'bin ', take: 4 } };
  const { peers, requests } = await pair(t, ({ path, role, reply }) => {
    if (path === '/api/generate' && !role) reply.response = JSON.stringify(fix);
  });
  const mission = { ...extractionTask, final: ['private'], review: ['private'] };
  assert.deepEqual(await collaborate(peers, mission), { candidate: fix, endorse: true });
  const calls = requests.filter(r => r.path === '/api/generate').map(r => r.body);
  assert.deepEqual(calls.map(r => JSON.parse(r.prompt)), [extractionTask, { ...extractionTask, candidate: fix }]);
  assert.deepEqual(calls.map(r => r.format.required), [['text'], ['endorse']]);
  const rule = calls[0].format.properties.text;
  assert.deepEqual(rule.required, ['after', 'take']);
  assert.equal(rule.additionalProperties, false);
  assert.equal(rule.properties.after.maxLength, 40);
  assert.equal(rule.properties.take.maximum, 64);
  assert.ok(calls.every(r => r.system.includes('case-insensitive literal')));
});

test('peer cannot switch tool types or include a command inside a text rule', async t => {
  for (const [task, result] of [[extractionTask, candidate], [briefing, extractionTask.base],
    [extractionTask, { text: { after: 'bin ', take: 4, approve: true } }],
    [extractionTask, { text: { after: 'bin ', take: 65 } }]]) {
    const { peers, requests } = await pair(t, ({ path, reply }) => {
      if (path === '/api/generate') reply.response = JSON.stringify(result);
    });
    await assert.rejects(collaborate(peers, task), /invalid data/);
    assert.ok(requests.every(r => !r.role));
  }
});

test('escaped briefing size and mismatched examples are checked before peer contact', async t => {
  const { peers, requests } = await pair(t);
  const sources = Array(4).fill('"'.repeat(4096));
  await assert.rejects(collaborate(peers, { ...extractionTask, sources }), /32 KiB/);
  await assert.rejects(collaborate(peers, { ...extractionTask, train: briefing.train }));
  assert.equal(requests.length, 0);
});

test('a revoked lease blocks the very next request even between cancellation polls', async t => {
  let checks = 0;
  const { peers, requests } = await pair(t);
  await assert.rejects(collaborate(peers, briefing, undefined, () => {
    if (++checks === 3) throw new Error('revoked');
  }));
  assert.deepEqual(requests.map(r => r.path), ['/api/status', '/api/tags']);
});
