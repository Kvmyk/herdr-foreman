// The last time an agent kind failed to start (its program exited), kept under
// FOREMAN_HOME so the next brief can tell the leader not to plan with it.

import { PROBES, HERDR_KINDS, autoArgsOf, trustArgsOf, startForm } from './inventory/kinds.js';
import { fail } from './errors.js';

const MAX_AGE_MS = 24 * 3600 * 1000;
const MAX_LINE = 300;

// Every argument foreman can start the kind with, placeholders for what differs
// per worker: when foreman starts it differently now, an old failure says nothing.
// version: of the agent, for a kind that starts differently in some.
export function startArgsOf(kind, version = null) {
  const probe = startForm(kind, version);
  if (!probe) return [];
  return [
    ...Object.entries(probe.modelEnv?.('<model>') ?? {}).map(([k, v]) => `${k}=${JSON.stringify(v)}`), ...(probe.startArgs ?? []),
    ...(probe.modelArgs?.('<model>') ?? []), ...(probe.effortArgs?.('<effort>') ?? []),
    ...(autoArgsOf(probe, { dirs: ['<dir>'] }) ?? []), ...trustArgsOf(probe, { worktree: '<worktree>' }),
    ...(probe.leanArgs?.worker ?? []),
  ];
}

// The line of an agent's screen that says why it stopped, or null.
export function screenError(screen) {
  const lines = String(screen ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const first = lines.findIndex((l) => /^(?:\w*error|fatal|panic)\b/i.test(l));
  // opencode 2.x prints "ERROR" on a line of its own and the reason below it.
  const bare = /^(?:\w*error|fatal|panic):?$/i.test(lines[first] ?? '');
  const line = (bare ? lines[first + 1] : null) ?? lines[first]
    ?? lines.find((l) => /\b(?:error|fatal|failed|invalid|unknown|unexpected|cannot|could not|denied|not found|log out and sign in)\b/i.test(l));
  if (!line) return null;
  return line.length > MAX_LINE ? `${line.slice(0, MAX_LINE - 3)}...` : line;
}

export const startFailureExpiry = (at) => new Date(Date.parse(at) + MAX_AGE_MS).toISOString();

function read({ paths, readFile }) {
  if (!paths.startFailures) return {};
  try {
    return JSON.parse(readFile(paths.startFailures)) ?? {};
  } catch {
    return {};
  }
}

function write(data, { paths, writeFile, mkdir }) {
  if (!paths.startFailures) return;
  try {
    mkdir?.(paths.home, { recursive: true });
    writeFile(paths.startFailures, JSON.stringify(data, null, 2));
  } catch {
    /* a note about failures must never break a spawn */
  }
}

// The sign-in of some kinds can run out while their login status still looks fine.
const SIGN_IN_HINTS = [[/access token could not be refreshed|log out and sign in again/i, 'codex', 'run "codex login"']];

export function startFailureHint(kind, message) {
  const found = SIGN_IN_HINTS.find(([re, k]) => k === kind && re.test(message));
  return found ? `${message}; ${found[2]}` : message;
}

export function recordStartResults({ paths, readFile, writeFile, mkdir, now = Date.now, failed = [], worked = [] }) {
  const data = read({ paths, readFile });
  let changed = false;
  for (const { kind, message, version = null } of failed) {
    data[kind] = { at: new Date(now()).toISOString(), message: startFailureHint(kind, message), args: startArgsOf(kind, version), version };
    changed = true;
  }
  for (const kind of worked) {
    if (kind in data && !failed.some((f) => f.kind === kind)) {
      delete data[kind];
      changed = true;
    }
  }
  if (changed) write(data, { paths, writeFile, mkdir });
}

// Failures that still matter: { kind: { at, message, args, version } }. Left out are old
// ones and those of a start that would go differently now: other arguments, or another
// version of the agent (versionOf(kind); null when unknown, which decides nothing).
// Records from before args were kept count as outdated.
export async function recentStartFailures({ paths, readFile, now = Date.now, versionOf = async () => null }) {
  const fresh = Object.entries(read({ paths, readFile })).filter(([, v]) => now() - Date.parse(v?.at) < MAX_AGE_MS);
  const kept = await Promise.all(fresh.map(async ([kind, v]) => {
    const version = v.version || PROBES[kind]?.forVersion ? await versionOf(kind) : null;
    if (JSON.stringify(v.args) !== JSON.stringify(startArgsOf(kind, version ?? v.version))) return false;
    return !version || !v.version || version === v.version;
  }));
  return Object.fromEntries(fresh.filter((_, i) => kept[i]));
}

// Forget the failure of one kind. A file that cannot be written is an error here:
// the person asked for it.
export function clearStartFailure(kind, { paths, readFile, writeFile }) {
  if (!HERDR_KINDS.includes(kind)) throw fail('UNKNOWN_KIND', `unknown agent kind "${kind}"; known: ${HERDR_KINDS.join(', ')}`);
  const data = read({ paths, readFile });
  const cleared = Object.hasOwn(data, kind);
  if (cleared) {
    delete data[kind];
    writeFile(paths.startFailures, JSON.stringify(data, null, 2));
  }
  return { kind, cleared };
}
