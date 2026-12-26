// SPDX-License-Identifier: MIT
import { createServer } from 'node:http';
import { once } from 'node:events';

export const candidate = { steps: [{ op: 'multiply', value: 2 }] };

// Exercise real loopback HTTP with two scripted endpoints. No model download or physical GPU.
export async function pair(t, override = () => {}) {
  const requests = [], peers = [];
  for (const role of [0, 1]) {
    const model = role ? 'reviewer:1' : 'author:2';
    const digest = (role ? 'a' : 'b').repeat(64);
    const server = createServer(async (req, res) => {
      let data = '';
      for await (const chunk of req) data += chunk;
      const path = req.url;
      const body = data ? JSON.parse(data) : undefined;
      requests.push({ role, path, body });
      const replies = {
        '/api/status': { cloud: { disabled: true } },
        '/api/tags': { models: [{ model, name: model, digest, details: { format: 'gguf' } }] },
        '/api/generate': { model, response: JSON.stringify(role ? { endorse: true } : candidate),
          done: true, done_reason: 'stop', eval_count: 15 }
      };
      if (!Object.hasOwn(replies, path)) return res.writeHead(404).end();
      const reply = replies[path];
      if (override({ path, role, res, reply, requests }) === true) return;
      res.end(JSON.stringify(reply));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => { server.close(); server.closeAllConnections(); });
    peers.push({ url: 'http://127.0.0.1:' + server.address().port, model, digest });
  }
  return { peers, requests };
}
