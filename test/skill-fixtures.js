// A catalog skill put into a temporary foreman home by hand, the way the store
// keeps it, so tests need no network. Not a test file itself.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getSkill } from '../src/skill-catalog.js';
import { makeTempDir } from './git-repo.js';

export const SKILL_TEXT = '---\nname: demo\ndescription: A demo\n---\nDo the thing.\n';

export function tempDir(t, prefix = 'foreman-skills-') {
  const dir = makeTempDir(prefix);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  return dir;
}

export function writeTree(dir, files) {
  for (const [name, data] of Object.entries(files)) {
    const file = path.join(dir, ...name.split('/'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data);
  }
}

// Returns the folder with the skill's files.
export function seedSkill(home, id, files = { 'SKILL.md': SKILL_TEXT, 'scripts/run.sh': 'exit 1\n' }) {
  const { repo, commit, path: from, tree, license } = getSkill(id);
  const version = path.join(home, 'skills', id, commit);
  const dir = path.join(version, 'files');
  writeTree(dir, files);
  fs.writeFileSync(path.join(version, 'manifest.json'), JSON.stringify({
    id, repo, commit, path: from, tree, license, installedAt: '2026-12-23T00:00:00.000Z',
    files: Object.entries(files).map(([name, data]) => ({ path: name, size: Buffer.byteLength(data), mode: '100644', sha256: createHash('sha256').update(data).digest('hex') })),
  }));
  return dir;
}

export function readAll(dir, prefix = '') {
  const out = {};
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) Object.assign(out, readAll(path.join(dir, e.name), `${prefix}${e.name}/`));
    else out[prefix + e.name] = fs.readFileSync(path.join(dir, e.name), 'utf8');
  }
  return out;
}
