#!/usr/bin/env node
// Weekly look for skills the catalog could take, meant for
// .github/workflows/refresh-skills.yml but runnable by hand:
//   node scripts/find-skills.js [--previous <issue.json>] [--body <file.md>] [--comment <file.md>]
// Lists the skills in trusted repositories (those of the catalog and "repos"
// in skill-sources.json) that are neither in knowledge/skill-stacks.json nor
// under "rejected" in skill-sources.json, and points out catalog skills that
// may be out of date. It writes the text of an issue and changes nothing
// else: a person reads a skill and adds it to the catalog.
import { createHash } from 'node:crypto';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadCatalog } from '../src/skill-catalog.js';
import { githubUrl, INSTALL_LIMITS } from '../src/skill-store.js';
import { describe, parseFrontmatter } from '../src/skills.js';
import { createRepos, fenced, runUrlOf, showHidden, warning } from './skill-repos.js';

const SOURCES_FILE = fileURLToPath(new URL('./skill-sources.json', import.meta.url));
const DAY = 24 * 3600 * 1000;
// Only a hint: a good skill can stay the same for long.
const IDLE_DAYS = 180;
const MAX_TEXT_BYTES = 256 * 1024;
// GitHub takes 65536 characters in an issue or a comment.
const ISSUE_LIMIT = 60000;
// Skills that are test data or an empty form.
const NOT_A_SKILL = /(?:^|\/)(?:tests?|fixtures|templates?)\//i;
const LICENSE_FILE = /^(?:licen[cs]e|copying)[^/]*$/i;
const SEEN = /<!-- seen:([0-9a-f ]*) -->/g;

