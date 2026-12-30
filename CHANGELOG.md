# Changelog

All notable changes to foreman are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/). Each release on GitHub uses its section from this file.

Convention: each release section starts with a highlight of 1-2 lines saying what changes for the user, before the detailed lists.

## [Unreleased]

### Changed

- The install scripts install the latest release from npm instead of the code in `main`. Set `FOREMAN_PACKAGE` to `github:Kvmyk/herdr-foreman` to get the newest code.

## [0.20.1] - 2026-12-30

foreman is on npm: install it with `npm install -g herdr-foreman`, or try the demo with `npx herdr-foreman demo`.

### Changed

- The README, the reference and the Windows guide install foreman from the npm package `herdr-foreman` and say how to update it; the newest code from `main` is still available with `npm install -g github:Kvmyk/herdr-foreman`.
- `foreman demo` ends with the shorter install command, `npm install -g herdr-foreman`.

## [0.20.0] - 2026-12-30

agy and opencode start reliably again, slow agents no longer drop out of the plan, and opencode 2.x works.

### Added

- opencode 2.x (npm `@opencode/cli`) works as a worker next to 1.x: its terminal UI no longer takes `--model`, so foreman passes the model through `OPENCODE_CONFIG_CONTENT` for that worker only and leaves your config files alone. Each worker gets a server of its own, so workers do not get each other's model.
- `foreman spawn` and `foreman respawn` warn when opencode 2.x does not offer the chosen model; opencode itself would silently start with another one.
- `foreman brief` marks an agent that answered too slowly as `stale`, with the time of its last result in `checkedAt`, and gives agents it could not check a `code` (`timeout`, `probe_error` or `no_probe`).

### Changed

- The first check of an agent may take up to 45 seconds. After that foreman uses its last result, at most 24 hours old, when it answers slowly.
- agy workers start with `--no-server` when the installed agy supports it, so they do not share one server.
- The default model shown for opencode is the one from your opencode config when it has one, and otherwise the last used one.
- The reference and the troubleshooting guide describe opencode 1.x and 2.x, agy's `--effort` and slow agent checks.

### Fixed

- `foreman brief` left out signed-in agents that needed more than 4 seconds to answer (often opencode, agy, codex and pi), so the leader planned with Claude only.
- agy workers were reported as waiting for an answer although they were ready.
- In a narrow pane of the Herdr app, a ready opencode was noticed only after 90 seconds and reported as not ready, a prompt it had taken was reported as not submitted, and `foreman wait` called it idle while it worked.
- opencode's `/update to upgrade` hint and agy's `Auto mode` input text are no longer taken for a question.
- When opencode 2.x stops at the start, foreman shows the reason instead of only `ERROR`, and an old failure no longer hides an agent after a slow version check.
- An agent whose `--help` answers too slowly no longer causes warnings about missing flags.

## [0.19.2] - 2026-12-29

The README opens with the logo and the tagline as text, and the picture of how a task runs reads from left to right.

### Changed

- The README opens with the logo, the name and the tagline as text instead of a banner image.
- "How a task runs" in the README shows its four steps side by side in one wide picture, with a separate 2 by 2 version for phones.

## [0.19.1] - 2026-12-28

The README has a new look: a banner with the logo, the new demo GIF, and a picture of how a task runs.

### Changed

- The README opens with a banner and links to its main sections, and the demo GIF is a new one: a recreated run on an example project, from the task to the merge.
- "How a task runs" in the README has a picture of the steps, and the Herdr desktop app section shows the prompt.
- The README's warning that Codex runs without a sandbox in auto mode on Windows now stands out at the top of the safety section.

## [0.19.0] - 2026-12-28

The skills foreman offers stay up to date between releases, and each change to them is reviewed by a person first. Python and React Native projects now get skills of their own.

### Added

- A weekly workflow compares the skills in foreman's catalog with their own repositories and opens a pull request with the changes to review. Nothing reaches users before it is merged.
- The same workflow keeps one issue with skills the catalog could take from the repositories it already uses, technologies that have no stack yet, and catalog skills that may be out of date. A person decides what goes in.
- `foreman skills stack` and `foreman brief` mark installed skills that have a newer version. Installing it still takes your OK in `foreman skills refresh`.
- Two new skills in the catalog, each with its own stack: `modern-python` for Python projects and `vercel-react-native-skills` for React Native and Expo. `foreman skills stack` now recognizes both kinds of project.

### Changed

- `foreman skills stack`, `foreman skills add` and `foreman brief` use the newest catalog from the foreman repository, fetched at most once a day, so new skills no longer wait for a release. `"knowledgeUrl": false` turns the fetch off.
- `karpathy-guidelines` now comes from `multica-ai/andrej-karpathy-skills`, where its author moved it; the content is the same. If you already have it, it keeps working; for later updates run `foreman skills remove karpathy-guidelines` and add it again. `foreman skills refresh` says so when a skill moved.

