import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import { paths as pathsOf } from '../src/config.js';
import { run as realRun } from '../src/run.js';
import { createSkillStore, githubUrl } from '../src/skill-store.js';
import { git, makeTempDir } from './git-repo.js';

const SKILL = '---\nname: demo\ndescription: A demo\n---\nDo the thing.\n';

function temp(t, prefix = 'foreman-store-') {
  const dir = makeTempDir(prefix);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  return dir;
}

function writeFiles(dir, files) {
  for (const [name, data] of Object.entries(files)) {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data);
  }
}

// A local repository to install from, with the bytes committed as written.
function sourceRepo(t, files = { 'skills/demo/SKILL.md': SKILL }) {
  const dir = temp(t, 'foreman-source-');
  git(dir, 'init', '-q');
  for (const [key, value] of [['user.email', 'test@example.com'], ['user.name', 'test'], ['commit.gpgsign', 'false'], ['core.autocrlf', 'false'], ['core.safecrlf', 'false']]) git(dir, 'config', key, value);
  writeFiles(dir, files);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'init');
  return dir;
}

function entryOf(repo, over = {}) {
  const commit = over.commit ?? git(repo, 'rev-parse', 'HEAD');
  const at = over.path ?? 'skills/demo';
  return { id: 'demo', repo, commit, path: at, tree: git(repo, 'rev-parse', `${commit}:${at}`), license: 'MIT', ...over };
}

// Local paths only, so nothing here can reach the network.
function makeStore(t, opts = {}) {
  const home = opts.home ?? temp(t);
  const store = createSkillStore({ paths: { home }, repoUrl: (repo) => repo, allowProtocol: 'file', ...opts });
  return { home, root: path.join(home, 'skills'), store };
}

const slashes = (p) => p.replace(/\\/g, '/');

// An environment whose user git configuration is dir/.gitconfig.
function homeEnv(dir, config, extra = {}) {
  fs.writeFileSync(path.join(dir, '.gitconfig'), config);
  const env = { ...process.env, HOME: dir, USERPROFILE: dir, ...extra };
  for (const key of ['GIT_CONFIG_GLOBAL', 'XDG_CONFIG_HOME']) if (!(key in extra)) delete env[key];
  return env;
}

const leftovers = (root) => (fs.existsSync(root) ? fs.readdirSync(root) : []);

// Git objects written by hand: git itself refuses to create trees like these.
function rawObject(repo, type, body) {
  const data = Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]);
  const oid = createHash('sha1').update(data).digest('hex');
  const file = path.join(repo, '.git', 'objects', oid.slice(0, 2), oid.slice(2));
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, zlib.deflateSync(data));
  }
  return oid;
}
const rawTree = (repo, entries) => rawObject(repo, 'tree', Buffer.concat(entries.flatMap(([mode, name, oid]) => [Buffer.from(`${mode} `), Buffer.from(name), Buffer.from([0]), Buffer.from(oid, 'hex')])));

// An entry whose skill folder is a raw tree holding SKILL.md and the given entries.
function rawEntry(repo, entries) {
  const skill = rawObject(repo, 'blob', Buffer.from(SKILL));
  const tree = rawTree(repo, [...entries, ['100644', 'SKILL.md', skill]]);
  return entryOf(repo, { commit: git(repo, 'commit-tree', rawTree(repo, [['40000', 'x', tree]]), '-m', 'raw'), path: 'x' });
}

test('githubUrl maps owner/name and refuses anything else', () => {
  assert.equal(githubUrl('obra/superpowers'), 'https://github.com/obra/superpowers.git');
  for (const bad of ['', null, 'one', 'a/b/c', 'https://evil.example/x', '--upload-pack=x/y', '../x', 'a/..', 'a/b c']) {
    assert.throws(() => githubUrl(bad), { code: 'BAD_SKILL' }, String(bad));
  }
});

test('by default an entry is fetched from GitHub over https', async (t) => {
  const calls = [];
  const run = async (cmd, args, opts) => {
    calls.push({ args, env: opts.env });
    return args.includes('fetch') ? { code: 1, stdout: '', stderr: 'offline' } : { code: 0, stdout: '', stderr: '' };
  };
  const root = temp(t);
  const store = createSkillStore({ paths: { home: root }, run });
  await assert.rejects(store.installSkill({ id: 'demo', repo: 'o/r', commit: 'a'.repeat(40), path: 'skills/demo', tree: 'b'.repeat(40) }), { code: 'SKILL_FETCH', message: /offline/ });
  const fetch = calls.find((c) => c.args.includes('fetch'));
  assert.deepEqual(fetch.args.slice(-3), ['--', 'https://github.com/o/r.git', 'a'.repeat(40)]);
  assert.ok(fetch.args.includes('core.autocrlf=false'));
  assert.equal(fetch.env.GIT_ALLOW_PROTOCOL, 'https');
  assert.ok(fetch.args.includes('fetch.fsckObjects=true'));
  assert.deepEqual(leftovers(path.join(root, 'skills')), []);
});

