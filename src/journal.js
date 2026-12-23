// The user's own record of how each harness + model did, per task category.
// After a few weeks this outweighs any public ranking.
import { SKILL_NAME } from './skills.js';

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
  if (e.skills !== undefined) {
    if (!Array.isArray(e.skills)) throw invalid('skills', e);
    const seen = new Set();
    for (const id of e.skills) {
      if (typeof id !== 'string' || !SKILL_NAME.test(id) || seen.has(id)) throw invalid('skills', e);
      seen.add(id);
    }
  }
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

const SKILL_COMPARISON = 'observational comparison of skill vs no-skill entries in the same category; not proof of causation';

function validSkills(skills) {
  if (!Array.isArray(skills)) return null;
  if (!skills.every((id) => typeof id === 'string' && SKILL_NAME.test(id))) return null;
  return [...new Set(skills)];
}

function summarizeOutcome(list) {
  const tested = list.filter((e) => typeof e.testsPassed === 'boolean');
  const reviewed = list.filter((e) => e.reviewPassed !== null && e.reviewPassed !== undefined);
  return {
    n: list.length,
    testsPassedRate: ratio(tested.filter((e) => e.testsPassed === true).length, tested.length),
    firstPassRate: ratio(reviewed.filter((e) => e.reviewPassed === true && e.fixRounds === 0).length, reviewed.length),
    samples: { runs: list.length, tested: tested.length, reviewed: reviewed.length },
    ...mean('avgTokens', list.map((e) => e.tokens), 0),
  };
}

// Observational comparison of entries with each skill against no-skill entries
// (skills: []) in the same category. Entries without a valid skills array are
// unknown and excluded from both sides.
export function computeSkillStats(entries, { minSamples = 5 } = {}) {
  const byCategory = new Map();
  for (const e of entries) {
    const skills = validSkills(e?.skills);
    if (!skills) continue;
    let bucket = byCategory.get(e.category);
    if (!bucket) {
      bucket = { baseline: [], skills: new Map() };
      byCategory.set(e.category, bucket);
    }
    if (!skills.length) {
      bucket.baseline.push(e);
      continue;
    }
    for (const id of skills) {
      if (!bucket.skills.has(id)) bucket.skills.set(id, []);
      bucket.skills.get(id).push(e);
    }
  }

  const stats = {};
  for (const [category, bucket] of byCategory) {
    if (!bucket.skills.size) continue;
    const baseline = summarizeOutcome(bucket.baseline);
    stats[category] = [...bucket.skills.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([skill, list]) => ({
        skill,
        ...summarizeOutcome(list),
        baseline: { ...baseline, samples: { ...baseline.samples } },
        trusted: list.length >= minSamples && baseline.n >= minSamples,
        comparison: SKILL_COMPARISON,
      }));
  }
  return stats;
}
