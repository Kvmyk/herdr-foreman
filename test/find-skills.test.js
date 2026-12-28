import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { checkSources, findSkills, renderComment, renderIssue, seenIn } from '../scripts/find-skills.js';
import { git, makeRepo } from './git-repo.js';
import { SKILL_TEXT, tempDir, writeTree } from './skill-fixtures.js';

const NOW = Date.parse('2026-12-28T00:00:00Z');
const skill = (description) => `---\nname: x\ndescription: ${description}\n---\nText.\n`;

// The catalog holds skills/one of someone/skills.
function setup(t, files) {
  const source = makeRepo();
  t.after(() => fs.rmSync(source, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  git(source, 'config', 'core.autocrlf', 'false');
  git(source, 'config', 'core.safecrlf', 'false');
  const commit = (more) => {
    writeTree(source, more);
    git(source, 'add', '-A');
    git(source, 'commit', '-q', '-m', 'change');
  };
  commit({ 'skills/one/SKILL.md': SKILL_TEXT, ...files });
  const catalog = {
    skills: [{ id: 'one', repo: 'someone/skills', path: 'skills/one' }],
    stacks: [{ id: 'generic' }, { id: 'rust' }],
  };
  const answers = { repo: { full_name: 'someone/skills', archived: false, license: { spdx_id: 'MIT' } }, date: '2026-12-01T00:00:00Z' };
  const fetchImpl = async (url) => Response.json(url.includes('/commits?') ? [{ commit: { committer: { date: answers.date } } }] : answers.repo);
  const find = (over = {}) => findSkills({
    catalog, sources: { repos: [], rejected: [] }, workDir: tempDir(t), fetchImpl, now: NOW, repoUrl: () => source, allowProtocol: 'file', ...over,
  });
  return { source, commit, answers, find };
}

const paths = (res) => res.repos.flatMap((r) => r.candidates.map((c) => c.path));

test('candidates are the skills that are not in the catalog, not rejected and not test data', async (t) => {
  const { find } = setup(t, {
    'skills/py/SKILL.md': skill('Modern Python projects'),
    'skills/rs/SKILL.md': skill('Reviews Rust code'),
    'skills/no/SKILL.md': SKILL_TEXT,
    'group/a/SKILL.md': SKILL_TEXT,
    'template/SKILL.md': SKILL_TEXT,
    'tests/fixtures/skills/x/SKILL.md': SKILL_TEXT,
  });
  const rejected = [{ repo: 'Someone/Skills', path: 'skills/no', reason: 'r' }, { repo: 'someone/skills', path: 'group/', reason: 'r' }];
  const res = await find({ sources: { repos: ['SOMEONE/skills'], rejected } });
  assert.deepEqual(paths(res), ['skills/py', 'skills/rs']);
  assert.deepEqual([res.problems, res.signals], [[], []]);
  // rust has a stack, python does not.
  assert.deepEqual(res.missing, [{ label: 'Python', names: ['py'] }]);
});

test('only what an earlier issue does not hold is news', async (t) => {
  const { commit, answers, find } = setup(t, { 'skills/two/SKILL.md': SKILL_TEXT });
  const first = await find();
  assert.equal(first.news.candidates.length, 1);
  const issue = renderIssue(first);
  assert.doesNotMatch(issue, /New in the last check/);

  const again = await find({ seen: seenIn(issue) });
  assert.deepEqual(again.news, { candidates: [], signals: [] });

  commit({ 'skills/three/SKILL.md': SKILL_TEXT });
  Object.assign(answers.repo, { archived: true, full_name: 'other/skills' });
  answers.date = '2026-01-01T00:00:00Z';
  const later = await find({ seen: seenIn(issue) });
  assert.deepEqual(later.news.candidates.map((c) => c.path), ['skills/three']);
  const comment = renderComment(later);
  assert.match(comment, /someone\/skills is archived/);
  assert.match(comment, /someone\/skills is now other\/skills/);
  assert.match(comment, /`one` \(someone\/skills\) last changed on 2026-01-01/);
  assert.doesNotMatch(comment, /two/);
  const last = await find({ seen: seenIn(renderIssue(later)) });
  assert.deepEqual(last.news, { candidates: [], signals: [] });
});

test('a repository that cannot be read is reported and its skills are not news a week later', async (t) => {
  const { source, find } = setup(t, { 'skills/two/SKILL.md': SKILL_TEXT });
  const other = setup(t, {}).source;
  const gone = path.join(tempDir(t), 'gone');
  const sources = { repos: ['other/skills'], rejected: [] };
  const run = (seen, mine) => find({ seen, sources, repoUrl: (repo) => (repo === 'other/skills' ? other : mine) });

  const { seen } = await run(null, source);
  const broken = await run(seen, gone);
  assert.deepEqual(broken.problems.map((p) => p.repo), ['someone/skills']);
  assert.match(renderIssue(broken), /Could not be checked/);
  const back = await run(seenIn(renderIssue(broken)), source);
  assert.deepEqual(back.news.candidates, []);
  await assert.rejects(find({ repoUrl: () => gone }), /no repository could be read/);

  // Without GitHub's API the skills are still found.
  const noApi = await find({ fetchImpl: async () => new Response('', { status: 500 }) });
  assert.deepEqual(paths(noApi), ['skills/two']);
  assert.match(noApi.problems[0].error, /HTTP 500/);
});

test('text from a skill stays inside code, and skills that cannot be installed are marked', async (t) => {
  const { find } = setup(t, {
    'skills/bad/SKILL.md': skill('see `x` @someone <!-- seen:aa --> hid​den'),
    'skills/bad/LICENSE.txt': '\n© Someone. All rights reserved.\n',
    'skills/many/SKILL.md': SKILL_TEXT,
    ...Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`skills/many/${i}.md`, 'x\n'])),
  });
  const res = await find();
  const issue = renderIssue(res);
  assert.match(issue, /`see 'x' @someone <!-- seen:aa --> hid<U\+200B>den` · license: `© Someone\. All rights reserved\.`/);
  assert.match(issue, /`many`.*cannot be installed as it is: 201 files, the limit is 200/);
  assert.equal(seenIn(issue).length, 2);

  // A long list gets shorter instead of being refused by GitHub.
  const one = res.repos[0].candidates[0];
  const long = renderIssue({ ...res, repos: [{ ...res.repos[0], candidates: Array.from({ length: 2000 }, () => one) }] });
  assert.ok(long.length <= 60000);
  assert.match(long, /and 1900 more, not shown here/);
  assert.equal(seenIn(long).length, 2);
});

test('the list of sources in the repository is valid, and a rejected skill needs a reason', () => {
  checkSources(JSON.parse(fs.readFileSync(new URL('../scripts/skill-sources.json', import.meta.url), 'utf8')));
  assert.throws(() => checkSources({ repos: ['nope'], rejected: [] }), /owner\/name/);
  assert.throws(() => checkSources({ repos: [], rejected: [{ repo: 'a/b', path: 'skills/x' }] }), /no reason/);
});
