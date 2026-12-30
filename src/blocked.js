// Tell what a blocked agent screen is asking, and the exact foreman command
// that answers it.

const KINDS = [
  { type: 'trust', re: /trust (the files in |the contents of |this |the )?(this )?(folder|workspace|directory|project)|do you trust|I trust this/i, label: 'asks to trust this folder' },
  // opencode updates itself in the background, then opens a modal that takes every key until
  // it is closed, and closing it ends opencode: it has to be started again.
  { type: 'restart', re: /please restart the application|restart (?:the app|opencode) to (?:use|finish|apply)/i, label: 'updated itself and must be restarted' },
  // An information notice (agy: "Auto is now the default agent mode ... esc to dismiss"): no question.
  { type: 'notice', re: /esc to dismiss|press esc to (?:dismiss|close)/i, label: 'shows a notice' },
  { type: 'login', re: /sign in|log ?in|authenticat|api key|not logged in/i, label: 'needs you to sign in' },
  { type: 'update', re: /update available|new version|upgrade to|press .* to update/i, label: 'offers an update' },
  { type: 'permission', re: /\(y\/n\)|\[y\/n\]|do you want to|allow .*\?|approve|permission/i, label: 'asks for permission' },
];

// Which option of a folder-trust dialog is highlighted differs per agent (claude
// preselects No, agy and codex Yes), so the answer is read off the screen.
const OPTION = /^\s*([❯>›])?\s*(?:(\d+)[.)]\s*)?(yes|no)\b/i;
const KEYS = { update: ['esc'], permission: ['enter'], notice: ['esc'] };
// Types read from the screen without a question shape (trust has its own words, the others say what they are).
const UNSHAPED = new Set(['trust', 'restart', 'notice']);

// The keys that choose "yes" in a trust dialog; null when the screen does not
// show which option is highlighted. Never presses enter on a highlighted "no".
export function trustKeys(screen) {
  const options = String(screen ?? '').split(/\r?\n/).map((l) => OPTION.exec(l)).filter(Boolean)
    .map((m) => ({ marked: Boolean(m[1]), number: m[2] ?? null, yes: m[3].toLowerCase() === 'yes' }));
  const yes = options.findIndex((o) => o.yes);
  const at = options.findIndex((o) => o.marked);
  if (yes < 0 || at < 0) return null;
  if (options[yes].number) return [options[yes].number];
  if (at === yes) return ['enter'];
  return [...Array(Math.abs(yes - at)).fill(yes > at ? 'down' : 'up'), 'enter'];
}

// Lines an agent shows while it is not asking anything: claude's update banner
// and permission-mode footer, codex's slash-command tips. Their words
// ("permissions", "update available") are not a question.
const NOISE = [
  /update available!?\s*run:/i,
  /^\s*\/update\s+to\s+upgrade\b/i,
  /^\s*>\s*Auto mode: edits & safe commands/i,
  /\b(?:bypass permissions|auto mode|accept edits|plan mode) on\b/i,
  /shift\+tab to cycle/i,
  /^\s*\/\w+\s+[-–—]\s/,
  /\?\s*for shortcuts/i,
];
// What a question looks like at the bottom of the screen: (y/n), or at least
// two options, one per line, numbered or behind a selection marker.
const YES_NO = /\(y\/n\)|\[y\/n\]/i;
const OPTION_LINE = /^\s*(?:[❯>›●]\s*)?(?:\d+[.)]\s+\S|(?:yes|no|allow|deny|skip|cancel|always)\b)/i;
const SHAPE_LINES = 12;
// Said outright, a sign-in is needed even without options (an agent that stopped at its login).
const LOGIN_SAID = /not (?:logged|signed) in|please (?:log|sign) ?in|log ?in to continue|sign ?in to continue|sign-in expired/i;
// hc's Status.kind of a blocked program, and the type foreman gives it.
const STATUS_KINDS = { permission: 'permission', question: 'permission', auth: 'login' };

function dialogShape(lines) {
  const bottom = lines.slice(-SHAPE_LINES);
  return YES_NO.test(bottom.join('\n')) || bottom.filter((l) => OPTION_LINE.test(l)).length >= 2;
}

// blockedKind: the kind hc reported with a blocked status (Status.kind), which
// says what is asked without reading the screen.
export function classifyScreen(kind, screen, { blockedKind = null } = {}) {
  const text = String(screen ?? '');
  const lines = text.split(/\r?\n/).filter((l) => !NOISE.some((re) => re.test(l)));
  // A narrow pane wraps a sentence over several lines: match on the joined
  // text, but read the options line by line (trustKeys) from the original.
  const flat = lines.join('\n').replace(/\s+/g, ' ');
  // Permission, update and login need a question on screen: a word in a
  // footer, a banner or a tip is not one.
  const shaped = dialogShape(lines);
  // A notice with options under it is a question after all.
  let hit = KINDS.find((k) => k.re.test(flat) && (k.type === 'notice' ? !shaped : UNSHAPED.has(k.type) || shaped || (k.type === 'login' && LOGIN_SAID.test(flat)))) ?? null;
  // hc said what the program asks: that wins, except where the screen says more (a trust dialog,
  // whose answer is read off the screen; a notice, which agy reports as a permission question).
  if (STATUS_KINDS[blockedKind] && !UNSHAPED.has(hit?.type)) hit = KINDS.find((k) => k.type === STATUS_KINDS[blockedKind]);
  if (!hit) return null;
  const keys = hit.type === 'trust' ? trustKeys(text) : KEYS[hit.type] ?? null;
  return {
    type: hit.type,
    label: `${kind} ${hit.label}`,
    keys,
    // Foreman may answer a trust dialog itself in its own worktrees, and close a notice.
    safeToAnswer: (hit.type === 'trust' || hit.type === 'notice') && Boolean(keys),
  };
}

export function keysCommand({ foremanCmd = 'foreman', task, name, keys }) {
  return `${foremanCmd} keys --task ${task} ${name} ${keys.join(' ')}`;
}

// One sentence for a person or a leader: what it asks and what to run.
export function describeBlocked({ kind, screen, task, name, foremanCmd, blockedKind = null }) {
  const c = classifyScreen(kind, screen, { blockedKind });
  if (!c) return null;
  if (c.type === 'login') return `${c.label}; sign in with ${kind} in a terminal, then run foreman spawn again`;
  if (c.type === 'restart') return `${c.label}; close it and run foreman spawn again`;
  const how = c.keys ? `; answer it with: ${keysCommand({ foremanCmd, task, name, keys: c.keys })}` : '';
  return `${c.label}${how}`;
}
