// What the leader reads before planning. It sits in the leader's context for
// the rest of the task and is re-sent on every turn, so it carries only what
// planning needs: no source URLs, no data about agents that cannot work.
import { familyFor, lookupModel, lookupPrice } from './knowledge.js';
import { startFailureExpiry } from './startfail.js';

const ACCESS_ORDER = { subscription: 0, free: 1, local: 2, api: 3, unknown: 4 };

// Speech, image, live-audio and research-only models are no use for coding parts.
const NON_CODING = /(^|[-/])(tts|image|embed|embedding|live|audio|transcribe|realtime|computer-use|deep-research|moderation|whisper|imagen|veo)([-./]|$)/i;

// Default model first, then subscription, free, local, api; within that,
// models foreman knows something about before unknown ones.
export function summarizeModels(agent, limit = 25, { knowledge = null } = {}) {
  const total = agent.models.length;
  const known = (m) => (knowledge && familyFor(knowledge, m.id) ? 0 : 1);
  const sorted = agent.models
    .filter((m) => m.id === agent.defaultModel || !NON_CODING.test(m.id))
    .sort((a, b) => {
      if (a.id === agent.defaultModel) return -1;
      if (b.id === agent.defaultModel) return 1;
      return (ACCESS_ORDER[a.access] ?? 9) - (ACCESS_ORDER[b.access] ?? 9) || known(a) - known(b);
    });
  const models = sorted.slice(0, limit);
  return { models, modelsTotal: total, modelsOmitted: total - models.length };
}

const isEmpty = (v) => v === null || v === undefined || v === ''
  || (Array.isArray(v) && !v.length)
  || (typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length);
const DAY = 24 * 3600 * 1000;
const OLD_AFTER_DAYS = 30;

// Tell the leader and the user when what foreman knows needs a refresh.
export function knowledgeWarnings(knowledge, now) {
  const out = [];
  const age = Math.floor((now - Date.parse(knowledge.updated)) / DAY);
  if (!(age <= OLD_AFTER_DAYS)) out.push(`knowledge about agents is from ${knowledge.updated ?? 'an unknown date'}${Number.isNaN(age) ? '' : ` (${age} days old)`}; run "foreman knowledge refresh"`);
  const stale = (knowledge.families ?? []).filter((f) => f.stale).map((f) => f.id);
  if (stale.length) out.push(`knowledge about these model families is stale: ${stale.join(', ')}; see "foreman knowledge stale"`);
  return out;
}

// A harness's facts as text; a family's facts already are its tendencies.
const factTexts = (facts) => (Array.isArray(facts) ? facts.map((f) => f.text).slice(0, 6) : null);

const nonEmpty = (obj) => Object.fromEntries(Object.entries(obj).filter(([, v]) => !isEmpty(v)));

export const SKILLS_LIMIT = 1500;
const shorten = (s, n) => (s.length <= n ? s : n ? `${s.slice(0, n - 1).trimEnd()}…` : '');
const round = (v) => (typeof v === 'number' ? Math.round(v * 100) / 100 : v);

// Skills the leader can pick from, in at most SKILLS_LIMIT characters of JSON.
// The notes are left out: spawn returns them for the skills that were picked.
// stats: computeSkillStats; only trusted rows go in.
export function briefSkills({ stacks, candidates, stats = {} }) {
  const outcome = (r) => nonEmpty({ n: r.n, testsPassed: round(r.testsPassedRate), firstPass: round(r.firstPassRate), avgTokens: r.avgTokens });
  const rows = Object.entries(stats)
    .flatMap(([category, list]) => list.filter((r) => r.trusted).map((r) => ({ category, skill: r.skill, ...outcome(r), withoutSkill: outcome(r.baseline) })))
    .sort((a, b) => b.n - a.n);
  const items = [...candidates];
  let length = 120;
  const build = () => nonEmpty({
    stacks,
    candidates: items.map((c) => nonEmpty({ id: c.id, categories: c.categories, description: shorten(c.description, length), installed: c.installed, update: c.update, requires: c.requires })),
    candidatesOmitted: candidates.length - items.length || null,
    stats: rows,
  });
  const tooLong = () => JSON.stringify(build()).length > SKILLS_LIMIT;
  for (const shorter of [80, 50]) if (tooLong()) length = shorter;
  // The rows with the fewest results go first, then the rest of the
  // descriptions, then candidates: those not installed before the others.
  while (rows.length && tooLong()) rows.pop();
  if (tooLong()) length = 0;
  while (items.length && tooLong()) {
    const at = items.findLastIndex((c) => !c.installed);
    items.splice(at < 0 ? items.length - 1 : at, 1);
  }
  return build();
}

