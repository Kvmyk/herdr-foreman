// `foreman "<task>"`: open a place for the leader in herdr or the Herdr app,
// start it, hand it the task.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { slugify, uniqueSlug } from './runs.js';
import { HERDR_KINDS, PROBES, autoArgsOf } from './inventory/kinds.js';
import { EXAMPLE, resolveMentions } from './task.js';
import { classifyScreen, describeBlocked } from './blocked.js';
import { screenTail } from './wait.js';
import { isInside, taskFile as taskPath, autoFile } from './history.js';
import { pathKey } from './pathkey.js';
import { prefsText } from './start-prefs.js';
import { layoutHint } from './layout.js';
import { listSkills, parseSkillRefs, skillRefText } from './skills.js';

export const INSTRUCTIONS_PATH = fileURLToPath(new URL('../leader/INSTRUCTIONS.md', import.meta.url));

// The prompt is one line, because a newline would send it early. A task with
// several lines goes in taskFile and the prompt points at it.
export function buildLeaderPrompt({ task, slug, instructionsPath, foremanCmd = 'foreman', files = [], skills = [], taskFile = null, prefs = {} }) {
  const cmd = foremanCmd === 'foreman' ? '' : ` Run foreman commands as: ${foremanCmd}.`;
  const oneLine = task.replace(/\s*[\r\n]+\s*/g, ' ').trim();
  const body = taskFile ? ` is written in ${taskFile}; read it first.` : `: ${oneLine}`;
  const pointed = files.length
    ? ` Files the user pointed to (read them first): ${files.map((f) => (f.dirty ? `${f.path} (has uncommitted changes)` : f.path)).join(', ')}.`
    : '';
  const asked = skills.length ? ` Skills/commands the user asked for (tell workers to use them): ${skills.map(skillRefText).join(', ')}.` : '';
  return `${prefsText(prefs)}You are the foreman leader for task "${slug}". Read ${instructionsPath} and follow it exactly.${cmd} The user's task${body}${pointed}${asked}`;
}

const samePath = (a, b) => pathKey(a) === pathKey(b);

const failed = (message) => ({ ok: false, message });

// The leader's name in the Herdr app: "<slug>-lead", at most 32 characters
// (hc's limit for a name); n numbers another leader of the same task.
export function leaderName(slug, n = '') {
  const tail = `-lead${n}`;
  return `${slug.slice(0, 32 - tail.length).replace(/-+$/, '')}${tail}`;
}

// One argument the user can paste into their shell. On Windows that is
// PowerShell: single quotes keep $ and backticks literal, ' is doubled.
// Windows PowerShell 5.1 drops double quotes inside native arguments, so they
// become single quotes there.
export function shellQuote(text, platform = process.platform) {
  if (platform === 'win32') return `'${text.replace(/"/g, "'").replace(/'/g, "''")}'`;
  return `"${text.replace(/"/g, '\\"')}"`;
}

async function waitForServer({ herdr, spawnDetached, sleep }) {
  if (await herdr.serverRunning()) return true;
  spawnDetached('herdr', ['server']);
  for (let waited = 0; waited < 10000; waited += 250) {
    await sleep(250);
    if (await herdr.serverRunning()) return true;
  }
  return false;
}

// The Herdr app space whose terminals already work in this repository, so a
// leader started from somewhere without a space (the launcher, a plain
// terminal) joins the project instead of opening a new space each time.
export async function spaceOfRepo({ herdr, repo }) {
  if (!herdr.paneList || !herdr.here) return null;
  const panes = await Promise.resolve().then(() => herdr.paneList()).catch(() => []);
  for (const pane of panes.filter((p) => p.cwd && isInside(p.cwd, repo)).slice(0, 12)) {
    const at = await Promise.resolve().then(() => herdr.here(pane.pane_id)).catch(() => null);
    if (at?.space) return at.space;
  }
  return null;
}

