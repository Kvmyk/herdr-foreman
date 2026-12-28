# Examples

Back to the [README](../README.md).

## First review

Open the task prompt from the [Quickstart](../README.md#quickstart) in a small Git project and paste this text.

```text
Review this project for missing tests and unclear docs. Report findings with file paths. Make no changes to project files.
```

The lead agent shows which parts the workers will review. If they find improvements, expect a numbered list with file paths and suggested fixes. Reply `none` to decline the fixes and finish the review.

The plans below are illustrations. The lead picks the parts, agents, and models based on your repository and the agents you have installed.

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

Because the cause is not known yet, the list holds likely causes and proposed fixes, and nothing is implemented before you approve items.

## Docs pass

```
foreman "make the README and docs match what the code does now"
```

| Worker | Part | Kind of agent |
|---|---|---|
| `docs1` | README and getting started | medium effort |
| `docs2` | reference pages against the code | medium effort |

This one is open-ended, so you approve a list first. Then each worker edits and commits in its own worktree. The leader collects the commits, checks them and asks before `foreman land`. Look first with `foreman diff --task <slug>`.

## A concrete change

```
foreman "add a --json flag to the export command, with tests"
```

A concrete task that fits one or two parts gets no proposal list: the workers implement it straight away and you approve once, before anything lands. For a trivial change, asking a single agent is still the cheaper choice.
