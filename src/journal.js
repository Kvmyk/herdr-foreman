// The user's own record of how each harness + model did, per task category.
// After a few weeks this outweighs any public ranking.

const INT_FIELDS = ['proposed', 'approved', 'rejected', 'fixRounds'];
const BOOL_OR_NULL = ['testsPassed', 'reviewPassed'];

function invalid(field, entry) {
  const err = new Error(`invalid journal entry (${field}): ${JSON.stringify(entry)}`);
  err.code = 'INVALID_ENTRY';
  return err;
}

function validate(e, categories) {
  if (!e || typeof e !== 'object') throw invalid('entry', e);
  if (typeof e.task !== 'string' || !e.task) throw invalid('task', e);
  if (!categories.includes(e.category)) throw invalid('category', e);
  if (typeof e.kind !== 'string' || !e.kind) throw invalid('kind', e);
  if (!(e.model === null || typeof e.model === 'string')) throw invalid('model', e);
  for (const field of ['effort', 'resolvedModel', 'taskSize']) {
    if (e[field] != null && (typeof e[field] !== 'string' || !e[field].trim())) throw invalid(field, e);
  }
  for (const f of INT_FIELDS) if (!Number.isInteger(e[f]) || e[f] < 0) throw invalid(f, e);
  for (const f of BOOL_OR_NULL) if (!(e[f] === null || typeof e[f] === 'boolean')) throw invalid(f, e);
  if (typeof e.stuck !== 'boolean') throw invalid('stuck', e);
}

export function appendEntries(entries, { path, appendFile, categories, now = Date.now() }) {
  const list = Array.isArray(entries) ? entries : [entries];
  list.forEach((e) => validate(e, categories));
  const at = new Date(now).toISOString();
  appendFile(path, list.map((e) => `${JSON.stringify({ at, ...e })}\n`).join(''));
  return list.length;
}

export function readEntries({ path, readFile }) {
  let text;
  try {
    text = readFile(path);
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  return text.split(/\r?\n/).flatMap((line) => {
    if (!line.trim()) return [];
    try {
      return [JSON.parse(line)];
    } catch {
      return [];
    }
  });
}

const ratio = (num, den) => (den ? num / den : null);

function mean(key, values, digits) {
  const nums = values.filter((v) => typeof v === 'number' && Number.isFinite(v));
  if (!nums.length) return {};
  const f = 10 ** digits;
  return { [key]: Math.round((nums.reduce((s, v) => s + v, 0) / nums.length) * f) / f };
}

export function computeStats(entries, { minSamples = 5 } = {}) {
  const groups = new Map();
  for (const e of entries) {
    const key = JSON.stringify([e.category, e.kind, e.resolvedModel ?? e.model, e.effort ?? null, e.taskSize ?? null]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(e);
  }

  const stats = {};
  for (const [key, list] of groups) {
    const [category, kind, model, effort, taskSize] = JSON.parse(key);
    const withProposals = list.filter((e) => e.proposed > 0);
    const reviewed = list.filter((e) => e.reviewPassed !== null && e.reviewPassed !== undefined);
    const row = {
      kind,
      model,
      effort,
      taskSize,
      n: list.length,
      approvalRate: ratio(withProposals.reduce((s, e) => s + e.approved, 0), withProposals.reduce((s, e) => s + e.proposed, 0)),
      firstPassRate: ratio(reviewed.filter((e) => e.reviewPassed === true && e.fixRounds === 0).length, reviewed.length),
      stuckRate: list.filter((e) => e.stuck).length / list.length,
      trusted: list.length >= minSamples,
      uncertainty: list.length < minSamples ? 'high' : 'lower',
      samples: { runs: list.length, withProposals: withProposals.length, reviewed: reviewed.length },
      // Only when foreman could read the agent's logs (see usage.js).
      ...mean('avgTokens', list.map((e) => e.tokens), 0),
      ...mean('avgCostUsd', list.map((e) => e.costUsd), 4),
    };
    (stats[category] ??= []).push(row);
  }

  const score = (r) => (r.approvalRate ?? 0) + (r.firstPassRate ?? 0) - r.stuckRate;
  for (const rows of Object.values(stats)) rows.sort((a, b) => score(b) - score(a));
  return stats;
}
