// The last definite answer of each agent, kept next to agents.json: some agents
// take 10-30 s to answer after a cold start, so foreman brief does not wait for
// them again when it already knows what they said.
// The file is a list of { at, agent }, one per kind and path; anything in it
// that does not look like that (another foreman version, a broken file) is left out.
import { inventory, saveAgents } from './index.js';

const HOUR = 3600 * 1000;
const KEEP_MS = { ready: 24 * HOUR, unavailable: HOUR };
// How long foreman brief uses a ready result without asking again, and how long
// it waits for an agent it can fall back on a remembered result for.
const REUSE_MS = 60000;
const REMEMBERED_WAIT_MS = 4000;

const fileOf = (deps) => (deps.paths?.agentsCache ? `${deps.paths.agentsCache}.brief` : null);
const nowOf = (deps) => (deps.now ?? Date.now)();
const textOrNull = (v) => v === null || v === undefined || typeof v === 'string';

function usable(entry, now) {
  const a = entry?.agent;
  return Number.isFinite(entry?.at) && typeof a?.kind === 'string' && typeof a.path === 'string'
    && Object.hasOwn(KEEP_MS, a.status) && now >= entry.at && now - entry.at < KEEP_MS[a.status]
    && Array.isArray(a.models) && a.models.every((m) => typeof m?.id === 'string')
    && textOrNull(a.defaultModel) && textOrNull(a.reason);
}

export function readRemembered(deps) {
  const file = fileOf(deps);
  if (!file) return [];
  try {
    const saved = deps.readJson(file);
    const now = nowOf(deps);
    return Array.isArray(saved) ? saved.filter((entry) => usable(entry, now)) : [];
  } catch {
    return [];
  }
}

// Read again just before writing: another foreman may have saved its results meanwhile.
function remember(deps, agents) {
  const file = fileOf(deps);
  if (!file || !agents.length) return;
  const at = nowOf(deps);
  const kept = readRemembered(deps).filter(({ agent }) => !agents.some((a) => a.kind === agent.kind && a.path === agent.path));
  try {
    deps.writeFile(file, JSON.stringify([...kept, ...agents.map((agent) => ({ at, agent }))]));
  } catch {
    // the live results are still a good answer
  }
}

// Look at every agent and keep what they said, for the next look and for the desktop prompt.
// quick: use results of the last minute, and wait only shortly for an agent with a remembered one.
export async function checkAgents(deps, { exclude, versions = true, quick = false } = {}) {
  const remembered = readRemembered(deps);
  const now = nowOf(deps);
  const cached = quick ? remembered.filter(({ at, agent }) => agent.status === 'ready' && now - at < REUSE_MS).map(({ agent }) => agent) : [];
  const agents = await inventory({
    run: deps.run, which: deps.which, env: deps.env, readJson: deps.readJson, exists: deps.exists, home: deps.homedir, now: deps.now,
    exclude, versions, cached, remembered, ...(quick ? { rememberedMs: REMEMBERED_WAIT_MS } : {}),
  });
  remember(deps, agents.filter((a) => Object.hasOwn(KEEP_MS, a.status) && !a.stale && !cached.includes(a)));
  return saveAgents({ writeFile: deps.writeFile, file: deps.paths.agentsCache }, agents);
}
