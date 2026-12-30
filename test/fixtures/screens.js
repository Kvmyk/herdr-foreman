// Agent screens captured in the Herdr app on Windows (2026-11-19), with the
// left margin trimmed; shared by the classification and prompt tests.

// opencode 1.18.23 after it updated itself in the background: a modal over the
// input takes every key (a prompt sent then is lost), and closing it ends opencode.
export const OPENCODE_UPDATE_MODAL = [
  '         Update Complete                                      esc',
  '         Successfully updated to OpenCode v1.19.6. Please',
  '         restart the application.',
  '                                                            ok',
  '                                                   ▄',
  '                  █▀▀█ █▀▀█ █▀▀█ █▀▀▄ █▀▀▀ █▀▀█ █▀▀█ █▀▀█',
  '                  █  █ █  █ █▀▀▀ █  █ █    █  █ █  █ █▀▀▀',
  '                  ▀▀▀▀ █▀▀▀ ▀▀▀▀ ▀▀▀▀ ▀▀▀▀ ▀▀▀▀ ▀▀▀▀ ▀▀▀▀',
  '┃',
  '┃  Ask anything... "Fix a TODO in the codebase"',
  '┃',
  '┃  Build auto · DeepSeek V4.1 Flash Free OpenCode',
  '╹▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀',
  'tab agents  ctrl+p commands',
  '~\\.herdr-foreman\\worktrees\\herdr-foreman-866ae5\\verify-autosubmit\\v2:wip/verify-autosubmit/v2       1.18.23',
].join('\n');

// The same opencode ready for a prompt: its input with the placeholder.
export const OPENCODE_READY = OPENCODE_UPDATE_MODAL.split('\n').slice(4).join('\n');

// agy 1.5 at its first start in auto mode (as reported from the live run).
export const AGY_AUTO_NOTICE = [
  '  Antigravity CLI 1.5.12',
  '  Gemini 3.8 Flash (Low)',
  '────────────────────────────────────────────',
  '  Auto is now the default agent mode',
  '  Press Shift+Tab to switch agent modes, or change Agent Mode in /config.',
  '  esc to dismiss',
  '────────────────────────────────────────────',
  '>',
  '? for shortcuts                         auto · Gemini 3.8 Flash · low',
].join('\n');

// How `hc read --lines 0` returns opencode's screen (1.19.6, a pane 197 columns
// wide): opencode paints every row to the last column, and hc's plain screen
// read gives the rows run together in one line, without a newline (live: 9630
// characters, 0 newlines). Read with one line of history ("stitched"), hc gives
// the rows: OPENCODE_READY.
export const OPENCODE_COLS = 197;
export const OPENCODE_READY_RUN_TOGETHER = OPENCODE_READY.split('\n')
  .map((row) => `${' '.repeat(63)}${row}`.slice(0, OPENCODE_COLS).padEnd(OPENCODE_COLS))
  .join('')
  .trimEnd();

// agy 1.6.6 ready and idle in auto mode (reported blocked/permission briefly at start).
export const AGY_READY = [
  '      ▄▀▀▄',
  '     ▀▀▀▀▀▀',
  '    ▀▀▀▀▀▀▀▀',
  '   ▄▀▀    ▀▀▄',
  '  ▄▀▀      ▀▀▄',
  '',
  '  Antigravity CLI 1.6.6',
  '  user@example.com (Antigravity Starte',
  '  Gemini Helium (High)',
  '  ~/.herdr-foreman/worktrees/herdr-for',
  '',
  '──────────────────────────────────────',
  '> Auto mode: edits & safe commands...',
  '──────────────────────────────────────',
  '? for shortcuts',
].join('\n');

// opencode 1.19.6 ready in a narrow pane (~38 columns), hc reports no status.
export const OPENCODE_READY_NARROW = [
  '                                 ▄',
  '█▀▀█ █▀▀█ █▀▀█ █▀▀▄ █▀▀▀ █▀▀█ █▀▀█ █▀▀',
  '█  █ █  █ █▀▀▀ █  █ █    █  █ █  █ █▀▀',
  '▀▀▀▀ █▀▀▀ ▀▀▀▀ ▀  ▀ ▀▀▀▀ ▀▀▀▀ ▀▀▀▀ ▀▀▀',
  '  /update to upgrade to OpenCode 2.0',
  '',
  '  ┃',
  '  ┃  Ask anything… "Fix broken',
  '  ┃  tests"',
  '  ┃',
  '  ┃  Buiauto·DeepSeek V4.1 Flash  O',
  '  ┃  ld      1214 Free            p',
  '  ┃                               e',
  '  ╹▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀',
  '         tab agents  ctrl+p commands',
  '',
  '  ~\\.herdr-foreman\\           1.19.6',
  '  worktrees\\herdr-foreman-',
  '  866ae5\\my-task\\oc1:wip/agent-',
  '  probes-and-start/oc1',
].join('\n');

// opencode 1.19.6 working in the same narrow pane ("esc interrupt" wrapped into a column).
export const OPENCODE_WORKING_NARROW = [
  '     + Thought: 186ms',
  '     → Read src\\herdr.js',
  '     → Read src\\herdr-app.js',
  '     → Read test\\fixtures\\screens.',
  '       js',
  '     ▣  Build · DeepSeek V4.1 Flash',
  '     1214 Free',
  '  ┃  Buiauto·DeepSeek V4.1 Flash  O',
  '  ┃  ld      1214 Free            p',
  '  ┃                               e',
  '  ╹▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀',
  '   ⬝⬝⬝⬝⬝⬝⬝⬝  esc  18.0K ( ctrl+p',
  '             inter        commands',
  '             rupt',
].join('\n');
