import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkAgents, readRemembered } from '../src/inventory/remembered.js';
import { listLeaders } from '../src/ask.js';
import { runOps } from '../src/run-commands.js';

const NOW = Date.parse('2026-12-30T12:00:00Z');
const HOUR = 3600 * 1000;
const FILE = '/s/agents.json.brief';
const agy = { kind: 'agy', path: '/bin/agy', version: null, verified: true, status: 'ready', reason: null, models: [{ id: 'gemini-x', access: 'subscription' }], defaultModel: 'gemini-x' };
const pi = { kind: 'pi', path: '/bin/pi', version: null, verified: true, status: 'unavailable', reason: 'no models', models: [], defaultModel: null };
const TIMEOUT = { code: null, stdout: '', stderr: '', timedOut: true };

// answers: { kind: result of its check }; a kind that is not there is not installed.
function world(answers, files = {}) {
  const calls = [];
  const w = { now: NOW, files, calls };
  w.deps = {
    env: {}, homedir: '/h', paths: { agentsCache: '/s/agents.json', runs: '/runs' }, now: () => w.now,
    which: (k) => (k in answers ? `/bin/${k}` : null), exists: () => false, mkdir() {},
    readFile: (f) => {
      if (!(f in files)) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      return files[f];
    },
    readJson: (f) => { try { return JSON.parse(files[f]); } catch { return null; } },
    writeFile: (f, text) => { files[f] = text; },
    run: async (cmd, args, options) => { calls.push({ cmd, timeoutMs: options.timeoutMs }); return { code: 0, stdout: '', stderr: '', ...answers[cmd] }; },
  };
  w.saved = () => JSON.parse(files[FILE]);
  return w;
}
const kept = (...entries) => ({ [FILE]: JSON.stringify(entries) });

test('ready results are remembered for 24 h and unavailable ones for 1 h', () => {
  const at = (agent, age) => readRemembered(world({}, kept({ at: NOW - age, agent })).deps).length;
  assert.equal(at(agy, 24 * HOUR - 1), 1);
  assert.equal(at(agy, 24 * HOUR), 0);
  assert.equal(at(pi, HOUR - 1), 1);
  assert.equal(at(pi, HOUR), 0);
  assert.equal(at(agy, -1), 0, 'a time in the future says nothing');
});

test('a broken remembered file is ignored, entry by entry, and a file of an older foreman is read', () => {
  for (const text of ['', '{', 'null', '7', '{"at":1}', '"x"']) assert.deepEqual(readRemembered(world({}, { [FILE]: text }).deps), []);
  const bad = [
    null, 1, [], {}, { at: NOW }, { at: 'x', agent: agy }, { at: NOW, agent: null }, { at: NOW, agent: { ...agy, status: 'unknown' } },
    { at: NOW, agent: { ...agy, status: 'toString' } }, { at: NOW, agent: { ...agy, path: 3 } }, { at: NOW, agent: { ...agy, models: null } },
    { at: NOW, agent: { ...agy, models: [null] } }, { at: NOW, agent: { ...agy, models: [{ id: 5 }] } }, { at: NOW, agent: { ...agy, defaultModel: {} } },
    { at: NOW, agent: { ...agy, reason: {} } },
  ];
  const good = { at: NOW - 1000, agent: agy };
  assert.deepEqual(readRemembered(world({}, kept(...bad, good)).deps), [good]);
  const w = world({});
  w.deps.readJson = () => { throw new Error('locked'); };
  assert.deepEqual(readRemembered(w.deps), []);
  assert.deepEqual(readRemembered({ paths: {} }), []);
});

test('a slow agent keeps its remembered result, its first time and its place in the saved leader list', async () => {
  const w = world({ agy: TIMEOUT, pi: TIMEOUT }, kept({ at: NOW - 3 * HOUR, agent: agy }));
  const list = await checkAgents(w.deps, { versions: false, quick: true });
  assert.deepEqual(list.map((a) => [a.kind, a.status, a.stale]), [['pi', 'unknown', undefined], ['agy', 'ready', true]]);
  assert.deepEqual(w.saved(), [{ at: NOW - 3 * HOUR, agent: agy }], 'reused, not renewed');
  assert.deepEqual(JSON.parse(w.files['/s/agents.json']).agents, [{ kind: 'pi', status: 'unknown' }, { kind: 'agy', status: 'ready' }]);
  // After 24 h it is gone: the full wait, and an honest answer.
  w.now = NOW + 22 * HOUR;
  w.calls.length = 0;
  const [, later] = await checkAgents(w.deps, { versions: false, quick: true });
  assert.deepEqual([later.status, later.code], ['unknown', 'timeout']);
  assert.equal(w.calls.find((c) => c.cmd === 'agy').timeoutMs, 45000);
});

test('a live answer replaces what is remembered; agents that were not asked stay remembered', async () => {
  const w = world({ agy: { code: 1, stderr: 'sign in' } }, kept({ at: NOW - HOUR, agent: agy }, { at: NOW - 1000, agent: pi }));
  const [a] = await checkAgents(w.deps, { versions: false, quick: true });
  assert.equal(a.status, 'unavailable');
  assert.deepEqual(w.saved().map((e) => [e.agent.kind, e.agent.status, e.at]), [['pi', 'unavailable', NOW - 1000], ['agy', 'unavailable', NOW]]);
});

test('a result that cannot be saved is still an answer', async () => {
  const w = world({ agy: { stdout: 'gemini-x\n' } });
  w.deps.writeFile = () => { throw new Error('read-only'); };
  assert.equal((await checkAgents(w.deps, { versions: false }))[0].status, 'ready');
});

test('the task prompt waits 45 s, offers a slow agent that is remembered, and remembers for brief', async () => {
  const slow = world({ agy: TIMEOUT }, kept({ at: NOW - HOUR, agent: agy }));
  assert.deepEqual(await listLeaders(slow.deps, { leader: 'agy', excludeKinds: [] }), ['agy']);
  assert.equal(slow.calls[0].timeoutMs, 45000);
  const w = world({ agy: { stdout: 'gemini-x\n' } });
  await listLeaders(w.deps, { leader: 'claude', excludeKinds: [] });
  assert.equal(w.saved()[0].agent.kind, 'agy');
});

test('the profile of a new worker comes from the remembered result, without another check', async () => {
  const run = { task: 't', repo: '/r', workers: [{ name: 'w1', kind: 'agy', model: null }] };
  const go = async (files) => {
    const w = world({ agy: TIMEOUT }, { ...files });
    const read = w.deps.readFile;
    let saved = run;
    w.deps.readFile = (f) => (f.endsWith('t.json') ? JSON.stringify(saved) : read(f));
    w.deps.writeFile = (f, text) => { if (f.endsWith('t.json')) saved = JSON.parse(text); };
    await runOps(w.deps).noteSpawn({ task: 't', workers: run.workers, effort: null, config: { startTimeoutMs: 30000 } });
    return { worker: saved.workers[0], calls: w.calls };
  };
  const known = await go(kept({ at: NOW - 3 * HOUR, agent: agy }));
  assert.deepEqual([known.worker.access, known.worker.resolvedModel], ['subscription', 'gemini-x']);
  assert.deepEqual(known.calls, []);
  assert.equal((await go({})).calls.length, 1);
});
