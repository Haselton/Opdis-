// SPDX-License-Identifier: MIT
// Private OPDIS music adapter. See ENGINE.md for the pinned local build.
// No credentials, filesystem paths, request bodies or server diagnostics go to the public UI.
import { createHash } from 'node:crypto';
import { open, stat } from 'node:fs/promises';
import { request } from 'node:http';
import { isAbsolute } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const PORT = 8087;
const REVISION = '4ac12d188932bff47bfad7909260f0ffbeb9e4d1';
// Pinned revision's heresy/weights-registry.tsv. v1 and v2 share a filename.
const MODEL = {
  size: 4880144736n, sha256: 'f9fc6881c28e979fd9a5d10da3945ea1407363e8accb14bde57f7d39cf284399'
};
const DECODER = {
  size: 803056768n, sha256: '93de6e8a18246670f4cf49d5f4f193aece95dda48463eda13a303e7f0d313f97'
};
const BPS = 48000 * 2 * 2;
const JSON_LIMIT = 512 * 1024;
const verified = new Map();

function requireValid(ok, message = 'Invalid local audio response') {
  if (!ok) throw new Error(message);
}

function deadline(signal, ms) {
  const timer = AbortSignal.timeout(ms);
  return signal ? AbortSignal.any([signal, timer]) : timer;
}

function identity(s) {
  return [s.dev, s.ino, s.ctimeNs, s.mtimeNs, s.size].join('/');
}

async function verifyFile(path, pin, signal) {
  signal.throwIfAborted();
  const file = await open(path, 'r');
  try {
    const before = await file.stat({ bigint: true });
    requireValid(before.isFile() && before.size === pin.size, 'Wrong audio asset size');
    const key = identity(before);
    if (verified.get(pin) !== key) {
      const digest = createHash('sha256');
      for await (const chunk of file.createReadStream({ autoClose: false, signal, highWaterMark: 2 ** 20 })) {
        digest.update(chunk);
      }
      requireValid(digest.digest('hex') === pin.sha256, 'Wrong audio asset digest');
    }
    signal.throwIfAborted();
    requireValid(identity(await stat(path, { bigint: true })) === key, 'Audio asset changed');
    verified.set(pin, key);
  } finally {
    await file.close();
  }
}

// No redirects, proxy settings, arbitrary ports, URL parsing or external requests.
// Cap bytes both before and during streaming, including chunked responses.
async function local(path, signal, post, limit = JSON_LIMIT) {
  signal.throwIfAborted();
  const data = post ? Buffer.from(JSON.stringify(post)) : undefined;
  const params = {
    hostname: '127.0.0.1', port: PORT, path, agent: false, maxHeaderSize: 8192,
    method: data ? 'POST' : 'GET', signal: deadline(signal, limit > JSON_LIMIT ? 30000 : 10000),
    headers: data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}
  };
  const res = await new Promise((resolve, reject) => {
    request(params, resolve).once('error', reject).end(data);
  });
  try {
    requireValid(res.statusCode === 200 && !res.headers['content-encoding'], 'Local audio service unavailable');
    requireValid(Number(res.headers['content-length'] ?? 0) <= limit);
    const chunks = [];
    let bytes = 0;
    for await (const buf of res) {
      bytes += buf.length;
      requireValid(bytes <= limit);
      chunks.push(buf);
    }
    requireValid(res.complete && bytes > 0);
    return { type: res.headers['content-type'] ?? '', body: Buffer.concat(chunks, bytes) };
  } finally {
    res.destroy();
  }
}

function decodeObject(body) {
  try {
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {
    // A parse error can contain part of a private request.
  }
  throw new Error('Invalid local audio metadata');
}

async function json(path, signal, post) {
  const { type, body } = await local(path, signal, post);
  requireValid(/^application\/json(?:;\s*charset=utf-8)?$/i.test(type));
  return decodeObject(body);
}

export async function checkEngine({ signal } = {}) {
  const { OPDIS_MUSIC_MODEL: model, OPDIS_MUSIC_DECODER: decoder } = process.env;
  requireValid(model && decoder && isAbsolute(model) && isAbsolute(decoder), 'Set absolute audio asset paths');
  signal = deadline(signal, 5 * 60_000);
  requireValid((await json('/health', signal)).status === 'ok', 'Local audio service unavailable');
  const props = await json('/props', signal);
  const hash = typeof props.version === 'string' && /^([0-9a-f]{7,40}) \(\d{4}-\d{2}-\d{2}\)$/.exec(props.version)?.[1];
  requireValid(hash && REVISION.startsWith(hash), 'Unsupported audio server build');
  requireValid(props.model === model && props.vae === decoder && props.sample_rate === 48000 &&
    props.outputs === false && Array.isArray(props.vaes) && props.vaes.length === 1,
    'Unexpected audio server configuration');
  // The build in ENGINE.md reports the selected shared backend AFTER its self-test.
  // An inventory alone would also list GPUs on a machine running CPU inference.
  const { gpus } = await json('/hardware', signal);
  const selected = props.opdis_gpu;
  requireValid(props.self_test === '' && typeof selected === 'string' && selected.length > 0 &&
    !/^cpu/i.test(selected) && Array.isArray(gpus) && gpus.some(g =>
      g?.name === selected && Number.isSafeInteger(g.total_bytes) && g.total_bytes > 0),
    'No verified active GPU');
  await verifyFile(model, MODEL, signal);
  await verifyFile(decoder, DECODER, signal);
  signal.throwIfAborted();
  return true;
}

function textField(value, max) {
  requireValid(typeof value === 'string' && value.length <= max * 2 && [...value].length <= max &&
    value.isWellFormed() && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value), 'Invalid music text');
  return value.trim();
}

