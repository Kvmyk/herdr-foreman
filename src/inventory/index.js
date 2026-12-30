// Which agents can work right now: installed, signed in, with which models.
import { HERDR_KINDS, PROBES } from './kinds.js';

export async function agentVersion(run, kind, options) {
  try {
    const res = await run(kind, ['--version'], options);
    if (res.timedOut) return null;
    return (res.stdout || res.stderr).split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? null;
  } catch {
    return null;
  }
}

// The last list, for the desktop prompt to show at once while it asks again.
// Only kind and status: what can lead, not what it costs.
export function saveAgents({ writeFile, file }, agents) {
  try {
    writeFile(file, `${JSON.stringify({ at: new Date().toISOString(), agents: agents.map(({ kind, status }) => ({ kind, status })) })}\n`);
  } catch {
    // a list that cannot be saved is still a good answer
  }
  return agents;
}

// Long enough for a cold start of the slowest agents seen (opencode, pi: up to 30 s).
// Nobody waits it out for nothing: inventory returns when the last agent has answered.
const CHECK_MS = 45000;
const VERSION_MS = 10000;

const unknown = (code, reason) => ({ status: 'unknown', code, reason, models: [], defaultModel: null });

function ago(ms) {
  const minutes = Math.max(1, Math.round(ms / 60000));
  return minutes < 60 ? `${minutes} min ago` : `${Math.round(minutes / 60)} h ago`;
}

// A remembered result in place of a live check that timed out.
function staleResult({ at, agent: { version: _old, ...agent } }, { timeoutMs, now }) {
  return {
    ...agent,
    stale: true,
    checkedAt: new Date(at).toISOString(),
    reason: [agent.reason, `live check timed out after ${timeoutMs / 1000} s, this result is from ${ago(now() - at)}`].filter(Boolean).join('; '),
  };
}

// One agent's check with a deadline of its own, which cancels the subprocess and
// then waits for its cleanup.
async function check(spec, { run, timeoutMs, ...ctx }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let asked = 'the check';
  let slow = false;
  const probeRun = async (cmd, args, options) => {
    // The end says what was asked; codex has foreman's start arguments before it.
    asked = [cmd, ...args.slice(-2)].join(' ');
    // A probe can go on without an earlier answer that came too late: only the last one counts.
    slow = false;
    const res = await run(cmd, args, options);
    slow = res.timedOut === true;
    if (slow) throw new Error('timed out');
    return res;
  };
  const timedOut = () => unknown('timeout', `no answer to "${asked}" within ${timeoutMs / 1000} s; the agent may be slow, not broken`);
  try {
    const result = await spec.probe({ run: probeRun, ...ctx, timeoutMs, signal: controller.signal });
    return controller.signal.aborted ? timedOut() : result;
  } catch (err) {
    return controller.signal.aborted || slow ? timedOut() : unknown('probe_error', err.message);
  } finally {
    clearTimeout(timer);
  }
}

// versions: false skips each agent's --version, which only the agents table shows.
// cached: agents that are not asked again. remembered: [{ at, agent }] to fall back on when
// a check times out, never when the agent answered; rememberedMs: how long to wait then.
export async function inventory({ run, which, env, readJson, exists, home, kinds = HERDR_KINDS, exclude = [], timeoutMs = CHECK_MS, versions = true, cached = [], remembered = [], rememberedMs = timeoutMs, now = Date.now }) {
  const listings = new Map();
  const installed = kinds
    .filter((kind) => !exclude.includes(kind))
    .map((kind) => ({ kind, path: which(kind, { listings }) }))
    .filter((a) => a.path);

  return Promise.all(installed.map(async ({ kind, path }) => {
    const previous = cached.find((agent) => agent.kind === kind && agent.path === path);
    if (previous) return previous;
    const spec = PROBES[kind];
    const known = remembered.find(({ agent }) => agent.kind === kind && agent.path === path);
    const limit = known ? Math.min(timeoutMs, rememberedMs) : timeoutMs;
    let result = spec
      ? await check(spec, { run, env, readJson, exists, home, timeoutMs: limit })
      : unknown('no_probe', 'no probe for this kind yet');
    if (known && result.code === 'timeout') result = staleResult(known, { timeoutMs: limit, now });
    // After the check: both start the same slow program, and together they take longer.
    const version = versions ? await agentVersion(run, kind, { timeoutMs: VERSION_MS }) : null;
    // A remembered default (last used model) can disappear, e.g. when a provider's login expires.
    if (spec?.listsModels && result.defaultModel && result.models.length && !result.models.some((m) => m.id === result.defaultModel)) {
      result.reason = `default model "${result.defaultModel}" is not available now (provider signed out?)`;
      result.defaultModel = null;
    }
    return { kind, path, version, verified: spec?.verified ?? false, ...result };
  }));
}
