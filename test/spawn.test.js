import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { parseSpec, parseSkills, spawnWorkers, agentArgs } from '../src/spawn.js';
import { DEFAULT_CONFIG } from '../src/config.js';

import { autoFile } from '../src/history.js';
const paths = { runs: path.resolve('/s/runs'), worktrees: path.resolve('/s/worktrees') };
const repo = path.resolve('/code/shop');

function fakes({ takenBranches = [], live = [], dirty = false, notReady = [], existingRun = null } = {}) {
  const log = [];
  let pane = 1;
  const files = {};
  if (existingRun) files[path.join(paths.runs, `${existingRun.task}.json`)] = JSON.stringify(existingRun);
  const herdr = {
    agentList: async () => live.map((name) => ({ name })),
    paneSplit: async (o) => { log.push(['split', o]); return `w1:p${++pane}`; },
    tabCreate: async (o) => { log.push(['tab', o]); return { tabId: 'w1:t2', paneId: `w1:p${++pane}` }; },
    paneClose: async (id) => { log.push(['close', id]); },
    agentStart: async (o) => {
      log.push(['start', o]);
      return notReady.includes(o.name) ? { ok: false, code: 'agent_not_ready', message: 'trust prompt' } : { ok: true };
    },
  };
  const git = {
    head: async () => 'abc123',
    commonDir: async () => path.join(repo, '.git'),
    isDirty: async () => dirty,
    createSnapshot: async (r, msg) => { log.push(['snapshot', msg]); return 'snap111'; },
    addWorktree: async (r, wt, branch, base) => { log.push(['worktree', { wt, branch, base }]); },
    validBranchName: async (r, n) => !n.includes('..') && !n.includes(' '),
    branchExists: async (r, b) => takenBranches.includes(b),
    worktreeConfigEnabled: async () => false,
    armPushGuard: async (wt) => { log.push(['guard', wt]); },
    removeWorktree: async (r, wt) => { log.push(['rmworktree', wt]); },
    deleteBranch: async (r, b) => { log.push(['rmbranch', b]); },
  };
  const io = {
    writeFile: (f, d) => { files[f] = d; },
    readFile: (f) => {
      if (!(f in files)) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      return files[f];
    },
    mkdir: () => {},
    appendFile: (f, d) => { files[f] = (files[f] ?? '') + d; },
  };
  return { herdr, git, io, log, files };
}

const call = (f, over = {}) => spawnWorkers({
  herdr: f.herdr, git: f.git, paths, config: DEFAULT_CONFIG, repo, task: 'fix-login', pane: 'w1:p1', branch: 'feat/fix-login', ...f.io, ...over,
});

test('preflight failure rolls back allocated worktrees before opening panes', async () => {
  const f = fakes();
  await assert.rejects(call(f, {
    specs: ['a=claude'],
    prepare: async () => { throw new Error('setup failed'); },
  }), /setup failed/);
  assert.ok(f.log.some(([kind]) => kind === 'rmworktree'));
  assert.ok(!f.log.some(([kind]) => kind === 'split'));
});

test('allocation failure reports the path of a worktree that rollback could not remove', async () => {
  const f = fakes();
  f.herdr.paneSplit = async () => { throw new Error('allocation failed'); };
  f.git.removeWorktree = async () => { throw new Error('locked'); };
  await assert.rejects(call(f, { specs: ['a=claude'] }), (err) => {
    const [, { wt }] = f.log.find(([kind]) => kind === 'worktree');
    assert.match(err.message, /allocation failed/);
    assert.ok(err.message.includes(`worktree ${wt}: locked`));
    assert.ok(f.log.some(([kind]) => kind === 'rmbranch'));
    return true;
  });
});

test('records worker resources before launch and persists individual launch rejections', async () => {
  const f = fakes();
  const readRun = () => JSON.parse(f.files[path.join(paths.runs, 'fix-login.json')]);
  f.herdr.agentStart = async ({ name }) => {
    assert.deepEqual(readRun().workers.map((worker) => worker.status), ['starting', 'starting']);
    if (name === 'a') throw new Error('transport failed');
    return { ok: true, pane: 'w1:p9' };
  };
  await call(f, { specs: ['a=claude', 'b=claude'] });
  const [a, b] = readRun().workers;
  assert.equal(a.status, 'not_ready');
  assert.match(a.error, /transport failed/);
  assert.equal(b.status, 'ready');
  assert.equal(b.paneId, 'w1:p9');
});

test('parseSpec keeps colon in model', () => {
  assert.deepEqual(parseSpec('w1=opencode:ollama/qwen2.5-coder:7b'), { name: 'w1', kind: 'opencode', model: 'ollama/qwen2.5-coder:7b' });
  assert.deepEqual(parseSpec('claude1=claude'), { name: 'claude1', kind: 'claude', model: null });
  assert.throws(() => parseSpec('Bad=claude'), (e) => e.code === 'BAD_SPEC');
});

test('rejects unknown kind before creating anything', async () => {
  const f = fakes();
  await assert.rejects(call(f, { specs: ['w1=claude', 'w2=notreal'] }), (e) => e.code === 'UNKNOWN_KIND');
  assert.equal(f.log.length, 0);
});

test('rejects name of a live agent', async () => {
  const f = fakes({ live: ['w1'] });
  await assert.rejects(call(f, { specs: ['w1=claude'] }), (e) => e.code === 'NAME_TAKEN');
});

test('rejects too many workers and bad task', async () => {
  const f = fakes();
  const seven = Array.from({ length: 7 }, (_, i) => `w${i}=claude`);
  await assert.rejects(call(f, { specs: seven }), (e) => e.code === 'TOO_MANY');
  await assert.rejects(call(f, { specs: ['w1=claude'], task: 'Fix Login' }), (e) => e.code === 'BAD_TASK');
});

test('three workers: stacked right of the leader, cwd per worktree', async () => {
  const f = fakes();
  const { workers } = await call(f, { specs: ['w1=claude', 'w2=agy', 'w3=pi'] });
  const splits = f.log.filter(([k]) => k === 'split').map(([, o]) => o);
  assert.deepEqual(splits.map((s) => [s.direction, Number(s.ratio.toFixed(4))]), [['right', 0.4], ['down', 0.3333], ['down', 0.5]]);
  assert.deepEqual(splits.map((s) => s.cwd), workers.map((w) => w.worktree));
  assert.equal(splits[0].pane, 'w1:p1');
  const root = workers[0].worktree.slice(0, -'w1'.length);
  assert.ok(root.startsWith(paths.worktrees));
  assert.deepEqual(workers.map((w) => w.branch), ['wip/fix-login/w1', 'wip/fix-login/w2', 'wip/fix-login/w3']);
  assert.deepEqual(workers.map((w) => w.status), ['ready', 'ready', 'ready']);
});

test('grid layout keeps equal columns beside the leader', async () => {
  const f = fakes();
  await call(f, { specs: ['a=claude', 'b=claude', 'c=claude'], config: { ...DEFAULT_CONFIG, layout: 'grid' } });
  const splits = f.log.filter(([k]) => k === 'split').map(([, o]) => [o.direction, Number(o.ratio.toFixed(4))]);
  assert.deepEqual(splits, [['right', 0.5], ['down', 0.3333], ['down', 0.5]]);
});

test('grid layout: four workers go to a new tab', async () => {
  const f = fakes();
  const { warnings } = await call(f, { specs: ['a=claude', 'b=claude', 'c=claude', 'd=claude'], config: { ...DEFAULT_CONFIG, layout: 'grid' } });
  assert.equal(f.log.filter(([k]) => k === 'tab').length, 1);
  assert.ok(warnings.some((w) => /4 workers/.test(w) && /new tab/.test(w)));
});

test('new tab stacks up to four workers in one column', async () => {
  const f = fakes();
  await call(f, { specs: ['a=claude', 'b=claude', 'c=claude', 'd=claude'], newTab: true });
  const splits = f.log.filter(([k]) => k === 'split').map(([, o]) => [o.direction, Number(o.ratio.toFixed(4))]);
  assert.deepEqual(splits, [['down', 0.25], ['down', 0.3333], ['down', 0.5]]);
});

