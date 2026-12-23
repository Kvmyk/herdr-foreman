import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { candidatesFor, detectStacks, getSkill, getStack, loadCatalog, validateCatalog } from '../src/skill-catalog.js';

// In-memory filesystem helper supporting readFile, exists (files + dirs), and readdir.
function memfs(tree = {}) {
  const files = new Map(Object.entries(tree).map(([k, v]) => [path.resolve('/', k), v]));
  const dirs = new Set([path.resolve('/')]);
  for (const f of files.keys()) {
    let cur = path.dirname(f);
    while (cur && !dirs.has(cur)) {
      dirs.add(cur);
      const next = path.dirname(cur);
      if (next === cur) break;
      cur = next;
    }
  }
  const readFile = (f) => {
    const v = files.get(path.resolve(f));
    if (v === undefined) throw Object.assign(new Error(`ENOENT: ${f}`), { code: 'ENOENT' });
    return v;
  };
  const exists = (f) => {
    const p = path.resolve(f);
    return files.has(p) || dirs.has(p);
  };
  const readdir = (dir) => {
    const d = path.resolve(dir);
    if (!dirs.has(d)) throw Object.assign(new Error(`ENOENT: ${dir}`), { code: 'ENOENT' });
    const names = new Set();
    for (const f of files.keys()) {
      if (f.startsWith(d + path.sep)) names.add(f.slice(d.length + 1).split(path.sep)[0]);
    }
    return [...names];
  };
  return { readFile, exists, readdir };
}

const R = (p) => path.resolve('/', p);

test('builtin knowledge/skill-stacks.json loads, passes validation, and matches exact hashes', () => {
  const catalog = loadCatalog();
  assert.deepEqual(validateCatalog(catalog), []);
  assert.equal(catalog.skills.length, 9);
  assert.deepEqual(catalog.stacks.map((s) => s.id), ['generic', 'web-ui', 'react', 'postgres']);

  const expected = {
    'systematic-debugging': ['522986dabe61efd8bee711a6ffe30df679cf6195', '3b1676fa82dd5df1bf484191646c6a80274ff1be'],
    'test-driven-development': ['522986dabe61efd8bee711a6ffe30df679cf6195', '847144cf0824095922c0d4875648b9fa74877e1a'],
    'karpathy-guidelines': ['2c606141936f1eeef17fa3043a72095b4765b9c2', 'e119339197d600aa39a24fd7a95c946800c9c949'],
    'frontend-design': ['719bc4d770751e89b8937629f83a2f87bcdef070', 'd79e2a5bb4df4a386c2adcdd9ab8709bba28c3f6'],
    'webapp-testing': ['719bc4d770751e89b8937629f83a2f87bcdef070', '5ffb7dc66b9fd4c25c3e400a4c00da99a349b714'],
    'vercel-react-best-practices': ['18e8440f8e9eebe072fe1617bf19af957e942a97', 'a77b7afc12ff3069c9742c7e821e03657c1ebd39'],
    'web-design-guidelines': ['18e8440f8e9eebe072fe1617bf19af957e942a97', '8ff770c9b25b9fdb5a97503fc98d86b723813031'],
    'supabase-postgres-best-practices': ['c9be0e931b7930f7d02126d04774d904c381e7d7', '27bde25111c4cd5e6f803fc9db5fbffe27bb26cf'],
    'sharp-edges': ['c8b882174a4a67ef0ff56ea9eb1f02fd62e764e5', '20a6ad897a443d62c82c3a3e13e6185612fdfbf0'],
  };
  for (const [id, [commit, tree]] of Object.entries(expected)) {
    const s = getSkill(id, catalog);
    assert.ok(s, `missing ${id}`);
    assert.equal(s.commit, commit);
    assert.equal(s.tree, tree);
    assert.ok(s.description.length > 0 && s.description.length <= 120);
  }
  assert.deepEqual(getSkill('webapp-testing').requires, ['Python', 'Playwright']);
  assert.match(getSkill('systematic-debugging').note, /Do not ask the user/);
  assert.match(getSkill('test-driven-development').note, /skip missing Superpowers/);
  assert.match(getSkill('frontend-design').note, /brief.*report/);
  assert.equal(getSkill('nonexistent'), null);
  assert.equal(getStack('react').extends, 'web-ui');
});

