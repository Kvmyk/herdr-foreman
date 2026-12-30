<h1 align="center">
  <img src="https://raw.githubusercontent.com/Kvmyk/herdr-foreman/assets/logo-512.png" alt="Foreman logo" width="136"><br>
  herdr-foreman
</h1>

<p align="center"><strong>One task. The coding agents you already have. You decide what gets merged.</strong></p>

<p align="center">
  <a href="https://github.com/Kvmyk/herdr-foreman/releases"><img src="https://img.shields.io/github/v/release/Kvmyk/herdr-foreman" alt="Release"></a>
  <a href="https://www.npmjs.com/package/herdr-foreman"><img src="https://img.shields.io/npm/v/herdr-foreman" alt="npm"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/Kvmyk/herdr-foreman" alt="License: MIT"></a>
  <a href="https://github.com/Kvmyk/herdr-foreman/actions/workflows/ci.yml"><img src="https://github.com/Kvmyk/herdr-foreman/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
</p>

<p align="center">
  <a href="https://herdr.dev">Herdr</a> gives coding agents their own terminals. Foreman gives a lead agent your task and lets it split the work across separate copies of your Git project.
</p>

<p align="center">
  <a href="#quickstart">Quickstart</a> · <a href="#how-a-task-runs">How a task runs</a> · <a href="#safety">Safety</a> · <a href="#other-ways-to-install">Install</a> · <a href="#more-documentation">Docs</a>
</p>

<p align="center">
  <img src="https://raw.githubusercontent.com/Kvmyk/herdr-foreman/assets/demo-desktop.gif" alt="In the Herdr desktop app, the task Harden @src/jwt.ts /security-review goes into the foreman prompt. The lead plans three workers, sec1 on claude, bug1 on codex and test1 on opencode, and each opens in its own window. The lead lists four proposals, the user answers 1 2 3, the lead dispatches the fixes, merges sec1 and test1, and npm test reports 48 passed." width="100%">
</p>

<p align="center"><sub>A recreated, sped-up foreman run in the Herdr desktop app on an example project with made-up data.</sub></p>

- The lead picks an agent and model for each part from what you have signed in or configured, guided by dated public benchmarks and your own results.
- Git work and run records stay on your machine. Foreman commands never push or open a pull request.
- Use Herdr's terminal or desktop app on Windows, macOS, or Linux, and steer app runs from your phone.

## Quickstart

### Try the demo

With Node.js 20+ and Git, run `npx herdr-foreman demo`. If you already have the `foreman` command, run `foreman demo`. This labelled terminal simulation takes about 30 seconds. It runs without Herdr or a coding agent, so there are no agent charges.

