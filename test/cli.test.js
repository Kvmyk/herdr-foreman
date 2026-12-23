import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { main, route, confirm } from '../src/cli.js';
import { fakeRun } from './helpers.js';
import { usageOf, START_USAGE } from '../src/cli-usage.js';
import { matchingSkills } from '../app/foreman/folder.js';

function harness(ops = {}, extra = {}) {
  let out = '';
  let err = '';
  const calls = [];
  const deps = {
    env: {},
    cwd: path.resolve('/code/shop'),
    paths: { runs: '/s/runs', journal: '/s/journal.jsonl', config: '/s/config.json', worktrees: '/s/wt', knowledgeCache: '/s/k', modelsDevCache: '/s/m', overrides: '/s/o' },
    readFile: (f) => {
      if (extra.files && f in extra.files) return extra.files[f];
      throw Object.assign(new Error('missing'), { code: 'ENOENT' });
    },
    appendFile: () => {},
    stdout: { write: (s) => { out += s; } },
    stderr: { write: (s) => { err += s; } },
    ops: {
      start: async (o) => { calls.push(['start', o.task]); return { ok: true, message: 'started' }; },
      inventory: async () => [{ kind: 'claude', status: 'ready', version: '2', models: [{ id: 'opus', access: 'subscription' }], defaultModel: null, reason: null }],
      ...ops,
    },
    ...extra.deps,
  };
  return { deps, calls, out: () => out, err: () => err };
}

test('quoted task with spaces starts', async () => {
  const h = harness();
  assert.equal(await main(['dodaj logowanie przez Google'], h.deps), 0);
  assert.deepEqual(h.calls, [['start', 'dodaj logowanie przez Google']]);
});

test('task starting with subcommand word starts', async () => {
  const h = harness();
  assert.equal(await main(['status', 'aplikacji', 'jest', 'zły'], h.deps), 0);
  assert.deepEqual(h.calls, [['start', 'status aplikacji jest zły']]);
});

test('status with flags is a subcommand', async () => {
  const h = harness({ status: async (o) => { h.calls.push(['status', o.task]); return []; } });
  assert.equal(await main(['status', '--task', 'fix-login', '--json'], h.deps), 0);
  assert.deepEqual(h.calls, [['status', 'fix-login']]);
});

test('misspelled flag on a subcommand is a usage error', async () => {
  const h = harness();
  assert.equal(await main(['status', '--tsk', 'x'], h.deps), 2);
  assert.equal(h.calls.length, 0);
  assert.match(h.err(), /status/);
});

test('double dash forces start', async () => {
  const h = harness();
  assert.equal(await main(['--', 'agents', 'are', 'slow'], h.deps), 0);
  assert.deepEqual(h.calls, [['start', 'agents are slow']]);
});

const setupResult = (o = {}) => ({
  quiet: false, changes: [], ok: true, node: { ok: true, version: '22.1.0' }, herdr: { ok: true, version: '0.9.5' },
  git: { version: '2.45', name: 'Ada', hasEmail: true }, plugin: 'enabled', key: { status: 'already', key: 'prefix+f', prefix: 'ctrl+b' },
  agents: [{ kind: 'claude', status: 'ready' }], leader: 'claude', ...o,
});

test('no args runs setup and says what to do next', async () => {
  const h = harness({ setup: async (o) => { h.calls.push(['setup', o.quiet]); return setupResult(); } });
  assert.equal(await main([], h.deps), 0);
  assert.deepEqual(h.calls, [['setup', false]]);
  assert.match(h.out(), /What to do next/);
});

test('setup returns 1 while something is missing; doctor is the same', async () => {
  const h = harness({ setup: async () => setupResult({ ok: false }) });
  assert.equal(await main(['doctor'], h.deps), 1);
  assert.match(h.out(), /Fix the lines marked/);
});

test('doctor --clear-start-failure clears one kind and runs no checks', async () => {
  const cleared = [];
  const h = harness({
    setup: async () => { throw new Error('must not run'); },
    clearStartFailure: (kind) => { cleared.push(kind); return { kind, cleared: true }; },
  });
  assert.equal(await main(['doctor', '--clear-start-failure', 'codex'], h.deps), 0);
  assert.deepEqual(cleared, ['codex']);
  assert.match(h.out(), /failed start of codex is forgotten/);
  assert.equal(await main(['doctor', '--clear-start-failure'], h.deps), 2);
});

test('quiet setup (install and startup hooks) never fails', async () => {
  const h = harness({ setup: async () => { throw new Error('boom'); } });
  assert.equal(await main(['setup', '--quiet'], h.deps), 0);
  assert.match(h.err(), /boom/);
  const off = harness({ setup: async () => { throw new Error('must not run'); } }, { deps: { env: { FOREMAN_NO_SETUP: '1' } } });
  assert.equal(await main(['setup', '--postinstall'], off.deps), 0);
});

test('a task first runs the quiet setup and reports what it changed', async () => {
  const h = harness({ ensureSetup: async () => setupResult({ quiet: true, changes: ['added the shortcut Ctrl+B, then F to herdr'] }) });
  assert.equal(await main(['fix the login'], h.deps), 0);
  assert.match(h.out(), /^foreman added the shortcut Ctrl\+B, then F to herdr\.\n/);
  assert.deepEqual(h.calls, [['start', 'fix the login']]);
});

test('setup is a task when followed by words', async () => {
  const h = harness();
  assert.equal(await main(['setup', 'the', 'database'], h.deps), 0);
  assert.deepEqual(h.calls, [['start', 'setup the database']]);
});

test('--help prints help', async () => {
  const h = harness();
  assert.equal(await main(['--help'], h.deps), 0);
  assert.match(h.out(), /foreman "<task>"/);
});

test('agents --json prints inventory', async () => {
  const h = harness();
  assert.equal(await main(['agents', '--json'], h.deps), 0);
  assert.equal(JSON.parse(h.out())[0].kind, 'claude');
});

test('agents --quick asks the inventory to skip versions', async () => {
  const seen = [];
  const h = harness({ inventory: async (o) => { seen.push(o); return []; } });
  assert.equal(await main(['agents', '--json', '--quick'], h.deps), 0);
  assert.equal(await main(['agents'], h.deps), 0);
  assert.deepEqual(seen, [{ versions: false }, { versions: true }]);
});

test('agents without --json prints a table', async () => {
  const h = harness();
  assert.equal(await main(['agents'], h.deps), 0);
  assert.match(h.out(), /claude\s+ready/);
});

test('knowledge validate exits 0 for the builtin file and 1 for invalid data', async () => {
  const builtin = readFileSync(new URL('../knowledge/agents.json', import.meta.url), 'utf8');
  const h = harness({}, { files: { 'knowledge/agents.json': builtin } });
  assert.equal(await main(['knowledge', 'validate', 'knowledge/agents.json', '--json'], h.deps), 0);
  assert.deepEqual(JSON.parse(h.out()), { file: 'knowledge/agents.json', ok: true, errors: [] });
  const bad = harness({}, { files: { '/k.json': JSON.stringify({ updated: 'x', families: [] }) } });
  bad.deps.stdout.isTTY = true;
  assert.equal(await main(['knowledge', 'validate', '/k.json'], bad.deps), 1);
  assert.match(bad.out(), /\/k\.json is invalid:\n {2}updated is not a YYYY-MM-DD date/);
  const missing = harness();
  assert.equal(await main(['knowledge', 'validate', '/none.json', '--json'], missing.deps), 1);
  assert.match(JSON.parse(missing.out()).errors[0], /cannot read \/none\.json/);
});

