// Per-IP abuse limits: Workers Rate Limiting bindings declared in worker/wrangler.toml,
// driven through the real worker fetch() handler with an in-memory KV, fake limiter
// bindings built from the same wrangler.toml limits, and a stubbed fetch. No network.
// Run: node --test tests/worker-rate-limit.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, '..', 'worker', 'worker.js'), 'utf8');
const toml = readFileSync(join(here, '..', 'worker', 'wrangler.toml'), 'utf8');
const dir = mkdtempSync(join(tmpdir(), 'applio-ratelimit-'));
const modPath = join(dir, 'worker.mjs');
writeFileSync(modPath, src);
const worker = (await import(pathToFileURL(modPath).href)).default;

// [[ratelimits]] / [[env.staging.ratelimits]] blocks -> { NAME: { ns, limit, period } }.
function rateLimits(prefix) {
  const out = {};
  const re = new RegExp(`^\\[\\[${prefix.replace(/\./g, '\\.')}ratelimits\\]\\]\\s*\\n([\\s\\S]*?)(?=^\\[(?!${prefix.replace(/\./g, '\\.')}ratelimits\\.simple\\])|(?![\\s\\S]))`, 'gm');
  for (const [, body] of toml.matchAll(re)) {
    const get = (k) => (body.match(new RegExp(`^\\s*${k}\\s*=\\s*"?([^"\\n]+)"?`, 'm')) || [])[1];
    out[get('name')] = { ns: get('namespace_id'), limit: Number(get('limit')), period: Number(get('period')) };
  }
  return out;
}
const PROD = rateLimits('');
const STAGING = rateLimits('env.staging.');

function memKV() {
  const m = new Map();
  const kv = {
    m, puts: 0,
    async get(k, type) { const v = m.has(k) ? m.get(k) : null; if (v == null) return null; return type === 'json' ? JSON.parse(v) : v; },
    async put(k, v) { kv.puts++; m.set(k, typeof v === 'string' ? v : JSON.stringify(v)); },
    async delete(k) { m.delete(k); },
    async list({ prefix = '' } = {}) { return { keys: [...m.keys()].filter(k => k.startsWith(prefix)).sort().map(name => ({ name })), list_complete: true }; },
  };
  return kv;
}
// Same contract as the runtime binding: limit({ key }) -> { success }, one unit per call.
function fakeLimiter({ limit }) {
  const counts = new Map();
  return { counts, async limit({ key }) { const n = (counts.get(key) || 0) + 1; counts.set(key, n); return { success: n <= limit }; } };
}
function envWith(o = {}) {
  const env = { JWT_SECRET: 'test-secret-not-real', ALLOWED_ORIGIN: '*', HIREFLOW_KV: memKV(), JSEARCH_KEY: 'test-jsearch-key-not-real' };
  for (const [name, cfg] of Object.entries(PROD)) env[name] = fakeLimiter(cfg);
  return Object.assign(env, o);
}

const JOBS = { status: 'OK', data: { jobs: [{ job_title: 'Synthetic Engineer', employer_name: 'Example Co', job_city: 'Austin', job_state: 'TX', job_apply_link: 'https://jobs.example.test/1' }] } };
function stubFetch(t) {
  const real = globalThis.fetch;
  const calls = { jsearch: 0, other: [] };
  globalThis.fetch = async (input) => {
    const u = String(input && input.url ? input.url : input);
    if (u.startsWith('https://jsearch.p.rapidapi.com/')) { calls.jsearch++; return new Response(JSON.stringify(JOBS), { status: 200, headers: { 'Content-Type': 'application/json' } }); }
    calls.other.push(u);
    throw new Error('unexpected network call in test: ' + u);
  };
  t.after(() => { globalThis.fetch = real; });
  return calls;
}

async function call(env, path, { method = 'GET', body, ip = '198.51.100.7' } = {}) {
  const headers = { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip };
  const res = await worker.fetch(new Request('https://api.example.test' + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), env);
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, headers: res.headers, body: json };
}
const rpc = (id, method, params) => ({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) });
const searchJobs = (id, query = 'synthetic engineer') => rpc(id, 'tools/call', { name: 'search_jobs', arguments: { query } });
const isLimitedText = (r) => r.result && r.result.isError && /Too many job searches/.test(r.result.content[0].text);

