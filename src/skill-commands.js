// The skills foreman can give to a worker: what fits this project (skills
// stack, the leader's brief), installing and removing catalog skills (skills
// add, skills remove), and finding the ones named in spawn --skills. Only
// `skills add` uses the network. cli.js only routes here.
import path from 'node:path';
import { loadCatalog, detectStacks, candidatesFor, getSkill, getStack } from './skill-catalog.js';
import { createSkillStore } from './skill-store.js';
import { createSkillAgents } from './skill-agents.js';
import { listSkills, parseSkillRefs } from './skills.js';
import { readTask } from './history.js';
import { fail } from './errors.js';

const SKILL_ID = /^[a-z0-9][a-z0-9-]*$/;

// The forms of `foreman skills`. Anything else that starts with the word is a task.
export function skillsSyntax(p, flags = {}) {
  const only = (...allowed) => Object.keys(flags).every((f) => allowed.includes(f));
  if (p.length === 0) return only('--cwd', '--json');
  if (p[0] === 'stack') return p.length === 1 && only('--json');
  if (p[0] === 'add') return p.length === 2 && SKILL_ID.test(p[1]) && only('--yes', '--json');
  if (p[0] === 'remove') return p.length === 2 && SKILL_ID.test(p[1]) && only('--json');
  return false;
}

// For a skill that is already installed; a new one is listed by the store.
const SCRIPT = /\.(?:sh|bash|zsh|ps1|bat|cmd|exe|py|rb|pl|php|lua|[cm]?[jt]sx?)$/i;
const looksLikeScript = (f) => f.mode === '100755' || SCRIPT.test(f.path);

const agentNames = (agents) => agents.map((a) => (a === 'agents' ? 'shared .agents' : a)).join(', ');

// What the user agrees to in `skills add`.
export function formatPreview({ entry, files, scripts, storeDir, targets, installed = false }) {
  const row = (label, text) => `  ${label.padEnd(11)}${text}`;
  const out = [
    `${entry.id}: ${entry.description}`,
    row('from', `https://github.com/${entry.repo} (${entry.path})`),
    row('commit', entry.commit),
    row('license', entry.license),
    row('files', String(files.length)),
    row('scripts', scripts.length ? `${scripts.map((s) => s.path).join(', ')} (foreman never runs them; an agent using the skill may)` : 'none'),
  ];
  if (entry.requires.length) out.push(row('needs', `${entry.requires.join(', ')} (not installed by foreman)`));
  out.push(row(installed ? 'already in' : 'goes to', `${storeDir} (workers get copies from here)`));
  for (const t of targets.filter((x) => x.status !== 'taken')) out.push(row(t.status === 'update' ? 'updates' : 'copied to', `${t.dir} (${agentNames(t.agents)})`));
  for (const t of targets.filter((x) => x.status === 'taken')) out.push(row('left alone', `${t.dir} (${agentNames(t.agents)}): a skill with this name is already there`));
  if (targets.some((t) => t.status !== 'taken')) out.push('  These agents can then use it by themselves in any project.');
  return out.join('\n');
}

export function formatAdded(v) {
  const out = [`${v.id} is installed.`];
  for (const a of v.agents) {
    const who = `${agentNames(a.agents)} (${a.dir})`;
    if (a.status === 'copied') out.push(`  ready in ${who}`);
    else if (a.status === 'taken') out.push(`  left alone: ${who}, a skill with this name is already there`);
    else out.push(`  not copied to ${who}: ${a.reason}`);
  }
  out.push(`To undo: foreman skills remove ${v.id}`);
  return out.join('\n');
}

export function formatRemoved(v) {
  const out = [v.removed ? `${v.id} is removed from foreman.` : `${v.id} was not installed in foreman.`];
  for (const a of v.agents) {
    const who = `${agentNames(a.agents)} (${a.dir})`;
    if (a.status === 'removed') out.push(`  removed from ${who}`);
    else if (a.status === 'changed') out.push(`  kept in ${who}: it was changed after foreman copied it; delete it yourself if you do not need it`);
    else out.push(`  not removed from ${who}: ${a.reason}`);
  }
  return out.join('\n');
}

