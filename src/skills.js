// Skills and agent commands a task can point at with /name: the ones in the
// project (its git root and the folder foreman runs in) and the user's own.
// Read from the folders the agents themselves use; nothing new to install.
import path from 'node:path';
import { isSettingCommand } from './start-settings.js';

// Subdirectories under each agent's project or user root. Nested command
// directories become a:b names. Skill trees can also accept root Markdown.
const SOURCES = [
  { dir: 'skills', kind: 'skill', agent: 'claude' },
  { dir: 'commands', kind: 'command', agent: 'claude', nested: true },
  { dir: 'skills', kind: 'skill', agent: 'codex', userOnly: true },
  { dir: 'prompts', kind: 'command', agent: 'codex' },
  { dir: 'skills', kind: 'skill', agent: 'agents' },
  { dir: 'skills', kind: 'skill', agent: 'gemini' },
  { dir: 'commands', kind: 'command', agent: 'gemini', nested: true, extension: '.toml' },
  { dir: 'skills', kind: 'skill', agent: 'pi', nested: true, flatSkills: true },
  { dir: 'prompts', kind: 'command', agent: 'pi' },
  { dir: 'skills', kind: 'skill', agent: 'copilot' },
  { dir: 'skills', kind: 'skill', agent: 'hermes', nested: true },
  { dir: 'skills', kind: 'skill', agent: 'opencode', nested: true, flatSkills: true },
  { dir: 'command', kind: 'command', agent: 'opencode' },
  { dir: 'commands', kind: 'command', agent: 'opencode' },
];

function userRoots(home, env) {
  const under = (root, dir) => root ? path.join(root, dir) : null;
  const expand = (dir) => dir && home && /^~(?:[/\\]|$)/.test(dir) ? path.join(home, dir.slice(2)) : dir;
  const hermesLegacy = under(home, `.hermes${env.HERMES_DATA_DIR_SUFFIX ?? ''}`);
  const hermesNative = process.platform === 'win32'
    ? under(env.LOCALAPPDATA || under(home, 'AppData/Local'), `hermes${env.HERMES_DATA_DIR_SUFFIX ?? ''}`)
    : hermesLegacy;
  return {
    claude: under(home, '.claude'),
    codex: expand(env.CODEX_HOME) || under(home, '.codex'),
    agents: under(home, '.agents'),
    gemini: under(expand(env.GEMINI_CLI_HOME) || home, '.gemini'),
    pi: expand(env.PI_CODING_AGENT_DIR) || under(home, '.pi/agent'),
    copilot: expand(env.COPILOT_HOME) || under(home, '.copilot'),
    hermes: expand(env.HERMES_HOME) || hermesNative,
    opencode: expand(env.OPENCODE_CONFIG_DIR) || under(env.XDG_CONFIG_HOME || under(home, '.config'), 'opencode'),
    extraCopilot: (env.COPILOT_SKILLS_DIRS || '').split(',').map((dir) => expand(dir.trim())).filter(Boolean),
    hermesLegacy: process.platform === 'win32' && !env.HERMES_HOME ? hermesLegacy : null,
  };
}

// Where each agent keeps the user's own skills: [{ agent, root, dir }]. root is
// the agent's folder; it exists only for an agent the user has.
export function userSkillFolders({ home = null, env = {} } = {}) {
  const roots = userRoots(home ? path.resolve(home) : null, env);
  return SOURCES.filter((s) => s.kind === 'skill' && roots[s.agent])
    .map((s) => ({ agent: s.agent, root: roots[s.agent], dir: path.join(roots[s.agent], s.dir) }));
}

// A name as it is typed after the slash.
export const SKILL_NAME = /^[A-Za-z0-9][A-Za-z0-9_:.-]*$/;

const MAX_DESCRIPTION = 120;
const MAX_DEPTH = 4;
const MAX_SKILL_DEPTH = 6;

