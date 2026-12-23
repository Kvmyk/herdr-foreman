import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createSkillAgents } from '../src/skill-agents.js';
import { userSkillFolders } from '../src/skills.js';
import { createSkillStore } from '../src/skill-store.js';
import { SKILL_TEXT, tempDir, writeTree, seedSkill, readAll } from './skill-fixtures.js';

const ID = 'karpathy-guidelines';

// A user with Claude Code and Codex, and the skill in foreman's store.
function setup(t) {
  const user = tempDir(t);
  const home = path.join(user, 'foreman');
  seedSkill(home, ID);
  for (const dir of ['.claude', '.codex']) fs.mkdirSync(path.join(user, dir));
  const agents = createSkillAgents({ paths: { home }, home: user });
  const installed = () => createSkillStore({ paths: { home } }).verifySkill(ID);
  const claude = path.join(user, '.claude', 'skills', ID);
  const codex = path.join(user, '.codex', 'skills', ID);
  return { user, home, agents, installed, claude, codex, add: () => agents.copy(ID, installed(), agents.plan(ID)) };
}

test('userSkillFolders follows the overrides of each agent and needs a home folder', () => {
  const home = path.resolve('/h');
  const codex = path.resolve('/c');
  const folders = userSkillFolders({ home, env: { CODEX_HOME: codex } });
  assert.equal(folders.find((f) => f.agent === 'claude').dir, path.join(home, '.claude', 'skills'));
  assert.equal(folders.find((f) => f.agent === 'codex').dir, path.join(codex, 'skills'));
  assert.ok(folders.some((f) => f.agent === 'agents'));
  assert.equal(folders.length, new Set(folders.map((f) => f.agent)).size);
  assert.deepEqual(userSkillFolders({}), []);
});

test('a skill is copied to the agents the user has, and removing undoes it', (t) => {
  const s = setup(t);
  assert.deepEqual(s.agents.plan(ID), [{ agents: ['claude'], dir: s.claude, status: 'new' }, { agents: ['codex'], dir: s.codex, status: 'new' }]);
  assert.deepEqual(s.add().map((r) => r.status), ['copied', 'copied']);
  for (const dir of [s.claude, s.codex]) assert.deepEqual(readAll(dir), { 'SKILL.md': SKILL_TEXT, 'scripts/run.sh': 'exit 1\n' });
  assert.equal(fs.existsSync(path.join(s.user, '.gemini')), false, 'no folder for an agent that is not there');
  assert.deepEqual(fs.readdirSync(path.dirname(s.claude)), [ID], 'no temporary folders left');
  assert.deepEqual(s.agents.plan(ID).map((p) => p.status), ['update', 'update']);
  assert.deepEqual(s.add().map((r) => r.status), ['copied', 'copied']);

  assert.deepEqual(s.agents.remove(ID).map((r) => r.status), ['removed', 'removed']);
  assert.equal(fs.existsSync(s.claude), false);
  assert.ok(fs.existsSync(path.dirname(s.claude)));
  assert.deepEqual(s.agents.remove(ID), []);
});

test('a skill the user already has is never replaced or removed', (t) => {
  const s = setup(t);
  writeTree(s.claude, { 'SKILL.md': 'mine\n' });
  assert.deepEqual(s.add().map((r) => r.status), ['taken', 'copied']);
  assert.deepEqual(s.agents.remove(ID).map((r) => r.agents), [['codex']]);
  assert.deepEqual(readAll(s.claude), { 'SKILL.md': 'mine\n' });
});

test('a copy the user changed is kept, by a second add and by remove', (t) => {
  const changes = [
    (dir) => fs.appendFileSync(path.join(dir, 'SKILL.md'), 'more\n'),
    (dir) => fs.writeFileSync(path.join(dir, 'own.md'), 'x'),
    (dir) => fs.rmSync(path.join(dir, 'scripts'), { recursive: true }),
  ];
  for (const change of changes) {
    const s = setup(t);
    s.add();
    change(s.claude);
    const before = readAll(s.claude);
    assert.deepEqual(s.add().map((r) => r.status), ['taken', 'copied']);
    assert.deepEqual(s.agents.remove(ID).map((r) => r.status), ['changed', 'removed']);
    assert.deepEqual(readAll(s.claude), before);
    assert.deepEqual(s.agents.remove(ID), [], 'it is the user\'s now');
  }
});

test('a late edit while staging a replacement survives the directory swap', (t) => {
  const s = setup(t);
  s.add();
  const agents = createSkillAgents({ paths: { home: s.home }, home: s.user, fsx: {
    ...fs,
    renameSync(from, to) {
      if (from === s.claude) fs.writeFileSync(path.join(from, 'SKILL.md'), 'late edit');
      fs.renameSync(from, to);
    },
  } });
  const [result] = agents.copy(ID, s.installed(), agents.plan(ID));
  assert.equal(fs.readFileSync(path.join(s.claude, 'SKILL.md'), 'utf8'), 'late edit');
  assert.equal(result.status, 'taken');
});

test('a skills folder linked into two agents gets one copy', (t) => {
  const s = setup(t);
  const shared = path.join(s.user, 'shared');
  fs.mkdirSync(shared);
  for (const agent of ['.claude', '.codex']) fs.symlinkSync(shared, path.join(s.user, agent, 'skills'), 'junction');
  assert.deepEqual(s.agents.plan(ID), [{ agents: ['claude', 'codex'], dir: s.claude, status: 'new' }]);
  s.add();
  assert.deepEqual(fs.readdirSync(shared), [ID]);
  assert.deepEqual(s.agents.remove(ID).map((r) => r.status), ['removed']);
  assert.deepEqual(fs.readdirSync(shared), []);
});

test('files that changed after the check are not copied, and a damaged list is reported', (t) => {
  const s = setup(t);
  const checked = s.installed();
  fs.writeFileSync(path.join(checked.dir, 'SKILL.md'), 'other\n');
  assert.throws(() => s.agents.copy(ID, checked, s.agents.plan(ID)), { code: 'SKILL_CHANGED' });
  assert.equal(fs.existsSync(s.claude), false);
  fs.writeFileSync(path.join(s.home, 'skill-copies.json'), '{');
  assert.throws(() => s.agents.remove(ID), /damaged/);
});

test('a folder that cannot be written is reported and the others still get the skill', (t) => {
  const s = setup(t);
  fs.writeFileSync(path.join(s.user, '.claude', 'skills'), 'a file, not a folder');
  const [claude, codex] = s.add();
  assert.equal(claude.status, 'failed');
  assert.ok(claude.reason);
  assert.equal(codex.status, 'copied');
});

test('POSIX ENOTDIR on lstat under a file skills path fails only that target', (t) => {
  const s = setup(t);
  const claudeSkills = path.join(s.user, '.claude', 'skills');
  fs.writeFileSync(claudeSkills, 'a file, not a folder');
  const fsx = {
    ...fs,
    lstatSync(p, opts) {
      if (path.dirname(p) === claudeSkills) {
        const err = new Error(`ENOTDIR: not a directory, lstat '${p}'`);
        err.code = 'ENOTDIR';
        throw err;
      }
      return fs.lstatSync(p, opts);
    },
  };
  const agents = createSkillAgents({ paths: { home: s.home }, home: s.user, fsx });
  const [claude, codex] = agents.copy(ID, s.installed(), agents.plan(ID));
  assert.equal(claude.status, 'failed');
  assert.ok(claude.reason);
  assert.equal(codex.status, 'copied');
});
