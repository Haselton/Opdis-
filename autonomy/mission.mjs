// SPDX-License-Identifier: MIT
import { createHash, randomUUID } from 'node:crypto';
import { learn, validateSources } from './sources.mjs';
import { validateCases, validateSuites, validateTool } from './tool.mjs';
import { collaborate, validatePeers } from './peers.mjs';
import { isolate } from './isolate.mjs';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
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
  validateTool(base);
  validateSuites(suites);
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
        s.proposal = { candidate: validateTool(argument), origin: 'owner', endorse: true };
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

function observations(evidence, suites) {
  const rows = [];
  for (const { text } of evidence) {
    let data;
    try { data = JSON.parse(text); } catch { continue; } // Plain notes stay in the peer briefing.
    if (data && Object.hasOwn(data, 'observations')) rows.push(...validateCases(data.observations));
  }
  if (rows.length) {
    validateCases(rows);
    const privateInputs = new Set([...suites.review, ...suites.final].map(row => row.input));
    if (rows.some(row => privateInputs.has(row.input))) throw new Error('Source overlaps held-out cases.');
  }
  return rows;
}

function checkEvidence(records, config) {
  const rows = observations(records, config.suites);
  if (!config.peers.length && rows.length < 2) throw new Error('Two observations required for local fitting.');
}

async function perform(job, s, input, signal) {
  const { config, evidence, proposal } = s;
  const { suites, peers, objective } = config;
  const base = s.versions.at(-1);
  switch (job) {
    case 'learn': {
      const records = await learn(config.sources, signal);
      checkEvidence(records, config);
      return records;
    }
    case 'propose': {
      if (peers.length) {
        const result = await collaborate(peers, { objective, sources: evidence.map(x => x.text),
          train: suites.train, base }, signal);
        return { ...result, origin: 'peers' };
      }
      // Fitting sees the source rows only. A fresh evaluator independently checks training data.
      const rows = observations(evidence, suites);
      const candidate = await isolate('fit', rows, signal);
      const verified = await isolate('check', { candidate, rows }, signal);
      const endorse = verified && await isolate('check', { candidate, rows: suites.train }, signal);
      return { candidate, endorse, origin: 'local' };
    }
    case 'verify': return isolate('verify', { base, candidate: proposal.candidate, suites }, signal);
    case 'apply': return isolate('apply', { tool: base, input }, signal);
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
    validateTool(result.candidate);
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
    if (job === 'apply' ? !Number.isFinite(input) || Math.abs(input) > 1e12 || s.versions.length < 2 : !stages.includes(job))
      throw new Error('No dispatch available. Check mission status or review.');
    if (!s.remaining) throw new Error('Mission budget exhausted.');
    s.remaining--;
    s.lease = { id, job, until: Date.now() + s.config.budget.timeoutMs };
    event(s, 'reserve', { job });
    return s;
  });
  const { job, until } = snapshot.lease;
  const revoked = new AbortController();
  const poll = setInterval(() => {
    try {
      if (store.read().lease?.id !== id) revoked.abort();
    } catch { revoked.abort(); }
  }, 40);
  const stop = AbortSignal.any([signal, revoked.signal, AbortSignal.timeout(snapshot.config.budget.timeoutMs)]);
  try {
    const result = await perform(job, snapshot, input, stop);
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
