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

// versions: false skips each agent's --version, which only the agents table shows.
export async function inventory({ run, which, env, readJson, exists, home, kinds = HERDR_KINDS, exclude = [], timeoutMs = 20000, versions = true, cached = [] }) {
  const listings = new Map();
  const installed = kinds
    .filter((kind) => !exclude.includes(kind))
    .map((kind) => ({ kind, path: which(kind, { listings }) }))
    .filter((a) => a.path);

  // The shared deadline cancels subprocesses, then inventory waits for their cleanup.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const options = { timeoutMs, signal: controller.signal };
  const unknown = (reason) => ({ status: 'unknown', reason, models: [], defaultModel: null });
  const probeRun = async (...args) => {
    const res = await run(...args);
    if (res.timedOut) throw new Error('probe timed out');
    return res;
  };
  try {
    return await Promise.all(installed.map(async ({ kind, path }) => {
      const previous = cached.find((agent) => agent.kind === kind && agent.path === path);
      if (previous) return previous;
      const spec = PROBES[kind];
      const probe = spec
        ? spec.probe({ run: probeRun, env, readJson, exists, home, ...options })
          .then((result) => options.signal.aborted ? unknown('probe timed out') : result)
          .catch((err) => unknown(options.signal.aborted ? 'probe timed out' : err.message))
        : unknown('no probe for this kind yet');
      const [ver, result] = await Promise.all([versions ? agentVersion(run, kind, options) : null, probe]);
      // A remembered default (last used model) can disappear, e.g. when a provider's login expires.
      if (spec?.listsModels && result.defaultModel && result.models.length && !result.models.some((m) => m.id === result.defaultModel)) {
        result.reason = `last used model "${result.defaultModel}" is not available now (provider signed out?)`;
        result.defaultModel = null;
      }
      return { kind, path, version: ver, verified: spec?.verified ?? false, ...result };
    }));
  } finally {
    clearTimeout(timer);
  }
}
