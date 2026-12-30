import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PROBES, HERDR_KINDS, autoArgsOf, trustArgsOf, startForm } from '../src/inventory/kinds.js';
import { inventory, saveAgents } from '../src/inventory/index.js';
import { fakeRun } from './helpers.js';

const home = '/home/k';
const ctx = (run, { files = {}, env = {} } = {}) => ({
  run,
  env,
  home,
  readJson: (p) => files[p] ?? null,
  exists: (p) => p in files,
});

test('herdr kinds list matches herdr 0.9.5', () => {
  assert.equal(HERDR_KINDS.length, 24);
  assert.ok(HERDR_KINDS.includes('agy') && HERDR_KINDS.includes('opencode'));
});

test('claude ready with subscription access', async () => {
  const run = fakeRun({ 'claude auth status': { stdout: JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'pro' }) } });
  const files = { [path.join(home, '.claude', 'settings.json')]: { model: 'opus' } };
  const r = await PROBES.claude.probe(ctx(run, { files }));
  assert.equal(r.status, 'ready');
  assert.deepEqual(r.models.map((m) => m.id), ['opus', 'sonnet', 'haiku']);
  assert.ok(r.models.every((m) => m.access === 'subscription'));
  assert.equal(r.defaultModel, 'opus');
});

test('claude logged out is unavailable', async () => {
  const run = fakeRun({ 'claude auth status': { code: 1, stdout: JSON.stringify({ loggedIn: false }) } });
  const r = await PROBES.claude.probe(ctx(run));
  assert.equal(r.status, 'unavailable');
  assert.match(r.reason, /claude auth login/);
});

