// SPDX-License-Identifier: MIT
import { readFileSync, statSync } from 'node:fs';
import { openMission } from './store.mjs';
import { initialize, status, review, control, dispatch, run } from './mission.mjs';

const usage = 'Usage: node run.mjs autonomy COMMAND ID [ARGUMENT]\n' +
  'init ID CONFIG.json | agent ID | plan | status | resume | step | run | stop | review | history | discard\n' +
  'approve ID REVIEW_ID | reject ID REVIEW_ID | apply ID INPUT | submit ID TOOL.json | rollback ID';

function readConfig(path) {
  try {
    const info = statSync(path);
    if (info.isFile() && info.size <= 131072) return JSON.parse(readFileSync(path, 'utf8'));
  } catch { /* Do not put parse errors containing private text into logs. */ }
  throw new Error('Use a valid JSON file of at most 128 KiB.');
}

export async function main(args) {
  const [command, id, arg] = args;
  if (args.length === 1 && command === '--help') return console.log(usage);
  if (args.length === 2 && command === 'agent') {
    const { serve } = await import('./agent.mjs');
    return serve(id);
  }
  const expects = ['init', 'approve', 'reject', 'apply', 'submit'].includes(command);
  if (args.length !== (expects ? 3 : 2) ||
      (!expects && !['plan', 'status', 'resume', 'step', 'run', 'stop', 'review', 'history', 'discard', 'rollback'].includes(command)))
    throw new Error(usage);
  const store = openMission(id, command === 'init' ? initialize(readConfig(arg)) : undefined);
  const owner = new AbortController();
  const halt = () => {
    owner.abort();
    control(store, 'stop');
    process.exitCode = 1;
  };
  process.once('SIGINT', halt);
  process.once('SIGTERM', halt);
  try {
    let result;
    switch (command) {
      case 'init':
      case 'status': result = status(store.read()); break;
      case 'plan': {
        // Private owner view of the immutable scope. Never include the answer keys.
        const { objective, budget, sources, peers, base } = store.read().config;
        result = { objective, budget, sources, peers, base };
        break;
      }
      case 'review': result = review(store.read()); break;
      case 'history': result = store.read().history; break;
      case 'step': result = await dispatch(store, owner.signal); break;
      case 'run': result = await run(store, owner.signal); break;
      case 'apply':
        if (!arg.trim()) throw new Error('Supply a nonblank tool input.');
        result = await dispatch(store, owner.signal, store.read().config.base.text ? arg : Number(arg));
        break;
      case 'submit': result = control(store, command, readConfig(arg)); break;
      default: result = control(store, command, arg);
    }
    console.log(JSON.stringify(result, null, 2));
    if (result.phase === 'rejected' && ['run', 'step'].includes(command)) process.exitCode = 2;
  } finally {
    process.off('SIGINT', halt);
    process.off('SIGTERM', halt);
    store.close();
  }
}
