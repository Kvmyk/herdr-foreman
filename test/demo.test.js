import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { runDemo, demoSteps } from '../src/demo.js';
import { createUi } from '../src/ui.js';
import { main, route } from '../src/cli.js';
import { usageOf } from '../src/cli-usage.js';

function sink({ isTTY = false, columns } = {}) {
  let out = '';
  return { isTTY, columns, write: (s) => { out += s; }, text: () => out };
}

test('demo plays the whole run and says simulation at the start and the end', async () => {
  const stdout = sink();
  assert.equal(await runDemo({ stdout, env: {}, fast: true }), 0);
  const lines = stdout.text().trimEnd().split('\n');
  assert.match(lines[0], /simulation/);
  assert.match(lines.slice(-12).join('\n'), /simulation/);
  const text = stdout.text();
  for (const word of ['Brief', 'Plan', 'Workers', 'Proposals', 'Which items should be done', 'yes', 'Merge', 'herdr plugin install Kvmyk/herdr-foreman']) {
    assert.ok(text.includes(word), word);
  }
  assert.match(text, /^\d\. \[/m);
});

test('without a terminal there are no delays, colors, carriage returns or cursor codes', async () => {
  const stdout = sink();
  let slept = 0;
  await runDemo({ stdout, env: { FORCE_COLOR: '1' }, sleep: async () => { slept++; } });
  assert.equal(slept, 0);
  // FORCE_COLOR may add colors, but never cursor movement or \r.
  assert.doesNotMatch(stdout.text(), /\r|\x1b\[[0-9;]*[A-HJKfsu]/);
  const plain = sink();
  await runDemo({ stdout: plain, env: { NO_COLOR: '1' } });
  assert.doesNotMatch(plain.text(), /\x1b/);
});

test('NO_COLOR turns colors off on a terminal', async () => {
  const stdout = sink({ isTTY: true });
  await runDemo({ stdout, env: { NO_COLOR: '1' }, sleep: async () => {} });
  assert.doesNotMatch(stdout.text(), /\x1b/);
});

test('on a terminal it pauses, and --fast does not', async () => {
  const slow = [];
  await runDemo({ stdout: sink({ isTTY: true }), env: {}, sleep: async (ms) => { slow.push(ms); } });
  assert.ok(slow.reduce((a, b) => a + b, 0) >= 20000 && slow.reduce((a, b) => a + b, 0) <= 40000, `total ${slow.reduce((a, b) => a + b, 0)} ms`);
  const fast = [];
  await runDemo({ stdout: sink({ isTTY: true }), env: {}, fast: true, sleep: async (ms) => { fast.push(ms); } });
  assert.equal(fast.length, 0);
});

test('typed text appears one character at a time on a terminal', async () => {
  const writes = [];
  const stdout = { isTTY: true, write: (s) => writes.push(s) };
  await runDemo({ stdout, env: { NO_COLOR: '1' }, sleep: async () => {} });
  assert.ok(writes.includes('f') && writes.includes('o'));
});

test('no line is wider than a narrow terminal', () => {
  for (const columns of [40, 59]) {
    const ui = createUi({ env: { NO_COLOR: '1' }, stream: { isTTY: true, columns } });
    for (const step of demoSteps(ui)) assert.ok(step.text.length <= columns, `${columns}: ${step.text}`);
  }
});

test('Ctrl+C stops it cleanly with code 130 and removes its listener', async () => {
  const signals = new EventEmitter();
  const stdout = sink({ isTTY: true });
  const done = runDemo({ stdout, env: { NO_COLOR: '1' }, signals, sleep: (ms) => new Promise((r) => setTimeout(r, ms)) });
  setTimeout(() => signals.emit('SIGINT'), 20);
  assert.equal(await done, 130);
  assert.match(stdout.text(), /simulation stopped/);
  assert.equal(signals.listenerCount('SIGINT'), 0);
});

test('foreman demo is a subcommand that needs nothing from the machine', async () => {
  assert.equal(route(['demo']).name, 'demo');
  assert.equal(route(['demo', '--fast']).flags['--fast'], true);
  assert.ok(usageOf('demo').includes('--fast'));
  // a task that starts with the word is still a task
  assert.equal(route(['demo', 'of', 'the', 'new', 'page']).kind, 'start');
  const stdout = sink();
  const stderr = sink();
  const boom = () => { throw new Error('demo must not touch the machine'); };
  const deps = { env: {}, stdout, stderr, run: boom, which: boom, readFile: boom, writeFile: boom, appendFile: boom, exists: boom, paths: {}, cwd: '/nowhere' };
  assert.equal(await main(['demo', '--fast'], deps), 0);
  assert.equal(stderr.text(), '');
  assert.match(stdout.text(), /simulation/);
});
