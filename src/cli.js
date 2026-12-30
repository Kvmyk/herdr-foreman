// Command line: `foreman "<task>"` starts a leader; subcommands are the
// mechanics the leader calls from its pane.
import { BACKENDS, checkBackend, detectBackend, callerPane, createBackend, findTool, installed } from './backend.js';
import { createGit } from './git.js';
import { loadConfig, setConfigKey } from './config.js';
import { inventory, saveAgents, agentVersion } from './inventory/index.js';
import { loadKnowledge, builtinKnowledge, describeKnowledge, validateKnowledge } from './knowledge.js';
import { buildBrief, briefSkills } from './brief.js';
import { waitForWorkers } from './wait.js';
import { appendEntries, readEntries, computeStats, computeSkillStats } from './journal.js';
import { spawnWorkers, SPEC_PATTERN } from './spawn.js';
import { loadRun, listRuns, needRun as findRun } from './runs.js';
import { workerStatus, mergeWorkers, land, cleanup, findLeftovers } from './collect.js';
import { startForeman } from './start.js';
import { runSetup, formatSetup, shellHookState, setShellHook, formatShellHook } from './setup.js';
import { recentStartFailures, clearStartFailure } from './startfail.js';
import { fail } from './errors.js';
import { createUi } from './ui.js';
import * as fmt from './format.js';
import { commandUsage, nearSubcommand, usageOf, START_USAGE } from './cli-usage.js';
import { VERSION } from './version.js';
import { describeConfig, formatConfig } from './configcmd.js';
import { runWatch } from './watch.js';
import { statusSeq } from './status.js';
import { EXAMPLE } from './task.js';
import { RUN_COMMANDS, runOps, runCommand } from './run-commands.js';
import { setupSettings, prepareWorktrees, formatSetup as formatWorktreeSetup } from './worktree-setup.js';
import { afterWait, afterMerge, afterLand, afterCleanup } from './history.js';
import { takePrefs } from './start-prefs.js';
import { runAsk } from './ask.js';
import { findRecipes } from './recipes.js';
import { formatStatsMd } from './summary.js';
import { runDemo } from './demo.js';
import { ensureLauncher, runLauncher, stopLauncher, LAUNCHER_NAME } from './launcher.js';
import { createInterface } from 'node:readline';
import path from 'node:path';
import { listSkills, formatSkills } from './skills.js';
import { skillOps, skillsSyntax, runSkillsCommand, refreshConsent, formatRefresh, refreshFailed } from './skill-commands.js';

// What a person reads first: how to start a task and look after runs.
// The leader's subcommands are in `foreman help leader`.
const HELP = `foreman: describe a task; a lead agent splits it across your coding agents in herdr or the Herdr app.

Start a task (in your project's git folder):
  foreman "<task>"                     start a leader for the task; point at files with @name,
                                       e.g. @src/login.js; links work too
  foreman -f task.md                   same, with the task written in a file (or piped in: ... | foreman)
  foreman -- <task words...>           same, when the task starts with a subcommand name
  new                                  ask for the task in this terminal (plain foreman does the same
                                       once setup has run)
  foreman --leader <kind> --base <branch> "<task>"
                                       this task only: lead with another agent, start from <branch>
                                       and land there instead of on the current branch
  foreman --auto-answer --include-uncommitted "<task>"
                                       answer the leader's two usual questions in advance
  foreman --backend app|herdr ...      start in the Herdr app or in herdr (default: where you run it)

Set up and check:
  demo                                 a 30-second simulated run, nothing installed or paid: see what foreman does
  setup                                check herdr, git and your agents, add the shortcut (doctor: same)
  agents                               agents installed here: signed in? which models?
  config                               the settings in use, and where foreman keeps its files
  skills                               skills and agent commands you can point at in a task with /name
  skills stack                         what this project is built with, and hand-picked skills that fit it
  skills add|remove <id>               install or remove one. Use skills refresh [<id>] for updates

Follow and finish runs:
  runs                                 earlier and current runs: phase, branch, workers, cost
  watch --task <slug>                  what each worker is doing, refreshed until all have finished
  show --task <slug>                   one run: the task, workers, reports, tokens and estimated cost
  diff --task <slug> [--stat] [<worker>]
                                       what the run (or one worker) changed against its base
  resume --task <slug>                 start a new leader that continues an interrupted run
  cleanup [--all]                      list runs left behind; --all cleans them up

Where to start: Ctrl+B then F in herdr, Ctrl+Shift+Y in the Herdr app, or foreman "<task>" in any terminal.
From the Herdr phone app: open a terminal in your project and type foreman new.
Examples:
  foreman "fix the login page so it shows an error for a wrong password, see @src/login.js"
  foreman -f task.md                   a longer task written in a file
  foreman runs                         what ran, and what it cost

Foreman never pushes and creates no pull request. It arms a push guard (a tripwire) on each worker worktree.
All commands, including the ones the leader uses: foreman help leader. One command: foreman <command> --help.
More: docs/troubleshooting.md, docs/faq.md and https://github.com/Kvmyk/herdr-foreman
`;

