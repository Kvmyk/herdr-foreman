// What the task prompt (src/ask.js) shows: header, key hints,
// input marker, confirmation summary and progress steps. Pure text; colors
// come from ui.js, so NO_COLOR is respected.
import path from 'node:path';
import { EXAMPLE, parseMentions } from './task.js';
import { visibleLength } from './ui.js';

const INDENT = '  ';

export function fit(text, width) {
  const s = String(text);
  return s.length <= width ? s : `${s.slice(0, Math.max(0, width - 1))}…`;
}

// "─ foreman · new task ───────" with the folder and branch under it.
export function header(ui, { cwd, branch = null, columns = 80 }) {
  const width = Math.max(24, Math.min(columns - 4, 72));
  const title = ` foreman · new task `;
  const rule = '─'.repeat(Math.max(2, width - title.length - 2));
  const where = `${path.basename(cwd) || cwd}${branch ? `  ⎇ ${branch}` : ''}`;
  return [
    '',
    `${INDENT}${ui.dim('──')}${ui.bold(ui.cyan(title))}${ui.dim(rule)}`,
    `${INDENT}${ui.dim(fit(`${where}`, width))}`,
    `${INDENT}${ui.dim(fit(cwd, width))}`,
    '',
  ].join('\n');
}

// "leader claude · branch ⎇ main · auto-answer off · uncommitted off": what the task will start with.
export function settingsLine(ui, settings, { branch = null, columns = 80 } = {}) {
  const on = (v) => (v ? ui.green('on') : ui.dim('off'));
  const base = settings.base ?? branch;
  const parts = [
    `${ui.dim('leader')} ${ui.bold(settings.leader)}`,
    `${ui.dim('branch')} ${ui.bold(base ? `⎇ ${base}` : 'current')}`,
    `${ui.dim('auto-answer')} ${on(settings.auto)}`,
    `${ui.dim('uncommitted')} ${on(settings.uncommitted)}`,
  ];
  const line = parts.join(ui.dim(' · '));
  return visibleLength(line) + INDENT.length <= columns ? `${INDENT}${line}` : parts.map((p) => `${INDENT}${p}`).join('\n');
}

const key = (ui, k, text) => `${INDENT}${ui.cyan(k.padEnd(18))}${ui.dim(text)}`;

// Below this width (a phone, a narrow pane) the hints are a few short lines.
export const NARROW = 60;

// editor: false leaves out the "e" hint, for an editor that would open a
// window on the computer instead of in this terminal.
export function hints(ui, columns = 80, { editor = true } = {}) {
  if (columns < NARROW) {
    return [
      'Paste or type the task.',
      'Enter on an empty line starts it;',
      'a pasted task starts with one Enter.',
      '@file points at a file.',
      'First, each on its own line:',
      '/leader <kind>  /branch <name>',
      '/auto  /uncommitted  /skills',
      'An empty first line cancels.',
      '',
    ].map((l) => (l ? `${INDENT}${ui.dim(fit(l, columns - 2))}` : l)).join('\n');
  }
  return [
    `${INDENT}${ui.dim(fit('Describe what you want done, in your own words.', columns - 4))}`,
    `${INDENT}${ui.dim(fit(`e.g. ${EXAMPLE}`, columns - 4))}`,
    '',
    key(ui, 'Enter ×2', 'an empty line starts the task'),
    key(ui, 'Paste, Enter', 'a pasted task starts with one Enter'),
    key(ui, 'Ctrl+D', 'start right away'),
    ...(editor ? [key(ui, 'e + Enter', 'write it in an editor instead')] : []),
    key(ui, '@file', 'point at files; links work too'),
    key(ui, '/name, Tab', 'use a skill or agent command; Tab completes it'),
    key(ui, 'Empty first line', 'cancel'),
    '',
    `${INDENT}${ui.dim('Change before you type the task, each on its own line:')}`,
    key(ui, '/leader <kind>', 'which agent leads this task'),
    key(ui, '/branch <name>', 'start from this branch, and land on it'),
    key(ui, '/auto', 'workers answer permission questions (on/off)'),
    key(ui, '/uncommitted', 'workers get your uncommitted changes (on/off)'),
    key(ui, '/skills', 'list the skills and commands you can use'),
    '',
  ].join('\n');
}

export const marker = (ui) => `${INDENT}${ui.cyan(ui.bold('❯'))} `;

// What /skills prints in the prompt: one line per skill, or how to add one.
export function skillLines(ui, skills, columns = 80) {
  if (!skills.length) return `${INDENT}${ui.dim(fit('No skills or commands found in .claude, .codex, .agents or .opencode here or in your home folder.', columns - 4))}\n`;
  const w = Math.min(24, Math.max(...skills.map((s) => s.name.length + 1)));
  return `${skills.map((s) => {
    const head = `/${s.name}`.padEnd(w + 1);
    const tag = `${s.agent} ${s.kind}${s.scope === 'user' ? ' · yours' : ''}`;
    const rest = fit(s.description ? `${tag}  ${s.description}` : tag, Math.max(8, columns - w - 7));
    return `${INDENT}${ui.cyan(head)} ${ui.dim(rest)}`;
  }).join('\n')}\n`;
}

// What foreman understood: the first line of the task, files found, warnings.
// skills: the ones the task refers to (skills.js parseSkillRefs).
export function summary(ui, { task, cwd, exists, columns = 80, skills = [] }) {
  const lines = task.split(/\r?\n/);
  const out = ['', `${INDENT}${ui.bold(fit(lines[0], columns - 6))}${lines.length > 1 ? ui.dim(`  (+${lines.length - 1} more lines)`) : ''}`];
  const found = [];
  const missing = [];
  for (const m of parseMentions(task)) (exists(path.resolve(cwd, m)) ? found : missing).push(m);
  if (found.length) out.push(`${INDENT}${ui.dim('files')}  ${found.map((f) => ui.green(f)).join(ui.dim(', '))}`);
  for (const m of missing) out.push(`${INDENT}${ui.yellow(`! I could not find ${m}`)}`);
  if (skills.length) out.push(`${INDENT}${ui.dim('skills')} ${skills.map((s) => `${ui.green(`/${s.name}`)} ${ui.dim(`(${s.agent} ${s.kind})`)}`).join(ui.dim(', '))}`);
  out.push('');
  return out.join('\n');
}

// Progress steps: the running step stays on one line (rewritten in a
// terminal), finished ones get a check mark.
export function createSteps(ui, stdout) {
  let pending = null;
  const clean = (m) => m.replace(/\.\.\.$/, '');
  const live = Boolean(stdout.isTTY);
  const erase = live ? '\r\x1b[2K' : '';
  return {
    step(m) {
      if (pending) stdout.write(`${erase}${INDENT}${ui.green('✓')} ${clean(pending)}\n`);
      pending = m;
      stdout.write(live ? `${INDENT}${ui.dim('›')} ${m}` : '');
    },
    finish(ok) {
      if (!pending) return;
      const mark = ok ? ui.green('✓') : ui.red('✗');
      stdout.write(`${erase}${INDENT}${mark} ${clean(pending)}\n`);
      pending = null;
    },
  };
}

export { visibleLength };
