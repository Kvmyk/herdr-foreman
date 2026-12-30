// Some kinds start differently from one version to the next (forVersion in
// inventory/kinds.js; opencode 2.x). What spawn and respawn look up before such a start.
import { PROBES, startForm } from './inventory/kinds.js';
import { agentVersion } from './inventory/index.js';
import { mergeJsonEnv } from './agent-env.js';

// The version of each such kind among kinds, read once: a Map with null for one that did not
// answer, which starts the way its entry says without a version.
export async function startVersions({ run, kinds }) {
  const versions = new Map();
  const warnings = [];
  if (!run) return { versions, warnings };
  await Promise.all([...new Set(kinds)].filter((kind) => PROBES[kind]?.forVersion).map(async (kind) => {
    const version = await agentVersion(run, kind, { timeoutMs: 15000 });
    versions.set(kind, version);
    if (!version) warnings.push(`"${kind} --version" did not answer, so foreman starts ${kind} the way older versions need it; a newer one may stop at once`);
  }));
  return { versions, warnings };
}

// Warnings for models a kind would silently replace with another one. A list that cannot be read
// says nothing. cwd: the repository, whose own config can add models.
export async function missingModels({ run, workers, versions, cwd }) {
  const asked = workers.filter((w) => w.model && startForm(w.kind, versions.get(w.kind))?.offered);
  const lists = new Map(await Promise.all([...new Set(asked.map((w) => w.kind))].map(async (kind) => (
    [kind, await startForm(kind, versions.get(kind)).offered(run, { cwd, timeoutMs: 20000 }).catch(() => [])]))));
  return asked.filter((w) => lists.get(w.kind).length && !lists.get(w.kind).includes(w.model))
    .map((w) => `${w.name}: ${w.kind} does not offer ${w.model} now, so it starts with another model; "${w.kind} models" lists them`);
}

export const noModelWarning = ({ name, kind }, why) => `${name}: ${why}, and this ${kind} takes no --model, so it starts with its default model`;

// How a worker's variables (env of agentArgs) reach its agent. In the Herdr app the wrapper merges
// them in the worker's terminal; a herdr pane is opened with the merged values.
export function workerVariables({ worker, patches, env, app }) {
  if (!patches) return { env: null, warnings: [] };
  const merged = mergeJsonEnv(patches, env);
  if (merged.unreadable.length) {
    return { env: null, warnings: [noModelWarning(worker, `the model cannot be added to your ${merged.unreadable.join(', ')}, which is not plain JSON`)] };
  }
  return { env: app ? patches : merged.env, warnings: [] };
}