test('five workers use two stacked columns, in a new tab of their own', async () => {
  const f = fakes();
  const { warnings } = await call(f, { specs: ['a=claude', 'b=claude', 'c=claude', 'd=claude', 'e=claude'] });
  const splits = f.log.filter(([k]) => k === 'split').map(([, o]) => [o.direction, Number(o.ratio.toFixed(4))]);
  assert.deepEqual(splits, [['right', 0.5], ['down', 0.3333], ['down', 0.5], ['down', 0.5]]);
  assert.equal(f.log.filter(([k]) => k === 'tab').length, 1);
  assert.ok(warnings.some((w) => /5 workers/.test(w) && /new tab/.test(w)));
});

test('up to four workers stay beside the leader', async () => {
  const f = fakes();
  const { warnings } = await call(f, { specs: ['a=claude', 'b=claude', 'c=claude', 'd=claude'] });
  const splits = f.log.filter(([k]) => k === 'split').map(([, o]) => [o.direction, Number(o.ratio.toFixed(4))]);
  assert.deepEqual(splits, [['right', 0.4], ['down', 0.25], ['down', 0.3333], ['down', 0.5]]);
  assert.equal(f.log.filter(([k]) => k === 'tab').length, 0);
  assert.ok(!warnings.some((w) => /new tab/.test(w)));
});

test('more than four workers need no leader pane', async () => {
  const f = fakes();
  await call(f, { specs: ['a=claude', 'b=claude', 'c=claude', 'd=claude', 'e=claude'], pane: null });
  assert.equal(f.log.filter(([k]) => k === 'tab').length, 1);
});

test('new tab puts workers in a fresh tab', async () => {
  const f = fakes();
  const { workers } = await call(f, { specs: ['w1=claude'], newTab: true });
  const tab = f.log.find(([k]) => k === 'tab')[1];
  assert.equal(tab.cwd, workers[0].worktree);
  assert.equal(f.log.filter(([k]) => k === 'split').length, 0);
});

test('passes model args to agent start', async () => {
  const f = fakes();
  await call(f, { specs: ['w1=opencode:github-copilot/gpt-5.3-codex'] });
  const start = f.log.find(([k]) => k === 'start')[1];
  assert.deepEqual(start.args, ['--model', 'github-copilot/gpt-5.3-codex']);
  assert.equal(start.timeoutMs, DEFAULT_CONFIG.startTimeoutMs);
});

test('model for a kind without probe is dropped with a warning', async () => {
  const f = fakes();
  const { warnings } = await call(f, { specs: ['w1=kimi:k3'] });
  assert.deepEqual(f.log.find(([k]) => k === 'start')[1].args, []);
  assert.ok(warnings.some((w) => /kimi/.test(w)));
});

test('not_ready worker does not stop others', async () => {
  const f = fakes({ notReady: ['w1'] });
  const { workers } = await call(f, { specs: ['w1=claude', 'w2=agy'] });
  assert.equal(workers[0].status, 'not_ready');
  assert.match(workers[0].error, /agent_not_ready: trust prompt/);
  assert.equal(workers[1].status, 'ready');
});

test('warns on dirty repo', async () => {
  const f = fakes({ dirty: true });
  const { warnings } = await call(f, { specs: ['w1=claude'] });
  assert.ok(warnings.some((w) => /uncommitted changes/.test(w)));
});

test('--include-uncommitted snapshots the dirty repo and starts workers from it', async () => {
  const f = fakes({ dirty: true });
  const { warnings, snapshot } = await call(f, { specs: ['w1=claude'], includeUncommitted: true });
  assert.ok(f.log.some(([k]) => k === 'snapshot'));
  assert.equal(snapshot, 'snap111');
  assert.ok(!warnings.some((w) => /uncommitted changes/.test(w)));
  assert.equal(f.log.find(([k]) => k === 'worktree')[1].base, 'snap111');
  const saved = JSON.parse(f.files[path.join(paths.runs, 'fix-login.json')]);
  assert.equal(saved.base, 'snap111');
  assert.equal(saved.snapshot, 'snap111');
});

test('a clean repo with --include-uncommitted takes no snapshot', async () => {
  const f = fakes();
  const { snapshot } = await call(f, { specs: ['w1=claude'], includeUncommitted: true });
  assert.equal(snapshot, null);
  assert.ok(!f.log.some(([k]) => k === 'snapshot'));
  assert.equal(f.log.find(([k]) => k === 'worktree')[1].base, 'abc123');
});

test('saves run record with base sha', async () => {
  const f = fakes();
  await call(f, { specs: ['w1=claude'] });
  const saved = JSON.parse(f.files[path.join(paths.runs, 'fix-login.json')]);
  assert.equal(saved.base, 'abc123');
  assert.equal(saved.repo, repo);
  assert.equal(saved.workers[0].paneId, 'w1:p2');
  assert.equal(saved.workers[0].reportDir, path.join(saved.workers[0].worktree, '.foreman'));
});

test('reports live in the worktree and are excluded from git once', async () => {
  const f = fakes();
  const exclude = path.join(repo, '.git', 'info', 'exclude');
  f.files[exclude] = 'node_modules/\n';
  await call(f, { specs: ['w1=claude', 'w2=agy'] });
  assert.equal(f.files[exclude], 'node_modules/\n.foreman/\n');
  await call(f, { specs: ['w3=claude'] });
  assert.equal(f.files[exclude], 'node_modules/\n.foreman/\n');
});

test('adding workers to an existing run keeps its base', async () => {
  const existingRun = { task: 'fix-login', repo, base: 'old999', createdAt: 'x', workers: [{ name: 'w1', kind: 'claude' }] };
  const f = fakes({ existingRun });
  await assert.rejects(call(f, { specs: ['w1=agy'] }), (e) => e.code === 'NAME_TAKEN');
  await call(f, { specs: ['w2=agy'] });
  const saved = JSON.parse(f.files[path.join(paths.runs, 'fix-login.json')]);
  assert.equal(saved.base, 'old999');
  assert.deepEqual(saved.workers.map((w) => w.name), ['w1', 'w2']);
  assert.equal(f.log.find(([k]) => k === 'worktree')[1].base, 'old999');
});

test('the run record keeps history fields and stamps worker start times', async () => {
  const existingRun = { task: 'fix-login', repo, base: 'old999', branch: 'feat/fix-login', createdAt: 'x', phase: 'investigate', merged: ['w1'], workers: [{ name: 'w1', kind: 'claude', startedAt: 'old' }] };
  const f = fakes({ existingRun });
  await call(f, { specs: ['w2=agy'], branch: null });
  const saved = JSON.parse(f.files[path.join(paths.runs, 'fix-login.json')]);
  assert.equal(saved.phase, 'investigate');
  assert.deepEqual(saved.merged, ['w1']);
  assert.equal(saved.workers[0].startedAt, 'old');
  assert.match(saved.workers[1].startedAt, /^\d{4}-\d\d-\d\dT/);
  assert.ok(saved.updatedAt);
  const fresh = fakes();
  await call(fresh, { specs: ['w1=claude'] });
  assert.equal(JSON.parse(fresh.files[path.join(paths.runs, 'fix-login.json')]).phase, 'spawned');
});

test('an existing run keeps its snapshot base even when dirty again', async () => {
  const existingRun = { task: 'fix-login', repo, base: 'snap111', snapshot: 'snap111', createdAt: 'x', workers: [{ name: 'w1', kind: 'claude' }] };
  const f = fakes({ existingRun, dirty: true });
  const { warnings, snapshot } = await call(f, { specs: ['w2=claude'], includeUncommitted: true });
  assert.ok(!f.log.some(([k]) => k === 'snapshot'), 'only the first spawn snapshots');
  assert.equal(snapshot, 'snap111');
  assert.ok(warnings.some((w) => /uncommitted changes/.test(w)));
  assert.equal(f.log.find(([k]) => k === 'worktree')[1].base, 'snap111');
});

