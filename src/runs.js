// Task slugs, where a task's worktrees live, and the record of each run.
import { createHash } from 'node:crypto';
import path from 'node:path';
import { canonicalPath } from './pathkey.js';
import { distance } from './cli-usage.js';
import { fail } from './errors.js';

const POLISH = { ą: 'a', ć: 'c', ę: 'e', ł: 'l', ń: 'n', ó: 'o', ś: 's', ź: 'z', ż: 'z' };

export function slugify(text) {
  const ascii = text
    .toLowerCase()
    .replace(/[ąćęłńóśźż]/g, (ch) => POLISH[ch])
    .normalize('NFKD')
    .replace(/\p{M}/gu, '');
  const full = ascii.replace(/[^a-z0-9]+/g, '-').replace(/^-+/, '').replace(/-+$/, '');
  let slug = full.slice(0, 40);
  // Cut at a word boundary when the limit falls inside a word.
  if (full.length > 40 && full[40] !== '-' && slug.lastIndexOf('-') >= 10) slug = slug.slice(0, slug.lastIndexOf('-'));
  return slug.replace(/-+$/, '') || 'task';
}

export function uniqueSlug(base, exists) {
  if (!exists(base)) return base;
  let n = 2;
  while (exists(`${base}-${n}`)) n++;
  return `${base}-${n}`;
}

export function worktreeRoot({ paths, repo, task }) {
  const resolved = path.resolve(repo);
  const hash = createHash('sha1').update(canonicalPath(resolved).toLowerCase()).digest('hex').slice(0, 6);
  return path.join(paths.worktrees, `${path.basename(resolved)}-${hash}`, task);
}

export const runFile = (paths, task) => path.join(paths.runs, `${task}.json`);

export function saveRun(run, { paths, writeFile, mkdir }) {
  mkdir(paths.runs, { recursive: true });
  writeFile(runFile(paths, run.task), JSON.stringify(run, null, 2));
}

export function listRuns({ paths, readdir, readFile }) {
  let names;
  try {
    names = readdir(paths.runs);
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  return names
    .filter((n) => n.endsWith('.json'))
    .flatMap((n) => {
      try {
        return [JSON.parse(readFile(path.join(paths.runs, n)))];
      } catch {
        return [];
      }
    });
}

export function loadRun(task, { paths, readFile }) {
  try {
    return JSON.parse(readFile(runFile(paths, task)));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

// The run a mistyped --task was probably meant to be: the slug at the
// smallest edit distance (at most a third of its length), else the one that
// starts with what was typed, else null.
export function nearestRun(task, slugs) {
  const word = String(task).toLowerCase();
  let best = null;
  for (const slug of slugs) {
    const d = distance(word, slug);
    if (d <= Math.max(2, Math.floor(slug.length / 3)) && (!best || d < best.d)) best = { slug, d };
  }
  return best?.slug ?? (word.length >= 3 ? slugs.find((s) => s.startsWith(word)) ?? null : null);
}

// The run of --task, or a NO_RUN error that names the closest run and how to list them.
// Every --task command goes through this, so they all say the same.
export function needRun(task, { paths, readFile, readdir }) {
  const run = loadRun(task, { paths, readFile });
  if (run) return run;
  let slugs = [];
  try {
    slugs = (readdir?.(paths.runs) ?? []).filter((n) => n.endsWith('.json')).map((n) => n.slice(0, -5));
  } catch {
    // no runs folder yet: nothing to suggest
  }
  const near = nearestRun(task, slugs);
  const hint = near ? ` Did you mean "${near}"?` : '';
  throw fail('NO_RUN', `no foreman run named "${task}".${hint} "foreman runs" lists your runs.`);
}

export function updateApproval(run, input) {
  const state = run.approvals ?? { proposals: [], dispatches: [] };
  if (!input || typeof input !== 'object' || Array.isArray(input)
    || Object.keys(input).some((key) => !['proposals', 'decisions', 'receipts'].includes(key))
    || !Array.isArray(input.proposals ?? []) || !Array.isArray(input.decisions ?? []) || !Array.isArray(input.receipts ?? [])) {
    throw fail('USAGE', 'checkpoint needs a JSON object with proposals, decisions or receipts arrays');
  }
  const proposals = new Map(state.proposals.map((p) => [p.id, p]));
  for (const p of input.proposals ?? []) {
    if (!p || typeof p.text !== 'string' || !p.text.trim() || !run.workers.some((w) => w.name === p.worker)) {
      throw fail('USAGE', 'a proposal needs text and a worker from this run');
    }
    const id = createHash('sha256').update(JSON.stringify([p.worker, p.text])).digest('hex').slice(0, 16);
    if (!proposals.has(id)) proposals.set(id, { id, worker: p.worker, text: p.text, decision: null });
  }
  for (const d of input.decisions ?? []) {
    const p = proposals.get(d?.id);
    if (!p || !['approved', 'rejected'].includes(d.decision)) {
      throw fail('USAGE', 'a decision needs a known proposal id and approved or rejected');
    }
    proposals.set(p.id, { ...p, decision: d.decision });
  }
  const dispatches = new Map(state.dispatches.map((d) => [d.id, d]));
  for (const receipt of input.receipts ?? []) {
    const saved = dispatches.get(receipt?.id);
    if (!saved || !['submitted', 'unsubmitted'].includes(receipt.status)) {
      throw fail('USAGE', 'a receipt needs a known dispatch id and submitted or unsubmitted');
    }
    dispatches.set(saved.id, { ...saved, status: receipt.status });
  }
  return { proposals: [...proposals.values()], dispatches: [...dispatches.values()] };
}

export function startDispatch(run, { id, worker, text, proposals, at }) {
  const state = run.approvals;
  if (!text.trim() || !proposals.length || proposals.some((id) => !state?.proposals.some((p) => p.id === id && p.worker === worker && p.decision === 'approved'))) {
    throw fail('USAGE', 'dispatch requires approved proposal ids assigned to that worker');
  }
  const unresolved = state.dispatches.find((d) => d.worker === worker && d.proposals.some((id) => proposals.includes(id))
    && ['pending', 'unconfirmed'].includes(d.status));
  if (unresolved) throw fail('USAGE', 'reconcile outstanding dispatch ' + unresolved.id + ' with checkpoint before retrying');
  return { approvals: { ...state, dispatches: [...state.dispatches, { id, worker, text, proposals, at, status: 'pending' }] } };
}

export function recordPrompt(run, { id, worker, text, at, submitted }) {
  const change = { briefedAt: { ...run.briefedAt, [worker]: at } };
  if (run.workers.some((w) => w.name === worker)) {
    const first = run.briefs?.[worker]?.first;
    change.briefs = { ...run.briefs, [worker]: { first: first ?? text, last: text, submitted } };
  }
  if (id) {
    const status = submitted === true ? 'submitted' : submitted === false ? 'unsubmitted' : 'unconfirmed';
    change.approvals = { ...run.approvals, dispatches: run.approvals.dispatches.map((d) => d.id === id ? { ...d, status } : d) };
  }
  return change;
}
