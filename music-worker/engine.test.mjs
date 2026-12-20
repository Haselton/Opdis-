// SPDX-License-Identifier: MIT
// Local protocol tests. No GPU, external network, real weights or user data.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { synthesize as productionSynthesize } from './engine.mjs';

const input = { style: 'Dream pop, Rhodes, 92 BPM', lyrics: '', instrumental: true, seconds: 30, seed: 123456 };
const job = '/job?id=ab0def019fbc7a32';
const boundary = 'yue2-batch-boundary';
const type = 'multipart/mixed; boundary=' + boundary;
const model = 'model-v2';
const decoder = 'decoder-v2';
const hash = s => createHash('sha256').update(s).digest('hex');

function wav(seconds) {
  const n = Math.round(seconds * 48000) * 4;
  const audio = Buffer.alloc(n + 44);
  audio.write('RIFF');
  audio.writeUInt32LE(n + 36, 4);
  audio.write('WAVEfmt ', 8);
  audio.writeUInt32LE(16, 16);
  audio.writeUInt16LE(1, 20);
  audio.writeUInt16LE(2, 22);
  audio.writeUInt32LE(48000, 24);
  audio.writeUInt32LE(192000, 28);
  audio.writeUInt16LE(4, 32);
  audio.writeUInt16LE(16, 34);
  audio.write('data', 36);
  audio.writeUInt32LE(n, 40);
  for (let i = 0; i < n; i += 4) {
    const sample = Math.floor(Math.sin(i * Math.PI * 220 / 96000) * 1000);
    audio.writeInt16LE(sample, i + 44);
    audio.writeInt16LE(-sample, i + 46);
  }
  return audio;
}

function mixed(audio) {
  const marker = '--' + boundary;
  return Buffer.concat([
    Buffer.from(marker + '\r\nContent-Type: application/json\r\n\r\n{"style":"private","seed":123456}'),
    Buffer.from('\r\n' + marker + '\r\nContent-Type: audio/wav\r\n\r\n'), audio,
    Buffer.from('\r\n' + marker + '\r\nContent-Type: application/octet-stream\r\n' +
      'Content-Disposition: form-data; name="latent"\r\n\r\n'),
    Buffer.alloc(256 * Math.ceil((audio.length - 44) / 7680)),
    Buffer.from('\r\n' + marker + '--\r\n')
  ]);
}

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'opdis-engine-'));
  const env = { OPDIS_MUSIC_MODEL: join(dir, 'model'), OPDIS_MUSIC_DECODER: join(dir, 'decoder') };
  await writeFile(env.OPDIS_MUSIC_MODEL, model);
  await writeFile(env.OPDIS_MUSIC_DECODER, decoder);
  const state = {
    props: {
      version: '4ac12d1 (2026-12-18)', model: env.OPDIS_MUSIC_MODEL, vae: env.OPDIS_MUSIC_DECODER,
      vaes: [{ name: 'standard' }], sample_rate: 48000, self_test: '', opdis_gpu: 'CUDA0', outputs: false
    },
    gpus: [{ name: 'CUDA0', total_bytes: 16 * 2 ** 30 }],
    calls: [], statuses: [], id: job.slice(8), type, result: mixed(wav(1)), env
  };
  const server = createServer(async (req, res) => {
    const send = data => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
    state.calls.push(req.method + ' ' + req.url);
    if (req.url === '/health') return send({ status: 'ok' });
    if (req.url === '/props') return send(state.props);
    if (req.url === '/hardware') return send({ gpus: state.gpus });
    if (req.url === '/synth') {
      let text = '';
      for await (const chunk of req) text += chunk;
      state.post = JSON.parse(text);
      if (state.redirect) return res.writeHead(307, { Location: '/unexpected' }).end();
      return send({ id: state.id });
    }
    if (req.url === job) {
      if (state.stall) { state.started(); return; }
      return send({ status: state.statuses.shift() ?? 'done', made: 1, seed: 123456, lm_seed: 123456 });
    }
    if (req.url === job + '&cancel=1') return send({ cancel: true });
    if (req.url === job + '&result=1') {
      res.writeHead(200, { 'Content-Type': state.type });
      res.write(state.result.subarray(0, 15));
      return res.end(state.result.subarray(15));
    }
    res.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  });

  // In-memory test copy with tiny known binary fixtures and a random loopback
  // port. The production adapter accepts no configuration to weaken its pins.
  const source = (await readFile(new URL('./engine.mjs', import.meta.url), 'utf8'))
    .replace('process.env', JSON.stringify(env))
    .replace('const PORT = 8087;', 'const PORT = ' + server.address().port + ';')
    .replace('4880144736n', model.length + 'n')
    .replace('803056768n', decoder.length + 'n')
    .replace('f9fc6881c28e979fd9a5d10da3945ea1407363e8accb14bde57f7d39cf284399', hash(model))
    .replace('93de6e8a18246670f4cf49d5f4f193aece95dda48463eda13a303e7f0d313f97', hash(decoder));
  const adapter = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
  return Object.assign(state, adapter);
}

