import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { completeSkill, describe, formatSkills, listSkills, parseFrontmatter, parseSkillRefs, parseSkillTokens, skillRefText } from '../src/skills.js';

// A file tree in memory: keys are paths relative to `/`, values are file text.
function fsOf(tree) {
  const files = new Map(Object.entries(tree).map(([k, v]) => [path.resolve('/', k), v]));
  const readdir = (dir) => {
    const d = path.resolve(dir);
    const names = new Set();
    for (const f of files.keys()) {
      if (f.startsWith(d + path.sep)) names.add(f.slice(d.length + 1).split(path.sep)[0]);
    }
    if (!names.size) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    return [...names];
  };
  const readFile = (f) => {
    const v = files.get(path.resolve(f));
    if (v === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    return v;
  };
  const exists = (f) => files.has(path.resolve(f));
  return { readdir, readFile, exists };
}

const R = (p) => path.resolve('/', p);

test('frontmatter: plain, quoted and folded values', () => {
  const { data, body } = parseFrontmatter('---\nname: review\ndescription: "Review a diff"\nother: >\n  long\n  text\n---\n# Body\n');
  assert.equal(data.name, 'review');
  assert.equal(data.description, 'Review a diff');
  assert.equal(data.other, 'long text');
  assert.equal(body, '# Body\n');
  assert.deepEqual(parseFrontmatter('no frontmatter').data, {});
});

test('description: frontmatter first, else the first body line, cut to ~120 characters', () => {
  assert.equal(describe('---\ndescription: Checks things\n---\nbody'), 'Checks things');
  assert.equal(describe('\n# Release the app\nsteps'), 'Release the app');
  const long = describe(`---\ndescription: ${'x'.repeat(300)}\n---\n`);
  assert.ok(long.length <= 120);
  assert.ok(long.endsWith('…'));
});

test('finds every kind of skill and command in the project and at home', () => {
  const fs = fsOf({
    'repo/.claude/skills/review/SKILL.md': '---\nname: review\ndescription: Review code\n---\n',
    'repo/.claude/commands/fix.md': 'Fix the bug',
    'repo/.claude/commands/git/commit.md': '---\ndescription: Commit staged work\n---\n',
    'repo/.codex/prompts/plan.md': 'Plan it',
    'repo/.agents/skills/deploy/SKILL.md': '---\ndescription: Deploy\n---\n',
    'repo/.opencode/command/test.md': 'Run tests',
    'repo/.opencode/commands/lint.md': 'Lint',
    'repo/.claude/skills/broken/notes.txt': 'no SKILL.md here',
    'home/.claude/skills/review/SKILL.md': '---\ndescription: My review\n---\n',
    'home/.claude/commands/mine.md': 'Mine',
    'home/.codex/prompts/home-plan.md': 'Home plan',
    'home/.codex/skills/codex-review/SKILL.md': '---\nname: codex-review\ndescription: Review with Codex\n---\n',
    'home/.config/opencode/command/oc.md': 'OC',
    'home/.config/opencode/commands/oc-extra.md': 'OC extra',
  });
  const skills = listSkills({ cwd: R('repo'), repo: R('repo'), home: R('home'), ...fs });
  const names = skills.map((s) => `${s.scope}:${s.agent}:${s.kind}:${s.name}`);
  assert.deepEqual(names, [
    'project:agents:skill:deploy',
    'project:claude:command:fix',
    'project:claude:command:git:commit',
    'project:opencode:command:lint',
    'project:codex:command:plan',
    'project:claude:skill:review',
    'project:opencode:command:test',
    'user:codex:skill:codex-review',
    'user:codex:command:home-plan',
    'user:claude:command:mine',
    'user:opencode:command:oc',
    'user:opencode:command:oc-extra',
  ]);
  const review = skills.find((s) => s.name === 'review');
  assert.equal(review.description, 'Review code');
  assert.equal(review.path, R('repo/.claude/skills/review/SKILL.md'));
  assert.equal(skills.find((s) => s.name === 'git:commit').description, 'Commit staged work');
  assert.deepEqual(parseSkillRefs('/git:commit /home-plan /oc-extra /codex-review', skills).map((s) => s.agent),
    ['claude', 'codex', 'opencode', 'codex']);
  assert.deepEqual(completeSkill('use /codex-r', skills), [['/codex-review'], '/codex-r']);
});

test('CODEX_HOME overrides the user Codex directory without changing other sources', () => {
  const fs = fsOf({
    'repo/.codex/prompts/plan.md': 'Project plan',
    'home/.codex/skills/default/SKILL.md': 'Default skill',
    'home/.claude/commands/review.md': 'Claude review',
    'custom/skills/review/SKILL.md': 'Codex review',
    'custom/prompts/plan.md': 'User plan',
  });
  const skills = listSkills({ cwd: R('repo'), home: R('home'), env: { CODEX_HOME: R('custom') }, ...fs });
  assert.deepEqual(skills.map((s) => [s.scope, s.agent, s.name, s.path]), [
    ['project', 'codex', 'plan', R('repo/.codex/prompts/plan.md')],
    ['user', 'claude', 'review', R('home/.claude/commands/review.md')],
    ['user', 'codex', 'review', R('custom/skills/review/SKILL.md')],
  ]);
  assert.equal(parseSkillRefs('/review', skills).length, 2);
});

test('cwd below the git root: both are searched, the nearer one wins', () => {
  const fs = fsOf({
    'repo/.claude/commands/a.md': 'root a',
    'repo/pkg/.claude/commands/a.md': 'pkg a',
    'repo/pkg/.claude/commands/b.md': 'pkg b',
  });
  const skills = listSkills({ cwd: R('repo/pkg'), repo: R('repo'), home: null, ...fs });
  assert.deepEqual(skills.map((s) => [s.name, s.description]), [['a', 'pkg a'], ['b', 'pkg b']]);
});

test('nothing found is an empty list, and unreadable folders are skipped', () => {
  const fs = fsOf({ 'x/readme.md': 'hi' });
  assert.deepEqual(listSkills({ cwd: R('repo'), repo: null, home: R('home'), ...fs }), []);
  const throwing = { readdir: () => { throw new Error('EACCES'); }, readFile: () => '', exists: () => false };
  assert.deepEqual(listSkills({ cwd: R('repo'), home: R('home'), ...throwing }), []);
});

test('/name references: start of text or after whitespace, only listed ones', () => {
  const skills = [
    { name: 'review', agent: 'claude', kind: 'skill' },
    { name: 'review', agent: 'codex', kind: 'command' },
    { name: 'git:commit', agent: 'claude', kind: 'command' },
  ];
  const refs = parseSkillRefs('/review the login, then /git:commit. See src/review and /nope', skills);
  assert.deepEqual(refs.map((s) => `${s.agent}:${s.name}`), ['claude:review', 'codex:review', 'claude:git:commit']);
  assert.deepEqual(parseSkillRefs('a/review b', skills), []);
});

test('setting commands on their own line are not skill references', () => {
  assert.deepEqual(parseSkillTokens('/leader codex\n/auto\nfix it with /review'), ['review']);
  assert.deepEqual(parseSkillRefs('/auto', [{ name: 'auto', agent: 'claude', kind: 'command' }]), []);
});

test('Tab completion of /name', () => {
  const skills = [{ name: 'review' }, { name: 'release' }, { name: 'fix' }];
  assert.deepEqual(completeSkill('do /re', skills), [['/review', '/release'], '/re']);
  assert.deepEqual(completeSkill('/f', skills), [['/fix'], '/f']);
  assert.deepEqual(completeSkill('plain words', skills), [[], 'plain words']);
});

test('reference text and the table', () => {
  const s = { name: 'review', kind: 'skill', agent: 'claude', scope: 'project', description: 'Review code', path: '/r/SKILL.md' };
  assert.equal(skillRefText(s), 'review (claude skill, /r/SKILL.md)');
  const table = formatSkills([s, { ...s, name: 'mine', scope: 'user', description: 'Mine' }]);
  assert.match(table, /Project\n {2}\/review +claude skill +Review code/);
  assert.match(table, /Yours/);
  assert.match(formatSkills([]), /No skills/);
});