// Every subcommand: the ones the leader calls, and the rarer ones for you.
const LEADER_HELP = `foreman: every subcommand (add --json for machine-readable output).

The leader's subcommands:
  brief                                everything the leader needs to plan, as JSON
  spawn --task <slug> [--new-tab] [--effort low|medium|high|xhigh|max] [--full] [--auto] [--branch <type>/<name>] [--base <branch>] [--include-uncommitted] [--skills "<name>=<id>+<id>,..."] <name>=<kind>[:<model>]...
                                       open workers in their own worktrees and panes
                                       (claude workers start lean unless --full;
                                       --auto starts workers in their auto-approve mode
                                       (kept for the task; claude and codex keep pushes blocked, agy,
                                       opencode and gemini rely on the push guard of the worktree);
                                       --include-uncommitted starts workers from a copy
                                       that also holds the changes not committed yet;
                                       --base starts the run from that branch and land merges into it;
                                       --skills copies at most 2 skills per worker into its worktree)
  wait --task <slug> [--phase investigate|implement] [--only a,b] [--timeout ms]
                                       block until workers finish or one needs attention
  status --task <slug>                 what each worker changed and reported
  merge --task <slug> [--only a,b]     collect committed work on the run branch
  land --task <slug> [--title <summary>]
                                       merge the run branch into your current branch (or the run's --base)
  cleanup --task <slug> [--delete-branch]
                                       close worker panes, remove worktrees and worker branches
  close-leader                         close the calling leader's pane (its last step)
  prompt --task <slug> <name> "<text>" send an agent a message
  read --task <slug> <name> [--lines n]
                                       print what an agent's pane shows (n lines of history too)
  keys --task <slug> <name> <key>...   press keys in an agent's pane: enter, esc, up, down, 1, ...
                                       (prompt, read and keys also take --backend app|herdr)
  respawn --task <slug> <name>[=<kind>[:<model>]]
                                       restart a worker that stopped, in its own worktree
  journal add <file.json>              record how each worker did
  journal stats [--md]                 results per category and agent; --md is a table to paste
  knowledge show|stale                 what foreman knows about agents and stale model families
  knowledge refresh [--yes]            fetch knowledge now and run skills refresh
  knowledge validate <file>            check a knowledge file (exits 1 when it is invalid)

For you:
  demo [--fast]                        a 30-second simulated run in this terminal; needs no herdr, agent or git
  agents                               agents installed here: signed in? which models?
  setup                                check herdr, git and your agents, add the herdr shortcut
  doctor                               the same checks as setup
  doctor --clear-start-failure <kind>  forget that an agent failed to start, so the leader can use it again
  config                               the settings in use, with defaults, and where foreman keeps its files
  skills [--cwd <dir>]                 skills and agent commands of the project and your own; point at
                                       one in a task with /name
  skills stack                         the stacks found in this project and the catalog skills for them
  skills add <id> [--yes]              install a catalog skill for workers and your own agents; shows
                                       where it comes from and asks first
  skills remove <id>                   undo that; copies you changed stay
  skills refresh [<id>] [--yes]        review updates one by one. With --json or no terminal, both
                                       refresh commands only list pending updates unless you give --yes
  new                                  ask for the task in this terminal
  launcher [--ensure]                  a terminal that stays open and takes one task after another,
                                       with numbered settings; made for the Herdr phone app.
                                       --ensure opens one when config.json has "launcher": true
  launcher on|off                      keep a launcher terminal named foreman open for the Herdr
                                       phone app, or stop it (saved as "launcher" in config.json)
  shell-hook [on|off]                  Windows: whether your PowerShell profile tells the Herdr app
                                       about cd; on adds a few marked lines (backed up), off removes them
  runs                                 earlier and current runs: phase, branch, workers, cost
  show --task <slug> [--md]            one run: the task, workers, reports, tokens and estimated cost;
                                       --md is a summary to paste (no paths or task text)
  watch --task <slug> [--interval seconds]
                                       what each worker is doing, refreshed until all have finished
  diff --task <slug> [--stat] [<worker>]
                                       what the run (or one worker) changed against its base
  checkpoint --task <slug> [file.json]  save or read proposals and decisions
  dispatch --task <slug> <name> <ids> <text>  send approved work and track delivery
  diagnose --task <slug> --argv <json-array>  check base, workers and merge prefixes
  resume --task <slug>                 start a new leader that continues an interrupted run
  cleanup [--all]                      list runs left behind (open workers, worktrees); --all cleans them
  --version                            the installed version

Starting a task: foreman --help.
`;

// Each subcommand: flags it accepts (true = takes a value), required flags,
// and which positional arguments are valid (given the flags).
const COMMANDS = {
  agents: { flags: { '--json': false, '--quick': false }, positionals: (p) => p.length === 0 },
  brief: { flags: { '--json': false, '--refresh': false }, positionals: (p) => p.length === 0 },
  spawn: { flags: { '--task': true, '--new-tab': false, '--effort': true, '--full': false, '--auto': false, '--include-uncommitted': false, '--branch': true, '--base': true, '--skills': true, '--json': false }, required: ['--task'], positionals: (p) => p.length > 0 && p.every((s) => SPEC_PATTERN.test(s)) },
  wait: { flags: { '--task': true, '--phase': true, '--only': true, '--timeout': true, '--json': false }, required: ['--task'], positionals: (p) => p.length === 0 },
  status: { flags: { '--task': true, '--json': false }, required: ['--task'], positionals: (p) => p.length === 0 },
  merge: { flags: { '--task': true, '--only': true, '--json': false }, required: ['--task'], positionals: (p) => p.length === 0 },
  land: { flags: { '--task': true, '--title': true, '--json': false }, required: ['--task'], positionals: (p) => p.length === 0 },
  cleanup: { flags: { '--task': true, '--all': false, '--delete-branch': false, '--json': false }, positionals: (p) => p.length === 0 },
  'close-leader': { flags: { '--json': false }, positionals: (p) => p.length === 0 },
  // --task is required so that a task such as "read the docs" still starts a leader.
  prompt: { flags: { '--task': true, '--backend': true, '--json': false }, required: ['--task'], positionals: (p) => p.length === 2 },
  read: { flags: { '--task': true, '--backend': true, '--lines': true }, required: ['--task'], positionals: (p) => p.length === 1 },
  keys: { flags: { '--task': true, '--backend': true, '--json': false }, required: ['--task'], positionals: (p) => p.length >= 2 },
  journal: { flags: { '--json': false, '--md': false }, positionals: (p, flags) => (p[0] === 'add' && p.length === 2 && !flags['--md']) || (p[0] === 'stats' && p.length === 1) },
  knowledge: { flags: { '--json': false, '--yes': false }, positionals: (p, flags) => p[0] === 'refresh' ? p.length === 1
    : !flags['--yes'] && ((['show', 'stale'].includes(p[0]) && p.length === 1) || (p[0] === 'validate' && p.length === 2)) },
  watch: { flags: { '--task': true, '--interval': true }, required: ['--task'], positionals: (p) => p.length === 0 },
  config: { flags: { '--json': false }, positionals: (p) => p.length === 0 },
  help: { flags: {}, positionals: (p) => p.length === 0 || (p.length === 1 && p[0] === 'leader') },
  demo: { flags: { '--fast': false }, positionals: (p) => p.length === 0 },
  setup: { flags: { '--json': false, '--quiet': false, '--postinstall': false }, positionals: (p) => p.length === 0 },
  doctor: { flags: { '--json': false, '--clear-start-failure': true }, positionals: (p) => p.length === 0 },
  // No words after them, so "new login page" and "launcher is slow" are still tasks.
  new: { flags: {}, positionals: (p) => p.length === 0 },
  launcher: { flags: { '--ensure': false, '--json': false }, positionals: (p) => p.length === 0 || (p.length === 1 && ['on', 'off'].includes(p[0])) },
  'shell-hook': { flags: { '--json': false }, positionals: (p) => p.length === 0 || (p.length === 1 && ['on', 'off'].includes(p[0])) },
  skills: { flags: { '--cwd': true, '--yes': false, '--json': false }, positionals: skillsSyntax },
  ...RUN_COMMANDS,
};

const USAGE_CODES = new Set(['USAGE', 'BAD_SPEC', 'TOO_MANY', 'BAD_TASK', 'BAD_EFFORT', 'BAD_BRANCH', 'BAD_BASE', 'BRANCH_REQUIRED', 'UNKNOWN_KIND', 'NAME_TAKEN', 'NO_PANE', 'INVALID_ENTRY', 'NO_RUN']);