export function formatStack(v, ui) {
  const out = [`${ui.bold('Project')}  ${v.stacks.map((s) => `${s.label} (${s.id})`).join(', ')}`];
  if (!v.autoSkills) out.push('autoSkills is false in config.json: the leader is not offered these.');
  out.push('', ui.bold('Skills that fit'));
  const width = Math.max(...v.skills.map((s) => s.id.length));
  for (const s of v.skills) {
    const state = s.installed ? (s.source === 'user' ? 'yours' : 'installed') : s.problem ? 'unusable' : '-';
    out.push(`  ${s.id.padEnd(width)}  ${state.padEnd(9)}  ${s.categories.join(', ')}`, `  ${' '.repeat(width)}  ${ui.dim(s.description)}`);
    if (s.requires.length) out.push(`  ${' '.repeat(width)}  ${ui.dim(`needs ${s.requires.join(', ')}`)}`);
    if (s.problem) out.push(`  ${' '.repeat(width)}  ${s.problem}; install it again: foreman skills add ${s.id}`);
  }
  if (v.skills.some((s) => !s.installed && !s.problem)) out.push('', 'Install one with: foreman skills add <id>');
  return out.join('\n');
}

export function skillOps(deps) {
  const io = { paths: deps.paths, readFile: deps.readFile };
  const paths = { home: deps.paths.home ?? path.dirname(deps.paths.runs) };
  const catalog = deps.skillCatalog ?? loadCatalog();
  const openStore = () => deps.skillStore ?? createSkillStore({ paths, run: deps.run, env: deps.env });
  const openAgents = () => createSkillAgents({ paths, home: deps.homedir ?? null, env: deps.env });
  const listed = (cwd, repo) => listSkills({ cwd, repo, home: deps.homedir, env: deps.env, readdir: deps.readdir, readFile: deps.readFile, exists: deps.exists });

  // How a catalog skill stands in foreman's store: { state: ok | problem | missing, reason }.
  function inStore(store, entry) {
    const checked = store.verifySkill(entry.id, entry);
    if (checked.ok) return { state: 'ok' };
    return checked.reason === 'it is not installed' ? { state: 'missing' } : { state: 'problem', reason: checked.reason };
  }

  // The stacks of a repository and the catalog skills for them.
  function fitting(repo) {
    const store = openStore();
    const own = new Set(listed(repo, repo).filter((s) => s.kind === 'skill').map((s) => s.name));
    const stacks = detectStacks({ repo, readFile: deps.readFile, exists: deps.exists, readdir: deps.readdir, catalog });
    const skills = candidatesFor({ stacks, catalog }).map((c) => {
      const { state, reason } = inStore(store, getSkill(c.id, catalog));
      // A damaged store copy is not usable, even when an agent has the skill too: spawn refuses it.
      const source = state === 'ok' ? 'foreman' : state === 'missing' && own.has(c.id) ? 'user' : null;
      return { ...c, installed: source !== null, source, ...(state === 'problem' ? { problem: reason } : {}) };
    });
    return { stacks, skills };
  }

  function catalogEntry(id) {
    const entry = getSkill(id, catalog);
    if (!entry) throw fail('USAGE', `there is no skill "${id}" in foreman's catalog; it has: ${catalog.skills.map((s) => s.id).join(', ')}\nTo start a task with these words, write: foreman -- skills add ${id}`);
    return entry;
  }

  return {
    fittingSkills: fitting,
    skillStack({ repo, autoSkills = true }) {
      const { stacks, skills } = fitting(repo);
      return { stacks: stacks.map((id) => ({ id, label: getStack(id, catalog).label })), autoSkills, skills };
    },
    // ask: awaited with the preview text; only true goes on. Returns null when declined.
    async addSkill({ id, ask }) {
      const entry = catalogEntry(id);
      const store = openStore();
      const agents = openAgents();
      let targets = null;
      const confirm = async ({ files, scripts }, installed = false) => {
        targets = agents.plan(id);
        return await ask(formatPreview({ entry, files, scripts, storeDir: path.join(paths.home, 'skills', id), targets, installed })) === true;
      };
      let skill = store.verifySkill(id, entry);
      if (!skill.ok) {
        try {
          skill = await store.installSkill(entry, { confirm });
        } catch (err) {
          if (err.code === 'DECLINED') return null;
          throw err;
        }
      }
      // It was there already, so the store did not ask: the copies still need a yes.
      if (!targets) {
        const { files } = skill.manifest;
        if (!await confirm({ files, scripts: files.filter(looksLikeScript) }, true)) return null;
      }
      return { id, commit: entry.commit, dir: skill.dir, agents: agents.copy(id, skill, targets) };
    },
    removeSkill({ id }) {
      const agents = openAgents().remove(id);
      const removed = openStore().removeSkill(id);
      if (!removed && !agents.length) throw fail('USAGE', `the skill "${id}" is not installed by foreman; foreman skills stack shows what is\nTo start a task with these words, write: foreman -- skills remove ${id}`);
      return { id, removed, agents };
    },
    // What spawn --skills needs. A skill the user named in the task is their
    // own copy; any other comes from foreman's store first, then from the
    // user's skills. A changed store copy is an error, never passed over.
    skillSource({ task, repo }) {
      const store = openStore();
      const all = listed(deps.cwd, repo);
      const named = parseSkillRefs(readTask(task, io), all);
      const ownSkill = (id, kind, from) => {
        const same = from.filter((s) => s.kind === 'skill' && s.name === id);
        return same.find((s) => s.agent === kind) ?? same[0] ?? null;
      };
      return {
        namedInTask: () => named.length > 0,
        resolve(id, kind) {
          const entry = getSkill(id, catalog);
          const found = (from) => ({ id, from, note: entry?.note ?? '', requires: entry?.requires ?? [] });
          const asked = ownSkill(id, kind, named);
          if (asked) return found(asked.path);
          const { state, reason } = entry ? inStore(store, entry) : { state: 'missing' };
          if (state === 'ok') return found(null);
          if (state === 'problem') throw fail('SKILL_CHANGED', `skill ${id} cannot be used: ${reason}; the user can install it again with: foreman skills add ${id}`);
          const own = ownSkill(id, kind, all);
          if (own) return found(own.path);
          throw fail('USAGE', entry
            ? `skill ${id} is not installed; the user can install it with: foreman skills add ${id}`
            : `unknown skill "${id}"; it is neither in foreman's catalog nor among the user's skills (foreman skills)`);
        },
        copy: ({ id, from }, worktree) => store.copySkill({ from, worktree, id }),
      };
    },
  };
}