test('agy lists models', async () => {
  const run = fakeRun({ 'agy models': { stdout: 'Claude Sonnet 4.6 (Thinking)\nClaude Opus 4.6 (Thinking)\nGPT-OSS 120B (Medium)\n' } });
  const files = { [path.join(home, '.gemini', 'antigravity-cli', 'settings.json')]: { model: 'Gemini 3.1 Pro (High)' } };
  const r = await PROBES.agy.probe(ctx(run, { files }));
  assert.equal(r.status, 'ready');
  assert.equal(r.models.length, 3);
  assert.equal(r.defaultModel, null);
  assert.match(r.reason, /Gemini 3\.1 Pro \(High\)" is not offered/);
});

test('agy 1.5 prints slug and name; default maps to slug', async () => {
  const out = 'Fetching available models...\ngemini-3.8-flash-high\tGemini 3.8 Flash (High)\nclaude-opus-4-6-thinking\tClaude Opus 4.6 (Thinking)\n';
  const run = fakeRun({ 'agy models': { stdout: out } });
  const files = { [path.join(home, '.gemini', 'antigravity-cli', 'settings.json')]: { model: 'Claude Opus 4.6 (Thinking)' } };
  const r = await PROBES.agy.probe(ctx(run, { files }));
  assert.deepEqual(r.models.map((m) => m.id), ['gemini-3.8-flash-high', 'claude-opus-4-6-thinking']);
  assert.equal(r.models[1].name, 'Claude Opus 4.6 (Thinking)');
  assert.equal(r.defaultModel, 'claude-opus-4-6-thinking');
});

test('agy without sign-in is unavailable', async () => {
  const run = fakeRun({ 'agy models': { code: 1, stderr: 'not signed in' } });
  const r = await PROBES.agy.probe(ctx(run));
  assert.equal(r.status, 'unavailable');
});

test('opencode classifies access by provider', async () => {
  const out = '\x1b[0mgithub-copilot/gpt-5.3-codex\nopencode/glm-5.3-flash-free\nollama/qwen2.5-coder:7b-instruct-q4_K_M\ngoogle/gemini-3.5-flash\n';
  const run = fakeRun({ 'opencode models': { stdout: out } });
  const files = {
    [path.join(home, '.local', 'state', 'opencode', 'model.json')]: { recent: [{ providerID: 'github-copilot', modelID: 'gpt-5.3-codex' }] },
  };
  const r = await PROBES.opencode.probe(ctx(run, { files }));
  assert.equal(r.status, 'ready');
  const access = Object.fromEntries(r.models.map((m) => [m.id, m.access]));
  assert.deepEqual(access, {
    'github-copilot/gpt-5.3-codex': 'subscription',
    'opencode/glm-5.3-flash-free': 'free',
    'ollama/qwen2.5-coder:7b-instruct-q4_K_M': 'local',
    'google/gemini-3.5-flash': 'api',
  });
  assert.equal(r.defaultModel, 'github-copilot/gpt-5.3-codex');
});

const oc2 = (over = {}) => ({
  'opencode --version': { stdout: 'opencode v2.7.0\n' },
  'opencode models --standalone': { stdout: 'opencode/big-pickle\nopencode/hy4-flash-free\n' },
  ...over,
});

test('opencode 2.x lists its models without starting its shared service', async () => {
  const run = fakeRun(oc2());
  const r = await PROBES.opencode.probe(ctx(run));
  assert.equal(r.status, 'ready');
  assert.deepEqual(r.models.map((m) => m.id), ['opencode/big-pickle', 'opencode/hy4-flash-free']);
  assert.equal(r.defaultModel, null);
  assert.ok(run.calls.every((c) => c.args[0] === '--version' || c.args.includes('--standalone')));
});

// A project two folders deep and a config home, on disk: opencode's config is read from its files.
function opencodeFiles(t, files, { git = true } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'foreman-oc-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const d of [git ? 'proj/.git' : 'proj', 'proj/sub']) mkdirSync(path.join(dir, d), { recursive: true });
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  }
  const recent = { [path.join(dir, 'state', 'opencode', 'model.json')]: { recent: [{ providerID: 'opencode', modelID: 'big-pickle' }] } };
  const env = { XDG_STATE_HOME: path.join(dir, 'state'), XDG_CONFIG_HOME: path.join(dir, 'config') };
  const defaultOf = async (version, more = {}) => {
    const two = version.startsWith('opencode v2');
    const run = fakeRun({ 'opencode --version': { stdout: `${version}\n` }, [two ? 'opencode models --standalone' : 'opencode models']: { stdout: 'opencode/big-pickle\nopencode/hy4-flash-free\n' } });
    const r = await PROBES.opencode.probe({ ...ctx(run, { files: recent, env: { ...env, ...more } }), cwd: path.join(dir, 'proj', 'sub') });
    // Nothing but the version and the list is started: a second slow start would hold up the check.
    assert.equal(run.calls.length, 2);
    return r.defaultModel;
  };
  return { dir, defaultOf };
}

test('opencode: the configured model is the default, before the last used one', async (t) => {
  const config = (m) => `{ // mine\n  "$schema": "https://opencode.ai/config.json", /* x */ "model": "p/${m}",\n}`;
  // Which file wins was read from "debug config" of 1.19.6 and 2.7.0; highest first.
  const top = { 1: ['confdir/opencode.json', 'proj/.opencode/opencode.json', 'proj/sub/.opencode/opencode.json'], 2: ['proj/sub/.opencode/opencode.json', 'proj/.opencode/opencode.json'] };
  const rest = ['proj/sub/opencode.json', 'proj/opencode.jsonc', 'proj/opencode.json', 'explicit.json'];
  const user = ['config/opencode/opencode.jsonc', 'config/opencode/opencode.json'];
  for (const [major, version] of [[1, '1.19.6'], [2, 'opencode v2.7.0']]) {
    const order = [...top[major], ...rest, ...(major === 2 ? ['confdir/opencode.json'] : user)];
    for (let i = 0; i < order.length; i++) {
      const { dir, defaultOf } = opencodeFiles(t, Object.fromEntries(order.slice(i).map((f, n) => [f, config(i + n)])));
      const env = { OPENCODE_CONFIG: path.join(dir, 'explicit.json'), OPENCODE_CONFIG_DIR: path.join(dir, 'confdir') };
      assert.equal(await defaultOf(version, env), `p/${i}`, `${version}: ${order[i]}`);
      if (!i) assert.equal(await defaultOf(version, { ...env, OPENCODE_CONFIG_CONTENT: '{"model":"p/env"}' }), 'p/env');
    }
    const plain = opencodeFiles(t, { 'config/opencode/opencode.json': config('user') });
    assert.equal(await plain.defaultOf(version), 'p/user');
  }
});

