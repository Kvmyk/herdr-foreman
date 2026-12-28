import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { findRecipes, SHIPPED_RECIPES } from '../src/recipes.js';
import { buildBrief } from '../src/brief.js';
import { builtinKnowledge } from '../src/knowledge.js';

const dirs = (tree) => ({
  readdir: (d) => {
    if (!(d in tree)) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
    return Object.keys(tree[d]);
  },
  readFile: (f) => {
    const [d, n] = [path.dirname(f), path.basename(f)];
    if (!tree[d]?.[n]) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
    return tree[d][n];
  },
});

const repo = path.resolve('/code/shop');
const configFile = path.resolve('/home/u/.herdr-foreman/config.json');
const own = path.join(repo, '.foreman-recipes');
const user = path.resolve('/home/u/.herdr-foreman/recipes');
const shipped = path.resolve('/pkg/recipes');

test('repository recipes win over your own, and both win over the shipped ones', () => {
  const io = dirs({
    [own]: { 'release-check.md': '# Our release\nUse our checklist.\n', 'notes.txt': 'x' },
    [user]: { 'release-check.md': '# My release\nMine.\n', 'bug-hunt.md': '# Bug hunt (mine)\nMy bug hunt.\n' },
    [shipped]: { 'release-check.md': '# Release\nShipped.\n', 'bug-hunt.md': '# Bug hunt\nShipped.\n', 'docs-pass.md': '# Docs\nDocs pass.\n' },
  });
  const list = findRecipes({ repo, configFile, shipped, ...io });
  assert.deepEqual(list.map((r) => [r.name, r.source]), [['bug-hunt', 'user'], ['docs-pass', 'built-in'], ['release-check', 'repo']]);
  assert.equal(list[2].path, path.join(own, 'release-check.md'));
  assert.equal(list[2].summary, 'Use our checklist.');
});

test('a missing folder, no readdir or no repository is no recipe, not an error', () => {
  assert.deepEqual(findRecipes({ repo, configFile, shipped, readdir: () => { throw Object.assign(new Error('x'), { code: 'ENOENT' }); }, readFile: () => '' }), []);
  assert.deepEqual(findRecipes({ repo: null, configFile, shipped, readFile: () => '' }), []);
});

test('the brief lists the recipes with their paths', () => {
  const b = buildBrief({
    agents: [], knowledge: builtinKnowledge(), modelsDev: {}, stats: {}, config: { maxWorkers: 4 },
    recipes: [{ name: 'bug-hunt', source: 'built-in', path: '/pkg/recipes/bug-hunt.md', summary: 'Find a cause.' }],
  });
  assert.deepEqual(b.recipes, [{ name: 'bug-hunt', source: 'built-in', path: '/pkg/recipes/bug-hunt.md', summary: 'Find a cause.' }]);
  assert.equal(buildBrief({ agents: [], knowledge: builtinKnowledge(), modelsDev: {}, stats: {}, config: { maxWorkers: 4 } }).recipes, undefined);
});

test('the package ships five short recipes that the leader can find', () => {
  const root = path.dirname(fileURLToPath(new URL('../package.json', import.meta.url)));
  assert.equal(SHIPPED_RECIPES, path.join(root, 'recipes'));
  const names = readdirSync(SHIPPED_RECIPES).sort();
  assert.deepEqual(names, ['bug-hunt.md', 'dependency-update.md', 'docs-pass.md', 'release-check.md', 'security-review.md']);
  for (const n of names) {
    const text = readFileSync(path.join(SHIPPED_RECIPES, n), 'utf8');
    assert.match(text, /^# .+\n/);
    assert.ok(text.trimEnd().split('\n').length <= 14, `${n} is short`);
    for (const part of ['When:', 'Parts:', 'Check:', 'Ask you:']) assert.ok(text.includes(part), `${n} has ${part}`);
  }
  assert.ok(JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).files.includes('recipes'));
  assert.ok(existsSync(path.join(SHIPPED_RECIPES, 'bug-hunt.md')));
});

test('the leader instructions point at the recipes of the brief', () => {
  const text = readFileSync(new URL('../leader/INSTRUCTIONS.md', import.meta.url), 'utf8');
  assert.match(text, /`recipes`/);
  assert.match(text, /built-in/);
});
