// SPDX-License-Identifier: MIT
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { AccessError, BrowserError, JobError, catalogURL, checkAccess, checkRoutes,
  listingBase, validId, withBrowser } from './lite.mjs';
import { renderReport } from './report.mjs';

const usage = [
  'node run.mjs noca check SANDBOX',
  'node run.mjs noca inspect SANDBOX',
  'node run.mjs noca audit SANDBOX [1-60] [--browser-only]'
].join('\n');
const maxSource = 2 * 1024 * 1024;

// Treat page text as data. Rebuild each URL from one validated package ID.
// browser-use also prints unquoted href attributes and may truncate long values.
export function packagesFrom(source) {
  const ids = new Set();
  if (typeof source !== 'string') return [];
  const links = /(?:^|\s)href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+))/gi;
  for (const match of source.slice(0, maxSource).matchAll(links)) {
    const href = (match[1] ?? match[2] ?? match[3]).replaceAll('&amp;', '&');
    if (!href.startsWith(listingBase) || href.length > 1024) continue;
    const query = new URL(href).searchParams;
    const id = query.get('id');
    if (query.getAll('id').length === 1 && validId(id)) ids.add(id);
  }
  return [...ids];
}

// NOCA's visible DOM can omit links below the fold. For a catalog-wide
// audit, read the fixed public HTML once, without redirects or login data.
async function publicLinks(fetchPage, signal) {
  const deadline = AbortSignal.timeout(12_000);
  const response = await fetchPage(catalogURL, {
    redirect: 'error', credentials: 'omit', signal: signal ? AbortSignal.any([signal, deadline]) : deadline
  });
  checkAccess('catalog', response.status);
  if (!response.ok || !/^text\/html\b/i.test(response.headers.get('content-type') || '')) return [];
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.length;
    if (bytes > maxSource) return [];
    chunks.push(chunk);
  }
  return packagesFrom(Buffer.concat(chunks).toString('utf8'));
}

function titleOf(page) {
  const title = page.result.title;
  const text = typeof title === 'string' ? title.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim().slice(0, 180) : '';
  // The controller's 200 only confirms its own state request. A rendered
  // denial is a signal for review, never proof of the destination's HTTP status.
  const elements = page.result.interactive_elements;
  if (/^(?:(?:HTTP|Error)\s*)?(?:403\b|Forbidden\b|Access denied\b|Too many requests\b|Just a moment\b)/i.test(text) ||
      (typeof elements === 'string' && /\b(?:403\s*[-:–]?\s*Forbidden|Error\s*403\b|Access denied\b|Verify you are human\b)/i.test(elements.slice(0, 800))))
    throw new AccessError('page');
  return text;
}

async function capture(directory, stem, data) {
  if (typeof data !== 'string' || !data || data.length > 5_600_000 ||
      data.length % 4 || /[^A-Za-z0-9+/=]/.test(data)) return null;
  const img = Buffer.from(data, 'base64');
  if (img.length < 24 || img.toString('base64') !== data) return null;
  let extension;
  if (img.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' &&
      img.subarray(-8).toString('hex') === '49454e44ae426082') extension = '.png';
  else if (img.subarray(0, 3).toString('hex') === 'ffd8ff' && img.readUInt16BE(img.length - 2) === 0xffd9)
    extension = '.jpg';
  else return null;
  const file = stem + extension;
  await save(directory, file, img);
  return file;
}

const save = (dir, file, bytes) => writeFile(join(dir, file), bytes, { flag: 'wx', mode: 0o600 });