test('wrangler.toml binds every limiter the worker reads, in prod and staging, with valid settings', () => {
  const used = [...new Set([...src.matchAll(/env\.(RL_[A-Z_]+)/g)].map(m => m[1]))].sort();
  assert.deepEqual(used, ['RL_AI', 'RL_AUTH', 'RL_GLOBAL', 'RL_JOBS']);
  for (const [label, cfg] of [['prod', PROD], ['staging', STAGING]]) {
    assert.deepEqual(Object.keys(cfg).sort(), used, `${label} declares exactly the limiters the worker uses`);
    for (const [name, c] of Object.entries(cfg)) {
      assert.ok([10, 60].includes(c.period), `${label} ${name}: period must be 10 or 60`);
      assert.ok(Number.isInteger(c.limit) && c.limit > 0, `${label} ${name}: positive limit`);
      assert.match(c.ns, /^\d+$/, `${label} ${name}: integer namespace_id`);
    }
  }
  const ids = [...Object.values(PROD), ...Object.values(STAGING)].map(c => c.ns);
  assert.equal(new Set(ids).size, ids.length, 'no two limiters (or prod and staging) share a namespace');
  // Generous, abuse-only limits.
  assert.ok(PROD.RL_GLOBAL.limit >= 120 && PROD.RL_JOBS.limit >= 10 && PROD.RL_AI.limit >= 20 && PROD.RL_AUTH.limit >= 10);
  // The dead env.KV limiter is gone.
  assert.doesNotMatch(src, /env\.KV\b/);
});

test('global limit: an IP over RL_GLOBAL gets 429 with Retry-After; other IPs are unaffected', async () => {
  const env = envWith();
  const max = PROD.RL_GLOBAL.limit;
  for (let i = 0; i < max; i++) assert.notEqual((await call(env, '/no-such-route')).status, 429, `request ${i + 1} passes`);
  const blocked = await call(env, '/no-such-route');
  assert.equal(blocked.status, 429);
  assert.equal(blocked.headers.get('Retry-After'), '60');
  assert.match(blocked.body.error, /Too many requests/);
  assert.equal((await call(env, '/no-such-route', { ip: '203.0.113.9' })).status, 404);
});

test('/job-search: RL_JOBS stops an IP before it spends JSearch quota', async (t) => {
  const calls = stubFetch(t);
  const env = envWith();
  const max = PROD.RL_JOBS.limit;
  for (let i = 0; i < max; i++) {
    const r = await call(env, '/job-search?q=engineer' + i);
    assert.equal(r.status, 200, `search ${i + 1} succeeds`);
    assert.equal(r.body.results[0].title, 'Synthetic Engineer');
  }
  const blocked = await call(env, '/job-search?q=engineer-over');
  assert.equal(blocked.status, 429);
  assert.equal(calls.jsearch, max, 'the blocked search made no upstream call');
  assert.equal((await call(env, '/job-search?q=engineer', { ip: '203.0.113.9' })).status, 200);
  assert.equal(calls.jsearch, max + 1);
  assert.deepEqual(calls.other, []);
});

test('MCP search_jobs: each tool call counts against RL_JOBS for the caller IP', async (t) => {
  const calls = stubFetch(t);
  const env = envWith();
  const max = PROD.RL_JOBS.limit;
  const outs = [];
  for (let i = 0; i < max + 2; i++) outs.push((await call(env, '/mcp', { method: 'POST', body: searchJobs(i, 'role ' + i) })).body);
  assert.equal(outs.filter(o => o.result && !o.result.isError).length, max);
  assert.equal(outs.filter(isLimitedText).length, 2);
  assert.equal(calls.jsearch, max);
  // The web route and MCP share one per-IP budget.
  assert.equal((await call(env, '/job-search?q=x')).status, 429);
  assert.equal(calls.jsearch, max);
});