> [!NOTE]
> A real run uses one agent session for the lead plus one for every worker, and the cost depends on the agents and plans you use. [Run costs](docs/faq.md#roughly-what-does-a-run-cost)

### Run a real task

Use Node.js 20+, Git, and one [supported coding agent](docs/reference.md#supported-agents) that is signed in or otherwise configured. One type of agent is enough. Open a small Git project with at least one commit.

| Herdr terminal | Herdr desktop app |
|---|---|
| Install [Herdr 0.9.5 or newer](https://herdr.dev/tui/docs/install/), then run `herdr plugin install Kvmyk/herdr-foreman`. Review and confirm the install. | Open the app once, then follow the [desktop install steps](#other-ways-to-install). |
| In your project, run `herdr`. Press `Ctrl+B`, release it, then press `F`. | Open a terminal in your project in the app. Use the shortcut printed by setup, usually `Ctrl+Shift+Y`. |

<details>
<summary>If the shortcut does nothing</summary>

In the terminal, run this from a terminal inside Herdr with your project open.

```sh
herdr plugin action invoke herdr-foreman.start
```

In the desktop app, run `foreman setup` to check the app setup and find the assigned key.

</details>

Paste the review task below. Finish with a blank line in the terminal prompt or click **Start** in the desktop app.

```text
Review this project for missing tests and unclear docs. Report findings with file paths. Make no changes to project files.
```

The lead agent opens in a new tab, shows a plan, and reports what the workers find. Here's a made-up example of the proposal list and reply.

```text
1. [medium] test/export.test.js: add a test for an empty export
2. [low] docs/exports.md: explain where exports are saved

Lead: Which items should be done?
You: 1 yes, 2 no
```

Reply `none` to finish the review without asking for fixes. If the selected lead agent is unavailable, choose your agent in the desktop prompt or enter `/leader <kind>` on its own line in the terminal prompt before the task.

[More examples](docs/examples.md) · [Setup help](docs/troubleshooting.md)

## What is herdr?

[Herdr](https://herdr.dev) keeps coding agents in separate terminal panes and tabs. Foreman uses those sessions to give you one place to watch a task and answer questions.

## How a task runs

<p align="center">
  <picture>
    <source media="(max-width: 600px)" srcset="https://raw.githubusercontent.com/Kvmyk/herdr-foreman/assets/how-a-task-runs-phone.png">
    <img src="https://raw.githubusercontent.com/Kvmyk/herdr-foreman/assets/how-a-task-runs.png" alt="An example run in four steps. One task: Harden @src/jwt.ts /security-review. The lead plans: sec1 on claude, bug1 on codex, test1 on opencode. Each worker in its own worktree: one window each for sec1, bug1 and test1. You approve and merge: the lead asks which ones, the answer is 1 2 3, and the lead reports merged: sec1, test1." width="100%">
  </picture>
</p>

1. The lead opens in a new tab, shows a plan, and starts each worker in a separate Git worktree and terminal pane or tab. Each worktree has its own branch and working folder.
2. For open-ended tasks and reviews, the lead asks workers to investigate first, then asks which numbered proposals to implement. For a concrete task that fits one or two parts, workers start implementing in their worktrees right away.
3. The lead collects committed work on a separate run branch, checks it, and asks whether to merge it into your branch, keep the run branch for later, or send feedback to the workers.
4. The lead cleans up the worker worktrees and records how each worker did.

To share a run, `foreman show --task <slug> --md` prints a Markdown summary to paste. By default it leaves out paths, the repository name, the branch, and the task text. `foreman runs` lists the slugs.

[Subcommands](docs/reference.md#subcommands) · [Layout settings](docs/reference.md#settings-configjson)

## Safety

A worktree is not a sandbox, and agents run with your user account. Coding agents use their configured providers. Foreman itself sends no code or tasks anywhere. It downloads public benchmark and model data and its skill catalog, each at most once a day, and the files of a skill only when you install or update it. [Does my code leave the computer?](docs/faq.md#does-my-code-leave-the-computer)

> [!WARNING]
> **On Windows, Codex runs without a sandbox in auto mode.** Auto mode can also apply to the lead in your own checkout when you choose it before starting. Foreman answers folder-trust prompts in worker worktrees in either mode. Review any `worktreeSetup` command in an unfamiliar project's `.foreman.json`. [Agent permissions in auto mode](docs/reference.md#agent-permissions-in-auto-mode)

### What is only an instruction to the model

- The lead asks before running `foreman land`. On open-ended tasks, it asks which proposals to implement before assigning the fixes.
- Workers stay in their own worktrees. Agents must avoid pushes and pull requests.

### What software enforces

- Foreman starts each worker in a separate Git worktree and branch. `foreman dispatch` checks that each proposal was approved for that worker.
- Worker worktrees use a failing push hook and unusable remote push URLs to block accidental pushes. An agent can bypass this guard if it has enough permissions. The guard replaces the repository's usual hooks in those worktrees.
- `foreman merge` skips workers with uncommitted changes and warns if a push guard is missing. A direct `foreman land` call attempts the merge without checking approval. It can commit tracked changes that still match the starting snapshot before merging into your checkout. [Landing a run](docs/reference.md#landing-a-run)

## Why foreman

| | By hand | Subagents inside one tool | foreman |
|---|---|---|---|
| **Split the task** | You assign the work | The main agent assigns the work | The lead shows its plan and assigns the work |
| **Pick agents** | You start each agent | The tool provides the available agents | The lead picks from the agents you already use |
| **Keep files separate** | You set up panes and worktrees | Depends on the tool | A Git worktree and branch per worker |
| **Review changes** | You collect and review the work | Depends on the tool | The lead collects the work and is told to ask before merging |

**When foreman is the wrong tool.** Use one agent for a trivial fix or work that cannot be split. Foreman needs a Git project. Choose a tool that provides a sandbox if you need a hard boundary around the agents.

## Choosing agents

The lead chooses among installed agents and available models using dated public benchmarks, model information, and your own results for similar work. It gives your results more weight once a task category has at least five recorded results. [How the benchmark and model data are updated](docs/reference.md#keeping-the-knowledge-up-to-date)

The lead can also give each worker up to two skills from a small catalog, but only skills you have installed. `foreman skills stack` shows which ones fit your project, `foreman skills add <id>` installs one after asking, and `foreman skills refresh` reviews updates. Nothing is installed or updated without your OK. [Skills for workers](docs/reference.md#skills-for-workers)

## Describing the task

Describe the result you want in your own words. Use `@path` to point to a project file, `/name` to point to a skill or agent command, or paste a link to an issue or doc. You can also pass a longer task with `foreman -f task.md`. [Prompt and command-line options](docs/reference.md#describing-a-task) · [Examples](docs/examples.md)

Five recipes come with foreman: security review, bug hunt, docs pass, dependency update, and release check. The lead starts its plan from one that fits, and you can add your own. [Recipes](docs/reference.md#recipes)

## Other ways to install

For the Herdr desktop app, open the app once, then run the installer for your system in a terminal.

Windows (PowerShell):

```powershell
irm https://raw.githubusercontent.com/Kvmyk/herdr-foreman/main/install.ps1 | iex
```

macOS and Linux:

```sh
curl -fsSL https://raw.githubusercontent.com/Kvmyk/herdr-foreman/main/install.sh | sh
```

The scripts check Node.js, npm, and Git, then install the latest foreman release from npm globally and run `foreman setup`. That step adds the desktop prompt and registers a shortcut when it can. It prints the actual shortcut and any setup still needed. Read [install.ps1](install.ps1) or [install.sh](install.sh), or run the install and setup commands by hand. [Manual install](docs/reference.md#advanced-install-as-a-command-or-set-up-by-hand) · [Windows and PowerShell](docs/windows.md)

Or install the [npm package](https://www.npmjs.com/package/herdr-foreman) yourself, on any system with Node.js 20+ and Git:

```sh
npm install -g herdr-foreman
foreman setup
```

To update the plugin, run `herdr plugin update herdr-foreman`. If you installed with a script, run the script again. If you installed with npm, run `npm install -g herdr-foreman@latest`.

## Herdr app (desktop)

Use the desktop app on its own or alongside the terminal version of Herdr. The desktop prompt starts from the focused terminal's project and lets you choose the lead agent and branch. [Desktop shortcuts and setup](docs/reference.md#herdr-app-prompt-details-and-what-setup-changes)

<p align="center">
  <img src="https://raw.githubusercontent.com/Kvmyk/herdr-foreman/assets/desktop-prompt.png" alt="The foreman New task prompt in the Herdr desktop app. It shows the project folder and branch, the lead agent set to claude, the task Harden @src/jwt.ts /sec being typed with the matching skills /security-review and /secrets-scan offered below, switches for automatic permission answers, uncommitted changes and the phone launcher, and Cancel and Start buttons." width="560">
</p>

<p align="center"><sub>The desktop prompt on an example project.</sub></p>

## From your phone

The Herdr phone app connects to herdr-core on your computer. It can start tasks and show runs from the desktop app or herdr-core. Turn on **Phone launcher** in the desktop prompt or run `foreman launcher on` on the computer to start tasks from your Inbox. [Phone setup and controls](docs/reference.md#using-the-phone-app)

## More documentation

| Document | What is in it |
|---|---|
| [Examples](docs/examples.md) | Tasks to copy and the kind of plan they give |
| [Troubleshooting](docs/troubleshooting.md) | What to do when something does not work |
| [FAQ](docs/faq.md) | Cost, what foreman changes, how to remove it |
| [Windows and PowerShell](docs/windows.md) | PATH, script policy, quoting tasks |
| [Reference](docs/reference.md) | Supported agents, every subcommand, `config.json` and the other files, token use, the agent knowledge |
| [All documents](docs/README.md) | Everything above, including internal design notes |

## Development

Run `npm test` from a working copy. See [Contributing](CONTRIBUTING.md), the [changelog](CHANGELOG.md), and [how to report a security problem](SECURITY.md).

## Media

The logo, banners, demo GIF, task diagram, and prompt image are original project media. Find them on the [`assets`](https://github.com/Kvmyk/herdr-foreman/tree/assets) branch. The demo GIF, the task diagram, and the prompt image show an example project with made-up data. A recording of a real run is planned.

## Third-party data

The agent knowledge file contains scores, ranks, and dates from public sources. Their terms and credits are in [DATA-SOURCES.md](DATA-SOURCES.md), along with how to request a correction or removal.

## License

[MIT](LICENSE) covers the code and the project's own selection and arrangement of facts. Third-party data is covered by its sources' own terms.
