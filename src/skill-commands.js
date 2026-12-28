// The skills foreman can give to a worker: what fits this project (skills
// stack, the leader's brief), installing and removing catalog skills (skills
// add, refresh, remove), and finding the ones named in spawn --skills.
import path from 'node:path';
import { loadCatalog, localCatalog, refreshCatalog, detectStacks, candidatesFor, getSkill, getStack } from './skill-catalog.js';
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
  if (p[0] === 'refresh') return (p.length === 1 || (p.length === 2 && SKILL_ID.test(p[1]))) && only('--yes', '--json');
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
    const state = s.installed ? (s.source === 'user' ? 'yours' : s.update ? 'update' : 'installed') : s.problem ? 'unusable' : '-';
    out.push(`  ${s.id.padEnd(width)}  ${state.padEnd(9)}  ${s.categories.join(', ')}`, `  ${' '.repeat(width)}  ${ui.dim(s.description)}`);
    if (s.requires.length) out.push(`  ${' '.repeat(width)}  ${ui.dim(`needs ${s.requires.join(', ')}`)}`);
    if (s.problem) out.push(`  ${' '.repeat(width)}  ${s.problem}; install it again: foreman skills add ${s.id}`);
  }
  if (v.skills.some((s) => !s.installed && !s.problem)) out.push('', 'Install one with: foreman skills add <id>');
  if (v.skills.some((s) => s.update)) out.push('', 'Installed skills marked "update" have a newer version. Review it with: foreman skills refresh');
  if (v.warnings?.length) out.push('', ...v.warnings);
  return out.join('\n');
}