test('every commit and tree hash in the builtin catalog is 40 lowercase hex chars', () => {
  const catalog = loadCatalog();
  for (const s of catalog.skills) {
    assert.match(s.commit, /^[0-9a-f]{40}$/, `${s.id} commit`);
    assert.match(s.tree, /^[0-9a-f]{40}$/, `${s.id} tree`);
  }
});

test('loadCatalog rejects invalid JSON or malformed entries with readable errors', () => {
  assert.throws(
    () => loadCatalog({ file: '/bad.json', readFile: () => '{not json' }),
    (err) => err.code === 'INVALID_CATALOG' && /invalid skill catalog JSON/.test(err.message),
  );
  assert.throws(
    () => loadCatalog({
      file: '/bad.json',
      readFile: () => JSON.stringify({
        skills: [{ id: 'Bad!', repo: 'noslash', commit: '123', path: '../escape', tree: 'xyz', license: '', categories: ['unknown'], description: 'x'.repeat(121), requires: [1], note: 5 }],
        stacks: [{ id: 'a', label: 'A', extends: 'b', detect: {}, categories: { docs: ['missing'] } }, { id: 'b', label: 'B', extends: 'a', detect: {}, categories: {} }],
      }),
    }),
    (err) => err.code === 'INVALID_CATALOG'
      && /invalid id/.test(err.message)
      && /40-char sha1/.test(err.message)
      && /safe relative path/.test(err.message)
      && /exceeds 120/.test(err.message)
      && /unknown skill missing/.test(err.message)
      && /circular extends/.test(err.message),
  );
});

test('detectStacks falls back to generic when no stack rules match, including this repo', () => {
  const empty = memfs({ 'repo/README.md': 'hello' });
  assert.deepEqual(detectStacks({ repo: R('repo'), ...empty }), ['generic']);

  // Broken package.json still falls back cleanly without throwing.
  const broken = memfs({ 'repo/package.json': '{not json' });
  assert.deepEqual(detectStacks({ repo: R('repo'), ...broken }), ['generic']);

  // This repository itself (pure Node CLI with no dependencies).
  const repoRoot = path.resolve('.');
  assert.deepEqual(
    detectStacks({
      repo: repoRoot,
      readFile: (f) => readFileSync(f, 'utf8'),
      exists: (f) => { try { readFileSync(f); return true; } catch { return false; } },
    }),
    ['generic'],
  );
});

test('detectStacks identifies react, web-ui, and postgres from package.json and monorepo workspaces', () => {
  const reactApp = memfs({
    'repo/package.json': JSON.stringify({ dependencies: { react: '^19.0.0', 'react-dom': '^19.0.0' }, devDependencies: { vite: '^6.0.0' } }),
  });
  assert.deepEqual(detectStacks({ repo: R('repo'), ...reactApp }), ['react']);

  const vueApp = memfs({
    'repo/package.json': JSON.stringify({ dependencies: { vue: '^3.5.0' }, devDependencies: { '@playwright/test': '^1.50.0' } }),
  });
  assert.deepEqual(detectStacks({ repo: R('repo'), ...vueApp }), ['web-ui']);

  const monorepo = memfs({
    'repo/package.json': JSON.stringify({ private: true, workspaces: ['apps/*', 'packages/db'] }),
    'repo/apps/web/package.json': JSON.stringify({ dependencies: { next: '^15.0.0' } }),
    'repo/packages/db/package.json': JSON.stringify({ dependencies: { pg: '^8.13.0' } }),
  });
  assert.deepEqual(detectStacks({ repo: R('repo'), ...monorepo }), ['react', 'postgres']);

  // Works without readdir for explicit workspace paths.
  assert.deepEqual(
    detectStacks({
      repo: R('repo'),
      readFile: memfs({
        'repo/package.json': JSON.stringify({ workspaces: { packages: ['packages/ui', 'packages/api'] } }),
        'repo/packages/ui/package.json': JSON.stringify({ dependencies: { svelte: '^5.0.0' } }),
        'repo/packages/api/package.json': JSON.stringify({ dependencies: { '@supabase/supabase-js': '^2.0.0' } }),
      }).readFile,
      exists: () => false,
    }),
    ['web-ui', 'postgres'],
  );
});