// A leader that stopped on "trust this folder?" is the user's to answer.
// Waits for the answer and for the agent to be ready after it.
// ready: hand it the task; gone: it was closed; timeout: still asking.
export async function waitForTrust({ herdr, name, kind, sleep, waitMs, stepMs = 2000 }) {
  let quiet = 0;
  for (let waited = 0; waited < waitMs; waited += stepMs) {
    await sleep(stepMs);
    const screen = await Promise.resolve().then(() => herdr.agentRead(name)).catch(() => null);
    if (screen === null || classifyScreen(kind, screenTail(screen))) {
      quiet = 0;
      continue;
    }
    const agents = await Promise.resolve().then(() => herdr.agentList()).catch(() => null);
    const agent = agents?.find((a) => a.name === name);
    if (agents && !agent) return 'gone';
    const state = agent?.agent_status;
    if (state === 'idle' || state === 'done') return 'ready';
    // An agent that reports no status is ready once its screen has been free of the question for a while.
    if (state !== 'working' && state !== 'blocked' && ++quiet >= 2) return 'ready';
  }
  return 'timeout';
}

// The configured leader is not installed: which installed agents can lead
// instead, and the two ways to pick one (this task only, or the default).
export function missingLeader(kind, installed, { task = '', platform = process.platform, configFile = 'config.json' } = {}) {
  const head = `${kind} is not installed on this computer, so foreman cannot start it as the leader.`;
  if (!installed.length) return `${head} No other agent that can lead is installed either. Install one of ${HERDR_KINDS.join(', ')} and sign in, then run foreman setup.`;
  const example = task.trim() ? shellQuote(task.trim().split(/\r?\n/)[0], platform) : '"<task>"';
  return `${head} Installed agents that can lead: ${installed.join(', ')}. Start this task with one of them: foreman --leader ${installed[0]} ${example}. To make one the default, put "leader": "${installed[0]}" in ${configFile}.`;
}

// What the user does when the task could not be handed over: answer what the
// leader's screen asks (if anything), then send the prompt by hand.
function byHand({ kind, screen, slug, leader, foremanCmd, backendFlag, prompt, platform, why }) {
  const asks = describeBlocked({ kind, screen, task: slug, name: leader, foremanCmd });
  const answer = asks ? ` The leader ${asks}. Then run:` : ' Answer it there, then run:';
  return `${why}${answer} ${foremanCmd} prompt --task ${slug}${backendFlag} ${leader} ${shellQuote(prompt, platform)}`;
}

// After the leader's agent started: wait out a folder-trust question, then
// hand over the prompt. { text }: what to tell the user (the leader pane stays
// open either way); { failed }: the leader was closed before it got the task.
// A prompt that fails to send is not a failure of the start: the pane is open,
// so the user gets the command that sends it by hand.
export async function handOver({
  herdr, leader, kind, started, paneId, prompt, slug, prefs = {}, sleep, progress = () => {}, trustWaitMs = 180000,
  foremanCmd = 'foreman', backendFlag = '', platform = process.platform,
}) {
  let ready = started.ok;
  const readScreen = async () => screenTail(await Promise.resolve().then(() => herdr.agentRead(leader)).catch(() => ''));
  // The leader runs in the user's own project, so a trust question is theirs
  // to answer. foreman waits for that answer and then hands over the task; the
  // command to do it by hand is shown only when the wait runs out.
  const asked = !ready && started.code !== 'agent_exited' && trustWaitMs > 0 ? classifyScreen(kind, await readScreen()) : null;
  // The user chose auto-answer: they already accepted responsibility, so foreman answers the leader's
  // folder-trust question too, when the screen shows which option means yes.
  if (asked?.type === 'trust') {
    if (prefs.autoAnswer && asked.keys) {
      progress(`${kind} asks whether to trust this folder; answering yes because you chose auto-answer...`);
      await Promise.resolve().then(() => herdr.agentKeys(leader, asked.keys)).catch(() => {});
    } else {
      progress(`${kind} asks whether to trust this folder. Answer it in the leader's tab; foreman waits up to ${Math.round(trustWaitMs / 60000) || 1} min and then gives it the task...`);
    }
    const answer = await waitForTrust({ herdr, name: leader, kind, sleep, waitMs: trustWaitMs });
    if (answer === 'gone') return { failed: 'The leader was closed before it got the task (was the answer to "trust this folder?" no?). Run foreman again when you want to start it.' };
    ready = answer === 'ready';
  }
  const hand = async (why) => byHand({ kind, screen: await readScreen(), slug, leader, foremanCmd, backendFlag, prompt, platform, why });
  if (!ready) return { text: await hand(`The leader is waiting for an answer in pane ${paneId} (${started.message}).`) };
  let sent;
  try {
    sent = await herdr.agentPrompt(leader, prompt, { kind });
  } catch (err) {
    return { text: await hand(`The leader started in pane ${paneId}, but foreman could not give it the task (${err?.message ?? err}).`) };
  }
  let text = `The leader (${kind}) is working on "${slug}" in the foreman tab; switch to it to follow along. `
    + `"${foremanCmd} watch --task ${slug}" shows the workers once it starts them, and "${foremanCmd} runs" lists your runs.`;
  // The text may still sit in the leader's input: say how to look and how to send it.
  if (sent?.submitted === false) {
    text += ` The task may not have been submitted: look at the leader with "${foremanCmd} read --task ${slug}${backendFlag} ${leader}" and, if the text is still in its input, send "${foremanCmd} keys --task ${slug}${backendFlag} ${leader} enter".`;
  }
  return { text };
}

