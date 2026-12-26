// SPDX-License-Identifier: MIT
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const lab = fileURLToPath(new URL('./lab.mjs', import.meta.url));
const text = fileURLToPath(new URL('./text.mjs', import.meta.url));
const tool = fileURLToPath(new URL('./tool.mjs', import.meta.url));

// A separate, short-lived interpreter with a closed instruction set. No model-written JS.
export function isolate(job, data, signal) {
  signal.throwIfAborted();
  const input = JSON.stringify({ job, data });
  if (Buffer.byteLength(input) > 131072) throw new Error('Lab input too large.');
  return new Promise((resolve, reject) => {
    const fail = () => reject(new Error('Restricted tool evaluation failed.'));
    const child = execFile(process.execPath, [
      '--permission', '--allow-fs-read=' + lab, '--allow-fs-read=' + tool, '--allow-fs-read=' + text,
      '--disallow-code-generation-from-strings', '--max-old-space-size=32', lab
    ], { env: {}, timeout: 3000, maxBuffer: 32768, signal, killSignal: 'SIGKILL' }, (error, out) => {
      if (error || signal.aborted) return fail();
      try { resolve(JSON.parse(out)); } catch { fail(); }
    });
    child.stdin.on('error', fail);
    child.stdin.end(input);
  });
}
