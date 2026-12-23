import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendEntries, readEntries, computeStats, computeSkillStats } from '../src/journal.js';

const CATEGORIES = ['analysis', 'security-audit', 'testing', 'bugfix', 'feature', 'refactor', 'test-writing', 'docs'];
const base = {
  task: 't1', category: 'security-audit', kind: 'claude', model: 'opus',
  proposed: 4, approved: 3, rejected: 1, testsPassed: true, reviewPassed: true, fixRounds: 0, stuck: false,
};

function memlog() {
  let text = '';
  return {
    appendFile: (_p, data) => { text += data; },
    readFile: () => text,
    get text() { return text; },
    set text(v) { text = v; },
  };
}

test('appends one json line per entry with timestamp', () => {
  const log = memlog();
  const n = appendEntries([base, { ...base, task: 't2' }], { path: '/j', appendFile: log.appendFile, categories: CATEGORIES, now: Date.parse('2026-11-07T10:00:00Z') });
  assert.equal(n, 2);
  const lines = log.text.trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines[0].at, '2026-11-07T10:00:00.000Z');
  assert.equal(lines[1].task, 't2');
});

test('rejects entry with unknown category', () => {
  const log = memlog();
  assert.throws(
    () => appendEntries([{ ...base, category: 'vibes' }], { path: '/j', appendFile: log.appendFile, categories: CATEGORIES }),
    (err) => err.code === 'INVALID_ENTRY' && /category/.test(err.message),
  );
});

test('batch is all-or-nothing', () => {
  const log = memlog();
  assert.throws(() => appendEntries([base, { ...base, fixRounds: -1 }], { path: '/j', appendFile: log.appendFile, categories: CATEGORIES }));
  assert.equal(log.text, '');
});

test('stats per category and pair', () => {
  const entries = [
    base,
    { ...base, proposed: 2, approved: 2, rejected: 0, fixRounds: 1 },
    { ...base, proposed: 0, approved: 0, rejected: 0, reviewPassed: null, stuck: true },
    { ...base, kind: 'opencode', model: 'github-copilot/gpt-5.3-codex', proposed: 5, approved: 1, rejected: 4, reviewPassed: false },
  ];
  const stats = computeStats(entries);
  const rows = stats['security-audit'];
  assert.equal(rows.length, 2);
  const claude = rows.find((r) => r.kind === 'claude');
  assert.equal(claude.n, 3);
  assert.equal(claude.approvalRate, 5 / 6);
  assert.equal(claude.firstPassRate, 1 / 2);
  assert.equal(claude.stuckRate, 1 / 3);
  assert.equal(claude.trusted, false);
  assert.equal(rows[0].kind, 'claude');
});

test('trusted only from minSamples', () => {
  const entries = Array.from({ length: 5 }, () => base);
  assert.equal(computeStats(entries)['security-audit'][0].trusted, true);
  assert.equal(computeStats(entries.slice(0, 4))['security-audit'][0].trusted, false);
});

test('skips corrupted lines', () => {
  const log = memlog();
  log.text = `${JSON.stringify(base)}\nnot json\n\n${JSON.stringify({ ...base, task: 'x' })}\n`;
  assert.equal(readEntries({ path: '/j', readFile: log.readFile }).length, 2);
});

test('missing journal reads as empty', () => {
  const readFile = () => { const e = new Error('x'); e.code = 'ENOENT'; throw e; };
  assert.deepEqual(readEntries({ path: '/j', readFile }), []);
});

test('validates optional skills and distinguishes empty array from omitted', () => {
  const log = memlog();
  const entries = [
    { ...base, task: 'with-skills', skills: ['karpathy-guidelines', 'ns:cmd', 'third_skill.v1'] },
    { ...base, task: 'no-skill', skills: [] },
    { ...base, task: 'unknown-omitted' },
    { ...base, task: 'unknown-undefined', skills: undefined },
  ];
  assert.equal(appendEntries(entries, { path: '/j', appendFile: log.appendFile, categories: CATEGORIES }), 4);
  const parsed = readEntries({ path: '/j', readFile: log.readFile });
  assert.deepEqual(parsed[0].skills, ['karpathy-guidelines', 'ns:cmd', 'third_skill.v1']);
  assert.deepEqual(parsed[1].skills, []);
  assert.equal('skills' in parsed[2], false);
  assert.equal('skills' in parsed[3], false);
});

test('rejects invalid skills entries atomically', () => {
  const bad = [
    null,
    'karpathy-guidelines',
    { id: 'karpathy-guidelines' },
    [''],
    [' '],
    ['bad id'],
    ['../escape'],
    ['-leading-dash'],
    [123],
    ['dup', 'dup'],
  ];
  for (const skills of bad) {
    const log = memlog();
    assert.throws(
      () => appendEntries([base, { ...base, skills }], { path: '/j', appendFile: log.appendFile, categories: CATEGORIES }),
      (err) => err.code === 'INVALID_ENTRY' && /skills/.test(err.message),
      `expected rejection for ${JSON.stringify(skills)}`,
    );
    assert.equal(log.text, '');
  }
});

