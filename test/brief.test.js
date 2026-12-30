import { test } from 'node:test';
import assert from 'node:assert/strict';
import { main } from '../src/cli.js';
import { buildBrief, briefSkills, summarizeModels, SKILLS_LIMIT } from '../src/brief.js';
import { candidatesFor, loadCatalog } from '../src/skill-catalog.js';
import { computeSkillStats } from '../src/journal.js';
import { builtinKnowledge } from '../src/knowledge.js';
import { startArgsOf } from '../src/startfail.js';

test('brief caches successful probes briefly, skips versions, and accepts --refresh', async () => {
  const files = new Map();
  const calls = [];
  let now = Date.parse('2026-01-01');
  const deps = {
    env: {},
    cwd: process.cwd(),
    paths: { agentsCache: 'agents', journal: 'journal', modelsDevCache: 'models' },
    homedir: process.cwd(),
    now: () => now,
    which: (kind) => kind === 'claude' ? '/bin/claude' : null,
    readFile: (file) => {
      if (!files.has(file)) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      return files.get(file);
    },
    readJson: (file) => files.has(file) ? JSON.parse(files.get(file)) : null,
    writeFile: (file, value) => files.set(file, value),
    fetchImpl: async () => ({ ok: true, json: async () => ({}) }),
    run: async (cmd, args, options) => {
      if (cmd === 'git') return { code: 1 };
      calls.push({ args, timeoutMs: options.timeoutMs });
      return { code: 0, stdout: '{"loggedIn":true,"authMethod":"claude.ai"}' };
    },
    stdout: { write: () => {} },
    stderr: { write: (message) => assert.fail(message) },
  };
  assert.equal(await main(['brief', '--json'], deps), 0);
  assert.equal(await main(['brief', '--json'], deps), 0);
  assert.equal(calls.length, 1);
  assert.equal(await main(['brief', '--json', '--refresh'], deps), 0);
  now += 60000;
  assert.equal(await main(['brief', '--json'], deps), 0);
  // 45 s with nothing remembered and with --refresh, 4 s once there is a result to fall back on.
  assert.deepEqual(calls, [45000, 45000, 4000].map((timeoutMs) => ({ args: ['auth', 'status'], timeoutMs })));
});

test('a start failure stays recorded only when the version check, with 10 s, does not say otherwise', async () => {
  const limits = [];
  const files = { failures: JSON.stringify({ pi: { at: new Date(1000).toISOString(), message: 'x', args: startArgsOf('pi'), version: '1' } }) };
  const deps = {
    env: {}, cwd: process.cwd(), homedir: process.cwd(), now: () => 2000, which: () => null,
    paths: { agentsCache: 'agents', journal: 'journal', modelsDevCache: 'models', startFailures: 'failures' },
    readFile: (file) => {
      if (!(file in files)) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      return files[file];
    },
    readJson: () => null, writeFile: () => {}, fetchImpl: async () => ({ ok: true, json: async () => ({}) }),
    run: async (cmd, args, options) => {
      if (args[0] === '--version') limits.push([cmd, options.timeoutMs]);
      return { code: 1, stdout: '', stderr: '' };
    },
    stdout: { write: () => {} }, stderr: { write: () => {} },
  };
  assert.equal(await main(['brief', '--json'], deps), 0);
  assert.deepEqual(limits, [['pi', 10000]]);
});

const knowledge = builtinKnowledge();
const agents = [
  { kind: 'claude', status: 'ready', version: '2', path: '/x/claude', verified: true, reason: null, defaultModel: null, models: [{ id: 'opus', access: 'subscription' }, { id: 'sonnet', access: 'subscription' }] },
  { kind: 'gemini', status: 'unavailable', version: '0.11', path: '/x/gemini', verified: true, reason: 'not signed in', defaultModel: null, models: [] },
  { kind: 'opencode', status: 'ready', version: '1', path: '/x/oc', verified: true, reason: null, defaultModel: 'github-copilot/gpt-5.3-codex',
    models: [{ id: 'github-copilot/gpt-5.3-codex', access: 'subscription' }, ...Array.from({ length: 40 }, (_, i) => ({ id: `openrouter/m${i}`, access: 'api' }))] },
];
const modelsDev = { opus: { name: 'Opus', context: 1000000, costIn: 5, costOut: 25, releaseDate: '2026-05-28', knowledge: '2026-01', lastUpdated: 'x' } };