// Words that show what a skill is for. One counts as covered once the catalog
// has a stack with the same id.
const TECHNOLOGIES = [
  { id: 'python', label: 'Python', words: /\b(?:python|pytest|django|fastapi|flask)\b/i },
  { id: 'go', label: 'Go', words: /\bgolang\b|\bGo\b(?! through| to\b)/ },
  { id: 'rust', label: 'Rust', words: /\b(?:rust|cargo)\b/i },
  { id: 'cpp', label: 'C and C++', words: /(?<!\w)C\+\+/ },
  { id: 'java', label: 'Java and Kotlin', words: /\b(?:java|kotlin|spring boot)\b/i },
  { id: 'dotnet', label: '.NET', words: /(?<!\w)(?:\.NET|C#|ASP\.NET)(?!\w)/ },
  { id: 'php', label: 'PHP', words: /\b(?:php|laravel|symfony)\b/i },
  { id: 'ruby', label: 'Ruby', words: /\b(?:ruby|rails)\b/i },
  { id: 'react-native', label: 'React Native', words: /\breact native\b|\bExpo\b/i },
  { id: 'android', label: 'Android', words: /\bandroid\b/i },
  { id: 'ios', label: 'iOS', words: /\b(?:ios|swift|swiftui)\b/i },
  { id: 'smart-contracts', label: 'Smart contracts', words: /\b(?:smart contracts?|solidity|solana)\b/i },
  { id: 'containers', label: 'Containers', words: /\b(?:docker|kubernetes|devcontainers?)\b/i },
  { id: 'terraform', label: 'Terraform', words: /\bterraform\b/i },
  { id: 'github-actions', label: 'GitHub Actions', words: /\bgithub actions\b/i },
];

const keyOf = (text) => createHash('sha256').update(text).digest('hex').slice(0, 10);

export function checkSources(sources) {
  if (!Array.isArray(sources?.repos) || !Array.isArray(sources.rejected)) throw new Error('skill-sources.json needs the lists "repos" and "rejected"');
  for (const repo of [...sources.repos, ...sources.rejected.map((r) => r?.repo)]) githubUrl(repo);
  for (const { repo, path: where, reason } of sources.rejected) {
    if (typeof where !== 'string' || !where) throw new Error(`skill-sources.json: a rejected skill of ${repo} has no path`);
    if (typeof reason !== 'string' || !reason.trim()) throw new Error(`skill-sources.json: ${repo} ${where} has no reason`);
  }
  return sources;
}

// The skills in one repository: [{ name, path, description, license, blockers }].
async function skillsIn({ git, head }) {
  const files = (await git('ls-tree', '-r', '-l', '-z', '--full-tree', head)).split('\0').filter(Boolean).map((line) => {
    const [, mode, oid, size, name] = /^(\d{6}) \w+ ([0-9a-f]{40}) +(\d+|-)\t([\s\S]*)$/.exec(line);
    return { mode, oid, size: Number(size) || 0, name };
  });
  const read = async (file) => (file.size <= MAX_TEXT_BYTES ? git('cat-file', 'blob', file.oid) : '');
  const out = [];
  for (const file of files) {
    if (!/(?:^|\/)SKILL\.md$/.test(file.name) || !file.mode.startsWith('100') || NOT_A_SKILL.test(file.name)) continue;
    const folder = file.name.slice(0, -'/SKILL.md'.length);
    const own = files.filter((f) => !folder || f.name.startsWith(`${folder}/`));
    const text = await read(file);
    const { data } = parseFrontmatter(text);
    const licenseFile = folder && own.find((f) => LICENSE_FILE.test(f.name.slice(folder.length + 1)) && f.mode.startsWith('100'));
    const firstLine = licenseFile ? (await read(licenseFile)).split('\n').map((l) => l.trim()).find(Boolean) : null;
    out.push({
      name: folder.split('/').pop() || data.name || 'SKILL.md',
      path: folder,
      description: data.description || describe(text),
      license: firstLine ?? data.license ?? null,
      // The rest of the rules is checked when the skill is added.
      blockers: [
        ...(folder ? [] : ['it is at the top of its repository, which the catalog cannot point to']),
        ...(own.length > INSTALL_LIMITS.files ? [`${own.length} files, the limit is ${INSTALL_LIMITS.files}`] : []),
        ...(own.reduce((sum, f) => sum + f.size, 0) > INSTALL_LIMITS.bytes ? [`larger than ${INSTALL_LIMITS.bytes / 1024 / 1024} MB`] : []),
        ...(own.some((f) => !f.mode.startsWith('100')) ? ['it holds a link or a submodule'] : []),
      ],
    });
  }
  return out;
}

// Returns { repos, signals, missing, problems, first, news, seen }. seen is
// the list of keys (from the previous issue) the report was already sent for;
// null on the first run. The other options are for tests.
export async function findSkills({ catalog, sources, workDir, seen = null, token = null, fetchImpl = fetch, now = Date.now(), ...options }) {
  const open = createRepos({ workDir, ...options });
  const api = async (rest) => {
    const res = await fetchImpl(`https://api.github.com/repos/${rest}`, {
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'skill-catalog-check', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) throw new Error(`GitHub API answered HTTP ${res.status}`);
    return res.json();
  };
  const rejected = (repo, where) => sources.rejected.some((r) => r.repo.toLowerCase() === repo.toLowerCase()
    && (r.path.endsWith('/') ? `${where}/`.startsWith(r.path) : r.path === where));

  const repos = [];
  const signals = [];
  const problems = [];
  const all = new Map([...catalog.skills.map((s) => s.repo), ...sources.repos].map((r) => [r.toLowerCase(), r]));
  for (const repo of all.values()) {
    const known = catalog.skills.filter((s) => s.repo.toLowerCase() === repo.toLowerCase());
    let license = null;
    try {
      const info = await api(repo);
      license = info.license?.spdx_id ?? null;
      if (info.archived) signals.push({ key: keyOf(`archived:${repo}`), repo, text: 'is archived, so its skills get no more fixes' });
      if (info.full_name.toLowerCase() !== repo.toLowerCase()) {
        signals.push({ key: keyOf(`moved:${repo}:${info.full_name}`), repo, text: `is now ${info.full_name}. Check the new owner and change the name: someone else could take the old one` });
      }
      for (const skill of known) {
        const [last] = await api(`${repo}/commits?per_page=1&path=${encodeURIComponent(skill.path)}`);
        const date = last?.commit?.committer?.date;
        if (date && now - Date.parse(date) > IDLE_DAYS * DAY) {
          signals.push({ key: keyOf(`idle:${skill.id}`), repo, id: skill.id, text: `last changed on ${date.slice(0, 10)}` });
        }
      }
    } catch (err) {
      problems.push({ repo, error: err.message });
    }
    try {
      const source = await open(repo);
      const candidates = (await skillsIn(source))
        .filter((c) => !known.some((s) => s.path === c.path) && !rejected(repo, c.path))
        .map((c) => ({ ...c, repo, key: keyOf(`${repo.toLowerCase()}:${c.path}`) }));
      repos.push({ repo, license, candidates });
    } catch (err) {
      problems.push({ repo, error: err.message });
    }
  }
  if (!repos.length) throw new Error(`no repository could be read: ${problems.map((p) => `${p.repo}: ${p.error}`).join('; ')}`);

  const candidates = repos.flatMap((r) => r.candidates);
  const stacks = new Set(catalog.stacks.map((s) => s.id));
  // A skill that names many technologies says nothing about one of them.
  const about = candidates.map((c) => ({ name: c.name, uses: TECHNOLOGIES.filter((t) => t.words.test(`${c.name.replace(/-/g, ' ')} ${c.description}`)) }))
    .filter((c) => c.uses.length <= 3);
  const missing = TECHNOLOGIES.filter((t) => !stacks.has(t.id))
    .map((t) => ({ label: t.label, names: about.filter((c) => c.uses.includes(t)).map((c) => c.name) }))
    .filter((t) => t.names.length);
  const before = new Set(seen ?? []);
  const isNew = (x) => !before.has(x.key);
  return {
    repos, signals, missing, problems,
    first: seen === null,
    news: { candidates: candidates.filter(isNew), signals: signals.filter(isNew) },
    // Earlier keys stay: a repository that cannot be read once is not news a week later.
    seen: [...new Set([...before, ...[...candidates, ...signals].map((x) => x.key)])],
  };
}

// The last one counts: the text of a skill, higher up, could hold one too.
export const seenIn = (body) => [...(body ?? '').matchAll(SEEN)].at(-1)?.[1].split(' ').filter(Boolean) ?? null;

const cut = (s, n) => (s.length <= n ? s : `${s.slice(0, n - 1).trimEnd()}…`);
// Text from other repositories only appears as code, where it cannot mention
// people, link or hide anything.
const code = (text, n = 100) => `\`${cut(showHidden(String(text).replace(/[\s\p{Cc}]+/gu, ' ').trim()).replace(/`/g, "'"), n) || ' '}\``;
const urlPath = (p) => p.split('/').map((s) => encodeURIComponent(s).replace(/[()]/g, (c) => (c === '(' ? '%28' : '%29'))).join('/');