test('pane failure rolls back created worktrees', async () => {
  const f = fakes();
  f.herdr.paneSplit = async () => { throw Object.assign(new Error('no pane'), { code: 'pane_not_found' }); };
  await assert.rejects(call(f, { specs: ['w1=claude', 'w2=claude'] }), (e) => e.code === 'pane_not_found');
  assert.equal(f.log.filter(([k]) => k === 'rmworktree').length, 2);
  assert.equal(f.log.filter(([k]) => k === 'rmbranch').length, 2);
});

test('claude workers start lean by default; --full keeps everything', async () => {
  const f = fakes();
  await call(f, { specs: ['w1=claude:sonnet'] });
  const args = f.log.find(([k]) => k === 'start')[1].args;
  assert.deepEqual(args.slice(0, 2), ['--model', 'sonnet']);
  assert.ok(args.includes('--strict-mcp-config'));
  assert.ok(!args.includes('--disable-slash-commands'));
  const g = fakes();
  await call(g, { specs: ['w1=claude'], full: true });
  assert.deepEqual(g.log.find(([k]) => k === 'start')[1].args, []);
  const h = fakes();
  await call(h, { specs: ['w1=claude'], config: { ...DEFAULT_CONFIG, lean: false } });
  assert.deepEqual(h.log.find(([k]) => k === 'start')[1].args, []);
});

test('effort is passed where supported and warned about elsewhere', async () => {
  const f = fakes();
  const { warnings } = await call(f, { specs: ['w1=agy', 'w2=opencode'], effort: 'low' });
  const starts = f.log.filter(([k]) => k === 'start').map(([, o]) => [o.name, o.args]);
  assert.deepEqual(starts, [['w1', ['--effort', 'low']], ['w2', []]]);
  assert.ok(warnings.some((w) => /opencode/.test(w) && /effort/.test(w)));
});

test('codex and pi get their effort, with and without a model and with --auto', async () => {
  const f = fakes();
  const { warnings, workers } = await call(f, { specs: ['x=codex', 'y=codex:gpt-5.5', 'p=pi', 'q=pi:google/gemini-3.5-flash'], effort: 'low' });
  const args = Object.fromEntries(f.log.filter(([k]) => k === 'start').map(([, o]) => [o.name, o.args]));
  assert.deepEqual(args, {
    x: ['-c', 'model_reasoning_effort=low'],
    y: ['-m', 'gpt-5.5', '-c', 'model_reasoning_effort=low'],
    p: ['--thinking', 'low'],
    q: ['--model', 'google/gemini-3.5-flash', '--thinking', 'low'],
  });
  assert.ok(!warnings.some((w) => /effort/.test(w)), warnings.join('; '));
  assert.equal(workers.length, 4);

  const g = fakes();
  const auto = await call(g, { specs: ['x=codex:gpt-5.5', 'p=pi'], effort: 'high', auto: true });
  const a = Object.fromEntries(g.log.filter(([k]) => k === 'start').map(([, o]) => [o.name, o.args]));
  const trust = ['-c', `projects={${JSON.stringify(auto.workers.find((w) => w.name === 'x').worktree)}={trust_level="trusted"}}`];
  const codexAuto = process.platform === 'win32' ? ['--dangerously-bypass-approvals-and-sandbox'] : ['--ask-for-approval', 'never', '--sandbox', 'workspace-write', '--add-dir', path.join(repo, '.git')];
  assert.deepEqual(a.x, ['-m', 'gpt-5.5', '-c', 'model_reasoning_effort=high', ...codexAuto, ...trust]);
  assert.deepEqual(a.p, ['--thinking', 'high', '--approve']);
});

test('rejects an unknown effort level before creating anything', async () => {
  const f = fakes();
  await assert.rejects(call(f, { specs: ['w1=claude'], effort: 'turbo' }), (e) => e.code === 'BAD_EFFORT');
  assert.equal(f.log.length, 0);
});

test('every worktree gets a push guard, with or without --auto', async () => {
  const f = fakes();
  await call(f, { specs: ['w1=claude', 'w2=pi'] });
  assert.equal(f.log.filter(([k]) => k === 'guard').length, 2);
});

test('a failing push guard rolls back the worktree', async () => {
  const f = fakes();
  f.git.armPushGuard = async () => { throw new Error('config failed'); };
  await assert.rejects(call(f, { specs: ['w1=claude'] }), /config failed/);
  assert.ok(f.log.some(([k]) => k === 'rmworktree'));
  assert.ok(!f.log.some(([k]) => k === 'start'));
});

test('--auto passes each kind its auto-approve args and records auto', async () => {
  const f = fakes();
  const { warnings, workers } = await call(f, { specs: ['c=claude', 'a=agy', 'o=opencode', 'p=pi', 'x=codex'], auto: true });
  const args = Object.fromEntries(f.log.filter(([k]) => k === 'start').map(([, o]) => [o.name, o.args]));
  assert.deepEqual(args.c.slice(0, 4), ['--permission-mode', 'auto', '--disallowedTools', 'Bash(git push:*),Bash(gh:*)']);
  assert.deepEqual(args.a, ['--dangerously-skip-permissions']);
  assert.deepEqual(args.o, ['--auto']);
  assert.deepEqual(args.p, ['--approve']);
  const trust = ['-c', `projects={${JSON.stringify(workers.find((w) => w.name === 'x').worktree)}={trust_level="trusted"}}`];
  assert.deepEqual(args.x, [...(process.platform === 'win32' ? ['--dangerously-bypass-approvals-and-sandbox'] : ['--ask-for-approval', 'never', '--sandbox', 'workspace-write', '--add-dir', path.join(repo, '.git')]), ...trust]);
  assert.ok(!warnings.some((w) => /codex/.test(w) && /auto/.test(w)));
  assert.ok(!warnings.some((w) => /\bpi\b/.test(w)));
  assert.deepEqual(JSON.parse(f.files[path.join(paths.runs, 'fix-login.json')]).workers.map((w) => w.auto), [true, true, true, true, true]);
});

test('gemini --auto uses --approval-mode yolo', async () => {
  const f = fakes();
  await call(f, { specs: ['g=gemini'], auto: true });
  assert.deepEqual(f.log.find(([k]) => k === 'start')[1].args, ['--approval-mode', 'yolo']);
});

test('the auto choice of the task is kept: marker from foreman start, or an earlier spawn', async () => {
  const f = fakes();
  f.files[autoFile(paths, 'fix-login')] = 'auto\n';
  await call(f, { specs: ['a=agy'] });
  assert.deepEqual(f.log.find(([k]) => k === 'start')[1].args, ['--dangerously-skip-permissions']);
  assert.equal(JSON.parse(f.files[path.join(paths.runs, 'fix-login.json')]).auto, true);
  const g = fakes();
  await call(g, { specs: ['a=agy'], auto: true });
  Object.assign(g.files, {});
  await call(g, { specs: ['b=agy'] });
  assert.deepEqual(g.log.filter(([k]) => k === 'start').map(([, o]) => o.args), [['--dangerously-skip-permissions'], ['--dangerously-skip-permissions']]);
});

test('without --auto no auto args are passed', async () => {
  const f = fakes();
  await call(f, { specs: ['a=agy'] });
  assert.deepEqual(f.log.find(([k]) => k === 'start')[1].args, []);
});

test('agy gets no --effort together with --model, only a warning', async () => {
  const f = fakes();
  const { warnings } = await call(f, { specs: ['a=agy:claude-opus-4-6-thinking', 'b=agy'], effort: 'high' });
  const starts = f.log.filter(([k]) => k === 'start').map(([, o]) => [o.name, o.args]);
  assert.deepEqual(starts, [['a', ['--model', 'claude-opus-4-6-thinking']], ['b', ['--effort', 'high']]]);
  assert.ok(warnings.some((w) => /^a:/.test(w) && /effort/.test(w)));
});