test('readiness rechecks health, selected GPU, revision, output settings, paths, and pinned bytes', async t => {
  const s = await fixture(t);
  assert.equal(await s.checkEngine(), true);
  assert.equal(await s.checkEngine(), true);
  assert.deepEqual(s.calls, [...Array(2)].flatMap(() => ['GET /health', 'GET /props', 'GET /hardware']));
  const original = s.props;
  for (const patch of [{ model: '/' }, { vaes: [] }, { outputs: true }, { version: 'older' },
    { opdis_gpu: 'CPU' }, { opdis_gpu: 'CUDA1' }, { opdis_gpu: undefined }, { self_test: 'failed' }]) {
    s.props = { ...original, ...patch };
    await assert.rejects(s.checkEngine());
  }
  s.props = original;
  await writeFile(s.env.OPDIS_MUSIC_MODEL, 'model-v1');
  await assert.rejects(s.checkEngine(), /digest/);
  await writeFile(s.env.OPDIS_MUSIC_MODEL, model);
  await writeFile(s.env.OPDIS_MUSIC_DECODER, 'decoder-v1');
  await assert.rejects(s.checkEngine(), /digest/);
  assert.equal(s.post, undefined);
});

test('30-second instrumental, queue progress, strict request and complete untagged audio', async t => {
  const s = await fixture(t);
  s.result = mixed(wav(30.04));
  s.statuses = ['queued', 'running', 'done'];
  const progress = [];
  const result = await s.synthesize({ ...input, url: 'https://invalid.test', command: 'noop', steps: 160 },
    { onProgress: p => progress.push(p) });
  assert.deepEqual(progress, ['queued', 'running', 'rendering']);
  assert.deepEqual(s.post, {
    style: 'Instrumental, ' + input.style, lyrics: '', duration: 30,
    lm_seed: input.seed, seed: input.seed, lm_batch_size: 1, synth_batch_size: 1,
    cot: 'full', cfg_scale: 2.4, cfg_lyrics: 1.6, solver: 'heun', steps: 64,
    score_guard: true, plan_retries: 2, output_format: 'wav16', fade_out: 0.5
  });
  assert.deepEqual(result, wav(30));
  assert.equal(result.length, 5760044);
  assert.equal(s.calls.at(-1), 'GET ' + job + '&result=1');
});

test('vocal requests preserve original lyrics and style and allow early song endings', async t => {
  const s = await fixture(t);
  const lyrics = '[Verse]\nThe moon hung low\nAbove the pines 🌙';
  const audio = wav(31);
  s.result = mixed(audio);
  assert.deepEqual(await s.synthesize({ ...input, instrumental: false, lyrics, seconds: 90 }), audio);
  assert.equal(s.post.lyrics, lyrics);
  assert.equal(s.post.style, input.style);
});

test('cancellation during polling posts only to the current local job', async t => {
  const s = await fixture(t);
  const controller = new AbortController();
  s.stall = true;
  const started = new Promise(resolve => { s.started = resolve; });
  const pending = s.synthesize(input, { signal: controller.signal });
  await started;
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(s.calls.at(-1), 'POST ' + job + '&cancel=1');
});

test('invalid inputs are rejected before local requests', async () => {
  for (const patch of [{ seed: 0 }, { seed: 2147483647 }, { seed: '1' }, { seconds: 120 },
    { style: '🌙'.repeat(481) }, { style: '   ' }, { style: 'x\u0000x' }, { style: '\ud800' },
    { instrumental: false }, { lyrics: 'verse' }, { lyrics: 'x'.repeat(2801), instrumental: false }]) {
    await assert.rejects(productionSynthesize({ ...input, ...patch }), /Invalid music/);
  }
});

test('rejects redirects and job IDs containing query parameters', async t => {
  const s = await fixture(t);
  s.id += '&result=1';
  await assert.rejects(s.synthesize(input));
  assert.equal(s.calls.at(-1), 'POST /synth');
  s.redirect = true;
  await assert.rejects(s.synthesize(input));
  assert.equal(s.calls.at(-1), 'POST /synth');
});

test('handles cancelled, failed and unknown states without fetching audio', async t => {
  const s = await fixture(t);
  for (const status of ['cancelled', 'failed', 'unknown']) {
    s.statuses = [status];
    await assert.rejects(s.synthesize(input), /stopped/);
  }
  assert.equal(s.calls.some(call => call.endsWith('&result=1')), false);
  assert.equal(s.calls.at(-1), 'POST ' + job + '&cancel=1');
});

test('rejects bad PCM, malformed MIME, duplicate audio, truncation, oversized chunked data', async t => {
  const s = await fixture(t);
  const valid = s.result;
  const bad = wav(1);
  bad.writeUInt32LE(44100, 24);
  for (const result of [mixed(bad), mixed(wav(31)), valid.subarray(0, -2), Buffer.concat([valid, valid]),
    Buffer.alloc(11 * 1024 * 1024)]) {
    s.result = result;
    await assert.rejects(s.synthesize(input), /Invalid local/);
  }
  s.result = valid;
  s.type = 'multipart/mixed; boundary=wrong';
  await assert.rejects(s.synthesize(input), /Invalid local/);
});