const candidateLine = (c, chars) => `- [${code(c.name)}](https://github.com/${c.repo}/tree/HEAD/${urlPath(c.path)})`
  + (chars && c.description ? ` ${code(c.description, chars)}` : '')
  + (c.license ? ` · license: ${code(c.license, 40)}` : '')
  + (c.blockers.length ? ` · ⚠️ cannot be installed as it is: ${c.blockers.join('; ')}` : '');
const signalLine = (s) => (s.id ? `- ${code(s.id)} (${s.repo}) ${s.text}` : `- ${s.repo} ${s.text}`);

function listed(items, line, max) {
  const lines = items.slice(0, max).map(line);
  if (items.length > max) lines.push(`- and ${items.length - max} more, not shown here`);
  return lines.join('\n');
}

// The most detail that fits in an issue. build gets the length of a
// description and how many items a list may have.
function fit(build) {
  for (const [chars, max] of [[140, Infinity], [70, Infinity], [0, Infinity], [0, 100], [0, 20]]) {
    const text = build(chars, max);
    if (text.length <= ISSUE_LIMIT) return text;
  }
  throw new Error('the report is too long for an issue');
}

const newsParts = ({ candidates, signals }, chars, max) => [
  ...(signals.length ? [listed(signals, signalLine, max)] : []),
  ...(candidates.length ? [listed(candidates, (c) => candidateLine(c, chars), max)] : []),
];

