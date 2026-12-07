import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import { SOURCES, collectFacts, readSource, finalise, DEFAULT_TTL_DAYS } from '../scripts/knowledge-sources/index.js';
import { createKnowledgeFetch, normaliseModel, harnessKind, parseCsv, vendorFor } from '../scripts/knowledge-sources/normalise.js';
import { readZip } from '../scripts/knowledge-sources/epoch.js';
import { familyFor } from '../src/knowledge.js';

// Fixtures are cut from the real responses of 2026-11-11 (a few rows each).
const NOW = Date.parse('2026-11-11T12:00:00Z');
const FIXTURES = new URL('./fixtures/sources/', import.meta.url);
const fixture = (name) => readFileSync(new URL(name, FIXTURES));
const source = (id) => SOURCES.find((s) => s.id === id);
const TB_API = 'https://api.harborframework.com/functions/v1/leaderboard-read';
const TB_ROBOTS = 'https://api.harborframework.com/robots.txt';
const TB_LIST = 'https://api.harborframework.com/functions/v1/api/v1/leaderboards?package=terminal-bench%2Fterminal-bench&page_size=100';
const TB_LIST_NEXT = `${TB_LIST}&cursor=next-board-page`;
const { boards: TB_BOARDS, pages: TB_PAGES } = JSON.parse(fixture('tbench.json'));

// Minimal ZIP writer (deflate, no CRC check on read) to pack the Epoch CSV fixtures.
function zip(files, { year = 2026, month = 11, day = 11 } = {}) {
  const dosDate = ((year - 1980) << 9) | (month << 5) | day;
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, data] of Object.entries(files)) {
    const nameBuf = Buffer.from(name);
    const packed = deflateRawSync(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 8);
    local.writeUInt16LE(dosDate, 12); local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(8, 10);
    central.writeUInt16LE(dosDate, 14); central.writeUInt32LE(packed.length, 20); central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, packed);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + packed.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(centrals.length / 2, 8); end.writeUInt16LE(centrals.length / 2, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}
const epochZip = () => zip(Object.fromEntries(
  readdirSync(new URL('epoch/', FIXTURES)).map((f) => [`benchmark_data/${f}`, fixture(`epoch/${f}`)]),
));

const ROUTES = {
  'https://epoch.ai/data/benchmark_data.zip': epochZip,
  'https://livebench.ai/': () => fixture('livebench/index.html'),
  'https://livebench.ai/static/js/main.45868924.js': () => fixture('livebench/main.45868924.js.txt'),
  'https://livebench.ai/data/20261106/table.csv': () => fixture('livebench/table.csv'),
  [TB_LIST]: () => JSON.stringify(TB_BOARDS[0]),
  [TB_LIST_NEXT]: () => JSON.stringify(TB_BOARDS[1]),
  [TB_API]: ({ body }) => JSON.stringify(TB_PAGES[JSON.parse(body).page - 1]),
  'https://www.vals.ai/benchmarks/terminal-bench-4': () => fixture('vals-terminal-bench-4.html'),
  'https://www.vals.ai/benchmarks/vibe-code': () => fixture('vals-vibe-code.html'),
  'https://www.vals.ai/benchmarks/vals_index': () => fixture('vals-vals_index.html'),
};

function response(body, status = 200) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => buf.toString('utf8'),
    json: async () => JSON.parse(buf.toString('utf8')),
    arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length),
  };
}

// overrides: url -> body (string/Buffer) or function returning one; null means 404.
function fakeFetch(overrides = {}) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push(url);
    if (url in overrides) {
      const o = overrides[url];
      if (o === null) return response('not found', 404);
      return response(typeof o === 'function' ? o(options) : o);
    }
    if (/^https:\/\/datasets-server\.huggingface\.co\/(rows|filter)\?/.test(url)) {
      const config = new URL(url).searchParams.get('config');
      return response(fixture(`lmarena-${config}.json`));
    }
    const route = ROUTES[url];
    return route ? response(route(options)) : response('not found', 404);
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

const read = (id, overrides) => readSource(source(id), { fetchImpl: fakeFetch(overrides), now: NOW });
const find = (records, where) => records.filter((r) => Object.entries(where).every(([k, v]) => r[k] === v));

// ---- contract ---------------------------------------------------------

