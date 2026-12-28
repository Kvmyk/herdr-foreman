// `foreman demo`: a scripted run in the terminal, about 30 seconds long. It is
// a simulation: it starts no agent, needs no herdr, git repository or network,
// and writes nothing but its own output. Everything it shows is made up.
import { createUi, isNarrow, wrap, visibleLength } from './ui.js';

const TASK = 'add a rate limit to /login and check the auth code for holes';
const INSTALL = 'herdr plugin install Kvmyk/herdr-foreman';
const INSTALL_NPM = 'npm install -g github:Kvmyk/herdr-foreman';

const WORKERS = [
  { name: 'sec1', agent: 'claude:opus', effort: 'high', part: 'auth and sessions' },
  { name: 'sec2', agent: 'codex', effort: 'high', part: 'input handling, a second opinion' },
  { name: 'dep1', agent: 'opencode', effort: 'low', part: 'dependencies and secrets' },
];

const PROPOSALS = [
  ['high', 'api/auth.ts', 'token never expires', 'add exp and check it', 'sec1'],
  ['high', 'api/login.ts', 'no rate limit', 'allow 5 tries a minute per address', 'sec1'],
  ['medium', 'api/search.ts', 'query built from user input', 'use a parameter', 'sec2'],
  ['low', 'jobs/sync.ts', 'errors are swallowed', 'log and rethrow', 'dep1'],
];

const ANSWER = '1 2 yes, 3 and 4 no';

// The script as steps: text to print, how long to stay on it, and whether a
// person "types" it. Built for the width and colors of this terminal.
export function demoSteps(ui) {
  const narrow = isNarrow(ui);
  const width = narrow ? ui.columns : Infinity;
  const steps = [];
  const say = (text = '', pause = 0, extra = {}) => {
    const lines = Number.isFinite(width) && visibleLength(text) > width ? wrap(text, width, '    ') : [text];
    lines.forEach((line, i) => steps.push({ text: line, pause: i === lines.length - 1 ? pause : 0, ...(i === 0 ? extra : {}) }));
  };
  const tag = { high: ui.red, medium: ui.yellow, low: ui.dim };

  say(`${ui.bold('foreman demo')} ${ui.dim('·')} ${ui.yellow('simulation')}`, 500);
  say(ui.dim('Nothing here is real: no agent runs, nothing is written, it costs nothing.'));
  say(ui.dim('About 30 seconds.'), 1200);
  say();
  say(`${ui.green('$')} foreman "${TASK}"`, 1400, { type: true });
  say();

  say(ui.bold('Brief'), 500);
  say(`  ${'claude'.padEnd(10)}ready, 3 models`, 350);
  say(`  ${'codex'.padEnd(10)}ready, 2 models`, 350);
  say(`  ${'opencode'.padEnd(10)}ready, 4 models`, 1100);
  say();

  say(ui.bold('Plan'), 600);
  for (const w of WORKERS) {
    if (narrow) {
      say(`  ${ui.cyan(w.name)} ${w.agent} ${w.effort}`, 0);
      say(`      ${w.part}`, 700);
    } else {
      say(`  ${ui.cyan(w.name)}  ${w.agent.padEnd(13)}${w.effort.padEnd(6)}${w.part}`, 800);
    }
  }
  say(ui.dim('  Each worker gets its own git worktree and pane.'), 1200);
  say();

  say(ui.bold('Workers'), 500);
  for (const w of WORKERS) say(`  ${ui.cyan(w.name)}  wip/login/${w.name}  ${ui.green('ready')}`, 450);
  say(ui.dim('  They only read and propose; your code is not touched.'), 900);
  for (const w of WORKERS) say(`  ${ui.cyan(w.name)}  ${ui.green('done')}  report written`, 900);
  say();

  say(ui.bold('Proposals'), 700);
  PROPOSALS.forEach(([level, file, problem, fix, who], i) => {
    say(`${i + 1}. [${tag[level](level)}] ${file}: ${problem} -> ${fix}  (${who})`, 1000);
  });
  say();
  say('Which items should be done? For example "1 and 3 yes, 2 no".', 1400);
  say(`${ui.green('>')} ${ANSWER}`, 1500, { type: true });
  say();

  say(ui.bold('Implementing 1 and 2'), 700);
  say(`  ${ui.cyan('sec1')}  2 commits, ${ui.green('+41')} ${ui.red('-6')}, tests pass`, 1200);
  say(`  merged into feat/login-rate-limit (a separate worktree)`, 1000);
  say(`  review: ${ui.green('ok')}`, 1200);
  say();

  say(`Merge ${ui.bold('feat/login-rate-limit')} into your branch? ${ui.dim('Nothing has landed yet.')}`, 1500);
  say(`${ui.green('>')} yes`, 1200, { type: true });
  say(`  ${ui.green('merged')}. Worktrees removed, results saved to your journal.`, 1200);
  say();

  say(`${ui.yellow('simulation')} ${ui.dim('· that was all made up. foreman never pushes and')}`);
  say(ui.dim('opens no pull request; the real run waits for your OK.'), 600);
  say();
  say(ui.bold('Try it for real:'));
  say(`  1. install herdr from https://herdr.dev`);
  say(`  2. ${ui.cyan(INSTALL)}`);
  say(ui.dim(`     or: ${INSTALL_NPM}, then foreman setup`));
  say(`  3. in a git project, start with a task that only reads:`);
  say(`     Review this project for bugs. Only report proposals.`);
  say(ui.dim(`     In herdr press Ctrl+B, then F, and paste it. With the foreman`));
  say(ui.dim(`     command: foreman "<that task>"`), 0);
  return steps;
}

// Plays the demo on stdout. Delays only on a terminal and without --fast.
// Returns the exit code: 0, or 130 after Ctrl+C.
export async function runDemo({ stdout, env = {}, fast = false, sleep, signals = process, columns }) {
  const ui = createUi({ env, stream: stdout });
  if (columns !== undefined) Object.defineProperty(ui, 'columns', { value: columns });
  const slow = Boolean(stdout.isTTY) && !fast && typeof sleep === 'function';
  let stopped = false;
  let wake = () => {};
  const interrupted = new Promise((resolve) => { wake = resolve; });
  const onSigint = () => { stopped = true; wake(); };
  signals.once('SIGINT', onSigint);
  const wait = (ms) => (slow && ms > 0 ? Promise.race([sleep(ms), interrupted]) : Promise.resolve());
  try {
    for (const step of demoSteps(ui)) {
      if (stopped) break;
      if (step.type && slow) {
        // A person typing: the text up to its last word, one character at a time.
        const prefix = /^(?:\x1b\[[0-9;]*m)?[$>](?:\x1b\[[0-9;]*m)? /.exec(step.text)[0];
        stdout.write(prefix);
        for (const ch of step.text.slice(prefix.length)) {
          if (stopped) break;
          stdout.write(ch);
          await wait(35);
        }
        if (!stopped) stdout.write('\n');
      } else {
        stdout.write(`${step.text}\n`);
      }
      await wait(step.pause);
    }
    if (stopped) {
      stdout.write(`\n${ui.yellow('simulation')} stopped. Nothing was run and nothing was written.\n`);
      return 130;
    }
    return 0;
  } finally {
    signals.removeListener('SIGINT', onSigint);
  }
}
