# herdr-foreman — Run one task across your coding agents

[![Release](https://img.shields.io/github/v/release/Kvmyk/herdr-foreman)](https://github.com/Kvmyk/herdr-foreman/releases)
[![License: MIT](https://img.shields.io/github/license/Kvmyk/herdr-foreman)](LICENSE)
[![CI](https://github.com/Kvmyk/herdr-foreman/actions/workflows/ci.yml/badge.svg)](https://github.com/Kvmyk/herdr-foreman/actions/workflows/ci.yml)

Give foreman one task in [Herdr](https://herdr.dev), a terminal workspace for coding agents. A lead agent splits the task across separate copies of your Git project, then picks an agent and model for each part using dated public benchmarks and your own past results when there are enough. Foreman runs tasks and keeps run records on your machine. Its commands never push or open pull requests. Use it on Windows, macOS, or Linux in Herdr's terminal or desktop app, and steer app runs from your phone.

<p align="center"><img src="https://raw.githubusercontent.com/Kvmyk/herdr-foreman/assets/demo-desktop.gif" alt="In the Herdr app, foreman takes one task with an @file and a /skill, and its leader splits it across claude, codex and opencode, each in its own worktree" width="100%"></p>

*This GIF recreates a foreman run in the Herdr desktop app with made-up data.*

## Quickstart

### Try the demo

With Node.js 20+ and Git, run `npx github:Kvmyk/herdr-foreman demo`. If you already have the `foreman` command, run `foreman demo`. This labelled terminal simulation takes about 30 seconds. It runs without Herdr or a coding agent, so there are no agent charges.

### Run a real task

Use Node.js 20+, Git, and one [supported coding agent](docs/reference.md#supported-agents) that is signed in or otherwise configured. One type of agent is enough. Open a small Git project with at least one commit.

| Herdr terminal | Herdr desktop app |
|---|---|
| Install [Herdr 0.9.5 or newer](https://herdr.dev/tui/docs/install/), then run `herdr plugin install Kvmyk/herdr-foreman`. Review and confirm the install. | Open the app once, then follow the [desktop install steps](#other-ways-to-install). |
| In your project, run `herdr`. Press `Ctrl+B`, release it, then press `F`. | Open a terminal in your project in the app. Use the shortcut printed by setup, usually `Ctrl+Shift+Y`. |

If the terminal shortcut does nothing, run this from a terminal inside Herdr with your project open.

```sh
herdr plugin action invoke herdr-foreman.start
```

If the desktop shortcut does nothing, run `foreman setup` to check the app setup and find the assigned key.

Paste the review task below. Finish with a blank line in the terminal prompt or click **Start** in the desktop app.

```text
Review this project for missing tests and unclear docs. Report findings with file paths. Make no changes to project files.
```

The lead agent opens in a new tab, shows a plan and brings back a numbered list of proposals. Reply `none` to decline the fixes. If the selected lead agent is unavailable, choose your agent in the desktop prompt or enter `/leader <kind>` on its own line in the terminal prompt before the task. [More examples](docs/examples.md) · [Setup help](docs/troubleshooting.md)

## What is herdr?

[Herdr](https://herdr.dev) keeps coding agents in separate terminal panes and tabs. Foreman uses those sessions to give you one place to watch a task and answer questions.

## How a task runs

1. The lead opens in a new tab, shows a plan, and starts each worker in a separate Git worktree and terminal pane or tab. Each worktree has its own branch and working folder.
2. For open-ended tasks and reviews, the lead asks workers to investigate first, then asks which numbered proposals to implement. For a concrete task that fits one or two parts, workers start implementing in their worktrees right away.
3. The lead collects committed work on a separate run branch, checks it, and asks whether to merge it into your branch, keep the run branch for later, or send feedback to the workers.
4. The lead cleans up the worker worktrees and records how each worker did.

[Subcommands](docs/reference.md#subcommands) · [Layout settings](docs/reference.md#settings-configjson)

## Safety

Each worker starts in a separate Git worktree under your user account. A worktree separates working files. The agent can still access whatever its permissions allow. The coding agents use their configured providers, and foreman can download public benchmark and model data.

- **The lead agent's instructions** tell it to ask before running `foreman land`, to wait for your choice of proposals on open-ended tasks, and to keep workers in their own worktrees. The instructions also forbid pushes and pull requests.
- **What the commands check.** `foreman dispatch` checks that the proposals it sends are approved for that worker. Calling `foreman land` directly attempts the merge without checking for approval. When you land into your checkout, tracked changes that still match the run's starting snapshot can be committed before the merge. [Landing a run](docs/reference.md#landing-a-run)
- **Push guard.** Foreman gives each worker a failing push hook and unusable push URLs for its remotes to stop accidental pushes. An agent with enough permissions can bypass the guard. The worker's hook path also takes the place of the repository's usual hooks. `foreman merge` skips workers with uncommitted changes and warns when a guard is missing.
- **Agent permissions.** Foreman answers folder-trust questions for its own worker worktrees. Auto mode can change the agents' permissions, including the lead agent in your own checkout if you choose auto mode before starting. On Windows, Codex auto mode disables its sandbox. Review the [auto-mode flags](docs/reference.md#agent-permissions-in-auto-mode) and any `worktreeSetup` command in the project's `.foreman.json` before running in an unfamiliar repo.

## Why foreman

Use foreman when a Git task has parts that can run in parallel, such as a tests pass and a docs pass. You can use agents from different vendors, or multiple sessions of the same agent. Each worker has its own branch, and you can follow their progress or answer questions in the lead's terminal. For a small fix, consider the cost of starting a lead and a worker. [Run costs](docs/faq.md#roughly-what-does-a-run-cost)

## Choosing agents

The lead chooses among installed agents and available models using dated public benchmarks, model information, and your own results for similar work. It gives your results more weight once a task category has at least five recorded results. [How the benchmark and model data are updated](docs/reference.md#keeping-the-knowledge-up-to-date)

## Describing the task

Describe the result you want in your own words. Use `@path` to point to a project file, `/name` to point to a skill or agent command, or paste a link to an issue or doc. You can also pass a longer task with `foreman -f task.md`. [Prompt and command-line options](docs/reference.md#describing-a-task) · [Examples](docs/examples.md)

## Other ways to install

For the Herdr desktop app, open the app once, then run the installer for your system in a terminal.

```
# Windows (PowerShell)
irm https://raw.githubusercontent.com/Kvmyk/herdr-foreman/main/install.ps1 | iex

# macOS and Linux
curl -fsSL https://raw.githubusercontent.com/Kvmyk/herdr-foreman/main/install.sh | sh
```

The scripts check Node.js, npm, and Git, then install foreman globally and run `foreman setup`. That step adds the desktop prompt and registers a shortcut when it can. It prints the actual shortcut and any setup still needed. Read [install.ps1](install.ps1) or [install.sh](install.sh), or run the install and setup commands by hand. [Manual install](docs/reference.md#advanced-install-as-a-command-or-set-up-by-hand) · [Windows and PowerShell](docs/windows.md)

To update the plugin, run `herdr plugin update herdr-foreman`. If you installed with a script, run the script again.

## Herdr app (desktop)

Use the desktop app on its own or alongside the terminal version of Herdr. The desktop prompt starts from the focused terminal's project and lets you choose the lead agent and branch. [Desktop shortcuts and setup](docs/reference.md#herdr-app-prompt-details-and-what-setup-changes)

## From your phone

The Herdr phone app connects to herdr-core on your computer. It can start tasks and show runs from the desktop app or herdr-core. Turn on **Phone launcher** in the desktop prompt or run `foreman launcher on` on the computer to start tasks from your Inbox. [Phone setup and controls](docs/reference.md#using-the-phone-app)

## More documentation

- [Examples](docs/examples.md): tasks to copy and the kind of plan they give
- [Troubleshooting](docs/troubleshooting.md): what to do when something does not work
- [FAQ](docs/faq.md): cost, what foreman changes, how to remove it
- [Windows and PowerShell](docs/windows.md): PATH, script policy, quoting tasks
- [Reference](docs/reference.md): supported agents, every subcommand, `config.json` and the other files, token use, the agent knowledge
- [All documents](docs/README.md), including internal design notes

## Development

Run `npm test` from a working copy. See [Contributing](CONTRIBUTING.md), the [changelog](CHANGELOG.md), and [how to report a security problem](SECURITY.md).

## Media

The logo, banners, demo GIF, and prompt image are original project media. Find them on the [`assets`](https://github.com/Kvmyk/herdr-foreman/tree/assets) branch. A recording of a real run is planned.

## Third-party data

The agent knowledge file contains scores, ranks, and dates from public sources. Their terms and credits are in [DATA-SOURCES.md](DATA-SOURCES.md), along with how to request a correction or removal.

## License

[MIT](LICENSE) covers the code and the project's own selection and arrangement of facts. Third-party data is covered by its sources' own terms.
