// The skills foreman installed from its catalog, and copies of skills for
// workers. On disk, under foreman's home:
//   skills/<id>/<commit>/manifest.json   where it came from, a hash per file
//   skills/<id>/<commit>/files/          the skill itself
// Installing only reads git objects and writes plain files: there is no
// checkout, so no hook, filter or script of the skill or of the user's git
// configuration runs.
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import nodeFs from 'node:fs';
import path from 'node:path';
import { fail } from './errors.js';
import { run as realRun, which } from './run.js';
import { SKILL_NAME } from './skills.js';

// What a catalog skill may hold.
export const INSTALL_LIMITS = Object.freeze({ files: 200, bytes: 2 * 1024 * 1024 });
// A skill the user already has is their own choice, and some carry fonts or data.
export const LOCAL_LIMITS = Object.freeze({ files: 2000, bytes: 20 * 1024 * 1024 });

const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const OID = /^[0-9a-f]{40}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const MODES = new Set(['100644', '100755']);
const TMP = '.tmp-';
const STALE_MS = 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 120000;
const LOCAL_SKIP = new Set(['.git', 'node_modules']);
// Git reads many GIT_ variables that redirect it or name a program to run, so
// only these pass: certificates and proxies, which some networks cannot do without.
const GIT_KEEP_ENV = new Set(['GIT_SSL_CAINFO', 'GIT_SSL_CAPATH', 'GIT_PROXY_SSL_CAINFO', 'GIT_HTTP_PROXY_AUTHMETHOD', 'GIT_CONFIG_NOSYSTEM']);
const dropEnv = (key) => key === 'SSH_ASKPASS' || (key.startsWith('GIT_') && !GIT_KEEP_ENV.has(key));

// Files an agent or a person could run, for showing before an install.
const SCRIPT_NAME = /\.(?:sh|bash|zsh|fish|ksh|command|ps1|psm1|bat|cmd|com|exe|msi|vbs|wsf|jse?|[mc]js|jsx|[mc]?ts|tsx|pyw?|pyz|rb|pl|php|lua|jar|scpt|applescript)$/i;
const looksRunnable = (file, data) => file.mode === '100755' || SCRIPT_NAME.test(file.path) || data.toString('latin1', 0, 2) === '#!';

const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const blobOid = (data) => createHash('sha1').update(`blob ${data.length}\0`).update(data).digest('hex');

// Catalog entries name a GitHub repository as owner/name.
export function githubUrl(repo) {
  const name = String(repo ?? '');
  if (!/^[A-Za-z0-9][A-Za-z0-9-]*\/(?!\.{1,2}$)[A-Za-z0-9_.-]+$/.test(name)) throw fail('BAD_SKILL', `not a GitHub owner/name: ${name}`);
  return `https://github.com/${name}.git`;
}

