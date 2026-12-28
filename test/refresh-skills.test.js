import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { applyPins, refreshSkills, renderReport } from '../scripts/refresh-skills.js';
import { validateCatalog } from '../src/skill-catalog.js';
import { git } from './git-repo.js';
import { SKILL_TEXT, tempDir, writeTree } from './skill-fixtures.js';

function commit(dir, files) {
  writeTree(dir, files);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'change');
}

// Two skills in one local repository, both pinned to its first commit.
function setup(t) {
  const source = tempDir(t, 'foreman-source-');
  git(source, 'init', '-q');
  for (const [key, value] of [['user.email', 'test@example.com'], ['user.name', 'test'], ['commit.gpgsign', 'false'], ['core.autocrlf', 'false'], ['core.safecrlf', 'false']]) git(source, 'config', key, value);
  commit(source, { LICENSE: 'MIT\n', 'skills/one/SKILL.md': SKILL_TEXT, 'skills/two/SKILL.md': SKILL_TEXT });
  const skill = (id) => ({
    id, repo: 'someone/skills', commit: git(source, 'rev-parse', 'HEAD'), path: `skills/${id}`, tree: git(source, 'rev-parse', `HEAD:skills/${id}`),
    license: 'MIT', categories: ['bugfix'], description: 'A demo', requires: [], note: '',
  });
  const catalog = {
    version: 1, revision: 4, categories: ['bugfix'], skills: [skill('one'), skill('two')],
    stacks: [{ id: 'generic', label: 'Generic', extends: null, detect: { fallback: true }, categories: { bugfix: ['one', 'two'] } }],
  };
  assert.deepEqual(validateCatalog(catalog), []);
  const refresh = (over = {}) => refreshSkills({ catalog, workDir: tempDir(t), repoUrl: () => source, allowProtocol: 'file', ...over });
  return { source, catalog, refresh };
}

test('a commit that does not touch a skill changes nothing', async (t) => {
  const { source, catalog, refresh } = setup(t);
  commit(source, { 'README.md': 'new\n' });
  const res = await refresh();
  assert.deepEqual([res.changes, res.problems], [[], []]);
  assert.equal(res.catalog, catalog);
});

test('a changed skill gets a new pin and revision, and the report shows what a reviewer needs', async (t) => {
  const { source, catalog, refresh } = setup(t);
  commit(source, { LICENSE: 'Other\n', 'skills/one/SKILL.md': `${SKILL_TEXT}\`\`\`\n</details> @someone hid​den\n`, 'skills/one/run.sh': 'exit 1\n' });
  const res = await refresh();
  assert.deepEqual(res.problems, []);
  assert.equal(res.catalog.revision, 5);
  assert.deepEqual(res.catalog.skills[0], { ...catalog.skills[0], commit: git(source, 'rev-parse', 'HEAD'), tree: git(source, 'rev-parse', 'HEAD:skills/one') });
  assert.deepEqual(res.catalog.skills[1], catalog.skills[1]);

  const report = renderReport(res);
  assert.match(report, /New or changed scripts:\n\n```\nrun\.sh\n```/);
  assert.match(report, /license file changed/);
  assert.match(report, /1 invisible characters/);
  assert.match(report, /hid<U\+200B>den/);
  // The skill's own ``` does not close the block its text is shown in.
  assert.match(report, /````diff\n[\s\S]*\+```\n[\s\S]*@someone[\s\S]*\n````\n/);
  assert.match(renderReport(res, { limit: 20 }), /changes below are cut/);

  // Only the pins and the revision change in the file.
  const text = `${JSON.stringify(catalog, null, 2)}\n`;
  const next = applyPins(text, res.catalog);
  assert.deepEqual(JSON.parse(next), res.catalog);
  const [a, b] = [text.split('\n'), next.split('\n')];
  assert.equal(a.length, b.length);
  assert.equal(a.filter((line, i) => line !== b[i]).length, 3);
});

test('a skill that moved or cannot be installed keeps its pin and is reported, and the others still update', async (t) => {
  const { source, catalog, refresh } = setup(t);
  fs.rmSync(path.join(source, 'skills', 'one'), { recursive: true });
  commit(source, { 'skills/two/SKILL.md': `${SKILL_TEXT}More.\n` });
  const moved = await refresh();
  assert.deepEqual(moved.changes.map((c) => c.id), ['two']);
  assert.deepEqual(moved.catalog.skills[0], catalog.skills[0]);
  assert.match(moved.problems[0].error, /skills\/one is no longer in someone\/skills/);
  assert.match(renderReport(moved), /Could not be checked/);

  fs.rmSync(path.join(source, 'skills', 'two', 'SKILL.md'));
  commit(source, { 'skills/two/README.md': 'no skill here\n' });
  const broken = await refresh();
  assert.deepEqual(broken.changes, []);
  assert.match(broken.problems[1].error, /no SKILL\.md/);
  assert.equal(broken.catalog, catalog);
});
