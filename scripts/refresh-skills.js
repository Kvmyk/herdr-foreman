#!/usr/bin/env node
// Weekly check of the skills in knowledge/skill-stacks.json, meant for
// .github/workflows/refresh-skills.yml but runnable by hand:
//   node scripts/refresh-skills.js [--body <file.md>]
// A skill whose folder changed in its repository gets a new commit and tree
// hash, and the catalog a new revision. Skills are instructions and scripts by
// other people that agents follow, so the workflow only opens a pull request:
// the text for it (--body) shows what changed. Nothing of a skill is run.
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { run as realRun } from '../src/run.js';
import { validateCatalog } from '../src/skill-catalog.js';
import { createSkillStore, githubUrl } from '../src/skill-store.js';
import { createRepos, fenced, HIDDEN, runUrlOf, showHidden, warning } from './skill-repos.js';

const CATALOG_FILE = fileURLToPath(new URL('../knowledge/skill-stacks.json', import.meta.url));
// GitHub takes 65536 characters in a pull request and 1 MiB in a run summary.
const BODY_DIFF_LIMIT = 50000;
const SUMMARY_DIFF_LIMIT = 700000;

// What a new version of a skill holds, checked with the limits and rules of
// `foreman skills add`, so the catalog never offers one that cannot be installed.
async function inspect(store, entry) {
  let found = null;
  try {
    await store.installSkill(entry, { confirm: async (what) => { found = what; return false; } });
  } catch (err) {
    if (err.code !== 'DECLINED') throw err;
  }
  return found;
}

