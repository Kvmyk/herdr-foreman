// Opens workers: one git worktree and one herdr pane per worker, agents
// started in parallel. Panes are stacked to the right of the leader (or, with
// layout "grid" in config.json, sit in columns of up to three); with layout
// "tabs" every worker gets a tab of its own. The run keeps the layout of its
// first spawn (layout.js, chooseLayout).
// In the Herdr app each worker is a terminal in the leader's tab (or a new
// one), stacked the same way while the window is open; otherwise (and with
// layout "grid") the app lays them out. Workers are started as the leader's
// children, so every Herdr client lists them under it.
import path from 'node:path';
import { HERDR_KINDS, PROBES, EFFORT_LEVELS, autoArgsOf, trustArgsOf, startForm } from './inventory/kinds.js';
import { planPanes, chooseLayout, MAX_BESIDE_LEADER } from './layout.js';
import { checkStartFlags, flagsOf, helpTextOf } from './startflags.js';
import { startVersions, missingModels, workerVariables, noModelWarning } from './startform.js';
import { modalShown } from './herdr.js';
import { classifyScreen, describeBlocked } from './blocked.js';
import { recordStartResults, screenError } from './startfail.js';
import { agentVersion } from './inventory/index.js';
import { screenTail } from './wait.js';
import { worktreeRoot, saveRun, loadRun } from './runs.js';
import { readAuto } from './history.js';
import { SKILL_NAME } from './skills.js';
import { fail } from './errors.js';

export const SPEC_PATTERN = /^([a-z][a-z0-9_-]{0,31})=([a-z][a-z0-9-]*)(?::(.+))?$/;
const TASK = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const BRANCH_TYPES = Object.freeze(['feat', 'fix', 'docs', 'refactor', 'test', 'perf', 'chore']);
const BRANCH = new RegExp('^(' + BRANCH_TYPES.join('|') + ')/([a-z0-9][a-z0-9-]{0,39})$');
// The commit that copies the user's uncommitted work into the run base.
const snapshotMessage = (task) => `chore: save the changes you had not committed yet (foreman "${task}")`;

export function parseSpec(s) {
  const m = SPEC_PATTERN.exec(s);
  if (!m) throw fail('BAD_SPEC', `bad worker spec "${s}"; expected name=kind or name=kind:model (name: lowercase letters, digits, - or _)`);
  return { name: m[1], kind: m[2], model: m[3] ?? null };
}

export const MAX_SKILLS = 2;

// --skills "<worker>=<id>+<id>,<worker>=<id>" as a Map of worker name to ids.
export function parseSkills(text, names) {
  const out = new Map();
  if (text === null || text === undefined) return out;
  const bad = (why) => fail('USAGE', `--skills: ${why}; expected "<worker>=<id>+<id>,<worker>=<id>"`);
  for (const part of String(text).split(',').map((s) => s.trim())) {
    const at = part.indexOf('=');
    if (at < 1) throw bad(`cannot read "${part}"`);
    const name = part.slice(0, at).trim();
    const ids = part.slice(at + 1).split('+').map((s) => s.trim());
    if (!names.includes(name)) throw bad(`"${name}" is not a worker of this spawn (${names.join(', ')})`);
    if (out.has(name)) throw bad(`${name} is listed twice`);
    const wrong = ids.find((id) => !SKILL_NAME.test(id));
    if (wrong !== undefined) throw bad(`"${wrong}" is not a skill name`);
    if (ids.length > MAX_SKILLS) throw bad(`at most ${MAX_SKILLS} skills per worker (${name} has ${ids.length})`);
    // A copy's folder name has - for :, so these two would share one folder.
    if (new Set(ids.map((id) => id.replace(/:/g, '-').toLowerCase())).size < ids.length) throw bad(`${name} has the same skill twice`);
    out.set(name, ids);
  }
  return out;
}