function parseFlags(args, spec) {
  const flags = {};
  const positionals = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith('--')) {
      positionals.push(a);
      continue;
    }
    if (!(a in spec.flags)) return { error: `unknown option ${a}` };
    if (spec.flags[a]) {
      if (i + 1 >= args.length) return { error: `${a} needs a value` };
      flags[a] = args[++i];
    } else {
      flags[a] = true;
    }
  }
  const missing = (spec.required ?? []).find((f) => !(f in flags));
  if (missing) return { error: `missing ${missing}` };
  if (!spec.positionals(positionals, flags)) return { error: 'unexpected arguments' };
  return { flags, positionals };
}

// Decide between starting a leader and running a subcommand. A task may
// begin with a subcommand word ("status of the app is wrong"), so a
// subcommand is chosen only when the rest of the line fits it.
// `--backend <name>` before or after a task picks where the leader starts.
export function route(argv) {
  const at = argv[0] === '--backend' ? 0 : argv.at(-2) === '--backend' ? argv.length - 2 : -1;
  if (at >= 0 && BACKENDS.includes(argv[at + 1])) {
    const r = route([...argv.slice(0, at), ...argv.slice(at + 2)]);
    if (r.kind === 'start') return { ...r, backend: argv[at + 1] };
    return { kind: 'usage', message: 'foreman --backend goes with a task, e.g. foreman --backend app "fix the login"' };
  }
  if (argv[0] === '--backend') return { kind: 'usage', message: `foreman --backend is ${BACKENDS.join(' or ')}` };
  // --auto-answer and --include-uncommitted in front of a task answer the leader's questions in advance.
  const { prefs, rest, error } = takePrefs(argv);
  if (error) return { kind: 'usage', message: `foreman ${error}, e.g. foreman --leader codex "fix the login"\nUsage: ${START_USAGE}` };
  if (rest.length < argv.length) {
    const r = route(rest);
    return r.kind === 'start' ? { ...r, prefs } : { kind: 'usage', message: `foreman --auto-answer, --include-uncommitted, --leader and --base go in front of a task, e.g. foreman --auto-answer "fix the login"\nUsage: ${START_USAGE}` };
  }
  if (argv.length === 0) return { kind: 'help', code: 2 };
  if (argv[0] === '--') return { kind: 'start', task: argv.slice(1).join(' ') };
  if (['-f', '--file'].includes(argv[0])) {
    return argv.length === 2 ? { kind: 'start', file: argv[1] } : { kind: 'usage', message: `foreman ${argv[0]} needs one file name, e.g. foreman -f task.md` };
  }
  if (argv[0].startsWith('--file=') && argv.length === 1) return { kind: 'start', file: argv[0].slice(7) };
  if (['--help', '-h'].includes(argv[0]) && argv.length === 1) return { kind: 'help', code: 0 };
  if (['--version', '-v'].includes(argv[0]) && argv.length === 1) return { kind: 'version' };
  const name = argv[0];
  if (name in COMMANDS && name !== 'help' && argv.length === 2 && ['--help', '-h'].includes(argv[1])) return { kind: 'help', code: 0, topic: name };
  const spec = COMMANDS[name];
  if (!spec || /\s/.test(name)) {
    const near = /\s/.test(name) ? null : nearSubcommand(name);
    // A typo of a subcommand, alone or with flags, is not a task: a leader
    // started for "statsu" would cost a whole run.
    if (near && (argv.length === 1 || argv.slice(1).some((a) => a.startsWith('--')))) {
      return { kind: 'usage', message: `foreman: unknown subcommand ${name}. Did you mean "foreman ${near}"?\nUsage: ${usageOf(near)}\nTo start a task that begins with "${name}", write: foreman -- ${argv.join(' ')}` };
    }
    return { kind: 'start', task: argv.join(' ') };
  }
  const parsed = parseFlags(argv.slice(1), spec);
  if (!parsed.error) return { kind: 'command', name, ...parsed };
  // A subcommand alone ("foreman status") is missing its --task, not a one-word task.
  if (argv.length === 1 || argv.slice(1).some((a) => a.startsWith('--'))) {
    const asTask = argv.length === 1 ? `\nTo start a task named "${name}", write: foreman -- ${name}` : '';
    return { kind: 'usage', message: `foreman ${name}: ${parsed.error}\nUsage: ${usageOf(name)}${asTask}` };
  }
  return { kind: 'start', task: argv.join(' ') };
}