test('computeStats is unchanged for entries with or without skills', () => {
  const oldEntries = [
    base,
    { ...base, proposed: 2, approved: 2, rejected: 0, fixRounds: 1 },
  ];
  const withSkills = [
    { ...oldEntries[0], skills: ['karpathy-guidelines'] },
    { ...oldEntries[1], skills: [] },
  ];
  assert.deepEqual(computeStats(withSkills), computeStats(oldEntries));
});

test('computeSkillStats compares skills against no-skill baseline and excludes unknown', () => {
  const entries = [
    // Unknown entries must not enter skill rows or baseline.
    { ...base, category: 'bugfix', testsPassed: false, reviewPassed: false, tokens: 99999 },
    { ...base, category: 'bugfix', skills: null, testsPassed: false, reviewPassed: false, tokens: 99999 },
    { ...base, category: 'bugfix', skills: 'bad-shape', testsPassed: false, reviewPassed: false },
    { ...base, category: 'bugfix', skills: ['bad id'], testsPassed: false, reviewPassed: false },
    // Baseline (skills: []) for bugfix.
    { ...base, category: 'bugfix', skills: [], testsPassed: true, reviewPassed: true, fixRounds: 0, tokens: 1000 },
    { ...base, category: 'bugfix', skills: [], testsPassed: false, reviewPassed: true, fixRounds: 1, tokens: 3000 },
    { ...base, category: 'bugfix', skills: [], testsPassed: null, reviewPassed: null, fixRounds: 0 },
    // Skill entries for bugfix (including duplicate id inside one malformed legacy entry).
    { ...base, category: 'bugfix', skills: ['systematic-debugging', 'systematic-debugging'], testsPassed: true, reviewPassed: true, fixRounds: 0, tokens: 500 },
    { ...base, category: 'bugfix', skills: ['systematic-debugging'], testsPassed: true, reviewPassed: false, fixRounds: 0, tokens: 1500 },
    { ...base, category: 'bugfix', skills: ['systematic-debugging', 'karpathy-guidelines'], testsPassed: false, reviewPassed: null, fixRounds: 0 },
    // Category with only baseline entries produces no comparison rows.
    { ...base, category: 'docs', skills: [] },
  ];

  const stats = computeSkillStats(entries, { minSamples: 5 });
  assert.deepEqual(Object.keys(stats), ['bugfix']);
  assert.deepEqual(stats.bugfix.map((r) => r.skill), ['karpathy-guidelines', 'systematic-debugging']);

  const sd = stats.bugfix.find((r) => r.skill === 'systematic-debugging');
  assert.equal(sd.n, 3);
  assert.equal(sd.testsPassedRate, 2 / 3);
  assert.equal(sd.firstPassRate, 1 / 2);
  assert.equal(sd.avgTokens, 1000);
  assert.deepEqual(sd.samples, { runs: 3, tested: 3, reviewed: 2 });
  assert.equal(sd.baseline.n, 3);
  assert.equal(sd.baseline.testsPassedRate, 1 / 2);
  assert.equal(sd.baseline.firstPassRate, 1 / 2);
  assert.equal(sd.baseline.avgTokens, 2000);
  assert.deepEqual(sd.baseline.samples, { runs: 3, tested: 2, reviewed: 2 });
  assert.equal(sd.trusted, false);
  assert.match(sd.comparison, /comparison/i);
  assert.match(sd.comparison, /not proof/i);

  const kg = stats.bugfix.find((r) => r.skill === 'karpathy-guidelines');
  assert.equal(kg.n, 1);
  assert.equal(kg.testsPassedRate, 0);
  assert.equal(kg.firstPassRate, null);
  assert.equal('avgTokens' in kg, false);
  assert.equal(kg.baseline.n, 3);
  assert.notEqual(kg.baseline, sd.baseline);
});

test('computeSkillStats trusts a comparison only when both sides reach minSamples', () => {
  const mk = (skills, count) => Array.from({ length: count }, () => ({ ...base, category: 'feature', skills }));

  // Both sides at minSamples -> trusted.
  assert.equal(computeSkillStats([...mk(['s1'], 5), ...mk([], 5)]).feature[0].trusted, true);
  // Skill side short -> untrusted.
  assert.equal(computeSkillStats([...mk(['s1'], 4), ...mk([], 5)]).feature[0].trusted, false);
  // Baseline side short -> untrusted.
  assert.equal(computeSkillStats([...mk(['s1'], 5), ...mk([], 4)]).feature[0].trusted, false);
  // No baseline entries at all -> untrusted, zero baseline n.
  const noBase = computeSkillStats(mk(['s1'], 5)).feature[0];
  assert.equal(noBase.trusted, false);
  assert.equal(noBase.baseline.n, 0);
  assert.equal(noBase.baseline.testsPassedRate, null);
  assert.equal(noBase.baseline.firstPassRate, null);
  assert.equal('avgTokens' in noBase.baseline, false);
  // Custom minSamples respected.
  assert.equal(computeSkillStats([...mk(['s1'], 2), ...mk([], 2)], { minSamples: 2 }).feature[0].trusted, true);
  // Unknown entries cannot push baseline or skill over minSamples.
  const unknown = Array.from({ length: 5 }, () => ({ ...base, category: 'feature' }));
  assert.equal(computeSkillStats([...mk(['s1'], 5), ...unknown]).feature[0].trusted, false);
});
