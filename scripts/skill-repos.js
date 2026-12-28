// What refresh-skills.js and find-skills.js share: reading the repositories
// skills come from, and showing text from them to a reviewer. Nothing in the
// repositories is checked out or run.
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { run as realRun } from '../src/run.js';
import { githubUrl } from '../src/skill-store.js';

const TIMEOUT_MS = 120000;
// Characters a reviewer would not see but a model reads.
export const HIDDEN = /[\p{Cf}\u{E0100}-\u{E01EF}]/gu;

function gitIn(dir, { run, allowProtocol }) {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: allowProtocol };
  const base = ['-C', dir, '--literal-pathspecs', '-c', 'core.autocrlf=false', '-c', 'credential.helper=', '-c', 'fetch.fsckObjects=true', '-c', 'protocol.version=2', '-c', 'gc.auto=0', '-c', 'maintenance.auto=false'];
  return async (...args) => {
    const res = await run('git', [...base, ...args], { env, timeoutMs: TIMEOUT_MS });
    if (res.code !== 0) throw new Error(`git ${args[0]} failed: ${res.timedOut ? 'timed out' : (res.stderr || res.stdout).trim()}`);
    return res.stdout;
  };
}

// Returns open(repo): the newest commit of a repository's default branch,
// fetched once, as { git, fetch, head }. repoUrl and allowProtocol are for
// tests, as in the store.
export function createRepos({ workDir, run = realRun, repoUrl = githubUrl, allowProtocol = 'https' }) {
  const repos = new Map();
  return (repo) => {
    if (!repos.has(repo)) {
      repos.set(repo, (async () => {
        const dir = path.join(workDir, `repo-${repos.size}`);
        mkdirSync(dir, { recursive: true });
        const git = gitIn(dir, { run, allowProtocol });
        await git('init', '--quiet', '--bare', '--template=', '.');
        const fetch = (ref) => git('fetch', '--quiet', '--depth', '1', '--no-tags', '--no-recurse-submodules', '--', repoUrl(repo), ref);
        await fetch('HEAD');
        return { git, fetch, head: (await git('rev-parse', '--verify', 'FETCH_HEAD')).trim() };
      })());
    }
    return repos.get(repo);
  };
}

export const showHidden = (text) => text.replace(HIDDEN, (c) => `<U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}>`);

// A fence longer than any run of backticks inside, so a skill's text cannot leave it.
export function fenced(text, info = '') {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((x) => x.length));
  const fence = '`'.repeat(longest + 1);
  return `${fence}${info}\n${text.replace(/\n*$/, '')}\n${fence}`;
}

// One line for the log: a line that starts with :: is a command to GitHub Actions.
export const warning = (text, env) => `${env.GITHUB_ACTIONS ? '::warning::' : 'warning: '}${text.replace(/\s+/g, ' ')}`;

export const runUrlOf = (env) => (env.GITHUB_RUN_ID ? `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}` : null);