test('brief keeps only what planning needs', () => {
  const b = buildBrief({ agents, knowledge, modelsDev, stats: {}, config: { maxWorkers: 6 } });
  assert.equal(b.repoDirty, undefined, 'a clean repo says nothing about dirty files');
  assert.deepEqual(b.agents.map((a) => a.kind), ['claude', 'opencode']);
  assert.deepEqual(b.unavailable, [{ kind: 'gemini', status: 'unavailable', reason: 'not signed in' }]);
  assert.equal(b.agents[0].path, undefined);
  assert.equal(b.agents[1].models.length, 25);
  assert.equal(b.agents[1].modelsOmitted, 16);
  assert.deepEqual(Object.keys(b.harnesses).sort(), ['claude', 'opencode']);
  assert.equal(b.harnesses.claude.sources, undefined);
  assert.ok(b.families.every((f) => f.sources === undefined && f.match === undefined));
  assert.deepEqual(b.families.map((f) => f.id).sort(), ['claude-opus', 'claude-sonnet', 'gpt-codex']);
  assert.deepEqual(b.modelFacts, { opus: { context: 1000000 } });
  assert.equal(b.sources, undefined);
  assert.equal(b.maxWorkers, 6);
  assert.equal(b.stats, undefined, 'empty stats are left out');
});

test('brief says which results are stale and why an agent is unknown', () => {
  const checkedAt = '2026-12-30T09:00:00.000Z';
  const b = buildBrief({
    agents: [
      { ...agents[0], stale: true, checkedAt, reason: 'live check timed out after 4 s, this result is from 3 h ago' },
      { kind: 'agy', status: 'unknown', code: 'timeout', reason: 'no answer', models: [], defaultModel: null },
      { kind: 'pi', status: 'unavailable', stale: true, checkedAt, reason: 'no models', models: [], defaultModel: null },
    ],
    knowledge, modelsDev, stats: {}, config: { maxWorkers: 6 },
  });
  assert.deepEqual([b.agents[0].stale, b.agents[0].checkedAt], [true, checkedAt]);
  assert.match(b.agents[0].note, /from 3 h ago/);
  assert.deepEqual(b.unavailable, [
    { kind: 'agy', status: 'unknown', code: 'timeout', reason: 'no answer' },
    { kind: 'pi', status: 'unavailable', reason: 'no models', stale: true, checkedAt },
  ]);
});

test('brief tells the leader when the repo has uncommitted changes', () => {
  const b = buildBrief({ agents, knowledge, modelsDev, stats: {}, config: { maxWorkers: 6 }, repoDirty: true });
  assert.equal(b.repoDirty, true);
});

test('summarizeModels keeps default and subscription first and caps the list', () => {
  const models = [
    ...Array.from({ length: 50 }, (_, i) => ({ id: `openrouter/m${i}`, access: 'api' })),
    { id: 'github-copilot/gpt-5.3-codex', access: 'subscription' },
    { id: 'ollama/qwen', access: 'local' },
  ];
  const s = summarizeModels({ models, defaultModel: 'openrouter/m7' }, 10);
  assert.equal(s.models.length, 10);
  assert.deepEqual(s.models.slice(0, 3).map((m) => m.id), ['openrouter/m7', 'github-copilot/gpt-5.3-codex', 'ollama/qwen']);
  assert.equal(s.modelsTotal, 52);
  assert.equal(s.modelsOmitted, 42);
});

test('brief skips non-coding models and prefers known families', () => {
  const many = { kind: 'opencode', status: 'ready', reason: null, defaultModel: null, models: [
    { id: 'google/gemini-2.5-flash-preview-tts', access: 'api' },
    { id: 'google/gemini-3-pro-image', access: 'api' },
    { id: 'google/deep-research-preview-04-2026', access: 'api' },
    { id: 'openrouter/mystery-model', access: 'api' },
    { id: 'google/gemini-3.1-pro-preview', access: 'api' },
  ] };
  const b = buildBrief({ agents: [many], knowledge, modelsDev: {}, stats: {}, config: { maxWorkers: 6 } });
  assert.deepEqual(b.agents[0].models.map((m) => m.id), ['google/gemini-3.1-pro-preview', 'openrouter/mystery-model']);
  assert.equal(b.agents[0].modelsOmitted, 3);
});

test('a kind whose program exited at its last start is listed as unavailable', () => {
  const b = buildBrief({
    agents: [{ kind: 'codex', status: 'ready', models: [], defaultModel: null, reason: null }],
    knowledge: { harnesses: {}, families: [], categories: [] }, modelsDev: {}, stats: {}, config: {},
    startFailures: { codex: { at: '2026-11-09T10:00:00.000Z', message: 'agent_exited: codex exited (code 2)' } },
  });
  assert.equal(b.agents, undefined);
  assert.deepEqual(b.unavailable.map((u) => [u.kind, u.status]), [['codex', 'start_failed']]);
  assert.match(b.unavailable[0].reason, /codex exited \(code 2\)/);
  assert.match(b.unavailable[0].reason, /last recorded start \(2026-11-09T10:00:00\.000Z\)/);
  assert.match(b.unavailable[0].reason, /expires at 2026-11-10T10:00:00\.000Z, and one successful start clears it/);
});

