// What foreman knows about each agent kind herdr can start: how to tell
// whether it can work right now (signed in, has models) and how to pass a model.
import { readFileSync } from 'node:fs';
import path from 'node:path';

export const HERDR_KINDS = Object.freeze([
  'pi', 'claude', 'codex', 'gemini', 'cursor', 'devin', 'agy', 'cline', 'omp', 'mastracode',
  'opencode', 'copilot', 'kimi', 'kiro', 'droid', 'amp', 'grok', 'hermes', 'kilo', 'qodercli',
  'qwen', 'letta', 'maki', 'muse',
]);

const ANSI = /\x1b\[[0-9;]*m/g;
const LOCAL_PROVIDERS = new Set(['ollama', 'lmstudio', 'llamacpp', 'llama.cpp', 'local']);

export function accessForModel(id) {
  const provider = id.split('/')[0];
  if (provider === 'github-copilot') return 'subscription';
  if (LOCAL_PROVIDERS.has(provider)) return 'local';
  if (provider === 'opencode' && /-free$/.test(id)) return 'free';
  return 'api';
}

const lines = (text) => text.replace(ANSI, '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
const ready = (models, defaultModel = null) => ({ status: 'ready', reason: null, models, defaultModel });
const unavailable = (reason) => ({ status: 'unavailable', reason, models: [], defaultModel: null });
const firstLine = (res) => lines(res.stderr || res.stdout)[0] ?? `exit code ${res.code}`;

async function probeClaude({ run, readJson, home, timeoutMs, signal }) {
  const res = await run('claude', ['auth', 'status'], { timeoutMs, signal });
  let status;
  try {
    status = JSON.parse(res.stdout);
  } catch {
    return unavailable(`cannot read "claude auth status": ${firstLine(res)}`);
  }
  if (!status.loggedIn) return unavailable('not signed in; run "claude auth login"');
  const access = status.authMethod === 'claude.ai' ? 'subscription' : 'api';
  const settings = readJson(path.join(home, '.claude', 'settings.json'));
  return ready(['opus', 'sonnet', 'haiku'].map((id) => ({ id, access })), settings?.model ?? null);
}

// agy >= 1.5 prints "slug<TAB>Display name"; older versions print the name only.
async function probeAgy({ run, readJson, home, timeoutMs, signal }) {
  const res = await run('agy', ['models'], { timeoutMs, signal });
  const rows = res.code === 0 ? res.stdout.replace(ANSI, '').split(/\r?\n/).filter((l) => l.trim() && !/\.\.\.\s*$/.test(l)) : [];
  const models = rows.map((l) => {
    const [id, name] = l.split('\t').map((s) => s.trim());
    return name ? { id, name, access: 'subscription' } : { id, access: 'subscription' };
  });
  if (!models.length) return unavailable(`no models; sign in by running "agy" (${firstLine(res)})`);
  const configured = readJson(path.join(home, '.gemini', 'antigravity-cli', 'settings.json'))?.model ?? null;
  const match = models.find((m) => m.name === configured || m.id === configured);
  if (configured && !match) {
    return { ...ready(models, null), reason: `configured model "${configured}" is not offered any more; pass a model explicitly` };
  }
  return ready(models, match?.id ?? null);
}

// opencode 1.x prints "1.19.6" for --version, 2.x "opencode v2.7.0".
export const isOpencode2 = (version) => Number(/^(?:opencode\s+)?v?(\d+)\./i.exec(version ?? '')?.[1] ?? 0) >= 2;

// The model ids "opencode models" lists. In 2.x that command starts the shared background service
// and leaves it running, unless --standalone is given; 1.x does not know the flag.
const opencodeArgs = (args, two) => (two ? [...args, '--standalone'] : args);
const opencodeIds = (res) => (res.code === 0 ? lines(res.stdout).filter((l) => /^[\w.-]+\/\S+$/.test(l)) : []);

// The model of the user's config, as "opencode debug config" reports it: 1.x prints one merged
// config, 2.x a list of sources in which the last one with a model wins. Null when there is none.
function opencodeConfiguredModel(res) {
  let config;
  try {
    config = JSON.parse(res.stdout);
  } catch {
    return null;
  }
  const model = Array.isArray(config) ? config.findLast((c) => c?.info?.model)?.info.model : config?.model;
  if (typeof model === 'string') return model;
  return model?.providerID && model.model ? `${model.providerID}/${model.model}` : null;
}

async function probeOpencode({ run, env = {}, readJson, home, timeoutMs, signal }) {
  const options = { timeoutMs, signal };
  const version = await run('opencode', ['--version'], options).catch(() => null);
  const two = isOpencode2(version && firstLine(version));
  const [res, config] = await Promise.all([
    run('opencode', opencodeArgs(['models'], two), options),
    run('opencode', opencodeArgs(['debug', 'config'], two), options).catch(() => null),
  ]);
  const ids = opencodeIds(res);
  if (!ids.length) return unavailable(`no models; add a provider with "opencode auth login" (${firstLine(res)})`);
  // opencode itself takes the configured model before the last used one.
  const state = env.XDG_STATE_HOME || path.join(home, '.local', 'state');
  const recent = readJson(path.join(state, 'opencode', 'model.json'))?.recent?.[0];
  const defaultModel = (config && opencodeConfiguredModel(config)) ?? (recent ? `${recent.providerID}/${recent.modelID}` : null);
  return ready(ids.map((id) => ({ id, access: accessForModel(id) })), defaultModel);
}

// How opencode 2.x starts. Its terminal UI has no --model (it stops at the flag), so the model goes
// in as config through a variable, which wins over the project's and the user's own config. The
// variable is read by the server, and the shared one has the first worker's: hence --standalone.
const OPENCODE_2 = Object.freeze({
  modelArgs: () => [],
  modelEnv: (model) => ({ OPENCODE_CONFIG_CONTENT: { model } }),
  startArgs: ['--standalone'],
  // 2.x starts with another model, without a word, when it does not offer the one asked for.
  offered: async (run, options) => opencodeIds(await run('opencode', opencodeArgs(['models'], true), options)),
});

async function probePi({ run, readJson, home, timeoutMs, signal }) {
  const res = await run('pi', ['--list-models'], { timeoutMs, signal });
  const rows = lines(res.stdout);
  const header = rows.findIndex((l) => /^provider\s+model\b/.test(l));
  const ids = header < 0 ? [] : rows.slice(header + 1).map((l) => l.split(/\s+/)).filter((c) => c.length >= 2).map(([p, m]) => `${p}/${m}`);
  if (!ids.length) return unavailable('no models with working access; see "pi --list-models"');
  const s = readJson(path.join(home, '.pi', 'agent', 'settings.json'));
  const configured = s?.defaultProvider && s?.defaultModel ? `${s.defaultProvider}/${s.defaultModel}` : null;
  return ready(ids.map((id) => ({ id, access: accessForModel(id) })), configured ?? ids[0]);
}

async function probeGemini({ env, exists, home }) {
  if (env.GEMINI_API_KEY || env.GOOGLE_API_KEY || env.GOOGLE_GENAI_USE_VERTEXAI) return ready([]);
  const ended = 'personal Gemini CLI access ended on 2026-06-18; use agy or set GEMINI_API_KEY';
  if (exists(path.join(home, '.gemini', 'oauth_creds.json'))) return unavailable(ended);
  return unavailable(`not signed in; ${ended}`);
}

// "codex login status" only looks at the saved login, so it still says "logged in"
// when the access token ran out and the refresh token no longer renews it (codex then
// exits with "Your access token could not be refreshed"). A token that ran out long ago
// without a refresh since is treated as signed out.
const CODEX_STALE_MS = 28 * 24 * 3600 * 1000;

function codexLoginExpired({ readJson, home, now }) {
  const auth = readJson(path.join(home, '.codex', 'auth.json'));
  if (!auth?.tokens?.access_token || auth.auth_mode === 'apikey') return false;
  try {
    const exp = JSON.parse(Buffer.from(auth.tokens.access_token.split('.')[1], 'base64url').toString()).exp * 1000;
    const refreshed = Date.parse(auth.last_refresh);
    return exp < now() && now() - (Number.isNaN(refreshed) ? exp : refreshed) > CODEX_STALE_MS;
  } catch {
    return false;
  }
}

// ~/.codex/models_cache.json: { models: [{ slug, ... }] }. Read-only; a missing or garbled file gives [].
function codexCachedModels(home) {
  try {
    const cache = JSON.parse(readFileSync(path.join(home, '.codex', 'models_cache.json'), 'utf8'));
    return (Array.isArray(cache?.models) ? cache.models : []).map((m) => m?.slug).filter((s) => typeof s === 'string' && s);
  } catch {
    return [];
  }
}

// The top-level `model = "..."` of ~/.codex/config.toml (keys below a [table] do not count).
function codexConfiguredModel(home) {
  try {
    for (const line of readFileSync(path.join(home, '.codex', 'config.toml'), 'utf8').split(/\r?\n/)) {
      if (/^\s*\[/.test(line)) break;
      const m = line.match(/^\s*model\s*=\s*(?:"([^"]*)"|'([^']*)')/);
      if (m) return m[1] ?? m[2] ?? null;
    }
  } catch {
    // no config
  }
  return null;
}

// "codex login status" with the trust arguments a worker gets ("--version" does not check
// them). The path has a dot, like foreman's own folder: codex once stopped at that.
const CODEX_SAMPLE = '/home/me/.herdr-foreman/worktrees/a1';

async function codexLoginStatus(run, options) {
  const trust = trustArgsOf(PROBES.codex, { worktree: CODEX_SAMPLE });
  try {
    return await run('codex', [...trust, 'login', 'status'], options);
  } catch (err) {
    // run() passes no double quotes to a Windows .cmd shim; single ones mean the same in TOML here.
    if (err.code !== 'UNSAFE_ARG') throw err;
    return run('codex', [...trust.map((a) => a.replaceAll('"', "'")), 'login', 'status'], options);
  }
}

async function probeCodex({ run, readJson, home, timeoutMs, signal, now = Date.now }) {
  let res = await codexLoginStatus(run, { timeoutMs, signal });
  if (res.code !== 0) {
    // Fine without the arguments: they are the problem, not the sign-in.
    const withArgs = res;
    res = await run('codex', ['login', 'status'], { timeoutMs, signal });
    if (res.code === 0) return unavailable(`codex rejects foreman's start arguments: ${firstLine(withArgs)}`);
  }
  if (res.code !== 0) return unavailable(`not signed in; run "codex login" (${firstLine(res)})`);
  if (readJson && codexLoginExpired({ readJson, home, now })) return unavailable('sign-in expired; run "codex login"');
  const auth = readJson?.(path.join(home, '.codex', 'auth.json'));
  const access = auth?.auth_mode === 'apikey' || /api key/i.test(res.stdout + res.stderr) ? 'api' : 'subscription';
  const models = codexCachedModels(home).map((id) => ({ id, access }));
  const defaultModel = codexConfiguredModel(home);
  const out = { ...ready(models, defaultModel), access };
  if (defaultModel && models.length && !models.some((m) => m.id === defaultModel)) {
    out.reason = `configured model "${defaultModel}" in ~/.codex/config.toml is not offered by codex now; pass a model explicitly`;
  }
  return out;
}

const flag = (name) => (value) => [name, value];

// Claude Code starts with ~26k tokens of context per turn; without MCP servers
// and unused tools it is ~14k (measured 2026-11-07). Every turn re-sends it.
// Skill stays in, so the user's own skills (~/.claude/skills, plugins) work in every pane.
// --disable-slash-commands is left out on purpose: it also disables built-in commands such as /usage.
const CLAUDE_LEAN = ['--strict-mcp-config', '--tools'];
const CLAUDE_TOOLS = 'Bash,Read,Glob,Grep,Edit,Write,Skill';

export const EFFORT_LEVELS = Object.freeze(['low', 'medium', 'high', 'xhigh', 'max']);

export const PROBES = Object.freeze({
  claude: {
    probe: probeClaude,
    modelArgs: flag('--model'),
    effortArgs: flag('--effort'),
    // Answers permission prompts itself; pushes and gh (pull requests) stay denied.
    autoArgs: ['--permission-mode', 'auto', '--disallowedTools', 'Bash(git push:*),Bash(gh:*)'],
    leanArgs: { leader: [...CLAUDE_LEAN, `${CLAUDE_TOOLS},WebFetch,WebSearch,AskUserQuestion`], worker: [...CLAUDE_LEAN, CLAUDE_TOOLS] },
    verified: true,
  },
  // agy takes its effort from the model id; agy 1.6.4 rejects --model with a --effort that differs.
  agy: {
    probe: probeAgy, modelArgs: flag('--model'), effortArgs: flag('--effort'), effortFromModel: true,
    // --mode auto still asks before every shell command; this flag approves them. Workers run in
    // foreman's own worktrees, where the push guard applies.
    autoArgs: ['--dangerously-skip-permissions'],
    // Keep each worker on its own embedded server when the user enabled Shared Server.
    optionalWorkerArgs: ['--no-server'], verified: true,
  },
  opencode: {
    probe: probeOpencode, modelArgs: flag('--model'), listsModels: true, autoArgs: ['--auto'], verified: true,
    forVersion: (version) => (isOpencode2(version) ? OPENCODE_2 : null),
  },
  // pi never asks for permission.
  // --approve trusts the project-local files (.pi) of the folder it starts in, which otherwise asks at startup.
  pi: { probe: probePi, modelArgs: flag('--model'), effortArgs: flag('--thinking'), listsModels: true, autoArgs: [], trustArgs: () => ['--approve'], verified: true },
  // --approval-mode yolo approves every tool call (from gemini's docs; gemini is not installed on every machine).
  gemini: { probe: probeGemini, modelArgs: flag('-m'), autoArgs: ['--approval-mode', 'yolo'], verified: true },
  // Never asks. On Windows the workspace-write sandbox makes every shell command hang and every
  // write fail (seen with codex 0.170 workers: nothing could run), so there auto mode turns the
  // sandbox off too; the worktree's push guard still stands, and the user chose auto mode.
  // Elsewhere shell commands run in a sandbox that writes only below the working directory and
  // the --add-dir folders and has no network, so git push and gh fail.
  codex: {
    probe: probeCodex, modelArgs: flag('-m'), verified: false,
    // The TUI has no effort flag (only "codex exec --effort"), -c sets it; checked with codex 0.180.
    // Unquoted: TOML parsing falls back to the plain string, and a .cmd shim takes no double quotes.
    effortArgs: (level) => ['-c', `model_reasoning_effort=${level}`],
    autoArgs: ({ dirs = [], platform = process.platform } = {}) => (platform === 'win32'
      ? ['--dangerously-bypass-approvals-and-sandbox']
      : ['--ask-for-approval', 'never', '--sandbox', 'workspace-write', ...dirs.flatMap((d) => ['--add-dir', d])]),
    // Marks the folder trusted, so codex does not ask "do you trust this directory" at startup.
    // The path goes in the value, as an inline table: codex splits a -c key at every dot, quoted or not.
    trustArgs: ({ worktree }) => ['-c', `projects={${JSON.stringify(worktree)}={trust_level="trusted"}}`],
  },
});

// The entry of a kind for the installed version: a kind with forVersion starts differently in some.
// modelEnv(model) gives variables whose JSON value gets the model merged in (agent-env.js),
// startArgs are passed at every worker start. An unknown version gets the entry as it stands.
export function startForm(kind, version = null) {
  const probe = PROBES[kind];
  const form = version ? probe?.forVersion?.(version) : null;
  return form ? { ...probe, ...form } : probe;
}

// How a prompt foreman pastes into an agent gets submitted (see submitIfStuck).
// The paste comes with an enter, but codex, opencode, pi and agy often lose it
// (a paste burst turns it into a newline, or the paste swallows it), so for
// them enter is pressed once more after a settle delay, then again while the
// text or a paste placeholder still sits in the input. Claude takes the enter:
// it only gets one press when the text is still on its last lines.
//   mode: "check" presses only when the text is seen; "enter" presses once anyway
//   delays: ms to wait before each look, one press at most per look
//   lines: how many screen lines are searched for the text
//   verify: look once more after the last press
//   wait: ask herdr (agent prompt --wait) or hc (get) whether the agent reports working
const SUBMIT = Object.freeze({
  claude: Object.freeze({ mode: 'check', delays: Object.freeze([500]), lines: 3, verify: false, wait: false }),
});
// A kind not known here: the same as codex and the others, which do not submit reliably.
const SUBMIT_OTHER = Object.freeze({ mode: 'enter', delays: Object.freeze([500, 1000, 2000]), lines: 15, verify: true, wait: true });
// No kind known (a leader prompted from a run that does not record its kind):
// only press when the text is seen.
const SUBMIT_UNKNOWN = Object.freeze({ ...SUBMIT_OTHER, mode: 'check' });

export function submitStrategy(kind) {
  if (!kind) return SUBMIT_UNKNOWN;
  return SUBMIT[kind] ?? SUBMIT_OTHER;
}

// A kind's auto-approve args; autoArgs is a list, or a function of { dirs }:
// folders besides the working directory that the agent must be able to write
// (the repository's .git for a worktree's commits, foreman's own folder for the leader).
// Returns null when the kind has no auto mode known.
// A kind's trustArgs({ worktree }) keep its folder-trust question from showing in foreman's own worktree.
export function autoArgsOf(probe, ctx = {}) {
  const a = probe?.autoArgs;
  if (!a) return null;
  return typeof a === 'function' ? a(ctx) : a;
}

export function trustArgsOf(probe, ctx = {}) {
  return ctx.worktree ? probe?.trustArgs?.(ctx) ?? [] : [];
}

// In the Herdr app, hc runs the agent's own program (named like its kind) in a
// terminal; a kind that needs a flag to keep its work inside that terminal goes
// here. Status there comes from the agent's OSC 7501 reports; kinds that send
// none look idle. codex needs none: its --no-daemon is rejected by current versions.
const APP_ARGS = Object.freeze({});

export function appArgv(kind, args = []) {
  return [kind, ...(APP_ARGS[kind] ?? []), ...args];
}