## [0.18.0] - 2026-12-28

See what foreman does without installing anything: `foreman demo` plays a 30-second simulated run, and `foreman show --md` turns a real run into a summary you can paste.

### Added

- `foreman demo [--fast]` plays a simulated run in the terminal: the task, the brief, the plan, the workers, a numbered list of proposals, your answer and the merge question. It starts no agent and needs no herdr, git repository, network or write access, so `npx github:Kvmyk/herdr-foreman demo` needs only Node and Git on the machine. It keeps to `NO_COLOR`, stays within narrow terminals, prints without delays or cursor codes when its output is not a terminal, and Ctrl+C stops it cleanly.
- `foreman show --task <slug> --md` prints a Markdown summary of a run: agents, models, times, tokens, the cost estimate (labelled as an estimate), how many proposals were made, approved and rejected, and the outcome. By default it has no path, repository name, branch, run name or task text; `--with-task` adds the first line of the task. `foreman show --json` now also has the proposal counts.
- `foreman journal stats --md` prints your results per category and agent as Markdown tables, with the uncertainty column and no task text.
- Five recipes come with foreman: security review, bug hunt, docs pass, dependency update and release check. `foreman brief` lists every recipe it finds with its path (the repository's `.foreman-recipes/`, then `recipes/` next to `config.json`, then the built-in ones), so the leader finds them however foreman was installed; yours replace built-in ones of the same name.
- The release workflow can publish the package to npm with trusted publishing and provenance. It runs only when the repository variable `NPM_PUBLISH` is `true`; `publishConfig` makes the package public and `DATA-SOURCES.md` is part of it.

### Changed

- The install scripts now check that npm is installed and that its global folder can be found before they run setup, and say what to do when either is missing.
- The README is shorter: the auto-mode flags, the landing rules and the phone details moved to the reference.
- The README, the reference and the FAQ now say exactly what software enforces, what is only an instruction to the agents, and what foreman downloads.
- The FAQ has a new section on how foreman differs from Orca, stampede, horchestra and lonca.
- The Herdr desktop prompt shows the new foreman logo: a dark helmet on a yellow tile, with wider gaps between the ribs so they stay open at small sizes. `foreman setup` replaces the old `logo.svg` when it updates the mod.

## [0.17.1] - 2026-12-28

The effort you or the leader choose for a worker now also reaches Codex and pi.

### Fixed

- `foreman spawn --effort` and `foreman respawn --effort` now reach codex workers (as `-c model_reasoning_effort=<level>`) and pi workers (as `--thinking <level>`); before, the effort was dropped with only a warning. The journal now records it for them too.
- The reference says what to put in `leaderArgs` for the effort of a codex or pi leader; `--effort` works only for claude and agy.

## [0.17.0] - 2026-12-24

The leader can give each worker up to two hand-picked skills that fit your project; you decide which ones get installed and updated. Codex workers start again.

### Added

- `foreman skills stack` shows what your project is built with and which skills from foreman's catalog fit it. The catalog pins each skill to a commit and its content hash.
- `foreman skills refresh [<id>]` and `foreman knowledge refresh` check installed skills against the latest validated catalog from the foreman repository. They ask before each update and keep edited agent copies. With `--json` or no terminal they only report pending skill updates unless you pass `--yes`.
- `foreman skills add <id>` installs one: it shows the repository, commit, license, number of files, scripts and target folders, then asks. The skill is also copied into the skill folders of the agents you have, so you can use it outside foreman. `foreman skills remove <id>` undoes both. Nothing in a skill is run.
- `foreman spawn --skills "<worker>=<id>+<id>"` copies at most two skills into a worker's worktree, outside git. A skill that is unknown, not installed or changed since the install is refused before any worktree is created.
- In the plan, the leader picks 0, 1 or 2 skills per part and says why. `"autoSkills": false` in `config.json` turns this off; skills you name with `/name` still work.
- Runs and the journal record which skills each worker had; `foreman show` lists them. From 5 results on both sides, the leader sees results with a skill next to results without one.
- In the desktop prompt, Tab completes `/skill` and `@path`: suggestions are ranked by best match, folders can be completed, and Tab is bound only while suggestions show.
- `foreman doctor --clear-start-failure <kind>` forgets the recorded failed start of one agent, so the leader can use it again.

### Fixed

- Codex workers start again in a worktree whose path contains a dot, such as the `.herdr-foreman` folder.
- Copying a skill into the skill folders of your agents no longer crashes on Linux and macOS when one of those paths is a file; that agent is reported as failed and the others still get the skill.
- An agent that failed to start is offered to the leader again as soon as foreman's start arguments or the agent's version change, instead of staying hidden for a day.
- A recorded failed start now includes the error the agent printed, not just its exit code.
- `foreman brief` says that `start_failed` is about the last recorded start, when the record expires and that one successful start clears it.
- When codex rejects foreman's start arguments, foreman says so instead of reporting codex as not signed in or ready.
- The weekly knowledge refresh no longer fails its tests once the date it writes passes the dates the tests assumed were in the future.
- Vals AI scores are read again after its Vibe Code Bench page moved to version 1.1.1; they are named `vibe-code-bench-v1.1.1`, so scores from different versions never mix.

## [0.16.0] - 2026-12-04

Point a task at your skills and agent commands with `/name`, and the leader keeps approvals, deliveries and failing checks on record, so an interrupted run picks up where it stopped.

### Added

- Point a task at skills and agent commands with `/name`: foreman finds them in the project and your home folder for Claude Code, Codex, Gemini CLI, Pi, Copilot CLI, Hermes Agent, OpenCode and shared `.agents/skills`, and the leader passes each one, with its path, on to the workers.
- `foreman skills [--cwd <dir>] [--json]` lists them.
- In `foreman new`, Tab completes `/name` and `@path`, `/skills` lists the available ones, and the summary shows the skills the task uses; the desktop prompt suggests them as you type `/`.
- `foreman checkpoint` keeps the proposals, your decisions and delivery receipts of a run, so `foreman resume` continues with what was already approved.
- `foreman dispatch` sends a worker only the items approved for it and records whether the brief arrived.
- `foreman diagnose --task <slug> --argv <json-array>` runs a check at the base, at each worker's commits and at each merge step, and names the first one that fails.
- `budgetUsd` in `config.json` warns when the estimated cost of workers on metered API keys goes over it; subscription workers show `subscription` instead of a price.
- `foreman brief --refresh` checks the agents again; otherwise agents checked in the last minute are reused, so a brief is faster.
- For a concrete task of one or two parts, the leader skips the investigation round and you approve once, at the end; plans show a rough cost per worker.
- Recipes in `.foreman-recipes/` (in the repo) or `recipes/` (beside `config.json`) seed the plan for tasks you run often.
- `CONTRIBUTING.md`, `SECURITY.md`, issue and pull request templates, and a quickstart, safety notes, a comparison and a FAQ in the README.

### Changed

- `foreman watch` starts each refresh with the task, how many workers have finished, the run's age and the time; at the end it says so and rings the bell.
- The desktop prompt says "Starting: ..." and the foreman tab reports whether the start worked or why it failed.
- After a start, foreman says in plain words where the leader works and what to run next; when the leader agent is missing, it lists the installed agents that can lead and the command to use one.
- `foreman --help` is a short page; every subcommand is in `foreman help leader`.
- The leader's approval list stops at about 12 items and takes short answers: `all`, `high`, `none` or numbers such as `1 3 5`.
- `foreman journal stats` shows effort and task size next to the model and an uncertainty column.

### Fixed

- A typo of a subcommand (`foreman statsu`) or a subcommand without `--task` is a usage error with a suggestion instead of a paid leader run; a task of one or two words asks before starting a leader.
- An unknown `--task` names the closest run.
- If sending the task to the leader fails after its pane opened, foreman prints the command to send it by hand instead of failing the start.
- A worker that fails to launch, or an agent whose check hangs, no longer stops the whole spawn or brief.
- Codex skills in `~/.codex/skills` and under `CODEX_HOME` are found.

## [0.15.0] - 2026-11-19

### Changed

- The knowledge log lists the facts for models no family matches only when that list changed; otherwise one line says `unchanged since <date> (<n> models)`.

## [0.14.0] - 2026-11-19

### Added

- `DATA-SOURCES.md` lists each benchmark source behind `knowledge/agents.json`, its licence, the credit lines and how to ask for removal; the README has a Third-party data section.
- Facts from Epoch AI and Arena carry their full CC BY 4.0 credit (creator, licence link, what was changed) in `sourceMeta`.

### Changed

- The README says MIT covers foreman's code and its own selection, not the third-party data.
- The Arena sources are now called Arena (formerly LMArena) Code Arena and Agent Arena, and are read only from Arena's CC BY 4.0 dataset on Hugging Face.
- A knowledge source that fails keeps its facts for 7 days after its last good read, or until its third failed run in a row; `sourceMeta` shows its `error`, `failures` and `lastOk`, and the refresh prints the error.

### Removed

- Scale SEAL is no longer read, because Scale's terms do not allow it.

### Fixed

- Arena facts are refreshed again: the refresh reads fewer pages from Hugging Face, retries for longer and says why a read failed.
- Terminal-Bench facts come from the public Harbor Hub API and no longer fail on submissions without a leaderboard field.
- LiveBench and Vals AI facts state that no licence was found for them.

## [0.13.3] - 2026-11-19

### Fixed

- Prompts to codex, opencode, agy and pi count as sent only when the agent really started: on Windows foreman waits until the pasted text settles before pressing enter, and in the Herdr app it uses the agent's real status. `foreman prompt` no longer says `sent` for a prompt that stayed in the input, or `not submitted` for one that went in.
- `foreman prompt` says when a prompt never reached the agent's input (for example behind opencode's restart notice after it updates itself) and that it should be sent again.
- Footers, tips and banners (`Update available`, `bypass permissions on`, `/permissions`) no longer count as questions, so prompts in auto mode are submitted and workers are no longer marked as needing you. agy's `esc to dismiss` notice is closed on its own.
- `foreman respawn` answers startup dialogs like `spawn`, so agy's folder-trust question no longer waits for enter.
- opencode workers in the Herdr app show as ready as soon as their input is on screen, instead of after 90 s with a message about folder trust.
- A worker whose agent fails at start shows the agent's error, such as an unsupported model, instead of "needs you".
- `foreman brief` lists codex's models and warns when `~/.codex/config.toml` sets a model codex no longer offers.
- The leader no longer asks again about permission questions or uncommitted changes when you already chose in the Herdr app or with `--auto-answer`: your choices come first in its prompt and say they override the instructions, and "off" is passed on too (`--no-auto-answer`, `--no-include-uncommitted`). A resumed run keeps its auto choice.
- Codex in auto mode on Windows runs without its sandbox (`--dangerously-bypass-approvals-and-sandbox`), because the Windows `workspace-write` sandbox hung every shell command; the push guard stays.
- Auto-mode workers start with their worktree already trusted (codex `-c projects."<worktree>".trust_level`, pi `--approve`), and foreman answers startup trust, permission and update dialogs for them, trying a few times. With auto-answer it also answers the leader's folder-trust question.
- When the leader's first prompt may not have been submitted, the start message says how to read the leader and press enter.