function defaultOps(deps) {
  // A run keeps the backend its workers were started in; everything else
  // goes where foreman runs now.
  const here = (flag = null) => detectBackend({ env: deps.env, flag, installed: (name) => installed(name, deps) });
  const backend = (name) => createBackend(name, deps);
  const backendOf = (run) => backend(run.backend ?? 'herdr');
  const git = () => createGit({ run: deps.run });
  const config = () => loadConfig({ paths: deps.paths, readFile: deps.readFile });
  const needRun = (task) => findRun(task, { paths: deps.paths, readFile: deps.readFile, readdir: deps.readdir });
  const agentBackend = (task, flag) => {
    if (flag) return backend(checkBackend(flag));
    return backend(loadRun(task, { paths: deps.paths, readFile: deps.readFile })?.backend ?? here());
  };
  const note = (task, change) => runOps(deps).noteRun(task, change);
  // Every full look at the agents is kept for the desktop prompt.
  const inv = async ({ versions = true } = {}) => saveAgents({ writeFile: deps.writeFile, file: deps.paths.agentsCache }, await inventory({
    run: deps.run, which: deps.which, env: deps.env, readJson: deps.readJson, exists: deps.exists,
    home: deps.homedir, exclude: config().excludeKinds, versions,
  }));

  // Only someone who chose it ("launcher": true in config.json) gets a launcher terminal.
  const launcher = async () => {
    try {
      const cfg = config();
      if (cfg.launcher !== true) return { status: 'off' };
      return await ensureLauncher({ config: cfg, run: deps.run, hc: findTool('hc', deps), homedir: deps.homedir });
    } catch (err) {
      return { status: 'failed', reason: err.message };
    }
  };

  // "launcher": true or false in config.json, from setup's question, `foreman
  // launcher on|off` or the switch in the desktop prompt. Off also ends the
  // launcher terminal --ensure started.
  const setLauncher = async (on) => {
    setConfigKey({ file: deps.paths.config, readFile: deps.readFile, writeFile: deps.writeFile }, 'launcher', on);
    if (on) return { launcher: true, ...(await launcher()) };
    let hc = null;
    try {
      hc = findTool('hc', deps);
    } catch {
      // nothing to stop without herdr-core
    }
    return { launcher: false, status: 'off', ...(await stopLauncher({ run: deps.run, hc })) };
  };

  const setupDeps = () => ({
    run: deps.run, which: deps.which, env: deps.env, cwd: deps.cwd, homedir: deps.homedir, platform: deps.platform, paths: deps.paths,
    readFile: deps.readFile, writeFile: deps.writeFile, removeFile: deps.removeFile, exists: deps.exists, tmpdir: deps.tmpdir,
    nodeVersion: deps.nodeVersion, inventory: inv, ensureLauncher: launcher,
  });

  return {
    inventory: inv,
    ensureLauncher: launcher,
    setLauncher,
    // Whether config.json says anything about the launcher yet (true or false).
    launcherChosen() {
      try {
        const user = JSON.parse(deps.readFile(deps.paths.config));
        return Boolean(user && typeof user === 'object' && 'launcher' in user);
      } catch (err) {
        // A missing file has no answer yet; one foreman cannot read is not asked about.
        return err.code !== 'ENOENT';
      }
    },
    setup: (opts) => runSetup(setupDeps(), opts),
    clearStartFailure: (kind) => clearStartFailure(kind, deps),
    // No answer: what the profiles hold now; true or false: add or remove the block.
    shellHook: (on) => (on === undefined ? shellHookState(setupDeps()) : setShellHook(setupDeps(), on)),
    autoSetupOff: () => Boolean(deps.env?.FOREMAN_NO_SETUP) || config().autoSetup === false,
    // First run of a task: set up quietly once, unless the user turned it off.
    async ensureSetup() {
      try {
        if (this.autoSetupOff() || deps.exists(deps.paths.setupState)) return null;
        return await runSetup(setupDeps(), { quiet: true });
      } catch {
        return null;
      }
    },
    async brief({ refresh = false } = {}) {
      const cfg = config();
      const g = git();
      const now = deps.now();
      const file = deps.paths.agentsCache && `${deps.paths.agentsCache}.brief`;
      const saved = file && !refresh ? deps.readJson(file) : null;
      const entries = Array.isArray(saved) ? saved.filter((entry) =>
        Number.isFinite(entry?.at) && now >= entry.at && now - entry.at < 60000
        && entry.agent?.status === 'ready' && Array.isArray(entry.agent.models)) : [];
      const repo = await g.toplevel(deps.cwd);
      const syncSkills = async () => {
        const ops = skillOps(deps);
        return { ops, warnings: await ops.syncCatalog(Boolean(cfg.knowledgeUrl)) };
      };
      const [agents, know, repoDirty, catalog] = await Promise.all([
        inventory({
          run: deps.run, which: deps.which, env: deps.env, readJson: deps.readJson, exists: deps.exists,
          home: deps.homedir, exclude: cfg.excludeKinds, versions: false, timeoutMs: 4000,
          cached: entries.map(({ agent }) => agent),
        }),
        loadKnowledge({ paths: deps.paths, fetchImpl: deps.fetchImpl, readFile: deps.readFile, writeFile: deps.writeFile, now: deps.now(), knowledgeUrl: cfg.knowledgeUrl }),
        repo ? g.isDirty(repo) : null,
        cfg.autoSkills === false ? { warnings: [] } : syncSkills().catch((err) => ({ warnings: [`no skills to pick from: ${err.message}`] })),
      ]);
      if (file) {
        saveAgents({ writeFile: deps.writeFile, file: deps.paths.agentsCache }, agents);
        const ready = agents.filter((agent) => agent.status === 'ready')
          .map((agent) => entries.find((entry) => entry.agent === agent) ?? { at: now, agent });
        try {
          deps.writeFile(file, JSON.stringify(ready));
        } catch { /* brief can still use the live results */ }
      }
      const journal = readEntries({ path: deps.paths.journal, readFile: deps.readFile });
      const warnings = [...know.warnings, ...catalog.warnings];
      let skills = null;
      if (catalog.ops) {
        try {
          const fit = catalog.ops.fittingSkills(repo ?? deps.cwd);
          skills = briefSkills({ stacks: fit.stacks, candidates: fit.skills, stats: computeSkillStats(journal) });
        } catch (err) {
          warnings.push(`no skills to pick from: ${err.message}`);
        }
      }
      return buildBrief({
        agents,
        knowledge: know.knowledge,
        knowledgeSource: know.source,
        modelsDev: know.modelsDev,
        stats: computeStats(journal),
        skills,
        recipes: findRecipes({ repo: repo ?? deps.cwd, configFile: deps.paths.config, readdir: deps.readdir, readFile: deps.readFile }),
        config: cfg,
        warnings,
        repoDirty,
        startFailures: await recentStartFailures({
          paths: deps.paths, readFile: deps.readFile, now: deps.now, versionOf: (kind) => agentVersion(deps.run, kind, { timeoutMs: 4000 }),
        }),
        now: deps.now(),
      });
    },
    // force: fetch the knowledge file and models.dev now instead of using the daily caches.
    async knowledge({ force = false, ask } = {}) {
      const cfg = config();
      const know = await loadKnowledge({ paths: deps.paths, fetchImpl: deps.fetchImpl, readFile: deps.readFile, writeFile: deps.writeFile, now: deps.now(), knowledgeUrl: cfg.knowledgeUrl, force });
      const info = describeKnowledge(know, { knowledgeUrl: cfg.knowledgeUrl });
      if (force) info.skills = await skillOps(deps).refreshSkills({ ask, online: Boolean(cfg.knowledgeUrl) });
      return info;
    },
    async wait({ task, phase, only, timeoutMs }) {
      const run = needRun(task);
      const cfg = config();
      const result = await waitForWorkers({
        run, herdr: backendOf(run), foremanCmd: deps.foremanCmd, exists: deps.exists, mtimeMs: deps.mtimeMs, sleep: deps.sleep, now: deps.now,
        phase, only, timeoutMs: timeoutMs ?? cfg.waitTimeoutMs, notifyCommand: cfg.notifyCommand, spawnImpl: deps.spawnImpl,
      });
      note(task, (r) => afterWait(r, { phase, result, now: deps.now }));
      return result;
    },
    async spawn({ task, specs, newTab, effort, full, auto, includeUncommitted, branch, baseBranch = null, skills = null }) {
      const g = git();
      const repo = await g.toplevel(deps.cwd);
      if (!repo) throw fail('USAGE', 'run foreman spawn inside the git repository');
      const name = here();
      const cfg = config();
      const prepare = (workers) => prepareWorktrees({ repo, workers, settings: setupSettings({ config: cfg, repo, readFile: deps.readFile }) });
      const result = await spawnWorkers({
        herdr: backend(name), git: g, paths: deps.paths, config: cfg, prepare, repo, task, specs, newTab, effort, full, auto, includeUncommitted, branch, baseBranch, skills, skillSource: skillOps(deps).skillSource({ task, repo }), run: deps.run, env: deps.env, sleep: deps.sleep, now: deps.now, foremanCmd: deps.foremanCmd,
        pane: callerPane(name, deps.env), writeFile: deps.writeFile, readFile: deps.readFile, appendFile: deps.appendFile, mkdir: deps.mkdir,
      });
      await runOps(deps).noteSpawn({ task, workers: result.workers, effort, config: cfg });
      return result;
    },
    status: async ({ task }) => {
      const run = needRun(task);
      return workerStatus({ run, git: git(), exists: deps.exists, herdr: backendOf(run), now: deps.now });
    },
    async merge({ task, only }) {
      const result = await mergeWorkers({ run: needRun(task), git: git(), paths: deps.paths, exists: deps.exists, only });
      note(task, (r) => afterMerge(r, { result, now: deps.now }));
      return result;
    },
    async land({ task, title }) {
      const result = await land({ run: needRun(task), git: git(), title, tmpdir: deps.tmpdir });
      note(task, (r) => afterLand(r, { result, now: deps.now }));
      return result;
    },
    async leftovers() {
      const runs = listRuns({ paths: deps.paths, readdir: deps.readdir, readFile: deps.readFile });
      const out = [];
      for (const name of new Set(runs.map((r) => r.backend ?? 'herdr'))) {
        const agents = await backend(name).agentList().catch(() => []);
        out.push(...findLeftovers({ runs: runs.filter((r) => (r.backend ?? 'herdr') === name), paths: deps.paths, exists: deps.exists, agents }));
      }
      return out;
    },
    async cleanupAll({ deleteBranch }) {
      const results = [];
      for (const left of await this.leftovers()) {
        results.push({ task: left.task, ...(await this.cleanup({ task: left.task, deleteBranch })) });
      }
      return results;
    },
    async closeLeader() {
      const name = here();
      const pane = callerPane(name, deps.env);
      if (!pane || (name === 'herdr' && deps.env.HERDR_ENV !== '1')) throw fail('USAGE', 'close-leader runs inside a herdr pane or a Herdr app terminal');
      await backend(name).paneClose(pane);
      return { closed: pane };
    },
    // How the leader talks to agents, wherever they run: --backend, else the
    // run's backend, else where foreman runs now.
    // The worker's kind (from the run) picks how the prompt is made sure to be
    // submitted; submitted is false when it still sits in the agent's input.
    async prompt({ task, backend: flag, name, text, beforeSend, afterSend }) {
      const kind = loadRun(task, { paths: deps.paths, readFile: deps.readFile })?.workers?.find((w) => w.name === name)?.kind ?? null;
      beforeSend?.();
      const res = await agentBackend(task, flag).agentPrompt(name, text, { kind });
      runOps(deps).notePrompt({ task, name, text, submitted: res?.submitted === null ? null : res?.submitted !== false, afterSend });
      // null: the screen could not tell whether it went in.
      if (res?.submitted === false || res?.submitted === null) {
        const cmd = deps.foremanCmd ?? 'foreman';
        // The text never reached the input, or a dialog holds the agent: enter would not help.
        if (res.reason === 'lost') {
          return { sent: name, submitted: false, hint: `the prompt never showed in ${name}'s input (the agent may not be ready, or a dialog took the keys); check with: ${cmd} read --task ${task} ${name}, then send it again` };
        }
        if (res.reason === 'dialog') {
          return { sent: name, submitted: false, hint: `${res.label ?? `${name} shows a dialog`}; check with: ${cmd} read --task ${task} ${name}` };
        }
        const where = res.submitted === false ? 'may still sit' : 'may sit';
        return { sent: name, submitted: res.submitted, hint: `the prompt ${where} in ${name}'s input; check with: ${cmd} read --task ${task} ${name}, and if it is there, press enter with: ${cmd} keys --task ${task} ${name} enter` };
      }
      return { sent: name };
    },
    read: async ({ task, backend: flag, name, lines }) => agentBackend(task, flag).agentRead(name, { lines }),
    async keys({ task, backend: flag, name, keys }) {
      await agentBackend(task, flag).agentKeys(name, keys);
      return { sent: name, keys };
    },
    async cleanup({ task, deleteBranch }) {
      const result = await cleanup({
        run: needRun(task), git: git(), herdr: backendOf(needRun(task)), paths: deps.paths, exists: deps.exists, deleteBranch, sleep: deps.sleep, removeDir: deps.removeDir,
      });
      note(task, (r) => afterCleanup(r, { deleteBranch, now: deps.now }));
      return result;
    },
    // cwd, slug and prompt are set by `foreman resume` for a run that already exists.
    // Skills and agent commands of the project at cwd (and its git root) and the user's.
    async skills({ cwd = deps.cwd } = {}) {
      const dir = path.resolve(deps.cwd, cwd);
      const repo = await git().toplevel(dir).catch(() => null);
      return listSkills({ cwd: dir, repo, home: deps.homedir, env: deps.env, readdir: deps.readdir, readFile: deps.readFile, exists: deps.exists });
    },
    async skillStack() {
      const repo = await git().toplevel(deps.cwd).catch(() => null);
      return skillOps(deps).skillStack({ repo: repo ?? deps.cwd, autoSkills: config().autoSkills !== false, online: Boolean(config().knowledgeUrl) });
    },
    addSkill: (o) => skillOps(deps).addSkill({ ...o, online: Boolean(config().knowledgeUrl) }),
    refreshSkills: (o) => skillOps(deps).refreshSkills({ ...o, online: Boolean(config().knowledgeUrl) }),
    removeSkill: (o) => skillOps(deps).removeSkill(o),
    start: async ({ task, backend: flag, cwd = deps.cwd, slug = null, prompt = null, prefs }) => startForeman({
      task, cwd, slug, prompt, env: deps.env, herdr: backend(here(flag)), git: git(), which: deps.which, config: config(), paths: deps.paths,
      homedir: deps.homedir, exists: deps.exists, spawnDetached: deps.spawnDetached, attach: deps.attach, sleep: deps.sleep,
      foremanCmd: deps.foremanCmd, writeFile: deps.writeFile, mkdir: deps.mkdir, readdir: deps.readdir, readFile: deps.readFile, report: (m) => deps.stdout.write(`${m}\n`),
      progress: typeof deps.progress === 'function' ? deps.progress : deps.progress ? (m) => deps.stdout.write(`  ${m}\n`) : undefined,
      platform: deps.platform, prefs,
    }),
  };
}