test('opencode: without a configured model that can be read, the last used one is the default', async (t) => {
  for (const text of ['{}', '{broken', '[]', 'null', '{"model":"{env:MY_MODEL}"}', '{"model":7}']) {
    assert.equal(await opencodeFiles(t, { 'proj/sub/opencode.json': text }).defaultOf('1.19.6'), 'opencode/big-pickle', text);
  }
  // Outside a repository a config further up is not the project's.
  assert.equal(await opencodeFiles(t, { 'proj/opencode.json': '{"model":"p/up"}' }, { git: false }).defaultOf('1.19.6'), 'opencode/big-pickle');
});

test('a version that does not answer neither fails the opencode check nor names it in the reason', async () => {
  const at = { which: () => '/bin/opencode', env: {}, readJson: () => null, exists: () => false, home, kinds: ['opencode'], versions: false };
  const asked = [];
  const run = (models) => async (cmd, args, options) => {
    asked.push([args[0], options.timeoutMs]);
    if (args[0] === '--version') return { code: null, stdout: '', stderr: '', timedOut: true };
    return models();
  };
  const [ok] = await inventory({ ...at, run: run(() => ({ code: 0, stdout: 'opencode/big-pickle\n', stderr: '', timedOut: false })) });
  assert.equal(ok.status, 'ready');
  assert.ok(asked[0][1] < asked[1][1], 'the version has a shorter limit than the check');
  const [bad] = await inventory({ ...at, run: run(() => { throw new Error('EACCES'); }) });
  assert.equal(bad.code, 'probe_error');
  assert.match(bad.reason, /EACCES/);
});

test('opencode 2.x takes its model from a variable, 1.x and an unknown version from --model', () => {
  for (const version of ['1.19.6', null, 'garbled']) {
    const form = startForm('opencode', version);
    assert.deepEqual(form.modelArgs('a/b'), ['--model', 'a/b']);
    assert.equal(form.modelEnv, undefined);
    assert.equal(form.startArgs, undefined);
  }
  for (const version of ['opencode v2.7.0', '2.0.1', 'opencode v10.1.0']) {
    const form = startForm('opencode', version);
    assert.deepEqual(form.modelArgs('a/b'), []);
    assert.deepEqual(form.modelEnv('a/b'), { OPENCODE_CONFIG_CONTENT: { model: 'a/b' } });
    assert.deepEqual(form.startArgs, ['--standalone']);
    assert.deepEqual(autoArgsOf(form), ['--auto']);
  }
  assert.equal(startForm('claude', 'opencode v2.7.0'), PROBES.claude);
  assert.equal(startForm('cursor'), undefined);
});

test('pi parses table', async () => {
  const out = 'provider  model               context  max-out  thinking  images\nlmstudio  openai/gpt-oss-20b  128K     16.4K    yes       no    \n';
  const run = fakeRun({ 'pi --list-models': { stdout: out } });
  const r = await PROBES.pi.probe(ctx(run));
  assert.equal(r.status, 'ready');
  assert.deepEqual(r.models, [{ id: 'lmstudio/openai/gpt-oss-20b', access: 'local' }]);
  assert.equal(r.defaultModel, 'lmstudio/openai/gpt-oss-20b');
});

test('pi with no models is unavailable', async () => {
  const run = fakeRun({ 'pi --list-models': { stdout: 'No models available.\n' } });
  const r = await PROBES.pi.probe(ctx(run));
  assert.equal(r.status, 'unavailable');
});

test('gemini oauth only is unavailable with migration reason', async () => {
  const files = { [path.join(home, '.gemini', 'oauth_creds.json')]: {} };
  const r = await PROBES.gemini.probe(ctx(fakeRun(), { files }));
  assert.equal(r.status, 'unavailable');
  assert.match(r.reason, /2026-06-18/);
});