function buildRequest({ style, lyrics = '', seconds, seed, instrumental }) {
  style = textField(style, 480);
  lyrics = textField(lyrics, 2800);
  requireValid(style && typeof instrumental === 'boolean' && (instrumental ? !lyrics : lyrics) &&
    [30, 60, 90].includes(seconds) && Number.isInteger(seed) && seed >= 1 && seed <= 2147483646,
    'Invalid music request');
  return {
    style: instrumental && !/^instrumental\b/i.test(style) ? 'Instrumental, ' + style : style,
    lyrics, duration: seconds, seed, lm_seed: seed, lm_batch_size: 1, synth_batch_size: 1,
    cot: 'full', cfg_scale: 2.4, cfg_lyrics: 1.6, solver: 'heun', steps: 64,
    score_guard: true, plan_retries: 2, output_format: 'wav16', fade_out: 0.5
  };
}

function extractAudio({ type, body }, seconds) {
  // The pinned server emits one fixed JSON/WAV/latent triplet. Never decode
  // arbitrary parts, filenames, audio URLs, replay settings or nested MIME.
  const boundary = '--yue2-batch-boundary';
  requireValid(type === 'multipart/mixed; boundary=' + boundary.slice(2));
  let offset = 0;
  function take(literal) {
    const expected = Buffer.from(literal);
    requireValid(body.subarray(offset, offset + expected.length).equals(expected));
    offset += expected.length;
  }
  take(boundary + '\r\nContent-Type: application/json\r\n\r\n');
  const end = body.indexOf('\r\n' + boundary, offset);
  requireValid(end > offset && end - offset <= JSON_LIMIT);
  decodeObject(body.subarray(offset, end));
  offset = end;
  take('\r\n' + boundary + '\r\nContent-Type: audio/wav\r\n\r\n');

  // Use RIFF's size for binary data. Only the native 44-byte stereo PCM16
  // format is allowed. This also excludes metadata, extra chunks and tags.
  const start = offset;
  requireValid(start + 44 <= body.length);
  take('RIFF');
  const size = body.readUInt32LE(offset);
  offset += 4;
  take('WAVEfmt ');
  requireValid(body.readUInt32LE(offset) === 16 && body.readUInt16LE(offset + 4) === 1 &&
    body.readUInt16LE(offset + 6) === 2 && body.readUInt32LE(offset + 8) === 48000 &&
    body.readUInt32LE(offset + 12) === BPS && body.readUInt16LE(offset + 16) === 4 &&
    body.readUInt16LE(offset + 18) === 16);
  offset += 20;
  take('data');
  const bytes = body.readUInt32LE(offset);
  requireValid(size === bytes + 36 && bytes % 4 === 0 && bytes >= BPS && bytes <= (seconds + 0.25) * BPS);
  offset += 4 + bytes;
  take('\r\n' + boundary + '\r\nContent-Type: application/octet-stream\r\n' +
    'Content-Disposition: form-data; name="latent"\r\n\r\n');
  const last = body.indexOf('\r\n' + boundary, offset);
  requireValid(last > offset && (last - offset) % 256 === 0 && last - offset <= (seconds + 1) * 256 * 100);
  offset = last;
  take('\r\n' + boundary + '--\r\n');
  requireValid(offset === body.length);

  // Copy only the audio, omitting decoder padding and all private replay data.
  const length = Math.min(bytes, seconds * BPS);
  const wav = Buffer.from(body.subarray(start, start + 44 + length));
  wav.writeUInt32LE(36 + length, 4);
  wav.writeUInt32LE(length, 40);
  return wav;
}

export async function synthesize(input, { signal, onProgress } = {}) {
  const payload = buildRequest(input);
  signal = deadline(signal, 45 * 60_000);
  await checkEngine({ signal });
  const { id } = await json('/synth', signal, payload);
  requireValid(typeof id === 'string' && /^[0-9a-f]{16}$/.test(id));
  const path = '/job?id=' + id;
  let previous;
  let finished = false;
  try {
    for (;;) {
      const job = await json(path, signal);
      finished = ['failed', 'cancelled', 'done'].includes(job.status);
      if (job.status === 'done') {
        requireValid(job.made === 1 && job.seed === payload.seed && job.lm_seed === payload.lm_seed);
        if (onProgress) await onProgress('rendering');
        const result = await local(path + '&result=1', signal, undefined, payload.duration * BPS + 4 * 1024 * 1024);
        signal.throwIfAborted();
        return extractAudio(result, payload.duration);
      }
      requireValid(['queued', 'running'].includes(job.status), 'Local music job stopped');
      if (onProgress && job.status !== previous) await onProgress(job.status);
      previous = job.status;
      await sleep(1500, undefined, { signal });
    }
  } finally {
    if (!finished) {
      // Cancel only the job we own. Cleanup has its own bounded lifetime.
      await json(path + '&cancel=1', AbortSignal.timeout(3000), {}).catch(() => {});
    }
  }
}