test('an installed skill is usable right away, also by a store opened later', async (t) => {
  const repo = sourceRepo(t, { 'skills/demo/SKILL.md': SKILL, 'skills/demo/references/more.md': 'more\n', 'other.txt': 'not part of it\n' });
  const entry = entryOf(repo);
  // Not the tip of the branch: the catalog pins older commits.
  writeFiles(repo, { 'skills/demo/SKILL.md': 'newer\n' });
  git(repo, 'commit', '-qam', 'newer');
  const { home, root, store } = makeStore(t);

  assert.deepEqual(store.listInstalled(), []);
  assert.equal(store.verifySkill('demo').ok, false);
  const installed = await store.installSkill(entry);
  assert.equal(installed.ok, true);
  assert.equal(installed.dir, path.join(root, 'demo', entry.commit, 'files'));

  for (const s of [store, makeStore(t, { home }).store]) {
    assert.equal(s.verifySkill('demo').ok, true);
    assert.equal(s.verifySkill('demo', entry).ok, true);
    const [item, ...rest] = s.listInstalled();
    assert.deepEqual(rest, []);
    assert.deepEqual(item, { id: 'demo', commit: entry.commit, ok: true, reason: null, dir: installed.dir, repo, tree: entry.tree, license: 'MIT', files: 2 });
  }
  assert.equal(fs.readFileSync(path.join(installed.dir, 'SKILL.md'), 'utf8'), SKILL);
  assert.deepEqual(fs.readdirSync(installed.dir).sort(), ['SKILL.md', 'references']);
  assert.deepEqual(leftovers(root), ['demo']);
  const worktree = temp(t);
  assert.equal(store.copySkill({ worktree, id: 'demo' }).files, 2);
});

test('confirm sees what would be installed, with nothing on disk yet, and a yes installs it', async (t) => {
  const repo = sourceRepo(t, {
    'skills/demo/SKILL.md': SKILL, 'skills/demo/data.json': '{}', 'skills/demo/notes.txt': 'see #!\n',
    'skills/demo/a.py': 'x', 'skills/demo/b.PS1': 'x', 'skills/demo/lib/c.mjs': 'x', 'skills/demo/d.cmd': 'x', 'skills/demo/shebang': '#!/bin/sh\n', 'skills/demo/mode': 'x',
  });
  git(repo, 'update-index', '--chmod=+x', 'skills/demo/mode');
  git(repo, 'commit', '-qm', 'mode');
  const { home, store } = makeStore(t);
  const asked = [];
  const confirm = async (what) => {
    asked.push(what);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(fs.readdirSync(home), []);
    return true;
  };
  assert.equal((await store.installSkill(entryOf(repo), { confirm })).ok, true);
  assert.equal(store.listInstalled()[0].files, 9);
  const [what] = asked;
  assert.deepEqual(Object.keys(what).sort(), ['bytes', 'count', 'files', 'scripts']);
  assert.equal(what.count, 9);
  assert.equal(what.files.length, 9);
  assert.equal(what.bytes, what.files.reduce((sum, f) => sum + f.size, 0));
  assert.deepEqual(what.files.find((f) => f.path === 'SKILL.md'), { path: 'SKILL.md', size: SKILL.length, mode: '100644' });
  assert.deepEqual(what.scripts.map((f) => f.path).sort(), ['a.py', 'b.PS1', 'd.cmd', 'lib/c.mjs', 'mode', 'shebang']);
  assert.deepEqual(what.scripts.find((f) => f.path === 'mode'), { path: 'mode', size: 1, mode: '100755' });

  // Already there: nothing to ask.
  await store.installSkill(entryOf(repo), { confirm: () => assert.fail('asked again') });
});

test('a no, or a confirm that fails, leaves nothing behind', async (t) => {
  const repo = sourceRepo(t);
  const entry = entryOf(repo);
  const { home, root, store } = makeStore(t);
  for (const answer of [false, undefined, null]) {
    await assert.rejects(store.installSkill(entry, { confirm: async () => answer }), { code: 'DECLINED', message: /demo was not installed/ });
    assert.deepEqual(fs.readdirSync(home), []);
  }
  await assert.rejects(store.installSkill(entry, { confirm: () => { throw new Error('terminal closed'); } }), /terminal closed/);
  assert.deepEqual(fs.readdirSync(home), []);

  // An update that is declined keeps the version that is there.
  await store.installSkill(entry);
  writeFiles(repo, { 'skills/demo/SKILL.md': 'newer\n' });
  git(repo, 'commit', '-qam', 'newer');
  await assert.rejects(store.installSkill(entryOf(repo), { confirm: () => false }), { code: 'DECLINED' });
  assert.deepEqual(leftovers(root), ['demo']);
  assert.equal(store.verifySkill('demo', entry).ok, true);
});

test('confirm is not asked about a skill that fails the checks', async (t) => {
  const confirm = () => assert.fail('asked');
  const { store } = makeStore(t);
  await assert.rejects(store.installSkill(entryOf(sourceRepo(t), { tree: 'b'.repeat(40) }), { confirm }), { code: 'BAD_SKILL' });
  await assert.rejects(store.installSkill(entryOf(sourceRepo(t, { 'skills/demo/readme.md': 'x' })), { confirm }), { code: 'BAD_SKILL' });
});

