// Recipes: short Markdown files that describe a task that comes back. foreman
// finds them and lists them in the brief with their paths, so the leader does
// not have to guess where they are, however foreman was installed.
//   1. the repository: .foreman-recipes/
//   2. yours: recipes/ next to config.json
//   3. built in: recipes/ in foreman's own folder
// A recipe with the same file name in an earlier place hides the later ones.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SHIPPED_RECIPES = fileURLToPath(new URL('../recipes', import.meta.url));

// The first line that is neither empty nor a heading, as the one-line summary.
function summaryOf(text) {
  const line = String(text).split(/\r?\n/).map((l) => l.trim()).find((l) => l && !l.startsWith('#'));
  return line ? line.slice(0, 140) : null;
}

export function findRecipes({ repo, configFile, readdir, readFile, shipped = SHIPPED_RECIPES }) {
  const places = [
    ['repo', repo ? path.join(repo, '.foreman-recipes') : null],
    ['user', configFile ? path.join(path.dirname(configFile), 'recipes') : null],
    ['built-in', shipped],
  ];
  const found = new Map();
  for (const [source, dir] of places) {
    if (!dir || typeof readdir !== 'function') continue;
    let names;
    try {
      names = readdir(dir);
    } catch {
      continue;
    }
    for (const file of names.filter((n) => n.endsWith('.md')).sort()) {
      const name = file.slice(0, -3);
      if (found.has(name)) continue;
      const full = path.join(dir, file);
      let text = '';
      try {
        text = readFile(full);
      } catch {
        continue;
      }
      found.set(name, { name, source, path: full, summary: summaryOf(text) });
    }
  }
  return [...found.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}