// Compares every skill with the default branch of its repository. Returns the
// catalog to publish, the changes, and the skills that could not be checked.
// repoUrl and allowProtocol are for tests, as in the store.
export async function refreshSkills({ catalog, workDir, run = realRun, repoUrl = githubUrl, allowProtocol = 'https' }) {
  const store = createSkillStore({ paths: { home: path.join(workDir, 'store') }, run, repoUrl, allowProtocol });
  const open = createRepos({ workDir, run, repoUrl, allowProtocol });

  const changes = [];
  const problems = [];
  const skills = [];
  for (const skill of catalog.skills) {
    let next = skill;
    try {
      const { git, fetch, head } = await open(skill.repo);
      let tree;
      try {
        tree = (await git('rev-parse', '--verify', '--quiet', `${head}:${skill.path}`)).trim();
      } catch {
        throw new Error(`${skill.path} is no longer in ${skill.repo}`);
      }
      // Other commits in the repository are no reason for an update.
      if (tree !== skill.tree) {
        const updated = { ...skill, commit: head, tree };
        const { files, scripts } = await inspect(store, updated);
        await fetch(skill.commit);
        const names = (await git('diff', '--name-only', '--no-renames', '-z', skill.tree, tree)).split('\0').filter(Boolean);
        const rootLicenses = async (commit) => (await git('ls-tree', commit)).split('\n').filter((l) => /\t(?:licen[cs]e|copying)[^/]*$/i.test(l)).join('\n');
        const diff = await git('diff', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', skill.tree, tree);
        changes.push({
          id: skill.id, repo: skill.repo, path: skill.path, from: skill.commit, to: head,
          names, count: files.length,
          scripts: scripts.map((f) => f.path).filter((f) => names.includes(f)),
          license: skill.license,
          licenseChanged: names.some((n) => /(?:^|\/)(?:licen[cs]e|copying)[^/]*$/i.test(n)) || await rootLicenses(skill.commit) !== await rootLicenses(head),
          hidden: (diff.match(HIDDEN) ?? []).length,
          diff,
        });
        next = updated;
      }
    } catch (err) {
      problems.push({ id: skill.id, repo: skill.repo, error: err.message });
    }
    skills.push(next);
  }
  return { catalog: changes.length ? { ...catalog, revision: catalog.revision + 1, skills } : catalog, changes, problems };
}

// Changes only the pins and the revision in the file's text, so the pull
// request shows nothing else.
export function applyPins(text, catalog) {
  const before = JSON.parse(text);
  let out = text.replace(/("revision":\s*)\d+/, `$1${catalog.revision}`);
  for (const skill of catalog.skills) {
    const at = out.indexOf(`"id": ${JSON.stringify(skill.id)}`);
    if (at < 0) throw new Error(`cannot find ${skill.id} in the catalog`);
    const old = before.skills.find((s) => s.id === skill.id);
    out = out.slice(0, at) + out.slice(at).replace(`"commit": "${old.commit}"`, `"commit": "${skill.commit}"`).replace(`"tree": "${old.tree}"`, `"tree": "${skill.tree}"`);
  }
  const after = JSON.parse(out);
  const errors = validateCatalog(after);
  if (errors.length) throw new Error(`the new catalog is invalid: ${errors.join('; ')}`);
  if (!isDeepStrictEqual(after, catalog)) throw new Error('the new catalog was not written as planned');
  return out;
}

// File names come from other repositories, so they only appear in code blocks.
const list = (names) => fenced(showHidden(names.map((n) => JSON.stringify(n).slice(1, -1)).join('\n')));

export function renderReport({ changes, problems }, { limit = BODY_DIFF_LIMIT, runUrl = null } = {}) {
  const out = [];
  if (changes.length) {
    out.push(
      'These skills changed in their own repositories. **A skill is a set of instructions, and sometimes scripts, that agents follow: read the changes before you merge.**',
      'Look for commands that download or run something, text that asks for secrets or sends data out, and instructions that go past what the skill is for. Check too that `description`, `requires` and `note` in the catalog are still right.',
      'After the merge, foreman offers the new versions within a day. Each user still agrees to every update of an installed skill.',
    );
  }
  let left = limit;
  for (const c of changes) {
    out.push(`### ${c.id}`, [
      `- Source: https://github.com/${c.repo} (\`${c.path}\`), [all commits between the two versions](https://github.com/${c.repo}/compare/${c.from}...${c.to})`,
      `- Commit: \`${c.from}\` → \`${c.to}\``,
      `- Files: ${c.names.length} changed, ${c.count} in the new version`,
      ...(c.licenseChanged ? [`- ⚠️ A license file changed. The catalog says ${c.license}; check that it still holds.`] : []),
      ...(c.hidden ? [`- ⚠️ The changes hold ${c.hidden} invisible characters, shown below as \`<U+XXXX>\`.`] : []),
      ...(c.scripts.length ? ['- ⚠️ New or changed scripts:'] : []),
    ].join('\n'));
    if (c.scripts.length) out.push(list(c.scripts));
    const diff = showHidden(c.diff);
    const shown = diff.length <= left ? diff : diff.slice(0, Math.max(0, left));
    left -= shown.length;
    if (shown.length < diff.length) {
      out.push(`⚠️ **The changes below are cut** (${shown.length} of ${diff.length} characters). ${runUrl ? `The [workflow run](${runUrl}) shows more.` : 'Use the link above for the rest.'}`);
    }
    if (shown) out.push(`<details><summary>Changes</summary>\n\n${fenced(shown, 'diff')}\n\n</details>`);
  }
  if (problems.length) {
    out.push('### Could not be checked', 'These keep their current version:', fenced(showHidden(problems.map((p) => `${p.id} (${p.repo}): ${p.error}`).join('\n'))));
  }
  if (runUrl) out.push(`Written by [this workflow run](${runUrl}), which also ran the tests. CI does not start by itself on a pull request made by a workflow.`);
  return `${out.join('\n\n')}\n`;
}

async function main(argv, env) {
  const at = argv.indexOf('--body');
  const bodyFile = at >= 0 ? argv[at + 1] : null;
  if (at >= 0 && !bodyFile) throw new Error('--body needs a file name');
  const text = readFileSync(CATALOG_FILE, 'utf8');
  const workDir = mkdtempSync(path.join(tmpdir(), 'foreman-refresh-skills-'));
  let result;
  try {
    result = await refreshSkills({ catalog: JSON.parse(text), workDir });
  } finally {
    rmSync(workDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
  const { catalog, changes, problems } = result;
  for (const p of problems) console.log(warning(`${p.id} (${p.repo}) could not be checked: ${p.error}`, env));
  for (const c of changes) console.log(`${c.id}: ${c.from} -> ${c.to}, ${c.names.length} files changed`);
  if (changes.length) writeFileSync(CATALOG_FILE, applyPins(text, catalog));
  else console.log('no skill has changed; nothing to write');

  const runUrl = runUrlOf(env);
  if (bodyFile) writeFileSync(bodyFile, renderReport(result, { runUrl }));
  if (env.GITHUB_STEP_SUMMARY && (changes.length || problems.length)) appendFileSync(env.GITHUB_STEP_SUMMARY, renderReport(result, { limit: SUMMARY_DIFF_LIMIT }));
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `changed=${changes.length > 0}\nproblems=${problems.length > 0}\nids=${changes.map((c) => c.id).join(', ')}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2), process.env).catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
