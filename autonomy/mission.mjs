// SPDX-License-Identifier: MIT
import { createHash, randomUUID } from 'node:crypto';
import { learn, validateSources } from './sources.mjs';
import { validateCases, validateSuites, validateTool } from './tool.mjs';
import { validateTextTool, validateTextCases, validateTextSuites, textKey } from './text.mjs';
import { collaborate, validatePeers } from './peers.mjs';
import { isolate } from './isolate.mjs';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const tools = base => base?.text ? {
  tool: validateTextTool, cases: validateTextCases, suites: validateTextSuites, key: textKey, fit: 'fit-text',
  input: x => typeof x === 'string' && x.trim() && x.length <= 2048 && x.isWellFormed()
} : {
  tool: validateTool, cases: validateCases, suites: validateSuites, key: x => x, fit: 'fit',
  input: x => Number.isFinite(x) && Math.abs(x) <= 1e12
};
const stages = ['learn', 'propose', 'verify'];
function event(s, action, details = {}) {
  s.history.push({ at: new Date().toISOString(), action, remaining: s.remaining, ...details });
  // Controls remain usable even after a long sequence of manual pause/resume commands.
  if (s.history.length > 512) s.history.shift();
}

export function initialize(config) {
  if (!config || Object.keys(config).sort().join() !== 'base,budget,objective,peers,sources,suites' ||
      typeof config.objective !== 'string' || !config.objective.trim() ||
      Buffer.byteLength(config.objective) > 1024)
    throw new Error('Invalid mission configuration or objective.');
  const { budget, peers, base, suites } = config;
  if (!budget || Object.keys(budget).sort().join() !== 'steps,timeoutMs' ||
      !Number.isSafeInteger(budget.steps) || budget.steps < 3 || budget.steps > 24 ||
      !Number.isSafeInteger(budget.timeoutMs) || budget.timeoutMs < 1000 || budget.timeoutMs > 120000)
    throw new Error('Allow 3–24 dispatches with a 1000–120000 ms deadline each.');
  tools(base).tool(base);
  tools(base).suites(suites);
  if (Buffer.byteLength(JSON.stringify(config)) > 120 * 1024)
    throw new Error('Mission data exceeds 120 KiB.');
  validateSources(config.sources);
  if (!Array.isArray(peers) || peers.length) validatePeers(peers);
  if (config.sources.every(source => 'text' in source))
    checkEvidence(config.sources, config);
  const state = { missionId: randomUUID(), config: structuredClone(config), remaining: budget.steps, paused: true,
    phase: 'learn', lease: null, evidence: [], versions: [base], proposal: null, history: [] };
  event(state, 'initialized', { configHash: digest(config) });
  return state;
}

function ticket(s) {
  return digest([s.missionId, s.config, s.remaining, s.versions.at(-1), s.evidence, s.proposal]);
}

const questions = {
  learn: 'Which approved observations are available?',
  propose: 'Which tool explains the observations and training cases?',
  verify: 'Does the proposed change pass independent checks?',
  review: 'Does the owner accept this exact change?',
  rejected: 'Will the owner supply a different candidate?',
  approved: null,
  restored: null
};

export function status(s) {
  return { phase: s.phase, paused: s.paused, remaining: s.remaining, inFlight: s.lease?.job ?? null,
    leaseExpired: Boolean(s.lease && s.lease.until <= Date.now()), question: questions[s.phase],
    evidence: s.evidence.map(({ id, sha256 }) => ({ id, sha256 })),
    active: digest(s.versions.at(-1)), version: s.versions.length - 1 };
}

export function review(s) {
  return { ...status(s), activeTool: s.versions.at(-1), proposal: s.proposal,
    approvalId: s.phase === 'review' ? ticket(s) : null };
}

function ready(s) {
  if (s.paused) throw new Error('Mission stopped. Owner resume required.');
  if (s.lease) throw new Error('A dispatch is reserved. Stop before recovering a lost worker.');
}

// Owner operations are only reachable from the local CLI, never from model responses.
export function control(store, command, argument) {
  return store.change(s => {
    if (command === 'stop') {
      s.paused = true;
      s.lease = null;
    } else if (command === 'resume') {
      if (!s.paused) throw new Error('Mission already enabled.');
      s.paused = false;
    } else if (command === 'rollback') {
      if (s.versions.length < 2) throw new Error('No earlier version.');
      s.lease = null;
      s.versions.pop();
      s.phase = 'restored';
      s.proposal = null;
    } else {
      ready(s);
      if (command === 'discard') {
        if (s.phase !== 'verify') throw new Error('No unverified candidate to discard.');
        s.phase = 'rejected';
      } else if (command === 'submit') {
        if (!['approved', 'rejected', 'restored'].includes(s.phase) || !s.remaining)
          throw new Error('Cannot submit at this stage.');
        s.proposal = { candidate: tools(s.config.base).tool(argument), origin: 'owner', endorse: true };
        s.phase = 'verify';
      } else {
        if (!['approve', 'reject'].includes(command) || s.phase !== 'review' ||
            argument !== ticket(s) || !s.proposal.endorse || !s.proposal.report.eligible)
          throw new Error('A verified proposal and matching owner review ID are required.');
        if (command === 'approve') {
          s.versions.push(s.proposal.candidate);
          s.phase = 'approved';
        } else s.phase = 'rejected';
      }
    }
    event(s, command, { active: digest(s.versions.at(-1)) });
    return status(s);
  });
}

