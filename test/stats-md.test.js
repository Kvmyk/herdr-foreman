import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatStatsMd } from '../src/summary.js';
import { main, route } from '../src/cli.js';
import { usageOf } from '../src/cli-usage.js';

const stats = {
  bugfix: [
    { kind: 'claude', model: 'opus', effort: 'high', taskSize: null, n: 6, approvalRate: 0.5, firstPassRate: 0.75, stuckRate: 0, trusted: true, uncertainty: 'lower' },
    { kind: 'codex', model: null, effort: null, taskSize: null, n: 2, approvalRate: null, firstPassRate: null, stuckRate: 0.5, trusted: false, uncertainty: 'high' },
  ],
};

test('the Markdown table keeps the uncertainty column and the sample counts', () => {
  const md = formatStatsMd(stats);
  assert.match(md, /^### bugfix/m);
  assert.match(md, /\| Agent \| Model \| Runs \| Approved \| First pass \| Stuck \| Uncertainty \|/);
  assert.match(md, /\| claude \| opus \/ high \| 6 \| 50% \| 75% \| 0% \| lower \|/);
  assert.match(md, /\| codex \| - \| 2 \| - \| - \| 50% \| high \(few samples\) \|/);
  assert.ok(md.endsWith('\n'));
});

test('no results gives one plain line; a pipe in a name cannot break a cell', () => {
  assert.match(formatStatsMd({}), /No results yet/);
  const md = formatStatsMd({ bugfix: [{ ...stats.bugfix[0], model: 'a|b' }] });
  assert.ok(md.includes('a\\|b'));
});

test('journal stats --md prints Markdown even when output is piped; it does not combine with add or --json', async () => {
  assert.equal(route(['journal', 'stats', '--md']).flags['--md'], true);
  assert.ok(usageOf('journal').includes('--md'));
  let out = '';
  let err = '';
  const entry = { task: 'secret task text', category: 'bugfix', kind: 'claude', model: 'opus', proposed: 2, approved: 1, rejected: 1, fixRounds: 0, testsPassed: true, reviewPassed: true, stuck: false };
  const deps = {
    env: {}, paths: { journal: '/j' }, readFile: () => `${JSON.stringify(entry)}\n`, stdout: { write: (s) => { out += s; } }, stderr: { write: (s) => { err += s; } },
  };
  assert.equal(await main(['journal', 'stats', '--md'], deps), 0);
  assert.match(out, /^### bugfix/m);
  assert.ok(!out.includes('secret task text'));
  out = '';
  assert.equal(await main(['journal', 'stats', '--md', '--json'], deps), 2);
  assert.equal(await main(['journal', 'add', 'x.json', '--md'], deps), 2);
  assert.equal(out, '');
});
