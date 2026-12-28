// Offline catalog of curated skills and project stacks, plus deterministic
// project stack detection and candidate selection for the leader brief.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_CATALOG_PATH = fileURLToPath(new URL('../knowledge/skill-stacks.json', import.meta.url));
const BUILTIN_TEXT = readFileSync(DEFAULT_CATALOG_PATH, 'utf8');

export const SKILL_CATEGORIES = Object.freeze([
  'analysis',
  'security-audit',
  'testing',
  'bugfix',
  'feature',
  'refactor',
  'test-writing',
  'docs',
]);

const DAY = 24 * 3600 * 1000;
const MAX_DESCRIPTION = 120;
const SHA1_HEX = /^[0-9a-f]{40}$/;
const SKILL_ID = /^[a-z0-9][a-z0-9-]*$/;
const REPO_SLUG = /^[A-Za-z0-9][A-Za-z0-9-]*\/(?!\.{1,2}$)[A-Za-z0-9_.-]+$/;
const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  'coverage',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.foreman',
  '.venv',
  'venv',
  '__pycache__',
  'target',
]);
const MAX_SQL_SCAN_DEPTH = 4;
const MAX_WORKSPACES = 200;

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isStringList = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string' && x.length > 0);
const cut = (s, n = MAX_DESCRIPTION) => (s.length <= n ? s : `${s.slice(0, n - 1).trimEnd()}…`);

function isSafeRelPath(p) {
  if (typeof p !== 'string' || !p || p.startsWith('/') || p.startsWith('\\') || /^[a-zA-Z]:/.test(p)) return false;
  const segs = p.split(/[\\/]+/);
  return segs.every((s) => s && s !== '.' && s !== '..');
}

function parentList(extendsVal) {
  if (extendsVal === null || extendsVal === undefined) return [];
  return Array.isArray(extendsVal) ? extendsVal : [extendsVal];
}