test('SOURCES follow the shared contract', () => {
  assert.deepEqual(SOURCES.map((s) => s.id), ['lmarena-webdev', 'lmarena-agent', 'epoch', 'livebench', 'tbench', 'vals']);
  for (const s of SOURCES) {
    assert.match(s.url, /^https:\/\//);
    assert.ok(s.title && s.licence, s.id);
    assert.ok(['data', 'html'].includes(s.kind), s.id);
    assert.equal(s.ttlDays, DEFAULT_TTL_DAYS);
    assert.equal(typeof s.read, 'function');
  }
  assert.equal(DEFAULT_TTL_DAYS, 45);
  assert.deepEqual(SOURCES.filter((s) => s.kind === 'html').map((s) => s.id), ['vals']);
});

test('sources carry the credit their licences ask for, and agents.json matches it', () => {
  const CC_BY = 'https://creativecommons.org/licenses/by/4.0/';
  for (const s of SOURCES.filter((x) => x.licence.startsWith('CC-BY-4.0'))) {
    assert.ok(s.attribution?.creator, s.id);
    assert.equal(s.attribution.licenceUrl, CC_BY, s.id);
    assert.ok(s.attribution.modified, s.id);
  }
  const epoch = source('epoch');
  assert.equal(epoch.attribution.citationUrl, 'https://epoch.ai/benchmarks');
  // The files read are Epoch "_external" copies: the upstream boards keep their own credit.
  assert.match(epoch.licence, /Epoch AI compilation.*no licence stated/);
  assert.deepEqual(Object.keys(epoch.attribution.upstream), ['cursorbench', 'frontierswe', 'deepswe']);
  for (const [benchmark, url] of Object.entries(epoch.attribution.upstream)) {
    assert.ok(fixture(`epoch/${benchmark}_external.csv`).toString().includes(url), `${benchmark} Source column names ${url}`);
  }
  assert.equal(source('lmarena-webdev').title, 'Arena (formerly LMArena) Code Arena');
  assert.equal(source('lmarena-agent').title, 'Arena (formerly LMArena) Agent Arena');
  assert.match(source('livebench').attribution.creator, /White et al., ICLR 2025/);
  const meta = JSON.parse(readFileSync(new URL('../knowledge/agents.json', import.meta.url), 'utf8')).sourceMeta;
  for (const s of SOURCES.filter((x) => x.attribution)) {
    const { title, licence, attribution } = meta[s.id];
    assert.deepEqual({ title, licence, attribution }, { title: s.title, licence: s.licence, attribution: s.attribution }, s.id);
  }
});

test('collectFacts reads every source from the fixtures', async () => {
  const { records, status } = await collectFacts({ fetchImpl: fakeFetch(), now: NOW });
  assert.deepEqual(Object.keys(status), SOURCES.map((s) => s.id));
  for (const [id, s] of Object.entries(status)) {
    assert.equal(s.ok, true, `${id}: ${s.error}`);
    assert.equal(s.count, records.filter((r) => r.source === id).length);
  }
  assert.deepEqual(Object.fromEntries(Object.entries(status).map(([id, s]) => [id, s.newest])), {
    'lmarena-webdev': '2026-11-10', 'lmarena-agent': '2026-11-08', epoch: '2026-11-11', livebench: '2026-11-06',
    tbench: '2026-11-11', vals: '2026-11-09',
  });
  const keys = ['source', 'benchmark', 'model', 'vendor', 'harness', 'effort', 'score', 'unit', 'rank', 'of', 'date', 'category'];
  for (const r of records) {
    assert.deepEqual(Object.keys(r), keys);
    assert.ok(Number.isInteger(r.rank) && Number.isInteger(r.of) && r.rank >= 1 && r.rank <= r.of, JSON.stringify(r));
  }
  // No two records of one source look identical apart from the score.
  const facts = records.map((r) => [r.source, r.benchmark, r.model, r.harness, r.category].join('|'));
  assert.equal(new Set(facts).size, facts.length);
});

test('every fixture model lands in the intended family of knowledge/agents.json', async () => {
  const knowledge = JSON.parse(readFileSync(new URL('../knowledge/agents.json', import.meta.url), 'utf8'));
  const { records } = await collectFacts({ fetchImpl: fakeFetch(), now: NOW });
  const expected = {
    'claude-opus-5.5': 'claude-opus', 'claude-sonnet-5.5': 'claude-sonnet', 'claude-fable-5.2': 'claude-fable',
    'gpt-6.1-sol': 'gpt', 'gpt-6-astra': 'gpt', 'gemini-4-argon': 'gemini-pro', 'gemini-3.8-flash': 'gemini-flash',
    'kimi-k3.1-pro': 'kimi', 'glm-5.3': 'glm', 'qwen3.8-max': 'qwen', 'qwen3.8-max-0902': 'qwen', 'grok-4.7': 'grok',
  };
  for (const [model, family] of Object.entries(expected)) {
    assert.ok(records.some((r) => r.model === model), `no record for ${model}`);
    assert.equal(familyFor(knowledge, model)?.id, family, model);
  }
});

test('a source that throws or answers garbage is ok false and never throws', async () => {
  const boom = async () => { throw new Error('network down'); };
  const { records, status } = await collectFacts({ fetchImpl: boom, now: NOW });
  assert.deepEqual(records, []);
  for (const s of Object.values(status)) {
    assert.equal(s.ok, false);
    assert.equal(s.newest, null);
    assert.equal(s.count, 0);
    assert.match(s.error, /network down/);
  }
  const broken = await readSource(source('lmarena-webdev'), {
    fetchImpl: async () => response('{"rows": "nope"}'), now: NOW,
  });
  assert.deepEqual(broken, { records: [], status: { ok: false, newest: null, count: 0, error: broken.status.error } });
});

test('status.newest is the later of the source update date and the newest result', async () => {
  const rec = { source: 'fake', benchmark: 'b', model: 'm', vendor: null, harness: null, effort: null, score: 50, unit: '%', date: '2026-09-01', category: null };
  const fake = (updated) => ({ id: 'fake', ttlDays: 45, read: async () => Object.assign([rec], updated === undefined ? {} : { updated }) });
  const newest = async (updated) => (await readSource(fake(updated), { fetchImpl: null, now: NOW })).status;
  assert.equal((await newest('2026-11-10')).newest, '2026-11-10');
  assert.equal((await newest(undefined)).newest, '2026-09-01');
  assert.equal((await newest('2026-08-01')).newest, '2026-09-01');
  assert.equal((await newest('yesterday')).ok, false);
});

test('a transient HTTP error is retried, a 404 is not', async () => {
  const inner = fakeFetch();
  let failures = 1;
  const flaky = createKnowledgeFetch(async (url, opts) =>
    !url.endsWith('/robots.txt') && failures-- > 0 ? response('busy', 502) : inner(url, opts),
  { wait: async () => {} });
  const { status } = await readSource(source('lmarena-agent'), { fetchImpl: flaky, now: NOW });
  assert.equal(status.ok, true);
  const calls = [];
  const missing = async (url) => { calls.push(url); return response('gone', 404); };
  const gone = await readSource(source('lmarena-agent'), { fetchImpl: missing, now: NOW });
  // /filter and then the /rows fallback, each asked once.
  const asked = calls.filter((url) => !url.endsWith('/robots.txt'));
  assert.deepEqual([gone.status.ok, asked.length, new Set(asked).size], [false, 2, 2]);
  assert.match(asked[0], /\/filter\?/);
  assert.match(asked[1], /\/rows\?/);
});

// ---- datasets-server (Arena) ------------------------------------------

const HF = 'https://datasets-server.huggingface.co';
const WEBDEV_ROWS_PAGE_2 = `${HF}/rows?dataset=lmarena-ai%2Fleaderboard-dataset&config=webdev&split=latest&offset=100&length=100`;

// A two-page webdev split (150 rows, revision rev1); handler(url, page) may answer instead.
function hfFetch(handler = () => null) {
  const body = JSON.parse(fixture('lmarena-webdev.json'));
  const calls = [];
  const delays = [];
  const raw = async (url) => {
    calls.push(url);
    if (url.endsWith('/robots.txt')) return new Response(null, { status: 404 });
    const u = new URL(url);
    const own = handler(u, Number(u.searchParams.get('offset')) / 100);
    if (own instanceof Error) throw own;
    return own ?? new Response(JSON.stringify({ ...body, num_rows_total: 150 }), { headers: { 'x-revision': 'rev1' } });
  };
  // No real waiting; random 0.5 makes the jitter factor exactly 1.
  const fetchImpl = createKnowledgeFetch(raw, { wait: async (ms) => { delays.push(ms); }, random: () => 0.5 });
  return { fetchImpl, calls: () => calls.filter((url) => !url.endsWith('/robots.txt')), delays };
}
const readWebdev = (fetchImpl) => readSource(source('lmarena-webdev'), { fetchImpl, now: NOW });

test('Arena reads only the overall rows through /filter, page by page', async () => {
  const { fetchImpl, calls, delays } = hfFetch();
  const { status } = await readWebdev(fetchImpl);
  assert.equal(status.ok, true, status.error);
  assert.deepEqual(calls().map((url) => new URL(url).searchParams.get('offset')), ['0', '100']);
  for (const url of calls()) {
    assert.equal(new URL(url).pathname, '/filter');
    assert.equal(new URL(url).searchParams.get('where'), `"category"='overall'`);
  }
  assert.deepEqual(delays, []);
});

test('Arena falls back to /rows when /filter fails', async () => {
  const { fetchImpl, calls } = hfFetch((url) => (url.pathname === '/filter' ? new Response('{"error":"not supported"}', { status: 501 }) : null));
  const { status } = await readWebdev(fetchImpl);
  assert.equal(status.ok, true, status.error);
  assert.deepEqual(calls().map((url) => new URL(url).pathname), ['/filter', '/rows', '/rows']);
});

// Regression for 2026-11-17: both Arena sources were ok:false and nobody could tell why.
for (const [code, headers] of [[500, { 'x-error-code': 'UnexpectedError' }], [429, {}]]) {
  test(`Arena: HTTP ${code} on page 2 gives ok false with the status, URL and server detail, after jittered retries`, async () => {
    const { fetchImpl, calls, delays } = hfFetch((url, page) => (page === 1
      ? new Response(JSON.stringify({ error: `went wrong ${code}` }), { status: code, headers }) : null));
    const { records, status } = await readWebdev(fetchImpl);
    assert.deepEqual(records, []);
    assert.equal(status.ok, false);
    assert.ok(status.error.startsWith(`${WEBDEV_ROWS_PAGE_2}: HTTP ${code}`), status.error);
    if (headers['x-error-code']) assert.ok(status.error.includes(`HTTP ${code} (UnexpectedError): {"error":"went wrong ${code}"}`), status.error);
    else assert.ok(status.error.includes(`HTTP ${code}: {"error":"went wrong ${code}"}`), status.error);
    assert.match(status.error, /after \/filter failed: https:\/\/datasets-server\.huggingface\.co\/filter\?.*offset=100&length=100: HTTP/);
    // Page 2 of /filter and of /rows: the first try and three retries each.
    assert.equal(calls().filter((url) => url.includes('offset=100')).length, 8);
    assert.deepEqual(delays, [2000, 8000, 20000, 2000, 8000, 20000]);
  });
}

test('datasets-server retries are jittered between 75% and 125% of the base delay', async () => {
  for (const [random, expected] of [[0, [1500, 6000, 15000]], [0.999, [2499, 9996, 24990]]]) {
    const delays = [];
    const request = createKnowledgeFetch(async (url) => (url.endsWith('/robots.txt') ? new Response(null, { status: 404 }) : new Response(null, { status: 502 })),
      { wait: async (ms) => { delays.push(ms); }, random: () => random });
    assert.equal((await request(`${HF}/rows?dataset=x`)).status, 502);
    assert.deepEqual(delays, expected);
  }
});

test('a timeout is retried on datasets-server but not elsewhere', async () => {
  let timeouts = 1;
  const { fetchImpl, delays } = hfFetch((url, page) => (page === 0 && timeouts-- > 0 ? new DOMException('timed out', 'TimeoutError') : null));
  const { status } = await readWebdev(fetchImpl);
  assert.equal(status.ok, true, status.error);
  assert.deepEqual(delays, [2000]);
  const calls = [];
  const request = createKnowledgeFetch(async (url) => {
    calls.push(url);
    if (url.endsWith('/robots.txt')) return new Response(null, { status: 404 });
    throw new DOMException('timed out', 'TimeoutError');
  }, { wait: async () => assert.fail('no retry expected') });
  await assert.rejects(request('https://example.test/data'), { name: 'TimeoutError' });
  assert.deepEqual(calls, ['https://example.test/robots.txt', 'https://example.test/data']);
});

test('Arena restarts once when the dataset revision changes while paging, then fails clearly', async () => {
  let changes = 1;
  const page2 = (url, page) => (page === 1 && changes-- > 0
    ? new Response(JSON.stringify({ ...JSON.parse(fixture('lmarena-webdev.json')), num_rows_total: 150 }), { headers: { 'x-revision': 'rev2' } }) : null);
  const once = hfFetch(page2);
  const { status } = await readWebdev(once.fetchImpl);
  assert.equal(status.ok, true, status.error);
  assert.deepEqual(once.calls().map((url) => new URL(url).searchParams.get('offset')), ['0', '100', '0', '100']);

  changes = Infinity;
  const always = hfFetch(page2);
  const failed = await readWebdev(always.fetchImpl);
  assert.equal(failed.status.ok, false);
  assert.match(failed.status.error, /^lmarena-ai\/leaderboard-dataset\/webdev: dataset revision changed while paging, also after a restart \(rev1 -> rev2\); try again later/);
});

test('source fetch honors the shared user-agent and robots rules at each redirect', async () => {
  const origin = 'https://livebench.ai';
  const target = 'https://data.example.test';
  const calls = [];
  const fetchImpl = async (url, { headers, redirect }) => {
    calls.push(url);
    assert.equal(headers.get('user-agent'), 'herdr-foreman-knowledge/1.0 (+https://github.com/Kvmyk/herdr-foreman)');
    assert.equal(redirect, 'manual');
    if (url === `${origin}/robots.txt`) return new Response('User-agent: *\nDisallow: /\nUser-agent: HERDR-FOREMAN-KNOWLEDGE\nAllow: /$');
    if (url === `${origin}/`) return new Response(null, { status: 302, headers: { Location: `${target}/blocked/report` } });
    if (url === `${target}/robots.txt`) return new Response('User-agent: *\nDisallow: /blocked/*\nAllow: /blocked/public$');
    assert.fail(`Unexpected request: ${url}`);
  };
  const { records, status } = await readSource(source('livebench'), { fetchImpl, now: NOW });
  assert.deepEqual(calls, [`${origin}/robots.txt`, `${origin}/`, `${target}/robots.txt`]);
  assert.deepEqual(records, []);
  assert.equal(status.skipped, true);
  assert.match(status.error, /Skipped https:\/\/data\.example\.test\/blocked\/report: disallowed/);
});

test('robots rules check same-origin request paths including query strings and are shared per origin', async () => {
  const origin = 'https://example.test';
  const calls = [];
  const request = createKnowledgeFetch(async (url) => {
    calls.push(url);
    if (url.endsWith('/robots.txt')) {
      return new Response('User-agent: *\nDisallow: /dir\nAllow: /dir/%76iew$\nDisallow: /dir/view$');
    }
    if (url.endsWith('/go')) return new Response(null, { status: 301, headers: { Location: '/dir/view?private=true' } });
    return new Response('ok');
  });
  assert.equal(await (await request(`${origin}/dir/view`)).text(), 'ok');
  await assert.rejects(request(`${origin}/go`), /disallowed/);
  assert.deepEqual(calls, [`${origin}/robots.txt`, `${origin}/dir/view`, `${origin}/go`]);
});

test('429 and 503 use Retry-After seconds and dates, and 401/403 stop immediately', async () => {
  const delays = [];
  const statuses = [429, 503, 200, 401, 403, 429];
  const request = createKnowledgeFetch(async (url) => {
    if (url.endsWith('/robots.txt')) return new Response(null, { status: 404 });
    const status = statuses.shift();
    const headers = status === 429 ? { 'Retry-After': statuses.length ? '3' : '300' }
      : status === 503 ? { 'Retry-After': new Date(NOW + 7000).toUTCString() } : {};
    return new Response(null, { status, headers });
  }, { wait: async (delay) => delays.push(delay), now: () => NOW });
  const url = 'https://example.test/data';
  assert.equal((await request(url)).status, 200);
  assert.deepEqual(delays, [3000, 7000]);
  assert.equal((await request(url)).status, 401);
  assert.equal((await request(url)).status, 403);
  assert.equal((await request(url)).status, 429);
  assert.deepEqual(delays, [3000, 7000]);
  assert.deepEqual(statuses, []);
});

test('finalise keeps the best effort per model and harness and ranks with ties', () => {
  const base = { source: 's', benchmark: 'b', vendor: 'x', unit: '%', date: '2026-11-01', category: null };
  const out = finalise([
    { ...base, model: 'a', harness: null, effort: 'high', score: 50 },
    { ...base, model: 'a', harness: null, effort: 'max', score: 60 },
    { ...base, model: 'a', harness: 'claude', effort: null, score: 40 },
    { ...base, model: 'b', harness: null, effort: null, score: 60 },
    { ...base, model: 'c', harness: null, effort: null, score: 10 },
  ]);
  assert.deepEqual(out.map((r) => [r.model, r.harness, r.effort, r.rank, r.of]), [
    ['a', null, 'max', 1, 4], ['b', null, null, 1, 4], ['a', 'claude', null, 3, 4], ['c', null, null, 4, 4],
  ]);
});

// ---- normalisation ----------------------------------------------------

test('normaliseModel keeps dots and moves effort and harness out of the name', () => {
  const cases = [
    ['Claude Opus 5.5 (Max)', {}, 'claude-opus-5.5', 'max', null],
    ['Claude Fable 5.2 (xHigh)', {}, 'claude-fable-5.2', 'xhigh', null],
    ['anthropic/claude-opus-5-5', {}, 'claude-opus-5.5', null, null],
    ['claude-fable-5-1_xhigh', {}, 'claude-fable-5.1', 'xhigh', null],
    ['gemini-3.8-flash_high', {}, 'gemini-3.8-flash', 'high', null],
    ['meta/muse_spark_1_3_max', {}, 'muse-spark-1.3', 'max', null],
    ['Opus 5 (Claude Code)', { vendor: 'anthropic' }, 'claude-opus-5', null, 'Claude Code'],
    ['Gemini 4 Argon (mini-swe-agent)', {}, 'gemini-4-argon', null, 'mini-swe-agent'],
    ['Fable 5.1', { vendor: 'anthropic' }, 'claude-fable-5.1', null, null],
    ['GPT-6.1 Sol', {}, 'gpt-6.1-sol', null, null],
    ['Qwen3.8-Max (0902)', {}, 'qwen3.8-max-0902', null, null],
    ['GPT-5.6 Sol (xHigh, Codex Harness)', {}, 'gpt-5.6-sol', 'xhigh', 'Codex'],
    ['GPT-5.3-Codex (Codex Harness)', {}, 'gpt-5.3-codex', null, 'Codex'],
    ['Claude Opus 4.5 (High, 32K, 20251101)', {}, 'claude-opus-4.5-32k-20251101', 'high', null],
    ['Qwen3.8-Max-0902', {}, 'qwen3.8-max-0902', null, null],
    ['anthropic/claude-opus-4-5-20251101-thinking', {}, 'claude-opus-4.5-20251101-thinking', null, null],
    ['gemma-4-31b', {}, 'gemma-4-31b', null, null],
  ];
  for (const [raw, opts, model, effort, harnessLabel] of cases) {
    assert.deepEqual(normaliseModel(raw, opts), { model, effort, harnessLabel }, raw);
  }
  assert.throws(() => normaliseModel(''), /unusable model name/);
});

test('harness labels map to foreman kinds, other harnesses to null', () => {
  assert.equal(harnessKind('Claude Code'), 'claude');
  assert.equal(harnessKind('Codex'), 'codex');
  assert.equal(harnessKind('Gemini CLI'), 'gemini');
  assert.equal(harnessKind('OpenCode'), 'opencode');
  assert.equal(harnessKind('mini-SWE-agent'), null);
  assert.equal(harnessKind('OpenHands'), null);
  assert.equal(harnessKind(null), null);
});

test('vendorFor trusts the model id over a reseller label', () => {
  assert.equal(vendorFor('gemini-4-argon', 'openai'), 'google');
  assert.equal(vendorFor('glm-5.3', 'Z.ai'), 'zhipu');
  assert.equal(vendorFor('hy4', 'tencent'), 'tencent');
});

test('parseCsv handles quoted commas, quotes and newlines', () => {
  const rows = parseCsv('a,b,c\r\n1,"x, ""y""\nz",3\n4,,6\n');
  assert.deepEqual(rows, [{ a: '1', b: 'x, "y"\nz', c: '3' }, { a: '4', b: '', c: '6' }]);
});

test('readZip reads deflated entries and their dates', () => {
  const entries = readZip(zip({ 'd/a.csv': Buffer.from('x,y\n1,2\n') }, { year: 2026, month: 3, day: 9 }));
  assert.deepEqual(entries.map((e) => [e.name, e.date, e.data().toString()]), [['d/a.csv', '2026-03-09', 'x,y\n1,2\n']]);
  assert.throws(() => readZip(Buffer.from('not a zip')), /not a ZIP/);
});

// ---- data sources -----------------------------------------------------

test('lmarena-webdev: Elo per model, best effort kept', async () => {
  const { records, status } = await read('lmarena-webdev');
  assert.equal(status.ok, true);
  assert.deepEqual(find(records, { model: 'claude-fable-5.2' }), [{
    source: 'lmarena-webdev', benchmark: 'webdev-arena', model: 'claude-fable-5.2', vendor: 'anthropic', harness: null,
    effort: 'xhigh', score: 1835.8, unit: 'elo', rank: 1, of: 7, date: '2026-11-10', category: null,
  }]);
  const sonnet = find(records, { model: 'claude-sonnet-5.5' });
  assert.deepEqual(sonnet.map((r) => r.effort), ['xhigh']);
  // "GPT-5.5 (xHigh, Codex Harness)" is a harness + model pair.
  assert.deepEqual(find(records, { harness: 'codex' }).map((r) => [r.model, r.effort]).sort(), [['gpt-5.5', 'xhigh'], ['gpt-5.6-sol', 'xhigh']]);
  assert.ok(records.some((r) => r.model === 'qwen3.8-max-0902' && r.vendor === 'alibaba'));
});

test('lmarena-agent: rank only, the IPS score is not passed on as % or Elo', async () => {
  const { records } = await read('lmarena-agent');
  assert.deepEqual(records.map((r) => [r.rank, r.of, r.model, r.score, r.unit, r.benchmark]), [
    [1, 4, 'claude-opus-5.5', null, null, 'agent-arena-rank'], [2, 4, 'gemini-4-carbon', null, null, 'agent-arena-rank'],
    [3, 4, 'gpt-6-astra', null, null, 'agent-arena-rank'], [4, 4, 'kimi-k3.1-pro', null, null, 'agent-arena-rank'],
  ]);
});

test('epoch: fresh CSVs from the ZIP as percentages, stale files skipped', async () => {
  const { records, status } = await read('epoch');
  assert.equal(status.ok, true);
  assert.deepEqual([...new Set(records.map((r) => r.benchmark))], ['cursorbench', 'frontierswe']);
  const [fable] = find(records, { benchmark: 'frontierswe', model: 'claude-fable-5.2' });
  assert.deepEqual([fable.score, fable.effort, fable.harness, fable.date, fable.rank], [69.9, 'max', null, '2026-11-11', 1]);
  assert.deepEqual(find(records, { benchmark: 'cursorbench', model: 'claude-fable-5.2' }).map((r) => r.effort), ['max']);
  // deepswe's newest model is from 2026-06-09: read only while that is within ttlDays.
  const early = await readSource(source('epoch'), { fetchImpl: fakeFetch(), now: Date.parse('2026-07-01') });
  assert.ok(early.records.some((r) => r.benchmark === 'deepswe' && r.model === 'claude-fable-5' && r.effort === 'xhigh'));
});

test('epoch: a score that is not a fraction rejects the source', async () => {
  const csv = fixture('epoch/cursorbench_external.csv').toString().replace(/,0\.\d+,/, ',57.8,');
  const files = Object.fromEntries(readdirSync(new URL('epoch/', FIXTURES)).map((f) => [f, fixture(`epoch/${f}`)]));
  files['cursorbench_external.csv'] = Buffer.from(csv);
  const { status } = await read('epoch', { 'https://epoch.ai/data/benchmark_data.zip': () => zip(files) });
  assert.equal(status.ok, false);
  assert.match(status.error, /not a fraction/);
});

test('livebench: newest release from the bundle, coding and long_agentic columns', async () => {
  const fetchImpl = fakeFetch();
  const { records, status } = await readSource(source('livebench'), { fetchImpl, now: NOW });
  assert.equal(status.ok, true);
  assert.ok(fetchImpl.calls.includes('https://livebench.ai/data/20261106/table.csv'));
  assert.deepEqual(find(records, { model: 'claude-opus-5.5' }).map((r) => [r.benchmark, r.score, r.date]), [
    ['livebench-coding', 87.1, '2026-11-06'], ['livebench-long-agentic', 72.8, '2026-11-06'],
  ]);
  const missing = await read('livebench', { 'https://livebench.ai/static/js/main.45868924.js': 'console.log(1)' });
  assert.equal(missing.status.ok, false);
});

// ---- Terminal-Bench and Vals -------------------------------------------

test('tbench: finds the newest public board and posts for both result pages', async () => {
  const fetchFixture = fakeFetch();
  const requests = [];
  const fetchImpl = (url, options) => {
    assert.equal(options.headers.get('user-agent'), 'herdr-foreman-knowledge/1.0 (+https://github.com/Kvmyk/herdr-foreman)');
    assert.equal(options.headers.has('authorization'), false);
    if (url.startsWith(TB_LIST)) {
      assert.equal(options.method ?? 'GET', 'GET');
      assert.equal(options.headers.get('harbor-api-version'), '2026-09-10.preview');
    }
    if (url === TB_API) {
      assert.equal(options.method, 'POST');
      assert.equal(options.headers.get('content-type'), 'application/json');
      requests.push(JSON.parse(options.body));
    }
    return fetchFixture(url, options);
  };
  const { records, status } = await readSource(source('tbench'), { fetchImpl, now: NOW });
  assert.equal(status.ok, true);
  assert.deepEqual(records.map((r) => [r.rank, r.model, r.harness, r.effort, r.score]), [
    [1, 'claude-opus-5.5', 'claude', 'max', 65.76],
    [2, 'gpt-6.1-sol', 'codex', 'max', 60.91],
    [3, 'gpt-6-astra', 'codex', 'max', 60.3],
    [4, 'claude-fable-5.1', 'claude', 'xhigh', 57.58],
    [5, 'glm-5.3', 'claude', 'max', 41.21],
    [6, 'gemini-3.8-flash', null, 'high', 18.18],
  ]);
  assert.ok(records.every((r) => r.benchmark === 'terminal-bench-4.1'));
  assert.equal(find(records, { model: 'claude-opus-5.5' })[0].date, '2026-09-22');
  // Keep row dates and use the board update date for source freshness.
  assert.equal(status.newest, '2026-11-11');
  assert.deepEqual(fetchFixture.calls, [TB_ROBOTS, TB_LIST, TB_LIST_NEXT, TB_API, TB_API]);
  assert.deepEqual(requests, [1, 2].map((page) => ({
    package: 'terminal-bench/terminal-bench', name: '4-1-0', page, page_size: 100,
  })));
});

test('tbench: robots restrictions and HTTP 401 or 403 prevent further requests', async () => {
  const blockedFetch = fakeFetch({ [TB_ROBOTS]: 'User-agent: *\nDisallow: /functions/' });
  const blocked = await readSource(source('tbench'), { fetchImpl: blockedFetch, now: NOW });
  assert.equal(blocked.status.skipped, true);
  assert.deepEqual(blockedFetch.calls, [TB_ROBOTS]);

  for (const code of [401, 403]) {
    const calls = [];
    const fetchFixture = fakeFetch();
    const fetchImpl = async (url, options) => {
      calls.push([url, options.method ?? 'GET']);
      if (url === TB_API) return new Response(null, { status: code });
      return fetchFixture(url, options);
    };
    const denied = await readSource(source('tbench'), { fetchImpl, now: NOW });
    assert.equal(denied.status.ok, false);
    assert.match(denied.status.error, new RegExp(`HTTP ${code}$`));
    assert.deepEqual(calls, [[TB_ROBOTS, 'GET'], [TB_LIST, 'GET'], [TB_LIST_NEXT, 'GET'], [TB_API, 'POST']]);
  }
});

test('tbench: an empty public list or repeated cursor gives no facts', async () => {
  const empty = await read('tbench', { [TB_LIST]: JSON.stringify({ items: [], next_cursor: null }) });
  assert.match(empty.status.error, /no public versioned leaderboard/);
  const loop = await read('tbench', { [TB_LIST_NEXT]: JSON.stringify(TB_BOARDS[0]) });
  assert.match(loop.status.error, /invalid leaderboard list cursor/);
});

test('tbench: mismatched board, invalid score or inconsistent page gives no facts', async () => {
  const [first, second] = TB_PAGES;
  const changePage = (updated) => ({ body }) => JSON.stringify(JSON.parse(body).page === 1 ? first : updated);
  const [row, ...rest] = second.rows;
  for (const page of [
    { ...second, leaderboard: { ...second.leaderboard, id: 'other-board' } },
    { ...second, pagination: { ...second.pagination, page: 1 } },
    { ...second, rows: rest },
    { ...second, rows: [{ ...row, metrics: { accuracy: '57.58' } }, ...rest] },
  ]) {
    const { records, status } = await read('tbench', { [TB_API]: changePage(page) });
    assert.deepEqual([records, status.ok], [[], false]);
  }
});

test('vals: three boards; harness suffixes mapped, runs in foreign harnesses dropped', async () => {
  const { records, status } = await read('vals');
  assert.equal(status.ok, true);
  assert.deepEqual([...new Set(records.map((r) => r.benchmark))], ['vals-terminal-bench-4', 'vibe-code-bench', 'vals-index']);
  const vibe = find(records, { benchmark: 'vibe-code-bench' });
  assert.deepEqual(vibe.filter((r) => /opus-4.8|gpt-5.5/.test(r.model)).map((r) => [r.model, r.harness]).sort(), [
    ['claude-opus-4.8', null], ['claude-opus-4.8', 'claude'], ['gpt-5.5', null], ['gpt-5.5', 'codex'],
  ]);
  assert.ok(!records.some((r) => r.model.includes('factory')));
  const [muse] = find(records, { benchmark: 'vals-terminal-bench-4', model: 'muse-spark-1.3' });
  assert.equal(muse.effort, 'max');
  const [opus] = find(records, { benchmark: 'vals-terminal-bench-4', model: 'claude-opus-5.5' });
  assert.deepEqual([opus.score, opus.rank, opus.date, opus.vendor], [65.152, 1, '2026-11-09', 'anthropic']);
});

test('vals: a page that moved to a new version of its benchmark names the scores with that version', async () => {
  const url = 'https://www.vals.ai/benchmarks/vibe-code';
  const html = fixture('vals-vibe-code.html').toString();
  const slug = (s) => `&quot;slug&quot;:[0,&quot;${s}&quot;]`;
  const version = (v) => `&quot;version&quot;:[0,&quot;${v}&quot;]`;
  const moved = html.replace(slug('vibe-code'), slug('vibe-code-v1-1-1')).replace(version('1.1'), version('1.1.1'));
  assert.equal(moved.includes(version('1.1.1')), true);
  const { records, status } = await read('vals', { [url]: moved });
  assert.equal(status.ok, true);
  assert.ok(find(records, { benchmark: 'vibe-code-bench-v1.1.1' }).length > 0);
  assert.equal(find(records, { benchmark: 'vibe-code-bench' }).length, 0);
  // The slug names a version the metadata does not (1.1): another page, refused.
  const unversioned = html.replace(slug('vibe-code'), slug('vibe-code-v1-1-1'));
  const other = await read('vals', { [url]: unversioned });
  assert.deepEqual([other.records, other.status.ok], [[], false]);
});

test('vals: an unexpected shape gives ok false, never a wrong number', async () => {
  const url = 'https://www.vals.ai/benchmarks/vibe-code';
  const html = fixture('vals-vibe-code.html').toString();
  const cases = {
    'no overall results': html.replaceAll('&quot;overall&quot;', '&quot;everything&quot;'),
    'accuracy above 100': html.replace(/(&quot;accuracy&quot;:\[0,)[0-9.]+/, '$19377.1'),
    'another benchmark on the page': html.replace('&quot;slug&quot;:[0,&quot;vibe-code&quot;]', '&quot;slug&quot;:[0,&quot;swebench&quot;]'),
    'plain JSON props': html.replace(/props="[^"]*benchmarkView[^"]*"/, 'props="{&quot;benchmarkView&quot;:{&quot;tasks&quot;:{}}}"'),
  };
  for (const [name, body] of Object.entries(cases)) {
    assert.notEqual(body, html, name);
    const { records, status } = await read('vals', { [url]: body });
    assert.deepEqual([records, status.ok], [[], false], name);
  }
});
