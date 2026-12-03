import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { which, run } from '../src/run.js';

test('which finds .cmd shim via PATHEXT on win32', () => {
  const exists = (p) => p === 'C:\\npm\\opencode.CMD';
  const found = which('opencode', {
    platform: 'win32',
    env: { PATH: 'C:\\bin;C:\\npm', PATHEXT: '.EXE;.CMD' },
    exists,
  });
  assert.equal(found, 'C:\\npm\\opencode.CMD');
});

test('which uses the bare name on posix', () => {
  const found = which('claude', {
    platform: 'linux',
    env: { PATH: '/usr/bin:/home/k/.local/bin' },
    exists: (p) => p === '/home/k/.local/bin/claude',
  });
  assert.equal(found, '/home/k/.local/bin/claude');
});

test('which returns null when missing', () => {
  assert.equal(which('nope', { platform: 'linux', env: { PATH: '/usr/bin' }, exists: () => false }), null);
});

test('which finds an executable in PATH, ignoring case on Windows', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fm-which-'));
  const name = process.platform === 'win32' ? 'Tool.CMD' : 'tool';
  writeFileSync(join(dir, name), '', { mode: 0o755 });
  const env = { PATH: [join(dir, 'missing'), dir].join(process.platform === 'win32' ? ';' : ':'), PATHEXT: '.EXE;.CMD' };
  const found = which('tool', { env });
  assert.equal(found?.toLowerCase(), join(dir, process.platform === 'win32' ? 'tool.CMD' : 'tool').toLowerCase());
  assert.equal(which('nothing-here', { env }), null);
});

test('run captures stdout and exit code', async () => {
  const res = await run(process.execPath, ['-e', "console.log('hi'); process.exit(3)"]);
  assert.equal(res.code, 3);
  assert.equal(res.stdout.trim(), 'hi');
  assert.equal(res.timedOut, false);
});

test('run keeps the input open until the answers it waits for have come (a program that stops at the end of its input)', async () => {
  // Answers each line after a while, and stops at once when its input ends.
  const program = "process.stdin.on('data', (d) => setTimeout(() => process.stdout.write('got ' + d), 100)); process.stdin.on('end', () => process.exit(0));";
  const early = await run(process.execPath, ['-e', program], { input: 'one\n' });
  assert.equal(early.stdout, '');
  const res = await run(process.execPath, ['-e', program], { input: 'one\n', inputOpenUntil: (out) => out.includes('got one') });
  assert.equal(res.stdout, 'got one\n');
  assert.equal(res.code, 0);
});

test('run times out', async () => {
  const res = await run(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], { timeoutMs: 200 });
  assert.equal(res.timedOut, true);
  assert.equal(res.code, null);
});

test('which skips directories and nonexecutable files and sees replacements', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'foreman-path-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dirs = ['first', 'second', 'third'].map((name) => join(dir, name));
  dirs.forEach((folder) => mkdirSync(folder));
  const windows = process.platform === 'win32';
  const name = windows ? 'agent-test.CMD' : 'agent-test';
  const [first, second, third] = dirs.map((folder) => join(folder, name));
  mkdirSync(first);
  if (!windows) writeFileSync(second, '', { mode: 0o644 });
  writeFileSync(third, '', { mode: 0o755 });
  const options = { env: { PATH: dirs.join(delimiter), PATHEXT: '.CMD' } };
  assert.equal(which(name, { ...options, listings: new Map() }), third);
  rmSync(third);
  assert.equal(which(name, options), null);
  rmSync(first, { recursive: true });
  writeFileSync(first, '', { mode: 0o755 });
  assert.equal(which(name, { ...options, listings: new Map() }), first);
});

test('run kills a descendant that keeps stdout open after its parent exits', { skip: process.platform === 'win32', timeout: 10000 }, async () => {
  const program = `
    const { spawn } = require('node:child_process');
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 8000)'], {
      stdio: ['ignore', 'inherit', 'inherit'],
    });
    console.log(child.pid);
    child.unref();
  `;
  const before = Date.now();
  const res = await run(process.execPath, ['-e', program], { timeoutMs: 2000 });
  assert.match(res.stdout, /^\d+/);
  assert.equal(res.timedOut, true);
  assert.ok(Date.now() - before < 6500, 'descendant kept the pipes open');
});

test('run rejects a missing program with ENOENT', async () => {
  await assert.rejects(run('definitely-not-a-program-xyz'), (err) => err.code === 'ENOENT');
});

test('run rejects unsafe arg for cmd shim', { skip: process.platform !== 'win32' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'foreman-run-'));
  const shim = join(dir, 'x.cmd');
  writeFileSync(shim, '@echo %*\r\n');
  await assert.rejects(run(shim, ['a&b']), (err) => err.code === 'UNSAFE_ARG');
});

test('run passes simple args through a cmd shim', { skip: process.platform !== 'win32' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'foreman-run-'));
  const shim = join(dir, 'echoer.cmd');
  writeFileSync(shim, '@echo %1 %2\r\n');
  const res = await run(shim, ['auth', 'list']);
  assert.equal(res.code, 0);
  assert.equal(res.stdout.trim(), 'auth list');
});