test('detectStacks inspects requirements.txt, pyproject.toml, supabase/, .sql, and prisma/schema.prisma', () => {
  const py = memfs({
    'repo/requirements.txt': '# db\npsycopg2-binary>=2.9\nplaywright[chromium]~=1.48\n',
  });
  assert.deepEqual(detectStacks({ repo: R('repo'), ...py }), ['web-ui', 'postgres']);

  const toml = memfs({
    'repo/pyproject.toml': '[project]\nname = "react-postgres-tool"\ndescription = "Not a dep"\ndependencies = [\n  "asyncpg>=0.30",\n]\n',
  });
  assert.deepEqual(detectStacks({ repo: R('repo'), ...toml }), ['postgres']);

  const supabaseFs = memfs({ 'repo/supabase/config.toml': '[api]\nport = 54321\n' });
  assert.deepEqual(detectStacks({ repo: R('repo'), ...supabaseFs }), ['postgres']);
  // Without readdir, supabase/config.toml still triggers postgres.
  assert.deepEqual(detectStacks({ repo: R('repo'), readFile: supabaseFs.readFile, exists: supabaseFs.exists }), ['postgres']);

  const sqlFs = memfs({ 'repo/db.v1/migrations/001_init.sql': 'CREATE TABLE users (id int);' });
  assert.deepEqual(detectStacks({ repo: R('repo'), ...sqlFs }), ['postgres']);

  const prismaPg = memfs({
    'repo/prisma/schema.prisma': 'datasource db {\n  provider = "postgresql"\n  url = env("DATABASE_URL")\n}\n',
  });
  assert.deepEqual(detectStacks({ repo: R('repo'), ...prismaPg }), ['postgres']);

  const prismaShortPg = memfs({
    'repo/prisma/schema.prisma': 'datasource db {\n  provider = \'postgres\'\n  url = env("DATABASE_URL")\n}\n',
  });
  assert.deepEqual(detectStacks({ repo: R('repo'), ...prismaShortPg }), ['postgres']);

  const prismaSqlite = memfs({
    'repo/prisma/schema.prisma': 'datasource db {\n  // provider = "postgresql"\n  provider = "sqlite"\n  url = "file:./dev.db"\n}\n',
  });
  assert.deepEqual(detectStacks({ repo: R('repo'), ...prismaSqlite }), ['generic']);
});

test('candidatesFor resolves inheritance, deduplicates skills, omits docs, and marks installed', () => {
  const reactCandidates = candidatesFor({
    stacks: ['react'],
    installed: [{ name: 'systematic-debugging', agent: 'claude' }, 'vercel-react-best-practices'],
  });
  const ids = reactCandidates.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(ids.sort(), [
    'frontend-design',
    'karpathy-guidelines',
    'sharp-edges',
    'systematic-debugging',
    'test-driven-development',
    'vercel-react-best-practices',
    'web-design-guidelines',
    'webapp-testing',
  ]);
  for (const c of reactCandidates) {
    assert.ok(c.description.length <= 120);
    assert.ok(!c.categories.includes('docs'));
    assert.equal(c.installed, c.id === 'systematic-debugging' || c.id === 'vercel-react-best-practices');
  }
  const wt = reactCandidates.find((c) => c.id === 'webapp-testing');
  assert.deepEqual(wt.requires, ['Python', 'Playwright']);
  assert.equal(candidatesFor({ stacks: ['generic'], installed: new Set(['sharp-edges']) }).find((c) => c.id === 'sharp-edges').installed, true);
  assert.deepEqual(candidatesFor({ stacks: ['unknown-stack'] }), []);
});