export function skillOps(deps) {
  const io = { paths: deps.paths, readFile: deps.readFile };
  const paths = { home: deps.paths.home ?? path.dirname(deps.paths.runs) };
  const builtin = deps.skillCatalog ?? loadCatalog();
  let catalog = deps.skillCatalog ?? localCatalog(deps).catalog;
  // Use the repository's catalog, asked for at most once a day. Returns warnings.
  async function syncCatalog(online) {
    if (deps.skillCatalog) return [];
    const latest = await refreshCatalog(deps, builtin, online, { daily: true });
    catalog = latest.catalog;
    return latest.warnings;
  }
  const openStore = () => deps.skillStore ?? createSkillStore({ paths, run: deps.run, env: deps.env });
  const openAgents = () => createSkillAgents({ paths, home: deps.homedir ?? null, env: deps.env });
  const listed = (cwd, repo) => listSkills({ cwd, repo, home: deps.homedir, env: deps.env, readdir: deps.readdir, readFile: deps.readFile, exists: deps.exists });

  // Keep the accepted pin and metadata until the user accepts another
  // version. Older installations predate the catalog snapshot.
  function inStore(store, entry) {
    const checked = store.verifySkill(entry.id);
    if (checked.ok) {
      const { manifest } = checked;
      const accepted = manifest.catalogEntry ?? entry;
      if (manifest.repo !== accepted.repo || manifest.path !== accepted.path) return { state: 'problem', reason: 'wrong skill source' };
      if (manifest.commit === accepted.commit && manifest.tree !== accepted.tree) return { state: 'problem', reason: 'wrong skill tree' };
      const update = manifest.tree !== entry.tree && !(accepted.revision >= catalog.revision);
      return { state: 'ok', entry: accepted, update };
    }
    return checked.reason === 'it is not installed' ? { state: 'missing' } : { state: 'problem', reason: checked.reason };
  }

  // The stacks of a repository and the catalog skills for them.
  function fitting(repo) {
    const store = openStore();
    const own = new Set(listed(repo, repo).filter((s) => s.kind === 'skill').map((s) => s.name));
    const stacks = detectStacks({ repo, readFile: deps.readFile, exists: deps.exists, readdir: deps.readdir, catalog });
    const skills = candidatesFor({ stacks, catalog }).map((c) => {
      const { state, reason, entry, update } = inStore(store, getSkill(c.id, catalog));
      if (entry) Object.assign(c, { note: entry.note, requires: entry.requires, description: entry.description, categories: entry.categories });
      // A damaged store copy is not usable, even when an agent has the skill too: spawn refuses it.
      const source = state === 'ok' ? 'foreman' : state === 'missing' && own.has(c.id) ? 'user' : null;
      return { ...c, installed: source !== null, source, ...(update ? { update } : {}), ...(state === 'problem' ? { problem: reason } : {}) };
    });
    return { stacks, skills };
  }

  function catalogEntry(id) {
    const entry = getSkill(id, catalog);
    if (!entry) throw fail('USAGE', `there is no skill "${id}" in foreman's catalog; it has: ${catalog.skills.map((s) => s.id).join(', ')}\nTo start a task with these words, write: foreman -- skills add ${id}`);
    return entry;
  }

  async function install({ entry, revision, ask, store, agents, targets, previous }) {
    const { id } = entry;
    let previewed = false;
    const confirm = async ({ files, scripts }, installed = false) => {
      previewed = true;
      targets ??= agents.plan(id);
      const preview = formatPreview({ entry, files, scripts, storeDir: path.join(paths.home, 'skills', id), targets, installed });
      if (await ask(previous ? `Current commit: ${previous.commit}\n${preview}` : preview) !== true) return false;
      if (previous && !store.verifySkill(id, previous).ok) throw fail('SKILL_CHANGED', `${id} changed or was removed during refresh`);
      return true;
    };
    let skill;
    try {
      skill = await store.installSkill(entry, { confirm, revision });
    } catch (err) {
      if (err.code === 'DECLINED') return null;
      throw err;
    }
    // Already in the store: the copies still need a yes.
    if (!previewed) {
      const { files } = skill.manifest;
      if (!await confirm({ files, scripts: files.filter(looksLikeScript) }, true)) return null;
    }
    return { id, commit: entry.commit, dir: skill.dir, agents: agents.copy(id, skill, targets) };
  }

  async function refreshSkills({ id, ask, online = true }) {
    const store = openStore();
    const agents = openAgents();
    const { catalog: latest, source, warnings } = await refreshCatalog(deps, builtin, online);
    const results = [];
    for (const item of store.listInstalled()) {
      if (id && item.id !== id) continue;
      const entry = getSkill(item.id, latest);
      const result = { id: item.id, previous: item.commit, commit: entry?.commit, tree: entry?.tree, repo: entry?.repo, status: 'skipped' };
      results.push(result);
      try {
        if (!item.ok) throw new Error(item.reason);
        if (!entry) {
          result.reason = 'no longer in the catalog';
          continue;
        }
        const { manifest, reason } = store.verifySkill(item.id);
        if (!manifest) throw new Error(reason);
        if (manifest.repo !== entry.repo || manifest.path !== entry.path) {
          result.reason = `the catalog now takes it from ${entry.repo} (${entry.path}); to switch, run foreman skills remove ${item.id} and then foreman skills add ${item.id}`;
          continue;
        }
        const current = manifest.commit === entry.commit && manifest.tree === entry.tree;
        if (!current && manifest.catalogEntry?.revision >= latest.revision) {
          result.reason = 'no newer catalog available';
          continue;
        }
        const targets = agents.updates(item.id, current ? manifest : null);
        if (current && !targets.length) {
          result.status = 'current';
          continue;
        }
        if (!ask) {
          result.status = 'pending';
          continue;
        }
        const added = await install({ entry, revision: latest.revision, ask, store, agents, targets, previous: manifest });
        result.status = added ? 'updated' : 'declined';
        if (added) result.agents = added.agents;
      } catch (err) {
        result.status = 'failed';
        result.reason = err.message;
      }
    }
    if (id && !results.length) throw fail('USAGE', `the skill "${id}" is not installed by foreman`);
    return { source, warnings, results };
  }

  return {
    refreshSkills,
    syncCatalog,
    fittingSkills: fitting,
    async skillStack({ repo, autoSkills = true, online = true }) {
      const warnings = await syncCatalog(online);
      const { stacks, skills } = fitting(repo);
      return { stacks: stacks.map((id) => ({ id, label: getStack(id, catalog).label })), autoSkills, skills, warnings };
    },
    // ask: awaited with the preview text; only true goes on. Returns null when declined.
    async addSkill({ id, ask, online = true }) {
      await syncCatalog(online);
      const store = openStore();
      const listedEntry = catalogEntry(id);
      const accepted = store.verifySkill(id).manifest?.catalogEntry;
      const entry = accepted?.revision > catalog.revision ? accepted : listedEntry;
      return install({ entry, revision: entry.revision ?? catalog.revision, ask, store, agents: openAgents() });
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
          const found = (from, skill = entry) => ({ id, from, note: skill?.note ?? '', requires: skill?.requires ?? [] });
          const asked = ownSkill(id, kind, named);
          if (asked) return found(asked.path);
          const { state, reason, entry: accepted } = entry ? inStore(store, entry) : { state: 'missing' };
          if (state === 'ok') return found(null, accepted);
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

export function refreshConsent(r, stdout, ask) {
  const yes = r.flags['--yes'];
  const json = r.flags['--json'];
  if (!yes && (json || !ask)) return null;
  return async (preview) => {
    if (!json) stdout.write(`${preview}\n`);
    return yes || await ask('Update it? (y/N) ');
  };
}

export function formatRefresh({ warnings, results }) {
  const lines = [...warnings];
  if (!results.length) lines.push('No skills installed by foreman.');
  for (const r of results) {
    const change = r.commit && r.commit !== r.previous ? ` (${r.previous} -> ${r.commit} from ${r.repo})` : '';
    lines.push(`${r.id}: ${r.status}${change}${r.reason ? ': ' + r.reason : ''}`);
    for (const a of r.agents ?? []) if (a.status !== 'copied') lines.push(`  Left alone: ${a.dir} (${a.reason ?? a.status})`);
  }
  if (results.some((r) => r.status === 'pending')) lines.push('Run foreman skills refresh in a terminal to review updates, or use --yes to agree in advance.');
  return lines.join('\n');
}

export const refreshFailed = (v) => v?.results.some((r) => r.status === 'failed' || r.agents?.some((a) => a.status === 'failed'));

// Runs `foreman skills stack|add|refresh|remove`; returns the exit code.
// ask: a yes/no question on the terminal, or null when there is none.
export async function runSkillsCommand(r, { ops, print, stdout, ui, ask }) {
  const [action, id] = r.positionals;
  if (action === 'refresh') {
    const res = await ops.refreshSkills({ id, ask: refreshConsent(r, stdout, ask) });
    print(res, (v) => stdout.write(`${formatRefresh(v)}\n`));
    return refreshFailed(res) ? 1 : 0;
  }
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