test('knowledge show, stale and refresh', async () => {
  const info = { source: 'cache', url: 'https://x/a.json', updated: '2026-12-01', builtinUpdated: '2026-11-07', harnesses: 6, families: 15, stale: [{ id: 'grok', updated: '2026-01-01' }], auto: [], warnings: [] };
  const seen = [];
  const ops = { knowledge: async (o) => { seen.push(o); return info; } };
  const h = harness(ops);
  h.deps.stdout.isTTY = true;
  assert.equal(await main(['knowledge', 'show'], h.deps), 0);
  assert.match(h.out(), /Knowledge.* from https:\/\/x\/a\.json \(cached today\), updated 2026-12-01/);
  assert.match(h.out(), /stale: grok/);
  const s = harness(ops);
  assert.equal(await main(['knowledge', 'stale', '--json'], s.deps), 0);
  assert.deepEqual(JSON.parse(s.out()), info.stale);
  const r = harness(ops);
  assert.equal(await main(['knowledge', 'refresh', '--json'], r.deps), 0);
  assert.deepEqual(seen.map((o) => o.force), [false, false, true]);
  const failed = harness({ knowledge: async () => ({ ...info, warnings: ['knowledge refresh failed: offline'] }) });
  assert.equal(await main(['knowledge', 'refresh', '--json'], failed.deps), 1);
  assert.equal(route(['knowledge', 'is', 'outdated']).kind, 'start');
});

test('journal add rejects invalid file with exit 2', async () => {
  const h = harness({}, { files: { '/tmp/j.json': JSON.stringify([{ task: 't', category: 'nope' }]) } });
  assert.equal(await main(['journal', 'add', '/tmp/j.json'], h.deps), 2);
  assert.match(h.err(), /invalid journal entry/);
});

test('failed start returns 1 with message', async () => {
  const h = harness({ start: async () => ({ ok: false, message: 'foreman needs a git repository' }) });
  assert.equal(await main(['fix it'], h.deps), 1);
  assert.match(h.err(), /git repository/);
});

test('cleanup without task lists leftovers', async () => {
  const h = harness({ leftovers: async () => [{ task: 'old-run', repo: '/r', worktrees: ['/w/a'], liveWorkers: ['w1'] }] });
  assert.equal(await main(['cleanup'], h.deps), 0);
  assert.match(h.out(), /old-run/);
  assert.match(h.out(), /foreman cleanup --all/);
});

test('cleanup --all cleans every leftover run', async () => {
  const h = harness({ cleanupAll: async (o) => { h.calls.push(['all', o.deleteBranch]); return [{ task: 'old-run', closedPanes: [], removedWorktrees: ['/w/a'], deletedBranches: [], errors: [] }]; } });
  assert.equal(await main(['cleanup', '--all'], h.deps), 0);
  assert.deepEqual(h.calls, [['all', false]]);
});

test('close-leader closes the calling pane', async () => {
  const h = harness({ closeLeader: async () => { h.calls.push(['close']); return { closed: 'w1:p9' }; } });
  assert.equal(await main(['close-leader'], h.deps), 0);
  assert.deepEqual(h.calls, [['close']]);
});

test('cleanup words still start a task', async () => {
  const h = harness();
  assert.equal(await main(['cleanup', 'the', 'old', 'code'], h.deps), 0);
  assert.deepEqual(h.calls, [['start', 'cleanup the old code']]);
});

test('wait prints compact json', async () => {
  const h = harness({ wait: async (o) => { h.calls.push(['wait', o.task, o.phase, o.only, o.timeoutMs]); return { result: 'done', elapsedS: 3, workers: { w1: 'done' } }; } });
  assert.equal(await main(['wait', '--task', 't', '--phase', 'investigate', '--only', 'w1', '--timeout', '1000'], h.deps), 0);
  assert.deepEqual(h.calls, [['wait', 't', 'investigate', ['w1'], 1000]]);
  assert.equal(h.out(), '{"result":"done","elapsedS":3,"workers":{"w1":"done"}}\n');
});

test('wait rejects an unknown phase', async () => {
  const h = harness({ wait: async () => ({}) });
  assert.equal(await main(['wait', '--task', 't', '--phase', 'later'], h.deps), 2);
});

test('spawn passes effort and full', async () => {
  const h = harness({ spawn: async (o) => { h.calls.push(['spawn', o.effort, o.full, o.specs, o.auto]); return { workers: [], warnings: [] }; } });
  assert.equal(await main(['spawn', '--task', 't', '--effort', 'low', '--full', 'w1=claude', '--json'], h.deps), 0);
  assert.deepEqual(h.calls, [['spawn', 'low', true, ['w1=claude'], false]]);
});

test('spawn --auto is passed through', async () => {
  const h = harness({ spawn: async (o) => { h.calls.push(['spawn', o.auto, o.branch]); return { workers: [], warnings: [] }; } });
  assert.equal(await main(['spawn', '--task', 't', '--auto', '--branch', 'feat/x', 'w1=claude', '--json'], h.deps), 0);
  assert.deepEqual(h.calls, [['spawn', true, 'feat/x']]);
});

test('spawn --include-uncommitted is passed through and mentioned when a snapshot was made', async () => {
  const h = harness({
    spawn: async (o) => { h.calls.push(['spawn', o.includeUncommitted]); return { workers: [], warnings: [], snapshot: 'snap111' }; },
  });
  assert.equal(await main(['spawn', '--task', 't', '--include-uncommitted', 'w1=claude', '--json'], h.deps), 0);
  assert.deepEqual(h.calls, [['spawn', true]]);
  assert.equal(JSON.parse(h.out()).snapshot, 'snap111');

  const h2 = harness({ spawn: async (o) => { h2.calls.push(['spawn', o.includeUncommitted]); return { workers: [], warnings: [], snapshot: 'snap111' }; } });
  await main(['spawn', '--task', 't', 'w1=claude'], h2.deps);
  assert.deepEqual(h2.calls, [['spawn', false]]);
  assert.match(h2.out(), /workers start from a copy that includes your uncommitted changes/);
});

test('land passes --title', async () => {
  const h = harness({ land: async (o) => { h.calls.push(['land', o.task, o.title]); return { ok: true, branch: 'feat/x' }; } });
  assert.equal(await main(['land', '--task', 't', '--title', 'add x', '--json'], h.deps), 0);
  assert.equal(await main(['land', '--task', 't', '--json'], h.deps), 0);
  assert.deepEqual(h.calls, [['land', 't', 'add x'], ['land', 't', null]]);
});

test('spawn without --branch is a usage error when foreman says so', async () => {
  const h = harness({ spawn: async () => { throw Object.assign(new Error('needs --branch'), { code: 'BRANCH_REQUIRED' }); } });
  assert.equal(await main(['spawn', '--task', 't', 'w1=claude'], h.deps), 2);
});

