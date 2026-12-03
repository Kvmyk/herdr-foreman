# Examples

Back to the [README](../README.md).

Tasks to copy. The plans below are illustrations: the leader picks the parts, agents and models from your repository and what you have installed.

## Security review

```
foreman "check the payment module for security holes and propose fixes"
```

| Worker | Part | Kind of agent |
|---|---|---|
| `sec1` | authentication and authorization | a strong reasoning model, high effort |
| `sec2` | input handling and injection | another vendor if you have one, high effort |
| `dep1` | dependencies and secrets in the repository | a cheaper model, low effort |

You get one list such as `1. [high] api/auth.ts: token never expires -> add exp and check it`, and choose what to fix.

## Bug hunt

```
foreman "users report that exports are sometimes empty; find the cause, look at @src/export.js"
```

| Worker | Part | Kind of agent |
|---|---|---|
| `bug1` | follow the export path and its error handling | strong model, high effort |
| `test1` | write down which cases the tests miss and how to reproduce | medium effort |

The list holds likely causes and proposed fixes. Nothing is implemented before you approve items.

## Docs pass

```
foreman "make the README and docs match what the code does now"
```

| Worker | Part | Kind of agent |
|---|---|---|
| `docs1` | README and getting started | medium effort |
| `docs2` | reference pages against the code | medium effort |

After you approve, each worker edits and commits in its own worktree. The leader collects the commits, checks them and asks before `foreman land`. Look first with `foreman diff --task <slug>`.

For a change small enough to describe in one sentence, asking a single agent is usually the better choice.