export async function runJob({ task, sandbox, limit = 60, browserOnly = false },
  { root = 'results', invoke, fetchPage = fetch, signal = AbortSignal.timeout(20 * 60_000) } = {}) {
  if (!['inspect', 'audit'].includes(task) || !Number.isInteger(limit) || limit < 1 || limit > 60)
    throw new JobError(usage);
  const createdAt = new Date().toISOString();
  let directory, report;
  async function inspect(observe) {
    const page = await observe();
    await prepareReport();
    report.catalog.title = titleOf(page);
    report.catalog.image = await capture(directory, 'catalog', page.screenshot);
    if (task === 'inspect') return;

    let ids = [];
    if (!browserOnly) {
      try { ids = await publicLinks(fetchPage, signal); }
      catch (error) {
        if (error instanceof AccessError) throw error;
        // Network unavailable. Use the smaller rendered set and label its scope.
      }
    }
    if (ids.length) report.discovery = 'html';
    else {
      ids = packagesFrom(page.result.interactive_elements);
      if (ids.length) report.discovery = 'browser';
    }
    report.found = ids.length;
    for (const appId of ids.slice(0, limit)) {
      const row = { appId, url: listingBase + appId, title: '', outcome: 'unavailable', image: null };
      try {
        const listing = await observe(appId);
        row.title = titleOf(listing);
        row.outcome = /.+ - (?:Apps|Games) on Google Play$/i.test(row.title) ? 'observed' : 'review';
        if (row.outcome === 'review')
          row.image = await capture(directory, 'app-' + (report.rows.length + 1), listing.screenshot);
      } catch (error) {
        if (error instanceof AccessError) {
          report.rows.push({ ...row, outcome: 'restricted' });
          throw error;
        }
        // An HTTP error or off-target page isn't proof that a listing is broken.
        // Transport loss or protocol errors stop the entire job. Never retry a send.
        if (!(error instanceof BrowserError)) throw error;
      }
      report.rows.push(row);
    }
  }
  async function prepareReport() {
    await mkdir(root, { recursive: true, mode: 0o700 });
    directory = await mkdtemp(join(root, 'noca-'));
    report = { task, createdAt, catalog: { url: catalogURL, title: '', image: null },
      discovery: 'none', found: 0, rows: [], incomplete: true };
  }
  try {
    await withBrowser(sandbox, inspect, { invoke, signal });
    report.incomplete = task === 'audit' && (!report.found || report.found > report.rows.length ||
      (!browserOnly && report.discovery !== 'html'));
  } catch (error) {
    if (error instanceof AccessError) {
      if (!report) await prepareReport();
      report.access = { source: error.source, status: error.status, message: error.message };
      error.message += ' See ' + join(directory, 'report.html');
    }
    throw error;
  } finally {
    // Preserve checked rows if the browser disconnects or cleanup fails.
    if (report) {
      await save(directory, 'report.json', JSON.stringify(report, null, 2) + '\n');
      await save(directory, 'report.html', renderReport(report));
    }
  }
  return { directory, report };
}

export async function main(args) {
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  try {
    if (args.length === 0 || (args.length === 1 && args[0] === '--help')) return console.log(usage);
    const [task, sandbox, ...options] = args;
    if (!sandbox) throw new JobError(usage);
    if (task === 'check' && !options.length)
      return console.log(JSON.stringify(await checkRoutes(sandbox)));
    const browserOnly = task === 'audit' && options.at(-1) === '--browser-only';
    if (browserOnly) options.pop();
    if (options.length && (task !== 'audit' || options.length !== 1 || !/^[1-9]\d?$/.test(options[0])))
      throw new JobError(usage);
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20 * 60_000)]);
    const { directory, report } = await runJob({
      task, sandbox, limit: Number(options[0] ?? 60), browserOnly
    }, { signal });
    const review = report.rows.filter(row => row.outcome !== 'observed').length;
    console.log(JSON.stringify({ task, discovery: report.discovery, found: report.found,
      checked: report.rows.length, review, incomplete: report.incomplete, report: join(directory, 'report.html') }));
    if (review || report.incomplete) process.exitCode = 2;
  } catch (error) {
    console.error(error instanceof JobError ? error.message : 'NOCA job failed. Check private output storage and sandbox status.');
    process.exitCode = controller.signal.aborted ? 130 : 1;
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  }
}