test('-f reads the task from a file', async () => {
  const h = harness({}, { deps: { readFile: (f) => (f === 'task.md' ? 'line one\nline two\n' : '') } });
  assert.equal(await main(['-f', 'task.md'], h.deps), 0);
  assert.deepEqual(h.calls, [['start', 'line one\nline two']]);
});

test('-f with a missing or empty file explains in plain words', async () => {
  const missing = harness({}, { deps: { readFile: () => { throw new Error('ENOENT'); } } });
  assert.equal(await main(['-f', 'x.md'], missing.deps), 2);
  assert.match(missing.err(), /could not read the file x\.md/);
  const empty = harness({}, { deps: { readFile: () => '  \n' } });
  assert.equal(await main(['--file', 'x.md'], empty.deps), 2);
  assert.match(empty.err(), /is empty/);
  assert.equal(route(['-f']).kind, 'usage');
});

test('a task piped in on stdin starts; a terminal still shows status', async () => {
  const piped = harness({}, { deps: { readStdin: async () => 'fix the thing\nplease\n' } });
  assert.equal(await main([], piped.deps), 0);
  assert.deepEqual(piped.calls, [['start', 'fix the thing\nplease']]);
  const tty = harness({ setup: async () => setupResult() }, { deps: { readStdin: async () => null } });
  assert.equal(await main([], tty.deps), 0);
  assert.deepEqual(tty.calls, []);
});

test('--backend before or after a task picks the backend; with a subcommand it is a usage error', async () => {
  assert.deepEqual(route(['--backend', 'app', 'fix', 'it']), { kind: 'start', task: 'fix it', backend: 'app' });
  assert.deepEqual(route(['fix it', '--backend', 'herdr']), { kind: 'start', task: 'fix it', backend: 'herdr' });
  assert.deepEqual(route(['--backend', 'app', '-f', 'task.md']), { kind: 'start', file: 'task.md', backend: 'app' });
  assert.equal(route(['--backend', 'app', 'status', '--task', 'x']).kind, 'usage');
  assert.equal(route(['--backend', 'tmux', 'fix']).kind, 'usage');
  const h = harness({ start: async (o) => { h.calls.push(['start', o.task, o.backend]); return { ok: true }; } });
  assert.equal(await main(['--backend', 'app', 'fix it'], h.deps), 0);
  assert.deepEqual(h.calls, [['start', 'fix it', 'app']]);
});

test('prompt, read and keys need --task, so task words still start a leader', async () => {
  assert.equal(route(['read', 'the', 'docs']).kind, 'start');
  assert.equal(route(['prompt', 'me', 'for', 'a', 'name']).kind, 'start');
  assert.deepEqual(route(['keys', '--task', 't', 'w1', 'down', 'enter']).positionals, ['w1', 'down', 'enter']);
});

test('prompt, read and keys reach the agent', async () => {
  const h = harness({
    prompt: async (o) => { h.calls.push(['prompt', o]); return { sent: o.name }; },
    read: async (o) => { h.calls.push(['read', o]); return 'screen'; },
    keys: async (o) => { h.calls.push(['keys', o]); return { sent: o.name, keys: o.keys }; },
  });
  assert.equal(await main(['prompt', '--task', 't', 'w1', 'do the thing'], h.deps), 0);
  assert.equal(await main(['read', '--task', 't', '--lines', '40', 'w1'], h.deps), 0);
  assert.equal(await main(['keys', '--task', 't', '--backend', 'app', 'w1', 'down', 'enter'], h.deps), 0);
  assert.deepEqual(h.calls, [
    ['prompt', { task: 't', backend: null, name: 'w1', text: 'do the thing' }],
    ['read', { task: 't', backend: null, name: 'w1', lines: 40 }],
    ['keys', { task: 't', backend: 'app', name: 'w1', keys: ['down', 'enter'] }],
  ]);
  assert.match(h.out(), /sent to w1\nscreen\npressed down enter in w1\n/);
  assert.equal(await main(['read', '--task', 't', '--lines', 'x', 'w1'], h.deps), 2);
});

test('prompt goes through the backend of the run; read and keys follow the terminal foreman runs in', async () => {
  const run = fakeRun([[/^hc send/, { stdout: '{"turn":1}' }], [/^hc keys/, { stdout: '{}' }], [/^hc read/, { stdout: 'app screen' }], [/^herdr agent read/, { stdout: 'herdr screen' }]]);
  const files = { [path.join('/s/runs', 'fix-login.json')]: JSON.stringify({ task: 'fix-login', backend: 'app', workers: [] }) };
  const h = harness({}, { files, deps: { run, which: () => null, exists: () => false, env: { HERDR_ENV: '1', HERDR_PANE_ID: 'w1:p1' }, sleep: async () => {} } });
  assert.equal(await main(['prompt', '--task', 'fix-login', 'w1', 'go'], h.deps), 0);
  assert.equal(await main(['read', '--task', 'other', 'w1'], h.deps), 0);
  assert.equal(await main(['keys', '--task', 'other', '--backend', 'app', 'w1', 'esc'], h.deps), 0);
  // After a message or keys the app backend looks once whether foreman pinned the terminal (hc get);
  // after a message it also asks hc whether the agent went busy, and reads the screen, at each look:
  // a screen without the prompt and without an empty input tells nothing, so every look is made.
  const looks = Array.from({ length: 4 }, () => [['hc', 'get'], ['hc', 'read']]).flat();
  assert.deepEqual(run.calls.map((c) => [c.cmd, ...c.args.slice(0, 1)]), [['hc', 'read'], ['hc', 'send'], ['hc', 'get'], ...looks, ['herdr', 'agent'], ['hc', 'keys'], ['hc', 'get']]);
});

test('close-leader in the Herdr app ends the calling hc terminal', async () => {
  const run = fakeRun([[/^hc kill/, { stdout: '{}' }], [/^hc rm/, { stdout: '{}' }]]);
  const h = harness({}, { deps: { run, which: () => null, exists: () => false, env: { HC_TERMINAL_ID: 't7' } } });
  assert.equal(await main(['close-leader'], h.deps), 0);
  assert.deepEqual(run.calls[0].args, ['kill', '--json', 't7']);
  const outside = harness({}, { deps: { run, which: () => null, exists: () => false, env: {} } });
  assert.equal(await main(['close-leader'], outside.deps), 2);
});

test('--version prints the package version', async () => {
  const h = harness();
  assert.equal(await main(['--version'], h.deps), 0);
  assert.match(h.out(), /^\d+\.\d+\.\d+/);
});

test('<command> --help prints that command usage only', async () => {
  const h = harness();
  assert.equal(await main(['spawn', '--help'], h.deps), 0);
  assert.match(h.out(), /^Usage: foreman spawn --task/);
  assert.equal(h.out().split('\n').length, 2);
});

test('a usage error shows the command usage line', async () => {
  const h = harness();
  assert.equal(await main(['status', '--tsk', 'x'], h.deps), 2);
  assert.match(h.err(), /Usage: foreman status --task <slug>/);
});

test('a near-miss subcommand followed by flags offers the right one; plain words still start', async () => {
  const h = harness();
  assert.equal(await main(['statu', '--task', 'x'], h.deps), 2);
  assert.match(h.err(), /Did you mean "foreman status"\?/);
  assert.deepEqual(h.calls, []);
  assert.equal(route(['statu', 'of', 'the', 'app']).kind, 'start');
  assert.equal(route(['fix', '--the', 'login']).kind, 'start');
});

