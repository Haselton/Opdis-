// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';

const origin = 'https://raw.githubusercontent.com/';
const maxBytes = 4096;
const digest = text => createHash('sha256').update(text).digest('hex');

function validText(text) {
  return typeof text === 'string' && text.length <= maxBytes && text.isWellFormed() &&
    Buffer.byteLength(text) <= maxBytes && text.trim() !== '' &&
    !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text);
}

// Only canonical literal paths. Never resolve a location supplied by a document or a peer.
function pinnedURL(url) {
  if (typeof url !== 'string' || url.length > 1024 || !url.startsWith(origin)) return false;
  const [owner, repo, commit, ...path] = url.slice(origin.length).split('/');
  return /^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}$/.test(owner) &&
    /^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,99}$/.test(repo) && /^[a-f0-9]{40}$/.test(commit) &&
    path.every(part => /^[a-zA-Z0-9_.-]{1,128}$/.test(part) && part !== '.' && part !== '..') &&
    /\.(txt|md|json)$/.test(path.at(-1));
}

export function validateSources(sources) {
  if (!Array.isArray(sources) || sources.length < 1 || sources.length > 4)
    throw new Error('Choose one to four approved sources.');
  const ids = new Set();
  const approved = [];
  for (const source of sources) {
    if (!source || Object.getPrototypeOf(source) !== Object.prototype)
      throw new Error('Invalid source entry.');
    const { id, text, url, sha256 } = source;
    const fields = Object.keys(source);
    if (!fields.includes('id') || typeof id !== 'string' || !/^[a-z0-9-]{1,64}$/.test(id) || ids.has(id))
      throw new Error('Use distinct short source IDs.');
    ids.add(id);
    if (fields.length === 2 && fields.includes('text') && validText(text))
      approved.push({ id, text });
    else if (fields.length === 3 && fields.includes('url') && fields.includes('sha256') && pinnedURL(url) &&
             typeof sha256 === 'string' && /^[a-f0-9]{64}$/.test(sha256))
      approved.push({ id, url, sha256 });
    else throw new Error('Expected a bounded note or a pinned public text source.');
  }
  return approved;
}

async function download(source, signal, request) {
  const response = await request(source.url, {
    method: 'GET', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
    headers: { 'accept-encoding': 'identity' }, cache: 'no-store', signal
  });
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Missing source.');
  const cancel = () => { reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    signal.throwIfAborted();
    const size = response.headers.get('content-length');
    const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    if (response.status !== 200 || response.redirected || (response.url && response.url !== source.url) ||
        !['text/plain', 'text/markdown', 'application/json'].includes(type) ||
        (response.headers.get('content-encoding') ?? 'identity') !== 'identity' ||
        (size !== null && (!/^\d+$/.test(size) || Number(size) > maxBytes)))
      throw new Error('Invalid source response.');

    const bytes = Buffer.alloc(maxBytes);
    let used = 0;
    while (true) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      if (!value.byteLength || used + value.byteLength > maxBytes)
        throw new Error('Invalid source length.');
      bytes.set(value, used);
      used += value.byteLength;
    }
    const raw = bytes.subarray(0, used);
    if ((size !== null && Number(size) !== used) || digest(raw) !== source.sha256)
      throw new Error('Source mismatch.');
    // Preserve a possible BOM so the returned text still matches its evidence hash.
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw);
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
  }
}

// Validate and snapshot the entire list before the first request. Return only inert evidence.
export async function learn(sources, signal, request = fetch) {
  const approved = validateSources(sources);
  const deadline = AbortSignal.timeout(10_000);
  const stop = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const records = [];
  try {
    for (const source of approved) {
      stop.throwIfAborted();
      const text = Object.hasOwn(source, 'text') ? source.text : await download(source, stop, request);
      stop.throwIfAborted();
      if (!validText(text)) throw new Error('Invalid text.');
      records.push({ id: source.id, sha256: digest(text), text });
    }
  } catch {
    throw new Error(stop.aborted ? 'Learning stopped.' : 'Approved source could not be verified.');
  }
  return records;
}