// Runs `foreman skills stack|add|remove`; returns the exit code.
// ask: a yes/no question on the terminal, or null when there is none.
export async function runSkillsCommand(r, { ops, print, stdout, ui, ask }) {
  const [action, id] = r.positionals;
  if (action === 'stack') {
    print(await ops.skillStack(), (v) => stdout.write(`${formatStack(v, ui)}\n`));
    return 0;
  }
  if (action === 'remove') {
    const res = await ops.removeSkill({ id });
    print(res, (v) => stdout.write(`${formatRemoved(v)}\n`));
    return res.agents.some((a) => a.status === 'failed') ? 1 : 0;
  }
  const yes = Boolean(r.flags['--yes']);
  const json = Boolean(r.flags['--json']);
  if (!yes && (json || !ask)) throw fail('USAGE', `foreman skills add asks before it installs; ${json ? 'with --json' : 'without a terminal'}, add --yes to agree in advance`);
  if (!json) stdout.write(`Looking at ${id}; nothing is installed yet...\n`);
  const res = await ops.addSkill({
    id,
    ask: async (preview) => {
      if (!json) stdout.write(`${preview}\n`);
      return yes || await ask('Install it? (y/N) ');
    },
  });
  if (!res) {
    stdout.write('Nothing was installed.\n');
    return 0;
  }
  print(res, (v) => stdout.write(`${formatAdded(v)}\n`));
  return res.agents.some((a) => a.status === 'failed') ? 1 : 0;
}
