// Markdown summaries to paste into a pull request, an issue or a post:
// `foreman show --md` and `foreman journal stats --md`. Output goes to
// standard output only. A run summary has no path, repository name, branch,
// run name or task text unless the person asks for the task with --with-task.
import { dur } from './format.js';
import { formatTokens, costText } from './usage.js';
import { phaseText } from './history.js';

const cell = (text) => String(text ?? '').replace(/\|/g, '\|').replace(/\r?\n/g, ' ');
const seconds = (from, to) => {
  const a = Date.parse(from);
  const b = Date.parse(to);
  return Number.isFinite(a) && Number.isFinite(b) && b >= a ? Math.round((b - a) / 1000) : null;
};
const when = (s) => (s ? `${s.slice(0, 16).replace('T', ' ')} UTC` : null);

function costCell(u) {
  if (!u || !u.total) return 'unknown';
  if (u.access === 'subscription') return 'subscription';
  return u.costKnown === false || u.costUsd === null || u.costUsd === undefined ? 'unknown' : costText(u);
}

export function formatShowMd(d, { withTask = false } = {}) {
  const a = d.approvals ?? { proposed: 0, approved: 0, rejected: 0, undecided: 0 };
  const duration = seconds(d.createdAt, d.landedAt ?? d.updatedAt);
  const out = ['## foreman run summary', ''];
  if (withTask && d.text) out.push(`- Task: ${d.text.split(/\r?\n/)[0].slice(0, 200)}`);
  out.push(`- Outcome: ${phaseText(d.phase, d.outcome)}`);
  if (d.createdAt) out.push(`- Started: ${when(d.createdAt)}`);
  if (duration !== null) out.push(`- Duration: ${dur(duration)}`);
  if (a.proposed) {
    out.push(`- Proposed: ${a.proposed}, approved: ${a.approved}, rejected: ${a.rejected}${a.undecided ? `, undecided: ${a.undecided}` : ''}`);
  } else {
    out.push('- Proposed: none recorded');
  }
  const u = d.usage;
  if (u?.total) {
    const cost = u.costUsd === null || u.costUsd === undefined || u.costKnown === false ? 'unknown' : `${costText(u)} (estimate)`;
    out.push(`- Tokens: ${formatTokens(u.total)}, estimated cost: ${cost}`);
  } else {
    out.push('- Tokens and cost: not known (no agent logs were read)');
  }
  out.push('', '| Worker | Agent | Model | Time | Tokens | Est. cost |', '|---|---|---|---|---|---|');
  for (const w of d.workers) {
    const secs = seconds(w.startedAt, w.endedAt);
    out.push(`| ${[w.name, w.kind, w.model ?? 'default', secs === null ? '-' : dur(secs), w.usage?.total ? formatTokens(w.usage.total) : '-', costCell(w.usage)].map(cell).join(' | ')} |`);
  }
  out.push('', '_Costs are estimates: tokens priced at API rates, workers only. Subscription workers are not billed per token._');
  return `${out.join('\n')}\n`;
}