test('--auto warns when the agent help does not mention its flag', async () => {
  const f = fakes();
  const asked = [];
  const run = async (cmd, a) => { asked.push([cmd, a]); return { code: 0, stdout: cmd === 'agy' ? '--dangerously-skip-permissions' : 'nothing', stderr: '' }; };
  const { warnings } = await call(f, { specs: ['a=agy', 'a2=agy', 'c=claude'], auto: true, run });
  assert.deepEqual(asked, [['agy', ['--help']], ['claude', ['--help']]]);
  assert.ok(warnings.some((w) => /claude --help/.test(w)));
  assert.ok(!warnings.some((w) => /agy --help/.test(w)));
});

test('first spawn needs a valid, unused --branch and records it', async () => {
  await assert.rejects(call(fakes(), { specs: ['w1=claude'], branch: null }), (e) => e.code === 'BRANCH_REQUIRED');
  for (const bad of ['fix-login', 'wibble/x', 'feat/Bad', 'feat/' + 'a'.repeat(41), 'feat/a/b', 'feat/x..y']) {
    await assert.rejects(call(fakes(), { specs: ['w1=claude'], branch: bad }), (e) => e.code === 'BAD_BRANCH', bad);
  }
  const f = fakes({ takenBranches: ['feat/fix-login'] });
  await assert.rejects(call(f, { specs: ['w1=claude'] }), (e) => e.code === 'BAD_BRANCH' && /exists/.test(e.message));
  assert.equal(f.log.length, 0);

  const ok = fakes();
  const { workers } = await call(ok, { specs: ['w1=claude'], branch: 'refactor/split-spawn' });
  assert.equal(workers[0].branch, 'wip/split-spawn/w1');
  const rec = JSON.parse(ok.files[path.join(paths.runs, 'fix-login.json')]);
  assert.equal(rec.branch, 'refactor/split-spawn');
});

test('later spawns reuse the recorded branch and reject a different one', async () => {
  const existingRun = { task: 'fix-login', repo, base: 'old999', branch: 'feat/fix-login', createdAt: 'x', workers: [{ name: 'w1', kind: 'claude' }] };
  const f = fakes({ existingRun });
  const { workers } = await call(f, { specs: ['w2=claude'], branch: null });
  assert.equal(workers[0].branch, 'wip/fix-login/w2');
  await call(fakes({ existingRun }), { specs: ['w2=claude'], branch: 'feat/fix-login' });
  await assert.rejects(call(fakes({ existingRun }), { specs: ['w2=claude'], branch: 'fix/other' }), (e) => e.code === 'BAD_BRANCH');
});

test('an old run record without branch keeps the old worker branch names', async () => {
  const existingRun = { task: 'fix-login', repo, base: 'old999', createdAt: 'x', workers: [{ name: 'w1', kind: 'claude' }] };
  const f = fakes({ existingRun });
  const { workers } = await call(f, { specs: ['w2=claude'], branch: null });
  assert.equal(workers[0].branch, 'foreman-work/fix-login/w2');
  assert.equal(JSON.parse(f.files[path.join(paths.runs, 'fix-login.json')]).branch, undefined);
});

// The Herdr app: workers are terminals in the leader's tab, laid out by the app.
function appHerdr(f, { labels = { space: 'spA', tab: 'tbA' } } = {}) {
  let t = 10;
  f.herdr = {
    kind: 'app',
    agentList: async () => [],
    here: async (pane) => { f.log.push(['here', pane]); return labels; },
    tabCreate: async (o) => { f.log.push(['tab', o]); return { workspaceId: o.workspaceId ?? 'spNew', tabId: 'tbNew', paneId: null }; },
    paneSplit: async () => { throw new Error('the app has no splits'); },
    agentStart: async (o) => { f.log.push(['start', o]); return { ok: true, pane: `t${++t}` }; },
  };
  return f;
}

test('in the Herdr app workers start in the leader\'s tab, each in its worktree', async () => {
  const f = appHerdr(fakes());
  const { workers } = await call(f, { specs: ['w1=claude', 'w2=agy'], pane: 't3' });
  assert.deepEqual(f.log.find(([k]) => k === 'here')[1], 't3');
  const starts = f.log.filter(([k]) => k === 'start').map(([, o]) => o);
  assert.deepEqual(starts.map((o) => [o.space, o.tab, o.cwd]), workers.map((w) => ['spA', 'tbA', w.worktree]));
  assert.deepEqual(workers.map((w) => w.paneId), ['t11', 't12']);
  assert.equal(f.log.some(([k]) => k === 'tab'), false);
  const saved = JSON.parse(f.files[path.join(paths.runs, 'fix-login.json')]);
  assert.equal(saved.backend, 'app');
  assert.deepEqual(saved.workers.map((w) => w.paneId), ['t11', 't12']);
  assert.equal('place' in workers[0], false);
});

test('in the Herdr app --new-tab puts workers in a fresh, named tab of the same space', async () => {
  const f = appHerdr(fakes());
  await call(f, { specs: ['w1=claude'], pane: 't3', newTab: true });
  assert.equal(f.log.find(([k]) => k === 'tab')[1].workspaceId, 'spA');
  const start = f.log.find(([k]) => k === 'start')[1];
  assert.deepEqual([start.space, start.tab, start.label], ['spA', 'tbNew', 'foreman:fix-login']);
});

test('in the Herdr app the stack layout asks the app to stack the workers', async () => {
  const f = appHerdr(fakes());
  const stack = { labelled: () => false, add: async () => {} };
  f.herdr.stackLayout = async (o) => { f.log.push(['stack', o]); return stack; };
  const { workers } = await call(f, { specs: ['w1=claude', 'w2=agy'], pane: 't3' });
  assert.deepEqual(f.log.find(([k]) => k === 'stack')[1], { leader: 't3', space: 'spA', tab: 'tbA', newTab: false, count: 2 });
  const starts = f.log.filter(([k]) => k === 'start').map(([, o]) => o);
  assert.deepEqual(starts.map((o) => [o.stack === stack, o.index]), [[true, 0], [true, 1]]);
  assert.equal('place' in workers[0], false);
});

test('in the Herdr app a new tab is stacked as a new tab, and grid leaves the layout to the app', async () => {
  const f = appHerdr(fakes());
  f.herdr.stackLayout = async (o) => { f.log.push(['stack', o]); return null; };
  await call(f, { specs: ['w1=claude'], pane: 't3', newTab: true });
  assert.equal(f.log.find(([k]) => k === 'stack')[1].newTab, true);
  assert.equal(f.log.find(([k]) => k === 'start')[1].stack, null);
  const g = appHerdr(fakes());
  g.herdr.stackLayout = async (o) => { g.log.push(['stack', o]); return null; };
  await call(g, { specs: ['w1=claude'], pane: 't3', config: { ...DEFAULT_CONFIG, layout: 'grid' } });
  assert.equal(g.log.some(([k]) => k === 'stack'), false);
});

test('a herdr run does not take workers spawned from the Herdr app', async () => {
  const existingRun = { task: 'fix-login', repo, base: 'abc123', branch: 'feat/fix-login', workers: [] };
  const f = appHerdr(fakes({ existingRun }));
  await assert.rejects(call(f, { specs: ['w1=claude'], pane: 't3' }), (e) => e.code === 'USAGE' && /herdr/.test(e.message));
});

test('a failed start carries the pane tail and an exited agent is flagged', async () => {
  const f = fakes();
  f.herdr.agentStart = async () => ({ ok: false, pane: 'w1:p9', code: 'agent_exited', message: 'codex exited (code 2)' });
  f.herdr.agentRead = async (t) => (t === 'w1' ? '' : 'error: unexpected argument --no-daemon');
  const { workers } = await call(f, { specs: ['w1=codex'] });
  assert.equal(workers[0].status, 'not_ready');
  assert.equal(workers[0].exited, true);
  assert.ok(workers[0].error.startsWith('agent_exited: codex exited (code 2)'));
  assert.match(workers[0].error, /unexpected argument --no-daemon/);
  assert.equal(workers[0].paneId, 'w1:p9');
});

