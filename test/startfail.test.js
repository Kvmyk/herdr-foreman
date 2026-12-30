import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startFailureHint, recordStartResults, recentStartFailures, clearStartFailure, screenError, startArgsOf } from '../src/startfail.js';

test('an expired codex sign-in gets the "codex login" hint', () => {
  assert.match(startFailureHint('codex', 'Your access token could not be refreshed. Please log out and sign in again.'), /run "codex login"$/);
  assert.equal(startFailureHint('claude', 'Your access token could not be refreshed'), 'Your access token could not be refreshed');
  const files = {};
  recordStartResults({
    paths: { home: '/h', startFailures: '/h/f.json' }, readFile: (p) => files[p] ?? '{}', writeFile: (p, d) => { files[p] = d; }, now: () => 0,
    failed: [{ kind: 'codex', message: 'Your access token could not be refreshed' }],
  });
  assert.match(JSON.parse(files['/h/f.json']).codex.message, /codex login/);
});

function store(data) {
  const files = { '/h/f.json': JSON.stringify(data ?? {}) };
  const io = { paths: { home: '/h', startFailures: '/h/f.json' }, readFile: (p) => files[p], writeFile: (p, d) => { files[p] = d; }, now: () => 0 };
  return { io, saved: () => JSON.parse(files['/h/f.json']) };
}

test('a start failure counts only while the start arguments and the agent version are the same', async () => {
  const { io, saved } = store();
  recordStartResults({ ...io, failed: [{ kind: 'codex', message: 'boom', version: 'codex-cli 1' }] });
  const rec = saved().codex;
  assert.equal(rec.version, 'codex-cli 1');
  assert.ok(rec.args.some((a) => a.includes('<worktree>')));
  const kinds = async (data, version) => Object.keys(await recentStartFailures({ ...store(data).io, versionOf: async () => version }));
  assert.deepEqual(await kinds({ codex: rec }, 'codex-cli 1'), ['codex']);
  assert.deepEqual(await kinds({ codex: rec }, 'codex-cli 2'), []);
  // A version that cannot be read decides nothing.
  assert.deepEqual(await kinds({ codex: rec }, null), ['codex']);
  assert.deepEqual(await kinds({ codex: { ...rec, version: null } }, 'codex-cli 2'), ['codex']);
  assert.deepEqual(await kinds({ codex: { ...rec, args: [...startArgsOf('codex'), '--old'] } }, 'codex-cli 1'), []);
  // From before args and version were kept.
  assert.deepEqual(await kinds({ codex: { at: rec.at, message: 'boom' } }, 'codex-cli 1'), []);
});

test('the error line of a screen is found and kept short', () => {
  assert.equal(screenError('unknown terminal, using defaults\n  Error: bad field `x`\nmore'), 'Error: bad field `x`');
  assert.equal(screenError('hello\nYour access token could not be refreshed.'), 'Your access token could not be refreshed.');
  assert.equal(screenError('Welcome\n> '), null);
  assert.equal(screenError(undefined), null);
  assert.equal(screenError(`Error: ${'x'.repeat(500)}`).length, 300);
});

test('clearing a start failure removes that kind only', () => {
  const { io, saved } = store({ codex: { at: 'a' }, agy: { at: 'b' } });
  assert.deepEqual(clearStartFailure('codex', io), { kind: 'codex', cleared: true });
  assert.deepEqual(saved(), { agy: { at: 'b' } });
  assert.deepEqual(clearStartFailure('codex', io), { kind: 'codex', cleared: false });
  assert.throws(() => clearStartFailure('codx', io), { code: 'UNKNOWN_KIND' });
});

test('an error word on a line of its own gives the line below it', () => {
  // opencode 2.7.0 started with --model.
  assert.equal(screenError('  update    Upgrade OpenCode\n\nERROR\n  Unrecognized flag: --model in command opencode\n'), 'Unrecognized flag: --model in command opencode');
  assert.equal(screenError('Error:\n\nno such model'), 'no such model');
  assert.equal(screenError('starting\nERROR'), 'ERROR');
});

test('a start failure of opencode 1.x or with its start form is forgotten once opencode 2.x is installed', async () => {
  const { io, saved } = store();
  recordStartResults({ ...io, failed: [{ kind: 'opencode', message: 'boom', version: 'opencode v2.7.0' }] });
  const rec = saved().opencode;
  assert.ok(rec.args.includes('--standalone') && !rec.args.includes('--model'));
  const kinds = async (r, version) => Object.keys(await recentStartFailures({ ...store({ opencode: r }).io, versionOf: async () => version }));
  assert.deepEqual(await kinds(rec, 'opencode v2.7.0'), ['opencode']);
  assert.deepEqual(await kinds(rec, null), ['opencode']);
  assert.deepEqual(await kinds(rec, '1.19.6'), []);
  // Started with --model: by a foreman that did not know 2.x, or when the version could not be read.
  const old = startArgsOf('opencode');
  assert.ok(old.includes('--model'));
  assert.deepEqual(await kinds({ ...rec, args: old }, 'opencode v2.7.0'), []);
  assert.deepEqual(await kinds({ ...rec, args: old, version: null }, 'opencode v2.7.0'), []);
  assert.deepEqual(await kinds({ ...rec, args: old, version: null }, '1.19.6'), ['opencode']);
});
