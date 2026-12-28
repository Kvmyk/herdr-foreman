# Contributing

Thanks for helping. For a larger change, open an issue first.

## Setup

To run the tests, you need Node.js 20 or newer, npm, and Git.

```
git clone https://github.com/Kvmyk/herdr-foreman
cd herdr-foreman
npm test
```

The tests use Node's built-in runner and create throwaway Git repositories in the system temp directory. They run without Herdr or a coding agent.

For a manual run, follow the [Quickstart](README.md#quickstart) for the Herdr and agent requirements. To try this checkout in the Herdr terminal, run `herdr plugin link .` from the checkout. Use `herdr plugin unlink herdr-foreman` to remove the link. To use the `foreman` command from this checkout, run `npm link`.

For a first documentation contribution, try an [example task](docs/examples.md#first-review) and clarify any step that was hard to follow.

## Where things are

- Commands: `foreman --help` lists what users type; `foreman help leader` lists the subcommands the lead agent uses, such as `checkpoint`, `dispatch` and `diagnose`
- `src/`: the command; `plugin/`: herdr plugin entry points; `app/foreman/`: the desktop prompt
- `leader/INSTRUCTIONS.md`: what the lead agent is told
- For a new agent kind, add a probe and its flags in `src/inventory/kinds.js`, add tests, and update the [supported agents](docs/reference.md#supported-agents) and [auto-mode flags](docs/reference.md#agent-permissions-in-auto-mode).
- Adding a knowledge source: `scripts/knowledge-sources/`, with a fixture under `test/fixtures/sources/`; its licence and terms go in [DATA-SOURCES.md](DATA-SOURCES.md)

## Pull requests

- Use [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `docs:` ...).
- Add tests for changed behaviour and keep `npm test` passing.
- Note user-visible changes under `[Unreleased]` in [CHANGELOG.md](CHANGELOG.md).

Security problems: see [SECURITY.md](SECURITY.md), not a public issue.
