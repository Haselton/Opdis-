// SPDX-License-Identifier: MIT
import { dispatch, status } from './mission.mjs';
import { openMission } from './store.mjs';

const versions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const validId = id => Number.isSafeInteger(id) || (typeof id === 'string' && id.length <= 128);

function catalog(text) {
  const input = text ? { type: 'string', minLength: 1, maxLength: 2048 } :
    { type: 'number', minimum: -1e12, maximum: 1e12 };
  const tool = (name, description, properties) => ({ name, description,
    inputSchema: { type: 'object', properties, required: Object.keys(properties), additionalProperties: false },
    annotations: { readOnlyHint: name === 'opdis_status', destructiveHint: false,
      idempotentHint: name === 'opdis_status', openWorldHint: name === 'opdis_step' } });
  return [
    tool('opdis_status', 'Check mission phase, pause, remaining budget, lease and active version.', {}),
    tool('opdis_step', 'Spend one dispatch on the next approved stage. Stop at review or rejection.', {}),
    tool('opdis_apply', 'Spend one dispatch applying the active owner-approved tool to one input.', { input })
  ];
}

// Positive projection shared by every response. Review materials stay with the operator.
function summary({ phase, paused, remaining, inFlight, leaseExpired, version, output }) {
  return { phase, paused, remaining, inFlight, leaseExpired, version, output };
}

// One process per owner-selected mission. MCP never supplies a file, endpoint or mission ID.
export async function serve(id) {
  const store = openMission(id);
  const text = Boolean(store.read().config.base.text);
  const tools = catalog(text);
  let stage = 'new', active, closing = false;
  function shutdown() {
    closing = true;
    active?.abort.abort();
    process.stdin.destroy();
  }
  function reply(id, result, error) {
    if (closing) return;
    if (process.stdout.writableLength > 65536) return shutdown();
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result, error }) + '\n');
  }
  const fail = (id, code, message) => reply(id, undefined, { code, message });
  const invalid = id => fail(id, -32602, 'Invalid parameters.');
  function result(id, value) {
    const isError = value === undefined;
    const text = isError ? 'Unavailable. Check status or consult the mission owner.' : JSON.stringify(summary(value));
    reply(id, { content: [{ type: 'text', text }], isError });
  }
  function call(id, params) {
    const { name, arguments: args = {} } = params;
    if (!tools.some(t => t.name === name) || !object(args) ||
        Object.keys(params).some(k => !['name', 'arguments', '_meta'].includes(k))) return invalid(id);
    const apply = name === 'opdis_apply';
    const { input } = args;
    if (apply) {
      if (Object.keys(args).length !== 1 || !Object.hasOwn(args, 'input') ||
          (text ? typeof input !== 'string' || !input.trim() || input.length > 2048 || !input.isWellFormed()
            : !Number.isFinite(input) || Math.abs(input) > 1e12)) return invalid(id);
    } else if (Object.keys(args).length) return invalid(id);
    if (name === 'opdis_status') return result(id, status(store.read()));
    if (active) return result(id);
    const abort = new AbortController();
    const pending = dispatch(store, abort.signal, apply ? input : undefined)
      .then(value => { if (!abort.signal.aborted) result(id, value); },
        () => { if (!abort.signal.aborted) result(id); })
      .finally(() => { active = undefined; });
    active = { id, abort, pending };
  }

  function message(bytes) {
    let msg;
    try { msg = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
    catch { return fail(null, -32700, 'Invalid JSON.'); }
    if (!object(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string' ||
        (Object.hasOwn(msg, 'id') && !validId(msg.id))) return fail(null, -32600, 'Invalid request.');
    const { method, id, params = {} } = msg;
    if (id === undefined) {
      if (method === 'notifications/initialized' && stage === 'negotiated') stage = 'ready';
      if (method === 'notifications/cancelled' && active && params?.requestId === active.id)
        active.abort.abort();
      return;
    }
    if (!object(params)) return invalid(id);
    if (method === 'ping') return reply(id, {});
    if (method === 'initialize' && stage === 'new') {
      const version = params.protocolVersion;
      if (typeof version !== 'string' || !object(params.capabilities) || !object(params.clientInfo))
        return invalid(id);
      stage = 'negotiated';
      return reply(id, { protocolVersion: versions.includes(version) ? version : versions[0],
        capabilities: { tools: {} }, serverInfo: { name: 'opdis-autonomy', version: '1.0.0' } });
    }
    if (stage !== 'ready') return fail(id, -32002, 'Initialize first.');
    if (method === 'tools/list') return reply(id, { tools });
    if (method !== 'tools/call') return fail(id, -32601, 'Unknown method.');
    try { call(id, params); } catch { result(id); }
  }

  // Bound incomplete frames without buffering arbitrary lines. Ignore a partial line at EOF.
  const frame = Buffer.alloc(16384);
  let used = 0, oversized = false;
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  process.stdout.on('error', shutdown);
  try {
    for await (const chunk of process.stdin) {
      for (const byte of chunk) {
        if (closing) break;
        if (byte === 10) {
          if (oversized) fail(null, -32600, 'Frame too large.');
          else if (used) message(frame.subarray(0, used));
          used = 0;
          oversized = false;
        } else if (used < frame.length) frame[used++] = byte;
        else oversized = true;
      }
    }
  } catch {
    if (!closing) process.exitCode = 1;
  } finally {
    shutdown();
    await active?.pending;
    store.close();
    process.off('SIGINT', shutdown);
    process.off('SIGTERM', shutdown);
    process.stdout.off('error', shutdown);
  }
}