test('MCP batches: over the cap is rejected whole; a capped batch still cannot exceed RL_JOBS', async (t) => {
  const calls = stubFetch(t);
  const env = envWith();
  const tooBig = await call(env, '/mcp', { method: 'POST', body: Array.from({ length: 21 }, (_, i) => searchJobs(i)) });
  assert.equal(tooBig.status, 200);
  assert.equal(tooBig.body.error.code, -32600);
  assert.match(tooBig.body.error.message, /at most 20/);
  assert.equal(calls.jsearch, 0, 'nothing in the rejected batch ran');

  const max = PROD.RL_JOBS.limit;
  const ok = await call(env, '/mcp', { method: 'POST', body: Array.from({ length: 20 }, (_, i) => searchJobs(i, 'q' + i)) });
  assert.equal(ok.body.length, 20);
  assert.equal(ok.body.filter(r => r.result && !r.result.isError).length, max);
  assert.equal(ok.body.filter(isLimitedText).length, 20 - max);
  assert.equal(calls.jsearch, max);

  // Batches of non-search messages under the cap are unaffected.
  const pings = await call(env, '/mcp', { method: 'POST', body: Array.from({ length: 20 }, (_, i) => rpc(i, 'ping')) });
  assert.equal(pings.body.length, 20);
  assert.ok(pings.body.every(r => r.result));
});

test('MCP POSTs count against RL_GLOBAL; GET discovery and OPTIONS do not', async () => {
  const env = envWith();
  const max = PROD.RL_GLOBAL.limit;
  for (let i = 0; i < max; i++) assert.equal((await call(env, '/mcp', { method: 'POST', body: rpc(i, 'ping') })).status, 200);
  const blocked = await call(env, '/mcp', { method: 'POST', body: rpc('x', 'ping') });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.headers.get('Retry-After'), '60');
  assert.equal(blocked.headers.get('Access-Control-Allow-Origin'), '*');
  assert.equal(blocked.body.error.code, -32000);
  assert.equal((await call(env, '/mcp')).status, 200);
  assert.equal((await call(env, '/mcp', { method: 'OPTIONS' })).status, 200);
  assert.equal((await call(env, '/mcp', { method: 'POST', body: rpc(1, 'ping'), ip: '203.0.113.9' })).status, 200);
});

test('route limits: /auth/* over RL_AUTH and /ai/* over RL_AI get 429 before any handler runs', async () => {
  const env = envWith();
  for (let i = 0; i < PROD.RL_AUTH.limit; i++) assert.notEqual((await call(env, '/auth/login', { method: 'POST', body: {} })).status, 429);
  assert.equal((await call(env, '/auth/login', { method: 'POST', body: {} })).status, 429);
  for (let i = 0; i < PROD.RL_AI.limit; i++) assert.notEqual((await call(env, '/ai/improve', { method: 'POST', body: {}, ip: '192.0.2.4' })).status, 429);
  assert.equal((await call(env, '/ai/improve', { method: 'POST', body: {}, ip: '192.0.2.4' })).status, 429);
});

test('rate limiting writes nothing to KV', async () => {
  const env = envWith();
  for (let i = 0; i < PROD.RL_GLOBAL.limit + 5; i++) await call(env, '/mcp', { method: 'POST', body: rpc(i, 'ping') });
  assert.equal(env.HIREFLOW_KV.puts, 0);
  assert.equal(env.RL_GLOBAL.counts.get('198.51.100.7'), PROD.RL_GLOBAL.limit + 5);
});

test('fail-open: missing or failing limiter bindings never block normal use', async (t) => {
  const calls = stubFetch(t);
  const unbound = envWith();
  for (const n of Object.keys(PROD)) delete unbound[n];
  for (let i = 0; i < PROD.RL_JOBS.limit + 5; i++) assert.equal((await call(unbound, '/job-search?q=a' + i)).status, 200);
  const broken = { async limit() { throw new Error('rate limit service unavailable'); } };
  const failing = envWith({ RL_GLOBAL: broken, RL_JOBS: broken });
  for (let i = 0; i < PROD.RL_JOBS.limit + 5; i++) assert.equal((await call(failing, '/job-search?q=b' + i)).status, 200);
  assert.equal(calls.jsearch, 2 * (PROD.RL_JOBS.limit + 5));
});
