// SPDX-License-Identifier: MIT
// Trusted music peer. Only the operator's local renderer and the fixed OPDIS
// pool participate. No incoming ports, commands, render paths or public links.
import { pathToFileURL } from 'node:url';
import timers from 'node:timers/promises';

const poolURL = 'https://haseltonmediagroup.com/wp-json/opdis-music/v1/worker';
const partBytes = 196608;
const secret = /^[0-9a-f]{64}$/;
const cliHelp = 'Set OPDIS_MUSIC_TOKEN to a paired node token. Check your participation limits.';

class Failure extends Error {
  constructor(code) {
    super('OPDIS music worker: ' + code);
    this.code = code;
  }
}
const unauthorized = e => [401, 403].includes(e?.code);
const cancelled = e => [409, 410].includes(e?.code);
const temporary = e => e?.code === 'network' || e?.code >= 500 ||
  [408, 425, 429].includes(e?.code);

function makePool(token, request) {
  if (typeof token !== 'string' || !/^[0-9a-f]{16}\.[0-9a-f]{64}$/.test(token))
    throw new Failure('pairing');
  const [node, key] = token.split('.');
  async function send(action, fields, signal, timeoutMs) {
    signal?.throwIfAborted();
    const timeout = AbortSignal.timeout(timeoutMs);
    const stop = signal ? AbortSignal.any([timeout, signal]) : timeout;
    try {
      const res = await request(poolURL, {
        method: 'POST', credentials: 'omit', redirect: 'error', cache: 'no-store',
        referrerPolicy: 'no-referrer', signal: stop,
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ node, key, version: 2, action, ...fields })
      });
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        throw new Failure(res.status);
      }
      // Bound replies even if the host responds with a cache page or a large error.
      const chunks = [];
      let size = 0;
      for await (const chunk of res.body) {
        size += chunk.length;
        if (size > 65536) throw new Failure('protocol');
        chunks.push(chunk);
      }
      const result = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (!result || (action === 'claim' ? !Object.hasOwn(result, 'job') : result.ok !== true))
        throw new Failure('protocol');
      return result;
    } catch (e) {
      signal?.throwIfAborted();
      throw e instanceof Failure ? e : new Failure('network');
    }
  }
  return async (action, fields = {}, signal) => {
    // A claim might have succeeded even if its reply was lost. Never immediately
    // repeat it. The coordinator limits each node to one live lease.
    const attempts = ['part', 'pulse', 'finish'].includes(action) ? 3 : 1;
    const timeoutMs = ['offline', 'fail'].includes(action) ? 4000 : 10000;
    for (let attempt = 1; ; attempt++) {
      try { return await send(action, fields, signal, timeoutMs); }
      catch (e) {
        if (attempt >= attempts || !temporary(e)) throw e;
        await timers.setTimeout(1000 * attempt, undefined, { signal });
      }
    }
  };
}

function validText(value, limit) {
  return typeof value === 'string' && value.length <= 2 * limit &&
    [...value].length <= limit && value.isWellFormed() &&
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value);
}

function renderInput({ style, lyrics, seconds, seed, instrumental }) {
  if (!validText(style, 480) || !style.trim() || !validText(lyrics, 2800) ||
    typeof instrumental !== 'boolean' || (instrumental ? lyrics !== '' : !lyrics.trim()) ||
    ![30, 60, 90].includes(seconds) || !Number.isInteger(seed) || seed < 1 || seed > 2147483646)
    throw new Failure('invalid brief');
  // Allowlist the request. Never forward lease credentials or additional fields.
  return { style, lyrics, seconds, seed, instrumental };
}

function checkWav(wav, seconds) {
  if (!Buffer.isBuffer(wav) || wav.length < 48 || wav.length > seconds * 192000 + 44 ||
    wav.length % 4 || wav.toString('latin1', 0, 4) !== 'RIFF' ||
    wav.readUInt32LE(4) !== wav.length - 8 || wav.toString('latin1', 8, 16) !== 'WAVEfmt ' ||
    wav.readUInt32LE(16) !== 16 || wav.readUInt16LE(20) !== 1 || wav.readUInt16LE(22) !== 2 ||
    wav.readUInt32LE(24) !== 48000 || wav.readUInt32LE(28) !== 192000 ||
    wav.readUInt16LE(32) !== 4 || wav.readUInt16LE(34) !== 16 ||
    wav.toString('latin1', 36, 40) !== 'data' || wav.readUInt32LE(40) !== wav.length - 44)
    throw new Failure('invalid audio');
}

async function renderJob(job, post, synthesize, session, jobMinutes) {
  const { lease } = job;
  const spec = renderInput(job);
  const task = new AbortController();
  const deadline = setTimeout(() => task.abort(new Failure('time limit')), jobMinutes * 60000);
  const signal = AbortSignal.any([session, task.signal]);
  const endPulse = new AbortController();
  const pulse = AbortSignal.any([signal, endPulse.signal]);
  // Renew independently of inference and part uploads. Failure terminates the
  // render before its 90-second reservation can be reassigned to another peer.
  const heartbeat = (async () => {
    while (!pulse.aborted) {
      await timers.setTimeout(15000, undefined, { signal: pulse });
      await post('pulse', { lease }, pulse);
    }
  })().catch(error => { if (!pulse.aborted) task.abort(error); });
  try {
    signal.throwIfAborted();
    const wav = await synthesize(spec, { signal });
    signal.throwIfAborted();
    checkWav(wav, spec.seconds);
    let chunks = 0;
    for (let start = 0; start < wav.length; start += partBytes) {
      const data = wav.subarray(start, start + partBytes).toString('base64');
      await post('part', { lease, index: chunks, data }, signal);
      chunks++;
    }
    endPulse.abort();
    await heartbeat;
    await post('finish', { lease, chunks }, signal);
  } catch (error) {
    // Preserve a revoked or expired lease status even when the renderer only
    // reports a generic cancellation.
    signal.throwIfAborted();
    throw error instanceof Failure ? error : new Failure('render');
  } finally {
    clearTimeout(deadline);
    endPulse.abort();
    await heartbeat;
  }
}

