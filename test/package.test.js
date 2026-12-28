import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const pkg = JSON.parse(read('package.json'));
const release = read('.github/workflows/release.yml');

test('the package is public and ships every file it needs', () => {
  assert.equal(pkg.publishConfig.access, 'public');
  for (const entry of ['recipes', 'DATA-SOURCES.md', 'knowledge', 'leader', 'src', 'bin']) assert.ok(pkg.files.includes(entry), entry);
  for (const entry of pkg.files) assert.ok(existsSync(new URL(`../${entry}`, import.meta.url)), `${entry} exists`);
  assert.deepEqual(Object.keys(pkg.bin), ['foreman']);
});

test('release.yml publishes to npm in its own job, only when NPM_PUBLISH is true', () => {
  const [, publish] = release.split(/^  publish:\n/m);
  assert.ok(publish, 'a publish job');
  assert.match(publish, /^    needs: release$/m);
  assert.match(publish, /vars\.NPM_PUBLISH == 'true'/);
  assert.match(publish, /id-token: write/);
  assert.match(publish, /npm publish --provenance --access public/);
  assert.match(publish, /11\.5\.1/);
  assert.match(publish, /22\.14/);
  // trusted publishing: no stored token
  assert.doesNotMatch(release, /NODE_AUTH_TOKEN|NPM_TOKEN|secrets\.NPM/);
  // the first job keeps its read-only permission and gets no id-token
  assert.doesNotMatch(release.split(/^  publish:\n/m)[0], /id-token/);
});

test('every action in release.yml is pinned by commit', () => {
  const uses = [...release.matchAll(/uses:\s*(\S+)/g)].map((m) => m[1]);
  assert.ok(uses.length >= 4);
  for (const u of uses) assert.match(u, /@[0-9a-f]{40}$/, u);
});