## [0.13.2] - 2026-11-17

### Fixed

- Prompts sent to codex, opencode, agy and pi are submitted on their own: foreman presses enter again when the text or a `[Pasted ...]` placeholder is still in the input, up to 3 times, and never into a question on screen. This covers the leader's first prompt and every `foreman prompt`.
- `foreman prompt` says when a prompt may not have been submitted and how to press enter with `foreman keys`.
- Choosing auto before the start now starts the leader in its auto mode too, and every worker of the task gets auto mode even when `--auto` is left out of a later `spawn` or `respawn`.
- Codex workers in auto mode no longer ask: they get `--ask-for-approval never` in a `workspace-write` sandbox without network, with the repository's `.git` writable for commits. Gemini workers get `--approval-mode yolo`.

## [0.13.1] - 2026-11-13

### Fixed

- The tests pass on Windows again: the PowerShell folder test used the short 8.3 form of the temp folder (`RUNNER~1`).

## [0.13.0] - 2026-11-13

### Added

- CI workflow running the tests on Linux, Windows and macOS with Node 20 and 22, and a release workflow that publishes a GitHub Release from the matching CHANGELOG section when a `v*` tag is pushed (`scripts/changelog-section.js`).
- The desktop prompt's folder (`in ...`) is a button: pick a folder one of the space's terminals is in, or any folder. The choice stays for that task.
- `foreman shell-hook [on|off]` (Windows): adds a marked block to your PowerShell profile so every PowerShell tells the Herdr app about `cd`, with a backup of the profile, or removes it. Only on request; `foreman setup` mentions it when the block is missing.