// What `foreman launcher --ensure` did, in words.
export function launcherText(v, deps = {}) {
  const at = v.terminal ? ` (${v.terminal})` : '';
  if (v.status === 'started') return `foreman opened its launcher: a terminal named ${LAUNCHER_NAME}${at}. In the Herdr phone app it is in the Inbox; open it and send a task.`;
  if (v.status === 'already') return `The launcher is open${at}.`;
  if (v.status === 'off') return 'The launcher is off. To keep a foreman terminal open for the Herdr phone app, type: foreman launcher on. For one in this terminal only, type: foreman launcher';
  if (v.status === 'no-core') return `The launcher needs herdr-core, which comes with the Herdr app (https://herdr.dev): ${v.reason}.`;
  return `The launcher could not start: ${v.reason}`;
}

export const LAUNCHER_QUESTION = 'Do you want to start foreman tasks from the Herdr phone app? A terminal named foreman then stays open on this computer, and you send it tasks from the phone. (y/N) ';

// What `foreman launcher on|off` (or the answer to setup's question) did, in words.
export function launcherSetText(v, deps = {}) {
  const file = deps.paths?.config ?? 'config.json';
  if (v.launcher) {
    const what = ['started', 'already'].includes(v.status) ? launcherText(v, deps) : `It did not open yet. ${launcherText(v, deps)}`;
    return `The launcher is on (saved in ${file}). ${what}`;
  }
  const stopped = v.stopped?.length ? ` The launcher terminal ${v.stopped.join(', ')} is closed.` : '';
  const failed = (v.failed ?? []).map((f) => ` The launcher terminal ${f.terminal} could not be closed: ${f.reason}.`).join('');
  return `The launcher is off (saved in ${file}).${stopped}${failed} To turn it on later, type: foreman launcher on`;
}