// The few frontmatter keys foreman reads (name, description), without a YAML
// library: `key: value`, quoted or not, and `key: >` / `|` followed by
// indented lines. Returns { data, body }.
export function parseFrontmatter(text) {
  const src = String(text ?? '').replace(/^﻿/, '');
  const m = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(src);
  if (!m) return { data: {}, body: src };
  const data = {};
  const lines = m[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const kv = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(lines[i]);
    if (!kv) continue;
    let value = kv[2].trim();
    if (/^[>|][+-]?$/.test(value)) {
      const block = [];
      while (i + 1 < lines.length && (/^\s+\S/.test(lines[i + 1]) || !lines[i + 1].trim())) block.push(lines[++i].trim());
      value = block.filter(Boolean).join(' ');
    } else if (/^(["']).*\1$/.test(value)) {
      value = value.slice(1, -1);
    }
    data[kv[1].toLowerCase()] = value;
  }
  return { data, body: src.slice(m[0].length) };
}

const cut = (s, n) => (s.length <= n ? s : `${s.slice(0, n - 1).trimEnd()}…`);

// First line of the frontmatter description, or else of the body (headings
// lose their #), at most ~120 characters.
export function describe(text) {
  const { data, body } = parseFrontmatter(text);
  const first = (s) => String(s ?? '').split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? '';
  const line = first(data.description) || first(body).replace(/^#+\s*/, '');
  return cut(line, MAX_DESCRIPTION);
}

function safeReaddir(readdir, dir) {
  try {
    return readdir(dir) ?? [];
  } catch {
    return null;
  }
}

// [{ name, file }] found in one source folder.
function scan(source, base, { readdir, exists }) {
  const root = path.join(base, source.dir);
  const top = safeReaddir(readdir, root);
  if (!top) return [];
  if (source.kind === 'skill' && !source.nested) {
    return top.map((n) => ({ name: n, file: path.join(root, n, 'SKILL.md') })).filter((e) => exists(e.file));
  }
  const out = [];
  const extension = source.extension ?? '.md';
  const skill = source.kind === 'skill';
  const maxDepth = skill ? MAX_SKILL_DEPTH : MAX_DEPTH;
  const walk = (dir, prefix, names, depth) => {
    if (skill && names.includes('SKILL.md')) {
      out.push({ name: path.basename(dir), file: path.join(dir, 'SKILL.md') });
      return;
    }
    for (const n of names) {
      if (n.startsWith('.') || n === 'node_modules') continue;
      const full = path.join(dir, n);
      if (n.toLowerCase().endsWith(extension) && (!skill || (depth === 0 && source.flatSkills))) {
        out.push({ name: [...prefix, n.slice(0, -extension.length)].join(':'), file: full });
      } else if (source.nested && depth < maxDepth && !n.toLowerCase().endsWith(extension)) {
        const inner = safeReaddir(readdir, full);
        if (inner) walk(full, [...prefix, n], inner, depth + 1);
      }
    }
  };
  walk(root, [], top, 0);
  return out;
}

const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.agent < b.agent ? -1 : a.agent > b.agent ? 1 : 0);

// Every skill and command for a project. cwd: where foreman runs; repo: its
// git root (or null); home: the user's home folder. Project ones come first,
// then the user's, each sorted by name; a name+agent seen in the project
// hides the user's one, and the nearer folder (cwd) wins over the repo root.
// env supplies agent-specific user root overrides.
// deps: readdir (names), readFile (text), exists. Never throws.
export function listSkills({ cwd, repo = null, home = null, env = {}, readdir, readFile, exists }) {
  const projectRoots = [...new Set([cwd, repo].filter(Boolean).map((p) => path.resolve(p)))];
  const homeRoot = home ? path.resolve(home) : null;
  const seen = new Set();
  const found = { project: [], user: [] };
  const add = (scope, source, entry) => {
    if (!SKILL_NAME.test(entry.name)) return;
    let text = '';
    try {
      text = readFile(entry.file);
    } catch {
      return;
    }
    const { data } = source.kind === 'skill' ? parseFrontmatter(text) : { data: {} };
    const usesDeclaredName = source.kind === 'skill' && source.agent !== 'opencode';
    const name = usesDeclaredName && data.name && SKILL_NAME.test(data.name) ? data.name : entry.name;
    if (source.agent === 'pi' && source.kind === 'skill' && path.basename(entry.file) !== 'SKILL.md' && !data.description) return;
    const key = `${name}\0${source.agent}`;
    if (seen.has(key)) return;
    seen.add(key);
    // TOML command bodies can contain shell and file directives. Use a
    // fixed label here and let the worker inspect the original definition.
    const description = source.extension === '.toml' ? 'Gemini CLI prompt template' : describe(text);
    found[scope].push({ name, kind: source.kind, agent: source.agent, scope, description, path: path.resolve(entry.file) });
  };
  const search = (scope, source, root) => {
    if (!root) return;
    for (const entry of scan(source, root, { readdir, exists })) add(scope, source, entry);
  };
  // A project in the home folder itself: its folders are the user's.
  for (const root of projectRoots) {
    if (root === homeRoot) continue;
    for (const source of SOURCES) {
      if (source.userOnly) continue;
      const dir = source.agent === 'copilot' ? '.github' : `.${source.agent}`;
      search('project', source, path.join(root, dir));
    }
  }
  const roots = userRoots(homeRoot, env);
  for (const source of SOURCES) search('user', source, roots[source.agent]);
  search('user', { dir: 'skills', kind: 'skill', agent: 'hermes', nested: true }, roots.hermesLegacy);
  const copilotSkills = { dir: '', kind: 'skill', agent: 'copilot' };
  for (const root of roots.extraCopilot) search('user', copilotSkills, root);
  return [...found.project.sort(byName), ...found.user.sort(byName)];
}

// /name tokens in a task (after the start or whitespace), in order, once each.
// Setting commands on a line of their own (/leader codex) are not task text.
export function parseSkillTokens(task, { isSettingLine = isSettingCommand } = {}) {
  const names = [];
  for (const line of String(task ?? '').split(/\r?\n/)) {
    if (isSettingLine(line)) continue;
    for (const m of line.matchAll(/(?:^|(?<=\s))\/([A-Za-z0-9][A-Za-z0-9_:.-]*)/g)) {
      const name = m[1].replace(/[.:]+$/, '');
      if (name && !names.includes(name)) names.push(name);
    }
  }
  return names;
}

// The listed skills a task refers to. A name used by several agents gives
// every one of them (each can be passed to the worker of that agent).
export function parseSkillRefs(task, skills, opts) {
  const out = [];
  for (const name of parseSkillTokens(task, opts)) {
    for (const s of skills) if (s.name === name && !out.includes(s)) out.push(s);
  }
  return out;
}

// What Tab completes: the token being typed at the end of the line.
// Returns [matches, token] in readline's completer form.
export function completeSkill(line, skills) {
  const m = /(?:^|\s)\/([A-Za-z0-9_:.-]*)$/.exec(line);
  if (!m) return [[], line];
  const typed = m[1];
  const names = [...new Set(skills.map((s) => s.name))].filter((n) => n.startsWith(typed)).map((n) => `/${n}`);
  return [names, `/${typed}`];
}

// "review (claude skill, /repo/.claude/skills/review/SKILL.md)", for the leader.
export function skillRefText(s) {
  const reference = `${s.name} (${s.agent} ${s.kind}, ${s.path})`;
  if (s.agent === 'gemini' && s.kind === 'command') {
    return `${reference} [Gemini TOML template. Read its prompt field as task guidance. Leave shell and file-inclusion directives unexpanded]`;
  }
  return reference;
}

// The table of `foreman skills` for a person.
export function formatSkills(skills, ui = null) {
  if (!skills.length) {
    return 'No skills or commands found in the project or user folders. Codex user skills are read from ~/.codex/skills or $CODEX_HOME/skills.';
  }
  const dim = (s) => (ui ? ui.dim(s) : s);
  const bold = (s) => (ui ? ui.bold(s) : s);
  const w = Math.min(28, Math.max(...skills.map((s) => s.name.length + 1)));
  const tag = (s) => `${s.agent} ${s.kind}`;
  const tw = Math.max(...skills.map((s) => tag(s).length));
  const lines = [];
  for (const scope of ['project', 'user']) {
    const group = skills.filter((s) => s.scope === scope);
    if (!group.length) continue;
    lines.push(bold(scope === 'project' ? 'Project' : 'Yours'));
    for (const s of group) lines.push(`  ${`/${s.name}`.padEnd(w + 1)}  ${dim(tag(s).padEnd(tw))}  ${s.description}`);
  }
  lines.push(dim('Use one in a task as /name; Tab completes it in foreman new.'));
  return lines.join('\n');
}