### Changed

- The README is shorter and starts with what herdr is, the problem foreman solves and the approval step, with release, license and CI badges and one install command (`herdr plugin install Kvmyk/herdr-foreman`). The desktop install scripts are under "Other ways to install".
- Troubleshooting, the FAQ, the Windows and PowerShell notes and the reference (subcommands, files and `config.json`, setting up by hand, token use, keeping the knowledge up to date) moved to `docs/troubleshooting.md`, `docs/faq.md`, `docs/windows.md` and `docs/reference.md`. `foreman --help` points there.
- The Media note says the demo GIF uses made-up findings and that a recording of a real run is planned.

### Fixed

- Desktop prompt on Windows: after `cd` in the terminal it was opened from, it still showed and used the old folder. Herdr learns a PowerShell's folder only through a prompt hook it adds to plain terminals, and the tab foreman opened (and any tab started with a command) had none. The foreman tab now starts as a PowerShell with that hook and gets the task in a file, not on the command line. The prompt takes the folder of the terminal's own pane first, then what focus reported, then the space's folder, never another pane's. On Windows it also reads the terminal's last `PS C:\...>` line and uses that folder when it differs. When the terminal moves while the task is typed, Start shows the new folder first. `foreman setup` installs the prompt's new `folder.js` beside `main.js`.
- Foreman's own path comparisons on Windows treat a short 8.3 path (`RUNNER~1`) and its long form as the same folder, and the tests pass on Windows CI.
- The desktop prompt shows its middle (pills, task box, switches) again; it had collapsed to nothing.
- `foreman setup` run from a task's worktree no longer points the Herdr app prompt at that worktree, which broke the prompt once the worktree was removed.