// A yes/no question on the terminal; no is the default (yes with defaultYes).
// null when the input ended or Ctrl+C was pressed: nothing was answered.
export function confirm({ stdin, stdout, question, defaultYes = false }) {
  return new Promise((resolve) => {
    const rl = createInterface({ input: stdin, output: stdout, terminal: Boolean(stdin.isTTY && stdout.isTTY) });
    let answered = null;
    rl.on('SIGINT', () => { stdout.write('\n'); rl.close(); });
    rl.on('close', () => resolve(answered));
    rl.question(question, (text) => {
      answered = defaultYes ? !/^\s*n(o)?\s*$/i.test(text) : /^\s*y(es)?\s*$/i.test(text);
      rl.close();
    });
  });
}

// One or two words: worth a question before a leader starts.
export const isShortTask = (task) => String(task).trim().split(/\s+/).filter(Boolean).length <= 2;

export async function main(argv, deps) {
  const { stdout, stderr } = deps;
  // Plain `foreman` is where a newcomer starts: show what works and what to do.
  let r = argv.length ? route(argv) : { kind: 'command', name: 'setup', flags: {}, positionals: [] };
  if (argv.length === 0 && deps.readStdin) {
    const piped = await deps.readStdin();
    if (piped?.trim()) r = { kind: 'start', task: piped.trim(), piped: true };
  }
  // Once setup has run, plain `foreman` on a terminal asks for the task.
  if (argv.length === 0 && r.name === 'setup' && stdout.isTTY && (deps.stdin ?? process.stdin).isTTY && deps.exists?.(deps.paths?.setupState)) {
    r = { kind: 'command', name: 'new', flags: {}, positionals: [] };
  }
  if (r.kind === 'version') {
    stdout.write(`${VERSION}\n`);
    return 0;
  }
  if (r.kind === 'help') {
    stdout.write(r.topic ? commandUsage(r.topic) : HELP);
    return r.code;
  }
  if (r.kind === 'usage') {
    stderr.write(`${r.message}\nRun "foreman --help" for usage.\n`);
    return 2;
  }

  const ops = { ...defaultOps(deps), ...runOps(deps), ...deps.ops };
  const stdin = deps.stdin ?? process.stdin;
  const ask = stdout.isTTY && stdin.isTTY ? (question) => (deps.confirm ?? confirm)({ stdin, stdout, question }) : null;
  const ui = createUi({ env: deps.env, stream: stdout });
  // Plain text for a person at a terminal; scripts and the leader get JSON.
  const forPerson = (human) => (stdout.isTTY ? human : null);
  const print = (value, human) => {
    // Compact JSON: the leader reads it, and whitespace is tokens too.
    if (r.flags?.['--json'] || !human) stdout.write(`${JSON.stringify(value)}\n`);
    else human(value);
  };

  try {
    if (r.kind === 'start') {
      let task = r.task;
      if (r.file) {
        try {
          task = deps.readFile(r.file).trim();
        } catch {
          throw fail('USAGE', `I could not read the file ${r.file}. Check the name and try again.`);
        }
        if (!task) throw fail('USAGE', `The file ${r.file} is empty. Write what you want done in it, for example: ${EXAMPLE}`);
      }
      // A task of one or two words typed at a terminal is more often a slip
      // than a task; a leader run costs real money, so ask first. After "--"
      // (the task prompt, or "foreman -- status") the words were meant.
      const stdin = deps.stdin ?? process.stdin;
      if (!r.file && !r.piped && !argv.includes('--') && isShortTask(task) && stdout.isTTY && stdin.isTTY) {
        const answer = await (deps.confirm ?? confirm)({ stdin, stdout, question: `Start a leader for "${task.trim()}"? [Y/n] `, defaultYes: true });
        if (!answer) {
          stdout.write('Nothing started. Describe the task in a few more words, or see foreman --help.\n');
          return 0;
        }
      }
      // The desktop prompt's tab (--report-status, in a Herdr app terminal)
      // shows how the start ended on every Herdr client: working, then done,
      // or error with the reason.
      const { reportStatus, ...prefs } = r.prefs ?? {};
      const status = reportStatus && stdout.isTTY && deps.env?.HC_TERMINAL_ID
        ? (state, msg) => stdout.write(statusSeq({ state, msg: String(msg).split(/\r?\n/)[0].slice(0, 200) }))
        : () => {};
      status('working', 'Starting the leader');
      const setup = await ops.ensureSetup?.();
      if (setup?.changes.length) stdout.write(`${formatSetup(setup, createUi({ env: deps.env, stream: stdout }))}
`);
      const res = await ops.start({ task, ...(r.backend ? { backend: r.backend } : {}), ...(r.prefs ? { prefs } : {}) })
        .catch((err) => { status('error', err.message); throw err; });
      if (!res.ok) {
        stderr.write(`${res.message}\n`);
        status('error', res.message);
        return 1;
      }
      status('done', `The leader is working on ${res.slug ?? 'the task'}`);
      // After a restart the launcher comes back with the first task started from anywhere.
      const opened = await ops.ensureLauncher?.();
      if (opened?.status === 'started') stdout.write(`${launcherText(opened, deps)}\n`);
      return 0;
    }

    const task = r.flags['--task'];
    switch (r.name) {
      case 'help':
        stdout.write(r.positionals[0] === 'leader' ? LEADER_HELP : HELP);
        return 0;
      case 'demo':
        return await runDemo({ stdout, env: deps.env, fast: Boolean(r.flags['--fast']), sleep: deps.sleep });
      case 'new':
        return await (deps.ask ?? runAsk)({ deps, main, stdin: deps.stdin ?? process.stdin });
      case 'launcher': {
        const [onOff] = r.positionals;
        if (onOff) {
          if (r.flags['--ensure']) throw fail('USAGE', 'foreman launcher on already opens the launcher; leave out --ensure');
          const res = await ops.setLauncher(onOff === 'on');
          print(res, (v) => stdout.write(`${launcherSetText(v, deps)}\n`));
          return res.status === 'failed' ? 1 : 0;
        }
        if (!r.flags['--ensure']) return await (deps.launcher ?? runLauncher)({ deps, main, stdin: deps.stdin ?? process.stdin });
        const res = await ops.ensureLauncher();
        print(res, (v) => stdout.write(`${launcherText(v, deps)}\n`));
        return res.status === 'failed' ? 1 : 0;
      }
      case 'shell-hook': {
        const [onOff] = r.positionals;
        const res = await ops.shellHook(onOff === undefined ? undefined : onOff === 'on');
        print(res, (v) => stdout.write(`${formatShellHook(v)}
`));
        return res.status === 'failed' ? 1 : 0;
      }
      case 'setup':
      case 'doctor': {
        const clearKind = r.flags['--clear-start-failure'];
        if (clearKind !== undefined) {
          print(await ops.clearStartFailure(clearKind), (v) => stdout.write(v.cleared
            ? `The failed start of ${v.kind} is forgotten; the leader can use it again.\n`
            : `No failed start of ${v.kind} is recorded.\n`));
          return 0;
        }
        const quiet = Boolean(r.flags['--quiet'] || r.flags['--postinstall']);
        let res;
        try {
          if (quiet && ops.autoSetupOff()) return 0;
          res = await ops.setup({ quiet, postinstall: Boolean(r.flags['--postinstall']) });
        } catch (err) {
          // Install and startup hooks must never fail because of setup.
          if (!quiet) throw err;
          stderr.write(`foreman setup: ${err.message}\n`);
          return 0;
        }
        print(res, (v) => {
          const text = formatSetup(v, ui);
          if (text) stdout.write(`${text}\n`);
        });
        // Asked once, of a person at a terminal: never in the plugin's build
        // and startup runs (--quiet) or for a script (--json), which must not wait.
        const stdin = deps.stdin ?? process.stdin;
        if (!quiet && !r.flags['--json'] && stdout.isTTY && stdin.isTTY && !ops.launcherChosen()) {
          const answer = await (deps.confirm ?? confirm)({ stdin, stdout, question: LAUNCHER_QUESTION });
          if (answer !== null) {
            try {
              stdout.write(`${launcherSetText(await ops.setLauncher(answer), deps)}\n`);
            } catch (err) {
              stderr.write(`foreman could not save the answer: ${err.message}\n`);
            }
          }
        }
        return res.ok || quiet ? 0 : 1;
      }
      case 'skills': {
        if (r.positionals.length) {
          return await runSkillsCommand(r, { ops, print, stdout, ui, ask });
        }
        const skills = await ops.skills({ cwd: r.flags['--cwd'] ?? deps.cwd });
        print({ skills }, (v) => stdout.write(`${formatSkills(v.skills, ui)}
`));
        return 0;
      }
      case 'agents':
        print(await ops.inventory({ versions: !r.flags['--quick'] }), (v) => stdout.write(`${fmt.formatAgents(v, ui)}\n`));
        return 0;
      case 'brief':
        print(await ops.brief({ refresh: r.flags['--refresh'] === true }), forPerson((v) => stdout.write(`${fmt.formatBrief(v, ui)}\n`)));
        return 0;
      case 'spawn': {
        const res = await ops.spawn({
          task, specs: r.positionals, newTab: Boolean(r.flags['--new-tab']), effort: r.flags['--effort'] ?? null, full: Boolean(r.flags['--full']), auto: Boolean(r.flags['--auto']), includeUncommitted: Boolean(r.flags['--include-uncommitted']), branch: r.flags['--branch'] ?? null, baseBranch: r.flags['--base'] ?? null, skills: r.flags['--skills'] ?? null,
        });
        print(res, (v) => {
          stdout.write(`${fmt.formatSpawn(v, ui)}\n`);
          for (const w of v.workers) if (w.skills?.length) stdout.write(`skills ${w.name}: ${w.skills.map((s) => s.id).join(', ')}\n`);
          for (const s of v.setup ?? []) stdout.write(`${formatWorktreeSetup(s)}\n`);
        });
        // An agent that exited at start is a failure; one waiting for an answer is not.
        return res.workers.some((w) => w.exited) ? 1 : 0;
      }
      case 'status':
        print(await ops.status({ task }), (v) => stdout.write(`${fmt.formatStatus(v, ui)}\n`));
        return 0;
      case 'merge': {
        const res = await ops.merge({ task, only: r.flags['--only']?.split(',').map((s) => s.trim()).filter(Boolean) ?? null });
        print(res, (v) => {
          stdout.write(`merged into ${v.branch}: ${v.merged.join(', ') || 'nothing'}\n`);
          for (const s of v.skipped) stdout.write(`skipped ${s.worker}: ${s.reason}\n`);
          for (const s of v.refused) stdout.write(`refused ${s.worker}: ${s.reason}\n`);
          for (const x of v.warnings ?? []) stdout.write(`warning: ${x}\n`);
          if (v.conflict) stdout.write(`conflict with ${v.conflict.worker}: ${v.conflict.files.join(', ')}\n`);
        });
        return res.conflict || res.refused.length ? 1 : 0;
      }
      case 'land': {
        const res = await ops.land({ task, title: r.flags['--title'] ?? null });
        print(res, (v) => stdout.write(v.ok ? `merged ${v.branch} into ${v.into ? `${v.into} (your checkout was not touched unless it is on ${v.into})` : 'your current branch'}\n` : `not merged: ${v.reason}${v.files ? ` (${v.files.join(', ')})` : ''}\n`));
        return res.ok ? 0 : 1;
      }
      case 'wait': {
        const phase = r.flags['--phase'] ?? null;
        if (phase && !['investigate', 'implement'].includes(phase)) throw fail('USAGE', '--phase is investigate or implement');
        const timeout = r.flags['--timeout'] ? Number(r.flags['--timeout']) : undefined;
        if (timeout !== undefined && !(timeout > 0)) throw fail('USAGE', '--timeout is a number of milliseconds');
        const only = r.flags['--only']?.split(',').map((s) => s.trim()).filter(Boolean) ?? null;
        print(await ops.wait({ task, phase, only, timeoutMs: timeout }), forPerson((v) => stdout.write(`${fmt.formatWait(v, ui)}\n`)));
        return 0;
      }
      case 'prompt': {
        const [name, text] = r.positionals;
        print(await ops.prompt({ task, backend: r.flags['--backend'] ?? null, name, text }), (v) => stdout.write(`sent to ${v.sent}${v.hint ? `, ${v.submitted === null ? 'not confirmed' : 'not submitted'}: ${v.hint}` : ''}\n`));
        return 0;
      }
      case 'read': {
        const lines = r.flags['--lines'] === undefined ? null : Number(r.flags['--lines']);
        if (lines !== null && !(Number.isInteger(lines) && lines >= 0)) throw fail('USAGE', '--lines is a whole number');
        const text = await ops.read({ task, backend: r.flags['--backend'] ?? null, name: r.positionals[0], lines });
        stdout.write(text.endsWith('\n') ? text : `${text}\n`);
        return 0;
      }
      case 'keys': {
        const [name, ...keys] = r.positionals;
        print(await ops.keys({ task, backend: r.flags['--backend'] ?? null, name, keys }), (v) => stdout.write(`pressed ${v.keys.join(' ')} in ${v.sent}\n`));
        return 0;
      }
      case 'config':
        print(describeConfig({ paths: deps.paths, readFile: deps.readFile, env: deps.env }), (v) => stdout.write(`${formatConfig(v, ui)}\n`));
        return 0;
      case 'watch': {
        const interval = r.flags['--interval'] === undefined ? 5 : Number(r.flags['--interval']);
        if (!(interval > 0)) throw fail('USAGE', '--interval is a number of seconds');
        // Awaited here, so a failure is one plain line like every other command's.
        return await runWatch({
          status: () => ops.status({ task }), render: (v) => fmt.formatStatus(v, ui), stdout, sleep: deps.sleep, intervalS: interval, tty: Boolean(stdout.isTTY), env: deps.env, task,
        });
      }
      case 'close-leader':
        print(await ops.closeLeader(), (v) => stdout.write(`closed ${v.closed}\n`));
        return 0;
      case 'cleanup': {
        const deleteBranch = Boolean(r.flags['--delete-branch']);
        if (!task && r.flags['--all']) {
          const all = await ops.cleanupAll({ deleteBranch });
          print(all, (v) => {
            if (!v.length) stdout.write('nothing to clean up\n');
            for (const x of v) stdout.write(`${x.task}: closed ${x.closedPanes.length} panes, removed ${x.removedWorktrees.length} worktrees${x.errors.length ? `, ${x.errors.length} errors` : ''}\n`);
          });
          return all.some((x) => x.errors.length) ? 1 : 0;
        }
        if (!task) {
          const left = await ops.leftovers();
          print(left, (v) => {
            if (!v.length) {
              stdout.write('nothing left behind\n');
              return;
            }
            for (const x of v) stdout.write(`${x.task}  (${x.repo})  worktrees: ${x.worktrees.length}  live workers: ${x.liveWorkers.join(', ') || 'none'}\n`);
            stdout.write('Clean one with "foreman cleanup --task <slug>", or all with "foreman cleanup --all".\n');
          });
          return 0;
        }
        const res = await ops.cleanup({ task, deleteBranch });
        print(res, (v) => {
          stdout.write(`closed ${v.closedPanes.length} panes, removed ${v.removedWorktrees.length} worktrees, deleted ${v.deletedBranches.length} branches\n`);
          for (const e of v.errors) stdout.write(`error: ${e}\n`);
        });
        return res.errors.length ? 1 : 0;
      }
      case 'journal': {
        if (r.positionals[0] === 'add') {
          let entries;
          try {
            entries = JSON.parse(deps.readFile(r.positionals[1]));
          } catch (err) {
            throw fail('USAGE', `cannot read ${r.positionals[1]}: ${err.message}`);
          }
          const n = appendEntries(await ops.withUsage?.(entries) ?? entries, { path: deps.paths.journal, appendFile: deps.appendFile, categories: builtinKnowledge().categories, now: deps.now?.() });
          print({ added: n }, (v) => stdout.write(`added ${v.added} journal entries\n`));
          return 0;
        }
        if (r.flags['--md'] && r.flags['--json']) throw fail('USAGE', 'foreman journal stats: --md and --json are two formats; use one');
        if (r.flags['--md']) {
          stdout.write(formatStatsMd(computeStats(readEntries({ path: deps.paths.journal, readFile: deps.readFile }))));
          return 0;
        }
        print(computeStats(readEntries({ path: deps.paths.journal, readFile: deps.readFile })), forPerson((v) => stdout.write(`${fmt.formatStats(v, ui)}\n`)));
        return 0;
      }
      case 'knowledge': {
        const [action, file] = r.positionals;
        if (action === 'validate') {
          let errors;
          try {
            errors = validateKnowledge(JSON.parse(deps.readFile(file)));
          } catch (err) {
            errors = [`cannot read ${file}: ${err.message}`];
          }
          print({ file, ok: !errors.length, errors }, (v) => stdout.write(v.ok ? `${v.file} is valid\n` : `${v.file} is invalid:\n${v.errors.map((e) => `  ${e}\n`).join('')}`));
          return errors.length ? 1 : 0;
        }
        const info = await ops.knowledge({ force: action === 'refresh', ask: refreshConsent(r, stdout, ask) });
        if (action === 'stale') {
          print(info.stale, (v) => stdout.write(v.length ? v.map((f) => `${f.id}  updated ${f.updated ?? 'never'}${f.auto ? '  (added automatically, no data yet)' : ''}\n`).join('') : 'no stale model families\n'));
          return 0;
        }
        print(info, (v) => stdout.write(`${fmt.formatKnowledge(v, ui)}\n${v.skills ? formatRefresh(v.skills) + '\n' : ''}`));
        return action === 'refresh' && (refreshFailed(info.skills) || info.warnings.some((w) => /^knowledge (refresh failed|from)/.test(w))) ? 1 : 0;
      }
      default:
        if (r.name in RUN_COMMANDS) return await runCommand(r, { ops, print, stdout, ui });
        throw fail('USAGE', `unknown subcommand ${r.name}`);
    }
  } catch (err) {
    stderr.write(`${err.message}\n`);
    return USAGE_CODES.has(err.code) ? 2 : 1;
  }
}
