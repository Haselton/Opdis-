// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { catalogURL, checkRoutes, listingBase, withBrowser } from './lite.mjs';
import { packagesFrom, runJob } from './worker.mjs';
import { renderReport } from './report.mjs';

const png = 'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAGUlEQVR4nGNkCExnIAUwkaR6VMOohiGlAQBl1wDYW3oAUQAAAABJRU5ErkJggg==';
const sandbox = 'dedicated-test';
const job = { task: 'audit', sandbox, browserOnly: true };
const href = listingBase + 'org.example.one';

async function fixture(t, modify = () => {}) {
  const root = await mkdtemp(join(tmpdir(), 'opdis-test-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const calls = [], sends = [];
  let id, url;
  const invoke = async args => {
    calls.push(args);
    const value = flag => args[args.indexOf('--' + flag) + 1];
    assert.equal(args[0], 'task');
    assert.ok(!args.includes('--force'));
    if (args[1] === 'session') {
      assert.equal(args[3], sandbox);
      if (args[2] === 'start') {
        id = value('session-id');
        assert.match(id, /^opdis-[0-9a-f-]+$/);
      }
      const response = { session_id: id, status: args[2] === 'terminate' ? value('status') : 'running' };
      modify(args[2], response);
      return response;
    }
    assert.equal(args[1], 'send');
    assert.equal(args[2], sandbox);
    assert.equal(value('service'), 'browser');
    assert.equal(value('method'), 'POST');
    assert.equal(value('timeout'), '30');
    const path = value('path');
    const data = JSON.parse(value('json'));
    sends.push([path, data]);
    if (path !== '/session/initiate') assert.equal(data.session_id, 'browser-123');
    let body;
    switch (path) {
      case '/session/initiate': assert.deepEqual(data, {}); body = { session_id: 'browser-123' }; break;
      case '/navigation/go_to_url': url = data.url; body = { result: 'Navigated' }; break;
      case '/state/get_current_state':
        body = { result: { url, title: url === catalogURL ? 'Demo' : 'Sample - Apps on Google Play',
          interactive_elements: '[3]<a href=' + href + ' />' }, screenshot: png }; break;
      case '/session/cleanup': body = { message: 'closed' }; break;
      default: assert.fail('Unexpected browser route');
    }
    const response = { session_id: id, service: 'browser', method: 'POST', path, status_code: 200,
      headers: { private: 'hidden-header' }, body };
    modify(path, response, url);
    return response;
  };
  return { root, invoke, calls, sends, fetchPage: () => assert.fail('Unexpected host request') };
}

test('NOCA catalog check requires all four browser routes without starting a job', async () => {
  const tools = ['/session/initiate', '/navigation/go_to_url', '/state/get_current_state', '/session/cleanup']
    .map(path => ({ service: 'browser', method: 'POST', available: true, path }));
  const invoke = args => {
    assert.deepEqual(args, ['sandbox', 'tools', sandbox, '--output', 'json']);
    return { tools };
  };
  assert.deepEqual(await checkRoutes(sandbox, invoke), { browserRoutes: 4, desktopTested: false });
  tools[0].available = false;
  await assert.rejects(checkRoutes(sandbox, invoke), /Missing required/);
});

test('NOCA rejects command flags, unexpected jobs and invalid budgets before dispatch', async () => {
  const invoke = () => assert.fail('Unexpected call');
  for (const change of [{ sandbox: '--force' }, { sandbox: '../../alias' }, { task: 'terminal' },
    { limit: 0 }, { limit: 61 }, { limit: 2.5 }])
    await assert.rejects(runJob({ ...job, ...change }, { invoke }), /dedicated|node run/);
});

test('NOCA link extraction ignores other origins, invalid and truncated IDs and duplicate query keys', () => {
  const html = ['<a href="' + href + '&amp;hl=en">', 'href=' + href, "href='" + listingBase + "org.example.two'",
    'href=https://other.example/?next=' + href, 'href=' + href + '...', 'href=' + href + '&id=org.bad',
    'href=' + listingBase + 'org.hi%2F..', 'href=' + listingBase + 'org.12', 'data-href=' + href,
    'href=' + listingBase + 'org.a-1', 'href=' + listingBase + 'org.a#extract'].join(' ');
  assert.deepEqual(packagesFrom(html), ['org.example.one', 'org.example.two', 'org.a']);
});

test('NOCA inspect uses separate session IDs, private files and no host fetch', async t => {
  const f = await fixture(t);
  const { report, directory } = await runJob({ task: 'inspect', sandbox }, f);
  assert.equal(report.catalog.image, 'catalog.png');
  assert.deepEqual(f.sends.map(([path]) => path),
    ['/session/initiate', '/navigation/go_to_url', '/state/get_current_state', '/session/cleanup']);
  assert.equal(f.sends[1][1].url, catalogURL);
  assert.equal(f.calls.at(-1).at(-1), 'succeeded');
  assert.equal((await readFile(join(directory, 'catalog.png'))).toString('base64'), png);
  for (const name of ['report.json', 'report.html']) {
    assert.doesNotMatch(await readFile(join(directory, name), 'utf8'), /browser-123|hidden-header|interactive_elements|org.example/);
    if (process.platform !== 'win32') assert.equal((await stat(join(directory, name))).mode & 0o077, 0);
  }
});

test('NOCA audit limits requests, strips extra parameters and escapes hostile titles', async t => {
  const f = await fixture(t, (step, response, url) => {
    if (step === '/state/get_current_state' && url === href) response.body.result.title = '<script>alert(1)</script>';
  });
  let requested;
  f.fetchPage = async (url, options) => {
    requested = [url, options.redirect, options.credentials];
    return new Response('<a href="' + href + '&hl=en">A</a><a href="' + listingBase + 'org.example.two">B</a>',
      { headers: { 'content-type': 'text/html; charset=UTF-8' } });
  };
  const { report, directory } = await runJob({ ...job, limit: 1, browserOnly: false }, f);
  assert.deepEqual(requested, [catalogURL, 'error', 'omit']);
  assert.equal(report.found, 2);
  assert.equal(report.discovery, 'html');
  assert.equal(report.rows[0].outcome, 'review');
  assert.equal(report.rows[0].image, 'app-1.png');
  assert.deepEqual(f.sends.map(([,body]) => body.url).filter(Boolean), [catalogURL, href]);
  const html = await readFile(join(directory, 'report.html'), 'utf8');
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /1 left unchecked/);
  report.catalog.image = 'https://other.invalid/test.png';
  assert.doesNotMatch(renderReport(report), /<script>|other\.invalid/);
});

test('NOCA audit falls back to rendered links and omits absent captures', async t => {
  const f = await fixture(t, (step, response) => {
    if (step === '/state/get_current_state') response.body.screenshot = null;
  });
  f.fetchPage = async () => { throw new Error('Offline'); };
  const { report, directory } = await runJob({ ...job, browserOnly: false }, f);
  assert.equal(report.discovery, 'browser');
  assert.equal(report.incomplete, true);
  assert.equal(report.rows[0].outcome, 'observed');
  assert.deepEqual((await readdir(directory)).sort(), ['report.html', 'report.json']);
});

test('NOCA reports no discoverable links and discards a malformed capture', async t => {
  const f = await fixture(t, (step, response) => {
    if (step === '/state/get_current_state') {
      response.body.result.interactive_elements = '';
      response.body.screenshot = png.slice(0, -8);
    }
  });
  const { report } = await runJob(job, f);
  assert.equal(report.discovery, 'none');
  assert.equal(report.catalog.image, null);
  assert.deepEqual(report.rows, []);
});

test('NOCA never saves a redirected page or reports controller errors as broken links', async t => {
  for (const redirect of [true, false]) {
    const f = await fixture(t, (step, response, url) => {
      if (step !== '/state/get_current_state' || url !== href) return;
      if (redirect) response.body.result.url = 'https://outside.invalid/private';
      else response.status_code = 500;
    });
    const { report, directory } = await runJob(job, f);
    assert.equal(report.rows[0].outcome, 'unavailable');
    assert.equal(report.rows[0].image, null);
    assert.doesNotMatch(JSON.stringify(report), /outside|Sample/);
    assert.equal((await readdir(directory)).length, 3);
  }
});

test('NOCA refuses a busy sandbox and never stops an unrelated session', async t => {
  const busy = await fixture(t, step => { if (step === 'start') throw new Error('busy'); });
  await assert.rejects(runJob(job, busy), /busy/);
  assert.equal(busy.calls.length, 1);
  const lost = await fixture(t, (step, response) => { if (step === 'status') response.session_id = 'different'; });
  await assert.rejects(runJob(job, lost), /Unexpected NOCA session/);
  assert.deepEqual(lost.sends.map(([path]) => path), ['/session/initiate']);
  assert.ok(!lost.calls.some(args => args.includes('terminate')));
});

test('NOCA stops on invalid response metadata and never repeats an uncertain navigation', async t => {
  const f = await fixture(t, (step, response) => {
    if (step === '/navigation/go_to_url') response.service = 'unexpected';
  });
  await assert.rejects(runJob(job, f), /Unexpected NOCA response/);
  assert.equal(f.sends.filter(([path]) => path === '/navigation/go_to_url').length, 1);
  assert.equal(f.sends.at(-1)[0], '/session/cleanup');
  assert.equal(f.calls.at(-1).at(-1), 'failed');
});

test('NOCA cleanup failure still ends the Lite session and fails the job', async t => {
  const f = await fixture(t, (step, response) => { if (step === '/session/cleanup') response.status_code = 500; });
  await assert.rejects(runJob(job, f), /cleanup/);
  assert.equal(f.calls.at(-1).at(-1), 'failed');
  const [folder] = await readdir(f.root);
  const partial = JSON.parse(await readFile(join(f.root, folder, 'report.json')));
  assert.equal(partial.incomplete, true);
  assert.equal(partial.rows.length, 1);
  assert.match(await readFile(join(f.root, folder, 'report.html'), 'utf8'), /Incomplete run/);
});

test('NOCA cancellation stops dispatch and cleans up browser and Lite state', async t => {
  const controller = new AbortController();
  const f = await fixture(t, step => { if (step === '/navigation/go_to_url') controller.abort(); });
  await assert.rejects(runJob(job, { ...f, signal: controller.signal }), /interrupted/);
  assert.equal(f.sends.at(-1)[0], '/session/cleanup');
  assert.equal(f.calls.at(-1).at(-1), 'interrupted');
});

test('NOCA observer accepts a package ID only, never a free-form address', async t => {
  const f = await fixture(t);
  await assert.rejects(withBrowser(sandbox, observe => observe('https://other.invalid/'), f), /package ID/);
  assert.equal(f.sends.length, 2);
});

test('NOCA stops on an actual catalog 403 instead of using rendered links as a fallback', async t => {
  const f = await fixture(t);
  f.fetchPage = async () => new Response('Forbidden', { status: 403 });
  await assert.rejects(runJob({ ...job, browserOnly: false }, f), /catalog HTML request returned HTTP 403/);
  assert.equal(f.sends.filter(([path]) => path === '/navigation/go_to_url').length, 1);
  const [folder] = await readdir(f.root);
  const report = JSON.parse(await readFile(join(f.root, folder, 'report.json')));
  assert.equal(report.access.source, 'catalog');
  assert.equal(report.access.status, 403);
  assert.equal(report.incomplete, true);
  assert.equal(report.rows.length, 0);
});

test('NOCA distinguishes controller denial from a rendered access page and stops the batch', async t => {
  for (const source of ['page', 'controller']) {
    const f = await fixture(t, (step, response, url) => {
      if (step !== '/state/get_current_state') return;
      if (url === catalogURL) response.body.result.interactive_elements += ' href=' + listingBase + 'org.example.two';
      else if (source === 'controller') response.status_code = 403;
      else response.body.result.title = '403 Forbidden';
    });
    await assert.rejects(runJob(job, f), /Stopped without retrying/);
    assert.equal(f.sends.at(-1)[0], '/session/cleanup');
    assert.equal(f.calls.at(-1).at(-1), 'failed');
    const [folder] = await readdir(f.root);
    const report = JSON.parse(await readFile(join(f.root, folder, 'report.json')));
    assert.equal(report.access.source, source);
    assert.equal(report.access.status, source === 'controller' ? 403 : null);
    assert.equal(report.found, 2);
    assert.equal(report.rows.length, 1);
    assert.equal(report.rows[0].outcome, 'restricted');
    assert.equal(report.rows[0].image, null);
    assert.equal(f.sends.filter(([path]) => path === '/navigation/go_to_url').length, 2);
  }
});

test('NOCA drops visible challenge content before any screenshot or catalog fetch', async t => {
  const f = await fixture(t, (step, response) => {
    if (step === '/state/get_current_state') response.body.result.interactive_elements = 'Verify you are human';
  });
  await assert.rejects(runJob({ ...job, browserOnly: false }, f), /HTTP status is unknown/);
  const [folder] = await readdir(f.root);
  assert.deepEqual((await readdir(join(f.root, folder))).sort(), ['report.html', 'report.json']);
});