test('gemini with api key is ready', async () => {
  const r = await PROBES.gemini.probe(ctx(fakeRun(), { env: { GEMINI_API_KEY: 'x' } }));
  assert.equal(r.status, 'ready');
});

test('model args per kind', () => {
  assert.deepEqual(PROBES.opencode.modelArgs('a/b'), ['--model', 'a/b']);
  assert.deepEqual(PROBES.codex.modelArgs('gpt-5.5'), ['-m', 'gpt-5.5']);
});

test('auto args: lists, or a function of the folders the agent must write', () => {
  assert.deepEqual(autoArgsOf(PROBES.opencode), ['--auto']);
  assert.deepEqual(autoArgsOf(PROBES.gemini), ['--approval-mode', 'yolo']);
  assert.deepEqual(autoArgsOf(PROBES.codex, { dirs: ['/r/.git', '/h'], platform: 'linux' }), ['--ask-for-approval', 'never', '--sandbox', 'workspace-write', '--add-dir', '/r/.git', '--add-dir', '/h']);
  assert.equal(autoArgsOf(PROBES.codex, { platform: 'linux' }).includes('danger-full-access'), false);
  // On Windows the workspace-write sandbox hangs every command, so auto mode drops the sandbox there.
  assert.deepEqual(autoArgsOf(PROBES.codex, { dirs: ['/r/.git'], platform: 'win32' }), ['--dangerously-bypass-approvals-and-sandbox']);
  assert.deepEqual(trustArgsOf(PROBES.codex, { worktree: '/w/a' }), ['-c', 'projects={"/w/a"={trust_level="trusted"}}']);
  // Dots and spaces in the path stay out of the -c key, which codex would split at the dots.
  const dotted = '/home/k/.herdr-foreman/my app.v2/a1';
  assert.deepEqual(trustArgsOf(PROBES.codex, { worktree: dotted }), ['-c', `projects={"${dotted}"={trust_level="trusted"}}`]);
  // A Windows path: each backslash is escaped once, for the TOML string.
  assert.deepEqual(trustArgsOf(PROBES.codex, { worktree: 'C:\\Users\\k\\.herdr-foreman\\a1' }),
    ['-c', String.raw`projects={"C:\\Users\\k\\.herdr-foreman\\a1"={trust_level="trusted"}}`]);
  assert.deepEqual(trustArgsOf(PROBES.pi, { worktree: '/w/a' }), ['--approve']);
  assert.deepEqual(trustArgsOf(PROBES.claude, { worktree: '/w/a' }), []);
  assert.deepEqual(trustArgsOf(PROBES.pi, {}), []);
  assert.equal(autoArgsOf({}), null);
  assert.equal(PROBES.codex.verified, false);
});

test('inventory skips kinds not on PATH and marks unknown kinds', async () => {
  const run = fakeRun([
    [/--version$/, { stdout: '1.0.0\n' }],
    ['claude auth status', { stdout: JSON.stringify({ loggedIn: true, authMethod: 'claude.ai' }) }],
  ]);
  const which = (k) => (k === 'claude' || k === 'kimi' ? `/bin/${k}` : null);
  const list = await inventory({ run, which, env: {}, home, readJson: () => null, exists: () => false });
  assert.deepEqual(list.map((a) => [a.kind, a.status]), [['claude', 'ready'], ['kimi', 'unknown']]);
  assert.equal(list[0].version, '1.0.0');
  assert.match(list[1].reason, /no probe/);
});

test('inventory without versions never runs --version', async () => {
  const calls = [];
  const run = async (cmd, args) => { calls.push(`${cmd} ${args.join(' ')}`); return { code: 0, stdout: JSON.stringify({ loggedIn: true, authMethod: 'claude.ai' }), stderr: '' }; };
  const [a] = await inventory({ run, which: (k) => (k === 'claude' ? '/bin/claude' : null), env: {}, home, readJson: () => null, exists: () => false, versions: false });
  assert.deepEqual([a.kind, a.status, a.version], ['claude', 'ready', null]);
  assert.deepEqual(calls, ['claude auth status']);
});