test('brief names the knowledge source and warns when knowledge is old or stale', () => {
  // A fixed date, so the test does not depend on when knowledge/agents.json was last refreshed.
  const dated = { ...knowledge, updated: '2026-11-07' };
  const fresh = buildBrief({ agents, knowledge: dated, knowledgeSource: 'remote', modelsDev, stats: {}, config: { maxWorkers: 6 }, now: Date.parse('2026-11-20') });
  assert.equal(fresh.knowledgeSource, 'remote');
  assert.equal(fresh.warnings, undefined);
  const old = { ...dated, families: knowledge.families.map((f) => ({ ...f, stale: f.id === 'grok' })) };
  const b = buildBrief({ agents, knowledge: old, knowledgeSource: 'builtin', modelsDev, stats: {}, config: { maxWorkers: 6 }, warnings: ['x'], now: Date.parse('2027-01-01') });
  assert.equal(b.warnings[0], 'x');
  assert.match(b.warnings[1], /knowledge about agents is from 2026-11-07 \(55 days old\); run "foreman knowledge refresh"/);
  assert.match(b.warnings[2], /stale: grok;/);
});

test('brief passes release, facts and latest through and marks a family without facts unproven', () => {
  const fact = { text: 'Bench, opus-5.5: 80% (#1 of 9, with Claude Code, 2026-11-11)', date: '2026-11-11', source: 'npm' };
  const k = {
    ...knowledge,
    harnesses: { claude: { strengths: [], release: { version: '2.1.322', date: '2026-11-10', source: 'npm' }, facts: [fact] } },
    families: [
      { id: 'claude-opus', match: 'claude-opus|^opus$', vendor: 'anthropic', updated: '2026-11-11', tendencies: [fact.text], facts: [fact], latest: { id: 'claude-opus-5-5', date: '2026-09-01' } },
      { id: 'claude-sonnet', match: 'claude-sonnet|^sonnet$', vendor: 'anthropic', updated: '2026-08-01', tendencies: [], stale: true },
    ],
  };
  const b = buildBrief({ agents, knowledge: k, modelsDev, stats: {}, config: { maxWorkers: 6 } });
  assert.equal(b.harnesses.claude.release, '2.1.322 (2026-11-10)');
  assert.deepEqual(b.harnesses.claude.facts, [fact.text]);
  const [opus, sonnet] = b.families;
  assert.deepEqual(opus, { id: 'claude-opus', vendor: 'anthropic', tendencies: [fact.text], latest: 'claude-opus-5-5 (2026-09-01)' });
  assert.deepEqual(sonnet, { id: 'claude-sonnet', vendor: 'anthropic', stale: true, unproven: true });
});

const skillEntries = (category, skills, n) => Array.from({ length: n }, () => ({ category, skills, testsPassed: true, reviewPassed: n % 2 === 0, fixRounds: 0, tokens: 1234567 }));

test('brief skills stay within the limit for every stack at once, with statistics', () => {
  const stacks = loadCatalog().stacks.map((s) => s.id);
  const candidates = candidatesFor({ stacks, installed: ['karpathy-guidelines'] });
  const entries = candidates.flatMap((c, i) => c.categories.flatMap((cat) => [...skillEntries(cat, [c.id], 6 + i), ...skillEntries(cat, [], 5)]));
  const s = briefSkills({ stacks, candidates, stats: computeSkillStats(entries) });
  assert.ok(JSON.stringify(s).length <= SKILLS_LIMIT, String(JSON.stringify(s).length));
  assert.equal(SKILLS_LIMIT, 1500);
  assert.equal(s.candidates.length, candidates.length);
  // Too many to fit: the installed one is the last to go, and the rest is counted.
  const many = Array.from({ length: 60 }, (_, i) => ({ ...candidates[0], id: `skill-number-${i}`, installed: i === 59 }));
  const cut = briefSkills({ stacks, candidates: many });
  assert.ok(JSON.stringify(cut).length <= SKILLS_LIMIT);
  assert.ok(cut.candidates.some((c) => c.installed));
  assert.equal(cut.candidates.length + cut.candidatesOmitted, 60);
});

test('brief skills carry statistics only when they are trusted, and no notes', () => {
  const candidates = candidatesFor({ stacks: ['generic'] });
  const stats = computeSkillStats([
    ...skillEntries('bugfix', ['systematic-debugging'], 6), ...skillEntries('bugfix', [], 5), ...skillEntries('refactor', ['karpathy-guidelines'], 4), ...skillEntries('refactor', [], 9),
  ]);
  const s = briefSkills({ stacks: ['generic'], candidates, stats });
  assert.deepEqual(s.stats, [{ category: 'bugfix', skill: 'systematic-debugging', n: 6, testsPassed: 1, firstPass: 1, avgTokens: 1234567, withoutSkill: { n: 5, testsPassed: 1, firstPass: 0, avgTokens: 1234567 } }]);
  assert.ok(s.candidates.every((c) => !('note' in c)));
  assert.equal('stats' in briefSkills({ stacks: ['generic'], candidates }), false);
  assert.equal(buildBrief({ agents, knowledge, modelsDev, stats: {}, config: { maxWorkers: 6 } }).skills, undefined);
});