export async function startForeman({
  task, cwd, env, herdr, git, which, config, paths, homedir, exists, spawnDetached, attach, sleep, writeFile, mkdir, readdir = null, readFile = null,
  foremanCmd = 'foreman', instructionsPath = INSTRUCTIONS_PATH, report = () => {}, progress = () => {}, platform = process.platform, prefs = {},
  slug: fixedSlug = null, prompt: fixedPrompt = null, trustWaitMs = 180000,
}) {
  if (!task?.trim()) return failed(`Tell me what you want done, for example:
  foreman "${EXAMPLE}"`);

  progress('Checking the project...');
  const repo = await git.toplevel(cwd);
  if (!repo) return failed('foreman works inside a project folder that uses git, and this folder is not one. Open your project folder and try again.');
  if (samePath(repo, homedir)) {
    return failed(`This looks like your home folder (${repo}), not a project. Open the folder of the project you want to work on and try again.`);
  }
  try {
    await git.head(repo);
  } catch {
    return failed(`The project in ${repo} has no saved version yet. Save a first commit (git add -A, then git commit -m "first version"), then run foreman again.`);
  }
  // --leader and --base apply to this task only.
  if (prefs.leader && prefs.leader !== config.leader) {
    if (!HERDR_KINDS.includes(prefs.leader)) return failed(`"${prefs.leader}" is not an agent foreman can start. Choose one of: ${HERDR_KINDS.join(', ')}.`);
    config = { ...config, leader: prefs.leader };
  }
  if (prefs.base && !(await git.branchExists(repo, prefs.base))) return failed(`The branch "${prefs.base}" does not exist in ${repo}. Check the name (git branch lists them) and try again.`);
  if (!which(config.leader)) return failed(missingLeader(config.leader, HERDR_KINDS.filter((k) => k !== config.leader && which(k)), { task, platform, configFile: paths.config }));

  // A resumed run brings its own slug and prompt; its files were checked when it started.
  const { files, missing } = fixedPrompt ? { files: [], missing: [] } : await resolveMentions({ task, cwd, repo, exists, git });
  if (missing.length) {
    return failed(`I could not find ${missing.length > 1 ? 'these files' : 'this file'}: ${missing.join(', ')}. Check the name (it is relative to ${cwd}), or remove the @ if it is not a file.`);
  }

  // /name in the task: a skill or agent command of the project or the user's; other slashes are text.
  let skills = [];
  if (!fixedPrompt && readdir && readFile) {
    try {
      skills = parseSkillRefs(task, listSkills({ cwd, repo, home: homedir, env, readdir, readFile, exists }));
    } catch {
      skills = [];
    }
  }

  const slug = fixedSlug ?? uniqueSlug(slugify(task), (s) => exists(path.join(paths.runs, `${s}.json`)) || exists(taskPath(paths, s)));
  // In the Herdr app the leader gets a new tab next to the caller's, or a new
  // space when foreman was started outside the app (for example by a mod).
  const app = herdr.kind === 'app';
  const inside = app ? Boolean(env.HC_TERMINAL_ID) : env.HERDR_ENV === '1';

  progress('Opening a tab for the leader...');
  let place;
  // In the app, a caller without a space of its own joins the space of the repository.
  const appSpace = app ? (inside ? (await herdr.here(env.HC_TERMINAL_ID))?.space : null) ?? await spaceOfRepo({ herdr, repo }) : null;
  if (inside || appSpace) {
    const workspaceId = app ? appSpace : env.HERDR_WORKSPACE_ID;
    place = { workspaceId, ...(await herdr.tabCreate({ workspaceId, cwd: repo, label: 'foreman', focus: true })) };
  } else {
    if (!app && !(await waitForServer({ herdr, spawnDetached, sleep }))) return failed('herdr did not start in time. Open herdr once, then try again.');
    place = await herdr.workspaceCreate({ cwd: repo, label: 'foreman', focus: true });
  }

  const live = new Set((await herdr.agentList()).map((a) => a.name).filter(Boolean));
  // In the Herdr app the name carries the task, so a list of every machine's
  // agents shows which run a leader belongs to; herdr keeps the short name.
  let leader = app ? leaderName(slug) : 'lead';
  for (let n = 2; live.has(leader); n++) leader = app ? leaderName(slug, n) : `lead${n}`;

  // Every task is kept for `foreman show` and `foreman resume`; the prompt
  // points at the file only when the task has several lines.
  let taskFile = null;
  const multiline = /[\r\n]/.test(task.trim());
  if (writeFile && !fixedPrompt) {
    const file = taskPath(paths, slug);
    try {
      mkdir?.(path.dirname(file), { recursive: true });
      writeFile(file, `${task.trim()}\n`);
      if (multiline) taskFile = file;
    } catch (err) {
      if (multiline) throw err;
    }
  }
  const prompt = fixedPrompt ? `${prefsText(prefs)}${fixedPrompt}` : buildLeaderPrompt({ task, slug, instructionsPath, foremanCmd, files, skills, taskFile, prefs });
  const lean = config.lean !== false ? PROBES[config.leader]?.leanArgs?.leader ?? [] : [];
  // The user chose auto-answer: the task keeps that choice (spawn reads it), and the leader itself
  // starts in its auto mode, so its foreman and git commands do not ask either. A kind without an
  // auto mode just asks as before. A sandboxed leader (codex) may also write foreman's own folder.
  let autoArgs = [];
  if (prefs.autoAnswer) {
    const dirs = [await git.commonDir?.(repo).catch(() => null), paths.home ?? path.dirname(paths.runs)].filter(Boolean);
    autoArgs = autoArgsOf(PROBES[config.leader], { dirs, platform }) ?? [];
    try {
      mkdir?.(path.dirname(autoFile(paths, slug)), { recursive: true });
      writeFile?.(autoFile(paths, slug), 'auto\n');
    } catch { /* the leader is still told to add --auto */ }
  }
  const args = [...lean, ...autoArgs, ...(config.leaderArgs ?? [])];
  progress(`Starting ${config.leader}, the lead agent (up to ${Math.round((config.startTimeoutMs ?? 0) / 1000)}s)...`);
  // How wide the terminal the task was typed in is: spawn reads the hint from
  // the leader's labels and gives workers tabs of their own on a narrow screen.
  const hint = layoutHint(app && inside ? (await herdr.terminalInfo?.(env.HC_TERMINAL_ID))?.cols : null);
  const started = await herdr.agentStart({
    name: leader, kind: config.leader, pane: place.paneId, cwd: repo, space: place.workspaceId, tab: place.tabId,
    label: app ? `foreman · ${slug}` : 'foreman', focus: true, timeoutMs: config.startTimeoutMs, args,
    labels: { 'foreman.task': slug, 'foreman.role': 'leader', ...(hint ? { 'foreman.layout': hint } : {}) },
    where: `${path.basename(repo)} / ${slug}`,
  });
  const paneId = started.pane ?? place.paneId;
  if (!paneId) return failed(`The leader could not start: ${started.message}`);
  const backendFlag = app && !inside ? ' --backend app' : '';
  const message = await handOver({
    herdr, leader, kind: config.leader, started, paneId, prompt, slug, prefs, sleep, progress, trustWaitMs, foremanCmd, backendFlag, platform,
  });
  if (message.failed) return failed(message.failed);

  report(message.text);
  const dirty = files.filter((f) => f.dirty).map((f) => f.path);
  if (dirty.length) report(`Note: ${dirty.join(', ')} ${dirty.length > 1 ? 'have' : 'has'} changes you have not committed. Workers start from your last commit, so they will not see those changes.`);
  // The Herdr app is a window, not a terminal to attach to: open it if it is closed.
  if (!inside && !app) attach();
  if (!inside && app && !(await herdr.appRunning())) spawnDetached(herdr.appBin, []);
  return { ok: true, slug, leader, paneId, message: message.text, tab: 'foreman' };
}

