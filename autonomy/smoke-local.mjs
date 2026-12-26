// SPDX-License-Identifier: MIT
// Disposable CPU integration. Registry setup happens separately in smoke-local.sh.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { control, initialize, review, run } from './mission.mjs';
import { openMission } from './store.mjs';
import labels from './labels.json' with { type: 'json' };

const peers = [11441, 11442].map(port => ({ url: 'http://127.0.0.1:' + port,
  model: process.env.OPDIS_SMOKE_MODEL, digest: process.env.OPDIS_SMOKE_DIGEST }));
console.log('Two CPU workers', peers[0].model, peers[0].digest, 'seed 23, maximum 256 + 32 tokens per mission');

async function check(id, task) {
  const store = openMission(id, initialize({ ...task, peers, budget: { steps: 3, timeoutMs: 120000 } }));
  try {
    control(store, 'resume');
    const result = await run(store, AbortSignal.timeout(135000));
    const { candidate, endorse, report } = review(store.read()).proposal;
    console.log(JSON.stringify({ id, evidence: result.evidence, candidate, endorse, eligible: report.eligible,
      gains: report.gains, regressions: report.regressions, phase: result.phase, version: result.version }));
    assert.equal(result.version, 0, 'Models must never approve a change.');
    assert.equal(result.phase, 'review', 'Independent checks or the second worker rejected this repair.');
  } finally {
    store.close();
  }
}

const home = process.cwd();
const work = mkdtempSync(join(tmpdir(), 'opdis-cpu-'));
process.chdir(work);
try {
  await check('numeric', {
    objective: 'Double each input. Use a single multiply operation with value 2.',
    sources: [{ id: 'pairs', text: 'One pair contains two items.' }],
    base: { steps: [{ op: 'multiply', value: 3 }] },
    suites: {
      train: [{ input: 2, expected: 4 }, { input: 4, expected: 8 }],
      review: [{ input: -1, expected: -2 }, { input: 0, expected: 0 }],
      final: [{ input: 5, expected: 10 }, { input: 1.5, expected: 3 }]
    }
  });
  await check('labels', {
    ...labels,
    objective: 'Extract the four-character label following the literal marker "bin " including the trailing space.',
    sources: [{
      id: 'upstream-fixture',
      url: 'https://raw.githubusercontent.com/Haselton/Opdis-/da605897fa6a99aae01ffdf9cefeac7a7d486039/examples/train.json',
      sha256: '0f0c69d3b376448383ffd62478569c699a535cb191240eea6c4c103893c90450'
    }]
  });
} finally {
  process.chdir(home);
  rmSync(work, { recursive: true });
}