test('a start failure of a crashed kind is recorded, and cleared after a good start', async () => {
  const f = fakes();
  const p = { ...paths, home: path.resolve('/s'), startFailures: path.resolve('/s/start-failures.json') };
  f.herdr.agentStart = async (o) => (o.kind === 'codex' ? { ok: false, code: 'agent_exited', message: 'codex exited (code 2)' } : { ok: true });
  await call(f, { paths: p, specs: ['w1=codex', 'w2=agy'] });
  assert.match(JSON.parse(f.files[p.startFailures]).codex.message, /exited/);
  f.herdr.agentStart = async () => ({ ok: true });
  await call(f, { paths: p, specs: ['w3=codex'] });
  assert.deepEqual(JSON.parse(f.files[p.startFailures]), {});
});

test('a recorded start failure has the error on the screen and the agent version', async () => {
  const f = fakes();
  const p = { ...paths, home: path.resolve('/s'), startFailures: path.resolve('/s/start-failures.json') };
  f.herdr.agentStart = async () => ({ ok: false, code: 'agent_exited', message: 'codex exited (code 1)' });
  f.herdr.agentRead = async () => 'starting\nError: unknown configuration field `x`\n';
  const limits = [];
  const run = async (cmd, args, options) => {
    if (args[0] === '--version') limits.push(options.timeoutMs);
    return { code: 0, stdout: args[0] === '--version' ? 'codex-cli 0.180.0\n' : '', stderr: '' };
  };
  await call(f, { paths: p, specs: ['w1=codex'], run });
  const { codex } = JSON.parse(f.files[p.startFailures]);
  assert.equal(codex.message, 'agent_exited: codex exited (code 1): Error: unknown configuration field `x`');
  assert.equal(codex.version, 'codex-cli 0.180.0');
  assert.deepEqual(limits, [10000]);
});

test('start flags are checked against the agent help even without --auto', async () => {
  const f = fakes();
  const run = async (cmd) => ({ code: 0, stdout: cmd === 'agy' ? '--model' : 'nothing', stderr: '' });
  const { warnings } = await call(f, { specs: ['a=agy:flash', 'c=claude'], run });
  assert.ok(warnings.some((w) => /claude --help/.test(w) && /--tools/.test(w)));
  assert.ok(!warnings.some((w) => /agy --help/.test(w)));
});

test('a known folder-trust dialog is answered in the worker worktree', async () => {
  const f = fakes();
  const keys = [];
  f.herdr.agentStart = async () => ({ ok: false, pane: 'w1:p9', code: 'agent_not_ready', message: 'claude is waiting for an answer' });
  f.herdr.agentRead = async () => 'Do you trust the files in this folder?\n ❯ No, exit\n   Yes, I trust this folder';
  f.herdr.agentKeys = async (name, k) => { keys.push([name, k]); };
  let listed = 0;
  f.herdr.agentList = async () => (listed++ ? [{ name: 'w1', agent_status: 'idle' }] : []);
  const { workers, warnings } = await call(f, { specs: ['w1=claude'], sleep: async () => {} });
  assert.deepEqual(keys, [['w1', ['down', 'enter']]]);
  assert.equal(workers[0].status, 'ready');
  assert.ok(warnings.some((w) => /trust/.test(w)));
});

test('an unknown kind blocked on a trust dialog is reported with the keys command', async () => {
  const f = fakes();
  f.herdr.agentStart = async () => ({ ok: false, pane: 'w1:p9', code: 'agent_not_ready', message: 'agy is waiting for an answer' });
  f.herdr.agentRead = async () => 'Do you trust this folder?\n > Yes, I trust this folder\n   No, exit';
  const { workers } = await call(f, { specs: ['w1=agy'], sleep: null });
  assert.equal(workers[0].status, 'not_ready');
  assert.match(workers[0].error, /foreman keys --task fix-login w1 enter/);
});

test('a trust dialog is answered while the agent is still starting', async () => {
  const f = fakes();
  const keys = [];
  let answered = false;
  f.herdr.agentRead = async () => 'Is this a project you trust?\n ❯ No, exit\n   Yes, I trust this folder';
  f.herdr.agentKeys = async (name, k) => { keys.push([name, k]); answered = true; };
  f.herdr.agentStart = async () => {
    for (let i = 0; i < 50 && !answered; i++) await new Promise((r) => setImmediate(r));
    return answered ? { ok: true } : { ok: false, code: 'agent_not_ready', message: 'waited the whole timeout' };
  };
  const { workers } = await call(f, { specs: ['w1=claude'], sleep: async () => {} });
  assert.deepEqual(keys, [['w1', ['down', 'enter']]]);
  assert.equal(workers[0].status, 'ready');
});

test('--base: the run starts from that branch, records it, and later spawns must agree', async () => {
  const f = fakes({ takenBranches: ['develop'] });
  f.git.currentBranch = async () => 'main';
  f.git.commitOf = async (r, b) => `commit-of-${b}`;
  await call(f, { specs: ['w1=claude'], baseBranch: 'develop' });
  assert.equal(f.log.find((l) => l[0] === 'worktree')[1].base, 'commit-of-develop');
  const run = JSON.parse(f.files[path.join(paths.runs, 'fix-login.json')]);
  assert.equal(run.baseBranch, 'develop');
  assert.equal(run.base, 'commit-of-develop');
  const again = fakes({ takenBranches: ['develop'], existingRun: run });
  again.git.currentBranch = f.git.currentBranch;
  again.git.commitOf = f.git.commitOf;
  await assert.rejects(call(again, { specs: ['w2=claude'], baseBranch: 'main' }), (e) => e.code === 'BAD_BASE');
  await call(again, { specs: ['w2=claude'], baseBranch: 'develop' });
  await call(again, { specs: ['w3=claude'] });
});

test('--base: an unknown branch is refused before anything is created', async () => {
  const f = fakes();
  await assert.rejects(call(f, { specs: ['w1=claude'], baseBranch: 'nope' }), (e) => e.code === 'BAD_BASE' && /does not exist/.test(e.message));
  assert.equal(f.log.length, 0);
});

test('--base on another branch than the checkout does not copy uncommitted changes and says so', async () => {
  const f = fakes({ takenBranches: ['develop'], dirty: true });
  f.git.currentBranch = async () => 'main';
  f.git.commitOf = async () => 'dev111';
  const res = await call(f, { specs: ['w1=claude'], baseBranch: 'develop', includeUncommitted: true });
  assert.equal(f.log.some((l) => l[0] === 'snapshot'), false);
  assert.match(res.warnings.join('\n'), /belong to main, not to the base develop/);
  assert.equal(f.log.find((l) => l[0] === 'worktree')[1].base, 'dev111');
});

test('--base on the checked-out branch still takes the snapshot', async () => {
  const f = fakes({ takenBranches: ['main'], dirty: true });
  f.git.currentBranch = async () => 'main';
  f.git.commitOf = async () => 'abc123';
  await call(f, { specs: ['w1=claude'], baseBranch: 'main', includeUncommitted: true });
  assert.ok(f.log.some((l) => l[0] === 'snapshot'));
});

// Layout tabs and auto: every worker in a tab of its own.
const savedRun = (f) => JSON.parse(f.files[path.join(paths.runs, 'fix-login.json')]);
const starts = (f) => f.log.filter(([k]) => k === 'start').map(([, o]) => o);

