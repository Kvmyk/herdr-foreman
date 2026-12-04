// Skills and agent commands a task can point at with /name: the ones in the
// project (its git root and the folder foreman runs in) and the user's own.
// Read from the folders the agents themselves use; nothing new to install.
import path from 'node:path';
import { isSettingCommand } from './start-settings.js';

// Where each agent keeps them. dir is relative to a project root or to home;
// layout: 'skill' is <dir>/<name>/SKILL.md, 'command' is <dir>/**/*.md
// (nested folders become a:b names, as in Claude Code), 'flat' is <dir>/*.md.
const SOURCES = [
  { dir: '.claude/skills', kind: 'skill', agent: 'claude', layout: 'skill', scopes: ['project', 'user'] },
  { dir: '.claude/commands', kind: 'command', agent: 'claude', layout: 'command', scopes: ['project', 'user'] },
  { dir: '.codex/skills', kind: 'skill', agent: 'codex', layout: 'skill', scopes: ['user'] },
  { dir: '.codex/prompts', kind: 'command', agent: 'codex', layout: 'flat', scopes: ['project', 'user'] },
  { dir: '.agents/skills', kind: 'skill', agent: 'agents', layout: 'skill', scopes: ['project', 'user'] },
  { dir: '.opencode/command', kind: 'command', agent: 'opencode', layout: 'flat', scopes: ['project'] },
  { dir: '.opencode/commands', kind: 'command', agent: 'opencode', layout: 'flat', scopes: ['project'] },
  { dir: '.config/opencode/command', kind: 'command', agent: 'opencode', layout: 'flat', scopes: ['user'] },
  { dir: '.config/opencode/commands', kind: 'command', agent: 'opencode', layout: 'flat', scopes: ['user'] },
];

// A name as it is typed after the slash.
export const SKILL_NAME = /^[A-Za-z0-9][A-Za-z0-9_:.-]*$/;

const MAX_DESCRIPTION = 120;
const MAX_DEPTH = 4;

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
  const root = path.join(base, ...source.dir.split('/'));
  const top = safeReaddir(readdir, root);
  if (!top) return [];
  if (source.layout === 'skill') {
    return top.map((n) => ({ name: n, file: path.join(root, n, 'SKILL.md') })).filter((e) => exists(e.file));
  }
  if (source.layout === 'flat') {
    return top.filter((n) => n.toLowerCase().endsWith('.md')).map((n) => ({ name: n.slice(0, -3), file: path.join(root, n) }));
  }
  const out = [];
  const walk = (dir, prefix, names, depth) => {
    for (const n of names) {
      const full = path.join(dir, n);
      if (n.toLowerCase().endsWith('.md')) {
        out.push({ name: [...prefix, n.slice(0, -3)].join(':'), file: full });
      } else if (depth < MAX_DEPTH && !n.startsWith('.')) {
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
// env.CODEX_HOME overrides the user's .codex directory.
// deps: readdir (names), readFile (text), exists. Never throws.
export function listSkills({ cwd, repo = null, home = null, env = {}, readdir, readFile, exists }) {
  const projectRoots = [...new Set([cwd, repo].filter(Boolean).map((p) => path.resolve(p)))];
  const homeRoot = home ? path.resolve(home) : null;
  const seen = new Set();
  const found = { project: [], user: [] };
  const add = (scope, source, entry) => {
    if (!SKILL_NAME.test(entry.name)) return;
    const key = `${entry.name}\0${source.agent}`;
    if (seen.has(key)) return;
    let text = '';
    try {
      text = readFile(entry.file);
    } catch {
      return;
    }
    seen.add(key);
    const { data } = parseFrontmatter(text);
    // A skill may name itself; the folder name is what the agent knows it by otherwise.
    const name = source.layout === 'skill' && data.name && SKILL_NAME.test(data.name) ? data.name : entry.name;
    found[scope].push({ name, kind: source.kind, agent: source.agent, scope, description: describe(text), path: path.resolve(entry.file) });
  };
  const search = (scope, root) => {
    for (const source of SOURCES) {
      if (!source.scopes.includes(scope)) continue;
      const codexHome = scope === 'user' && source.agent === 'codex' && env.CODEX_HOME;
      const base = codexHome || root;
      if (!base) continue;
      const location = codexHome ? { ...source, dir: source.dir.slice('.codex/'.length) } : source;
      for (const entry of scan(location, base, { readdir, exists })) add(scope, source, entry);
    }
  };
  // A project in the home folder itself: its folders are the user's.
  for (const root of projectRoots) if (root !== homeRoot) search('project', root);
  search('user', homeRoot);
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
export const skillRefText = (s) => `${s.name} (${s.agent} ${s.kind}, ${s.path})`;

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