function observations(evidence, { base, suites }) {
  const { cases, key } = tools(base);
  const rows = [];
  for (const { text } of evidence) {
    let data;
    try { data = JSON.parse(text); } catch { continue; } // Plain notes stay in the peer briefing.
    if (data && Object.hasOwn(data, 'observations')) rows.push(...cases(data.observations));
  }
  if (rows.length) {
    cases(rows);
    const privateInputs = new Set([...suites.review, ...suites.final].map(row => key(row.input)));
    if (rows.some(row => privateInputs.has(key(row.input)))) throw new Error('Source overlaps held-out cases.');
  }
  return rows;
}

function checkEvidence(records, config) {
  const rows = observations(records, config);
  if (!config.peers.length && rows.length < 2) throw new Error('Two observations required for local fitting.');
}

async function perform(job, s, input, signal, authorized) {
  const evaluate = (name, data) => {
    authorized();
    return isolate(name, data, signal);
  };
  const { config, evidence, proposal } = s;
  const { suites, peers, objective } = config;
  const base = s.versions.at(-1);
  switch (job) {
    case 'learn': {
      const records = await learn(config.sources, signal, (url, options) => {
        authorized();
        return fetch(url, options);
      });
      checkEvidence(records, config);
      return records;
    }
    case 'propose': {
      if (peers.length) {
        const result = await collaborate(peers, { objective, sources: evidence.map(x => x.text),
          train: suites.train, base }, signal, authorized);
        return { ...result, origin: 'peers' };
      }
      // Fitting sees the source rows only. A fresh evaluator independently checks training data.
      const rows = observations(evidence, config);
      const candidate = await evaluate(tools(base).fit, rows);
      const verified = await evaluate('check', { candidate, rows });
      const endorse = verified && await evaluate('check', { candidate, rows: suites.train });
      return { candidate, endorse, origin: 'local' };
    }
    case 'verify': return evaluate('verify', { base, candidate: proposal.candidate, suites });
    case 'apply': return evaluate('apply', { tool: base, input });
    default: throw new Error('Unknown stage.');
  }
}

function record(s, job, result) {
  const details = {};
  if (job === 'learn') {
    s.evidence = result;
    s.phase = 'propose';
    details.sources = result.map(x => x.sha256);
  } else if (job === 'propose') {
    tools(s.config.base).tool(result.candidate);
    s.proposal = result;
    s.phase = 'verify';
    details.candidate = digest(result.candidate);
    details.endorse = result.endorse;
  } else if (job === 'verify') {
    s.proposal.report = result;
    s.phase = result.eligible && s.proposal.endorse ? 'review' : 'rejected';
    Object.assign(details, { candidate: digest(s.proposal.candidate), decision: s.phase,
      gains: result.gains, regressions: result.regressions, repairedStep: result.repairedStep });
  }
  event(s, job, details);
  return job === 'apply' ? { output: result, ...status(s) } : status(s);
}

// Reserve and debit before dispatch. A stopped, stale or timed-out result can never commit.
export async function dispatch(store, signal, input) {
  signal.throwIfAborted();
  const id = randomUUID();
  const snapshot = store.change(s => {
    ready(s);
    const job = input === undefined ? s.phase : 'apply';
    if (job === 'apply' ? !tools(s.config.base).input(input) || s.versions.length < 2 : !stages.includes(job))
      throw new Error('No dispatch available. Check mission status or review.');
    if (!s.remaining) throw new Error('Mission budget exhausted.');
    s.remaining--;
    s.lease = { id, job, until: Date.now() + s.config.budget.timeoutMs };
    event(s, 'reserve', { job });
    return s;
  });
  const { job, until } = snapshot.lease;
  const revoked = new AbortController();
  const stop = AbortSignal.any([signal, revoked.signal, AbortSignal.timeout(snapshot.config.budget.timeoutMs)]);
  function authorized() {
    try {
      if (Date.now() >= until || store.read().lease?.id !== id) revoked.abort();
    } catch { revoked.abort(); }
    stop.throwIfAborted();
  }
  const poll = setInterval(() => {
    try { authorized(); } catch { revoked.abort(); }
  }, 40);
  try {
    const result = await perform(job, snapshot, input, stop, authorized);
    return store.change(s => {
      if (s.paused || stop.aborted || Date.now() >= until || s.lease?.id !== id)
        throw new Error('Dispatch no longer active.');
      s.lease = null;
      return record(s, job, result);
    });
  } catch {
    const reason = stop.aborted || Date.now() >= until ? 'interrupted' : 'failed';
    store.change(s => {
      if (s.lease?.id !== id) return;
      s.lease = null;
      s.paused = true;
      event(s, reason, { job });
    });
    throw new Error('Dispatch ' + reason + ' during ' + job + '. Check status and configuration.');
  } finally {
    clearInterval(poll);
  }
}

export async function run(store, signal) {
  let result;
  do { result = await dispatch(store, signal); } while (stages.includes(result.phase));
  return result;
}
