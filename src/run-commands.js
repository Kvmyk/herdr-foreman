// Subcommands about runs as a whole: their history (runs, show), their
// changes (diff), and picking them up again (resume, respawn). They live
// here so cli.js only routes to them.
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { createBackend, callerPane } from './backend.js';
import { loadConfig } from './config.js';
import { inventory } from './inventory/index.js';
import { readRemembered } from './inventory/remembered.js';
import { accessForModel, EFFORT_LEVELS, PROBES } from './inventory/kinds.js';
import { INSTRUCTIONS_PATH } from './start.js';
import { resumeNotes, workerHandoff, resumeFile, buildResumePrompt, respawnWorker, RESPAWN_SPEC } from './resume.js';
import { listRuns, loadRun, needRun as findRun, runFile, saveRun, updateApproval, startDispatch, recordPrompt } from './runs.js';
import { loadKnowledge } from './knowledge.js';
import { formatShowMd } from './summary.js';
import { summarizeRuns, describeRun, formatRuns, formatShow, updateRun, phaseOf, readTask } from './history.js';
import { runUsage, usageForEntries } from './usage.js';
import { runDiff, formatDiff } from './diff.js';
import { createGit } from './git.js';
import { diagnoseRun } from './diagnose.js';
import { fail } from './errors.js';

// Same shape as COMMANDS in cli.js: flags (true = takes a value), required
// flags, valid positionals. --task is required wherever a task sentence
// ("show me the login bug") must still start a leader.
export const RUN_COMMANDS = {
  checkpoint: { flags: { '--task': true, '--json': false }, required: ['--task'], positionals: (p) => p.length <= 1 },
  dispatch: { flags: { '--task': true, '--json': false }, required: ['--task'], positionals: (p) => p.length === 3 },
  diagnose: { flags: { '--task': true, '--argv': true, '--json': false }, required: ['--task', '--argv'], positionals: (p) => p.length === 0 },
  runs: { flags: { '--json': false }, positionals: (p) => p.length === 0 },
  show: { flags: { '--task': true, '--json': false, '--md': false, '--with-task': false }, required: ['--task'], positionals: (p) => p.length === 0 },
  diff: { flags: { '--task': true, '--stat': false, '--json': false }, required: ['--task'], positionals: (p) => p.length <= 1 },
  resume: { flags: { '--task': true, '--json': false }, required: ['--task'], positionals: (p) => p.length === 0 },
  respawn: {
    flags: { '--task': true, '--new-tab': false, '--effort': true, '--auto': false, '--full': false, '--json': false },
    required: ['--task'],
    positionals: (p) => p.length === 1 && RESPAWN_SPEC.test(p[0]),
  },
};

const usageSummary = (u) => ({ total: u.total, tokens: u.tokens, costUsd: u.costUsd, costKnown: u.costKnown, unknown: u.unknown, coverage: u.coverage, meteredCostUsd: u.meteredCostUsd, warnings: u.warnings });

async function workerProfiles(workers, effort, deps, config) {
  const agents = await inventory({
    run: deps.run, which: deps.which, env: deps.env, readJson: deps.readJson,
    exists: deps.exists, home: deps.homedir, kinds: [...new Set(workers.map((w) => w.kind))],
    versions: false, timeoutMs: Math.min(config.startTimeoutMs, 5000),
    // The workers already run: what the agent said before they started is good enough.
    cached: readRemembered(deps).map(({ agent }) => agent).filter((agent) => agent.status === 'ready'),
  }).catch(() => []);
  return new Map(workers.map((worker) => {
    const { name, kind, model } = worker;
    const agent = agents.find((a) => a.kind === kind && a.status === 'ready');
    const chosen = model ?? agent?.defaultModel ?? null;
    const access = agent?.models.find((m) => m.id === chosen)?.access
      ?? (['claude', 'codex', 'agy'].includes(kind) ? (agent?.access ?? agent?.models[0]?.access) : null)
      ?? (chosen?.includes('/') ? accessForModel(chosen) : 'unknown');
    const probe = PROBES[kind];
    const appliedEffort = probe?.effortArgs && !(probe.effortFromModel && model) ? effort : null;
    const provider = kind === 'claude' && (deps.env?.ANTHROPIC_BASE_URL || deps.env?.CLAUDE_CODE_USE_BEDROCK || deps.env?.CLAUDE_CODE_USE_VERTEX)
      ? 'unknown' : null;
    const resolvedModel = kind === 'claude' && ['opus', 'sonnet', 'haiku'].includes(chosen) ? null : chosen;
    return [name, { access, effort: appliedEffort, resolvedModel, provider }];
  }));
}