// A remembered result, used because the live check timed out.
const staleness = (a) => (a.stale ? { stale: true, checkedAt: a.checkedAt } : {});

// now: when given, old knowledge adds a warning.
export function buildBrief({ agents, knowledge, knowledgeSource = null, modelsDev, stats, config, warnings = [], repoDirty = null, limit = 25, startFailures = {}, skills = null, recipes = [], now = null }) {
  const families = new Set();
  const modelFacts = {};
  const ready = [];
  const unavailable = [];

  for (const a of agents) {
    if (a.status !== 'ready') {
      unavailable.push({ kind: a.kind, status: a.status, ...(a.code ? { code: a.code } : {}), reason: a.reason, ...staleness(a) });
      continue;
    }
    // A kind whose program exited at its last start is not offered to the leader.
    if (startFailures[a.kind]) {
      unavailable.push({ kind: a.kind, status: 'start_failed', reason: `its last recorded start (${startFailures[a.kind].at}) failed: ${startFailures[a.kind].message}; this record expires at ${startFailureExpiry(startFailures[a.kind].at)}, and one successful start clears it` });
      continue;
    }
    const s = summarizeModels(a, limit, { knowledge });
    const models = s.models.map((m) => {
      const fam = familyFor(knowledge, m.id);
      if (fam) families.add(fam.id);
      const f = lookupModel(modelsDev, m.id);
      const provider = { claude: 'anthropic', codex: 'openai' }[a.kind];
      const price = m.access === 'api' ? lookupPrice(modelsDev, m.id, provider) : null;
      if (f || price) modelFacts[m.id] = nonEmpty({ context: f?.context, costIn: price?.costIn, costOut: price?.costOut });
      return nonEmpty({ id: m.id, access: m.access, family: fam?.id ?? null });
    });
    ready.push(nonEmpty({
      kind: a.kind,
      defaultModel: a.defaultModel,
      note: a.reason,
      ...staleness(a),
      models,
      modelsOmitted: s.modelsOmitted || null,
    }));
  }

  const kinds = new Set(ready.map((a) => a.kind));
  const harnesses = Object.fromEntries(Object.entries(knowledge.harnesses ?? {})
    .filter(([k]) => kinds.has(k))
    .map(([k, h]) => [k, nonEmpty({
      release: h.release ? `${h.release.version} (${h.release.date})` : null,
      strengths: h.strengths,
      weaknesses: h.weaknesses,
      facts: factTexts(h.facts),
      permissions: h.permissions,
      notes: h.notes,
    })]));

  return nonEmpty({
    agents: ready,
    unavailable,
    harnesses,
    families: (knowledge.families ?? [])
      .filter((f) => families.has(f.id))
      .map((f) => nonEmpty({
        id: f.id,
        vendor: f.vendor,
        // The tendencies are the dated facts as text; a family with no facts is unproven.
        tendencies: f.tendencies,
        latest: f.latest ? `${f.latest.id} (${f.latest.date})` : null,
        stale: f.stale || null,
        unproven: f.facts?.length ? null : true,
      })),
    rules: knowledge.rules,
    categories: knowledge.categories,
    modelFacts,
    stats,
    skills,
    recipes,
    maxWorkers: config.maxWorkers,
    budgetUsd: config.budgetUsd,
    // Only when true: the leader asks the user about unsaved changes before spawning.
    repoDirty: repoDirty === true ? true : null,
    knowledgeUpdated: knowledge.updated,
    knowledgeSource,
    warnings: now === null ? warnings : [...warnings, ...knowledgeWarnings(knowledge, now)],
  });
}
