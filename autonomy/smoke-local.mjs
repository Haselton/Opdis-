// SPDX-License-Identifier: MIT
// Optional, disposable CPU integration. Registry setup happens separately in smoke-local.sh.
import assert from 'node:assert/strict';
import { learn } from './sources.mjs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { control, initialize, review, run } from './mission.mjs';
import { openMission } from './store.mjs';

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
const home = process.cwd();
const work = mkdtempSync(join(tmpdir(), 'opdis-cpu-'));
process.chdir(work);
const store = openMission('cpu', initialize({
  objective: 'Double each input. Use a single multiply operation with value 2.',
  sources: [{ id: 'pairs', text: 'One pair contains two items.' }], suites, peers, base,
  budget: { steps: 3, timeoutMs: 120000 }
}));
try {
  control(store, 'resume');
  const result = await run(store, signal);
  const { candidate, endorse, report } = review(store.read()).proposal;
  console.log(JSON.stringify({ candidate, endorse, eligible: report.eligible, gains: report.gains,
    regressions: report.regressions, phase: result.phase, version: result.version }));
  assert.equal(result.version, 0, 'Models must never approve a change.');
  assert.equal(result.phase, 'review', 'Independent checks or the second worker rejected this repair.');
} finally {
  store.close();
  process.chdir(home);
  rmSync(work, { recursive: true });
}
