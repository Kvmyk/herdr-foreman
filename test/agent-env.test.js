import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mergeJsonEnv, wrapperArgv, WRAPPER } from '../src/agent-env.js';

const win = process.platform === 'win32';
const NAME = 'OPENCODE_CONFIG_CONTENT';

test('the patch is merged into the value the user already has', () => {
  assert.deepEqual(mergeJsonEnv({ A: { model: 'x/y' } }, {}), { env: { A: '{"model":"x/y"}' }, unreadable: [] });
  const had = mergeJsonEnv({ A: { model: 'x/y' } }, { A: '{"model":"o/l","permission":{"bash":"ask"}}', B: '1' });
  assert.deepEqual(JSON.parse(had.env.A), { model: 'x/y', permission: { bash: 'ask' } });
  assert.deepEqual(Object.keys(had.env), ['A']);
  for (const bad of ['{"a":1,} // x', '[1]', 'null', '"s"']) {
    assert.deepEqual(mergeJsonEnv({ A: { model: 'x/y' } }, { A: bad }), { env: {}, unreadable: ['A'] });
  }
});

test('the wrapper file is in the package', () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const { files } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.ok(files.includes(path.relative(root, WRAPPER).split(path.sep)[0]));
  assert.ok(readFileSync(WRAPPER, 'utf8').startsWith('#!/usr/bin/env node'));
});

// A program named "agent" in a folder of its own: a .cmd shim like npm's on Windows.
function agent(t, code) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'foreman agent-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  const js = path.join(dir, 'agent.js');
  writeFileSync(js, code);
  if (win) writeFileSync(path.join(dir, 'agent.cmd'), `@"${process.execPath}" "%~dp0agent.js" %*\r\n`);
  else {
    writeFileSync(path.join(dir, 'agent'), `#!/bin/sh\nexec "${process.execPath}" "${js}" "$@"\n`);
    chmodSync(path.join(dir, 'agent'), 0o755);
  }
  const key = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  return { ...process.env, [key]: `${dir}${path.delimiter}${process.env[key]}` };
}

test('the wrapper starts the agent (a .cmd shim on Windows) with the merged variable and gives its exit code', (t) => {
  const env = agent(t, `console.log(JSON.stringify({ args: process.argv.slice(2), value: process.env.${NAME} })); process.exitCode = 7;`);
  const [node, ...args] = wrapperArgv({ [NAME]: { model: 'x/y' } }, ['agent', '--standalone', 'two words']);
  assert.equal(node, process.execPath);
  const res = spawnSync(node, args, { env: { ...env, [NAME]: '{"share":"disabled"}' }, encoding: 'utf8' });
  assert.equal(res.status, 7, res.stderr);
  const out = JSON.parse(res.stdout);
  assert.deepEqual(out.args, ['--standalone', 'two words']);
  assert.deepEqual(JSON.parse(out.value), { share: 'disabled', model: 'x/y' });
});

test('the wrapper leaves a value it cannot read alone, and says so', (t) => {
  const env = agent(t, `console.log(process.env.${NAME});`);
  const [node, ...args] = wrapperArgv({ [NAME]: { model: 'x/y' } }, ['agent']);
  const res = spawnSync(node, args, { env: { ...env, [NAME]: '{broken' }, encoding: 'utf8' });
  assert.equal(res.status, 0);
  assert.equal(res.stdout.trim(), '{broken');
  assert.match(res.stderr, /OPENCODE_CONFIG_CONTENT/);
});

test('the wrapper refuses arguments a .cmd shim would run as commands, and names a missing program', (t) => {
  const env = agent(t, 'console.log("ran");');
  const start = (argv) => {
    const [node, ...args] = wrapperArgv({}, argv);
    return spawnSync(node, args, { env, encoding: 'utf8' });
  };
  if (win) {
    const res = start(['agent', 'a&echo hacked']);
    assert.equal(res.status, 1);
    assert.equal(res.stdout, '');
    assert.match(res.stderr, /argument not allowed/);
  }
  const gone = start(['no-such-agent-here']);
  assert.equal(gone.status, 127);
  assert.match(gone.stderr, /program not found: no-such-agent-here/);
});

test('a signal to the wrapper reaches the agent, and the wrapper ends the way the agent did', { skip: win }, async (t) => {
  const wait = (child) => new Promise((resolve) => child.on('close', (code, signal) => resolve({ code, signal })));
  const start = (code) => {
    const [node, ...args] = wrapperArgv({}, ['agent']);
    return spawn(node, args, { env: agent(t, code), stdio: ['ignore', 'pipe', 'inherit'] });
  };
  const handled = start('process.on("SIGTERM", () => process.exit(5)); setInterval(() => {}, 1000); console.log("up");');
  handled.stdout.once('data', () => handled.kill('SIGTERM'));
  assert.deepEqual(await wait(handled), { code: 5, signal: null });
  const killed = start('setInterval(() => {}, 1000); console.log("up");');
  killed.stdout.once('data', () => killed.kill('SIGTERM'));
  assert.deepEqual(await wait(killed), { code: null, signal: 'SIGTERM' });
});