// Validate a parsed skill-stacks catalog. Returns a list of human-readable
// error strings; an empty array means the catalog is valid.
export function validateCatalog(catalog) {
  if (!isObject(catalog)) return ['skill catalog is not a JSON object'];
  const errors = [];
  if (catalog.version !== 1 || !Number.isSafeInteger(catalog.revision) || catalog.revision < 1) errors.push('invalid catalog version or revision');
  const validCategories = isStringList(catalog.categories) && catalog.categories.length
    ? catalog.categories
    : SKILL_CATEGORIES;

  if (!Array.isArray(catalog.skills) || !catalog.skills.length) {
    errors.push('skills must be a non-empty list');
    return errors;
  }

  const skillById = new Map();
  catalog.skills.forEach((s, i) => {
    if (!isObject(s)) {
      errors.push(`skill #${i + 1} is not an object`);
      return;
    }
    const where = `skill ${typeof s.id === 'string' && s.id ? s.id : `#${i + 1}`}`;
    if (typeof s.id !== 'string' || !SKILL_ID.test(s.id)) errors.push(`${where}: invalid id`);
    else if (skillById.has(s.id)) errors.push(`${where}: duplicate id`);
    else skillById.set(s.id, s);

    if (typeof s.repo !== 'string' || !REPO_SLUG.test(s.repo)) errors.push(`${where}: repo must be owner/name`);
    if (typeof s.commit !== 'string' || !SHA1_HEX.test(s.commit)) errors.push(`${where}: commit must be a 40-char sha1 hex string`);
    if (!isSafeRelPath(s.path)) errors.push(`${where}: path must be a safe relative path`);
    if (typeof s.tree !== 'string' || !SHA1_HEX.test(s.tree)) errors.push(`${where}: tree must be a 40-char sha1 hex string`);
    if (typeof s.license !== 'string' || !s.license.trim()) errors.push(`${where}: license is missing`);

    if (!isStringList(s.categories) || !s.categories.length) {
      errors.push(`${where}: categories must be a non-empty list`);
    } else {
      for (const cat of s.categories) {
        if (!validCategories.includes(cat)) errors.push(`${where}: unknown category ${cat}`);
      }
    }

    if (typeof s.description !== 'string' || !s.description.trim()) {
      errors.push(`${where}: description is missing`);
    } else if (s.description.length > MAX_DESCRIPTION) {
      errors.push(`${where}: description exceeds ${MAX_DESCRIPTION} characters`);
    }

    if (!Array.isArray(s.requires) || s.requires.some((r) => typeof r !== 'string' || !r.trim())) {
      errors.push(`${where}: requires must be a list of strings`);
    }
    const fields = [s.path, s.description, s.license, s.note, ...(Array.isArray(s.requires) ? s.requires : [])];
    if (fields.some((v) => typeof v === 'string' && /[\p{Cc}\p{Cf}]/u.test(v))) errors.push('control character in skill metadata');
    if (typeof s.note !== 'string') {
      errors.push(`${where}: note must be a string`);
    }
  });

  if (!Array.isArray(catalog.stacks) || !catalog.stacks.length) {
    errors.push('stacks must be a non-empty list');
    return errors;
  }

  const stackById = new Map();
  catalog.stacks.forEach((st, i) => {
    if (!isObject(st)) {
      errors.push(`stack #${i + 1} is not an object`);
      return;
    }
    const where = `stack ${typeof st.id === 'string' && st.id ? st.id : `#${i + 1}`}`;
    if (typeof st.id !== 'string' || !SKILL_ID.test(st.id)) errors.push(`${where}: invalid id`);
    else if (stackById.has(st.id)) errors.push(`${where}: duplicate id`);
    else stackById.set(st.id, st);

    if (typeof st.label !== 'string' || !st.label.trim()) errors.push(`${where}: label is missing`);

    if (st.extends !== undefined && st.extends !== null && typeof st.extends !== 'string' && !isStringList(st.extends)) {
      errors.push(`${where}: extends must be null, a stack id, or a list of stack ids`);
    }

    if (!isObject(st.detect)) {
      errors.push(`${where}: detect rules must be an object`);
    } else {
      for (const field of ['npm', 'pypi', 'dirs', 'dirFiles', 'extensions', 'sqlFiles', 'prismaProviders']) {
        if (st.detect[field] !== undefined && (!Array.isArray(st.detect[field]) || st.detect[field].some((x) => typeof x !== 'string' || !x))) {
          errors.push(`${where}: detect.${field} must be a list of strings`);
        }
      }
      if (st.detect.fallback !== undefined && typeof st.detect.fallback !== 'boolean') {
        errors.push(`${where}: detect.fallback must be a boolean`);
      }
    }

    if (!isObject(st.categories)) {
      errors.push(`${where}: categories must be an object mapping category to skill ids`);
    } else {
      for (const [cat, ids] of Object.entries(st.categories)) {
        if (!validCategories.includes(cat)) {
          errors.push(`${where}: unknown category ${cat}`);
          continue;
        }
        if (!isStringList(ids)) {
          errors.push(`${where}: categories.${cat} must be a list of skill ids`);
          continue;
        }
        for (const id of ids) {
          const skill = skillById.get(id);
          if (!skill) errors.push(`${where}: categories.${cat} references unknown skill ${id}`);
          else if (Array.isArray(skill.categories) && !skill.categories.includes(cat)) {
            errors.push(`${where}: skill ${id} under ${cat} does not declare category ${cat}`);
          }
        }
      }
    }
  });

  // Check extends references and cycles.
  for (const st of stackById.values()) {
    const parents = parentList(st.extends);
    for (const p of parents) {
      if (!stackById.has(p)) errors.push(`stack ${st.id}: extends unknown stack ${p}`);
    }
  }
  const visiting = new Set();
  const visited = new Set();
  const checkCycle = (id) => {
    if (visited.has(id)) return;
    if (visiting.has(id)) {
      errors.push(`stack ${id}: circular extends reference`);
      return;
    }
    visiting.add(id);
    for (const p of parentList(stackById.get(id)?.extends)) {
      if (stackById.has(p)) checkCycle(p);
    }
    visiting.delete(id);
    visited.add(id);
  };
  for (const id of stackById.keys()) checkCycle(id);

  return errors;
}

let cachedBuiltin = null;

