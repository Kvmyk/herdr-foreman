// Start flags foreman passes to an agent are checked once against the agent's
// own --help, so an agent that dropped a flag is named before it fails to start.

import { PROBES } from './inventory/kinds.js';

const FLAG = /^--?[A-Za-z]/;

export const flagsOf = (args) => [...new Set(args.filter((a) => FLAG.test(a)))];

// An agent's help, or null when it says nothing: not started, too slow or empty.
// helpByKind keeps it, so a kind is asked once per spawn.
async function helpTextOf(run, kind, helpByKind) {
  if (helpByKind.has(kind)) return helpByKind.get(kind);
  const help = await run(kind, ['--help'], { timeoutMs: 15000 }).catch(() => null);
  const text = help && !help.timedOut ? `${help.stdout}\n${help.stderr}` : '';
  helpByKind.set(kind, text.trim() ? text : null);
  return helpByKind.get(kind);
}

// The flags a worker of the kind gets only when its installed version knows them
// (optionalWorkerArgs in inventory/kinds.js), without those already in args.
export async function optionalArgs({ run, kind, args, helpByKind = new Map() }) {
  const flags = PROBES[kind]?.optionalWorkerArgs ?? [];
  if (!run || !flags.length) return [];
  const text = await helpTextOf(run, kind, helpByKind);
  return flags.filter((flag) => text?.includes(flag) && !args.includes(flag));
}

// byKind: Map kind -> flags. Returns warnings for flags the help does not mention.
export async function checkStartFlags({ run, byKind, helpByKind = new Map() }) {
  const warnings = [];
  for (const [kind, flags] of byKind) {
    if (!flags.length) continue;
    const text = await helpTextOf(run, kind, helpByKind);
    if (text === null) continue;
    for (const flag of flags) {
      if (!text.includes(flag)) warnings.push(`"${kind} --help" does not mention ${flag}; ${kind} may fail to start or ignore it`);
    }
  }
  return warnings;
}