## [0.12.0] - 2026-11-12

### Added

- `foreman setup` in a terminal asks once whether you want to start foreman from the Herdr phone app, saves the answer as `"launcher"` in `config.json` (the rest of the file stays as it was) and opens the launcher for a yes; the plugin's automatic setup runs never ask.
- `foreman launcher on|off` turns the launcher on or off later; off also closes the launcher terminal foreman opened.
- The desktop prompt has a third switch, Phone launcher, that shows and changes the same setting.

### Changed

- The launcher's project list includes the repositories of the Herdr app's spaces (up to 6, the space used last first), so a repository with no run yet is there.
- The launcher terminal that `foreman launcher --ensure` opens joins the Herdr app space used last, instead of no space.

### Fixed

- A message sent to the launcher with `hc send` shows on its screen without the `<hc from="...">` tag around it; a message passed on through several terminals loses every tag.

## [0.11.0] - 2026-11-12

### Added

- foreman works with the Herdr phone app: runs of the Herdr app backend show in its Inbox and are answered in the leader's terminal; see "From your phone" in the README.
- `foreman new`, and plain `foreman` once setup has run, open the task prompt in any terminal; a pasted task, blank lines included, is one task.
- `foreman launcher` is a terminal that stays open and takes one task after another, with settings picked by number; `"launcher": true` in `config.json` keeps one open (`foreman launcher --ensure`).
- `"layout": "tabs"` gives every worker a tab of its own.
- `notifyCommand` in `config.json` runs a command of yours, for example a message through ntfy.sh, when `foreman wait` needs you or is done.
- `foreman setup` accepts a machine that has only herdr-core and says how to start a task there.

### Changed

- `layout` now defaults to `"auto"`: a tab per worker on a narrow terminal or without a desktop window, the stack otherwise; a value in `config.json` still wins.
- In the Herdr app, workers start as helpers of their leader, the leader is named `<task>-lead`, and a worker that needs you is pinned.
- Under 60 columns, `status`, `watch`, `runs`, `show`, `spawn`, `wait` and the prompt's hints print short lines instead of wide tables.
- The desktop prompt fits its content, scrolls in a low window and goes to one column under 520 px.
- When the leader stops on a folder-trust question, foreman waits and hands over the task itself instead of printing a command to copy.
- The leader answers workers' questions for you from its own terminal, one numbered question at a time, and offers to take the next task when a run ends.

### Fixed

- Trust and permission questions are still recognised when a pane is narrowed to phone width and the dialog wraps.

## [0.10.0] - 2026-11-11

### Changed

- The knowledge about agents now rests only on public leaderboards, the npm registry and models.dev, refreshed weekly with dated facts, and `foreman brief` shows them (`unproven` marks a family with no facts).

### Removed

- The weekly refresh no longer rewrites text with Gemini, so `GEMINI_API_KEY` is not used any more.

## [0.9.1] - 2026-11-11

### Fixed

- The weekly knowledge refresh adds a new model family only for models no existing family covers, with a match for just those models; aliases such as `*-latest` and variants of known families are listed for a manual look instead.
- The weekly knowledge refresh no longer fails its own tests once it has changed the date of `knowledge/agents.json`.

## [0.9.0] - 2026-11-11

### Added

- `foreman knowledge show|refresh|stale [--json]` shows where the knowledge about agents came from, its date and the stale model families; `refresh` fetches it and models.dev now instead of at most daily. `foreman knowledge validate <file>` checks a knowledge file and exits 1 when it is invalid.
- `foreman brief` names the knowledge source (`knowledgeSource`) and warns when the knowledge is older than 30 days or has stale families.

### Changed

- Foreman gets newer knowledge between releases: `knowledgeUrl` defaults to `knowledge/agents.json` on GitHub, which a weekly workflow refreshes. `"knowledgeUrl": false` turns it off.
- Knowledge from `knowledgeUrl` and `knowledge.override.json` is validated; invalid data is ignored with a warning instead of breaking `foreman brief`. Families merge by `id`, so an override of one family keeps the others, and override `rules` are added to the existing ones. A family without a usable date counts as stale, and an override file that does not parse is reported.

## [0.8.1] - 2026-11-09

### Fixed

- Space and Enter on a switch row of the Herdr desktop prompt flip it again; they flipped it twice, so nothing seemed to happen. Clicking always worked.

## [0.8.0] - 2026-11-09

### Added

