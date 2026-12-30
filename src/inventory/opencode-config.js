// The model set in opencode's config, read from its files. "opencode debug config" would say it
// too, but it starts the whole program once more: 3 s and more on top of the check.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

// JSON with comments and trailing commas, as opencode reads it; null when it is broken.
function parseJsonc(text) {
  const outsideStrings = (re, s) => s.replace(new RegExp(`("(?:\\\\.|[^"\\\\])*")|${re}`, 'g'), '$1');
  try {
    return JSON.parse(outsideStrings(',(?=\\s*[}\\]])', outsideStrings('//[^\\n]*|/\\*[\\s\\S]*?\\*/', text)));
  } catch {
    return null;
  }
}

function modelIn(text) {
  const model = parseJsonc(text)?.model;
  // "{env:NAME}" and "{file:path}" are filled in by opencode itself.
  return typeof model === 'string' && /^[\w.-]+\/[^\s{]+$/.test(model) ? model : null;
}

// The folders from the repository's top down to cwd; only cwd outside a repository.
function projectFolders(cwd) {
  const folders = [];
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    folders.unshift(dir);
    if (existsSync(path.join(dir, '.git'))) return folders;
    if (path.dirname(dir) === dir) return folders.slice(-1);
  }
}

// two: opencode 2.x. The order, lowest first, is the one 1.19.6 and 2.7.0 report themselves: they
// differ in the project's .opencode folders and in OPENCODE_CONFIG_DIR, which in 2.x takes the
// place of the user's folder. A model set by an organisation or a plugin is not seen here.
export function opencodeConfiguredModel({ env, home, cwd, two }) {
  if (env.OPENCODE_CONFIG_CONTENT) {
    const model = modelIn(env.OPENCODE_CONFIG_CONTENT);
    if (model) return model;
  }
  const both = (dir) => ['opencode.json', 'opencode.jsonc'].map((name) => path.join(dir, name));
  const user = path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'opencode');
  const extra = env.OPENCODE_CONFIG_DIR;
  const project = projectFolders(cwd);
  const dotted = project.map((dir) => path.join(dir, '.opencode'));
  const files = [
    ...both(two && extra ? extra : user),
    ...(env.OPENCODE_CONFIG ? [env.OPENCODE_CONFIG] : []),
    ...project.flatMap(both),
    ...(two ? dotted : dotted.reverse()).flatMap(both),
    ...(!two && extra ? both(extra) : []),
  ];
  for (const file of files.reverse()) {
    try {
      const model = modelIn(readFileSync(file, 'utf8'));
      if (model) return model;
    } catch {
      // no such file
    }
  }
  return null;
}