// An app backend whose new tabs get ids of their own, with a leader terminal
// of the given width and labels, and a window that is open or closed.
function appTabs(f, { cols = 200, labels = {}, windowOpen = true } = {}) {
  appHerdr(f);
  let n = 0;
  f.herdr.tabCreate = async (o) => { f.log.push(['tab', o]); return { workspaceId: o.workspaceId ?? 'spNew', tabId: `tb${++n}`, paneId: null }; };
  f.herdr.terminalInfo = async (t) => { f.log.push(['info', t]); return { cols, rows: 50, labels }; };
  f.herdr.appRunning = async () => windowOpen;
  f.herdr.stackLayout = async (o) => { f.log.push(['stack', o]); return null; };
  return f;
}

test('layout tabs in the Herdr app: a tab per worker in the leader\'s space, titled with worker and task', async () => {
  const f = appTabs(fakes());
  const { workers, warnings } = await call(f, { specs: ['w1=claude', 'w2=agy', 'w3=codex'], pane: 't3', config: { ...DEFAULT_CONFIG, layout: 'tabs' } });
  assert.deepEqual(starts(f).map((o) => [o.space, o.tab, o.label, o.ownTab, o.cwd]), workers.map((w, i) => ['spA', `tb${i + 1}`, `${w.name} · fix-login`, true, w.worktree]));
  assert.deepEqual(f.log.filter(([k]) => k === 'tab').map(([, o]) => o.workspaceId), ['spA', 'spA', 'spA']);
  assert.equal(f.log.some(([k]) => k === 'stack'), false);
  assert.deepEqual(warnings, []);
  assert.equal(savedRun(f).layout, 'tabs');
});

test('layout tabs takes more workers than fit beside a leader without moving them', async () => {
  const f = appTabs(fakes());
  const specs = ['a=claude', 'b=claude', 'c=claude', 'd=claude', 'e=claude', 'f=claude'];
  const { warnings } = await call(f, { specs, pane: 't3', config: { ...DEFAULT_CONFIG, layout: 'tabs' } });
  assert.equal(new Set(starts(f).map((o) => o.tab)).size, 6);
  assert.ok(!warnings.some((w) => /too narrow/.test(w)));
});

test('layout tabs outside any terminal puts every tab in one new space and needs no pane', async () => {
  const f = appTabs(fakes());
  f.herdr.here = async () => null;
  await call(f, { specs: ['w1=claude', 'w2=agy'], pane: null, config: { ...DEFAULT_CONFIG, layout: 'tabs' } });
  assert.deepEqual(starts(f).map((o) => [o.space, o.tab, o.parent]), [['spNew', 'tb1', null], ['spNew', 'tb2', null]]);
  assert.deepEqual(f.log.filter(([k]) => k === 'tab').map(([, o]) => o.workspaceId), [undefined, 'spNew']);
});

test('workers start as children of the leader, labelled with task and role', async () => {
  const f = appTabs(fakes());
  await call(f, { specs: ['w1=claude', 'w2=agy'], pane: 't3' });
  for (const o of starts(f)) {
    assert.equal(o.parent, 't3');
    assert.deepEqual(o.labels, { 'foreman.task': 'fix-login', 'foreman.role': 'worker' });
    assert.equal(o.where, 'shop / fix-login');
    assert.equal(o.windowOpen, true);
    assert.equal(o.ownTab, false);
  }
});

test('layout auto: stacked beside a wide leader in an open window', async () => {
  const f = appTabs(fakes());
  await call(f, { specs: ['w1=claude', 'w2=agy'], pane: 't3' });
  assert.deepEqual(f.log.find(([k]) => k === 'info')[1], 't3');
  assert.equal(f.log.filter(([k]) => k === 'stack').length, 1);
  assert.deepEqual(starts(f).map((o) => o.tab), ['tbA', 'tbA']);
  assert.equal(savedRun(f).layout, 'stack');
});

test('layout auto: tabs when the task was typed on a narrow screen, the leader is narrow, or the window is closed', async () => {
  for (const facts of [{ labels: { 'foreman.layout': 'tabs' } }, { cols: 45 }, { windowOpen: false }]) {
    const f = appTabs(fakes(), facts);
    await call(f, { specs: ['w1=claude', 'w2=agy'], pane: 't3' });
    assert.deepEqual(starts(f).map((o) => [o.tab, o.ownTab]), [['tb1', true], ['tb2', true]], JSON.stringify(facts));
    assert.equal(f.log.some(([k]) => k === 'stack'), false);
    assert.equal(savedRun(f).layout, 'tabs');
  }
});

test('a layout named in config.json wins over a narrow screen', async () => {
  const f = appTabs(fakes(), { cols: 45, labels: { 'foreman.layout': 'tabs' } });
  await call(f, { specs: ['w1=claude'], pane: 't3', config: { ...DEFAULT_CONFIG, layout: 'stack' } });
  assert.equal(starts(f)[0].tab, 'tbA');
  assert.equal(savedRun(f).layout, 'stack');
});

test('a run keeps the layout of its first spawn', async () => {
  const f = appTabs(fakes(), { cols: 45 });
  await call(f, { specs: ['w1=claude'], pane: 't3' });
  assert.equal(savedRun(f).layout, 'tabs');
  // Later the leader is wide and config.json says stack: the run still uses tabs.
  f.herdr.terminalInfo = async () => ({ cols: 200, rows: 50, labels: {} });
  f.log.length = 0;
  await call(f, { specs: ['w2=agy'], pane: 't3', branch: null, config: { ...DEFAULT_CONFIG, layout: 'stack' } });
  assert.deepEqual(starts(f).map((o) => [o.label, o.ownTab]), [['w2 · fix-login', true]]);
  assert.equal(f.log.some(([k]) => k === 'info'), false);
  assert.equal(savedRun(f).layout, 'tabs');
});

test('a run recorded before layouts were stored is not moved to tabs by a narrow leader', async () => {
  const existingRun = { task: 'fix-login', repo, base: 'abc123', branch: 'feat/fix-login', backend: 'app', workers: [] };
  const f = appTabs(fakes({ existingRun }), { cols: 45, windowOpen: false });
  await call(f, { specs: ['w1=claude'], pane: 't3', branch: null });
  assert.equal(starts(f)[0].tab, 'tbA');
  assert.equal(savedRun(f).layout, 'stack');
});

test('layout tabs in herdr: a tab per worker and no splits', async () => {
  const f = fakes();
  const { workers } = await call(f, { specs: ['w1=claude', 'w2=agy'], config: { ...DEFAULT_CONFIG, layout: 'tabs' } });
  assert.equal(f.log.some(([k]) => k === 'split'), false);
  assert.deepEqual(f.log.filter(([k]) => k === 'tab').map(([, o]) => [o.cwd, o.label, o.focus]), workers.map((w) => [w.worktree, `${w.name} · fix-login`, false]));
  assert.deepEqual(workers.map((w) => w.paneId), ['w1:p2', 'w1:p3']);
  assert.equal(savedRun(f).layout, 'tabs');
});

test('layout tabs in herdr closes the tabs it made when one cannot be opened', async () => {
  const f = fakes();
  let n = 0;
  f.herdr.tabCreate = async () => { if (++n === 2) throw new Error('no room'); return { tabId: 't', paneId: 'w1:p7' }; };
  await assert.rejects(call(f, { specs: ['w1=claude', 'w2=agy'], config: { ...DEFAULT_CONFIG, layout: 'tabs' } }), /no room/);
  assert.deepEqual(f.log.filter(([k]) => k === 'close').map(([, id]) => id), ['w1:p7']);
  assert.equal(f.log.filter(([k]) => k === 'rmworktree').length, 2);
});

test('in herdr the default layout still stacks workers beside the leader', async () => {
  const f = fakes();
  await call(f, { specs: ['w1=claude', 'w2=agy'] });
  assert.equal(f.log.filter(([k]) => k === 'split').length, 2);
  assert.equal(savedRun(f).layout, 'stack');
});

