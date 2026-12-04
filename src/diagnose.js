import { mkdtempSync, rmdirSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fail } from './errors.js';

export async function diagnoseRun({ run, command, exec, config }) {
  if (!Array.isArray(command) || !command[0] || command.some((arg) => typeof arg !== 'string')) {
    throw fail('USAGE', '--argv needs a JSON array with a program and optional arguments');
  }
  const git = (cwd, args) => exec('git', ['-C', cwd, ...args], { timeoutMs: 120000 });
  const required = async (cwd, args) => {
    const result = await git(cwd, args);
    if (result.code !== 0) throw fail('DIAGNOSE_GIT', result.stderr.trim() || 'diagnostic git command failed');
    return result.stdout.trim();
  };
  const base = await required(run.repo, ['rev-parse', '--verify', run.base + '^{commit}']);
  const workers = [];
  for (const w of run.workers) {
    const commit = await required(run.repo, ['rev-parse', '--verify', 'refs/heads/' + w.branch + '^{commit}']);
    if (commit !== base) workers.push({ name: w.name, commit });
  }
  const root = mkdtempSync(path.join(os.tmpdir(), 'foreman-diagnose-'));
  const dir = path.join(root, 'check');
  const results = [];
  const check = async (step, commit, prefix = []) => {
    try {
      await required(run.repo, ['worktree', 'add', '--detach', dir, commit]);
    } catch (error) {
      // Git normally cleans up failed adds, but a checkout failure can leave a worktree.
      await git(run.repo, ['worktree', 'remove', '--force', dir]).catch(() => {});
      throw error;
    }
    try {
      for (const w of prefix) {
        const merge = await git(dir, ['-c', 'commit.gpgsign=false', 'merge', '--no-ff', '--no-edit', w.commit]);
        if (merge.code !== 0) {
          const files = await required(dir, ['diff', '--name-only', '--diff-filter=U']);
          return { step, status: files ? 'merge-conflict' : 'merge-error', worker: w.name, stderr: merge.stderr.slice(-4000), ...(files ? { files: files.split(/\r?\n/) } : {}) };
        }
      }
      const result = await exec(command[0], command.slice(1), { cwd: dir, timeoutMs: config.worktreeSetupTimeoutMs });
      return { step, status: result.code === 0 ? 'passed' : result.timedOut ? 'timeout' : 'failed', code: result.code, stdout: result.stdout.slice(-4000), stderr: result.stderr.slice(-4000) };
    } finally {
      await required(run.repo, ['worktree', 'remove', '--force', dir]);
    }
  };
  try {
    results.push(await check('base', base));
    for (const w of workers) results.push(await check('worker:' + w.name, w.commit));
    for (const [i, w] of workers.entries()) {
      const row = await check('prefix:' + w.name, base, workers.slice(0, i + 1));
      results.push(row);
      if (row.status.startsWith('merge-')) break;
    }
    return { results, firstFailure: results.find((result) => result.status !== 'passed') ?? null };
  } finally {
    try { rmdirSync(root); } catch { /* Leave the path intact if Git could not remove its worktree. */ }
  }
}
