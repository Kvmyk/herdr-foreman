// Start flags foreman passes to an agent are checked once against the agent's
// own --help, so an agent that dropped a flag is named before it fails to start.

const FLAG = /^--?[A-Za-z]/;

export const flagsOf = (args) => [...new Set(args.filter((a) => FLAG.test(a)))];

export async function helpTextOf(run, kind) {
  const help = await run(kind, ['--help'], { timeoutMs: 15000 }).catch(() => null);
  return help ? `${help.stdout}\n${help.stderr}` : null;
}

// byKind: Map kind -> flags. Returns warnings for flags the help does not mention.
export async function checkStartFlags({ run, byKind, helpByKind = null }) {
  const warnings = [];
  for (const [kind, flags] of byKind) {
    if (!flags.length) continue;
    const text = await helpTextOf(run, kind);
    if (text === null) continue;
    helpByKind?.set(kind, text);
    for (const flag of flags) {
      if (!text.includes(flag)) warnings.push(`"${kind} --help" does not mention ${flag}; ${kind} may fail to start or ignore it`);
    }
  }
  return warnings;
}