// Load and validate the skill-stacks catalog. Without arguments, returns the
// built-in catalog bundled with foreman.
export function loadCatalog({ file = null, readFile = null } = {}) {
  if (!file && !readFile && cachedBuiltin) return cachedBuiltin;

  let text;
  const target = file ?? DEFAULT_CATALOG_PATH;
  if (!file && !readFile) {
    text = BUILTIN_TEXT;
  } else {
    try {
      text = (readFile ?? ((f) => readFileSync(f, 'utf8')))(target);
    } catch (err) {
      const wrapped = new Error(`cannot read skill catalog ${target}: ${err.message}`);
      wrapped.code = err.code ?? 'CATALOG_READ_ERROR';
      throw wrapped;
    }
  }

  let data;
  try {
    data = JSON.parse(text);
  } catch (err) {
    const wrapped = new Error(`invalid skill catalog JSON (${target}): ${err.message}`);
    wrapped.code = 'INVALID_CATALOG';
    throw wrapped;
  }

  const errors = validateCatalog(data);
  if (errors.length) {
    const wrapped = new Error(`invalid skill catalog (${target}): ${errors.join('; ')}`);
    wrapped.code = 'INVALID_CATALOG';
    throw wrapped;
  }

  if (!file && !readFile) cachedBuiltin = data;
  return data;
}

const CATALOG_URL = 'https://raw.githubusercontent.com/Kvmyk/herdr-foreman/main/knowledge/skill-stacks.json';

// The weekly workflow bumps revision when it changes pins in knowledge/skill-stacks.json;
// bump it too when changing that file by hand, or no one gets the change.
// A newer catalog only says what can be installed or updated. An installed
// skill keeps the version its user accepted (see skill-commands.js).

// The newest catalog on this computer: the built-in one or the last one fetched.
export function localCatalog(deps, builtin = loadCatalog()) {
  const out = { catalog: builtin, source: 'builtin', checkedAt: 0, warnings: [] };
  const file = deps.paths.skillCatalogCache;
  if (!file) return out;
  try {
    const cache = loadCatalog({ file, readFile: deps.readFile });
    if (Number.isFinite(cache.fetchedAt)) out.checkedAt = cache.fetchedAt;
    if (cache.revision > builtin.revision) Object.assign(out, { catalog: cache, source: 'cache' });
  } catch (err) {
    if (err.code !== 'ENOENT') out.warnings.push('Ignoring unreadable or invalid skill catalog cache.');
  }
  return out;
}

// The same after asking the repository for a newer one. daily: only when that
// was not done in the last day, like the knowledge about agents.
export async function refreshCatalog(deps, builtin, online, { daily = false } = {}) {
  const file = deps.paths.skillCatalogCache;
  const local = localCatalog(deps, builtin);
  let { catalog, source } = local;
  const { warnings } = local;
  const now = deps.now();
  const age = now - local.checkedAt;
  if (online && file && !(daily && age >= 0 && age < DAY)) {
    try {
      const res = await deps.fetchImpl(CATALOG_URL, { signal: AbortSignal.timeout(8000), redirect: 'error' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const chunks = [];
      let bytes = 0;
      for await (const chunk of res.body) {
        bytes += chunk.length;
        if (bytes > 1024 * 1024) throw new Error('catalog exceeds 1 MiB');
        chunks.push(chunk);
      }
      const text = Buffer.concat(chunks).toString('utf8');
      const remote = loadCatalog({ file: CATALOG_URL, readFile: () => text });
      const newer = remote.revision > catalog.revision;
      deps.mkdir(path.dirname(file), { recursive: true });
      (deps.writeRunFile ?? deps.writeFile)(file, JSON.stringify({ ...(newer ? remote : catalog), fetchedAt: now }));
      if (newer) {
        catalog = remote;
        source = 'remote';
      }
    } catch (err) {
      warnings.push('Skill catalog refresh failed, using ' + source + ': ' + (err.code === 'INVALID_CATALOG' ? 'invalid catalog' : err.message));
    }
  }
  return { catalog, source, warnings };
}

// Look up a single skill entry by id from the catalog (or null if unknown).
export function getSkill(id, catalog = loadCatalog()) {
  if (typeof id !== 'string' || !id) return null;
  return catalog.skills.find((s) => s.id === id) ?? null;
}

// Look up a single stack entry by id from the catalog (or null if unknown).
export function getStack(id, catalog = loadCatalog()) {
  if (typeof id !== 'string' || !id) return null;
  return catalog.stacks.find((s) => s.id === id) ?? null;
}

function safeReadFile(readFile, file) {
  try {
    return readFile(file);
  } catch {
    return null;
  }
}

function safeExists(exists, file) {
  try {
    return Boolean(exists(file));
  } catch {
    return false;
  }
}

function safeReaddir(readdir, dir) {
  if (!readdir) return null;
  try {
    const items = readdir(dir);
    return Array.isArray(items) ? items.map((e) => (typeof e === 'string' ? e : e.name)).filter(Boolean) : null;
  } catch {
    return null;
  }
}

function parseJson(text) {
  if (typeof text !== 'string') return null;
  try {
    const obj = JSON.parse(text);
    return isObject(obj) ? obj : null;
  } catch {
    return null;
  }
}

function npmDepsOf(pkg) {
  const deps = new Set();
  for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
    if (isObject(pkg?.[field])) {
      for (const name of Object.keys(pkg[field])) deps.add(name.toLowerCase());
    }
  }
  return deps;
}

const normalizePyName = (name) => name.toLowerCase().replace(/[-_.]+/g, '-');

function parseRequirementsTxt(text) {
  const pkgs = new Set();
  if (typeof text !== 'string') return pkgs;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line || line.startsWith('-')) continue;
    const m = /^([A-Za-z0-9][A-Za-z0-9._-]*)/.exec(line);
    if (m) pkgs.add(normalizePyName(m[1]));
  }
  return pkgs;
}