- One command installs and sets up foreman for the Herdr desktop app and herdr: `irm https://raw.githubusercontent.com/Kvmyk/herdr-foreman/main/install.ps1 | iex` on Windows, `curl -fsSL https://raw.githubusercontent.com/Kvmyk/herdr-foreman/main/install.sh | sh` on macOS and Linux. It checks Node.js and git, runs `npm install -g` and `foreman setup`, and shows what is left to do.

### Changed

- The Herdr desktop prompt lists the branches at once and the ready agents from the last time foreman looked, then updates them; before, both pills waited several seconds while every agent was asked again. The herdr terminal prompt keeps the list for it too. `foreman agents --quick` leaves out the agents' versions.
- Every foreman command starts a little faster on Windows: it finds programs by listing each PATH folder once.

## [0.7.0] - 2026-11-09

### Changed

- The Herdr desktop prompt: the leader pill and the branch pill can be clicked to choose another ready agent for this task and the branch the run starts from and lands on. New start flags `foreman --leader <kind>` (overrides `config.leader` for this task) and `foreman --base <branch>`; `foreman spawn --base <branch>` creates the worktrees and the run branch from that branch and records it in the run, and `foreman land` merges into it: as before when it is the checked-out branch, otherwise in a temporary worktree of the base branch, leaving your checkout alone and refusing on a conflict.
- The terminal prompt shows the same settings line (leader, branch, auto-answer, uncommitted) and takes `/leader <kind>`, `/branch <name>`, `/auto` and `/uncommitted` on their own line before the task, with a clear message for an unknown agent or branch.
- The Herdr desktop prompt shows the foreman hat logo in its header instead of the letter f; "foreman setup" installs it as `mods/foreman/logo.svg` next to `main.js`.

### Fixed

- Two copies of foreman on one computer (the herdr plugin and `npm install -g`, or a clone) no longer take turns rewriting the Herdr desktop prompt: "foreman setup" leaves a prompt installed by a newer foreman alone, and one of the same version that differs only in the node and foreman paths. A prompt whose foreman is gone is still replaced.
- The two switch rows of the Herdr desktop prompt ("Workers answer permission questions automatically", "Include uncommitted changes") did nothing when clicked: the handler redrew with the context of the render pass, which is not valid in a click. They now use the click's own context; clicking anywhere on the row flips the switch, and Space or Enter does too when the row has the keyboard.

## [0.6.0] - 2026-11-09

### Changed

- New default pane layout `stack`: the leader keeps a full-height column of about 40% on the left and the workers are stacked one under another on the right. Up to 4 workers fit beside the leader; more (or `--new-tab`) go to a new tab, stacked as well, in two columns only past 4 workers. The old layout stays available as `"layout": "grid"` in `config.json`.
- The `stack` layout works in the Herdr desktop app too: while its window is open, workers are placed one under another right of the leader (or stacked in their new tab) with equal heights and the leader at about 40%; with the window closed, or `"layout": "grid"`, the app puts them side by side as before.

### Fixed

- Claude Code's folder-trust dialog has "No, exit" preselected, but foreman answered it (and told you to answer it) with Enter, which closed the worker. The answer is now read off the screen: foreman picks the "Yes" option for claude, codex and agy, and answers the dialog while the worker starts instead of waiting 90 seconds.
- `foreman keys <name> down enter` sent the keys so fast that Enter landed on the old option; keys are now pressed one at a time.
- A message sent with `foreman prompt` right after a worker started sometimes stayed typed in its input without being sent; foreman now presses Enter once when the text is still there.
- codex was listed as ready although its sign-in had run out (it then exits with "Your access token could not be refreshed"); the probe now treats a token that expired long ago without a refresh as signed out, and such a start failure carries the hint `run "codex login"`.
- agy workers in auto mode still asked permission for every shell command; they now start with `--dangerously-skip-permissions` instead of `--mode auto` (the README auto-mode note says so).
- A cost that includes a model without a known price (for example claude haiku) showed `~$0.00`; `show`, `runs` and the journal now say "cost unknown" then.
- `foreman runs` printed "1 workers"; it now prints "1 worker".
- `foreman runs` and `foreman show` printed "landed (landed)" or "cleaned (landed)"; the phase is printed once and the outcome only when it adds something, in plain words ("landed, cleaned up").
- `foreman journal stats` with no results now says "no results yet" on a terminal (JSON output stays `{}`).
- `foreman status` counts FILES from the same diff as LINES, so committed work no longer shows 0 files next to changed lines; TIME counts from the worker's start.
- `foreman config` showed `autoSetup true` while `FOREMAN_NO_SETUP=1` was set; it now shows the value in effect and says the environment set it.
- `foreman wait` no longer counts a `proposals.md` or `report.md` left from an earlier round: after `foreman prompt` briefs a worker again, only a report written after that brief makes the worker done.

## [0.5.0] - 2026-11-09

