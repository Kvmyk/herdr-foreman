---
name: Bug report
about: Something does not work
labels: bug
---

**What happened, and what did you expect?**

**Steps to reproduce**

**How did you install foreman?** Herdr plugin, install script, npm, or a local copy.

**Where did it happen?** Herdr terminal, desktop app, or phone. Include the versions of foreman, Herdr, Node.js, your operating system, and the agents involved. If you have the command, use `foreman --version` for the foreman version.

**Setup output**

Run `foreman setup`. If you installed only the Herdr plugin, open the setup panel with `herdr plugin pane open --plugin herdr-foreman --entrypoint setup`.

```
```

**Worker screen, if relevant** (`foreman read --task <slug> <name>`)

Remove tokens, private paths, and private code from both the setup output and the worker screen before posting.

Report security problems privately. [GitHub security advisory](https://github.com/Kvmyk/herdr-foreman/security/advisories/new)