// Test injection is available only to in-process callers. The CLI always loads
// the production engine and the fixed HTTPS endpoint above.
export async function runWorker(
  { token, hours = 1, maxJobs = 10, jobMinutes = 20, signal: quit },
  { checkEngine, synthesize, request = fetch, log = () => {} }
) {
  if (![hours, maxJobs, jobMinutes].every(Number.isInteger) || hours < 1 || hours > 24 ||
    maxJobs < 1 || maxJobs > 100 || jobMinutes < 1 || jobMinutes > 45)
    throw new Failure('limits');
  const post = makePool(token, request);
  const budget = new AbortController();
  const signal = quit ? AbortSignal.any([budget.signal, quit]) : budget.signal;
  const deadline = setTimeout(() => budget.abort(), hours * 3600000);
  const counts = { claimed: 0, done: 0, failed: 0, cancelled: 0 };
  let delay = 0, misses = 0, registered = false;
  try {
    while (!signal.aborted && counts.claimed < maxJobs) {
      if (delay) await timers.setTimeout(delay, undefined, { signal });
      signal.throwIfAborted();
      let ready = false;
      try { ready = (await checkEngine({ signal })) === true; } catch {}
      signal.throwIfAborted();
      if (!ready) throw new Failure('engine');
      let job;
      try {
        registered = true;
        ({ job } = await post('claim', {}, signal));
        misses = 0;
      } catch (e) {
        if (unauthorized(e)) registered = false;
        if (!temporary(e) && !cancelled(e)) throw e;
        delay = Math.min(60000, 15000 * 2 ** Math.min(2, misses++));
        log('Pool unavailable or busy. Waiting before checking again.');
        continue;
      }
      delay = 12000 + Math.floor(Math.random() * 6001);
      if (job === null) continue;
      if (typeof job?.lease !== 'string' || !secret.test(job.lease)) throw new Failure('protocol');
      counts.claimed++;
      log('Rendering one music request.');
      try {
        await renderJob(job, post, synthesize, signal, jobMinutes);
        counts.done++;
        log('Delivered a WAV.');
      } catch (e) {
        // On voluntary departure the coordinator's offline action releases the
        // lease for a bounded retry. Do not discard the user's request.
        if (signal.aborted) break;
        if (unauthorized(e)) {
          registered = false;
          throw e;
        }
        if (cancelled(e)) {
          counts.cancelled++;
          log('Request cancelled or expired.');
        } else {
          counts.failed++;
          await post('fail', { lease: job.lease }).catch(() => {});
          log('Request stopped before delivery.');
        }
      }
    }
  } catch (e) {
    if (!signal.aborted) throw e instanceof Failure ? e : new Failure('worker');
  } finally {
    clearTimeout(deadline);
    if (registered) await post('offline').catch(() => {});
  }
  return counts;
}

export async function main() {
  const quit = new AbortController();
  const stop = () => quit.abort();
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  try {
    const token = process.env.OPDIS_MUSIC_TOKEN;
    // The local renderer and any descendants must not inherit the pairing key.
    delete process.env.OPDIS_MUSIC_TOKEN;
    const hours = Number(process.env.OPDIS_MUSIC_HOURS ?? 1);
    const maxJobs = Number(process.env.OPDIS_MUSIC_MAX_JOBS ?? 10);
    const jobMinutes = Number(process.env.OPDIS_MUSIC_JOB_MINUTES ?? 20);
    const { checkEngine, synthesize } = await import('./engine.mjs');
    console.log('OPDIS Music · Limits: ' + hours + ' h, ' + maxJobs + ' requests, ' +
      jobMinutes + ' min per request. Press Ctrl+C to stop.');
    const report = await runWorker(
      { token, hours, maxJobs, jobMinutes, signal: quit.signal },
      { checkEngine, synthesize, log: message => console.log(message) }
    );
    console.log('Stopped. ' + report.done + ' delivered, ' + report.failed +
      ' incomplete, ' + report.cancelled + ' cancelled.');
    if (report.failed && !quit.signal.aborted) process.exitCode = 1;
  } catch (e) {
    const reason = unauthorized(e) ? 'Pairing rejected. Check the token or contact the pool operator.' :
      e?.code === 'engine' ? 'Music engine unavailable. Check the local GPU, model version, decoder and server.' :
      ['pairing', 'limits'].includes(e?.code) ? cliHelp : 'Music peer could not start or continue.';
    console.error(reason);
    process.exitCode = 1;
  } finally {
    process.off('SIGTERM', stop);
    process.off('SIGINT', stop);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
