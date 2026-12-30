import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkStartFlags, flagsOf, optionalArgs } from '../src/startflags.js';
import { appArgv } from '../src/inventory/kinds.js';
import { recordStartResults, recentStartFailures } from '../src/startfail.js';

test('flagsOf keeps flags, not their values', () => {
  assert.deepEqual(flagsOf(['--model', 'opus', '--tools', 'Bash,Read', '-m', 'x', '--model']), ['--model', '--tools', '-m']);
});

test('a flag missing from the agent help is named once per flag', async () => {
  const run = async () => ({ stdout: 'usage: codex [--model m]', stderr: '' });
  const warnings = await checkStartFlags({ run, byKind: new Map([['codex', ['--model', '--no-daemon']]]) });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /"codex --help" does not mention --no-daemon/);
});

test('an agent whose help cannot be read is skipped', async () => {
  const run = async () => { throw new Error('ENOENT'); };
  assert.deepEqual(await checkStartFlags({ run, byKind: new Map([['codex', ['--x']]]) }), []);
});

test('a help that timed out or printed nothing says nothing about flags', async () => {
  for (const res of [{ code: null, stdout: 'usage: codex', stderr: '', timedOut: true }, { code: 0, stdout: '', stderr: '' }, { code: 1, stdout: ' \n', stderr: '\n' }]) {
    const lines = [];
    const run = async (cmd, args) => { lines.push([cmd, ...args].join(' ')); return res; };
    const helpByKind = new Map();
    assert.deepEqual(await checkStartFlags({ run, byKind: new Map([['agy', ['--model']]]), helpByKind }), []);
    assert.deepEqual(await optionalArgs({ run, kind: 'agy', args: ['--model', 'x'], helpByKind }), []);
    assert.equal(lines.length, 1, 'not asked again');
  }
});

test('optional flags are passed when the help lists them and they are not there yet', async () => {
  const run = async () => ({ code: 0, stdout: '  --no-server  own server', stderr: '' });
  assert.deepEqual(await optionalArgs({ run, kind: 'agy', args: [] }), ['--no-server']);
  assert.deepEqual(await optionalArgs({ run, kind: 'agy', args: ['--no-server'] }), []);
  assert.deepEqual(await optionalArgs({ run: async () => { throw new Error('asked'); }, kind: 'claude', args: [] }), []);
  assert.deepEqual(await optionalArgs({ run: null, kind: 'agy', args: [] }), []);
});

test('codex starts without --no-daemon in the Herdr app', () => {
  assert.deepEqual(appArgv('codex'), ['codex']);
  assert.deepEqual(appArgv('codex', ['-m', 'gpt']), ['codex', '-m', 'gpt']);
});

test('start failures expire after a day', async () => {
  const files = {};
  const io = { paths: { home: '/h', startFailures: '/h/f.json' }, readFile: (f) => { if (!(f in files)) throw new Error('x'); return files[f]; }, writeFile: (f, d) => { files[f] = d; }, mkdir: () => {} };
  recordStartResults({ ...io, now: () => 0, failed: [{ kind: 'codex', message: 'boom' }] });
  assert.equal((await recentStartFailures({ ...io, now: () => 1000 })).codex.message, 'boom');
  assert.deepEqual(await recentStartFailures({ ...io, now: () => 25 * 3600 * 1000 }), {});
});