// Why a file or folder name is refused, or null. The rules are the strictest
// of the three systems, applied everywhere: a name that is plain text on
// Linux can leave the folder or open a device on Windows, and macOS ignores
// some invisible characters (\p{Cf}), so they could hide a .git.
function badSegment(name) {
  if (!name || name === '.' || name === '..') return 'leaves the skill folder';
  if (/^(?:\.git|git~\d+)$/i.test(name)) return 'is a git folder';
  if (/[\\:*?"<>|\u0000-\u001f\u007f\ufffd]/.test(name) || /\p{Cf}/u.test(name) || /[. ]$/.test(name)) return 'has a character that is not allowed';
  if (/^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/i.test(name)) return 'is a reserved name on Windows';
  return null;
}

function checkRelative(rel, what) {
  if (typeof rel !== 'string') throw fail('BAD_SKILL', `${what}: missing path`);
  for (const segment of rel.split('/')) {
    const why = badSegment(segment);
    if (why) throw fail('BAD_SKILL', `${what}: path ${JSON.stringify(rel)} ${why}`);
  }
}

function checkId(id) {
  if (typeof id !== 'string' || !ID.test(id) || badSegment(id)) throw fail('BAD_SKILL', `not a skill id: ${id}`);
}

function checkEntry(entry) {
  checkId(entry?.id);
  for (const key of ['commit', 'tree']) {
    if (!OID.test(String(entry[key] ?? ''))) throw fail('BAD_SKILL', `${entry.id}: ${key} must be a full 40-character hash`);
  }
  checkRelative(entry.path, entry.id);
}

// Two names that differ only by case or Unicode form are one file on macOS and Windows.
function checkCollisions(files, id) {
  const seen = new Map();
  for (const { path: rel } of files) {
    const segments = rel.split('/');
    for (let i = 1; i <= segments.length; i++) {
      const exact = segments.slice(0, i).join('/');
      const isFile = i === segments.length;
      const key = exact.normalize('NFC').toLowerCase();
      const other = seen.get(key);
      if (other && (isFile || other.isFile || other.exact !== exact)) throw fail('BAD_SKILL', `${id}: ${other.exact} and ${exact} are the same file on some systems`);
      seen.set(key, { exact, isFile });
    }
  }
}

function checkLimits(count, bytes, limits, id) {
  if (count > limits.files) throw fail('BAD_SKILL', `${id}: more than ${limits.files} files`);
  if (bytes > limits.bytes) throw fail('BAD_SKILL', `${id}: larger than ${Math.round(limits.bytes / 1024 / 1024)} MB`);
}

// `git ls-tree -r -l -z` output as [{ path, mode, oid, size }], checked
// before anything is written.
function parseTree(out, id) {
  const files = [];
  let bytes = 0;
  for (const line of out.split('\0').filter(Boolean)) {
    const m = /^(\d{6}) (\w+) ([0-9a-f]{40}) +(\d+|-)\t([\s\S]*)$/.exec(line);
    if (!m) throw fail('BAD_SKILL', `${id}: cannot read the file list`);
    const [, mode, type, oid, size, rel] = m;
    if (mode === '120000') throw fail('BAD_SKILL', `${id}: ${rel} is a symbolic link`);
    if (mode === '160000') throw fail('BAD_SKILL', `${id}: ${rel} is a submodule`);
    if (type !== 'blob' || !MODES.has(mode)) throw fail('BAD_SKILL', `${id}: ${rel} is not a plain file`);
    if (!/^\d+$/.test(size) || !Number.isSafeInteger(Number(size))) throw fail('BAD_SKILL', `${id}: ${rel} has no size`);
    checkRelative(rel, id);
    files.push({ path: rel, mode, oid, size: Number(size) });
    bytes += Number(size);
  }
  if (!files.some((f) => f.path === 'SKILL.md')) throw fail('BAD_SKILL', `${id}: no SKILL.md`);
  checkLimits(files.length, bytes, INSTALL_LIMITS, id);
  checkCollisions(files, id);
  return files;
}

// paths: from config.js (only home is used). The rest is for tests: repoUrl
// maps an entry's repo to what git fetches, allowProtocol is git's list of
// transports, fsx stands in for node:fs.
export function createSkillStore({ paths, run = realRun, repoUrl = githubUrl, allowProtocol = 'https', env = process.env, fsx = nodeFs, now = Date.now }) {
  const root = path.resolve(paths.home, 'skills');

  const lstat = (file) => fsx.lstatSync(file, { throwIfNoEntry: false });
  const realpath = (file) => fsx.realpathSync.native(file);
  const removeDir = (dir) => fsx.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  // A leftover is only untidy: it is never listed, and a later install removes it.
  const discard = (dir) => {
    try { removeDir(dir); } catch { /* see above */ }
  };

  // On Windows a virus scanner can hold a file that was just written.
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

  // Put a finished folder in place of whatever is there; the old one comes back if that fails.
  function swapIn(from, to, tmp) {
    const old = path.join(tmp, 'old');
    const had = Boolean(lstat(to));
    if (had) rename(to, old);
    try {
      rename(from, to);
    } catch (err) {
      // Something else may be there by now; the first error is the one that matters.
      try { if (had) rename(old, to); } catch { /* the caller's cleanup removes it */ }
      throw err;
    }
  }

  function writeNew(dir, rel, data, executable) {
    const file = path.join(dir, ...rel.split('/'));
    fsx.mkdirSync(path.dirname(file), { recursive: true });
    fsx.writeFileSync(file, data, { flag: 'wx', mode: executable ? 0o755 : 0o644 });
  }

  // Every file below dir as [{ path, file, size, ino, executable }]. Throws on a link or anything
  // else that is not a plain file or folder. local: a user's skill, with its own limits, folders
  // to leave out, and names nobody checked yet.
  function walk(dir, { id, local = false }) {
    const files = [];
    let bytes = 0;
    const visit = (folder, prefix) => {
      for (const name of fsx.readdirSync(folder)) {
        if (local && LOCAL_SKIP.has(name.toLowerCase())) continue;
        const rel = prefix + name;
        const file = path.join(folder, name);
        if (local) checkRelative(rel, id);
        const stat = fsx.lstatSync(file);
        if (stat.isSymbolicLink()) throw fail('BAD_SKILL', `${id}: ${rel} is a symbolic link`);
        if (stat.isDirectory()) {
          visit(file, `${rel}/`);
          continue;
        }
        if (!stat.isFile()) throw fail('BAD_SKILL', `${id}: ${rel} is not a plain file`);
        files.push({ path: rel, file, size: stat.size, ino: stat.ino, executable: (stat.mode & 0o111) !== 0 });
        bytes += stat.size;
        if (local) checkLimits(files.length, bytes, LOCAL_LIMITS, id);
      }
    };
    visit(dir, '');
    if (local) checkCollisions(files, id);
    return files;
  }

  // The contents of files found by walk, with the byte limit applied to what is
  // read: a file can grow, or be swapped for a link, after walk looked at it.
  // The open file must be the one walk saw, which also catches a swapped parent
  // folder and systems without O_NOFOLLOW (Windows).
  function readFiles(files, id) {
    const { O_RDONLY, O_NOFOLLOW = 0, O_NONBLOCK = 0 } = fsx.constants;
    let total = 0;
    return files.map((f) => {
      const changed = () => fail('BAD_SKILL', `${id}: ${f.path} changed while it was read`);
      let fd;
      try {
        fd = fsx.openSync(f.file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
      } catch (err) {
        throw err.code === 'ELOOP' || err.code === 'ENOENT' ? changed() : err;
      }
      try {
        const stat = fsx.fstatSync(fd);
        if (!stat.isFile() || stat.ino !== f.ino) throw changed();
        const chunks = [];
        for (;;) {
          const chunk = Buffer.allocUnsafe(64 * 1024);
          const n = fsx.readSync(fd, chunk, 0, chunk.length, null);
          if (!n) break;
          total += n;
          checkLimits(files.length, total, LOCAL_LIMITS, id);
          chunks.push(chunk.subarray(0, n));
        }
        return { path: f.path, data: Buffer.concat(chunks), executable: f.executable };
      } finally {
        fsx.closeSync(fd);
      }
    });
  }

  // A folder of the store itself, not a link to one somewhere else.
  const isFolder = (dir) => Boolean(lstat(dir)?.isDirectory());

  function readManifest(id, commit) {
    const version = path.join(root, id, commit);
    const file = path.join(version, 'manifest.json');
    if (!isFolder(path.join(root, id)) || !isFolder(version) || !lstat(file)?.isFile()) return null;
    let manifest;
    try {
      manifest = JSON.parse(fsx.readFileSync(file, 'utf8'));
    } catch {
      return null;
    }
    const valid = manifest?.id === id && manifest.commit === commit && OID.test(String(manifest.tree))
      && Array.isArray(manifest.files) && manifest.files.some((f) => f?.path === 'SKILL.md')
      && manifest.files.every((f) => typeof f?.path === 'string' && !f.path.split('/').some(badSegment)
        && Number.isSafeInteger(f.size) && f.size >= 0 && SHA256.test(String(f.sha256)) && MODES.has(f.mode));
    if (!valid) return null;
    const entry = manifest.catalogEntry;
    if (entry && (entry.id !== id || entry.commit !== commit || entry.tree !== manifest.tree
      || entry.repo !== manifest.repo || entry.path !== manifest.path || !Number.isSafeInteger(entry.revision))) return null;
    try {
      checkCollisions(manifest.files, id);
    } catch {
      return null;
    }
    return manifest;
  }

  // The commits on disk for an id, the last installed first. Normally there is one.
  function versions(id) {
    if (!isFolder(path.join(root, id))) return [];
    let names;
    try {
      names = fsx.readdirSync(path.join(root, id));
    } catch {
      return [];
    }
    const at = new Map(names.filter((n) => OID.test(n)).map((n) => [n, String(readManifest(id, n)?.installedAt ?? '')]));
    return [...at.keys()].sort((a, b) => (at.get(a) < at.get(b) ? 1 : at.get(a) > at.get(b) ? -1 : 0));
  }

  function verifyVersion(id, commit, tree = null) {
    const bad = (reason) => ({ ok: false, reason, dir: null, manifest: null });
    for (const dir of [path.join(root, id), path.join(root, id, commit)]) {
      if (lstat(dir) && !isFolder(dir)) return bad(`${dir} is a link or a file, not a folder`);
    }
    const manifest = readManifest(id, commit);
    if (!manifest) return bad('its manifest is missing or damaged');
    if (tree && manifest.tree !== tree) return bad('it is not the version in the catalog');
    const dir = path.join(root, id, commit, 'files');
    try {
      if (!isFolder(dir)) return bad('its files are missing');
      const want = new Map(manifest.files.map((f) => [f.path, f]));
      for (const f of walk(dir, { id })) {
        const known = want.get(f.path);
        if (!known) return bad(`${f.path} was added after the install`);
        if (f.size !== known.size || sha256(fsx.readFileSync(f.file)) !== known.sha256) return bad(`${f.path} was changed after the install`);
        want.delete(f.path);
      }
      if (want.size) return bad(`${[...want.keys()][0]} is missing`);
    } catch (err) {
      return bad(err.message);
    }
    return { ok: true, reason: null, dir, manifest };
  }

  // Whether an installed skill is still what was installed: { ok, reason, dir, manifest }.
  // Pass the catalog entry (or its commit and tree) to also require that version.
  function verifySkill(id, { commit = null, tree = null } = {}) {
    checkId(id);
    const found = versions(id);
    const linked = lstat(path.join(root, id)) && !isFolder(path.join(root, id));
    if (linked) return { ok: false, reason: 'its folder in the store is a link or a file', dir: null, manifest: null };
    if (!found.length) return { ok: false, reason: 'it is not installed', dir: null, manifest: null };
    if (commit && !found.includes(commit)) return { ok: false, reason: 'another version of it is installed', dir: null, manifest: null };
    return verifyVersion(id, commit ?? found[0], tree);
  }

  // One item per installed skill; ok false (with the reason) for one that was changed or damaged.
  function listInstalled() {
    let ids;
    try {
      ids = fsx.readdirSync(root);
    } catch {
      return [];
    }
    const out = [];
    for (const id of ids.filter((n) => ID.test(n)).sort()) {
      const [commit] = versions(id);
      if (!commit) continue;
      const { ok, reason, dir, manifest } = verifyVersion(id, commit);
      out.push({ id, commit, ok, reason, dir, repo: manifest?.repo ?? null, tree: manifest?.tree ?? null, license: manifest?.license ?? null, files: manifest?.files.length ?? null });
    }
    return out;
  }

  // True when there was something to remove. Moved aside first, so a removal
  // cut short does not leave a damaged skill in the list.
  function removeSkill(id) {
    checkId(id);
    const dir = path.join(root, id);
    if (!lstat(dir)) return false;
    const tmp = path.join(root, TMP + randomUUID());
    rename(dir, tmp);
    discard(tmp);
    return true;
  }

  function removeStale() {
    for (const name of fsx.readdirSync(root).filter((n) => n.startsWith(TMP))) {
      const dir = path.join(root, name);
      const stat = lstat(dir);
      if (stat && now() - stat.mtimeMs > STALE_MS) discard(dir);
    }
  }

  function gitIn(dir) {
    const gitEnv = Object.fromEntries(Object.entries(env).filter(([key]) => !dropEnv(key.toUpperCase())));
    Object.assign(gitEnv, { GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_ALLOW_PROTOCOL: allowProtocol, GIT_NO_REPLACE_OBJECTS: '1' });
    // The user's and the system's git config are still read: without their http.proxy and
    // http.sslCAInfo a fetch fails on some networks (and with Git for Windows). The settings in
    // them that name a program are emptied here; ssh and git:// are not allowed at all.
    const base = [
      '-C', dir,
      '-c', 'core.autocrlf=false',
      '-c', `core.hooksPath=${path.join(dir, 'no-hooks').replace(/\\/g, '/')}`,
      '-c', 'core.fsmonitor=false',
      '-c', 'core.sshCommand=',
      '-c', 'core.gitProxy=',
      '-c', 'core.askPass=',
      '-c', 'credential.helper=',
      '-c', 'fetch.fsckObjects=true',
      '-c', 'init.defaultObjectFormat=sha1',
      '-c', 'protocol.version=2',
      // Background maintenance would run on, and hold files in a folder about to be removed.
      '-c', 'gc.auto=0',
      '-c', 'maintenance.auto=false',
    ];
    return {
      async text(args) {
        const res = await run('git', [...base, ...args], { env: gitEnv, timeoutMs: FETCH_TIMEOUT_MS });
        if (res.code !== 0) throw fail('SKILL_FETCH', `git ${args[0]} failed: ${res.timedOut ? 'timed out' : (res.stderr || res.stdout).trim()}`);
        return res.stdout;
      },
      // The raw contents of blobs, in order. Not through run(), which decodes
      // output as text and so breaks binary files.
      blobs(oids, bytes) {
        return new Promise((resolve, reject) => {
          const child = execFile(which('git', { env: gitEnv }) ?? 'git', [...base, 'cat-file', '--batch'], {
            env: gitEnv, encoding: 'buffer', windowsHide: true, timeout: FETCH_TIMEOUT_MS, maxBuffer: bytes + oids.length * 100 + 1024,
          }, (err, stdout) => {
            if (err) {
              reject(fail('SKILL_FETCH', `git cat-file failed: ${err.message}`));
              return;
            }
            const out = [];
            let at = 0;
            for (const oid of oids) {
              const eol = stdout.indexOf(10, at);
              const m = eol < 0 ? null : /^([0-9a-f]{40}) blob (\d+)$/.exec(stdout.toString('latin1', at, eol));
              const data = m ? stdout.subarray(eol + 1, eol + 1 + Number(m[2])) : null;
              if (!data || blobOid(data) !== oid) {
                reject(fail('BAD_SKILL', `git object ${oid} is missing or damaged`));
                return;
              }
              out.push(data);
              at = eol + 1 + data.length + 1;
            }
            resolve(out);
          });
          child.stdin.on('error', () => {});
          child.stdin.end(`${oids.join('\n')}\n`);
        });
      },
    };
  }

  // Fetch a catalog entry ({ id, repo, commit, path, tree, license }) and put
  // it in the store. Resolves to verifySkill's answer; throws, leaving nothing
  // behind, when anything about it is not as the catalog says. confirm, when
  // given, is awaited with what would be installed: { files, count, bytes,
  // scripts }, files and scripts being lists of { path, size, mode }. Any answer
  // but a true one throws DECLINED. Not asked when this version is already there.
  async function installSkill(entry, { confirm = null, revision = null } = {}) {
    checkEntry(entry);
    const { id, commit, tree } = entry;
    const url = repoUrl(entry.repo);
    const home = path.join(root, id);
    const dest = path.join(home, commit);
    const present = verifyVersion(id, commit, tree);
    if (present.ok) return present;
    const checkHome = () => {
      if (lstat(home) && !isFolder(home)) throw fail('BAD_SKILL', `${home} is a link or a file, not a folder; remove it first`);
    };
    checkHome();

    const madeRoot = !lstat(root);
    fsx.mkdirSync(root, { recursive: true });
    removeStale();
    // In the store itself: a rename from the system's temp folder fails across drives.
    const tmp = path.join(root, TMP + randomUUID());
    // rmdir only removes an empty folder: one that holds a skill stays.
    const removeEmpty = (dir) => {
      try { fsx.rmdirSync(dir); } catch { /* in use, or was never made */ }
    };
    const cleanUp = () => {
      discard(tmp);
      removeEmpty(home);
      if (madeRoot) removeEmpty(root);
    };
    try {
      const repo = path.join(tmp, 'repo');
      fsx.mkdirSync(repo, { recursive: true });
      const git = gitIn(repo);
      await git.text(['init', '--quiet', '--bare', '--template=', '.']);
      await git.text(['fetch', '--quiet', '--depth', '1', '--no-tags', '--no-recurse-submodules', '--', url, commit]);
      const found = (await git.text(['rev-parse', '--verify', `${commit}:${entry.path}`])).trim();
      if (found !== tree) throw fail('BAD_SKILL', `${id}: the content is not what the catalog lists (tree ${found}, expected ${tree})`);
      if ((await git.text(['cat-file', '-t', tree])).trim() !== 'tree') throw fail('BAD_SKILL', `${id}: ${entry.path} is not a folder`);
      const files = parseTree(await git.text(['ls-tree', '-r', '-l', '-z', '--full-tree', tree]), id);
      const contents = await git.blobs(files.map((f) => f.oid), files.reduce((sum, f) => sum + f.size, 0));
      checkLimits(contents.length, contents.reduce((sum, data) => sum + data.length, 0), INSTALL_LIMITS, id);

      if (confirm) {
        // The contents are in memory, so nothing is on disk while a person decides,
        // even if they end foreman at the question.
        cleanUp();
        const listed = files.map(({ path: rel, size, mode }) => ({ path: rel, size, mode }));
        const answer = await confirm({
          files: listed, count: listed.length, bytes: listed.reduce((sum, f) => sum + f.size, 0), scripts: listed.filter((f, i) => looksRunnable(f, contents[i])),
        });
        if (!answer) throw fail('DECLINED', `${id} was not installed: not confirmed`);
        checkHome();
      }

      const ready = path.join(tmp, 'ready');
      files.forEach((f, i) => writeNew(path.join(ready, 'files'), f.path, contents[i], f.mode === '100755'));
      const manifest = {
        ...(revision ? { catalogEntry: { ...entry, revision } } : {}),
        id, repo: entry.repo, commit, path: entry.path, tree, license: entry.license ?? null, installedAt: new Date(now()).toISOString(),
        files: files.map((f, i) => ({ path: f.path, size: contents[i].length, mode: f.mode, sha256: sha256(contents[i]) })),
      };
      fsx.writeFileSync(path.join(ready, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

      fsx.mkdirSync(home, { recursive: true });
      // Another foreman may have installed it meanwhile; a damaged copy is replaced.
      if (!verifyVersion(id, commit, tree).ok) {
        try {
          swapIn(ready, dest, tmp);
        } catch (err) {
          if (!verifyVersion(id, commit, tree).ok) throw err;
        }
      }
    } finally {
      cleanUp();
    }
    const installed = verifyVersion(id, commit, tree);
    if (!installed.ok) throw fail('BAD_SKILL', `${id}: ${installed.reason}`);
    for (const old of versions(id)) if (old !== commit) discard(path.join(home, old));
    return installed;
  }

  // Where a path below base (the store) points: { id, commit }, or null for a path elsewhere.
  function inStore(base, from) {
    const rel = path.relative(base, from);
    if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null;
    const [id, commit, files, ...rest] = rel.split(path.sep);
    if (!ID.test(id) || !OID.test(commit ?? '') || (files ?? 'files') !== 'files' || rest.length) throw fail('BAD_SKILL', `${from} is not an installed skill`);
    return { id, commit };
  }

  // [{ path, data, executable }] of an installed skill. The bytes returned are
  // the ones checked, so a change after verifySkill does not get through.
  function readInstalled(id, commit) {
    const checked = commit ? verifyVersion(id, commit) : verifySkill(id);
    if (!checked.ok) throw fail('SKILL_CHANGED', `skill ${id} cannot be used: ${checked.reason}`);
    return checked.manifest.files.map((f) => {
      const data = fsx.readFileSync(path.join(checked.dir, ...f.path.split('/')));
      if (sha256(data) !== f.sha256) throw fail('SKILL_CHANGED', `skill ${id} cannot be used: ${f.path} was changed after the install`);
      return { path: f.path, data, executable: f.mode === '100755' };
    });
  }

  // The same for a skill the user has: its folder, its SKILL.md, or a single
  // Markdown file (pi and opencode keep some next to each other in one folder).
  function readLocal(from, id) {
    const isFile = fsx.statSync(from).isFile();
    if (isFile && path.basename(from) !== 'SKILL.md') {
      if (!/\.md$/i.test(from)) throw fail('BAD_SKILL', `${id}: ${from} is not a skill`);
      const file = realpath(from);
      const { size, ino } = fsx.lstatSync(file);
      checkLimits(1, size, LOCAL_LIMITS, id);
      return readFiles([{ path: 'SKILL.md', file, ino, executable: false }], id);
    }
    // The folder itself may be a link: some installers link one copy into every agent's folder.
    const dir = realpath(isFile ? path.dirname(from) : from);
    if (!fsx.existsSync(path.join(dir, 'SKILL.md'))) throw fail('BAD_SKILL', `${id}: no SKILL.md in ${from}`);
    return readFiles(walk(dir, { id, local: true }), id);
  }

  // Copy a skill to <worktree>/.foreman/skills/<id>/, replacing an earlier
  // copy. from: the path listSkills gives, a skill folder, or a path in the
  // store; left out, the installed skill with this id. Returns { id, dir, file, files }.
  function copySkill({ from = null, worktree, id }) {
    const name = String(id ?? '').replace(/:/g, '-');
    if (!SKILL_NAME.test(name) || badSegment(name)) throw fail('BAD_SKILL', `not a skill name: ${id}`);
    let files;
    if (from) {
      if (!fsx.existsSync(from)) throw fail('BAD_SKILL', `${id}: ${from} does not exist`);
      const source = path.resolve(from);
      const at = path.basename(source) === 'SKILL.md' ? path.dirname(source) : source;
      // By name first: a link inside the store must not pass for a skill of the user's.
      const stored = inStore(root, at) ?? (lstat(root) ? inStore(realpath(root), realpath(at)) : null);
      files = stored ? readInstalled(stored.id, stored.commit) : readLocal(source, id);
    } else {
      files = readInstalled(id, null);
    }

    if (!isFolder(worktree)) throw fail('BAD_SKILL', `worktree ${worktree} is not a folder`);
    const parent = path.join(worktree, '.foreman', 'skills');
    const dir = path.join(parent, name);
    const tmp = path.join(parent, TMP + randomUUID());
    // A repository can track .foreman as a link; following it would write outside the worktree.
    const checkPlaces = () => {
      for (const place of [path.dirname(parent), parent, dir]) {
        if (lstat(place) && !isFolder(place)) throw fail('BAD_SKILL', `${place} is a link or a file, not a folder; the skill was not copied`);
      }
    };
    // Again once the working folder exists, and before the last move: a folder may have been
    // swapped for a link meanwhile. Node cannot hold a folder open, so this narrows the gap
    // to an instant; it does not close it.
    const checkInside = () => {
      checkPlaces();
      let real = null;
      try { real = realpath(tmp); } catch { /* moved away */ }
      if (!real || path.relative(path.join(realpath(worktree), '.foreman', 'skills', path.basename(tmp)), real) !== '') {
        throw fail('BAD_SKILL', `${parent} was moved or leads out of the worktree; the skill was not copied`);
      }
    };
    checkPlaces();
    try {
      fsx.mkdirSync(tmp, { recursive: true });
      checkInside();
      const ready = path.join(tmp, 'ready');
      for (const f of files) writeNew(ready, f.path, f.data, f.executable);
      checkInside();
      swapIn(ready, dir, tmp);
    } finally {
      discard(tmp);
    }
    return { id, dir, file: path.join(dir, 'SKILL.md'), files: files.length };
  }

  return { installSkill, verifySkill, copySkill, removeSkill, listInstalled };
}