// The command-line arguments a worker's agent starts with (model, effort,
// auto mode, lean start), and warnings for what its kind cannot take. env: variables to merge
// something into, for a version of the kind that takes its model from one; null for none.
export function agentArgs({ name, kind, model = null, effort = null, auto = false, full = false, config, dirs = [], worktree = null, version = null }) {
  const probe = startForm(kind, version);
  const args = [...(probe?.startArgs ?? [])];
  const env = model ? probe?.modelEnv?.(model) ?? null : null;
  const warnings = [];
  let isAuto = false;
  if (model && probe) args.push(...probe.modelArgs(model));
  else if (model) warnings.push(`no model flag known for ${kind}; ${name} starts with its default model`);
  if (effort && probe?.effortFromModel && model) warnings.push(`${name}: ${kind} takes effort from the model id; --effort not passed with --model ${model}`);
  else if (effort && probe?.effortArgs) args.push(...probe.effortArgs(effort));
  else if (effort) warnings.push(`no effort setting known for ${kind}; ${name} uses its default effort`);
  // Lean start: fewer tool definitions re-sent on every turn; the user's skills stay.
  // --full keeps MCP servers and all tools, e.g. for a worker that tests a web app in the browser.
  const autoArgs = auto ? autoArgsOf(probe, { dirs }) : null;
  if (autoArgs) {
    args.push(...autoArgs, ...trustArgsOf(probe, { worktree }));
    isAuto = true;
  }
  else if (auto) warnings.push(`no auto-approve mode known for ${kind}; ${name} may still ask for permission`);
  if (config.lean !== false && !full && probe?.leanArgs) args.push(...probe.leanArgs.worker);
  return { args, env, auto: isAuto, warnings };
}

async function validate({ herdr, git, repo, config, task, specs, existing, pane, newTab, effort, branch }) {
  if (specs.length < 1 || specs.length > config.maxWorkers) {
    throw fail('TOO_MANY', `between 1 and ${config.maxWorkers} workers per spawn (got ${specs.length})`);
  }
  if (!TASK.test(task)) throw fail('BAD_TASK', `bad task slug "${task}"; use lowercase letters, digits and -`);
  if (effort && !EFFORT_LEVELS.includes(effort)) throw fail('BAD_EFFORT', `effort must be one of ${EFFORT_LEVELS.join(', ')}`);
  // Runs recorded before named branches keep their old branch names.
  if (existing && !existing.branch) {
    branch = null;
  } else if (existing) {
    if (branch && branch !== existing.branch) throw fail('BAD_BRANCH', `this task already uses branch ${existing.branch}; do not pass a different --branch`);
  } else {
    if (!branch) throw fail('BRANCH_REQUIRED', `the first spawn of a task needs --branch <type>/<name> (type: ${BRANCH_TYPES.join(', ')})`);
    if (!BRANCH.test(branch)) throw fail('BAD_BRANCH', `bad branch "${branch}"; use <type>/<name> with type one of ${BRANCH_TYPES.join(', ')} and name in lowercase letters, digits and - (at most 40 characters)`);
    if (!(await git.validBranchName(repo, branch))) throw fail('BAD_BRANCH', `git does not accept the branch name "${branch}"`);
    if (await git.branchExists(repo, branch)) throw fail('BAD_BRANCH', `branch ${branch} already exists; choose another name`);
  }
  const parsed = specs.map(parseSpec);
  const unknown = parsed.find((w) => !HERDR_KINDS.includes(w.kind));
  if (unknown) throw fail('UNKNOWN_KIND', `herdr cannot start agent kind "${unknown.kind}"`);
  const taken = new Set([
    ...(await herdr.agentList()).map((a) => a.name).filter(Boolean),
    ...(existing?.workers ?? []).map((w) => w.name),
  ]);
  for (const w of parsed) {
    if (taken.has(w.name)) throw fail('NAME_TAKEN', `agent name "${w.name}" is already in use`);
    taken.add(w.name);
  }
  if (!newTab && !pane) throw fail('NO_PANE', 'no pane to open workers next to; run inside herdr or the Herdr app, or pass --new-tab');
  return { parsed, branch };
}

// The title of a worker's own tab (layout tabs).
export const tabTitle = (name, task) => `${name} · ${task}`;

