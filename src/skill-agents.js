// Copies of an installed catalog skill in the user's own agents, so it works
// outside foreman too. Plain files are written and nothing of the skill runs.
// A skill that is already there under the same name is never replaced.
// What was written is kept in <foreman home>/skill-copies.json, with a hash
// per file, so removing deletes only copies nobody has changed since.
import { createHash, randomUUID } from 'node:crypto';
import nodeFs from 'node:fs';
import path from 'node:path';
import { fail } from './errors.js';
import { userSkillFolders } from './skills.js';

const sha256 = (data) => createHash('sha256').update(data).digest('hex');

// home: the user's home folder; paths.home is foreman's.
export function createSkillAgents({ paths, home, env = {}, fsx = nodeFs }) {
  const file = path.join(paths.home, 'skill-copies.json');
  // POSIX throws ENOTDIR (not ENOENT) when a parent segment is a file, so
  // throwIfNoEntry alone does not suppress it like Windows does.
  const lstat = (p) => {
    try {
      return fsx.lstatSync(p, { throwIfNoEntry: false });
    } catch (err) {
      if (err?.code === 'ENOTDIR') return undefined;
      throw err;
    }
  };
  const removeDir = (dir) => fsx.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });

  // On Windows a virus scanner can hold files that were just written.
  function rename(from, to) {
    for (let attempt = 0; ; attempt++) {
      try {
        fsx.renameSync(from, to);
        return;
      } catch (err) {
        if (process.platform !== 'win32' || attempt >= 10 || !['EPERM', 'EBUSY', 'EACCES'].includes(err.code)) throw err;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
      }
    }
  }

  // { <id>: [{ agents, dir, files: { <path>: <sha256> } }] }
  function readCopies() {
    let text;
    try {
      text = fsx.readFileSync(file, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return {};
      throw err;
    }
    let all = null;
    try {
      all = JSON.parse(text);
    } catch { /* reported below */ }
    if (!all || typeof all !== 'object' || Array.isArray(all)) throw new Error(`${file} is damaged; delete it to go on (foreman then leaves the copies it made in your agents alone)`);
    return all;
  }

  function writeCopies(id, list) {
    const { [id]: _old, ...others } = readCopies();
    const tmp = `${file}.${randomUUID()}.tmp`;
    fsx.mkdirSync(path.dirname(file), { recursive: true });
    try {
      fsx.writeFileSync(tmp, `${JSON.stringify(list.length ? { ...others, [id]: list } : others, null, 2)}\n`);
      rename(tmp, file);
    } finally {
      fsx.rmSync(tmp, { force: true });
    }
  }

  const recorded = (id) => {
    const all = readCopies();
    return Object.hasOwn(all, id) && Array.isArray(all[id]) ? all[id] : [];
  };

  // Whether a copy still holds exactly the files foreman wrote.
  function unchanged(copy) {
    const want = new Map(Object.entries(copy.files ?? {}));
    const visit = (dir, prefix) => fsx.readdirSync(dir).every((name) => {
      const full = path.join(dir, name);
      const rel = prefix + name;
      const stat = fsx.lstatSync(full);
      if (stat.isDirectory()) return visit(full, `${rel}/`);
      if (!stat.isFile() || want.get(rel) !== sha256(fsx.readFileSync(full))) return false;
      return want.delete(rel);
    });
    try {
      return Boolean(lstat(copy.dir)?.isDirectory()) && visit(copy.dir, '') && want.size === 0;
    } catch {
      return false;
    }
  }

  // new: nothing there; update: foreman's own unchanged copy; taken: anything else.
  function statusOf(id, dir) {
    if (!lstat(dir)) return 'new';
    const mine = recorded(id).find((c) => c.dir === dir);
    return mine && unchanged(mine) ? 'update' : 'taken';
  }

  // Where a copy goes: [{ agents, dir, status }], one item per real folder
  // (some people link one skills folder into several agents), for the agents
  // whose own folder exists.
  function plan(id) {
    const byFolder = new Map();
    for (const { agent, root, dir } of userSkillFolders({ home, env })) {
      if (!fsx.statSync(root, { throwIfNoEntry: false })?.isDirectory()) continue;
      let folder;
      try {
        folder = lstat(dir) ? fsx.realpathSync.native(dir) : path.join(fsx.realpathSync.native(root), path.basename(dir));
      } catch {
        continue; // a link that leads nowhere
      }
      const target = byFolder.get(folder);
      if (target) target.agents.push(agent);
      else byFolder.set(folder, { agents: [agent], dir: path.join(dir, id) });
    }
    return [...byFolder.values()].map((t) => ({ ...t, status: statusOf(id, t.dir) }));
  }

  // The files of an installed skill (verifySkill's answer), checked as they are read.
  function read(id, { dir, manifest }) {
    return manifest.files.map((f) => {
      const data = fsx.readFileSync(path.join(dir, ...f.path.split('/')));
      if (sha256(data) !== f.sha256) throw fail('SKILL_CHANGED', `skill ${id} cannot be used: ${f.path} was changed after the install`);
      return { path: f.path, data, sha256: f.sha256, executable: f.mode === '100755' };
    });
  }

  function write(files, dir, previous) {
    const tmp = path.join(path.dirname(dir), `.foreman-${randomUUID()}`);
    const ready = path.join(tmp, 'new');
    const old = path.join(tmp, 'old');
    let keepBackup = false;
    try {
      for (const f of files) {
        const to = path.join(ready, ...f.path.split('/'));
        fsx.mkdirSync(path.dirname(to), { recursive: true });
        fsx.writeFileSync(to, f.data, { flag: 'wx', mode: f.executable ? 0o755 : 0o644 });
      }
      if (previous) {
        rename(dir, old);
        // Check the directory actually moved, including edits made while staging.
        keepBackup = true;
        if (!unchanged({ ...previous, dir: old })) {
          rename(old, dir);
          keepBackup = false;
          return false;
        }
      } else if (lstat(dir)) return false;
      try {
        rename(ready, dir);
      } catch (err) {
        if (previous) rename(old, dir);
        keepBackup = false;
        throw err;
      }
      keepBackup = false;
      return true;
    } finally {
      if (!keepBackup) try { removeDir(tmp); } catch { /* only untidy */ }
    }
  }

  // Copy to the targets the user was shown (from plan). Returns them with
  // status copied, taken or failed (and the reason).
  function copy(id, installed, targets) {
    const files = read(id, installed);
    const hashes = Object.fromEntries(files.map((f) => [f.path, f.sha256]));
    return targets.map(({ agents, dir, status }) => {
      try {
        // Looked at again: something may have appeared since the plan.
        const previous = status === 'update' && recorded(id).find((c) => c.dir === dir);
        if (status === 'taken' || statusOf(id, dir) !== status || !write(files, dir, previous)) return { agents, dir, status: 'taken' };
        writeCopies(id, [...recorded(id).filter((c) => c.dir !== dir), { agents, dir, files: hashes }]);
        return { agents, dir, status: 'copied' };
      } catch (err) {
        return { agents, dir, status: 'failed', reason: err.message };
      }
    });
  }

  // Delete the copies foreman made. A changed one stays and is the user's from
  // then on. Returns [{ agents, dir, status }]: removed, changed or failed.
  function remove(id) {
    const out = [];
    const left = [];
    const copies = recorded(id);
    for (const c of copies) {
      if (!lstat(c.dir)) continue;
      const item = { agents: c.agents, dir: c.dir };
      if (!unchanged(c)) {
        out.push({ ...item, status: 'changed' });
        continue;
      }
      try {
        removeDir(c.dir);
        out.push({ ...item, status: 'removed' });
      } catch (err) {
        left.push(c);
        out.push({ ...item, status: 'failed', reason: err.message });
      }
    }
    if (copies.length) writeCopies(id, left);
    return out;
  }

  // Retry a partial refresh even when the store is already up to date.
  function updates(id, manifest) {
    const copies = recorded(id);
    return plan(id).filter((t) => {
      if (t.status !== 'update') return false;
      if (!manifest) return true;
      const { files } = copies.find((c) => c.dir === t.dir);
      return Object.keys(files).length !== manifest.files.length || manifest.files.some((f) => files[f.path] !== f.sha256);
    });
  }

  return { plan, updates, copy, remove };
}
