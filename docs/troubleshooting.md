# Troubleshooting

Back to the [README](../README.md).

Type this in a terminal; it checks herdr, git and your coding agents, fixes what it can and tells you in plain words what is left to do:

```
foreman setup
```

(Without the `foreman` command: `herdr plugin pane open --plugin herdr-foreman --entrypoint setup`.)

| What you see | What to do |
|---|---|
| herdr: the shortcut does nothing | If `Ctrl+B, then F` was already taken, foreman picked `Ctrl+B, then Shift+F` (or `Alt+F`); `foreman setup` shows which one. |
| Desktop app: `Ctrl+Shift+Y` does nothing | Open the app once, then run `foreman setup`. It binds the first free key of `ctrl-shift-y`, `ctrl-alt-shift-f`, `ctrl-shift-f10` and prints which. A `mods/foreman` that is not foreman's, or a `main.js` you edited, is left alone. |
| Desktop prompt: "foreman is not set up" or "moved or was removed" | Run `foreman setup`; it rewrites the prompt with the right paths. |
| Desktop prompt (Windows): after `cd` it still shows the old folder | PowerShell tabs started with a command do not tell the app about `cd`. Run `foreman setup` to get the current prompt, which follows the terminal's last `PS C:\...>` line; click the folder in the prompt to choose another one; `foreman shell-hook on` fixes it in every PowerShell. See [Windows and PowerShell](windows.md#the-desktop-prompt-shows-an-old-folder-after-cd). |
| "This folder is not one" / "has no saved version yet" | Run `git init`, then `git add -A` and `git commit -m "first version"`. |
| Phone: nothing shows in the Inbox | The run was probably started in the Herdr terminal app. Start it with `foreman new` or the launcher; the app backend is the one the phone sees. |
| An agent is not signed in | `foreman setup` or `foreman agents` shows the exact line to type to sign in. |
| "did not report ready within ...s; it may be asking whether to trust the folder" | The worker is waiting for you. See what it asks with `foreman read --task <slug> <name>`, then answer in its pane or tab (in the app its title starts with `⚠`) or with `foreman keys --task <slug> <name> down enter`. Raise `startTimeoutMs` in `config.json` if the agent is only slow. |
| A worker exits right after starting, or an agent crashes | `foreman read --task <slug> <name>` shows its last screen. Update that agent, or leave it out with `"excludeKinds": ["<kind>"]` in `config.json`; the leader then picks others. |
| `Unrecognized flag: --model in command opencode` | opencode 2.x has no `--model`. For a worker, update foreman, which passes the model another way; for the lead, take `--model` out of `leaderArgs` in `config.json` and choose the model in your opencode config. See [opencode 1.x and 2.x](reference.md#opencode-1x-and-2x). |
| An opencode worker runs with another model than the one chosen | Look at the warnings of the spawn: opencode 2.x may not offer that model now (`opencode models` lists them), or foreman could not pass it. |
| agy stops because of `--effort` | agy rejects an `--effort` that differs from the effort in the model id. Choose the model with the effort you want and leave `--effort` out. |
| Checking the agents takes long | The first check can take up to 45 seconds. After that foreman uses the last result, up to 24 hours old, for an agent that answers slowly; `foreman agents` shows the list. |
| With many workers the panes are only a few columns wide | Lower `maxWorkers` in `config.json` (3 or 4 fits most screens), or give foreman a larger window. |
| Runs left behind after a crash or a closed window | `foreman cleanup` lists them, `foreman cleanup --all` removes their worktrees and panes. |
| To undo the herdr shortcut | foreman saved your previous herdr settings as `config.toml.foreman-backup`, and the app's keys as `keys.json.foreman-backup`. |
| To undo `foreman shell-hook on` | `foreman shell-hook off` removes its lines from your PowerShell profile; the profile before them is saved as `profile.ps1.foreman-backup`. |
