import { test } from 'node:test';
import assert from 'node:assert/strict';
import { indexModelsDev, lookupPrice } from '../src/knowledge.js';
import { runOps } from '../src/run-commands.js';
import { workerHandoff } from '../src/resume.js';
import { computeStats } from '../src/journal.js';

test('approved dispatch stays pending on interruption, and resume has the saved assignment', async () => {
  let run = { task: 't', workers: [{ name: 'w1' }] };
  let input;
  const ops = runOps({
    paths: { runs: '/runs' }, now: () => 10, mkdir() {},
    readFile: (file) => JSON.stringify(file.endsWith('t.json') ? run : input),
    writeFile: (_file, data) => { run = JSON.parse(data); },
  });
  const put = (value) => { input = value; return ops.checkpoint({ task: 't', file: 'input' }); };
  const proposal = { worker: 'w1', text: 'Change one thing' };
  const { id } = put({ proposals: [proposal] }).proposals[0];
  assert.equal(put({ proposals: [proposal] }).proposals.length, 1);
  const dispatch = (prompt) => ops.dispatch({ task: 't', name: 'w1', ids: id, text: 'Implement it', prompt });
  const crash = ({ beforeSend }) => { beforeSend(); throw new Error('interrupted'); };
  await assert.rejects(dispatch(crash), /approved proposal/);
  put({ decisions: [{ id, decision: 'approved' }] });
  ops.notePrompt({ task: 't', name: 'w1', text: 'Investigate', submitted: true });
  await assert.rejects(dispatch(crash), /interrupted/);
  const receipt = run.approvals.dispatches[0];
  assert.equal(receipt.status, 'pending');
  await assert.rejects(dispatch(crash), /reconcile/);
  put({ receipts: [{ id: receipt.id, status: 'unsubmitted' }] });
  await dispatch(({ beforeSend, afterSend }) => {
    beforeSend();
    afterSend(true);
    return { sent: 'w1' };
  });
  assert.equal(run.approvals.dispatches[1].status, 'submitted');
  assert.match(workerHandoff(run, 'w1'), /Investigate[\s\S]*Implement it[\s\S]*Handoff/);
  put({ decisions: [{ id, decision: 'rejected' }] });
  assert.doesNotMatch(workerHandoff(run, 'w1'), /Implement it/);
});

test('one provider cannot inherit another provider’s rate for a shared model ID', () => {
  const provider = (input) => ({ models: { model: { cost: { input, output: 1 } } } });
  const index = indexModelsDev({ a: provider(1), b: provider(4) });
  assert.equal(lookupPrice(index, 'a/model').costIn, 1);
  assert.equal(lookupPrice(index, 'model', 'b').costIn, 4);
  assert.equal(lookupPrice(index, 'c/model'), null);
  assert.equal(lookupPrice(index, 'model'), null);
});

test('routing stats keep resolved models and effort groups separate', () => {
  const entry = { category: 'feature', kind: 'claude', model: 'opus', resolvedModel: 'claude-opus-5', taskSize: 'small', proposed: 0 };
  const stats = computeStats([{ ...entry, effort: 'low' }, { ...entry, effort: 'high' }]);
  assert.deepEqual(stats.feature.map(({ model, n, uncertainty }) => ({ model, n, uncertainty })),
    Array.from({ length: 2 }, () => ({ model: 'claude-opus-5', n: 1, uncertainty: 'high' })));
});

test('diagnosis checks clean worker tips and ordered prefixes and reports the first failure', async () => {
  const { diagnoseRun } = await import('../src/diagnose.js');
  const worktrees = new Map();
  const inputs = [];
  const exec = async (program, args, { cwd } = {}) => {
    const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' });
    if (program !== 'git') {
      const commits = worktrees.get(cwd);
      inputs.push(commits);
      return commits.length === 3 ? { code: 1, stdout: '', stderr: 'integration check failed' } : ok();
    }
    const [, directory, operation, action, , tree, commit] = args;
    if (operation === 'rev-parse') {
      return ok(args.at(-1).replace('refs/heads/', '').replace('^{commit}', ''));
    }
    if (operation === 'worktree' && action === 'add') worktrees.set(tree, [commit]);
    if (operation === 'worktree' && action === 'remove') worktrees.delete(tree);
    if (operation === '-c') worktrees.get(directory).push(args.at(-1));
    return ok();
  };
  const result = await diagnoseRun({
    run: { repo: '/repo', base: 'base', workers: [{ name: 'one', branch: 'a' }, { name: 'two', branch: 'b' }] },
    command: ['check'], exec, config: { worktreeSetupTimeoutMs: 100 },
  });
  assert.deepEqual(inputs, [['base'], ['a'], ['b'], ['base', 'a'], ['base', 'a', 'b']]);
  assert.equal(result.firstFailure.step, 'prefix:two');
  assert.equal(worktrees.size, 0);
});
