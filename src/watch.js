// `foreman watch --task <slug>`: the status table, refreshed until every worker
// is finished or you press Ctrl+C.
import { statusSeq } from './status.js';
import { dur } from './format.js';

// Done: no agent is working and every worker wrote its report (or is gone).
export const allSettled = (list) => list.length > 0 && list.every((s) => s.missing || s.state === 'gone' || ((s.report || s.proposals) && s.state !== 'working'));

// How many of the workers are through, for the status line of the Herdr clients.
const settledCount = (list) => list.filter((s) => allSettled([s])).length;

const hhmm = (ms) => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

// "fix-login · 2 of 3 finished · 4m12s · updated 21:58": the run's age is its
// oldest worker's, or how long this watch has run when no worker says.
export function watchHeader(list, { task = null, elapsedS = 0, now = Date.now() } = {}) {
  const ages = list.map((s) => s.ageS).filter((s) => Number.isFinite(s));
  const age = ages.length ? Math.max(...ages) : elapsedS;
  return [task ?? 'workers', `${settledCount(list)} of ${list.length} finished`, dur(age), `updated ${hhmm(now)}`].join(' · ');
}

export async function runWatch({ status, render, stdout, sleep, intervalS = 5, tty = false, maxRounds = Infinity, env = process.env, task = null, now = Date.now }) {
  // In a Herdr app terminal (HC_TERMINAL_ID) the watch reports what it sees
  // through OSC 7501, like the launcher: working while workers run, done when
  // all of them have finished, so the terminal shows up as done on every client.
  const report = (state, msg = '', progress = null) => {
    if (tty && env.HC_TERMINAL_ID) stdout.write(statusSeq({ state, msg, progress }));
  };
  const what = task ? `Watching ${task}` : 'Watching the workers';
  const started = now();
  report('working', what);
  for (let round = 1; round <= maxRounds; round++) {
    const list = await status();
    if (tty) stdout.write('\x1b[2J\x1b[H');
    const at = now();
    stdout.write(`${watchHeader(list, { task, elapsedS: Math.round((at - started) / 1000), now: at })}\n\n${render(list)}\n`);
    if (allSettled(list)) {
      // A bell in a terminal, so a watch in another window is noticed.
      const next = task ? `; the leader reviews them now (foreman show --task ${task} has the reports)` : '';
      stdout.write(`\nevery worker has finished (${list.length} of ${list.length})${next}\n${tty ? '\x07' : ''}`);
      report('done', task ? `Every worker of ${task} has finished` : 'Every worker has finished');
      return 0;
    }
    if (list.length) report('working', `${what}: ${settledCount(list)} of ${list.length} finished`, (100 * settledCount(list)) / list.length);
    stdout.write(`refreshing every ${intervalS}s; press Ctrl+C to stop\n`);
    await sleep(intervalS * 1000);
  }
  return 0;
}