function extractPkgFromSpec(spec) {
  const m = /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)/.exec(spec);
  return m ? normalizePyName(m[1]) : null;
}

// Extract dependency names from PEP 621, dependency-groups, and Poetry sections
// without triggering on project metadata like name or description.
function parsePyprojectToml(text) {
  const pkgs = new Set();
  if (typeof text !== 'string') return pkgs;
  let section = '';
  let inDepArray = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    const sec = /^\[([^\]]+)\]$/.exec(line);
    if (sec) {
      section = sec[1].trim().toLowerCase();
      inDepArray = false;
      continue;
    }

    const isPoetryDeps = section === 'tool.poetry.dependencies'
      || section === 'tool.poetry.dev-dependencies'
      || /^tool\.poetry\.group\.[^.]+\.dependencies$/.test(section);

    if (isPoetryDeps) {
      const kv = /^([A-Za-z0-9][A-Za-z0-9._-]*)\s*=/.exec(line);
      if (kv) {
        const name = normalizePyName(kv[1]);
        if (name !== 'python') pkgs.add(name);
      }
      continue;
    }

    const isArrayDepsSection = section === 'project'
      || section === 'project.optional-dependencies'
      || section === 'dependency-groups'
      || section === 'tool.pdm.dev-dependencies'
      || /^tool\.hatch\.envs\.[^.]+\.dependencies$/.test(section);

    if (!isArrayDepsSection) continue;

    if (!inDepArray) {
      const start = section === 'project'
        ? /^dependencies\s*=\s*\[(.*)$/.exec(line)
        : /^[A-Za-z0-9_.-]+\s*=\s*\[(.*)$/.exec(line);
      if (!start) continue;
      inDepArray = !start[1].includes(']');
      for (const m of start[1].matchAll(/["']([^"']+)["']/g)) {
        const name = extractPkgFromSpec(m[1]);
        if (name) pkgs.add(name);
      }
      continue;
    }

    for (const m of line.matchAll(/["']([^"']+)["']/g)) {
      const name = extractPkgFromSpec(m[1]);
      if (name) pkgs.add(name);
    }
    if (line.includes(']')) inDepArray = false;
  }
  return pkgs;
}