export const renderComment = ({ news }) => fit((chars, max) => `${['New since the last check:', ...newsParts(news, chars, max)].join('\n\n')}\n`);

export function renderIssue(result, { runUrl = null } = {}) {
  const { repos, signals, missing, problems, first, news, seen } = result;
  const total = repos.reduce((sum, r) => sum + r.candidates.length, 0);
  return fit((chars, max) => {
    const out = [
      `Skills in the repositories foreman already trusts that are not in its catalog: **${total}**. This is a list to choose from, not a recommendation: nobody has read these skills, and agents follow what a skill says.`,
      [
        '- **To add one**, read all of its files, then add it to `knowledge/skill-stacks.json` in a pull request and raise `revision`.',
        '- **To drop one from this list**, add `{"repo", "path", "reason"}` to `rejected` in `scripts/skill-sources.json`. A path that ends with `/` drops everything below it.',
        '- **To look in more repositories**, add them to `repos` in the same file.',
        '- **Close this issue** when you are done with it. It opens again when there is something new.',
      ].join('\n'),
    ];
    if (!first && news.candidates.length + news.signals.length) out.push('### New in the last check', ...newsParts(news, chars, max));
    if (signals.length) out.push('### In the catalog, worth another look', `Old is not the same as bad: a skill counts as unchanged after ${IDLE_DAYS} days.`, listed(signals, signalLine, max));
    if (missing.length) {
      out.push('### Technologies without a stack', 'Found by words in the descriptions. Projects built with these only get the general skills.',
        listed(missing, (t) => `- ${t.label}: ${t.names.slice(0, 8).map((n) => code(n)).join(', ')}${t.names.length > 8 ? ` and ${t.names.length - 8} more` : ''}`, max));
    }
    if (total) out.push('### All candidates');
    for (const r of repos.filter((x) => x.candidates.length)) {
      out.push(`<details><summary>${r.repo} (${r.candidates.length})</summary>\n\nLicense of the repository: ${r.license ?? 'not stated, check each skill'}\n\n${listed(r.candidates, (c) => candidateLine(c, chars), max)}\n\n</details>`);
    }
    if (problems.length) out.push('### Could not be checked', fenced(showHidden(problems.map((p) => `${p.repo}: ${p.error}`).join('\n'))));
    if (runUrl) out.push(`Written by [this workflow run](${runUrl}).`);
    out.push(`<!-- seen:${seen.join(' ')} -->`);
    return `${out.join('\n\n')}\n`;
  });
}

async function main(argv, env) {
  const option = (name) => {
    const at = argv.indexOf(name);
    if (at >= 0 && !argv[at + 1]) throw new Error(`${name} needs a file name`);
    return at >= 0 ? argv[at + 1] : null;
  };
  const [previous, bodyFile, commentFile] = ['--previous', '--body', '--comment'].map(option);
  const seen = previous ? seenIn(JSON.parse(readFileSync(previous, 'utf8')).body) : null;
  const sources = checkSources(JSON.parse(readFileSync(SOURCES_FILE, 'utf8')));
  const workDir = mkdtempSync(path.join(tmpdir(), 'foreman-find-skills-'));
  let result;
  try {
    result = await findSkills({ catalog: loadCatalog(), sources, workDir, seen, token: env.GH_TOKEN || env.GITHUB_TOKEN || null });
  } finally {
    rmSync(workDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
  const { repos, signals, news, problems } = result;
  for (const p of problems) console.log(warning(`${p.repo} could not be checked: ${p.error}`, env));
  for (const r of repos) console.log(`${r.repo}: ${r.candidates.length} skills not in the catalog`);
  for (const s of signals) console.log(`${s.id ?? s.repo}: ${s.text}`);
  const count = news.candidates.length + news.signals.length;
  console.log(`${count} new since the last check`);
  if (bodyFile) writeFileSync(bodyFile, renderIssue(result, { runUrl: runUrlOf(env) }));
  if (commentFile && count) writeFileSync(commentFile, renderComment(result));
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `news=${count > 0}\nproblems=${problems.length > 0}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2), process.env).catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