test('spawn exits 1 when an agent exited at start, and says which pane was left open', async () => {
  const h = harness({
    spawn: async () => ({
      workers: [
        { name: 'w1', kind: 'codex', paneId: 'p9', status: 'not_ready', exited: true, error: 'agent_exited: codex exited (code 2)\nunexpected argument' },
        { name: 'w2', kind: 'agy', paneId: 'p10', status: 'ready', error: null },
      ],
      warnings: [],
    }),
  });
  assert.equal(await main(['spawn', '--task', 't', '--branch', 'feat/x', 'w1=codex', 'w2=agy'], h.deps), 1);
  assert.match(h.out(), /w1: failed to start: agent_exited: codex exited \(code 2\); pane p9 left open/);
  assert.match(h.out(), /WORKER\s+AGENT\s+PANE\s+STATUS/);
});

test('a worker waiting on a dialog is not a failed spawn', async () => {
  const h = harness({ spawn: async () => ({ workers: [{ name: 'w1', kind: 'agy', paneId: 'p9', status: 'not_ready', error: 'agent_not_ready: waiting' }], warnings: [] }) });
  assert.equal(await main(['spawn', '--task', 't', '--branch', 'feat/x', 'w1=agy'], h.deps), 0);
});

test('status shows state, time, files and lines; --json stays plain data', async () => {
  const list = [{ name: 'w1', state: 'working', ageS: 125, dirty: true, changedFiles: ['a', 'b'], added: 10, removed: 3, commitsAhead: 1, report: false, proposals: false, pushGuardArmed: false }];
  const h = harness({ status: async () => list });
  assert.equal(await main(['status', '--task', 't'], h.deps), 0);
  assert.match(h.out(), /w1\s+working\s+2m05s\s+changed\s+2\s+\+10 -3\s+1\s+-\s+MISSING/);
  const j = harness({ status: async () => list });
  await main(['status', '--task', 't', '--json'], j.deps);
  assert.deepEqual(JSON.parse(j.out()), list);
});

test('wait, brief and journal stats are readable on a terminal and JSON otherwise', async () => {
  const wait = { result: 'attention', elapsedS: 12, workers: { w1: { state: 'blocked', screen: 'Trust?', hint: 'agy asks to trust this folder; answer it with: foreman keys --task t w1 enter' }, w2: 'done' } };
  const tty = harness({ wait: async () => wait }, { deps: { stdout: { isTTY: true, write() {} } } });
  const lines = [];
  tty.deps.stdout.write = (s) => lines.push(s);
  await main(['wait', '--task', 't'], tty.deps);
  assert.match(lines.join(''), /attention after 12s/);
  assert.match(lines.join(''), /foreman keys --task t w1 enter/);
  const piped = harness({ wait: async () => wait });
  await main(['wait', '--task', 't'], piped.deps);
  assert.deepEqual(JSON.parse(piped.out()), wait);
  const json = harness({ wait: async () => wait }, { deps: { stdout: { isTTY: true, write() {} } } });
  let got = '';
  json.deps.stdout.write = (s) => { got += s; };
  await main(['wait', '--task', 't', '--json'], json.deps);
  assert.deepEqual(JSON.parse(got), wait);
});

test('config lists settings, and --json is data', async () => {
  const h = harness({}, { files: { '/s/config.json': '{"leader":"codex"}' } });
  assert.equal(await main(['config', '--json'], h.deps), 0);
  const out = JSON.parse(h.out());
  assert.equal(out.config.leader, 'codex');
  assert.deepEqual(out.changed, ['leader']);
});

test('watch needs --task and an interval above zero', async () => {
  const h = harness();
  assert.equal(route(['watch', '--interval', '3']).kind, 'usage');
  assert.equal(await main(['watch', '--task', 't', '--interval', '0'], h.deps), 2);
});

