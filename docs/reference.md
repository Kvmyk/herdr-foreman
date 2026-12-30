# Reference

The details behind the [README](../README.md) (`foreman --help` shows the commands for people, `foreman help leader` every subcommand): every subcommand, the settings file, what setup changes, token use and how the agent knowledge is kept up to date.

## Contents

- [Supported agents](#supported-agents)
- [Subcommands](#subcommands)
- [Describing a task](#describing-a-task)
- [Files](#files)
- [Recipes](#recipes)
- [Settings (config.json)](#settings-configjson)
- [Advanced install](#advanced-install-as-a-command-or-set-up-by-hand)
- [Herdr app: prompt details and what setup changes](#herdr-app-prompt-details-and-what-setup-changes)
- [Using the phone app](#using-the-phone-app)
- [Token use](#token-use)
- [Keeping the knowledge up to date](#keeping-the-knowledge-up-to-date)

## Supported agents

What foreman knows per agent kind (`src/inventory/kinds.js`). An agent must be installed; one that is not ready is left out, with the reason. See [agent permissions in auto mode](#agent-permissions-in-auto-mode) and [Safety](../README.md#safety).

| Kind | Ready when | Model choice | `--effort` | Auto mode |
|---|---|---|---|---|
| `claude` | `claude auth status` says signed in | `--model` (opus, sonnet, haiku listed) | yes | yes |
| `codex` ¹ | `codex login status` succeeds and the saved login has not long expired | `-m` (list read from codex's model cache) | yes, as `-c model_reasoning_effort=<level>` | yes, differs on Windows |
| `agy` | `agy models` lists models | `--model` | yes; with a model given, the effort comes from the model id and `--effort` is not passed | yes |
| `opencode` ³ | `opencode models` lists models | 1.x: `--model`; 2.x: a variable | no (`--variant` exists only for `opencode run`) | yes |
| `pi` | `pi --list-models` lists models | `--model` | yes, as `--thinking <level>` | never asks |
| `gemini` ² | `GEMINI_API_KEY`, `GOOGLE_API_KEY` or `GOOGLE_GENAI_USE_VERTEXAI` is set (personal Gemini CLI access ended on 2026-06-18) | `-m` (no list) | no | yes |

¹ Marked as not verified in `kinds.js`.
² The auto-mode flag is taken from Gemini's documentation.
³ See [opencode 1.x and 2.x](#opencode-1x-and-2x).

An agent gets up to 45 seconds to answer these checks, which the first check after an install or update can need. After that, foreman uses the agent's last result, at most 24 hours old, when it answers slowly.

agy rejects `--model` together with an `--effort` that differs from the effort in the model id, so foreman passes only one of them. It also passes `--no-server` to an agy that supports it.

Other kinds herdr can start (`cursor`, `devin`, `cline`, `omp`, `mastracode`, `copilot`, `kimi`, `kiro`, `droid`, `amp`, `grok`, `hermes`, `kilo`, `qodercli`, `qwen`, `letta`, `maki`, `muse`) show as `unknown` when installed: foreman has no sign-in check, model flag or auto mode for them.

### opencode 1.x and 2.x

Both versions install a program named `opencode`. Foreman reads `opencode --version` once before it starts workers:

| | 1.x (npm `opencode-ai`) | 2.x (npm `@opencode/cli`) |
|---|---|---|
| Worker's model | `--model <provider/model>` | `OPENCODE_CONFIG_CONTENT`, because the terminal UI has no `--model` any more |
| Server | its own | `--standalone`: its own too. On the shared background service, every worker would get the first one's model |

- The variable is set for that worker only. Your config files and the project's stay as they are, and other settings you already have in `OPENCODE_CONFIG_CONTENT` are kept. If its value is not plain JSON, or herdr cannot set a variable for a pane, the worker starts with your default model and foreman says so.
- 2.x silently starts with another model when it does not offer the one asked for. Foreman checks the list first and warns.
- If the version cannot be read, foreman starts opencode like 1.x and warns.
- With opencode 2.x as the lead, choose its model in your opencode config: `--model` in `leaderArgs` stops it at the start.

### Agent permissions in auto mode

Choosing automatic answers in the prompt or passing `--auto` when starting workers changes the agent flags. All workers get a Git push guard. If you choose auto mode before the lead starts, these flags apply to the lead too. The lead runs in your checkout without the worker push guard.

| Agent | Flags and behavior in auto mode |
|---|---|
| Claude Code | `--permission-mode auto` and `--disallowedTools 'Bash(git push:*),Bash(gh:*)'`. The deny rules match command prefixes. |
| Codex on macOS and Linux | `--ask-for-approval never --sandbox workspace-write`. Foreman adds the repository's Git directory to the worker's writable paths. |
| Codex on Windows | `--dangerously-bypass-approvals-and-sandbox` disables both approval prompts and the sandbox. |
| agy | `--dangerously-skip-permissions` skips permission prompts. |
| OpenCode | `--auto` |
| Gemini CLI | `--approval-mode yolo` |
| Pi | Pi runs tools without permission prompts in either mode. `--approve` trusts the project-local `.pi` files. |
| Other agents | Foreman uses the agent's usual permission behavior. |

Foreman answers folder-trust questions for its own worker worktrees in either mode. In auto mode it also handles recognized permission and update dialogs at startup. Otherwise the lead passes worker questions to you.

## Subcommands

| Command | What it does |
|---|---|
| `foreman demo [--fast]` | A simulated run of about 30 seconds in this terminal; starts no agent, needs no herdr or project, and writes no files. `--fast` leaves out the pauses |
| `foreman agents [--json] [--quick]` | Installed agent kinds: signed in?, models, default model. `--quick` leaves out each agent's version. The list is kept in `~/.herdr-foreman/agents.json`, so the desktop prompt shows the agents at once |
| `foreman brief [--json] [--refresh]` | Inventory, knowledge, models.dev facts and your stats in one JSON; agents checked in the last minute are reused, `--refresh` checks them again. An agent that is too slow to answer is listed with its last result (at most 24 hours old, or 1 hour when it was not available), marked `stale` with `checkedAt`; one with no such result gets up to 45 seconds, then `code: "timeout"` |
| `foreman spawn --task <slug> [--new-tab] [--effort <level>] [--full] [--auto] [--branch <type>/<name>] [--base <branch>] [--include-uncommitted] [--skills "<name>=<id>+<id>,<name>=<id>"] <name>=<kind>[:<model>]...` | Open workers in worktrees and panes. `--branch` (required on a task's first spawn) names the run, e.g. `feat/auto-accept-workers`; `--base` starts the run from that local branch instead of HEAD (recorded in the run; `land` merges into it; uncommitted changes belong to the checked-out branch, so `--include-uncommitted` only works when the base is the checked-out branch); `--auto` starts workers in their auto-approve mode (the choice is kept for the task, so later spawns and `respawn` use it too); `--include-uncommitted` starts workers from a copy that also holds your uncommitted changes. `--effort low\|medium\|high\|xhigh\|max` (claude, codex, pi, and agy without a model; other kinds start with their default effort and a warning); `--full` keeps MCP servers and all tools for claude workers; `--skills` gives a worker at most 2 skills, see [Skills for workers](#skills-for-workers) |
| `foreman wait --task <slug> [--phase investigate\|implement] [--only a,b] [--timeout ms]` | Block until every worker finished (its report written) or one needs attention; returns within 9 minutes |
| `foreman status --task <slug> [--json]` | Changes, commits and reports per worker |
| `foreman watch --task <slug> [--interval seconds]` | `status`, refreshed until every worker has finished or you press Ctrl+C; a header shows the task, how many workers have finished, the run's age and the time of the last refresh, and a bell rings at the end |
| `foreman merge --task <slug> [--only a,b] [--json]` | Collect committed work on the run branch |
| `foreman land --task <slug> [--title <summary>]` | Merge the run branch into the target branch. See [Landing a run](#landing-a-run) for approval, uncommitted changes, and the target branch. |
| `foreman cleanup --task <slug> [--delete-branch]` | Close worker panes, remove worktrees and worker branches |
| `foreman cleanup [--all]` | List runs left behind (open workers, worktrees); `--all` cleans them. Panes are closed only if they still host that worker or work inside its worktree |
| `foreman prompt --task <slug> <name> "<text>"` | Send an agent a message |
| `foreman read --task <slug> <name> [--lines n]` | Print what an agent's pane shows (`n` lines of history too) |
| `foreman keys --task <slug> <name> <key>...` | Press keys in an agent's pane: `enter`, `esc`, `up`, `down`, `1`, ... `prompt`, `read` and `keys` also take `--backend app\|herdr` |
| `foreman close-leader` | Close the calling leader's pane; the leader's last step when you agree |
| `foreman journal add <file.json>` / `foreman journal stats [--md]` | Record and view results per category and agent; `--md` prints Markdown tables with the uncertainty column and no task text, to paste into a discussion |
| `foreman knowledge show\|refresh\|stale [--json]` | What foreman knows about agents: where it came from, its date, stale model families; `refresh` fetches it now |
| `foreman knowledge validate <file>` | Check a knowledge file; exits 1 when it is invalid |
| `foreman runs [--json]` | Earlier and current runs: phase, branch, workers, estimated cost |
| `foreman show --task <slug> [--json]` | One run: the task, workers, reports, tokens and estimated cost (claude and codex logs) |
| `foreman show --task <slug> --md [--with-task]` | The same run as a Markdown summary to paste into a pull request or a post: agents, models, times, tokens, estimated cost, how many proposals were made, approved and rejected, and the outcome. By default it has no path, repository name, branch, run name or task text; `--with-task` adds the first line of the task. Written to standard output only; not combined with `--json` |
| `foreman diff --task <slug> [--stat] [<worker>]` | What the run, or one worker, changed against its base; check it before `land` |
| `foreman resume --task <slug>` | Start a new leader that continues an interrupted run from its record and reports |
| `foreman respawn --task <slug> <name>[=<kind>[:<model>]]` | Restart a worker that stopped, in its existing worktree, optionally with another agent |
| `foreman checkpoint --task <slug> [file.json]` | Read or update the run's saved proposals, the user's decisions and delivery receipts; see [Approval checkpoints](#approval-checkpoints-and-diagnostic-checks) |
| `foreman dispatch --task <slug> <name> <id,id,...> "<text>"` | Send a worker its brief for approved items only, with a delivery receipt |
| `foreman diagnose --task <slug> --argv <json-array>` | Run a check at the base, at each worker's commits and at each merge step, and name the first one that fails |
| `foreman skills [--cwd <dir>] [--json]` | File-backed skills and agent commands you can point at in a task with `/name`. Searches the current folder (or `--cwd`), its Git root, and user folders. `--json` prints `{"skills":[{"name","kind","agent","scope","description","path"}]}`. A project entry hides a user entry of the same name and agent. |
| `foreman skills stack [--json]` | What this project is built with, the catalog skills that fit it, and which of them are installed or have an update |
| `foreman skills add <id> [--yes] [--json]` | Install a catalog skill for workers and for your own agents; shows what it is and asks first. See [Skills for workers](#skills-for-workers) |
| `foreman skills remove <id> [--json]` | Undo that; copies you changed since stay |
| `foreman skills refresh [<id>] [--yes] [--json]` | Review updates for one or all skills installed by foreman |
| `foreman new` | Open the task prompt in this terminal; plain `foreman` does the same once setup has run |
| `foreman launcher [--ensure] [--json]` | A terminal that stays open and takes one task after another, for the Herdr phone app; `--ensure` opens one when `config.json` has `"launcher": true`, in the Herdr app space used last |
| `foreman launcher on\|off [--json]` | Turn the launcher on (saved as `"launcher": true` in `config.json`, and opened now) or off (saved as `false`; the launcher terminal foreman opened is closed) |
| `foreman shell-hook [on\|off] [--json]` | Windows: whether your PowerShell profile tells the Herdr app about `cd`; `on` adds a marked block (the old profile is saved as `profile.ps1.foreman-backup`), `off` removes it. Never added by setup on its own. See [Windows and PowerShell](windows.md#the-desktop-prompt-shows-an-old-folder-after-cd) |
| `foreman doctor [--clear-start-failure <kind>] [--json]` | The same checks as `foreman setup`. `--clear-start-failure` only forgets the recorded failed start of one agent, so the leader can use it again |
| `foreman config [--json]` / `foreman --version` | The settings in use with their defaults and file paths; the installed version |

### Landing a run

The lead agent is instructed to ask before calling `foreman land`. The command attempts the merge when you call it directly, without checking the approvals recorded by `foreman checkpoint`. The `foreman dispatch` command checks approval of individual proposals for the specified worker.

By default, `land` merges into the current branch. It uses `Merge <type>/<name>` as the commit message and appends `: <summary>` if you give it a title. When the run has a `--base` branch other than the one in your current checkout, `land` tries the merge in a temporary worktree for that branch and leaves your checkout alone. On conflict, that branch is unchanged.

When merging into your checkout, `land` checks uncommitted changes to tracked files and skips untracked files in that check. If it finds changes that match the run's starting snapshot, it commits them and then attempts the merge. If there are tracked changes and the snapshot is missing or differs, it asks you to commit or stash them first.

### Describing a task

Use `@path` to name a file. Foreman checks that the file exists and warns you about uncommitted changes to it. You can also paste links to issues or docs.

In the terminal prompt, paste multiple lines and finish with an empty line or `Ctrl+D`. To write the task in an editor, type `e`. Foreman uses `$VISUAL` or `$EDITOR` when set and supports Notepad on Windows. Outside the prompt, use `foreman -f task.md` or pipe text in with `cat task.md | foreman`.

In a task, `/name` (at the start or after a space) that matches a listed skill or command is passed to the leader with its agent, kind and path, and the leader tells workers to use it; other slashes are plain text, and `/leader`, `/branch`, `/auto` and `/uncommitted` on a line of their own stay settings. In `foreman new`, Tab completes `/name` and `@path`, and `/skills` on a line of its own lists what is available.

### File-backed skills and commands

| Agent | Project folders | User folders and overrides |
| --- | --- | --- |
| Claude Code | `.claude/skills`, `.claude/commands` | `~/.claude/skills`, `~/.claude/commands` |
| Codex | `.codex/prompts` | `~/.codex/{skills,prompts}` or `$CODEX_HOME/{skills,prompts}` |
| Shared skills | `.agents/skills` | `~/.agents/skills` |
| Gemini CLI | `.gemini/{skills,commands}` | `~/.gemini/{skills,commands}` or `$GEMINI_CLI_HOME/.gemini/{skills,commands}` |
| Pi | `.pi/{skills,prompts}` | `~/.pi/agent/{skills,prompts}` or `$PI_CODING_AGENT_DIR/{skills,prompts}` |
| Copilot CLI | `.github/skills` | `~/.copilot/skills` or `$COPILOT_HOME/skills`, plus comma-separated `COPILOT_SKILLS_DIRS` |
| Hermes Agent | `.hermes/skills` | `~/.hermes/skills` on Unix and `%LOCALAPPDATA%/hermes/skills` on Windows, where Foreman also checks the legacy `~/.hermes/skills` path. `HERMES_HOME` selects the profile directory. |
| OpenCode | `.opencode/{skills,command,commands}` | `~/.config/opencode/{skills,command,commands}`. Set `XDG_CONFIG_HOME` to change the config base or `OPENCODE_CONFIG_DIR` to specify the OpenCode directory directly. |

Skills use `<name>/SKILL.md`. Foreman searches grouping directories up to six levels deep for Pi, Hermes and OpenCode. OpenCode also supports top-level Markdown skills. Pi lists top-level Markdown skills with a frontmatter description. Claude Markdown commands and Gemini TOML commands use `group:name` for nested files. Codex and Pi prompts and OpenCode commands use top-level Markdown files.

Foreman passes definition paths to the leader for worker briefs. Workers can read Gemini's TOML `prompt` field as task guidance. Discovery lists definitions without running agent CLIs, expanding arguments or file includes, or executing shell directives. A listing shows the file exists and may differ from what a live session loads under its trust settings. Foreman scans the listed folders and environment overrides. Agent settings files, package and extension registries, downloaded catalogs, caches, and authentication files are outside discovery.

Runtime commands such as Gemini `/commands`, Copilot `/help`, Pi `/reload`, Hermes `/model` and OpenCode session controls belong to their native interactive sessions. Use the native command menu or help to inspect availability in a running session and invoke commands there when appropriate. Foreman lists the file-backed definitions above, including skills that some agents expose as slash commands. Hermes quick commands can run shell code or alias runtime actions and are outside the file-backed list.

Formats and runtime behavior are documented in the [Gemini CLI command guide](https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/custom-commands.md), [Gemini CLI skills guide](https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/skills.md), [Pi prompt templates](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/prompt-templates.md), [Pi skills](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/skills.md), [Copilot CLI reference](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference), [Hermes skills](https://hermes-agent.nousresearch.com/docs/user-guide/features/skills), [Hermes CLI](https://hermes-agent.nousresearch.com/docs/user-guide/cli), [OpenCode skills](https://opencode.ai/docs/skills/) and [OpenCode commands](https://opencode.ai/docs/commands/).

### Skills for workers

foreman comes with a small catalog of skills, each pinned to one commit and its content hash (`knowledge/skill-stacks.json`). Between releases foreman fetches the newest catalog from its repository at most once a day, so new skills and versions do not wait for a release. In the plan, the leader picks 0, 1 or 2 of the installed ones for each part; no skill is a normal choice. A skill you name with `/name` in the task goes first.

- **Finding out what fits:** `foreman skills stack` reads files such as `package.json`, `requirements.txt` and `prisma/schema.prisma`; it uses no model, and the network only for the daily catalog check. `update` marks an installed skill with a newer version.
- **Installing:** only you do this, with `foreman skills add <id>`. It fetches that one commit from GitHub, compares it with the catalog, then shows the repository, commit, license, number of files, scripts and every folder it will write to, and asks. `--yes` agrees in advance and is required without a terminal. Nothing in the skill is run.
- **Updates** from `foreman skills refresh` or `foreman knowledge refresh` use the newest valid catalog revision from the foreman repository, the local cache or the bundled copy. An update is never installed by itself: workers keep the version you accepted. Set `"knowledgeUrl": false` to skip fetching the catalog. Both commands show the old and new commits and ask before each update. Press Enter to keep the current version. With `--json` or no terminal they only list pending skill updates. Pass `--yes` to accept all proposed updates in advance. Only unchanged agent copies made by foreman get updated.
- **Your own agents:** the skill is also copied into the `skills` folder of each agent whose folder exists (the user folders in the table above, for example `~/.claude/skills/<id>`), so you can use it outside foreman. A skill of that name you already have is left alone. `foreman skills remove <id>` deletes these copies, except those you changed.
- **In a run:** `foreman spawn --skills` checks every skill before it creates a worktree. A skill that is unknown, not installed, or changed since it was installed stops the spawn. The copy goes to `.foreman/skills/<id>/` in the worktree, which git ignores. It also takes your own skills by name. `foreman show` lists each worker's skills, and `foreman respawn` keeps them.
- **Does it help?** `foreman journal add` stores each worker's skills from the run record. From 5 results with a skill and 5 without one in the same category, the leader sees the two side by side. Read it as a comparison, not as proof. Known limit: "without" means foreman gave the worker no skill. An agent that loads your own skills by itself (claude does, also in a lean start) may still have used one, including one that `skills add` copied there.
- **Turning it off:** `"autoSkills": false` in `config.json` stops the leader being offered catalog skills. Skills you name in a task still work.

A task that starts with a subcommand name still starts a leader (`foreman status page is broken` is a task). `foreman -- <words>` forces it.

## Files

Everything lives in `~/.herdr-foreman/` (set `FOREMAN_HOME` to move it):

| Path | Contents |
|---|---|
| `config.json` | Optional settings, see [Settings](#settings-configjson) |
| `knowledge.override.json` | Optional: your corrections to the knowledge file, deep-merged; families by `id` |
| `knowledge-cache.json`, `models-dev-cache.json` | The knowledge file and models.dev facts, fetched at most once a day |
| `journal.jsonl` | Your results |
| `worktrees/` | Worker worktrees, outside your repository |
| `runs/` | One record per task, plus worker reports |
| `recipes/` | Optional: your own task recipes, see [Recipes](#recipes) |
| `skills/` | Catalog skills you installed, with a hash of every file |
| `skill-catalog-cache.json` | Newest validated catalog fetched, and when it was last checked. The installed skill keeps its accepted version independently. |
| `skill-copies.json` | The copies `foreman skills add` made in your agents' folders, so `remove` can undo them |

## Recipes

A recipe is a short Markdown file for a task that comes back: when it applies, the parts and their roles, the checks to run, and when to ask you. `foreman brief` lists the recipes it found, each with its name, where it comes from and its path, so the leader reads the right file however foreman was installed (plugin, npm or a clone). The leader starts the plan from a recipe that fits and says so; you still approve as in every run.

Foreman looks in three places. A recipe with the same file name in an earlier place hides the later ones:

1. `.foreman-recipes/` in the repository (`source: repo`)
2. `recipes/` next to `config.json` (`source: user`; `foreman config` names the folder)
3. `recipes/` in foreman's own folder (`source: built-in`)

Five come with foreman: `security-review`, `bug-hunt`, `docs-pass`, `dependency-update` and `release-check`. To change one for a single repository, copy it to `.foreman-recipes/` under the same name and edit it. To write your own, add a `.md` file: a first line `# Title`, then a one-line description, and the lines `When:`, `Parts:`, `Check:` and `Ask you:`. Keep it short; the leader reads it in full.

## Settings (config.json)

`~/.herdr-foreman/config.json` is optional; set only what you want to change. `foreman config` shows the values in use.

| Key | Default | Effect | Example |
|---|---|---|---|
| `leader` | `"claude"` | Agent that leads a run | `"codex"` |
| `leaderArgs` | `[]` | Extra flags for the leader, passed as they are; effort for claude and agy: `["--effort", "high"]`, codex: `["-c", "model_reasoning_effort=high"]`, pi: `["--thinking", "high"]` | `["--effort", "high"]` |
| `maxWorkers` | `6` | Most workers per spawn | `3` |
| `excludeKinds` | `[]` | Agent kinds never used | `["opencode"]` |
| `startTimeoutMs` | `90000` | How long to wait for an agent to start | `180000` |
| `waitTimeoutMs` | `540000` | Longest single `foreman wait`; with an API key, whose cache lasts 5 minutes, use 240000 | `240000` |
| `lean` | `true` | Start claude without MCP servers and unused tools | `false` |
| `layout` | `"auto"` | Worker panes. `"auto"`: stacked, or tabs on narrow terminals. `"stack"`: leader keeps about 40% on the left, up to 4 workers stacked on the right, more go to a new tab. `"grid"`: equal columns of up to 3. `"tabs"`: a tab per worker | `"tabs"` |
| `worktreeSetup` | `null` | Command run in each new worker worktree | `"npm ci"` |
| `worktreeSetupTimeoutMs` | `600000` | Time limit for that command | `900000` |
| `copyFiles` | `[]` | Globs of untracked files copied into each worktree | `[".env*"]` |
| `notifyCommand` | `null` | argv array run without a shell when `foreman wait` returns attention or done; `{title}` and `{body}` are filled in; failures are ignored | `["curl", "-s", "-H", "Title: {title}", "-d", "{body}", "https://ntfy.sh/my-topic"]` |
| `budgetUsd` | `null` | Warn in a run's usage when the estimated cost of workers on metered API keys goes over this many US dollars; subscription workers do not count | `20` |
| `knowledgeUrl` | `knowledge/agents.json` on GitHub | Where newer agent knowledge is fetched from; `false` turns it off | `false` |
| `autoSetup` | `true` | `false` stops foreman adding or restoring its herdr and Herdr app shortcuts | `false` |
| `autoSkills` | `true` | `false` stops the leader being offered catalog skills for workers; skills you name in a task still work | `false` |
| `launcher` | `false` | Keep a terminal titled `foreman: new task` for starting tasks from the phone, opened by `foreman setup` or `foreman launcher --ensure`; also set by setup's one-time question, `foreman launcher on\|off` or the desktop prompt's Phone launcher switch | `true` |

A `.foreman.json` at the root of a repository can set `worktreeSetup` and `copyFiles` for that repository. It runs commands, so check it in repositories you did not write.

## Advanced: install as a command, or set up by hand

As a command, for use in any terminal:

```
npm install -g herdr-foreman
```

This installs the latest release from [npm](https://www.npmjs.com/package/herdr-foreman); run it again with `herdr-foreman@latest` to update. For the newest code from `main`, which may not be released yet, use `npm install -g github:Kvmyk/herdr-foreman`.

Then run `foreman "<task>"` in any git repository: outside herdr it starts the herdr server if needed and attaches; inside herdr it opens a new tab. Run `foreman setup` (or just `foreman`) once after the npm install to add foreman to herdr and bind the shortcut. You can also clone the repository and run `npm link` in it; a clone is set up only when you run `foreman setup`. The plugin and the command run the same code. If `foreman` is not on your PATH, the leader is told to run its subcommands as `node /path/to/herdr-foreman/bin/foreman.js`.

What setup changes: it appends this block to herdr's `config.toml` (`herdr --help` prints its path; on Windows it is usually `%APPDATA%\herdr\config.toml`), after checking the result with `herdr config check`, and runs `herdr server reload-config`:

```toml
[[keys.command]]
key = "prefix+f"
type = "plugin_action"
command = "herdr-foreman.start"
description = "foreman: new task"
```

It never replaces a key you bound yourself to `herdr-foreman.start`. herdr runs the same quiet setup at every server start, so the shortcut comes back after `herdr config reset-keys`; to stop all automatic setup, put `"autoSetup": false` in `~/.herdr-foreman/config.json` or set `FOREMAN_NO_SETUP=1`. If no lead agent is configured and Claude Code is not ready, setup picks one you have and saves it there as `leader`. Without any key binding: `herdr plugin action invoke herdr-foreman.start`.

## Herdr app: prompt details and what setup changes

![Desktop prompt with the current project, file and skill suggestions, and run settings](https://raw.githubusercontent.com/Kvmyk/herdr-foreman/assets/desktop-prompt.png)

- **Writing a task.** `Enter` adds a line. Click **Start** or press `Ctrl+Enter` (`Cmd+Enter` on Mac) to start. `Esc` saves your draft for the next time you open the prompt. Type `@` for file suggestions or `/` for skill and command suggestions. Tab fills in a suggestion.
- **While workers run.** The app marks a worker that needs attention in the tab title and can bring that tab forward.
- **Desktop prompt, below the box:** your last tasks (click one to reuse it) and two options, "Workers answer permission questions automatically" and "Include uncommitted changes". They answer in advance what the leader would otherwise ask you (they pass `--auto-answer` and `--include-uncommitted` to foreman); click anywhere on a row, or press Space or Enter on it, to switch it.
- **Desktop prompt, the two pills at the top:** click `leader` to pick another ready agent for this task, and `branch` to pick the branch the run starts from and lands on. They pass `--leader <kind>` and `--base <branch>`; without a choice foreman uses the `leader` of `config.json` and your current branch.
- **Terminal prompt:** it shows the same four settings in one line. Before you type the task, change them with a command on a line of its own: `/leader <kind>`, `/branch <name>`, `/auto` and `/uncommitted` (the last two switch on and off); the settings line is printed again after each change.
- **Desktop prompt, problems:** if the folder is not a git repository, there is no terminal to take the folder from, or foreman moved, the prompt says so in red and Start stays dimmed. A toast says "Starting: ..." when the foreman tab opens; the tab then reports how the start ended (done, or error with the reason) on every Herdr client.

Setup checks the app folder before it makes changes. The default is `~/.config/herdr-app`, or `%USERPROFILE%\.config\herdr-app` on Windows. Set `$HERDR_APP_HOME` to use another folder.

- `mods/foreman/` in the app folder: the prompt. Its `main.js` starts with a `foreman-managed` line holding the version and a hash. The mod is checked with `herdr-app check` before it is written. A newer foreman updates it; a file you edited, or a `mods/foreman` that is not foreman's, is left alone and setup says so.
- one line in `keys.json`, `"ctrl-shift-y": "mod.open:foreman"` (the first of `ctrl-shift-y`, `ctrl-alt-shift-f`, `ctrl-shift-f10` that you have not bound). Your old keys are saved as `keys.json.foreman-backup`, and if the app rejects the new file (`keys.error`) your keys are put back. A missing or invalid `keys.json` is never created or replaced; open the app once and type `foreman setup` again.
- the + menu is not changed: the app replaces its own menus at every start. To use another key, change the line in `keys.json`.

Setup reruns quietly whenever herdr starts. `"autoSetup": false` in `~/.herdr-foreman/config.json` (or `FOREMAN_NO_SETUP=1`) stops that; `foreman setup` still works. To remove foreman from the app, delete `mods/foreman` and that line.

The prompt starts foreman as `node <foreman>/bin/foreman.js --backend app -- "<task>"` in a terminal tab of the app, in the folder of the focused terminal.

## Using the phone app

The [Herdr phone app](https://herdr.dev/mobile/) connects over SSH to herdr-core on your computer. Install foreman on that computer and use the desktop app or a running herdr-core server for the runs you want to see in the phone Inbox.

- During `foreman setup`, answer `y` when asked about the phone launcher. You can also run `foreman launcher on` or turn on **Phone launcher** in the desktop prompt. In the Inbox, open `foreman: new task`, paste or dictate the task, and send it. Use the numbered menu to pick the project or change run settings. The project list can include repositories from the app's spaces before their first run. The launcher waits for the next task and `foreman launcher off` closes it.
- You can also open a terminal on that computer from the phone and run `foreman new` to enter the task there.
- Reply to questions in the lead agent's terminal. The lead identifies the worker and passes on replies such as `1` or `yes`.
- The phone shows banners while the app is open. For a separate notification, set `notifyCommand` in [config.json](#settings-configjson). Foreman can put workers on separate tabs on narrow terminals and shorten output to fit.

## Token use

Every turn an agent takes re-sends its whole conversation, so foreman cuts turns and per-turn context rather than thinking (details and measurements in [research/2026-11-07-tokens.md](research/2026-11-07-tokens.md)):

- **`foreman wait`:** the leader blocks once instead of polling workers; it gets a worker's screen only when that worker asks something.
- **Lean starts:** claude leaders and workers start without MCP servers and unused tools; your own skills (`~/.claude/skills` and plugin skills) and built-in slash commands such as `/usage` keep working. That measured about 23k instead of 44k tokens of context per turn. Use `--full` for a worker that needs them, or set `"lean": false`.
- **Effort per worker:** `--effort low` for mechanical parts, higher only where reasoning pays.
- **Compact data:** `foreman brief` carries only what planning needs (about 9k characters instead of 33k), and `--json` output has no whitespace.
- **Leader instructions:** batched commands, targeted briefs (files and test command) and short reports.

## Keeping the knowledge up to date

- **Weekly refresh on the repository:** the `.github/workflows/refresh-knowledge.yml` workflow runs `scripts/refresh-knowledge.js` once a week, with no LLM and no API key. It reads benchmark leaderboards (`scripts/knowledge-sources/`) into `families[].facts` and `harnesses.<kind>.facts` and generates the `tendencies` text from them; takes each program's newest version from the npm registry (`harnesses.<kind>.release`) and each family's newest model from models.dev (`families[].latest`); checks every source link; and adds model families that models.dev lists but the file does not know with `"auto": true` (no facts, so the leader treats them as unproven). A family's `updated` is the date of its newest fact. A source that has not changed for its `ttlDays` is frozen: its facts are dropped and `docs/research/knowledge-log.md` says so. A source that fails keeps its facts until its second failed run in a row more than 7 days after its last good read (`lastOk`), or its third failed run in a row; the refresh prints the error and writes it to the log. `sourceMeta` records each source's licence, ttl, newest record, last check, `lastOk`, and while it fails the `error` and the number of `failures`. Every change is checked with `foreman knowledge validate knowledge/agents.json`.
- **Skills, in the same rhythm:** `.github/workflows/refresh-skills.yml` runs `scripts/refresh-skills.js` once a week. It compares each skill of the catalog with its own repository and, when the skill's folder changed, opens a pull request (or updates the open one) with the new commit, hash and catalog revision, and the changes to read. It never pushes to `main`, because a skill can harm whoever uses it: a person reads the changes and merges. The run fails when a skill could not be checked, for example because it was moved. The repository setting "Allow GitHub Actions to create and approve pull requests" has to be on. When you change the catalog by hand, raise its `revision`.
- **New skills:** a second job of that workflow runs `scripts/find-skills.js`. It lists the skills that the catalog's repositories (and those under `repos` in `scripts/skill-sources.json`) have but the catalog does not, the technologies among them that have no stack, and catalog skills whose repository was archived or renamed or that have not changed for 180 days. The list is kept in one issue with the label `skill-candidates`; news also goes into a comment, and reopens the issue if you closed it. Nothing is added to the catalog by itself: read a skill first, then add it in a pull request, or put it under `rejected` in `scripts/skill-sources.json` with a reason.
- **What is published:** only a small subset of facts (top ranks per category with the source link). Never mirror whole leaderboards, datasets or the Epoch zip. Source licences and credits are in [DATA-SOURCES.md](../DATA-SOURCES.md).
- **Between releases:** `knowledgeUrl` defaults to `https://raw.githubusercontent.com/Kvmyk/herdr-foreman/main/knowledge/agents.json`. Foreman fetches it at most once a day into `~/.herdr-foreman/knowledge-cache.json` and uses it only when it is valid and newer than the copy installed with foreman. Set `"knowledgeUrl": false` to use only the installed copy, or point it at your own file.
- **Your corrections:** `~/.herdr-foreman/knowledge.override.json` is merged on top. Families merge by `id`, so `{"families": [{"id": "grok", "tendencies": ["fine for docs"]}]}` changes one family and keeps the rest; `rules` are added to the existing ones. An override that does not parse or makes the knowledge invalid is ignored with a warning.
- **Checking:** `foreman knowledge show` says where the knowledge came from and how old it is, `foreman knowledge stale` lists families whose newest fact is older than 90 days (or has no date), and `foreman knowledge refresh` fetches the knowledge file and models.dev now. `foreman brief` warns when the knowledge is older than 30 days or has stale families.

### Approval checkpoints and diagnostic checks

- `foreman checkpoint --task <slug> [file.json]` reads or updates the run's ledger. Register proposals with `{"proposals":[{"worker":"w1","text":"Describe the proposed change"}]}` and use the returned IDs in `{"decisions":[{"id":"<id>","decision":"approved"}]}`. The other decision is `rejected`. Re-registering identical text for the same worker returns the same ID. Revised text gets a new ID.
- `foreman dispatch --task <slug> w1 <id,id,...> "<brief>"` records a pending receipt before sending approved work. If delivery is pending or uncertain, inspect the pane before retrying. Record the observed result with `{"receipts":[{"id":"<receipt>","status":"submitted"}]}` or use `unsubmitted`.
- `foreman diagnose --task <slug> --argv '["npm","test"]' [--json]` runs the specified command in fresh detached worktrees at the base, each worker branch tip with commits, and cumulative merges in run order. It reports the first failure and returns 1 when a check or prefix merge fails. Include any required setup in the command. The timeout uses `worktreeSetupTimeoutMs`.