test('saveAgents keeps kind and status and never fails the list', () => {
  const written = {};
  const agents = [{ kind: 'claude', status: 'ready', version: '2', models: [{ id: 'opus' }] }, { kind: 'pi', status: 'unavailable', reason: 'x' }];
  assert.equal(saveAgents({ writeFile: (f, t) => { written[f] = t; }, file: '/h/agents.json' }, agents), agents);
  const kept = JSON.parse(written['/h/agents.json']);
  assert.deepEqual(kept.agents, [{ kind: 'claude', status: 'ready' }, { kind: 'pi', status: 'unavailable' }]);
  assert.ok(!Number.isNaN(Date.parse(kept.at)));
  assert.equal(saveAgents({ writeFile: () => { throw new Error('read-only'); }, file: '/h/agents.json' }, agents), agents);
});

test('inventory cancels slow probes, waits for subprocess cleanup and asks the version after that', async () => {
  let cleaned = false;
  const run = async (_cmd, args, { signal, timeoutMs }) => {
    if (args[0] === '--version') {
      assert.equal(cleaned, true, 'the version does not compete with the check');
      assert.equal(signal, undefined, 'and has a limit of its own');
      assert.equal(timeoutMs, 10000);
      return { stdout: '1\n' };
    }
    await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
    await new Promise((resolve) => setImmediate(resolve));
    cleaned = true;
    return { timedOut: true };
  };
  const list = await inventory({ run, which: (k) => (k === 'agy' ? '/bin/agy' : null), env: {}, home, readJson: () => null, exists: () => false, timeoutMs: 50 });
  assert.equal(list[0].status, 'unknown');
  assert.equal(list[0].code, 'timeout');
  assert.equal(list[0].reason, 'no answer to "agy models" within 0.05 s; the agent may be slow, not broken');
  assert.equal(list[0].version, '1');
  assert.equal(cleaned, true);
});

const AT = Date.parse('2026-12-30T12:00:00Z');
const HOUR = 3600 * 1000;
const agyReady = { kind: 'agy', path: '/bin/agy', version: null, verified: true, status: 'ready', reason: null, models: [{ id: 'gemini-x', access: 'subscription' }], defaultModel: null };
const ask = (run, over = {}) => inventory({
  run, which: (k) => (k === 'agy' ? '/bin/agy' : null), env: {}, home, readJson: () => null, exists: () => false, versions: false, now: () => AT, ...over,
});

test('each agent has its own deadline: long when nothing is remembered, short when something is', async () => {
  const run = fakeRun([['agy models', { stdout: 'm\n' }], ['pi --list-models', {}]]);
  await ask(run, { which: (k) => (['agy', 'pi'].includes(k) ? `/bin/${k}` : null), remembered: [{ at: AT - HOUR, agent: agyReady }], rememberedMs: 4000 });
  const [agy, pi] = ['agy', 'pi'].map((k) => run.calls.find((c) => c.cmd === k).opts);
  assert.equal(agy.timeoutMs, 4000);
  assert.equal(pi.timeoutMs, 45000);
  assert.notEqual(agy.signal, pi.signal);
  // The result of another copy of the program says nothing about this one.
  const moved = fakeRun([['agy models', { stdout: 'm\n' }]]);
  await ask(moved, { remembered: [{ at: AT - HOUR, agent: { ...agyReady, path: '/old/agy' } }], rememberedMs: 4000 });
  assert.equal(moved.calls[0].opts.timeoutMs, 45000);
});

test('a remembered result stands in for a live check that timed out, marked stale', async () => {
  const slow = fakeRun([['agy models', { code: null, timedOut: true }]]);
  const old = { ...agyReady, reason: 'configured model "x" is not offered any more' };
  const [a] = await ask(slow, { remembered: [{ at: AT - 3 * HOUR, agent: old }], rememberedMs: 4000 });
  assert.equal(a.status, 'ready');
  assert.deepEqual(a.models, agyReady.models);
  assert.equal(a.stale, true);
  assert.equal(a.checkedAt, '2026-12-30T09:00:00.000Z');
  assert.equal(a.reason, 'configured model "x" is not offered any more; live check timed out after 4 s, this result is from 3 h ago');
  assert.equal(old.stale, undefined, 'what is remembered stays as it was');
});

