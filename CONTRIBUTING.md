# Contributing

Thanks for helping. For a larger change, open an issue first.

## Setup

You need Node.js 20 or newer and git. There is nothing to build.

```
git clone https://github.com/Kvmyk/herdr-foreman
cd herdr-foreman
npm test
```

Tests use Node's built-in test runner. To try your copy as a herdr plugin, run `herdr plugin link .` (undo with `herdr plugin unlink herdr-foreman`). `npm link` gives you the `foreman` command.

## Where things are

- Commands: `foreman --help` lists what users type; `foreman help leader` lists the subcommands the lead agent uses, such as `checkpoint`, `dispatch` and `diagnose`
- `src/`: the command; `plugin/`: herdr plugin entry points; `app/foreman/`: the desktop prompt
- `leader/INSTRUCTIONS.md`: what the lead agent is told
- Adding an agent kind: a probe and its flags in `src/inventory/kinds.js`, tests, and the tables in `README.md` (Safety) and `docs/reference.md` (Supported agents)
- Adding a knowledge source: `scripts/knowledge-sources/`, with a fixture under `test/fixtures/sources/`; its licence and terms go in [DATA-SOURCES.md](DATA-SOURCES.md)

## Pull requests

- Use [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `docs:` ...).
- Add tests for changed behaviour and keep `npm test` passing.
- Note user-visible changes under `[Unreleased]` in [CHANGELOG.md](CHANGELOG.md).

Security problems: see [SECURITY.md](SECURITY.md), not a public issue.