### Added

- Herdr app prompt (Ctrl+Shift+Y), reworked: `Enter` adds a line and `Ctrl+Enter` starts, with the hint "Ctrl+Enter start · Esc cancel"; the folder is shown cut from the left; a draft is kept when you cancel and comes back next time; your last tasks are listed for reuse; `@` offers file names of the project; the configured leader is shown; Start is dimmed while the task is empty or something is wrong.
- Herdr app prompt checks before it starts and says so inline: foreman or node moved ("run foreman setup"), no folder, or the folder is not a git repository. A toast says "Started: ..." or why it could not start.
- Two options in the Herdr app prompt, "Workers answer permission questions automatically" and "Include uncommitted changes", and the matching command line flags `--auto-answer` and `--include-uncommitted` (in front of a task). The leader no longer asks the questions you already answered.
- In the Herdr app, a worker that is stuck (a trust dialog, a question) or has stopped puts its name in its tab's title (`⚠ w2 needs you`) and brings the tab forward.
- Start failures are explained in plain words, and a leader or workers open in a new tab by themselves when there is no room in the current one; hints for trust and permission dialogs say which keys to press.
- `foreman status` and a live watch of a run; `foreman runs` and `foreman show` list and describe earlier runs; `foreman resume` and `foreman respawn` continue a run or restart a worker; `foreman diff` shows what a run or a worker changed; `foreman show` and `foreman runs` give tokens and an estimated cost per worker and run.
- `foreman --version`, `foreman config` (settings in use and file paths), `foreman <command> --help`, "did you mean" for a mistyped command, and usage help for a wrong command or option (what was expected and an example) instead of a bare error.
- New settings in `config.json` or a repository's `.foreman.json`: `worktreeSetup` (a command run in each new worktree, for example an install) and `copyFiles` (ignored files such as `.env` copied into each worktree).
- Output in color on a terminal (plain when piped or with `NO_COLOR`), with aligned tables in `agents`, `status` and `runs`.
- The herdr task prompt (Ctrl+B, then F) is redrawn: a framed header with the folder and branch, key hints, a summary of the task and the `@` files found, and progress with check marks.
- The Herdr app prompt has a new look: folder and branch pills, switches with a short description, recent tasks as chips, key caps for Ctrl+Enter and Esc, and an error banner.
- README: a Quick start with a terminal path and a desktop path at the top, the desktop section next to Install, `npm install -g` plus `foreman setup` as a normal install step, a troubleshooting table, an FAQ (cost, what is changed, what is never done, how to undo), and each prompt tip marked as herdr prompt or desktop prompt. `foreman --help` lists where to start and examples.

### Fixed