// The Herdr app: the space and tab each worker's terminal will show up in.
async function appPlace({ herdr, pane, newTab, task, workers, layout }) {
  const here = pane ? await herdr.here(pane) : null;
  if (layout === 'tabs') {
    // A tab per worker, all in the leader's space (a new one outside the app).
    let space = here?.space;
    const places = [];
    for (const w of workers) {
      const t = await herdr.tabCreate({ workspaceId: space, cwd: w.worktree, label: tabTitle(w.name, task), focus: false });
      space ??= t.workspaceId;
      places.push({ space, tab: t.tabId, label: tabTitle(w.name, task), ownTab: true });
    }
    return places;
  }
  let place;
  if (!newTab && here?.tab) {
    place = { space: here.space, tab: here.tab, label: null };
  } else {
    const { workspaceId, tabId } = await herdr.tabCreate({ workspaceId: here?.space, cwd: workers[0].worktree, label: `foreman:${task}`, focus: false });
    place = { space: workspaceId, tab: tabId, label: `foreman:${task}` };
  }
  if (layout === 'stack' && herdr.stackLayout) {
    place.stack = await herdr.stackLayout({ leader: pane, space: place.space, tab: place.tab, newTab: place.label !== null, count: workers.length });
  }
  return workers.map(() => place);
}

async function openPanes({ herdr, pane, newTab, task, workers, layout, created }) {
  const openTab = async (options) => {
    const { paneId } = await herdr.tabCreate(options);
    created.push(paneId);
    return paneId;
  };
  // A worker's variables are set when its pane opens; noEnv notes that this herdr could not.
  const place = (w) => ({ cwd: w.worktree, ...(w.env ? { env: w.env, onNoEnv: () => { w.noEnv = true; } } : {}) });
  if (layout === 'tabs') {
    const panes = [];
    for (const w of workers) panes.push(await openTab({ ...place(w), label: tabTitle(w.name, task), focus: false }));
    return panes;
  }
  const { leaderRatio, cols, rows, colRatios, rowRatios } = planPanes(workers.length, { layout, newTab });
  const placeAt = (c, j) => place(workers[rows.slice(0, c).reduce((s, n) => s + n, 0) + j]);
  const split = async (options) => {
    const id = await herdr.paneSplit(options);
    created.push(id);
    return id;
  };
  const region = newTab
    ? await openTab({ ...placeAt(0, 0), label: 'foreman:' + task, focus: false })
    : await split({ pane, direction: 'right', ratio: leaderRatio, ...placeAt(0, 0) });
  const columns = [region];
  for (let i = 1; i < cols; i++) {
    columns.push(await split({ pane: columns[i - 1], direction: 'right', ratio: colRatios[i - 1], ...placeAt(i, 0) }));
  }
  const panes = [];
  for (let c = 0; c < cols; c++) {
    const cell = [columns[c]];
    const ratios = rowRatios[c];
    for (let j = 1; j < rows[c]; j++) {
      cell.push(await split({ pane: cell[j - 1], direction: 'down', ratio: ratios[j - 1], ...placeAt(c, j) }));
    }
    panes.push(...cell);
  }
  return panes;
}

// The end of an agent's pane, by name or by pane id; '' when it cannot be read.
async function readTail(herdr, targets) {
  for (const t of targets.filter(Boolean)) {
    try {
      const tail = screenTail(await herdr.agentRead(t));
      if (tail) return tail;
    } catch { /* the agent may be gone; try the next target */ }
  }
  return '';
}

// Startup dialogs foreman answers by itself in auto mode, and how often it tries.
const AUTO_DIALOGS = ['trust', 'permission', 'update'];
const AUTO_DIALOG_TRIES = 3;

// Press the answer, then wait for the agent to stop being blocked.
async function answerTrust({ herdr, w, keys, sleep, pressed = false }) {
  try {
    if (!pressed) await herdr.agentKeys(w.name, keys);
    for (let waited = 0; waited < 30000; waited += 1000) {
      await sleep(1000);
      const status = (await herdr.agentList()).find((a) => a.name === w.name)?.agent_status;
      if (['idle', 'done', 'working'].includes(status)) return true;
    }
  } catch { /* leave it for the user */ }
  return false;
}