test('a remembered result never replaces a live answer or another error', async () => {
  const remembered = [{ at: AT - HOUR, agent: agyReady }];
  const [out] = await ask(fakeRun([['agy models', { code: 1, stderr: 'please sign in' }]]), { remembered });
  assert.deepEqual([out.status, out.stale], ['unavailable', undefined]);
  const [broken] = await ask(async () => { throw new Error('spawn EACCES'); }, { remembered });
  assert.deepEqual([broken.status, broken.code, broken.reason, broken.stale], ['unknown', 'probe_error', 'spawn EACCES', undefined]);
  const [other] = await ask(fakeRun(), { which: (k) => (k === 'kimi' ? '/bin/kimi' : null) });
  assert.equal(other.code, 'no_probe');
});

test('inventory honours exclude', async () => {
  const run = fakeRun([[/--version$/, { stdout: '1\n' }]]);
  const list = await inventory({ run, which: (k) => (k === 'kimi' ? '/bin/kimi' : null), env: {}, home, readJson: () => null, exists: () => false, exclude: ['kimi'] });
  assert.equal(list.length, 0);
});

test('lean and effort args per kind', () => {
  assert.ok(PROBES.claude.leanArgs.worker.includes('--strict-mcp-config'));
  assert.ok(PROBES.claude.leanArgs.leader.join(' ').includes('AskUserQuestion'));
  assert.ok(PROBES.claude.leanArgs.leader.join(' ').includes('WebFetch,WebSearch'));
  assert.ok(!PROBES.claude.leanArgs.worker.join(' ').includes('WebFetch'));
  assert.ok(!PROBES.claude.leanArgs.worker.join(' ').includes('AskUserQuestion'));
  // The user's skills stay available to lean leaders and workers.
  assert.ok(PROBES.claude.leanArgs.worker.at(-1).split(',').includes('Skill'));
  assert.ok(PROBES.claude.leanArgs.leader.at(-1).split(',').includes('Skill'));
  assert.deepEqual(PROBES.claude.effortArgs('low'), ['--effort', 'low']);
  assert.deepEqual(PROBES.agy.effortArgs('high'), ['--effort', 'high']);
  // codex's TUI has no effort flag; the value goes unquoted, a .cmd shim takes no double quotes.
  assert.deepEqual(PROBES.codex.effortArgs('low'), ['-c', 'model_reasoning_effort=low']);
  assert.deepEqual(PROBES.pi.effortArgs('max'), ['--thinking', 'max']);
  assert.equal(PROBES.opencode.effortArgs, undefined);
});

test('a remembered default that is no longer listed is dropped with a note', async () => {
  const run = fakeRun([[/--version$/, { stdout: '1\n' }], ['opencode models', { stdout: 'google/gemini-3.5-flash\n' }]]);
  const readJson = (p) => (p.endsWith('model.json') ? { recent: [{ providerID: 'github-copilot', modelID: 'gpt-5.3-codex' }] } : null);
  const [a] = await inventory({ run, which: (k) => (k === 'opencode' ? '/bin/opencode' : null), env: {}, home, readJson, exists: () => false });
  assert.equal(a.status, 'ready');
  assert.equal(a.defaultModel, null);
  assert.match(a.reason, /github-copilot\/gpt-5\.3-codex/);
});

