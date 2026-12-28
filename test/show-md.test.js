import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { describeRun } from '../src/history.js';
import { formatShowMd } from '../src/summary.js';
import { main, route } from '../src/cli.js';
import { usageOf } from '../src/cli-usage.js';

const paths = { runs: path.resolve('/s/runs') };
const repo = path.resolve('/code/secret-shop');
const wt = (n) => path.resolve('/s/wt/secret-shop-abc/fix-login', n);

const run = (over = {}) => ({
  task: 'fix-login',
  repo,
  base: 'abc1234567',
  branch: 'fix/login-token',
  createdAt: '2026-11-09T09:00:00.000Z',
  updatedAt: '2026-11-09T09:20:00.000Z',
  landedAt: '2026-11-09T09:18:00.000Z',
  outcome: 'landed',
  merged: ['w1'],
  workers: [
    { name: 'w1', kind: 'claude', model: 'opus', worktree: wt('w1'), branch: 'wip/login/w1', reportDir: wt('w1'), startedAt: '2026-11-09T09:01:00.000Z', endedAt: '2026-11-09T09:11:30.000Z' },
    { name: 'w2', kind: 'codex', model: null, worktree: wt('w2'), branch: 'wip/login/w2', reportDir: wt('w2'), startedAt: '2026-11-09T09:01:00.000Z' },
  ],
  approvals: {
    proposals: [
      { id: 'a', worker: 'w1', text: 'x', decision: 'approved' },
      { id: 'b', worker: 'w1', text: 'y', decision: 'approved' },
      { id: 'c', worker: 'w2', text: 'z', decision: 'rejected' },
      { id: 'd', worker: 'w2', text: 'u', decision: null },
    ],
    dispatches: [],
  },
  ...over,
});

const describe = (r, text = 'fix the secret login bug\nsecond line') => {
  const d = describeRun(r, { paths, readFile: () => text, exists: () => false, agents: [] });
  d.workers[0].usage = { total: 1500000, tokens: { output: 20000 }, costUsd: 1.234, costKnown: true, access: 'api' };
  d.workers[1].usage = { total: 900, tokens: { output: 10 }, costUsd: null, costKnown: false, access: 'subscription' };
  d.usage = { total: 1500900, tokens: { output: 20010 }, costUsd: 1.234, costKnown: true, coverage: { workers: 2, withLogs: 2, priced: 1, subscription: 1 } };
  return d;
};

test('describeRun counts the proposals', () => {
  assert.deepEqual(describe(run()).approvals, { proposed: 4, approved: 2, rejected: 1, undecided: 1 });
  assert.deepEqual(describe(run({ approvals: undefined })).approvals, { proposed: 0, approved: 0, rejected: 0, undecided: 0 });
});

test('the Markdown summary has agents, models, times, tokens, an estimate label, counts and the outcome', () => {
  const md = formatShowMd(describe(run()));
  assert.match(md, /^## foreman run summary/m);
  assert.match(md, /\| w1 \| claude \| opus \| 10m30s \|/);
  assert.match(md, /\| w2 \| codex \| default \|/);
  assert.match(md, /~\$1\.23/);
  assert.match(md, /estimate/i);
  assert.match(md, /subscription/);
  assert.match(md, /Proposed: 4/);
  assert.match(md, /approved: 2/);
  assert.match(md, /rejected: 1/);
  assert.match(md, /Outcome: landed/);
  assert.match(md, /Duration: 18m00s/);
  assert.ok(md.endsWith('\n'));
});

test('by default there is no path, repository name, branch, slug or task text', () => {
  const md = formatShowMd(describe(run()));
  for (const secret of ['secret-shop', 'secret', 'fix-login', 'login-token', 'wip/login', '/code', '/s/wt', 'second line', repo, wt('w1')]) {
    assert.ok(!md.includes(secret), `leaked ${secret}`);
  }
});

test('--with-task adds the task text and nothing else private', () => {
  const md = formatShowMd(describe(run()), { withTask: true });
  assert.match(md, /Task: fix the secret login bug/);
  assert.ok(!md.includes('second line'));
  assert.ok(!md.includes(repo) && !md.includes(wt('w1')) && !md.includes('secret-shop'));
});

test('a run without logs or approvals still gives a summary', () => {
  const d = describeRun(run({ approvals: undefined, outcome: undefined, landedAt: undefined, workers: [run().workers[0]] }), { paths, readFile: () => '', exists: () => false });
  const md = formatShowMd(d);
  assert.match(md, /Proposed: none recorded/);
  assert.match(md, /usage unknown|not known/i);
});

test('table cells cannot be broken by a pipe in a model name', () => {
  const r = run();
  r.workers[0].model = 'a|b';
  assert.ok(formatShowMd(describe(r)).includes('a\\|b'));
});

test('show --md goes to stdout only; it does not combine with --json', async () => {
  assert.equal(route(['show', '--task', 'x', '--md', '--with-task']).flags['--with-task'], true);
  assert.ok(usageOf('show').includes('--md'));
  let out = '';
  let err = '';
  const deps = {
    env: {}, paths, readFile: () => '', stdout: { write: (s) => { out += s; } }, stderr: { write: (s) => { err += s; } },
    ops: { show: async () => describe(run()) },
  };
  assert.equal(await main(['show', '--task', 'fix-login', '--md'], deps), 0);
  assert.match(out, /^## foreman run summary/);
  assert.ok(!out.includes('fix-login'));
  out = '';
  assert.equal(await main(['show', '--task', 'fix-login', '--md', '--json'], deps), 2);
  assert.equal(out, '');
  assert.match(err, /--md/);
  assert.equal(await main(['show', '--task', 'fix-login', '--with-task'], deps), 2);
});

test('a pipe in a worker name or model is escaped, so the table keeps its columns', () => {
  const r = run();
  r.workers[0].name = 'w|1';
  r.workers[0].model = 'a|b';
  const rows = formatShowMd(describe(r)).split('\n').filter((l) => l.startsWith('| w'));
  assert.ok(rows[0].startsWith('| w\\|1 | claude | a\\|b |'), rows[0]);
  // six cells: the unescaped pipes are the six separators plus the two ends
  assert.equal(rows[0].replace(/\\\|/g, '').split('|').length, 8);
});

test('a run merged only on the run branch says it is not landed, without the branch name', () => {
  const md = formatShowMd(describe(run({ phase: 'merged', outcome: undefined, landedAt: undefined })));
  assert.match(md, /Outcome: merged on the run branch, not landed yet/);
  assert.ok(!md.includes('fix/login-token'));
  assert.match(formatShowMd(describe(run())), /Outcome: landed/);
  assert.doesNotMatch(formatShowMd(describe(run())), /not landed/);
});
