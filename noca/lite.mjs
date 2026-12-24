// SPDX-License-Identifier: MIT
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const routes = ['/session/initiate', '/navigation/go_to_url', '/state/get_current_state', '/session/cleanup'];
export const catalogURL = 'https://haseltonmediagroup.com/apps/';
export const listingBase = 'https://play.google.com/store/apps/details?id=';
export const validId = id => typeof id === 'string' && id.length <= 180 &&
  /^[a-zA-Z][a-zA-Z0-9_]*(?:\.[a-zA-Z][a-zA-Z0-9_]*)+$/.test(id);

export class JobError extends Error {}
export class BrowserError extends JobError {}
export class AccessError extends JobError {
  constructor(source, status = null) {
    const reason = source === 'page' ? 'The rendered page indicates an access restriction. Its HTTP status is unknown.'
      : (source === 'controller' ? 'The NOCA browser service' : 'The public catalog HTML request') +
        ' returned HTTP ' + status + '.';
    super(reason + ' Stopped without retrying.');
    this.source = source;
    this.status = status;
  }
}

export function checkAccess(source, status) {
  if ([401, 403, 429].includes(status)) throw new AccessError(source, status);
}

function requireSandbox(name) {
  if (typeof name !== 'string' || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(name))
    throw new JobError('Use the name of a dedicated Lite sandbox (lowercase letters, digits and hyphens).');
}

// The host Go CLI unwraps the Python agent envelope. Never forward raw
// command errors, browser responses, headers or sandbox paths to the caller.
async function noca(args) {
  try {
    const { stdout } = await execute('noca', args, {
      shell: false, timeout: 95_000, killSignal: 'SIGKILL', maxBuffer: 12 * 1024 * 1024
    });
    const data = JSON.parse(stdout);
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error();
    return data;
  } catch (error) {
    if (error.code === 'ENOENT') throw new JobError('Install NVIDIA NOCA and put noca on PATH.');
    const step = args[1] === 'session' ? 'session ' + args[2] : args[1];
    throw new JobError('NOCA ' + step + ' failed or returned invalid data. Check the linked sandbox and session status.');
  }
}

export async function checkRoutes(sandbox, invoke = noca) {
  requireSandbox(sandbox);
  const data = await invoke(['sandbox', 'tools', sandbox, '--output', 'json']);
  if (!Array.isArray(data.tools) || !routes.every(path => data.tools.some(tool =>
    tool?.service === 'browser' && tool.method === 'POST' && tool.path === path && tool.available === true)))
    throw new JobError('Missing required NOCA Lite browser routes.');
  return { browserRoutes: routes.length, desktopTested: false };
}

// Use an exclusive sandbox. NOCA send and terminate address the current
// session, so never force-replace a session or assume ownership after a failure.
export async function withBrowser(sandbox, work, { invoke = noca, signal } = {}) {
  requireSandbox(sandbox);
  const id = 'opdis-' + randomUUID();
  const session = (action, ...flags) => invoke(['task', 'session', action, sandbox, ...flags]);
  const verify = (data, expected) => {
    if (data.session_id !== id || data.status !== expected)
      throw new JobError('Unexpected NOCA session. Inspect the dedicated sandbox before reusing it.');
  };
  const ownership = async () => verify(await session('status', '--limit', '1'), 'running');
  function checkpoint() {
    if (signal?.aborted) throw new JobError('Job interrupted or time budget reached.');
  }
  async function send(path, body) {
    const response = await invoke(['task', 'send', sandbox, '--service', 'browser', '--method', 'POST',
      '--path', path, '--json', JSON.stringify(body), '--timeout', '30']);
    if (response.session_id !== id || response.service !== 'browser' ||
        response.method !== 'POST' || response.path !== path || !Number.isInteger(response.status_code))
      throw new JobError('Unexpected NOCA response. Check session ownership.');
    // Controller HTTP errors can arrive with CLI exit code zero.
    checkAccess('controller', response.status_code);
    if (response.status_code < 200 || response.status_code >= 300)
      throw new BrowserError('Browser request failed on ' + path + ' (HTTP ' + response.status_code + ').');
    if (!response.body || typeof response.body !== 'object' || Array.isArray(response.body))
      throw new JobError('Invalid browser response.');
    return response.body;
  }

  checkpoint();
  verify(await session('start', '--session-id', id), 'running');
  let browserId;
  let completed = false;
  try {
    checkpoint();
    const init = await send('/session/initiate', {});
    if (typeof init.session_id !== 'string' || !/^[A-Za-z0-9_.-]{1,128}$/.test(init.session_id))
      throw new JobError('Missing browser session ID. Inspect the target before reuse.');
    browserId = init.session_id;
    // Only these two destinations can be requested, even by an imported job.
    async function observe(appId) {
      if (appId !== undefined && !validId(appId)) throw new JobError('Invalid Play package ID.');
      const url = appId === undefined ? catalogURL : listingBase + appId;
      checkpoint();
      await ownership();
      checkpoint();
      await send('/navigation/go_to_url', { session_id: browserId, url });
      checkpoint();
      const page = await send('/state/get_current_state', { session_id: browserId });
      checkpoint();
      // Never return a screenshot or text from an unexpected destination.
      if (page.result?.url !== url)
        throw new BrowserError('Unexpected browser destination or missing page state.');
      return page;
    }
    const result = await work(observe);
    checkpoint();
    completed = true;
    return result;
  } finally {
    let clean = false;
    try {
      if (browserId) {
        await ownership();
        await send('/session/cleanup', { session_id: browserId });
      }
      clean = true;
    } finally {
      await ownership();
      const status = signal?.aborted ? 'interrupted' : completed && clean ? 'succeeded' : 'failed';
      verify(await session('terminate', '--status', status), status);
    }
  }
}