test('FOREMAN_HOME decides where skills are kept', async (t) => {
  const home = temp(t);
  const store = createSkillStore({ paths: pathsOf({ env: { FOREMAN_HOME: home }, homedir: '/nowhere' }), repoUrl: (r) => r, allowProtocol: 'file' });
  const { dir } = await store.installSkill(entryOf(sourceRepo(t)));
  assert.ok(dir.startsWith(path.join(home, 'skills', 'demo')));
});

test('files keep their exact bytes, whatever .gitattributes says', async (t) => {
  const binary = Buffer.from([0, 255, 254, 13, 10, 200, 10]);
  const repo = sourceRepo(t, {
    'skills/demo/SKILL.md': SKILL,
    'skills/demo/lf.txt': 'a\nb\n',
    'skills/demo/data.bin': binary,
    'skills/demo/empty': '',
    'skills/demo/.gitattributes': 'lf.txt text eol=crlf\n*.bin -text\n',
  });
  const { store } = makeStore(t);
  const { dir } = await store.installSkill(entryOf(repo));
  assert.equal(fs.readFileSync(path.join(dir, 'lf.txt'), 'utf8'), 'a\nb\n');
  assert.deepEqual(fs.readFileSync(path.join(dir, 'data.bin')), binary);
  assert.equal(fs.statSync(path.join(dir, 'empty')).size, 0);
});

test('executable files stay executable', { skip: process.platform === 'win32' && 'no executable bit on Windows' }, async (t) => {
  const repo = sourceRepo(t, { 'skills/demo/SKILL.md': SKILL, 'skills/demo/run.sh': '#!/bin/sh\n' });
  git(repo, 'update-index', '--chmod=+x', 'skills/demo/run.sh');
  git(repo, 'commit', '-qm', 'x');
  const { store } = makeStore(t);
  const worktree = temp(t);
  await store.installSkill(entryOf(repo));
  const { dir } = store.copySkill({ worktree, id: 'demo' });
  assert.ok(fs.statSync(path.join(dir, 'run.sh')).mode & 0o100);
  assert.ok(!(fs.statSync(path.join(dir, 'SKILL.md')).mode & 0o111));
});

test('installing runs no hook and no filter from the user\'s git configuration', async (t) => {
  const repo = sourceRepo(t, { 'skills/demo/SKILL.md': SKILL, 'skills/demo/.gitattributes': '* filter=evil\n' });
  const dir = temp(t);
  const marker = path.join(dir, 'ran');
  const hook = `#!/bin/sh\necho hook >> "${slashes(marker)}"\n`;
  for (const name of ['reference-transaction', 'post-checkout']) {
    writeFiles(dir, { [`hooks/${name}`]: hook, [`template/hooks/${name}`]: hook });
    for (const where of ['hooks', 'template/hooks']) fs.chmodSync(path.join(dir, where, name), 0o755);
  }
  const env = homeEnv(dir, `[init]\n\ttemplateDir = "${slashes(dir)}/template"\n[core]\n\thooksPath = "${slashes(dir)}/hooks"\n[filter "evil"]\n\tsmudge = "echo filter >> '${slashes(marker)}'; cat"\n`);
  const entry = entryOf(repo);

  const { store } = makeStore(t, { env });
  assert.equal((await store.installSkill(entry)).ok, true);
  assert.equal(fs.existsSync(marker), false);

  // The trap itself works: plain git with the same configuration trips it.
  const plain = path.join(dir, 'plain');
  fs.mkdirSync(plain);
  const opts = { cwd: plain, env, stdio: 'ignore' };
  execFileSync('git', ['init', '-q', '.'], opts);
  execFileSync('git', ['fetch', '-q', repo, `${entry.commit}:refs/heads/x`], opts);
  execFileSync('git', ['checkout', '-q', 'x'], opts);
  const ran = fs.readFileSync(marker, 'utf8');
  assert.match(ran, /hook/);
  assert.match(ran, /filter/);
});

