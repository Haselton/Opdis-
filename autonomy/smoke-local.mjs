// SPDX-License-Identifier: MIT
// Optional, disposable CPU integration. Registry setup happens separately in smoke-local.sh.
import assert from 'node:assert/strict';
import { learn } from './sources.mjs';
import { collaborate } from './peers.mjs';
import { isolate } from './isolate.mjs';

const signal = AbortSignal.timeout(135000);
const [source] = await learn([{
  id: 'upstream-fixture',
  url: 'https://raw.githubusercontent.com/Haselton/Opdis-/da605897fa6a99aae01ffdf9cefeac7a7d486039/examples/train.json',
  sha256: '0f0c69d3b376448383ffd62478569c699a535cb191240eea6c4c103893c90450'
}], signal);
assert.equal(JSON.parse(source.text).length, 3);
console.log('Verified live public source', source.sha256);

const peers = [11441, 11442].map(port => ({ url: 'http://127.0.0.1:' + port,
  model: process.env.OPDIS_SMOKE_MODEL, digest: process.env.OPDIS_SMOKE_DIGEST }));
const base = { steps: [{ op: 'multiply', value: 3 }] };
const suites = {
  train: [{ input: 2, expected: 4 }, { input: 4, expected: 8 }],
  review: [{ input: -1, expected: -2 }, { input: 0, expected: 0 }],
  final: [{ input: 5, expected: 10 }, { input: 1.5, expected: 3 }]
};
console.log('CPU workers', peers[0].model, peers[0].digest, 'seed 23, maximum 256 + 32 tokens');
const { candidate, endorse } = await collaborate(peers, {
  objective: 'Double each input. Use a single multiply operation with value 2.',
  sources: ['One pair contains two items.'], train: suites.train, base
}, signal);
const { eligible, gains, regressions } = await isolate('verify', { base, candidate, suites }, signal);
console.log(JSON.stringify({ candidate, endorse, eligible, gains, regressions }));
assert.equal(eligible && endorse, true, 'Independent checks or the second worker rejected this repair.');