// After a start that did not report ready: read the screen and answer the dialog on it. The
// worktree is foreman's own, so a known trust dialog is answered. In auto mode the user chose
// not to be asked, so permission and update dialogs at startup are answered too, with a few
// tries because one answer can be followed by the next dialog.
// Returns { answered: the dialog type or null, screen, hint-able classification c }.
export async function answerStartDialogs({ herdr, w, auto = false, sleep = null, pressed = false }) {
  let screen = await readTail(herdr, [w.name, w.paneId]);
  const dialogOf = (s) => modalShown(s, w.kind) ?? classifyScreen(w.kind, s);
  let c = dialogOf(screen);
  if (!c) {
    const statusOf = async () => (await herdr.agentList().catch(() => [])).find((a) => a.name === w.name)?.agent_status ?? null;
    let status = await statusOf();
    const waitMs = pressed ? 30000 : (status === 'blocked' ? 6000 : 0);
    for (let waited = 0; sleep && !c && !['idle', 'done'].includes(status) && waited < waitMs; waited += 1000) {
      await sleep(1000);
      screen = await readTail(herdr, [w.name, w.paneId]);
      c = dialogOf(screen);
      if (!c) status = await statusOf();
    }
    if (!c && ['idle', 'done'].includes(status)) {
      await Promise.resolve().then(() => herdr.answered?.(w.paneId ?? w.name)).catch(() => {});
      return { answered: null, ready: true, screen, c: null };
    }
  }
  const tries = auto ? AUTO_DIALOG_TRIES : 1;
  for (let n = 0; n < tries && sleep && c && (c.safeToAnswer || (auto && c.keys && AUTO_DIALOGS.includes(c.type))); n++) {
    if (await answerTrust({ herdr, w, keys: c.keys, sleep, pressed: n === 0 && pressed })) {
      await Promise.resolve().then(() => herdr.answered?.(w.paneId ?? w.name)).catch(() => {});
      return { answered: c.type, ready: true, screen, c };
    }
    // Still blocked: look again, the answer may have brought up the next dialog.
    screen = await readTail(herdr, [w.name, w.paneId]);
    c = dialogOf(screen);
  }
  return { answered: null, ready: false, screen, c };
}

export const dialogWarning = (w, type) => `${w.name}: answered the ${type === 'trust' ? 'folder-trust' : type} dialog of ${w.kind} for its worktree`;

// While an agent starts, answer its folder-trust dialog as soon as it shows,
// instead of letting the start wait out its whole timeout.
export async function watchTrust({ herdr, w, sleep, isDone, answered }) {
  for (let waited = 0; !isDone() && waited < 120000; waited += 1500) {
    await sleep(1500);
    if (isDone()) return;
    const c = classifyScreen(w.kind, await readTail(herdr, [w.name, w.paneId]));
    // The start may have ended while the screen was read: its caller answers then, not twice.
    if (isDone()) return;
    if (c?.safeToAnswer) {
      answered.add(w.name);
      try { await herdr.agentKeys(w.name, c.keys); } catch { /* the start result reports it */ }
      return;
    }
  }
}