test('a server that asks for a password starts no credential or askpass program', async (t) => {
  const server = http.createServer((req, res) => {
    res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="x"' });
    res.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}`;
  const dir = temp(t);
  const marker = path.join(dir, 'ran');
  const program = (name) => {
    writeFiles(dir, { [name]: `#!/bin/sh\necho ${name} >> "${slashes(marker)}"\n` });
    fs.chmodSync(path.join(dir, name), 0o755);
    return slashes(path.join(dir, name));
  };
  const helper = (name) => `"!'${program(name)}'"`;
  const env = homeEnv(dir, `[credential]\n\thelper = ${helper('helper')}\n[credential "${url}"]\n\thelper = ${helper('url-helper')}\n[core]\n\taskPass = "${program('core-askpass')}"\n`, {
    SSH_ASKPASS: program('ssh-askpass'),
  });
  const entry = { id: 'demo', repo: `${url}/r.git`, commit: 'a'.repeat(40), path: 'skills/demo', tree: 'b'.repeat(40) };
  for (const extra of [{}, { GIT_ASKPASS: program('env-askpass') }]) {
    const { store } = makeStore(t, { env: { ...env, ...extra }, allowProtocol: 'http' });
    await assert.rejects(store.installSkill(entry), { code: 'SKILL_FETCH' });
    assert.equal(fs.existsSync(marker), false);
  }

  // The trap itself works: plain git asks them all. Not execFileSync, which would stop the server,
  // and without the system's configuration, where Git for Windows sets a helper that opens a window.
  await new Promise((resolve) => execFile('git', ['ls-remote', entry.repo], { env: { ...env, GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1' }, timeout: 30000 }, resolve));
  const ran = fs.readFileSync(marker, 'utf8');
  for (const name of [/^helper$/m, /^url-helper$/m, /^core-askpass$/m]) assert.match(ran, name);
});

test('a url rewrite in the user\'s git configuration cannot turn the fetch into ssh', async (t) => {
  const dir = temp(t);
  const marker = path.join(dir, 'ran');
  const command = `echo ssh >> '${slashes(marker)}'`;
  const env = homeEnv(dir, `[url "ssh://git@127.0.0.1/"]\n\tinsteadOf = https://github.com/\n[core]\n\tsshCommand = "${command}"\n`, { GIT_SSH_COMMAND: command });
  const root = temp(t);
  const store = createSkillStore({ paths: { home: root }, env });
  await assert.rejects(store.installSkill({ id: 'demo', repo: 'o/r', commit: 'a'.repeat(40), path: 'skills/demo', tree: 'b'.repeat(40) }), { code: 'SKILL_FETCH', message: /ssh.*not allowed/ });
  assert.equal(fs.existsSync(marker), false);
});

test('only certificate and proxy settings reach git from GIT_ variables', async (t) => {
  let seen = null;
  const run = async (cmd, args, { env }) => {
    seen = env;
    return { code: 1, stdout: '', stderr: 'stop' };
  };
  const dropped = Object.fromEntries([
    'GIT_DIR', 'GIT_SSH', 'GIT_SSH_COMMAND', 'GIT_ASKPASS', 'SSH_ASKPASS', 'GIT_PROXY_COMMAND', 'GIT_UPLOAD_PACK', 'GIT_EXEC_PATH', 'GIT_CONFIG_GLOBAL',
    'GIT_CONFIG_SYSTEM', 'GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0', 'GIT_CONFIG_PARAMETERS', 'GIT_EXTERNAL_DIFF', 'git_ssh_command',
  ].map((key) => [key, 'x']));
  const kept = { PATH: 'p', HTTPS_PROXY: 'proxy', GIT_SSL_CAINFO: 'ca.pem' };
  const { store } = makeStore(t, { run, env: { ...dropped, ...kept, GIT_NO_REPLACE_OBJECTS: '0' } });
  await assert.rejects(store.installSkill({ id: 'demo', repo: 'r', commit: 'a'.repeat(40), path: 'x', tree: 'b'.repeat(40) }), /stop/);
  assert.deepEqual(seen, { ...kept, GIT_NO_REPLACE_OBJECTS: '1', GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_ALLOW_PROTOCOL: 'file' });
});

test('a GIT_DIR left in the environment does not redirect the install', async (t) => {
  const entry = entryOf(sourceRepo(t));
  const other = sourceRepo(t);
  const { store } = makeStore(t, { env: { ...process.env, GIT_DIR: path.join(other, '.git') } });
  assert.equal((await store.installSkill(entry)).ok, true);
  assert.equal(fs.existsSync(path.join(other, '.git', 'shallow')), false);
});

test('a tree hash that differs from the catalog is refused', async (t) => {
  const { root, store } = makeStore(t);
  await assert.rejects(store.installSkill(entryOf(sourceRepo(t), { tree: 'b'.repeat(40) })), { code: 'BAD_SKILL', message: /not what the catalog lists/ });
  assert.deepEqual(leftovers(root), []);
  assert.deepEqual(store.listInstalled(), []);
});

test('a bad catalog entry is refused before git runs', async (t) => {
  const { store } = makeStore(t, { run: () => assert.fail('git was run') });
  const good = { id: 'demo', repo: 'r', commit: 'a'.repeat(40), path: 'skills/demo', tree: 'b'.repeat(40) };
  for (const over of [
    { id: '../demo' }, { id: 'a:b' }, { id: 'con' }, { id: '' }, { commit: 'main' }, { commit: '--help' }, { tree: undefined },
    { path: '../x' }, { path: 'a/../../x' }, { path: '/abs' }, { path: 'C:/x' }, { path: 'a\\b' }, { path: '' }, { path: undefined },
  ]) {
    await assert.rejects(store.installSkill({ ...good, ...over }), { code: 'BAD_SKILL' }, JSON.stringify(over));
  }
});

test('symbolic links and submodules are refused', async (t) => {
  for (const [mode, message] of [['120000', /symbolic link/], ['160000', /submodule/]]) {
    const repo = sourceRepo(t);
    // Through the index, so the test needs no right to create links.
    const oid = mode === '160000' ? git(repo, 'rev-parse', 'HEAD') : git(repo, 'rev-parse', 'HEAD:skills/demo/SKILL.md');
    git(repo, 'update-index', '--add', '--cacheinfo', `${mode},${oid},skills/demo/link`);
    git(repo, 'commit', '-qm', 'link');
    const { root, store } = makeStore(t);
    await assert.rejects(store.installSkill(entryOf(repo)), { code: 'BAD_SKILL', message });
    assert.deepEqual(leftovers(root), []);
  }
});

test('names that leave the folder or mean something else on another system are refused', async (t) => {
  const repo = sourceRepo(t);
  const blob = rawObject(repo, 'blob', Buffer.from('evil\n'));
  const inner = rawTree(repo, [['100644', 'evil.txt', blob]]);
  const cases = {
    'parent folder': [['40000', '..', inner]],
    'slash in a name': [['100644', '../evil.txt', blob]],
    'backslash': [['100644', '..\\evil.txt', blob]],
    'drive': [['100644', 'C:evil.txt', blob]],
    'git folder': [['40000', '.GIT', inner]],
    'device': [['100644', 'nul.txt', blob]],
    'trailing dot': [['100644', 'evil.', blob]],
    'case only': [['100644', 'A.txt', blob], ['100644', 'a.txt', blob]],
    'folder case only': [['40000', 'Ref', inner], ['40000', 'ref', rawTree(repo, [['100644', 'b.txt', blob]])]],
    'invalid UTF-8': [['100644', Buffer.from([0x61, 0xff]), blob]],
  };
  cases['invisible character'] = [['100644', '.g\u200cit', blob]];
  // git's own object check refuses most of these first; here it is off, to test foreman's.
  const run = (cmd, args, opts) => realRun(cmd, args.map((a) => (a === 'fetch.fsckObjects=true' ? 'fetch.fsckObjects=false' : a)), opts);
  const home = temp(t);
  const { root, store } = makeStore(t, { home, run });
  for (const [label, entries] of Object.entries(cases)) {
    await assert.rejects(store.installSkill(rawEntry(repo, entries)), { code: 'BAD_SKILL', message: /path|same file/ }, label);
    assert.deepEqual(leftovers(root), [], label);
  }
  assert.deepEqual(fs.readdirSync(home), []);
  await assert.rejects(makeStore(t).store.installSkill(rawEntry(repo, cases['parent folder'])), { code: 'SKILL_FETCH', message: /fsck/ });
});

test('a path that is a file, or a listing without a size, is refused', async (t) => {
  const repo = sourceRepo(t);
  await assert.rejects(makeStore(t).store.installSkill(entryOf(repo, { path: 'skills/demo/SKILL.md' })), { code: 'BAD_SKILL', message: /not a folder/ });
  const run = async (cmd, args, opts) => {
    const res = await realRun(cmd, args, opts);
    return args.includes('ls-tree') ? { ...res, stdout: res.stdout.replace(/ +\d+\t/, ' -\t') } : res;
  };
  await assert.rejects(makeStore(t, { run }).store.installSkill(entryOf(repo)), { code: 'BAD_SKILL', message: /no size/ });
});

test('no SKILL.md, too many files or too much data is refused', async (t) => {
  const many = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`skills/demo/f${i}.txt`, `${i}`]));
  for (const [files, message] of [
    [{ 'skills/demo/readme.md': 'x' }, /no SKILL\.md/],
    [{ 'skills/demo/sub/SKILL.md': SKILL }, /no SKILL\.md/],
    [{ 'skills/demo/SKILL.md': SKILL, ...many }, /more than 200 files/],
    [{ 'skills/demo/SKILL.md': SKILL, 'skills/demo/big': Buffer.alloc(2 * 1024 * 1024) }, /larger than 2 MB/],
  ]) {
    const { root, store } = makeStore(t);
    await assert.rejects(store.installSkill(entryOf(sourceRepo(t, files))), { code: 'BAD_SKILL', message });
    assert.deepEqual(leftovers(root), []);
  }
});

test('an interrupted install leaves nothing, and trying again works', async (t) => {
  const entry = entryOf(sourceRepo(t, { 'skills/demo/SKILL.md': SKILL, 'skills/demo/b.txt': 'b' }));
  const home = temp(t);
  const broken = (what) => Object.assign(new Error(what), { code: 'EIO' });
  let writes = 0;
  const failures = {
    'second file': { writeFileSync: (...a) => { if (++writes === 2) throw broken('disk'); return fs.writeFileSync(...a); } },
    manifest: { writeFileSync: (file, ...a) => { if (String(file).endsWith('manifest.json')) throw broken('disk'); return fs.writeFileSync(file, ...a); } },
    'last move': { renameSync: () => { throw broken('disk'); } },
  };
  for (const [label, over] of Object.entries(failures)) {
    const { root, store } = makeStore(t, { home, fsx: { ...fs, ...over } });
    await assert.rejects(store.installSkill(entry), { code: 'EIO' }, label);
    assert.deepEqual(leftovers(root), [], label);
  }

  // Killed outright: the working folder stays, is never listed, and goes once it is old.
  const { root, store } = makeStore(t, { home });
  writeFiles(root, { '.tmp-old/ready/files/SKILL.md': SKILL, '.tmp-new/ready/files/SKILL.md': SKILL });
  const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
  fs.utimesSync(path.join(root, '.tmp-old'), old, old);
  assert.deepEqual(store.listInstalled(), []);
  await store.installSkill(entry);
  assert.deepEqual(leftovers(root).sort(), ['.tmp-new', 'demo']);
  assert.deepEqual(store.listInstalled().map((s) => [s.id, s.ok]), [['demo', true]]);
});

test('a changed, added, missing or linked file fails verification and is not copied', async (t) => {
  const entry = entryOf(sourceRepo(t, { 'skills/demo/SKILL.md': SKILL, 'skills/demo/b.txt': 'b' }));
  const outside = temp(t);
  const damage = {
    changed: (dir) => fs.writeFileSync(path.join(dir, 'b.txt'), 'c'),
    added: (dir) => fs.writeFileSync(path.join(dir, 'new.txt'), 'n'),
    missing: (dir) => fs.rmSync(path.join(dir, 'b.txt')),
    linked: (dir) => fs.symlinkSync(outside, path.join(dir, 'link'), 'junction'),
    manifest: (dir) => fs.writeFileSync(path.join(dir, '..', 'manifest.json'), '{'),
  };
  const { store } = makeStore(t);
  for (const [label, harm] of Object.entries(damage)) {
    const { dir } = await store.installSkill(entry);
    harm(dir);
    const checked = store.verifySkill('demo');
    assert.equal(checked.ok, false, label);
    assert.ok(checked.reason, label);
    assert.deepEqual(store.listInstalled().map((s) => s.ok), [false], label);
    const worktree = temp(t);
    for (const from of [null, dir]) assert.throws(() => store.copySkill({ from, worktree, id: 'demo' }), { code: 'SKILL_CHANGED' }, label);
    assert.deepEqual(fs.readdirSync(worktree), [], label);
    // Installing again repairs it (the next round starts from that).
  }
  assert.equal((await store.installSkill(entry)).ok, true);
});

test('a new catalog version replaces the old one', async (t) => {
  const repo = sourceRepo(t);
  const first = entryOf(repo);
  writeFiles(repo, { 'skills/demo/SKILL.md': `${SKILL}More.\n` });
  git(repo, 'commit', '-qam', 'second');
  const second = entryOf(repo);
  const { root, store } = makeStore(t);
  await store.installSkill(first);
  assert.equal(store.verifySkill('demo', second).ok, false);
  await store.installSkill(second);
  assert.equal(store.verifySkill('demo', second).ok, true);
  assert.deepEqual(fs.readdirSync(path.join(root, 'demo')), [second.commit]);
  assert.equal(store.verifySkill('demo', { ...second, tree: first.tree }).ok, false);
});

test('installing the same version again does not fetch', async (t) => {
  const entry = entryOf(sourceRepo(t));
  const { home, store } = makeStore(t);
  await store.installSkill(entry);
  const offline = makeStore(t, { home, run: () => assert.fail('git was run') }).store;
  assert.equal((await offline.installSkill(entry)).ok, true);
});

test('removeSkill removes an installed skill and says whether there was one', async (t) => {
  const { root, store } = makeStore(t);
  assert.equal(store.removeSkill('demo'), false);
  await store.installSkill(entryOf(sourceRepo(t)));
  assert.equal(store.removeSkill('demo'), true);
  assert.deepEqual(leftovers(root), []);
  assert.deepEqual(store.listInstalled(), []);
  assert.throws(() => store.removeSkill('../demo'), { code: 'BAD_SKILL' });
});

test('copySkill copies an installed skill and replaces an earlier copy', async (t) => {
  const { store } = makeStore(t);
  const worktree = temp(t);
  const { dir } = await store.installSkill(entryOf(sourceRepo(t, { 'skills/demo/SKILL.md': SKILL, 'skills/demo/a/b.txt': 'b' })));
  for (const from of [undefined, dir, path.join(dir, 'SKILL.md'), path.dirname(dir)]) {
    const copy = store.copySkill({ from, worktree, id: 'demo' });
    assert.equal(copy.dir, path.join(worktree, '.foreman', 'skills', 'demo'));
    assert.equal(fs.readFileSync(copy.file, 'utf8'), SKILL);
    assert.deepEqual(fs.readdirSync(copy.dir).sort(), ['SKILL.md', 'a']);
    fs.writeFileSync(path.join(copy.dir, 'worker-note.txt'), 'stale');
  }
  assert.deepEqual(fs.readdirSync(path.join(worktree, '.foreman', 'skills')), ['demo']);
  assert.throws(() => store.copySkill({ worktree, id: 'absent' }), { code: 'SKILL_CHANGED', message: /not installed/ });
  assert.throws(() => store.copySkill({ worktree, id: '../up' }), { code: 'BAD_SKILL' });
});

test('copySkill takes a skill the user already has', (t) => {
  const { store } = makeStore(t);
  const own = temp(t);
  const worktree = temp(t);
  writeFiles(own, {
    'skills/mine/SKILL.md': SKILL, 'skills/mine/ref/a.md': 'a', 'skills/mine/.git/config': 'x', 'skills/mine/node_modules/m/index.js': 'x',
    'skills/mine/font.ttf': Buffer.alloc(3 * 1024 * 1024),
    'skills/flat.md': 'flat', 'skills/tool.toml': 'x',
  });
  const folder = path.join(own, 'skills', 'mine');
  // The path listSkills gives is the SKILL.md file.
  for (const from of [folder, path.join(folder, 'SKILL.md')]) {
    const copy = store.copySkill({ from, worktree, id: 'team:mine' });
    assert.equal(path.basename(copy.dir), 'team-mine');
    assert.deepEqual(fs.readdirSync(copy.dir).sort(), ['SKILL.md', 'font.ttf', 'ref']);
  }
  // One Markdown file among others comes alone.
  const flat = store.copySkill({ from: path.join(own, 'skills', 'flat.md'), worktree, id: 'flat' });
  assert.deepEqual(fs.readdirSync(flat.dir), ['SKILL.md']);
  assert.equal(fs.readFileSync(flat.file, 'utf8'), 'flat');
  // The folder itself can be a link to where an installer keeps it.
  fs.symlinkSync(folder, path.join(own, 'linked'), 'junction');
  assert.equal(store.copySkill({ from: path.join(own, 'linked', 'SKILL.md'), worktree, id: 'linked' }).files, 3);

  assert.throws(() => store.copySkill({ from: path.join(own, 'skills', 'tool.toml'), worktree, id: 'tool' }), { code: 'BAD_SKILL' });
  assert.throws(() => store.copySkill({ from: path.join(own, 'skills'), worktree, id: 'none' }), { code: 'BAD_SKILL', message: /no SKILL\.md/ });
  assert.throws(() => store.copySkill({ from: path.join(own, 'gone'), worktree, id: 'gone' }), { code: 'BAD_SKILL', message: /does not exist/ });
});

test('a user\'s skill with a link inside, or over the local limits, is not copied', (t) => {
  const { store } = makeStore(t);
  const own = temp(t);
  const outside = temp(t);
  writeFiles(own, {
    'link/SKILL.md': SKILL,
    'big/SKILL.md': SKILL, 'big/data': Buffer.alloc(20 * 1024 * 1024),
    'many/SKILL.md': SKILL, ...Object.fromEntries(Array.from({ length: 2000 }, (_, i) => [`many/${i}`, ''])),
  });
  fs.symlinkSync(outside, path.join(own, 'link', 'out'), 'junction');
  const worktree = temp(t);
  for (const [name, message] of [['link', /symbolic link/], ['big', /larger than 20 MB/], ['many', /more than 2000 files/]]) {
    assert.throws(() => store.copySkill({ from: path.join(own, name), worktree, id: name }), { code: 'BAD_SKILL', message });
  }
  assert.deepEqual(fs.readdirSync(worktree), []);
});

test('copySkill does not follow a link out of the worktree', (t) => {
  const { store } = makeStore(t);
  const own = temp(t);
  writeFiles(own, { 'SKILL.md': SKILL });
  for (const at of ['.foreman', '.foreman/skills', '.foreman/skills/mine']) {
    const worktree = temp(t);
    const outside = temp(t);
    fs.mkdirSync(path.dirname(path.join(worktree, at)), { recursive: true });
    fs.symlinkSync(outside, path.join(worktree, at), 'junction');
    assert.throws(() => store.copySkill({ from: own, worktree, id: 'mine' }), { code: 'BAD_SKILL', message: /link/ }, at);
    assert.deepEqual(fs.readdirSync(outside), [], at);
  }
});

test('links in the store are not followed, and removing one keeps what it points at', async (t) => {
  const entry = entryOf(sourceRepo(t));
  const worktree = temp(t);
  for (const level of ['id', 'commit']) {
    const { root, store } = makeStore(t);
    const { dir } = await store.installSkill(entry);
    const place = level === 'id' ? path.join(root, 'demo') : path.join(root, 'demo', entry.commit);
    const outside = path.join(temp(t), 'moved');
    fs.renameSync(place, outside);
    fs.symlinkSync(outside, place, 'junction');
    const checked = store.verifySkill('demo');
    assert.equal(checked.ok, false, level);
    assert.match(checked.reason, /link/, level);
    assert.ok(store.listInstalled().every((s) => !s.ok), level);
    for (const from of [null, dir, path.join(dir, 'SKILL.md')]) assert.throws(() => store.copySkill({ from, worktree, id: 'demo' }), { code: 'SKILL_CHANGED' }, level);
    if (level === 'id') await assert.rejects(store.installSkill(entry), { code: 'BAD_SKILL', message: /link/ });
    const before = fs.readdirSync(outside);
    assert.equal(store.removeSkill('demo'), true);
    assert.deepEqual(fs.readdirSync(outside), before, level);
    assert.equal((await store.installSkill(entry)).ok, true, level);
  }
  assert.deepEqual(fs.readdirSync(worktree), []);
});

test('a manifest that is a link, or lists bad files, is refused', async (t) => {
  const { store } = makeStore(t);
  const { dir } = await store.installSkill(entryOf(sourceRepo(t)));
  const file = path.join(dir, '..', 'manifest.json');
  const good = JSON.parse(fs.readFileSync(file, 'utf8'));
  const [skill] = good.files;
  for (const files of [[skill, skill], [skill, { ...skill, path: 'skill.md' }], [{ ...skill, size: -1 }], [skill, { ...skill, path: '../x' }]]) {
    fs.writeFileSync(file, JSON.stringify({ ...good, files }));
    assert.match(store.verifySkill('demo').reason, /manifest/, JSON.stringify(files));
  }
  fs.writeFileSync(file, JSON.stringify(good));
  assert.equal(store.verifySkill('demo').ok, true);
  // A file link needs a right most Windows accounts lack, so lstat reports one.
  const linked = (p, o) => {
    const stat = fs.lstatSync(p, o);
    if (path.basename(p) === 'manifest.json') Object.assign(stat, { isFile: () => false, isSymbolicLink: () => true });
    return stat;
  };
  const home = path.resolve(dir, '..', '..', '..', '..');
  assert.match(makeStore(t, { home, fsx: { ...fs, lstatSync: linked } }).store.verifySkill('demo').reason, /manifest/);
});

test('copySkill notices a folder swapped for a link while it works', (t) => {
  const own = temp(t);
  writeFiles(own, { 'SKILL.md': SKILL });
  for (const when of ['mkdirSync', 'writeFileSync']) {
    const worktree = temp(t);
    const outside = temp(t);
    const skills = path.join(worktree, '.foreman', 'skills');
    fs.mkdirSync(skills, { recursive: true });
    let swapped = false;
    const swap = () => {
      if (swapped) return;
      swapped = true;
      fs.renameSync(skills, path.join(worktree, 'aside'));
      fs.symlinkSync(outside, skills, 'junction');
    };
    // Before the working folder is made, or after a file was written to it.
    const over = when === 'mkdirSync'
      ? { mkdirSync: (...a) => { swap(); return fs.mkdirSync(...a); } }
      : { writeFileSync: (...a) => { fs.writeFileSync(...a); swap(); } };
    const { store } = makeStore(t, { fsx: { ...fs, ...over } });
    assert.throws(() => store.copySkill({ from: own, worktree, id: 'mine' }), { code: 'BAD_SKILL' }, when);
    assert.equal(swapped, true);
    assert.deepEqual(fs.readdirSync(outside), [], when);
  }
  const { store } = makeStore(t);
  assert.throws(() => store.copySkill({ from: own, worktree: path.join(own, 'SKILL.md'), id: 'mine' }), { code: 'BAD_SKILL', message: /not a folder/ });
});

test('a user\'s file swapped or grown after the check is not copied', (t) => {
  const own = temp(t);
  const outside = temp(t);
  writeFiles(own, { 'skill/SKILL.md': SKILL, 'skill/ref/a.md': 'a', 'flat.md': 'flat' });
  writeFiles(outside, { 'a.md': 'secret' });
  const worktree = temp(t);
  const ref = path.join(own, 'skill', 'ref');
  const swap = (file, ...a) => {
    if (path.basename(file) === 'a.md' && !fs.lstatSync(ref).isSymbolicLink()) {
      fs.renameSync(ref, path.join(own, 'aside'));
      fs.symlinkSync(outside, ref, 'junction');
    }
    return fs.openSync(file, ...a);
  };
  assert.throws(() => makeStore(t, { fsx: { ...fs, openSync: swap } }).store.copySkill({ from: path.join(own, 'skill'), worktree, id: 'mine' }), { code: 'BAD_SKILL', message: /changed while it was read/ });

  const grow = (file, ...a) => {
    fs.appendFileSync(file, Buffer.alloc(21 * 1024 * 1024));
    return fs.openSync(file, ...a);
  };
  assert.throws(() => makeStore(t, { fsx: { ...fs, openSync: grow } }).store.copySkill({ from: path.join(own, 'flat.md'), worktree, id: 'flat' }), { code: 'BAD_SKILL', message: /larger than 20 MB/ });
  assert.deepEqual(fs.readdirSync(worktree), []);
});

test('a user\'s skill gets the same name checks, and git folders are left out in any case', (t) => {
  const { store } = makeStore(t);
  const own = temp(t);
  const worktree = temp(t);
  writeFiles(own, { 'ok/SKILL.md': SKILL, 'ok/.GIT/config': 'x', 'ok/Node_Modules/m.js': 'x', 'hidden/SKILL.md': SKILL, 'hidden/a\u200db.txt': 'x' });
  assert.deepEqual(fs.readdirSync(store.copySkill({ from: path.join(own, 'ok'), worktree, id: 'ok' }).dir), ['SKILL.md']);
  assert.throws(() => store.copySkill({ from: path.join(own, 'hidden'), worktree, id: 'hidden' }), { code: 'BAD_SKILL', message: /not allowed/ });
  // Two names one system cannot hold, so the folder listing is made up.
  const twice = { ...fs, readdirSync: (dir, ...a) => (path.basename(dir) === 'ok' ? ['SKILL.md', 'skill.md'] : fs.readdirSync(dir, ...a)), lstatSync: (p, o) => fs.lstatSync(p.replace(/skill\.md$/, 'SKILL.md'), o) };
  assert.throws(() => makeStore(t, { fsx: twice }).store.copySkill({ from: path.join(own, 'ok'), worktree, id: 'ok' }), { code: 'BAD_SKILL', message: /same file/ });
});

test('when putting the old copy back fails too, the first error is reported', (t) => {
  const own = temp(t);
  const worktree = temp(t);
  writeFiles(own, { 'SKILL.md': SKILL });
  makeStore(t).store.copySkill({ from: own, worktree, id: 'mine' });
  let renames = 0;
  const renameSync = (...a) => {
    renames += 1;
    if (renames === 1) return fs.renameSync(...a);
    throw Object.assign(new Error(renames === 2 ? 'first' : 'second'), { code: 'EIO' });
  };
  assert.throws(() => makeStore(t, { fsx: { ...fs, renameSync } }).store.copySkill({ from: own, worktree, id: 'mine' }), { message: 'first' });
  assert.equal(renames, 3);
});