// The skills of a journal entry come from the run record, never from what the
// leader wrote. Without a matching worker, or in a run recorded before skills
// were, the field is left out: not known.
export function skillsForEntries(entries, loadRunOf) {
  return (Array.isArray(entries) ? entries : [entries]).map((e) => {
    if (!e || typeof e !== 'object' || Array.isArray(e)) return e;
    const { skills: _written, ...entry } = e;
    let run = null;
    try {
      run = typeof e.task === 'string' ? loadRunOf(e.task) : null;
    } catch {
      // An unreadable record says nothing about skills.
    }
    const matches = (run?.workers ?? []).filter((w) => (e.worker ? w.name === e.worker : w.kind === e.kind && (e.model == null || w.model === e.model)));
    const skills = matches.length === 1 ? matches[0].skills : null;
    return Array.isArray(skills) ? { ...entry, skills } : entry;
  });
}

export function runOps(deps) {
  const io = { paths: deps.paths, readFile: deps.readFile };
  const needRun = (task) => findRun(task, { ...io, readdir: deps.readdir });
  // Live agents of every backend the runs used; a backend that is not running has none.
  const agentsFor = async (runs) => {
    const out = [];
    for (const name of new Set(runs.map((r) => r.backend ?? 'herdr'))) {
      out.push(...(await createBackend(name, deps).agentList().catch(() => [])));
    }
    return out;
  };
  // Prices from the models.dev copy foreman already has; never the network.
  const usageCtx = async () => {
    let modelsDev = {};
    try {
      modelsDev = (await loadKnowledge({ ...io, writeFile: () => {}, offline: true })).modelsDev;
    } catch {
      // No prices: tokens are still shown.
    }
    return { home: deps.homedir, env: deps.env ?? {}, modelsDev, budgetUsd: loadConfig(io).budgetUsd };
  };
  const writeFile = deps.writeRunFile ?? deps.writeFile;
  const locked = (task, fn) => deps.withRunLock ? deps.withRunLock(runFile(io.paths, task), fn) : fn();
  const persist = (task, change) => locked(task, () => {
    const run = needRun(task);
    const next = { ...run, ...change(run), updatedAt: new Date(deps.now()).toISOString() };
    saveRun(next, { ...io, writeFile, mkdir: deps.mkdir });
    return next;
  });
  const noteRun = (task, change) => {
    try {
      return locked(task, () => updateRun(task, change, { ...io, writeFile, mkdir: deps.mkdir, now: deps.now }));
    } catch {
      return null;
    }
  };

  return {
    // History notes from the commands that move a run along.
    noteRun,
    async noteSpawn({ task, workers, effort, config }) {
      if (!workers.length) return;
      const profiles = await workerProfiles(workers, effort, deps, config);
      noteRun(task, (r) => ({ workers: r.workers.map((w) => ({ ...w, ...profiles.get(w.name) })) }));
    },
    notePrompt({ task, name, text, submitted, afterSend }) {
      if (afterSend) return afterSend(submitted);
      return noteRun(task, (r) => recordPrompt(r, { worker: name, text, submitted, at: deps.now() }));
    },
    checkpoint({ task, file }) {
      if (!file) return needRun(task).approvals ?? { proposals: [], dispatches: [] };
      needRun(task);
      let input;
      try { input = JSON.parse(deps.readFile(file).replace(/^\uFEFF/, '')); } catch (err) {
        throw fail('USAGE', 'cannot read checkpoint file: ' + err.message);
      }
      return persist(task, (run) => ({ approvals: updateApproval(run, input) })).approvals;
    },
    async dispatch({ task, name, ids, text, prompt }) {
      needRun(task);
      const id = randomUUID();
      const worker = name;
      const at = deps.now();
      const proposals = ids.split(',').map((part) => part.trim());
      const result = await prompt({
        task, name, text,
        beforeSend: () => persist(task, (r) => startDispatch(r, { id, worker, text, proposals, at })),
        afterSend: (submitted) => persist(task, (r) => recordPrompt(r, { id, worker, text, at, submitted })),
      });
      return { ...result, submitted: result.submitted === undefined ? !result.hint : result.submitted, receipt: id };
    },
    diagnose: ({ task, command }) => diagnoseRun({ run: needRun(task), command, exec: deps.run, config: loadConfig(io) }),
    async runs() {
      const runs = listRuns({ ...io, readdir: deps.readdir });
      const ctx = await usageCtx();
      const withUsage = runs.map((run) => {
        if (run.usage) return run;
        const usage = usageSummary(runUsage(run, ctx));
        // A cleaned-up run does not change any more: keep its usage.
        if (phaseOf(run) === 'cleaned') noteRun(run.task, (r) => ({ usage, updatedAt: r.updatedAt }));
        return { ...run, usage };
      });
      return summarizeRuns({ runs: withUsage, exists: deps.exists, agents: await agentsFor(runs) });
    },
    async show({ task }) {
      const run = needRun(task);
      const d = describeRun(run, { ...io, exists: deps.exists, agents: await agentsFor([run]) });
      const usage = runUsage(run, await usageCtx());
      const summary = run.usage && usage.coverage.withLogs === 0 ? run.usage : usageSummary(usage);
      d.workers.forEach((w) => { w.usage = usage.workers[w.name]; });
      return { ...d, usage: summary };
    },
    diff: async ({ task, name, stat }) => runDiff({ run: needRun(task), git: createGit({ run: deps.run }), exists: deps.exists, name, stat }),
    // The note and prompt for a new leader of an interrupted run.
    async prepareResume({ task }) {
      const run = needRun(task);
      if (phaseOf(run) === 'cleaned') {
        throw fail('USAGE', `run "${task}" is finished (${run.outcome ?? 'cleaned up'}) and its worktrees are gone; start a new task instead`);
      }
      const foremanCmd = deps.foremanCmd ?? 'foreman';
      const notes = resumeNotes(run, { ...io, exists: deps.exists, agents: await agentsFor([run]), foremanCmd });
      const file = resumeFile(deps.paths, task);
      deps.mkdir(path.dirname(file), { recursive: true });
      deps.writeFile(file, notes);
      return {
        slug: task,
        task: readTask(task, io) ?? `resume foreman run ${task}`,
        repo: run.repo,
        backend: run.backend ?? 'herdr',
        // The user's choice about permission questions comes back with the new leader.
        auto: run.auto === true,
        notes: file,
        prompt: buildResumePrompt({ slug: task, instructionsPath: INSTRUCTIONS_PATH, notesPath: file, foremanCmd }),
      };
    },
    async respawn({ task, spec, newTab, effort, auto, full }) {
      if (effort && !EFFORT_LEVELS.includes(effort)) throw fail('BAD_EFFORT', `effort must be one of ${EFFORT_LEVELS.join(', ')}`);
      const run = needRun(task);
      const name = spec.split('=')[0];
      const backend = run.backend ?? 'herdr';
      const res = await respawnWorker({
        run, herdr: createBackend(backend, deps), spec, pane: callerPane(backend, deps.env ?? {}), newTab, effort, full,
        // The user's choice about permission questions holds for the whole task.
        auto: auto || run.auto === true || Boolean(run.workers.find((w) => w.name === name)?.auto),
        gitDir: await createGit({ run: deps.run }).commonDir(run.repo).catch(() => null),
        config: loadConfig(io), exists: deps.exists, now: deps.now, sleep: deps.sleep, exec: deps.run, env: deps.env,
      });
      const profiles = await workerProfiles([res.worker], effort, deps, loadConfig(io));
      const worker = { ...res.worker, ...profiles.get(name) };
      noteRun(task, (r) => ({ workers: r.workers.map((w) => (w.name === name ? worker : w)) }));
      const w = res.worker;
      const handoff = workerHandoff(run, w.name);
      let handoffSubmitted = handoff ? false : null;
      if (handoff && res.status !== 'ready') res.warnings.push('saved handoff was not sent because the worker is not ready');
      if (handoff && res.status === 'ready') {
        try {
          const sent = await createBackend(backend, deps).agentPrompt(w.name, handoff, { kind: w.kind });
          handoffSubmitted = sent?.submitted !== false && sent?.submitted !== null;
          if (handoffSubmitted) noteRun(task, (r) => ({ briefedAt: { ...r.briefedAt, [name]: deps.now() } }));
          if (!handoffSubmitted) res.warnings.push('handoff delivery unconfirmed; inspect the pane before resending');
        } catch (err) {
          res.warnings.push(`handoff delivery failed: ${err.message}`);
          handoffSubmitted = false;
        }
      }
      return { name: w.name, kind: w.kind, model: w.model, auto: w.auto, paneId: w.paneId, worktree: w.worktree, reportDir: w.reportDir, status: res.status, error: res.error, warnings: res.warnings, handoffSubmitted };
    },
    // Journal entries with the skills, tokens and cost of the worker they describe.
    async withUsage(written) {
      const entries = skillsForEntries(written, (t) => loadRun(t, io));
      try {
        return usageForEntries(entries, { loadRun: (t) => loadRun(t, io), ctx: await usageCtx() });
      } catch {
        return entries;
      }
    },
  };
}