function segmentMatches(pattern, name) {
  if (!/[*?]/.test(pattern)) return pattern === name;
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`).test(name);
}

function resolveWorkspaces(repo, rawWorkspaces, readdir) {
  const list = Array.isArray(rawWorkspaces)
    ? rawWorkspaces
    : isObject(rawWorkspaces) && Array.isArray(rawWorkspaces.packages)
      ? rawWorkspaces.packages
      : [];
  const dirs = new Set();
  const addDir = (d) => {
    if (dirs.size < MAX_WORKSPACES) dirs.add(d);
  };

  for (const raw of list) {
    if (typeof raw !== 'string') continue;
    const pat = raw.trim().replace(/\/+$/, '');
    if (!pat || pat.startsWith('!')) continue;
    const segs = pat.split(/[\\/]+/).filter((s) => s && s !== '.');
    if (!segs.length || segs.includes('..')) continue;

    if (!segs.some((s) => /[*?]/.test(s))) {
      addDir(path.join(repo, ...segs));
      continue;
    }
    if (!readdir) continue;

    const walk = (dir, idx) => {
      if (dirs.size >= MAX_WORKSPACES) return;
      if (idx === segs.length) {
        addDir(dir);
        return;
      }
      const seg = segs[idx];
      if (seg === '**') {
        walk(dir, idx + 1);
        for (const name of safeReaddir(readdir, dir) ?? []) {
          if (name.startsWith('.') || SKIP_DIRS.has(name)) continue;
          const next = path.join(dir, name);
          if (safeReaddir(readdir, next) !== null) walk(next, idx);
        }
        return;
      }
      const entries = safeReaddir(readdir, dir) ?? [];
      for (const name of entries) {
        if (name.startsWith('.') || SKIP_DIRS.has(name)) continue;
        if (segmentMatches(seg, name)) walk(path.join(dir, name), idx + 1);
      }
    };
    walk(repo, 0);
  }
  return [...dirs];
}

function hasFileWithExtension(repo, extensions, readdir) {
  if (!readdir || !extensions.length) return false;
  const exts = extensions.map((e) => e.toLowerCase());
  const walk = (dir, depth) => {
    const entries = safeReaddir(readdir, dir);
    if (!entries) return false;
    for (const name of entries) {
      if (SKIP_DIRS.has(name) || name.startsWith('.')) continue;
      if (exts.some((ext) => name.toLowerCase().endsWith(ext))) return true;
      if (depth < MAX_SQL_SCAN_DEPTH) {
        if (walk(path.join(dir, name), depth + 1)) return true;
      }
    }
    return false;
  };
  return walk(repo, 0);
}

function prismaHasProvider(schemaText, providers) {
  if (typeof schemaText !== 'string' || !providers.length) return false;
  const wanted = new Set(providers.map((p) => p.toLowerCase()));
  for (const raw of schemaText.split(/\r?\n/)) {
    const line = raw.replace(/\/\/.*$/, '').trim();
    const m = /^provider\s*=\s*["']([^"']+)["']$/.exec(line);
    if (m && wanted.has(m[1].toLowerCase())) return true;
  }
  return false;
}

function collectProjectSignals({ repo, readFile, exists, readdir }) {
  const npm = new Set();
  const pypi = new Set();
  const roots = [repo];

  const rootPkg = parseJson(safeReadFile(readFile, path.join(repo, 'package.json')));
  if (rootPkg) {
    for (const d of npmDepsOf(rootPkg)) npm.add(d);
    for (const wsDir of resolveWorkspaces(repo, rootPkg.workspaces, readdir)) roots.push(wsDir);
  }

  for (const dir of roots) {
    if (dir !== repo) {
      const wsPkg = parseJson(safeReadFile(readFile, path.join(dir, 'package.json')));
      if (wsPkg) for (const d of npmDepsOf(wsPkg)) npm.add(d);
    }
    for (const d of parseRequirementsTxt(safeReadFile(readFile, path.join(dir, 'requirements.txt')))) pypi.add(d);
    for (const d of parsePyprojectToml(safeReadFile(readFile, path.join(dir, 'pyproject.toml')))) pypi.add(d);
  }

  return { npm, pypi, roots };
}

function stackMatches(stack, signals, { repo, readFile, exists, readdir }) {
  const rules = stack.detect ?? {};
  if (rules.fallback) return false;

  if (rules.npm?.some((pkg) => signals.npm.has(pkg.toLowerCase()))) return true;
  if (rules.pypi?.some((pkg) => signals.pypi.has(normalizePyName(pkg)))) return true;

  for (const dir of rules.dirs ?? []) {
    const target = path.join(repo, ...dir.split('/'));
    if (safeExists(exists, target) || safeReaddir(readdir, target) !== null) return true;
  }
  for (const file of rules.dirFiles ?? []) {
    if (safeExists(exists, path.join(repo, ...file.split('/')))) return true;
  }
  if (rules.extensions?.length) {
    if (hasFileWithExtension(repo, rules.extensions, readdir)) return true;
    for (const file of rules.sqlFiles ?? []) {
      if (safeExists(exists, path.join(repo, ...file.split('/')))) return true;
    }
  }
  if (rules.prismaProviders?.length) {
    for (const root of signals.roots) {
      const schema = safeReadFile(readFile, path.join(root, 'prisma', 'schema.prisma'));
      if (prismaHasProvider(schema, rules.prismaProviders)) return true;
    }
  }
  return false;
}

function collectAncestors(stackId, stackById, out = new Set()) {
  for (const p of parentList(stackById.get(stackId)?.extends)) {
    if (!out.has(p) && stackById.has(p)) {
      out.add(p);
      collectAncestors(p, stackById, out);
    }
  }
  return out;
}

// Offline, model-free project stack detection. Falls back to ['generic'].
export function detectStacks({ repo, readFile, exists, readdir = null, catalog = null } = {}) {
  const cat = catalog ?? loadCatalog();
  const fallback = cat.stacks.find((s) => s.detect?.fallback)?.id ?? 'generic';
  if (!repo || typeof readFile !== 'function' || typeof exists !== 'function') return [fallback];

  const signals = collectProjectSignals({ repo, readFile, exists, readdir });
  const matched = new Set();
  for (const stack of cat.stacks) {
    if (stackMatches(stack, signals, { repo, readFile, exists, readdir })) matched.add(stack.id);
  }
  if (!matched.size) return [fallback];

  // Drop ancestors already implied by a more specific matched stack (e.g. react -> web-ui).
  const stackById = new Map(cat.stacks.map((s) => [s.id, s]));
  const implied = new Set();
  for (const id of matched) collectAncestors(id, stackById, implied);

  const out = cat.stacks.map((s) => s.id).filter((id) => matched.has(id) && !implied.has(id));
  return out.length ? out : [fallback];
}

// Build the concise candidate skill list for the given stacks and installed skills.
// Accepts installed as a Set/array of ids or objects ({ id, name, description }).
export function candidatesFor({ stacks = ['generic'], installed = [], catalog = null } = {}) {
  const cat = catalog ?? loadCatalog();
  const stackById = new Map(cat.stacks.map((s) => [s.id, s]));

  const installedById = new Map();
  for (const item of installed ?? []) {
    if (typeof item === 'string') installedById.set(item, { id: item });
    else if (isObject(item)) {
      const key = item.id ?? item.name;
      if (typeof key === 'string' && key) installedById.set(key, item);
    }
  }

  // Expand each requested stack with its inherited stacks (most specific first).
  const stackOrder = [];
  const seenStacks = new Set();
  const addStack = (id) => {
    if (seenStacks.has(id) || !stackById.has(id)) return;
    seenStacks.add(id);
    stackOrder.push(stackById.get(id));
    for (const parent of parentList(stackById.get(id).extends)) addStack(parent);
  };
  for (const id of stacks ?? []) addStack(id);

  const skillOrder = [];
  const seenSkills = new Set();
  for (const stack of stackOrder) {
    for (const [catName, ids] of Object.entries(stack.categories ?? {})) {
      if (catName === 'docs') continue;
      for (const skillId of ids) {
        if (seenSkills.has(skillId)) continue;
        const skill = getSkill(skillId, cat);
        if (!skill) continue;
        seenSkills.add(skillId);
        skillOrder.push(skill);
      }
    }
  }

  return skillOrder.map((skill) => {
    const inst = installedById.get(skill.id);
    const desc = skill.description || inst?.description || '';
    return {
      id: skill.id,
      categories: [...skill.categories],
      description: cut(desc, MAX_DESCRIPTION),
      installed: Boolean(inst),
      requires: [...skill.requires],
      note: skill.note,
    };
  });
}