// Worker reports live in <worktree>/.foreman/, inside the worker's own folder
// (agents ask before writing outside it) but excluded from git for every worktree.
async function excludeReports({ git, repo, readFile, appendFile, mkdir }) {
  const file = path.join(await git.commonDir(repo), 'info', 'exclude');
  let text = '';
  try {
    text = readFile(file);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  if (text.split(/\r?\n/).some((l) => l.trim() === '.foreman/')) return;
  mkdir(path.dirname(file), { recursive: true });
  appendFile(file, `${text && !text.endsWith('\n') ? '\n' : ''}.foreman/\n`);
}

export async function spawnWorkers({
  herdr, git, paths, config, repo, task, specs, pane, newTab = false, effort = null, full = false, auto = false, branch = null, baseBranch = null, includeUncommitted = false, skills = null, skillSource = null, run = null, env = process.env, prepare = null, writeFile, readFile, appendFile, mkdir, sleep = null, now = Date.now, foremanCmd = 'foreman',
}) {
  const existing = loadRun(task, { paths, readFile });
  const backend = herdr.kind ?? 'herdr';
  if (existing && (existing.backend ?? 'herdr') !== backend) {
    const where = existing.backend === 'app' ? 'the Herdr app' : 'herdr';
    throw fail('USAGE', `task "${task}" runs its workers in ${where}; run foreman spawn from there`);
  }
  // The user's choice about permission questions holds for the whole task: foreman start leaves it
  // behind, and the run keeps it, so a leader that forgets --auto still gets auto workers.
  auto = auto || existing?.auto === true || readAuto(task, { paths, readFile });
  const warnings = [];
  // A run keeps the layout of its first spawn. That spawn looks at the
  // leader's terminal (the hint start left in its labels, its width now) and
  // at whether the desktop window is open; see chooseLayout.
  const windowOpen = backend === 'app' && herdr.appRunning ? await herdr.appRunning() : null;
  const leaderInfo = !existing && backend === 'app' && pane && herdr.terminalInfo ? await herdr.terminalInfo(pane) : null;
  const layout = ['stack', 'grid', 'tabs'].includes(existing?.layout) ? existing.layout : chooseLayout({
    config, ...(existing ? {} : { hint: leaderInfo?.labels?.['foreman.layout'] ?? null, leaderCols: leaderInfo?.cols ?? null, windowOpen }),
  });
  const tabs = layout === 'tabs';
  if (!tabs && !newTab && specs.length > MAX_BESIDE_LEADER[layout] && specs.length <= config.maxWorkers) {
    newTab = true;
    warnings.push(`${specs.length} workers would be too narrow next to the leader; opened them in a new tab`);
  }
  // Tabs of their own need no pane to open next to.
  const checked = await validate({ herdr, git, repo, config, task, specs, existing, pane, newTab: newTab || tabs, effort, branch });
  const parsed = checked.parsed;
  const runBranch = existing ? existing.branch : checked.branch;
  // Every skill is found and checked here, before the snapshot and the worktrees.
  const wanted = parseSkills(skills, parsed.map((w) => w.name));
  const chosen = new Map(parsed.map((w) => [w.name, (wanted.get(w.name) ?? []).map((id) => skillSource.resolve(id, w.kind))]));
  // "No skill" is recorded only when that is known: a skill the user named in
  // the task may reach a worker through its brief alone.
  const noSkills = skillSource && !skillSource.namedInTask() ? [] : undefined;

  // --base: the branch the run starts from and lands on, instead of HEAD and the current branch.
  if (baseBranch && existing && existing.baseBranch !== baseBranch) {
    throw fail('BAD_BASE', existing.baseBranch ? `this task already uses base ${existing.baseBranch}; do not pass a different --base` : 'this task already started from the current branch; do not pass --base later');
  }
  if (baseBranch && !existing) {
    if (!(await git.branchExists(repo, baseBranch))) throw fail('BAD_BASE', `base branch "${baseBranch}" does not exist in ${repo}`);
  }
  const usedBase = existing ? existing.baseBranch ?? null : baseBranch;
  // The checkout holds the uncommitted work; it belongs to the base only when that is the checked-out branch.
  const current = usedBase ? await git.currentBranch(repo).catch(() => null) : null;
  const onCheckout = !usedBase || current === usedBase;

  // Uncommitted work: on the first spawn the user can have it copied into a
  // snapshot commit the workers start from (--include-uncommitted); otherwise
  // the workers never see it, so say so. A dirty repo on a later spawn keeps
  // warning: only the first snapshot is taken.
  let snapshot = existing?.snapshot ?? null;
  let base = existing?.base ?? null;
  const dirty = await git.isDirty(repo);
  if (dirty) {
    if (!onCheckout) {
      warnings.push(`uncommitted changes in ${repo} belong to ${current}, not to the base ${usedBase}, so they are not copied to the workers`);
    } else if (!existing?.base && includeUncommitted) {
      snapshot = await git.createSnapshot(repo, snapshotMessage(task));
      base = snapshot;
    } else {
      warnings.push(`uncommitted changes in ${repo} are not copied to the workers; spawn again with --include-uncommitted to include them`);
    }
  }
  base ??= usedBase ? await git.commitOf(repo, usedBase) : await git.head(repo);
  await excludeReports({ git, repo, readFile, appendFile, mkdir });

  const root = worktreeRoot({ paths, repo, task });
  const workers = parsed.map((w) => ({
    ...w,
    worktree: path.join(root, w.name),
    // wip/<name>/<worker>: <type>/<name> is itself a branch, so workers cannot live below it.
    branch: runBranch ? `wip/${runBranch.split('/')[1]}/${w.name}` : `foreman-work/${task}/${w.name}`,
    reportDir: path.join(root, w.name, '.foreman'),
  }));

  // Remember whether foreman turns on extensions.worktreeConfig, so cleanup can undo it.
  const ownsWorktreeConfig = existing?.ownsWorktreeConfig ?? !(await git.worktreeConfigEnabled(repo));
  const startedAt = new Date(now()).toISOString();
  const record = (previous) => ({
    // History fields (phase, merged, ...) written by later commands stay.
    ...previous,
    task,
    repo,
    base,
    ...(snapshot ? { snapshot } : {}),
    ...(runBranch ? { branch: runBranch } : {}),
    ...(usedBase ? { baseBranch: usedBase } : {}),
    ...(backend === 'app' ? { backend } : {}),
    layout,
    createdAt: previous?.createdAt ?? startedAt,
    updatedAt: startedAt,
    phase: previous?.phase ?? 'spawned',
    ownsWorktreeConfig,
    ...(auto ? { auto: true } : {}),
    workers: [
      ...(previous?.workers ?? []).filter(({ name }) => !workers.some((worker) => worker.name === name)),
      ...workers.map(({ name, kind, model, auto = false, paneId, worktree, branch, reportDir, skills: given, status = 'starting', error = null }) => ({ name, kind, model, auto, paneId, worktree, branch, reportDir, ...(given ? { skills: given.map((s) => s.id) } : {}), startedAt, status, error })),
    ],
  });

  const made = [];
  const created = [];
  let setup;
  let startArgs;
  let known = new Map();
  try {
    for (const w of workers) {
      await git.addWorktree(repo, w.worktree, w.branch, base);
      made.push(w);
      await git.armPushGuard(w.worktree);
      mkdir(w.reportDir, { recursive: true });
    }
    // Copy untracked files and run the setup command before the agents start.
    setup = prepare ? await prepare(workers) : { results: [], warnings: [] };
    warnings.push(...setup.warnings);
    // After the setup, so nothing it does replaces a checked copy.
    for (const w of workers) {
      const list = chosen.get(w.name);
      w.skills = list.length ? list.map((s) => ({ id: s.id, path: skillSource.copy(s, w.worktree).file, ...(s.note ? { note: s.note } : {}), ...(s.requires?.length ? { requires: s.requires } : {}) })) : noSkills;
    }

    // Sandboxed agents (codex) need the repository's .git writable to commit in a worktree.
    const gitDirs = auto ? [await git.commonDir(repo).catch(() => null)].filter(Boolean) : [];
    const { versions, warnings: unread } = await startVersions({ run, kinds: workers.map((w) => w.kind) });
    warnings.push(...unread, ...await missingModels({ run, workers, versions, cwd: repo }));
    known = versions;
    const argsOf = new Map();
    startArgs = workers.map((w) => {
      const start = agentArgs({ name: w.name, kind: w.kind, model: w.model, effort, auto, full, config, dirs: gitDirs, worktree: w.worktree, version: versions.get(w.kind) });
      const variables = workerVariables({ worker: w, patches: start.env, env, app: backend === 'app' });
      w.auto = start.auto;
      w.env = variables.env;
      warnings.push(...start.warnings, ...variables.warnings);
      argsOf.set(w.kind, [...new Set([...(argsOf.get(w.kind) ?? []), ...flagsOf(start.args)])]);
      return start.args;
    });
    // Each kind's start flags are checked once against its own --help.
    if (run) {
      const helpByKind = new Map();
      warnings.push(...await checkStartFlags({ run, byKind: argsOf, helpByKind }));
      for (const [i, w] of workers.entries()) {
        const opt = PROBES[w.kind]?.optionalWorkerArgs;
        if (!opt?.length) continue;
        if (!helpByKind.has(w.kind)) helpByKind.set(w.kind, await helpTextOf(run, w.kind));
        const text = helpByKind.get(w.kind);
        for (const f of opt) if (text?.includes(f) && !startArgs[i].includes(f)) startArgs[i].push(f);
      }
    }
    if (backend === 'app') {
      const places = await appPlace({ herdr, pane, newTab, task, workers, layout });
      workers.forEach((w, i) => { w.place = places[i]; w.paneId = null; });
    } else {
      const panes = await openPanes({ herdr, pane, newTab, task, workers, layout, created });
      workers.forEach((w, i) => { w.paneId = panes[i]; });
      warnings.push(...workers.filter((w) => w.noEnv).map((w) => noModelWarning(w, 'this herdr cannot set a variable for a pane')));
    }
    saveRun(record(loadRun(task, { paths, readFile }) ?? existing), { paths, writeFile, mkdir });
  } catch (err) {
    const cleanupErrors = [];
    const clean = async (resource, remove) => {
      try {
        await remove();
      } catch (cause) {
        cleanupErrors.push(resource + ': ' + (cause?.message ?? cause));
      }
    };
    for (const id of created.reverse()) await clean('pane ' + id, () => herdr.paneClose(id));
    for (const w of made.reverse()) {
      await clean('worktree ' + w.worktree, () => git.removeWorktree(repo, w.worktree));
      await clean('branch ' + w.branch, () => git.deleteBranch(repo, w.branch));
    }
    if (!cleanupErrors.length && !existing && ownsWorktreeConfig && made.length && git.disableWorktreeConfig) {
      await clean('worktree config in ' + repo, async () => {
        if (await git.worktreeConfigEnabled(repo)) await git.disableWorktreeConfig(repo);
      });
    }
    if (cleanupErrors.length) {
      throw Object.assign(new Error(err.message + '\nRollback failed for ' + cleanupErrors.join('\n'), { cause: err }), { code: err.code });
    }
    throw err;
  }

  const answeredEarly = new Set();
  const results = await Promise.all(workers.map(async (w, i) => {
    let done = false;
    if (sleep) watchTrust({ herdr, w, sleep, isDone: () => done, answered: answeredEarly }).catch(() => {});
    try {
      return await herdr.agentStart({
        name: w.name, kind: w.kind, pane: w.paneId, cwd: w.worktree, space: w.place?.space, tab: w.place?.tab, label: w.place?.label,
        timeoutMs: config.startTimeoutMs, args: startArgs[i], env: w.env, stack: w.place?.stack ?? null, index: i,
        // Herdr app only: the leader is the worker's parent, and labels say which run it belongs to.
        parent: pane ?? null, labels: { 'foreman.task': task, 'foreman.role': 'worker' },
        where: `${path.basename(repo)} / ${task}`, windowOpen, ownTab: Boolean(w.place?.ownTab),
      });
    } catch (err) {
      return { ok: false, code: err?.code ?? 'agent_start_failed', message: err?.message ?? String(err), rejected: true };
    } finally {
      done = true;
    }
  }));
  for (const [i, w] of workers.entries()) {
    const res = results[i];
    w.paneId = res.pane ?? w.paneId;
    delete w.place;
    delete w.env;
    delete w.noEnv;
    w.status = res.ok ? 'ready' : 'not_ready';
    w.error = null;
    if (res.ok) continue;
    w.error = `${res.code}: ${res.message}`;
    w.exited = res.code === 'agent_exited';
    if (res.rejected) continue;
    const first = await readTail(herdr, [w.name, w.paneId]);
    if (first) w.screen = first;
    if (!w.exited && res.code !== 'agent_error') {
      const { answered, ready, screen } = await answerStartDialogs({ herdr, w, auto, sleep, pressed: answeredEarly.has(w.name) });
      if (answered || ready) {
        w.status = 'ready';
        w.error = null;
        if (answered) warnings.push(dialogWarning(w, answered));
        continue;
      }
      if (screen) w.screen = screen;
    }
    const hint = describeBlocked({ kind: w.kind, screen: w.screen, task, name: w.name, foremanCmd });
    if (hint) w.error += `; ${hint}`;
    if (w.screen) w.error += `
${w.screen}`;
  }
  try {
    const failed = await Promise.all(workers.filter((w) => w.exited).map(async (w) => ({
      kind: w.kind,
      message: [w.error.split(/\r?\n/)[0], screenError(w.screen)].filter(Boolean).join(': '),
      version: known.get(w.kind) ?? (run ? await agentVersion(run, w.kind, { timeoutMs: 10000 }) : null),
    })));
    recordStartResults({
      paths, readFile, writeFile, mkdir, now,
      failed,
      worked: workers.filter((w) => w.status === 'ready').map((w) => w.kind),
    });
  } catch { /* the note about failures is optional */ }

  saveRun(record(loadRun(task, { paths, readFile }) ?? existing), { paths, writeFile, mkdir });
  return { workers, warnings, snapshot, setup: setup.results };
}