test('a worker whose trust dialog foreman answered is reported as answered to the backend', async () => {
  const f = fakes();
  const told = [];
  f.herdr.agentStart = async () => ({ ok: false, pane: 't9', code: 'agent_not_ready', message: 'claude is waiting for an answer' });
  f.herdr.agentRead = async () => 'Do you trust the files in this folder?\n ❯ No, exit\n   Yes, I trust this folder';
  f.herdr.agentKeys = async () => {};
  f.herdr.answered = async (t) => { told.push(t); };
  let listed = 0;
  f.herdr.agentList = async () => (listed++ ? [{ name: 'w1', agent_status: 'idle' }] : []);
  const { workers } = await call(f, { specs: ['w1=claude'], sleep: async () => {} });
  assert.equal(workers[0].status, 'ready');
  assert.deepEqual(told, ['t9']);
});

test('in auto mode permission and update dialogs at startup are answered, with a few tries', async () => {
  const f = fakes();
  const keys = [];
  const screens = ['Do you want to allow this folder?\n ❯ 1. Yes\n   2. No', ['A new version is available.', ' ❯ 1. Update now', '   2. Skip'].join(String.fromCharCode(10)), 'ok'];
  let at = 0;
  f.herdr.agentStart = async () => ({ ok: false, pane: 'w1:p9', code: 'agent_not_ready', message: 'claude is waiting for an answer' });
  f.herdr.agentRead = async () => screens[Math.min(at, screens.length - 1)];
  f.herdr.agentKeys = async (name, k) => { keys.push(k); at++; };
  let listed = 0;
  // blocked after the first answer (the next dialog), idle after the second
  f.herdr.agentList = async () => { listed++; return keys.length >= 2 ? [{ name: 'w1', agent_status: 'idle' }] : []; };
  const { workers, warnings } = await call(f, { specs: ['w1=claude'], auto: true, sleep: async () => {} });
  assert.deepEqual(keys, [['enter'], ['esc']]);
  assert.equal(workers[0].status, 'ready');
  assert.ok(warnings.some((w) => /answered the update dialog/.test(w)));
  assert.ok(listed > 0);
});

test('without auto a permission dialog at startup is left to the user', async () => {
  const f = fakes();
  const keys = [];
  f.herdr.agentStart = async () => ({ ok: false, pane: 'w1:p9', code: 'agent_not_ready', message: 'waiting' });
  f.herdr.agentRead = async () => 'Do you want to allow this folder?\n ❯ 1. Yes\n   2. No';
  f.herdr.agentKeys = async (name, k) => { keys.push(k); };
  const { workers } = await call(f, { specs: ['w1=claude'], sleep: async () => {} });
  assert.deepEqual(keys, []);
  assert.equal(workers[0].status, 'not_ready');
  assert.match(workers[0].error, /asks for permission/);
});

test('auto workers get their worktree pre-trusted (codex, pi) and codex drops its sandbox on Windows', () => {
  const config = DEFAULT_CONFIG;
  const codex = agentArgs({ name: 'c1', kind: 'codex', auto: true, config, dirs: ['/r/.git'], worktree: '/w/c1' });
  assert.ok(codex.args.includes('-c') && codex.args.includes('projects={"/w/c1"={trust_level="trusted"}}'));
  if (process.platform === 'win32') assert.ok(codex.args.includes('--dangerously-bypass-approvals-and-sandbox'));
  else assert.ok(codex.args.includes('workspace-write'));
  assert.ok(agentArgs({ name: 'p1', kind: 'pi', auto: true, config, worktree: '/w/p1' }).args.includes('--approve'));
  assert.deepEqual(agentArgs({ name: 'p1', kind: 'pi', config, worktree: '/w/p1' }).args, []);
});

test('in auto mode the agy trust dialog that hc reports as a permission block is answered with enter', async () => {
  const f = fakes();
  const keys = [];
  const screen = ['Do you trust the contents of this project?', 'Antigravity CLI requires permission to read, edit, and execute files here.', '> Yes, I trust this folder', '  No, exit', '  ↑/↓ Navigate · enter Confirm'].join(String.fromCharCode(10));
  f.herdr.agentStart = async () => ({ ok: false, pane: 'w1:p9', code: 'agent_not_ready', message: 'agy is waiting for an answer (permission)' });
  f.herdr.agentRead = async () => screen;
  f.herdr.agentKeys = async (name, k) => { keys.push(k); };
  f.herdr.agentList = async () => (keys.length ? [{ name: 'v3', agent_status: 'idle' }] : []);
  const { workers } = await call(f, { specs: ['v3=agy'], auto: true, sleep: async () => {} });
  assert.deepEqual(keys, [['enter']]);
  assert.equal(workers[0].status, 'ready');
});

test('--skills is read per worker, with at most two each', () => {
  const names = ['w1', 'w2'];
  assert.deepEqual([...parseSkills('w1=a+b, w2=git:review', names)], [['w1', ['a', 'b']], ['w2', ['git:review']]]);
  assert.equal(parseSkills(null, names).size, 0);
  const wrong = [
    ['w1=a+b+c', /at most 2/], ['w9=a', /not a worker/], ['w1=a,w1=b', /listed twice/], ['w1=a+a', /same skill twice/], ['w1=x:y+x-y', /same skill twice/],
    ['w1=', /not a skill name/], ['w1=../x', /not a skill name/], ['a', /cannot read/], ['', /cannot read/],
  ];
  for (const [text, why] of wrong) assert.throws(() => parseSkills(text, names), (e) => e.code === 'USAGE' && why.test(e.message), text);
});

test('a bad --skills creates nothing', async () => {
  const f = fakes({ dirty: true });
  await assert.rejects(call(f, { specs: ['w1=claude'], includeUncommitted: true, skills: 'w2=a' }), /not a worker/);
  assert.equal(f.log.length, 0);
});

// opencode of a given version, offering two models; every line it is asked is kept.
function opencodeRun(version, { help = '--standalone --auto --model', models = 'opencode/a\nopencode/b\n' } = {}) {
  const lines = [];
  const run = async (cmd, args, opts) => {
    lines.push([cmd, ...args].join(' '));
    run.opts.push(opts);
    if (args[0] === '--version') return version === null ? { code: null, stdout: '', stderr: '', timedOut: true } : { code: 0, stdout: `${version}\n`, stderr: '' };
    return { code: 0, stdout: args[0] === 'models' ? models : help, stderr: '' };
  };
  return Object.assign(run, { lines, opts: [] });
}
const startsOf = (f) => f.log.filter(([k]) => k === 'start').map(([, o]) => o);
const opened = (f) => f.log.filter(([k]) => k === 'split' || k === 'tab').map(([, o]) => o.env ?? null);
const CONFIG = 'OPENCODE_CONFIG_CONTENT';

test('opencode 1.x starts with --model as before', async () => {
  const f = fakes();
  const run = opencodeRun('1.19.6');
  const { warnings } = await call(f, { specs: ['a=opencode:opencode/a', 'b=opencode'], run, env: {} });
  assert.deepEqual(startsOf(f).map((o) => o.args), [['--model', 'opencode/a'], []]);
  assert.deepEqual(opened(f), [null, null]);
  assert.deepEqual(warnings, []);
  assert.equal(run.lines.filter((l) => l === 'opencode --version').length, 1);
  assert.ok(!run.lines.some((l) => l.includes('models')));
});

test('opencode 2.x gets its model through the variable of its own pane, and a server of its own', async () => {
  for (const layout of ['stack', 'grid', 'tabs']) {
    const f = fakes();
    const run = opencodeRun('opencode v2.7.0');
    const { warnings } = await call(f, {
      specs: ['c=claude', 'a=opencode:opencode/a', 'b=opencode:opencode/b', 'd=opencode'], auto: true, run, config: { ...DEFAULT_CONFIG, layout },
      env: { [CONFIG]: '{"share":"disabled","model":"o/l"}' },
    });
    const by = Object.fromEntries(startsOf(f).map((o) => [o.name, o]));
    assert.deepEqual(by.a.args, ['--standalone', '--auto']);
    assert.deepEqual(by.d.args, ['--standalone', '--auto']);
    // Each pane is made in the worker's own worktree: the variable must be on that one.
    const panes = f.log.filter(([k]) => k === 'split' || k === 'tab').map(([, o]) => [path.basename(o.cwd), o.env ? JSON.parse(o.env[CONFIG]) : null]);
    assert.deepEqual(Object.fromEntries(panes), {
      c: null, a: { share: 'disabled', model: 'opencode/a' }, b: { share: 'disabled', model: 'opencode/b' }, d: null,
    });
    assert.ok(!warnings.some((w) => /opencode/.test(w)), warnings.join('\n'));
    for (const once of ['opencode --version', 'opencode models --standalone']) assert.equal(run.lines.filter((l) => l === once).length, 1, once);
  }
});

