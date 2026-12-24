// SPDX-License-Identifier: MIT
// Run the OPDIS job through NVIDIA's standalone Python CLI on a disposable VM.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { checkRoutes, JobError, catalogURL } from '../lite.mjs';
import { runJob } from '../worker.mjs';

const run = promisify(execFile);
const temp = process.env.OPDIS_LIVE_DIR;
if (!temp || process.env.NOCA_AGENT_SERVICES__BROWSER_URL !== 'https://127.0.0.1:8001')
  throw new Error('Use the isolated live check launcher.');
const sandbox = 'opdis-live';
const options = { timeout: 90_000, killSignal: 'SIGKILL', maxBuffer: 12 * 1024 * 1024 };
let evidence;
let closed = false;
let ended = false;

async function invoke(args) {
  let command, flags;
  if (args[0] === 'sandbox' && args[1] === 'tools') {
    command = 'lite-tools';
    flags = [];
  } else if (args[0] === 'task' && args[1] === 'session' &&
             ['start', 'status', 'terminate'].includes(args[2])) {
    command = 'lite-' + args[2];
    flags = args.slice(4);
  } else if (args[0] === 'task' && args[1] === 'send' && args[4] === 'browser') {
    command = 'lite-request';
    flags = args.slice(3);
  } else throw new JobError('Unsupported Lite operation.');

  let result;
  try {
    const argv = ['--state-dir', join(temp, 'state'), command, ...flags];
    const { stdout } = await run('noca-agent', argv, options);
    const envelope = JSON.parse(stdout);
    if (!envelope.ok || envelope.command !== command || !envelope.data) throw new Error();
    result = envelope.data;
  } catch (error) {
    let reason;
    try { reason = JSON.parse(error.stdout).error.code; } catch { /* keep local logs private */ }
    if (!/^[a-z_]{1,60}$/.test(reason || '')) reason = 'execution_error';
    throw new JobError('Standalone NOCA ' + command + ' failed (' + reason + ').');
  }
  if (command === 'lite-request') {
    const route = flags[flags.indexOf('--path') + 1];
    console.log('NOCA browser service ' + route + ' HTTP ' + result.status_code);
    if (result.status_code >= 500 && typeof result.body?.detail === 'string') {
      // This controller may wrap a browser exception as HTTP 500. Retain
      // exception classes and library method names only. No page text or paths.
      const details = result.body.detail;
      const labels = details.match(/\b(?:[a-zA-Z]{2,28}(?:Error|Exception|Timeout|Event|Watchdog)|net::ERR_[A-Z_]+|CDP|[Tt]imeout|[Tt]imed out|[Cc]onnection refused|[Nn]ot connected|[Nn]ot found|[Nn]o active [a-z]+|[Mm]issing [a-z]+|[Hh]as no attribute '[a-z_]+')\b/g) || [];
      console.error('Browser diagnostics: ' + ([...new Set(labels)].slice(0, 8).join(', ') || 'unclassified'));
    }
    if (route === '/session/cleanup') closed = result.status_code === 200;
    if (route === '/state/get_current_state' && result.status_code === 200 &&
        result.body?.result?.url === catalogURL) {
      // Read the existing tab. Never navigate again or fetch a substitute page.
      try {
        const { stdout } = await run(process.env.OPDIS_BROWSER_PY, ['noca/live/observe.py'], options);
        evidence = JSON.parse(stdout);
      } catch { throw new JobError('Could not verify the existing HMG tab.'); }
      if (!Number.isInteger(evidence.status)) throw new JobError('Missing navigation status.');
      console.log('Browser navigation to ' + catalogURL + ' HTTP ' + evidence.status);
      if (evidence.status !== 200) throw new JobError('Unexpected page status. Stopped without retrying.');
    }
  }
  if (command === 'lite-terminate') ended = result.status === 'succeeded';
  return result;
}

try {
  await checkRoutes(sandbox, invoke);
  const { report, directory } = await runJob({ task: 'inspect', sandbox }, {
    root: join(temp, 'results'), invoke, signal: AbortSignal.timeout(150_000)
  });
  // Some NOCA builds return the hostname as the title (NVIDIA/NOCA#115).
  // Check the live document independently. Keep the original report intact.
  const checks = {
    documentTitle: evidence?.titleMatches === true,
    catalogHeading: evidence?.catalog === true,
    playLinks: Number.isInteger(evidence?.links) && evidence.links > 0,
    nocaCapture: Boolean(report.catalog.image),
    reportComplete: !report.incomplete,
    browserClosed: closed,
    liteSessionEnded: ended
  };
  console.log('Live checks: ' + JSON.stringify(checks));
  console.log('NOCA title field: ' + (/Haselton Media Group/i.test(report.catalog.title) ? 'HMG title' :
    report.catalog.title === 'haseltonmediagroup.com' ? 'hostname' : 'other'));
  if (Object.values(checks).includes(false)) throw new JobError('One or more live checks failed.');
  const { stdout } = await run(process.env.OPDIS_BROWSER_PY, ['-c',
    'from PIL import Image; import sys; im=Image.open(sys.argv[1]); im.load(); print(*im.size)',
    join(directory, report.catalog.image)], options);
  if (!/^\d+ \d+$/.test(stdout.trim())) throw new JobError('Invalid capture dimensions.');
  console.log('HMG catalog verified. Google Play detail links in the rendered page: ' + evidence.links);
  console.log('NOCA browser capture decoded (width x height): ' + stdout.trim().replace(' ', ' x '));
  console.log('PASS: OPDIS report written, browser closed, Lite session succeeded.');
} catch (error) {
  console.error(error instanceof JobError ? error.message : 'The live inspection did not complete.');
  process.exitCode = 1;
}