- codex failed to start because foreman passed `--no-daemon`, which current codex rejects.
- `foreman` no longer ends with an unhandled EPIPE error when its output is piped into `head` or another program that closes early.
- Many workers in one tab made panes only a few columns wide, so a dialog (for example agy's trust question) could not be read; the layout now keeps the panes wide enough or opens a new tab.

## [0.4.2] - 2026-11-09

### Fixed

- `npm install -g github:Kvmyk/herdr-foreman` no longer fails with "Cannot find module ...\bin\foreman.js". The install script made npm link the global package to a temporary clone that it then deleted. The npm install no longer runs setup, so run `foreman setup` (or `foreman`) once afterwards.

## [0.4.1] - 2026-11-08

### Removed

- The README no longer links to the demo video; the demo GIF stays.

## [0.4.0] - 2026-11-08

### Added

- `CHANGELOG.md` lists the changes in every release.

### Changed

- Claude leaders and workers started by foreman can use your own skills (`~/.claude/skills` and plugin skills); the lean start still leaves out MCP servers. Other agents already load their own skills.

### Removed

- The `media/` folder (logo, banners, videos and the scripts that make them) is no longer in the repository. The README images and the demo video now come from the `assets` branch.

## [0.3.0] - 2026-11-08

### Added

- foreman runs in the Herdr desktop app: press Ctrl+Shift+Y in a terminal of your project, type the task, and the leader opens in a new tab. `foreman setup` adds the prompt and the key to the app.
- `foreman prompt`, `foreman read` and `foreman keys` subcommands and the `--backend` option, so the leader talks to workers the same way in herdr and in the Herdr app.
- README section "Windows and PowerShell": PATH, the "running scripts is disabled" error, quoting tasks, `foreman -f task.md`, Windows paths and `EDITOR='code --wait'`.
- foreman tells you when your task editor closes at once instead of waiting for you.

### Changed

- The README banner is 1280x400 with larger text, so it reads on phones; the banner and the demo GIF scale to the page width.
- All documents in `docs/` are in English. `docs/research/2026-11-07-dobor-agentow.md` is now `2026-11-07-agent-selection.md` and `2026-11-07-tokeny.md` is now `2026-11-07-tokens.md`.

### Fixed

- Lean Claude starts keep built-in slash commands such as `/usage` working.
- The leader gets the `foreman.js` path with forward slashes, which survive bash, cmd and PowerShell.
- The "leader is waiting for an answer" hint is quoted for PowerShell on Windows.

## [0.2.0] - 2026-11-08

First public release.

### Added

- `foreman "<task>"`: a lead agent reads the repository, checks which coding agents are installed and signed in, splits the work, and runs workers side by side in herdr panes, each in its own git worktree.
- Workers first propose changes; you approve one numbered list; then they implement, and the leader collects, tests and asks before anything lands on your branch.
- Subcommands `agents`, `brief`, `spawn`, `wait`, `status`, `merge`, `land`, `cleanup`, `close-leader` and `journal`.
- Agent choice from three layers: what works right now, `knowledge/agents.json` with models.dev facts, and your own results in the journal.
- Auto-accept mode for workers (`--auto`) and a push guard on every worker worktree.
- Workers can start from a copy of your uncommitted changes (`--include-uncommitted`).
- Run branches with Conventional Commits names (`<type>/<name>`) and merge messages.
- Friendlier task input: several lines, an editor, `@file` references, `-f task.md` and stdin.
- herdr plugin with automatic setup on install, on herdr server start and on npm install; `foreman setup` checks herdr, git and agents and binds Ctrl+B, F.
- Lower token use: `foreman wait` instead of polling, lean Claude starts, effort per worker and compact JSON.
- Logo, banners, demo video, GIF and LinkedIn cut, with the scripts that make them.

[Unreleased]: https://github.com/Kvmyk/herdr-foreman/compare/v0.20.1...HEAD
[0.20.1]: https://github.com/Kvmyk/herdr-foreman/compare/v0.20.0...v0.20.1
[0.20.0]: https://github.com/Kvmyk/herdr-foreman/compare/v0.19.2...v0.20.0
[0.19.2]: https://github.com/Kvmyk/herdr-foreman/compare/v0.19.1...v0.19.2
[0.19.1]: https://github.com/Kvmyk/herdr-foreman/compare/v0.19.0...v0.19.1
[0.19.0]: https://github.com/Kvmyk/herdr-foreman/compare/v0.18.0...v0.19.0
[0.18.0]: https://github.com/Kvmyk/herdr-foreman/compare/v0.17.1...v0.18.0
[0.17.1]: https://github.com/Kvmyk/herdr-foreman/compare/v0.17.0...v0.17.1
[0.17.0]: https://github.com/Kvmyk/herdr-foreman/compare/v0.16.0...v0.17.0
[0.16.0]: https://github.com/Kvmyk/herdr-foreman/compare/v0.15.0...v0.16.0
[0.15.0]: https://github.com/Kvmyk/herdr-foreman/compare/v0.14.0...v0.15.0
[0.14.0]: https://github.com/Kvmyk/herdr-foreman/compare/v0.13.3...v0.14.0
[0.13.3]: https://github.com/Kvmyk/herdr-foreman/compare/v0.13.2...v0.13.3
[0.13.2]: https://github.com/Kvmyk/herdr-foreman/compare/v0.13.1...v0.13.2
[0.13.1]: https://github.com/Kvmyk/herdr-foreman/compare/v0.13.0...v0.13.1
[0.13.0]: https://github.com/Kvmyk/herdr-foreman/compare/v0.12.0...v0.13.0
[0.12.0]: https://github.com/Kvmyk/herdr-foreman/compare/v0.11.0...v0.12.0
[0.11.0]: https://github.com/Kvmyk/herdr-foreman/compare/v0.10.0...v0.11.0
[0.10.0]: https://github.com/Kvmyk/herdr-foreman/compare/v0.9.1...v0.10.0
[0.9.1]: https://github.com/Kvmyk/herdr-foreman/compare/v0.9.0...v0.9.1
[0.9.0]: https://github.com/Kvmyk/herdr-foreman/compare/v0.8.1...v0.9.0
[0.8.1]: https://github.com/Kvmyk/herdr-foreman/compare/v0.8.0...v0.8.1
[0.8.0]: https://github.com/Kvmyk/herdr-foreman/compare/v0.7.0...v0.8.0
[0.7.0]: https://github.com/Kvmyk/herdr-foreman/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/Kvmyk/herdr-foreman/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/Kvmyk/herdr-foreman/compare/v0.4.2...v0.5.0
[0.4.2]: https://github.com/Kvmyk/herdr-foreman/compare/v0.4.1...v0.4.2
[0.4.1]: https://github.com/Kvmyk/herdr-foreman/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/Kvmyk/herdr-foreman/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/Kvmyk/herdr-foreman/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/Kvmyk/herdr-foreman/releases/tag/v0.2.0