test('in the Herdr app the start gets what to merge, not the user\'s own value', async () => {
  const f = fakes();
  f.herdr.kind = 'app';
  f.herdr.here = async () => ({ space: 'sp1', tab: 'tb1' });
  await call(f, { specs: ['a=opencode:opencode/a', 'b=opencode'], run: opencodeRun('opencode v2.7.0'), env: { [CONFIG]: '{"key":"secret"}' } });
  assert.deepEqual(startsOf(f).map((o) => o.env), [{ [CONFIG]: { model: 'opencode/a' } }, null]);
});

test('an opencode whose version cannot be read starts like 1.x, with a warning', async () => {
  const f = fakes();
  const { warnings } = await call(f, { specs: ['a=opencode:opencode/a'], run: opencodeRun(null), env: {} });
  assert.deepEqual(startsOf(f)[0].args, ['--model', 'opencode/a']);
  assert.equal(warnings.filter((w) => /"opencode --version"/.test(w)).length, 1);
});

test('a model opencode 2.x does not offer is named before it starts with another one', async () => {
  const f = fakes();
  const { warnings } = await call(f, { specs: ['a=opencode:opencode/gone', 'b=opencode:opencode/b'], run: opencodeRun('opencode v2.7.0'), env: {} });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /^a: opencode does not offer opencode\/gone now/);
  // A list that cannot be read says nothing.
  const quiet = await call(fakes(), { specs: ['a=opencode:opencode/gone'], run: opencodeRun('opencode v2.7.0', { models: '' }), env: {} });
  assert.deepEqual(quiet.warnings, []);
});

test('a model that cannot be passed leaves opencode 2.x on its default, with a warning', async () => {
  const broken = fakes();
  const one = await call(broken, { specs: ['a=opencode:opencode/a'], run: opencodeRun('opencode v2.7.0'), env: { [CONFIG]: '{broken' } });
  assert.deepEqual(opened(broken), [null]);
  assert.match(one.warnings.join('\n'), /a: .*OPENCODE_CONFIG_CONTENT.*default model/);
  // An older herdr without --env: the pane opens without it.
  const old = fakes();
  const split = old.herdr.paneSplit;
  old.herdr.paneSplit = async (o) => { o.onNoEnv?.(); return split(o); };
  const two = await call(old, { specs: ['a=opencode:opencode/a'], run: opencodeRun('opencode v2.7.0'), env: {} });
  assert.match(two.warnings.join('\n'), /a: .*herdr.*default model/);
  assert.equal(two.workers[0].status, 'ready');
});

test('spawn recovers when a blocked start cleared to idle with no dialog (and clears pins)', async () => {
  const { AGY_READY } = await import('./fixtures/screens.js');
  const f = fakes();
  const told = [];
  let started = false;
  let lists = 0;
  f.herdr.agentStart = async () => { started = true; return { ok: false, pane: 't9', code: 'agent_not_ready', message: 'agy is waiting for an answer (permission)' }; };
  f.herdr.agentRead = async () => AGY_READY;
  f.herdr.answered = async (t) => { told.push(t); };
  f.herdr.agentList = async () => (!started ? [] : (++lists >= 2 ? [{ name: 'v3', agent_status: 'idle' }] : [{ name: 'v3', agent_status: 'blocked' }]));
  const { workers, warnings } = await call(f, { specs: ['v3=agy'], sleep: async () => {} });
  assert.equal(workers[0].status, 'ready');
  assert.equal(workers[0].error, null);
  assert.deepEqual(told, ['t9']);
  assert.deepEqual(warnings, []);
});

test('spawn recovers after watchTrust answered and the dialog is already gone', async () => {
  const { AGY_READY } = await import('./fixtures/screens.js');
  const f = fakes();
  const told = [];
  let started = false;
  let answered = false;
  f.herdr.agentRead = async () => (answered ? AGY_READY : 'Do you trust this folder?\n > Yes, I trust this folder\n   No, exit');
  f.herdr.agentKeys = async () => { answered = true; };
  f.herdr.agentStart = async () => {
    for (let i = 0; i < 50 && !answered; i++) await new Promise((r) => setImmediate(r));
    started = true;
    return { ok: false, pane: 't9', code: 'agent_not_ready', message: 'agy is waiting for an answer (permission)' };
  };
  f.herdr.answered = async (t) => { told.push(t); };
  f.herdr.agentList = async () => (started ? [{ name: 'v3', agent_status: 'idle' }] : []);
  const { workers } = await call(f, { specs: ['v3=agy'], sleep: async () => {} });
  assert.equal(workers[0].status, 'ready');
  assert.deepEqual(told, ['t9']);
});

test('spawn never treats an idle agent with a real dialog as ready, and skips recovery on agent_error', async () => {
  const f = fakes();
  let started1 = false;
  f.herdr.agentStart = async () => { started1 = true; return { ok: false, pane: 't9', code: 'agent_not_ready', message: 'agy is waiting for an answer (permission)' }; };
  f.herdr.agentRead = async () => 'Allow running rm -rf?\n ❯ 1. Yes\n   2. No';
  f.herdr.agentList = async () => (started1 ? [{ name: 'v3', agent_status: 'idle' }] : []);
  const r1 = await call(f, { specs: ['v3=agy'], sleep: async () => {} });
  assert.equal(r1.workers[0].status, 'not_ready');
  assert.match(r1.workers[0].error, /asks for permission/);

  const f2 = fakes();
  let started2 = false;
  f2.herdr.agentStart = async () => { started2 = true; return { ok: false, pane: 't9', code: 'agent_error', message: 'agy reported an error: bad model' }; };
  f2.herdr.agentRead = async () => 'some screen';
  f2.herdr.agentList = async () => (started2 ? [{ name: 'v3', agent_status: 'idle' }] : []);
  const r2 = await call(f2, { specs: ['v3=agy'], sleep: async () => {} });
  assert.equal(r2.workers[0].status, 'not_ready');
  assert.match(r2.workers[0].error, /agent_error/);
});

test('spawn passes --no-server to agy workers on both backends only when agy --help lists it', async () => {
  const helpCalls = [];
  const runWith = async (cmd, args) => {
    helpCalls.push([cmd, args]);
    return { code: 0, stdout: '  --model\n  --no-server  Run with an embedded language server\n', stderr: '' };
  };
  for (const useApp of [false, true]) {
    helpCalls.length = 0;
    const f = useApp ? appHerdr(fakes()) : fakes();
    await call(f, { specs: ['a1=agy', 'a2=agy:gemini-helium-high'], ...(useApp ? { pane: 't3' } : {}), run: runWith });
    const starts = f.log.filter(([k]) => k === 'start').map(([, o]) => o);
    assert.ok(starts[0].args.includes('--no-server'), `app=${useApp} a1`);
    assert.ok(starts[1].args.includes('--no-server'), `app=${useApp} a2`);
    assert.equal(helpCalls.filter(([c]) => c === 'agy').length, 1, `app=${useApp} calls agy --help once`);
  }
  const fOld = fakes();
  const runOld = async () => ({ code: 0, stdout: '  --model\n', stderr: '' });
  const { warnings } = await call(fOld, { specs: ['a1=agy'], run: runOld });
  assert.ok(!fOld.log.find(([k]) => k === 'start')[1].args.includes('--no-server'));
  assert.deepEqual(warnings, []);
});