test('NO_COLOR keeps every output plain, FORCE_COLOR colors it', async () => {
  const bad = { workers: [{ name: 'w1', kind: 'codex', paneId: 'p9', status: 'not_ready', exited: true, error: 'agent_exited: x' }], warnings: [] };
  const plain = harness({ spawn: async () => bad }, { deps: { env: { NO_COLOR: '1', FORCE_COLOR: '1' } } });
  await main(['spawn', '--task', 't', '--branch', 'feat/x', 'w1=codex'], plain.deps);
  assert.doesNotMatch(plain.out(), /\x1b\[/);
  const colored = harness({ spawn: async () => bad }, { deps: { env: { FORCE_COLOR: '1' } } });
  await main(['spawn', '--task', 't', '--branch', 'feat/x', 'w1=codex'], colored.deps);
  assert.match(colored.out(), /\x1b\[31m/);
});

test('route: answers given in front of a task go to the leader', () => {
  assert.deepEqual(route(['--backend', 'app', '--auto-answer', '--include-uncommitted', '--', 'fix', 'it']),
    { kind: 'start', task: 'fix it', backend: 'app', prefs: { autoAnswer: true, includeUncommitted: true } });
  assert.deepEqual(route(['--auto-answer', 'fix it']), { kind: 'start', task: 'fix it', prefs: { autoAnswer: true } });
  assert.equal(route(['--auto-answer', 'status', '--task', 'x']).kind, 'usage');
  // spawn keeps its own --include-uncommitted
  assert.equal(route(['spawn', '--task', 'x', '--include-uncommitted', 'a=claude']).name, 'spawn');
});

test('--help lists every subcommand of the reference table, the shortcuts and examples', async () => {
  const { readFileSync } = await import('node:fs');
  const reference = readFileSync(new URL('../docs/reference.md', import.meta.url), 'utf8');
  const start = reference.indexOf('## Subcommands');
  assert.ok(start >= 0, 'docs/reference.md has a Subcommands section');
  const end = reference.indexOf('\n## ', start + 1);
  const table = reference.slice(start, end < 0 ? undefined : end);
  const names = [...new Set([...table.matchAll(/^\| `foreman ([a-z-]+)/gm)].map((m) => m[1]))];
  assert.ok(names.length >= 10);
  const h = harness();
  await main(['--help'], h.deps);
  const l = harness();
  assert.equal(await main(['help', 'leader'], l.deps), 0);
  for (const name of names) assert.match(`${h.out()}${l.out()}`, new RegExp(`^  ${name}( |$)`, 'm'), `${name} is missing from --help and help leader`);
  assert.match(h.out(), /Ctrl\+Shift\+Y/);
  assert.match(h.out(), /^Examples:/m);
  assert.match(h.out(), /--auto-answer/);
});

test('route: --leader and --base in front of a task; spawn takes --base too', () => {
  assert.deepEqual(route(['--backend', 'app', '--leader', 'codex', '--base', 'develop', '--', 'fix', 'it']),
    { kind: 'start', task: 'fix it', backend: 'app', prefs: { leader: 'codex', base: 'develop' } });
  assert.equal(route(['--leader']).kind, 'usage');
  assert.match(route(['--base']).message, /--base needs a value/);
  assert.equal(route(['--leader', 'codex', 'status', '--task', 'x']).kind, 'usage');
  const r = route(['spawn', '--task', 'x', '--branch', 'feat/x', '--base', 'develop', 'a=claude']);
  assert.deepEqual([r.kind, r.name, r.flags['--base']], ['command', 'spawn', 'develop']);
  assert.match(usageOf('spawn'), /--base <branch>/);
  assert.match(START_USAGE, /--leader <kind>/);
});

test('spawn --base reaches the operation; land names the branch it merged into', async () => {
  const h = harness({
    spawn: async (o) => { h.calls.push(['spawn', o.baseBranch]); return { workers: [], warnings: [] }; },
    land: async () => ({ ok: true, branch: 'feat/x', into: 'develop' }),
  }, { deps: { stdout: { isTTY: true, write: (s) => { h.text += s; } } } });
  h.text = '';
  await main(['spawn', '--task', 't', '--branch', 'feat/x', '--base', 'develop', 'w1=codex'], h.deps);
  assert.deepEqual(h.calls, [['spawn', 'develop']]);
  await main(['land', '--task', 't'], h.deps);
  assert.match(h.text, /merged feat\/x into develop/);
});

// ---- starting without a shortcut: foreman new, plain foreman, the launcher ----

test('route: new and launcher are commands on their own; followed by words they are a task', () => {
  assert.deepEqual(route(['new']), { kind: 'command', name: 'new', flags: {}, positionals: [] });
  assert.deepEqual(route(['new', 'login', 'page']), { kind: 'start', task: 'new login page' });
  assert.deepEqual(route(['new login page']), { kind: 'start', task: 'new login page' });
  assert.equal(route(['new', '--fast']).kind, 'usage');
  assert.equal(route(['launcher']).name, 'launcher');
  assert.deepEqual(route(['launcher', '--ensure']).flags, { '--ensure': true });
  assert.deepEqual(route(['launcher', 'is', 'slow']), { kind: 'start', task: 'launcher is slow' });
  assert.match(usageOf('new'), /^foreman new$/);
  assert.match(usageOf('launcher'), /--ensure/);
});

test('foreman new opens the task prompt, and a task that begins with "new" still starts', async () => {
  const h = harness({}, { deps: { ask: async (o) => { h.calls.push(['ask', typeof o.main, o.deps === h.deps]); return 0; } } });
  assert.equal(await main(['new'], h.deps), 0);
  assert.equal(await main(['new', 'login', 'page'], h.deps), 0);
  assert.deepEqual(h.calls, [['ask', 'function', true], ['start', 'new login page']]);
});

test('plain foreman on a terminal asks for the task once setup has run; before that, and in a pipe, it is setup', async () => {
  const seen = [];
  const go = (deps) => main([], harness({ setup: async () => { seen.push('setup'); return setupResult(); } }, {
    deps: { readStdin: async () => null, ask: async () => { seen.push('ask'); return 0; }, confirm: async () => null, ...deps },
  }).deps);
  const tty = { stdout: { isTTY: true, write() {} }, stdin: { isTTY: true } };
  assert.equal(await go({ ...tty, exists: () => true }), 0);
  assert.equal(await go({ ...tty, exists: () => false }), 0);
  assert.equal(await go({ stdin: { isTTY: true }, exists: () => true }), 0);
  assert.equal(await go({ stdout: { isTTY: true, write() {} }, stdin: { isTTY: false }, exists: () => true }), 0);
  assert.deepEqual(seen, ['ask', 'setup', 'setup', 'setup']);
});

test('launcher runs the launcher; --ensure says what it did and fails only when it could not start', async () => {
  const h = harness({ ensureLauncher: async () => ({ status: 'started', terminal: 't9' }) }, { deps: { launcher: async (o) => { h.calls.push(['launcher', typeof o.main]); return 0; } } });
  assert.equal(await main(['launcher'], h.deps), 0);
  assert.deepEqual(h.calls, [['launcher', 'function']]);
  assert.equal(await main(['launcher', '--ensure'], h.deps), 0);
  assert.match(h.out(), /foreman opened its launcher: a terminal named foreman \(t9\)/);
  const json = harness({ ensureLauncher: async () => ({ status: 'already', terminal: 't3' }) });
  assert.equal(await main(['launcher', '--ensure', '--json'], json.deps), 0);
  assert.deepEqual(JSON.parse(json.out()), { status: 'already', terminal: 't3' });
  const failed = harness({ ensureLauncher: async () => ({ status: 'failed', reason: 'boom' }) });
  assert.equal(await main(['launcher', '--ensure'], failed.deps), 1);
  assert.match(failed.out(), /The launcher could not start: boom/);
});

test('with "launcher" unset or false, a foreman start and launcher --ensure run nothing', async () => {
  for (const config of [null, '{}', '{"launcher":false}', '{"launcher":"true"}']) {
    const run = fakeRun([]);
    const h = harness({}, { files: config === null ? {} : { '/s/config.json': config }, deps: { run, which: () => '/bin/hc' } });
    assert.equal(await main(['fix the login'], h.deps), 0);
    assert.equal(h.out(), '');
    assert.equal(await main(['launcher', '--ensure'], h.deps), 0);
    assert.match(h.out(), /The launcher is off\. .*type: foreman launcher on\./);
    assert.deepEqual(run.calls, [], `config ${config}`);
  }
});

test('with "launcher": true a foreman start opens the launcher once, without a space', async () => {
  let live = [];
  const run = fakeRun([
    [/ server status --json$/, { stdout: '{}' }],
    [/ ls --json --label foreman\.launcher=1$/, () => ({ stdout: JSON.stringify({ terminals: live }) })],
    [/ run --json --bg /, () => { live = [{ address: 't9' }]; return { stdout: '{"address":"t9"}' }; }],
  ]);
  const h = harness({}, { files: { '/s/config.json': '{"launcher":true}' }, deps: { run, which: (n) => (n === 'hc' ? '/bin/hc' : null), homedir: '/h' } });
  assert.equal(await main(['fix the login'], h.deps), 0);
  assert.match(h.out(), /foreman opened its launcher/);
  assert.equal(await main(['fix the tests'], h.deps), 0);
  const starts = run.calls.filter((c) => c.args[0] === 'run');
  assert.equal(starts.length, 1);
  assert.deepEqual(starts[0].args.slice(0, 11), ['run', '--json', '--bg', '--no-parent', '--no-notify', '--name', 'foreman', '--label', 'foreman.launcher=1', '--cwd', '/h']);
  assert.equal(starts[0].args.at(-1), 'launcher');
  assert.ok(!starts[0].line.includes('herdr.space'));
});

test('wait hands notifyCommand from config.json to the wait, so the notification goes out', async () => {
  const runFile = path.join('/s/runs', 't.json');
  const record = JSON.stringify({ task: 't', backend: 'herdr', workers: [{ name: 'w1', kind: 'claude', reportDir: '/wt/w1/.foreman' }] });
  const go = async (config) => {
    const spawned = [];
    const h = harness({}, {
      files: { '/s/config.json': JSON.stringify(config), [runFile]: record },
      deps: {
        run: fakeRun([['herdr agent list', { stdout: JSON.stringify({ result: { agents: [] } }) }]]),
        now: () => 0, sleep: async () => {}, exists: () => false, writeFile() {}, mkdir() {},
        spawnImpl: (cmd, args) => { spawned.push([cmd, ...args]); return { on() {}, unref() {} }; },
      },
    });
    assert.equal(await main(['wait', '--task', 't'], h.deps), 0);
    assert.equal(JSON.parse(h.out()).result, 'attention');
    return spawned;
  };
  assert.deepEqual(await go({ notifyCommand: ['ntfy', 'publish', 'me', '{title}: {body}'] }), [['ntfy', 'publish', 'me', 'foreman: t: attention: w1 gone']]);
  assert.deepEqual(await go({}), []);
});

test('a watch that fails says why in one line, like every other command', async () => {
  const h = harness({ status: async () => { throw new Error('git rev-list failed in /wt/w1'); } }, { deps: { sleep: async () => {} } });
  assert.equal(await main(['watch', '--task', 't'], h.deps), 1);
  assert.equal(h.err(), 'git rev-list failed in /wt/w1\n');
});

// ---- the launcher as a choice: setup's question, foreman launcher on|off ----

// A person at a terminal (tty) or not, with config.json in a map.
function launcherChoice({ config = null, tty = true, answer = true, run = fakeRun([]) } = {}) {
  const files = config === null ? {} : { '/s/config.json': config };
  const asked = [];
  const h = harness({ setup: async () => setupResult() }, {
    files,
    deps: {
      run, which: (n) => (n === 'hc' ? '/bin/hc' : null), homedir: '/h',
      writeFile: (f, data) => { files[f] = data; },
      stdout: undefined,
      stdin: { isTTY: tty },
      confirm: async ({ question }) => { asked.push(question); return answer; },
    },
  });
  let out = '';
  h.deps.stdout = { isTTY: tty, write: (s) => { out += s; } };
  return { ...h, files, asked, out: () => out, saved: () => JSON.parse(files['/s/config.json']) };
}

test('route: launcher on and launcher off are commands; other words are still a task', () => {
  assert.deepEqual(route(['launcher', 'on']).positionals, ['on']);
  assert.deepEqual(route(['launcher', 'off', '--json']).flags, { '--json': true });
  assert.deepEqual(route(['launcher', 'on', 'the', 'phone']), { kind: 'start', task: 'launcher on the phone' });
});

test('setup at a terminal asks once about the phone launcher; yes saves true, keeps the other keys, and opens it', async () => {
  const live = [];
  const run = fakeRun([
    [/ server status --json$/, { stdout: '{}' }],
    [/ ls --json --label foreman\.launcher=1$/, () => ({ stdout: JSON.stringify({ terminals: live }) })],
    [/ run --json --bg /, () => { live.push({ address: 't9' }); return { stdout: '{"address":"t9"}' }; }],
  ]);
  const w = launcherChoice({ config: '{\n  "leader": "codex"\n}\n', run });
  assert.equal(await main(['setup'], w.deps), 0);
  assert.equal(w.asked.length, 1);
  assert.match(w.asked[0], /Herdr phone app.*\(y\/N\)/);
  assert.equal(w.files['/s/config.json'], '{\n  "leader": "codex",\n  "launcher": true\n}\n');
  assert.match(w.out(), /The launcher is on \(saved in \/s\/config\.json\)\. foreman opened its launcher: a terminal named foreman \(t9\)/);
  assert.equal(run.calls.filter((c) => c.args[0] === 'run').length, 1);
  // The key is there now: never asked again.
  assert.equal(await main(['setup'], w.deps), 0);
  assert.equal(w.asked.length, 1);
});

test('setup: no saves false and starts nothing; an unanswered question saves nothing', async () => {
  const no = launcherChoice({ answer: false });
  assert.equal(await main(['setup'], no.deps), 0);
  assert.deepEqual(no.saved(), { launcher: false });
  assert.match(no.out(), /The launcher is off \(saved in \/s\/config\.json\)\. To turn it on later, type: foreman launcher on/);
  assert.ok(!no.deps.run.calls.some((c) => c.args[0] === 'run'));
  const gone = launcherChoice({ answer: null });
  assert.equal(await main(['setup'], gone.deps), 0);
  assert.equal(gone.files['/s/config.json'], undefined);
});

test('setup never asks without a terminal, in quiet (plugin) runs, with --json, or once the key is there', async () => {
  const cases = [
    [launcherChoice({ tty: false }), ['setup']],
    [launcherChoice(), ['setup', '--quiet']],
    [launcherChoice(), ['setup', '--postinstall']],
    [launcherChoice(), ['setup', '--json']],
    [launcherChoice({ config: '{"launcher":false}' }), ['setup']],
    [launcherChoice({ config: '{"launcher":true}' }), ['doctor']],
    [launcherChoice({ config: '{ not json' }), ['setup']],
  ];
  for (const [w, argv] of cases) {
    await main(argv, w.deps);
    assert.deepEqual(w.asked, [], argv.join(' '));
  }
});

test('launcher on saves true and opens it; launcher off saves false and closes the one --ensure started', async () => {
  const live = [{ address: 't9', name: 'foreman' }];
  const run = fakeRun([
    [/ server status --json$/, { stdout: '{}' }],
    [/ ls --json --label foreman\.launcher=1$/, () => ({ stdout: JSON.stringify({ terminals: live }) })],
    [/ get --json t9$/, { stdout: JSON.stringify({ address: 't9', argv: ['/n/node', '/f/bin/foreman.js', 'launcher'] }) }],
    [/ kill --json t9$/, () => { live.length = 0; return { stdout: '{}' }; }],
    [/ rm --json t9$/, { stdout: '{}' }],
  ]);
  const w = launcherChoice({ config: '{"leader":"claude"}', run, tty: false });
  assert.equal(await main(['launcher', 'on', '--json'], w.deps), 0);
  assert.deepEqual(JSON.parse(w.out()), { launcher: true, status: 'already', terminal: 't9' });
  assert.deepEqual(w.saved(), { leader: 'claude', launcher: true });
  const off = launcherChoice({ config: w.files['/s/config.json'], run, tty: true });
  assert.equal(await main(['launcher', 'off'], off.deps), 0);
  assert.deepEqual(off.saved(), { leader: 'claude', launcher: false });
  assert.match(off.out(), /The launcher is off \(saved in \/s\/config\.json\)\. The launcher terminal t9 is closed\./);
  assert.ok(run.calls.some((c) => c.line === '/bin/hc kill --json t9'));
  assert.equal(await main(['launcher', 'on', '--ensure'], off.deps), 2);
});

test('foreman shell-hook [on|off]: a command on its own; the answer is printed, a failure exits 1', async () => {
  assert.deepEqual(route(['shell-hook']), { kind: 'command', name: 'shell-hook', flags: {}, positionals: [] });
  assert.deepEqual(route(['shell-hook', 'off', '--json']).positionals, ['off']);
  assert.deepEqual(route(['shell-hook', 'is', 'broken']), { kind: 'start', task: 'shell-hook is broken' });
  assert.match(usageOf('shell-hook'), /foreman shell-hook \[on\|off\]/);
  const asked = [];
  const result = { status: 'on', profiles: [{ shell: 'powershell.exe', file: 'C:\\p.ps1', status: 'added' }] };
  const failed = { status: 'failed', profiles: [{ shell: 'powershell.exe', status: 'failed', reason: 'nope' }] };
  const h = harness({ shellHook: async (on) => { asked.push(on); return on === false ? failed : result; } });
  assert.equal(await main(['shell-hook', 'on'], h.deps), 0);
  assert.match(h.out(), /powershell\.exe: C:\\p\.ps1: added/);
  assert.equal(await main(['shell-hook', 'off'], h.deps), 1);
  assert.equal(await main(['shell-hook'], h.deps), 0);
  assert.deepEqual(asked, [true, false, undefined]);
});

test('prompt uses the worker\'s kind from the run and says how to finish a prompt that was not submitted', async () => {
  const run = fakeRun([[/^hc send/, { stdout: '{"turn":1}' }], [/^hc get/, { stdout: '{"status":"idle"}' }], [/^hc keys/, { stdout: '{}' }], [/^hc read/, { stdout: '› [Pasted Content 900 chars]\n  100% context left' }]]);
  const files = { [path.join('/s/runs', 'fix-login.json')]: JSON.stringify({ task: 'fix-login', backend: 'app', workers: [{ name: 'w1', kind: 'codex' }] }) };
  const h = harness({}, { files, deps: { run, which: () => null, exists: () => false, env: {}, sleep: async () => {}, writeFile: () => {}, mkdir: () => {}, now: () => 1 } });
  assert.equal(await main(['prompt', '--task', 'fix-login', 'w1', 'go'], h.deps), 0);
  // codex: enter is pressed again until the tries run out.
  assert.equal(run.calls.filter((c) => c.args[0] === 'keys').length, 3);
  assert.match(h.out(), /sent to w1, not submitted: .*foreman keys --task fix-login w1 enter/);
});

test('prompt says when the screen could not confirm that the prompt went in', async () => {
  const run = fakeRun([[/^hc send/, { stdout: '{"turn":1,"started":null}' }], [/^hc get/, { stdout: '{"status":null}' }], [/^hc keys/, { stdout: '{}' }], [/^hc read/, { stdout: 'some output\n  100% context left' }]]);
  const files = { [path.join('/s/runs', 'fix-login.json')]: JSON.stringify({ task: 'fix-login', backend: 'app', workers: [{ name: 'w1', kind: 'codex' }] }) };
  const h = harness({}, { files, deps: { run, which: () => null, exists: () => false, env: {}, sleep: async () => {}, writeFile: () => {}, mkdir: () => {}, now: () => 1 } });
  assert.equal(await main(['prompt', '--task', 'fix-login', 'w1', 'go'], h.deps), 0);
  assert.equal(run.calls.filter((c) => c.args[0] === 'keys').length, 0);
  assert.match(h.out(), /sent to w1, not confirmed: the prompt may sit in w1's input; .*foreman keys --task fix-login w1 enter/);
});

test('prompt says when the text never reached the input, so pressing enter would not help', async () => {
  const run = fakeRun([[/^hc send/, { stdout: '{"turn":0,"started":null}' }], [/^hc get/, { stdout: '{"status":null,"turn":0}' }], [/^hc keys/, { stdout: '{}' }], [/^hc read/, { stdout: '┃  Ask anything... "Fix a TODO in the codebase"\n┃\n  tab agents  ctrl+p commands' }]]);
  const files = { [path.join('/s/runs', 'fix-login.json')]: JSON.stringify({ task: 'fix-login', backend: 'app', workers: [{ name: 'w1', kind: 'opencode' }] }) };
  const h = harness({}, { files, deps: { run, which: () => null, exists: () => false, env: {}, sleep: async () => {}, writeFile: () => {}, mkdir: () => {}, now: () => 1 } });
  assert.equal(await main(['prompt', '--task', 'fix-login', 'w1', 'go on with the task'], h.deps), 0);
  assert.equal(run.calls.filter((c) => c.args[0] === 'keys').length, 0);
  assert.match(h.out(), /sent to w1, not submitted: the prompt never showed in w1's input .*then send it again/);
});

test('--help is short and about the user; help leader lists the leader subcommands', async () => {
  const h = harness();
  await main(['--help'], h.deps);
  assert.ok(h.out().split('\n').length <= 45, 'the user help fits one screen');
  for (const name of ['new', 'setup', 'runs', 'watch', 'diff', 'resume', 'cleanup']) assert.match(h.out(), new RegExp(`^  ${name}( |$)`, 'm'));
  for (const name of ['spawn', 'keys', 'journal']) assert.doesNotMatch(h.out(), new RegExp(`^  ${name} `, 'm'));
  assert.match(h.out(), /foreman help leader/);
  const l = harness();
  await main(['help', 'leader'], l.deps);
  for (const name of ['spawn', 'wait', 'merge', 'land', 'prompt', 'read', 'keys', 'journal']) assert.match(l.out(), new RegExp(`^  ${name} `, 'm'));
  assert.equal(route(['help', 'me', 'fix', 'it']).kind, 'start');
});

test('a lone subcommand typo or a subcommand without --task does not start a leader', async () => {
  for (const argv of [['statsu'], ['status'], ['wait'], ['merge'], ['stauts']]) {
    const h = harness();
    assert.equal(await main(argv, h.deps), 2, argv.join(' '));
    assert.deepEqual(h.calls, []);
    assert.match(h.err(), /Usage: foreman /);
  }
  const t = harness();
  await main(['statsu'], t.deps);
  assert.match(t.err(), /Did you mean "foreman status"\?/);
  assert.match(t.err(), /foreman -- statsu/);
  const b = harness();
  await main(['status'], b.deps);
  assert.match(b.err(), /missing --task/);
  assert.match(b.err(), /foreman -- status/);
  assert.deepEqual(route(['--', 'status']), { kind: 'start', task: 'status' });
  assert.deepEqual(route(['refactor']), { kind: 'start', task: 'refactor' });
});

test('a task of one or two words at a terminal asks before a leader starts', async () => {
  const tty = { isTTY: true };
  const asked = [];
  const run = async (argv, answer) => {
    const h = harness({}, { deps: { stdin: tty, confirm: async (o) => { asked.push(o); return answer; } } });
    h.deps.stdout.isTTY = true;
    const code = await main(argv, h.deps);
    return { code, h };
  };
  const no = await run(['refactor'], false);
  assert.equal(no.code, 0);
  assert.deepEqual(no.h.calls, []);
  assert.match(no.h.out(), /Nothing started/);
  assert.match(asked[0].question, /Start a leader for "refactor"\? \[Y\/n\]/);
  assert.equal(asked[0].defaultYes, true);
  const yes = await run(['fix', 'tests'], true);
  assert.deepEqual(yes.h.calls, [['start', 'fix tests']]);
  asked.length = 0;
  const long = await run(['fix the login page'], false);
  assert.deepEqual(long.h.calls, [['start', 'fix the login page']]);
  const dashed = await run(['--', 'status'], false);
  assert.deepEqual(dashed.h.calls, [['start', 'status']]);
  assert.equal(asked.length, 0);
  const script = harness({}, { deps: { stdin: { isTTY: false }, confirm: async () => { throw new Error('asked'); } } });
  assert.equal(await main(['refactor'], script.deps), 0);
  assert.deepEqual(script.calls, [['start', 'refactor']]);
});

test('confirm with defaultYes takes an empty answer as yes and n as no', async () => {
  const { PassThrough } = await import('node:stream');
  const ask = async (text, defaultYes) => {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const p = confirm({ stdin, stdout, question: '? ', defaultYes });
    stdin.write(`${text}\n`);
    return p;
  };
  assert.equal(await ask('', true), true);
  assert.equal(await ask('n', true), false);
  assert.equal(await ask('', false), false);
  assert.equal(await ask('y', false), true);
});

test('an unknown --task names the closest run and foreman runs', async () => {
  const h = harness({}, { deps: { readdir: () => ['fix-login.json', 'add-dark-mode.json', 'notes.txt'] } });
  assert.equal(await main(['status', '--task', 'fix-logn'], h.deps), 2);
  assert.match(h.err(), /no foreman run named "fix-logn"\. Did you mean "fix-login"\? "foreman runs" lists your runs\./);
  const far = harness({}, { deps: { readdir: () => ['fix-login.json'] } });
  assert.equal(await main(['show', '--task', 'something-else'], far.deps), 2);
  assert.doesNotMatch(far.err(), /Did you mean/);
  assert.match(far.err(), /"foreman runs" lists your runs/);
});

test('--report-status: in a Herdr app terminal the start reports working, then done or error (OSC 7501)', async () => {
  const { statusSeq } = await import('../src/status.js');
  assert.deepEqual(route(['--backend', 'app', '--no-auto-answer', '--report-status', '--', 'fix', 'it']),
    { kind: 'start', task: 'fix it', backend: 'app', prefs: { autoAnswer: false, reportStatus: true } });
  const go = async (ops, { env = { HC_TERMINAL_ID: 't1' }, argv = ['--report-status', '--', 'fix', 'it'] } = {}) => {
    const seen = [];
    const h = harness({ start: async (o) => { seen.push(o); return { ok: true, slug: 'fix-it' }; }, ...ops }, { deps: { env } });
    h.deps.stdout.isTTY = true;
    const code = await main(argv, h.deps);
    return { code, h, seen };
  };
  const ok = await go();
  assert.equal(ok.code, 0);
  assert.ok(ok.h.out().startsWith(statusSeq({ state: 'working', msg: 'Starting the leader' })));
  assert.ok(ok.h.out().includes(statusSeq({ state: 'done', msg: 'The leader is working on fix-it' })));
  assert.deepEqual(ok.seen[0].prefs, {}, 'reportStatus is not passed on to the leader');
  const bad = await go({ start: async () => ({ ok: false, message: 'claude is not installed on this computer.\nmore' }) });
  assert.equal(bad.code, 1);
  assert.ok(bad.h.out().includes(statusSeq({ state: 'error', msg: 'claude is not installed on this computer.' })));
  const threw = await go({ start: async () => { throw new Error('herdr-core is not running'); } });
  assert.equal(threw.code, 1);
  assert.ok(threw.h.out().includes(statusSeq({ state: 'error', msg: 'herdr-core is not running' })));
  assert.ok(!(await go({}, { env: {} })).h.out().includes('7501'));
  assert.ok(!(await go({}, { argv: ['--', 'fix', 'it'] })).h.out().includes('7501'));
});

test('skills --json prints the list in the shared shape; empty is fine too', async () => {
  const skill = { name: 'review', kind: 'skill', agent: 'claude', scope: 'project', description: 'Review code', path: '/code/shop/.claude/skills/review/SKILL.md' };
  const seen = [];
  const h = harness({ skills: async (o) => { seen.push(o.cwd); return [skill]; } });
  assert.equal(await main(['skills', '--cwd', '/x', '--json'], h.deps), 0);
  assert.deepEqual(JSON.parse(h.out()), { skills: [skill] });
  assert.deepEqual(seen, ['/x']);
  const empty = harness({ skills: async () => [] });
  assert.equal(await main(['skills'], empty.deps), 0);
  assert.match(empty.out(), /No skills or commands found/);
  assert.equal(route(['skills', 'are', 'broken']).kind, 'start');
  assert.match(usageOf('skills'), /--cwd <dir>/);
});

test('skills reads the real folders of the project and the home folder', async () => {
  const repo = path.resolve('/code/shop');
  const file = path.join(repo, '.codex', 'prompts', 'plan.md');
  const codexHome = path.resolve('/custom/codex');
  const skill = path.join(codexHome, 'skills', 'review', 'SKILL.md');
  const dirs = { [path.dirname(file)]: ['plan.md'], [path.join(codexHome, 'skills')]: ['review'] };
  const h = harness({}, {
    files: { [file]: '---\ndescription: Plan the work\n---\n', [skill]: 'Review code' },
    deps: {
      env: { CODEX_HOME: codexHome },
      homedir: path.resolve('/home/k'),
      run: fakeRun([[/rev-parse --show-toplevel/, { stdout: `${repo}\n` }]]),
      readdir: (d) => dirs[d] ?? [],
      exists: (f) => f === skill,
    },
  });
  delete h.deps.ops.skills;
  assert.equal(await main(['skills', '--json'], h.deps), 0);
  const { skills } = JSON.parse(h.out());
  assert.deepEqual(skills, [
    { name: 'plan', kind: 'command', agent: 'codex', scope: 'project', description: 'Plan the work', path: file },
    { name: 'review', kind: 'skill', agent: 'codex', scope: 'user', description: 'Review code', path: skill },
  ]);
  assert.deepEqual(matchingSkills(skills, 'rev', 5), [skills[1]]);
});

test('skills --json exposes files for the additional agents through the picker contract', async () => {
  const repo = path.resolve('/code/shop');
  const fixtures = [
    ['.gemini/commands/git/review.toml', 'gemini', 'command', 'git:review'],
    ['.pi/prompts/review.md', 'pi', 'command', 'review'],
    ['.github/skills/review/SKILL.md', 'copilot', 'skill', 'review'],
    ['.hermes/skills/team/review/SKILL.md', 'hermes', 'skill', 'review'],
    ['.opencode/skills/review/SKILL.md', 'opencode', 'skill', 'review'],
  ];
  const files = {};
  const dirs = new Map();
  for (const [relative, agent] of fixtures) {
    const parts = relative.split('/');
    files[path.join(repo, ...parts)] = agent === 'gemini' ? 'prompt = "Review !{echo marker}"' : '# Review';
    for (const [i, part] of parts.entries()) {
      const dir = path.join(repo, ...parts.slice(0, i));
      if (!dirs.has(dir)) dirs.set(dir, new Set());
      dirs.get(dir).add(part);
    }
  }
  const h = harness({}, {
    files,
    deps: { readdir: (d) => [...(dirs.get(d) ?? [])], exists: (f) => Object.hasOwn(files, f) },
  });
  delete h.deps.ops.skills;
  assert.equal(await main(['skills', '--json', '--cwd', repo], h.deps), 0);
  const { skills } = JSON.parse(h.out());
  const byAgent = new Map(matchingSkills(skills, 'review', 5).map((s) => [s.agent, s]));
  for (const [relative, agent, kind, name] of fixtures) {
    assert.deepEqual(byAgent.get(agent), {
      name, kind, agent, scope: 'project', description: agent === 'gemini' ? 'Gemini CLI prompt template' : 'Review',
      path: path.join(repo, relative),
    });
  }
});
