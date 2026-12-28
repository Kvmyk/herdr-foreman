# FAQ

Back to the [README](../README.md).

## Do I need herdr?

Yes. foreman runs agents in [herdr](https://herdr.dev) (0.9.5 or newer) or in the Herdr desktop app; for the app you do not need the terminal version. The phone app connects to that same install, see [From your phone](../README.md#from-your-phone).

## Which agents and plans work?

Claude Code, Codex, agy, opencode, pi and Gemini CLI have a sign-in check; see [Supported agents](reference.md#supported-agents). They use whatever you signed them in with: a subscription, an API key, or for some models in opencode and pi a free or local provider. Gemini CLI needs an API key or Vertex AI. `foreman agents` shows what is ready on your machine.

## Can I use only one agent?

Yes. One signed-in agent is enough: it leads, and every worker is another session of it, possibly with different models. To keep other installed agents out, list them in `excludeKinds` in [config.json](reference.md#settings-configjson). `foreman --leader <kind>` picks the leader for one task.

## How is this different from subagents?

Subagents run inside one agent tool, and what you can see and control depends on that tool. foreman workers are separate agent programs, possibly from different vendors, each in its own pane and git worktree, and nothing lands on your branch without your OK (larger tasks are also proposed to you as a numbered list before workers implement). The price is overhead; see [Why foreman](../README.md#why-foreman).

## How is this different from Orca, stampede, horchestra or lonca?

Checked on their own pages on 2026-12-28; these projects change quickly, so look again before you choose. [Orca](https://github.com/stablyai/orca) is a standalone app (desktop, mobile, remote servers) in which one agent can also split a task between workers, and it adds a diff viewer, commits and pull requests; it does not need herdr. [stampede](https://github.com/vib-z/stampede), [horchestra](https://github.com/SimoneDaniotti/horchestra) and [lonca](https://github.com/selimdizer/lonca) are built on herdr like foreman: a lead agent plans, helpers work in their own panes, and you approve at the points that matter. stampede runs on macOS and Linux with Python, horchestra keeps a standing team with roles in a `team.toml`, and lonca ends by opening a pull request and merging it after your yes. foreman runs on Windows, macOS and Linux, picks the agent and model for each part from what is signed in, public benchmark data and your own past results, and its own commands never push or open a pull request.

## Does it cost money?

foreman itself is free. The agents it starts use your own subscriptions or API keys, and a run uses one session for the leader plus one per worker, so more workers mean more tokens. To spend less, use fewer workers (`maxWorkers` in `config.json`), ask for `--effort low` on simple parts, and read [Token use](reference.md#token-use).

## Roughly what does a run cost?

It depends mostly on how many workers run and for how long. Three runs on foreman's own repository, as `foreman runs` reported them:

| Run | Workers | Worker tokens | Estimate |
|---|---|---|---|
| `fix/knowledge-log-unmatched-dedup` | 1 | 378k | about $0.25 |
| `fix/arena-knowledge-source` | 1 | 4.4M | about $3.51 |
| `fix/prompt-submit-and-auto-answer` | 3 | 32.5M | about $10.46 |

These count **workers only** (the leader comes on top), most tokens are cheap cache reads, and the money is what the tokens would cost at API prices, not what a subscription bills. Only claude and codex logs are read. Check your own with `foreman runs` and `foreman show --task <slug>`.

## Where do the benchmark numbers come from?

Only from public sources that a maintained organisation keeps updating and a script can read without a key (leaderboard datasets, npm, models.dev); see [the research notes](research/2026-11-11-renewable-sources.md) for what was chosen and rejected. Blog posts and papers are not used, because they never change. Your own journal still outweighs all of it once a category has 5 results.

## What does it change on my computer?

Workers are given their own copies of your project (git worktrees in `~/.herdr-foreman/worktrees`, on branches `wip/<name>/<worker>`) and are told to stay there. Their work reaches your branch through `foreman land`, which the leader runs after you agree. foreman also writes `.foreman/` to the repository's `.git/info/exclude`, its own files to `~/.herdr-foreman/`, a block in herdr's `config.toml` and, for the desktop app, `mods/foreman` and one line in `keys.json` (see [what setup changes](reference.md#herdr-app-prompt-details-and-what-setup-changes)).

## What does it never do?

foreman's own commands never push and never open a pull request. That agents do not push, do not land anything without your OK and, on open-ended or audit tasks, change nothing before you approve the list are instructions to them, backed on workers by a push guard that stops accidents but is not a wall. [Safety](../README.md#safety) says what is enforced and how.

## Does my code leave the computer?

foreman does not send your code or your tasks anywhere. Your coding agents send what they read to their own providers, as they do when you use them yourself. foreman itself only downloads public data:

- model facts (price, context size) from [models.dev](https://models.dev) and the knowledge file `knowledge/agents.json` from GitHub (`knowledgeUrl`), each at most once a day, or at once with `foreman knowledge refresh`;
- the skill catalog `knowledge/skill-stacks.json` from GitHub, at most once a day when `foreman brief`, `foreman skills stack` or `foreman skills add` needs it, or at once with `foreman skills refresh` or `foreman knowledge refresh`;
- the files of a skill from its GitHub repository, at the commit the catalog pins, only when you run `foreman skills add` or accept a skill update.

`"knowledgeUrl": false` turns off the knowledge file and the skill catalog; models.dev is still read. foreman sends something only if you set it up yourself: `notifyCommand` runs your own command with the task name, the result and the names of workers that need you, for example to post a message to ntfy.sh (see [Files](reference.md#files)).

## How do I undo a run?

`foreman cleanup --all` removes leftover worktrees and panes; delete the run branch (`git branch -D <type>/<name>`) if you did not land it.

## How do I remove foreman?

1. While `foreman` still works: `foreman cleanup --all`, `foreman launcher off` if you turned the phone launcher on, and on Windows `foreman shell-hook off` if you ran `foreman shell-hook on`.
2. Plugin: `herdr plugin uninstall herdr-foreman`.
3. Installed with the script or npm: `npm uninstall -g herdr-foreman`.
4. Delete the `herdr-foreman.start` block in herdr's `config.toml`; for the desktop app delete `mods/foreman` and its line in `keys.json` ([what setup changes](reference.md#herdr-app-prompt-details-and-what-setup-changes)).
5. Optional: delete `~/.herdr-foreman/` (settings, journal, run records).

To keep foreman but stop setup from restoring its shortcuts, set `"autoSetup": false` in `~/.herdr-foreman/config.json`.
