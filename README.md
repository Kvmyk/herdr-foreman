# herdr-foreman

[![Release](https://img.shields.io/github/v/release/Kvmyk/herdr-foreman)](https://github.com/Kvmyk/herdr-foreman/releases)
[![License: MIT](https://img.shields.io/github/license/Kvmyk/herdr-foreman)](LICENSE)
[![CI](https://github.com/Kvmyk/herdr-foreman/actions/workflows/ci.yml/badge.svg)](https://github.com/Kvmyk/herdr-foreman/actions/workflows/ci.yml)

**One task, several coding agents: foreman splits the work between the agents you already have, each in its own git worktree, and nothing lands on your branch without your OK.**

[Quickstart](#quickstart) · [Safety](#safety) · [Why foreman](#why-foreman) · [Examples](docs/examples.md) · [FAQ](docs/faq.md)

<p align="center"><img src="https://raw.githubusercontent.com/Kvmyk/herdr-foreman/assets/demo-desktop.gif" alt="In the Herdr app, foreman takes one task with an @file and a /skill, and its leader splits it across claude, codex and opencode, each in its own worktree" width="100%"></p>

## Quickstart

You also need **Node.js 20 or newer** ([nodejs.org](https://nodejs.org)), **git** ([git-scm.com](https://git-scm.com)) and **at least one coding agent, signed in**, for example [Claude Code](https://claude.com/claude-code), [Codex](https://developers.openai.com/codex), opencode or agy ([supported agents](docs/reference.md#supported-agents)).

**1. Install herdr** 0.9.5 or newer from [herdr.dev](https://herdr.dev), then check it:

```
herdr --version
```

**2. Install foreman.** This sets everything up, the Herdr desktop app too if you have it. Only use the desktop app? See [Other ways to install](#other-ways-to-install).

```
herdr plugin install Kvmyk/herdr-foreman
```

**3. Try a task that only reads.** Open a terminal in a project (a git repository with at least one commit), type `herdr`, press `Ctrl+B`, let go, press `F`, paste this and finish with an empty line:

```
Review this project for bugs and risky code. Only report proposals.
```

The lead agent opens in a new tab and shows who will do what. For an open-ended or audit task like this one, workers propose first and you get one numbered list. A shortened, made-up example:

```
Plan
  sec1  input handling   claude:opus    high    security review
  bug1  error paths      codex          medium  second opinion from another vendor

Proposals
1. [high] api/auth.ts: token never expires -> add exp and check it   (sec1)
2. [medium] /login has no rate limit -> add one                      (sec1)
3. [low] jobs/sync.ts: errors are swallowed -> log and rethrow       (bug1)

Which items should be done? For example "1 and 3 yes, 2 no".
```

Answer `none` to stop there. A concrete task that fits one or two parts (for example "add a rate limit to /login") skips the list: workers implement it straight away and you approve once, before anything lands. More tasks to copy: [Examples](docs/examples.md).

- **Desktop app:** press `Ctrl+Shift+Y`, type the task and press `Ctrl+Enter` (see [Herdr app](#herdr-app-desktop)).
- **From your phone:** see [From your phone](#from-your-phone).
- **Update:** `herdr plugin update` (or run the install script again).
- **Something does not work:** type `foreman setup` (installed as a plugin only? see [Troubleshooting](docs/troubleshooting.md)). It checks everything, fixes what it can and says what is left. If the leader skips an agent whose failed start you have fixed, type `foreman doctor --clear-start-failure <kind>`.

## What is herdr?

[herdr](https://herdr.dev) is a terminal multiplexer for AI coding agents, and foreman is a plugin for it. As of November 2026 herdr had about 38k [GitHub stars](https://github.com/herdrdev/herdr) and was listed in the [Thoughtworks Technology Radar](https://www.thoughtworks.com/radar) (Assess).

## How a task runs

1. The task starts a lead agent. From a plain terminal, `foreman "<task>"` starts the herdr server if needed, opens a workspace and attaches; inside herdr it opens a new tab.
2. The leader (default: `claude`) runs `foreman brief --json`: installed agents, whether they are signed in, their models, what is known about each harness and model family, and your own past results per task category.
3. It shows the plan, then opens workers with `foreman spawn`, each in its own git worktree and pane. Workers are stacked one under another to the right of the leader (up to 4; more go to a tab of their own); `"layout": "grid"` in `config.json` puts them side by side instead.
4. For open-ended or audit tasks, workers first investigate without changing anything and write proposals. The leader merges them into one numbered list; you answer, for example, "1 and 3 yes, 2 no". A concrete task that fits one or two parts skips this step.
5. The approved items, or the concrete task, are implemented and committed in the workers' worktrees. `foreman merge` collects them on the run branch `<type>/<name>` (for example `feat/auto-accept-workers`; workers use `wip/<name>/<worker>`) in a separate worktree; the leader builds, tests and reviews.
6. You choose: merge into your current branch (`foreman land`), leave the branch for later, or send comments back.
7. `foreman cleanup` closes worker panes and removes worktrees; `foreman journal add` records how each agent did. The leader then asks whether to close its own tab.

Workers write their reports to `.foreman/` inside their own worktree; foreman adds `.foreman/` to the repository's `.git/info/exclude`, so reports never show up in `git status` or a commit.

## Why foreman

| | By hand: panes and worktrees | Subagents inside one agent tool | foreman |
|---|---|---|---|
| Who splits the task | you | the main agent | a lead agent, and it shows you the plan |
| Which agents | whatever you start | usually that vendor's setup | a mix of the agents you have installed, chosen per part |
| Keeping files apart | you create the worktrees | depends on the tool | a git worktree and branch per worker |
| Your say in the changes | up to you | depends on the tool and its settings | nothing lands on your branch without your OK; larger tasks are proposed first as a numbered list ([how this is enforced](#safety)) |
| Watching and steering | every pane yourself | depends on the tool | every worker has its own pane; questions come to the leader's terminal, also on your phone |

**When foreman is the wrong tool:** a trivial change (the direct path for small tasks is shorter, but asking one agent is still faster and cheaper, since a run pays for a leader plus every worker, see [cost](docs/faq.md#roughly-what-does-a-run-cost)); work that cannot be split into parts; a folder that is not a git repository; or a task where you need a hard security boundary around the agents (a worktree is not a sandbox).

## Safety

A worktree keeps workers out of your working folder, but it is **not a sandbox**: an agent runs with your user account. Know which rules are enforced by software and which are instructions to an AI.

**Instructions the lead agent and workers are told to follow** (a model can get them wrong):

- the leader asks before `foreman land`: nothing lands on your branch without your OK;
- on open-ended or audit tasks, workers only read and write proposals until you approve items (a concrete task of one or two parts is implemented in the worktrees straight away);
- nobody pushes, opens a pull request or touches anything outside the worktree, and the leader refuses such permission requests.

**What software enforces:**

- each worker starts in its own git worktree and branch, outside your project folder;
- every worker worktree gets a push guard: a failing `pre-push` hook and dead push URLs for its remotes. It stops accidents, not a determined agent (`git push --no-verify <url>`, or removing the hook, gets around it). Because it sets `core.hooksPath` for the worktree, your repository's own hooks do not run there;
- `foreman merge` skips uncommitted worker changes and warns when a guard is gone; `foreman land` refuses when your checkout has uncommitted changes of your own.

**Auto mode** (you chose that workers' permission questions are answered automatically, or passed `--auto`):

| Agent | Flags in auto mode | What stands against a push |
|---|---|---|
| claude | `--permission-mode auto`, `--disallowedTools 'Bash(git push:*),Bash(gh:*)'` | push guard; the deny rule matches command prefixes only |
| codex, macOS and Linux | `--ask-for-approval never --sandbox workspace-write` (plus the repository's `.git` as writable) | the sandbox has no network; push guard |
| codex, **Windows** | `--dangerously-bypass-approvals-and-sandbox` (**no sandbox**: the Windows one hangs every shell command) | push guard only |
| agy | `--dangerously-skip-permissions` (its `--mode auto` still asks before every shell command) | push guard only |
| opencode | `--auto` | push guard only |
| gemini | `--approval-mode yolo` | push guard only |
| pi | none needed, pi never asks, **also outside auto mode**; in auto mode `--approve` trusts the project's `.pi` files | push guard only |
| other kinds | no auto mode known; they may still ask | push guard only |

- When you choose auto **before** the start, the leader also starts with its kind's auto flags, **in your own checkout, which has no push guard**.
- foreman answers folder-trust questions for its own worker worktrees, also outside auto mode. In auto mode it also answers permission and update dialogs shown at startup.
- Outside auto mode, agents ask according to their own settings, and the leader passes the questions to you.
- `worktreeSetup` in a repository's `.foreman.json` runs a command on your machine; check it in repositories you did not write.

## Describing the task

- **Both prompts:** write it in your own words. Point at files with `@` and the file name (`@src/login.js`); links to issues or docs work too. foreman checks that the files exist and warns you when one has changes you have not committed.
- **Skills and commands:** write `/name` to point at a skill or agent command, such as one from `.claude/skills` or `.codex/prompts`; the leader passes it on to the workers. `foreman skills` lists them, and both prompts suggest them as you type `/`, and Tab completes `/name` and `@path`.
- **Skills for workers:** `foreman skills stack` shows hand-picked skills that fit your project, and `foreman skills add <id>` installs one after showing you what it is; the leader can then give it to a worker when it suits the part. See [Skills for workers](docs/reference.md#skills-for-workers).
- Run `foreman skills refresh [<id>]` to review updates to skills foreman installed. `foreman knowledge refresh` checks them too. Both ask before each update and leave edited agent copies alone. With `--json` or no terminal they only list pending skill updates unless you give `--yes` to accept them all.
- **Command line:** a longer task can be written in a file (`foreman -f task.md`) or piped in (`cat task.md | foreman`).
- **herdr prompt (terminal):** you can paste several lines and finish with an empty line (or Ctrl+D), or type `e` to write the task in an editor (`$VISUAL` or `$EDITOR`; Notepad on Windows).
- **Desktop prompt:** `Enter` is a new line and `Ctrl+Enter` starts, so a long task can be written in the box itself; `@` offers file names.

## Other ways to install

**Herdr desktop app only.** Open the app once first, then in a terminal:

```
# Windows (PowerShell)
irm https://raw.githubusercontent.com/Kvmyk/herdr-foreman/main/install.ps1 | iex

# macOS and Linux
curl -fsSL https://raw.githubusercontent.com/Kvmyk/herdr-foreman/main/install.sh | sh
```

The script checks Node.js and git, runs `npm install -g github:Kvmyk/herdr-foreman` and then `foreman setup`, and prints what, if anything, is left to do (for example an agent to sign in). Read [install.ps1](install.ps1) or [install.sh](install.sh) first if you like, or run those two commands by hand. To update, run it again.

**As a command, or set up by hand:** see [Advanced install](docs/reference.md#advanced-install-as-a-command-or-set-up-by-hand). On Windows, read [Windows and PowerShell](docs/windows.md).

## Herdr app (desktop)

If the Herdr desktop app is installed (its folder is `~/.config/herdr-app`, on Windows `%USERPROFILE%\.config\herdr-app`, or `$HERDR_APP_HOME`), `foreman setup` also adds foreman to it. You do not need the terminal version of herdr for this.

In the app, open a terminal in your project folder and press **Ctrl+Shift+Y**. A prompt opens:

<p align="center"><img src="https://raw.githubusercontent.com/Kvmyk/herdr-foreman/assets/desktop-prompt.png" alt="The foreman prompt in the Herdr app: folder, task box with an @file and skill suggestions for /sec, three options, Start" width="70%"></p>

- **Desktop prompt, keys:** `Enter` adds a line, `Ctrl+Enter` (`Cmd+Enter` on a Mac) or the Start button starts, `Esc` cancels. What you typed is kept as a draft when you cancel and comes back the next time.
- **Desktop prompt, `@`:** type `@` and part of a file name to get a list of files of your project; click one to insert it.
- **While workers run:** a worker that is stuck on a question or has stopped puts its name in its tab's title (`⚠ w2 needs you`) and the app brings that tab forward.

More about the prompt, and what setup changes in the app folder: [Reference](docs/reference.md#herdr-app-prompt-details-and-what-setup-changes).

## From your phone

<p align="center"><img src="https://raw.githubusercontent.com/Kvmyk/herdr-foreman/assets/mobile-social.png" alt="Herdr is on your phone. So is foreman. The phone Inbox shows the leader of a run and the foreman launcher" width="80%"></p>

The Herdr phone app (iPhone, iPad, Android, [herdr.dev/mobile](https://herdr.dev/mobile/)) is a remote client. It connects over SSH to herdr-core on your machine, lists your agents in an Inbox (needs you, done, working, idle) and gives you a terminal with a key bar and a box for composing text.

**What you need**

- the Herdr phone app, connected to your machine
- herdr-core or the Herdr desktop app on that machine
- foreman installed on that machine (see [Quickstart](#quickstart))

Runs use the app backend. A run started in the Herdr terminal app (TUI) does not show on the phone.

**Start a task**

1. With the launcher. The first time you run `foreman setup` in a terminal, it asks whether you want to start foreman from the Herdr phone app; answer `y`. You can also type `foreman launcher on` at any time, or turn on **Phone launcher** in the desktop prompt. A terminal titled `foreman: new task` then sits in your Inbox, in the space you used last. Open it, paste or dictate the task and send it. It asks for the project, the leader, auto and uncommitted changes; answer each by sending a number. The project list includes the repositories of the folders of your Herdr app spaces, even ones with no run yet. It starts the leader, then waits for the next task. `foreman launcher off` turns it off and closes the terminal.
2. Without the launcher. Open any terminal on the machine and type `foreman new` (or just `foreman`). It asks for the task the same way.

**Answer questions**

Answer everything in the terminal of the leader, with short replies such as `1` or `yes`. The leader names the worker, asks one question at a time and passes your answer to the worker itself. You only go to another terminal to sign in to an agent.

**What the phone does not do**

- There is no shortcut and no prompt window; use the launcher or `foreman new`.
- Banners show only while the app is open. To get a message when a worker needs you, set `notifyCommand` in `config.json` (see [Files](docs/reference.md#files)).
- When you type into a terminal from the phone, it gets the width of the phone until you click it on the desktop. Workers are then shown one per tab (`"layout": "tabs"`), and output is shorter under 60 columns.

## Choosing agents

Choosing is based on three layers:

1. **What works right now:** every run probes the installed agents, for example `claude auth status`, `agy models`, `opencode models`, `pi --list-models`. An agent that is not signed in is left out, with the reason.
2. **General knowledge:** `knowledge/agents.json` holds dated facts (benchmark scores with rank, harness and date; the newest release of each program; the newest model of each family), each tied to a renewable public source. Model facts (context, price, release date) come from [models.dev](https://models.dev), fetched at most once a day.
3. **Your results:** the journal in `~/.herdr-foreman/journal.jsonl`. Once a category has 5 or more results, they outweigh the general knowledge.

How that knowledge stays up to date: [Reference](docs/reference.md#keeping-the-knowledge-up-to-date).

## More documentation

- [Examples](docs/examples.md): tasks to copy and the kind of plan they give
- [Troubleshooting](docs/troubleshooting.md): what to do when something does not work
- [FAQ](docs/faq.md): cost, what foreman changes, how to remove it
- [Windows and PowerShell](docs/windows.md): PATH, script policy, quoting tasks
- [Reference](docs/reference.md): supported agents, every subcommand, `config.json` and the other files, token use, the agent knowledge
- [All documents](docs/README.md), including internal design notes

## Development

```
npm test
```

Tests use only Node's built-in test runner; git tests create throwaway repositories in the system temp directory.

To try the plugin from a working copy, run `herdr plugin link .` in it (and `herdr plugin unlink herdr-foreman` to undo).

Changes are listed in [CHANGELOG.md](CHANGELOG.md). To contribute, read [CONTRIBUTING.md](CONTRIBUTING.md); to report a security problem, [SECURITY.md](SECURITY.md).

## Media

The logo, the banners, the demo GIF and the prompt picture are original and covered by the same license. The images in this README live on the [`assets`](https://github.com/Kvmyk/herdr-foreman/tree/assets) branch. The demo GIF and the prompt picture recreate the Herdr app window and follow foreman's real prompt, flow and command names, but the repository, files, skills, findings and commit ids in them are made up. A recording of a real run is planned.

## Third-party data

The knowledge file `knowledge/agents.json` contains facts (scores, ranks, dates, links) taken from public sources: Epoch AI and Arena (both CC BY 4.0, credited), Terminal-Bench (Stanford / Harbor / Laude Institute; facts from the Harbor Hub public read API, repository Apache-2.0), LiveBench and Vals AI (no licence found, facts only). Scale SEAL is disabled because of Scale's terms. This data is not under the MIT licence; see [DATA-SOURCES.md](DATA-SOURCES.md) for each source, its licence, the credit lines and how to ask for removal.

## License

MIT covers the code and the project's own selection only, not the third-party data above.