test('codex is probed with the trust arguments, and a rejected one is not called a missing sign-in', async () => {
  const ok = { stdout: 'Logged in using ChatGPT' };
  const bad = { code: 1, stderr: 'Error: unknown configuration field `projects.*.x` for -c/--config.' };
  const good = fakeRun([[/^codex -c projects=.* login status$/, ok]]);
  assert.equal((await PROBES.codex.probe(ctx(good))).status, 'ready');
  assert.equal(good.calls.length, 1);
  assert.match(good.calls[0].args[1], /^projects=\{"[^"]*\/\.[^"]*"=\{trust_level="trusted"\}\}$/);

  const rejected = await PROBES.codex.probe(ctx(fakeRun([[/ -c /, bad], ['codex login status', ok]])));
  assert.equal(rejected.status, 'unavailable');
  assert.match(rejected.reason, /^codex rejects foreman's start arguments: Error: unknown configuration field/);

  const out = await PROBES.codex.probe(ctx(fakeRun([[/login status$/, { code: 1, stderr: 'Not logged in' }]])));
  assert.match(out.reason, /^not signed in; run "codex login" \(Not logged in\)/);

  // A .cmd shim takes no double quotes: the same value goes in single ones.
  const shim = fakeRun([[/"/, () => { throw Object.assign(new Error('argument not allowed'), { code: 'UNSAFE_ARG' }); }], [/ -c .* login status$/, ok]]);
  assert.equal((await PROBES.codex.probe(ctx(shim))).status, 'ready');
  assert.match(shim.calls[1].args[1], /^projects=\{'[^']+'=\{trust_level='trusted'\}\}$/);
});

test('codex whose token ran out long ago is unavailable although login status is fine', async () => {
  const jwt = (exp) => `h.${Buffer.from(JSON.stringify({ exp })).toString('base64url')}.s`;
  const run = fakeRun([[/^codex .*login status$/, { stdout: 'Logged in using ChatGPT' }]]);
  const file = path.join(home, '.codex', 'auth.json');
  const now = () => Date.parse('2026-11-09T00:00:00Z');
  const old = { [file]: { auth_mode: 'chatgpt', tokens: { access_token: jwt(1778783372) }, last_refresh: '2026-05-04T18:29:24Z' } };
  const r = await PROBES.codex.probe({ ...ctx(run, { files: old }), now });
  assert.equal(r.status, 'unavailable');
  assert.match(r.reason, /codex login/);
  const fresh = { [file]: { auth_mode: 'chatgpt', tokens: { access_token: jwt(1778783372) }, last_refresh: '2026-11-08T00:00:00Z' } };
  assert.equal((await PROBES.codex.probe({ ...ctx(run, { files: fresh }), now })).status, 'ready');
  assert.equal((await PROBES.codex.probe({ ...ctx(run), now })).status, 'ready');
});

async function codexIn(files) {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(path.join(tmpdir(), 'codex-home-'));
  try {
    mkdirSync(path.join(dir, '.codex'));
    for (const [name, text] of Object.entries(files)) writeFileSync(path.join(dir, '.codex', name), text);
    const run = fakeRun([[/^codex .*login status$/, { stdout: 'Logged in using ChatGPT' }]]);
    return await PROBES.codex.probe({ ...ctx(run), home: dir });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const cache = JSON.stringify({ models: [{ slug: 'gpt-6.2-sol' }, { slug: 'gpt-6.1-sol' }, { slug: 'gpt-5.6-sol' }] });

test('codex lists models from models_cache.json and takes the default from config.toml', async () => {
  const r = await codexIn({ 'models_cache.json': cache, 'config.toml': 'model = "gpt-6.1-sol"\n[projects.x]\nmodel = "other"\n' });
  assert.deepEqual(r.models.map((m) => m.id), ['gpt-6.2-sol', 'gpt-6.1-sol', 'gpt-5.6-sol']);
  assert.equal(r.defaultModel, 'gpt-6.1-sol');
  assert.equal(r.reason, null);
});

test('codex notes a configured model that is not in the cache', async () => {
  const r = await codexIn({ 'models_cache.json': cache, 'config.toml': 'model = "gpt-5.5"\n' });
  assert.equal(r.status, 'ready');
  assert.equal(r.defaultModel, 'gpt-5.5');
  assert.match(r.reason, /gpt-5\.5/);
});

test('codex tolerates a missing or garbled models cache', async () => {
  for (const files of [{}, { 'models_cache.json': '{not json', 'config.toml': 'model = "gpt-5.5"' }, { 'models_cache.json': '{"models":7}' }]) {
    const r = await codexIn(files);
    assert.equal(r.status, 'ready');
    assert.deepEqual(r.models, []);
    assert.equal(r.reason, null);
  }
});