// Runs one of RUN_COMMANDS; returns the exit code.
export async function runCommand(r, { ops, print, stdout, ui }) {
  const task = r.flags['--task'];
  switch (r.name) {
    case 'checkpoint':
      print(await ops.checkpoint({ task, file: r.positionals[0] }));
      return 0;
    case 'dispatch': {
      const [name, ids, text] = r.positionals;
      const result = await ops.dispatch({ task, name, ids, text, prompt: ops.prompt });
      print(result);
      return result.submitted === true ? 0 : 1;
    }
    case 'diagnose': {
      let command;
      try { command = JSON.parse(r.flags['--argv']); } catch {
        throw fail('USAGE', '--argv needs a JSON array with a program and optional arguments');
      }
      const result = await ops.diagnose({ task, command });
      print(result, (v) => stdout.write(v.firstFailure ? `First failing step: ${v.firstFailure.step} (${v.firstFailure.status})\n` : 'All diagnostic steps passed\n'));
      return result.firstFailure ? 1 : 0;
    }
    case 'runs':
      print(await ops.runs(), (v) => stdout.write(formatRuns(v, ui)));
      return 0;
    case 'show':
      if (r.flags['--md'] && r.flags['--json']) throw fail('USAGE', 'foreman show: --md and --json are two formats; use one');
      if (r.flags['--with-task'] && !r.flags['--md']) throw fail('USAGE', 'foreman show: --with-task goes with --md');
      if (r.flags['--md']) {
        stdout.write(formatShowMd(await ops.show({ task }), { withTask: Boolean(r.flags['--with-task']) }));
        return 0;
      }
      print(await ops.show({ task }), (v) => stdout.write(formatShow(v, ui)));
      return 0;
    case 'diff':
      print(await ops.diff({ task, name: r.positionals[0] ?? null, stat: Boolean(r.flags['--stat']) }), (v) => stdout.write(formatDiff(v, ui)));
      return 0;
    case 'resume': {
      const prep = await ops.prepareResume({ task });
      const res = await ops.start({ task: prep.task, backend: prep.backend, cwd: prep.repo, slug: prep.slug, prompt: prep.prompt, ...(prep.auto ? { prefs: { autoAnswer: true } } : {}) });
      if (!res.ok) throw fail('RESUME_FAILED', res.message);
      print({ slug: prep.slug, notes: prep.notes, leader: res.leader ?? null, paneId: res.paneId ?? null }, (v) => stdout.write(`The new leader starts from ${v.notes}\n`));
      return 0;
    }
    case 'respawn': {
      const res = await ops.respawn({
        task, spec: r.positionals[0], newTab: Boolean(r.flags['--new-tab']), effort: r.flags['--effort'] ?? null, auto: Boolean(r.flags['--auto']), full: Boolean(r.flags['--full']),
      });
      print(res, (v) => {
        stdout.write(`${v.name.padEnd(12)}${v.kind.padEnd(10)}${String(v.paneId ?? '-').padEnd(10)}${v.status}${v.error ? ` (${v.error})` : ''}\n`);
        for (const warning of v.warnings) stdout.write(`warning: ${warning}\n`);
        if (v.handoffSubmitted) stdout.write(`${v.name} received its saved brief and handoff\n`);
        else if (v.handoffSubmitted == null) stdout.write(`${v.name} has no saved brief; send it again with foreman prompt\n`);
      });
      return res.status === 'ready' ? 0 : 1;
    }
    default:
      throw fail('USAGE', `unknown subcommand ${r.name}`);
  }
}
