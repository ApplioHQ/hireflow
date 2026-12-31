// JSearch (RapidAPI) quota handling: the health probe, job search and salary share one
// small quota. Driven through the real worker fetch() handler with an in-memory KV and a
// stubbed fetch; no request leaves the process and no real key is used.
// Run: node --test tests/worker-jsearch-quota.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'applio-jsearch-'));
const modPath = join(dir, 'worker.mjs');
writeFileSync(modPath, readFileSync(join(here, '..', 'worker', 'worker.js'), 'utf8'));
// The worker keeps an in-isolate copy of the cooldown, so each env gets its own module
// instance (a fresh "isolate"); tests that need one isolate reuse the same env.
let isolates = 0;
const freshWorker = async () => (await import(pathToFileURL(modPath).href + '?isolate=' + (++isolates))).default;

const SECRET = 'test-secret-not-real';
const KEY = 'test-jsearch-key-not-real';

function memKV(seed = {}) {
  const m = new Map(Object.entries(seed).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
  return {
    m,
    async get(k, type) { const v = m.has(k) ? m.get(k) : null; if (v == null) return null; return type === 'json' ? JSON.parse(v) : v; },
    async put(k, v) { m.set(k, typeof v === 'string' ? v : JSON.stringify(v)); },
    async delete(k) { m.delete(k); },
    async list({ prefix = '' } = {}) { return { keys: [...m.keys()].filter(k => k.startsWith(prefix)).sort().map(name => ({ name })), list_complete: true }; },
  };
}
async function sign(payload) {
  const enc = new TextEncoder();
  const b64 = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const body = b64(enc.encode(JSON.stringify(payload)));
  const key = await crypto.subtle.importKey('raw', enc.encode(SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return body + '.' + b64(await crypto.subtle.sign('HMAC', key, enc.encode(body)));
}
const adminToken = () => sign({ email: 'admin@example.test', role: 'admin', exp: Math.floor(Date.now() / 1000) + 3600 });
async function call(env, path, { method = 'GET', body, auth = true } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (auth) headers.Authorization = 'Bearer ' + await adminToken();
  const res = await env.__worker.fetch(new Request('https://api.example.test' + path, { method, headers, body: body ? JSON.stringify(body) : undefined }), env);
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}

const JOBS = { status: 'OK', data: { jobs: [{ job_title: 'Synthetic Engineer', employer_name: 'Example Co', job_city: 'Austin', job_state: 'TX', job_apply_link: 'https://jobs.example.test/1' }] } };
const ADZ = { count: 1, results: [{ title: 'Synthetic Analyst', company: { display_name: 'Example Ltd' }, location: { display_name: 'Austin, TX' }, redirect_url: 'https://adzuna.example.test/1' }] };

// jsearch: a function (url) -> { status, headers?, body? } (body may be a raw string).
// Adzuna search answers ADZ with adzunaSearch status; its categories check, adzunaCheck.
function stubFetch(jsearch, { adzunaCheck = 200, adzunaSearch = 200 } = {}) {
  const real = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, opts = {}) => {
    const u = String(input && input.url ? input.url : input);
    calls.push({ url: u, headers: opts.headers || {} });
    if (u.includes('jsearch.p.rapidapi.com')) {
      const r = jsearch(u);
      const b = typeof r.body === 'string' ? r.body : r.body !== undefined ? JSON.stringify(r.body) : 'limited';
      return new Response(b, { status: r.status, headers: r.headers || {} });
    }
    if (u.includes('api.adzuna.com') && u.includes('/search/')) return new Response(adzunaSearch === 200 ? JSON.stringify(ADZ) : 'err', { status: adzunaSearch });
    if (u.includes('api.adzuna.com') && u.includes('/categories')) return new Response('{"results":[]}', { status: adzunaCheck });
    return new Response('{}', { status: 500 });
  };
  return { calls, js: () => calls.filter(c => c.url.includes('jsearch.p.rapidapi.com')), restore: () => { globalThis.fetch = real; } };
}
const QUOTA_GONE = { 'x-rate-limit-rapid-free-plans-hard-limit-limit': '200', 'x-rate-limit-rapid-free-plans-hard-limit-remaining': '0', 'x-rate-limit-rapid-free-plans-hard-limit-reset': String(8 * 86400) };
const RATE_ONLY = { 'x-ratelimit-requests-limit': '200', 'x-ratelimit-requests-remaining': '57' };
const freshCrons = () => { const t = String(Date.now()); return { 'sentry:cron:weekly_win': t, 'sentry:cron:review_nudge': t, 'sentry:cron:testimonial_followup': t }; };
const env = async (seed = {}, extra = {}) => ({ __worker: await freshWorker(), JWT_SECRET: SECRET, ALLOWED_ORIGIN: '*', HIREFLOW_KV: memKV({ ...freshCrons(), ...seed }), JSEARCH_KEY: KEY, ADZUNA_APP_ID: 'test-id', ADZUNA_APP_KEY: 'test-key', ...extra });
const probe = async (e) => (await call(e, '/admin/sentry/run', { method: 'POST' })).body.report.checks.find(c => c.name === 'jsearch');

test('monthly quota 429 on job search: user gets Adzuna results, cooldown is set to the quota reset, and the next search skips JSearch', async (t) => {
  const f = stubFetch(() => ({ status: 429, headers: QUOTA_GONE })); t.after(f.restore);
  const e = await env();
  const r = await call(e, '/job-search?q=engineer&location=Austin', { auth: false });
  assert.equal(r.status, 200);
  assert.equal(r.body.source, 'adzuna');
  assert.equal(r.body.results[0].title, 'Synthetic Analyst');
  assert.equal(f.js().length, 1);
  const cd = JSON.parse(e.HIREFLOW_KV.m.get('jsearch:cooldown'));
  assert.equal(cd.kind, 'quota');
  assert.equal(cd.remaining, 0);
  assert.equal(cd.limit, 200);
  assert.ok(cd.until - Date.now() > 7.9 * 86400e3 && cd.until - Date.now() <= 8 * 86400e3 + 1000, 'cooldown follows the reset header');

  const r2 = await call(e, '/job-search?q=designer', { auth: false });
  assert.equal(r2.status, 200);
  assert.equal(r2.body.source, 'adzuna');
  assert.equal(f.js().length, 1, 'no second JSearch call while the quota is spent');
});

test('rate-limit 429 (quota left) backs off briefly, not for the month', async (t) => {
  const f = stubFetch(() => ({ status: 429, headers: RATE_ONLY })); t.after(f.restore);
  const e = await env();
  await call(e, '/job-search?q=engineer', { auth: false });
  const cd = JSON.parse(e.HIREFLOW_KV.m.get('jsearch:cooldown'));
  assert.equal(cd.kind, 'rate');
  const waitS = (cd.until - Date.now()) / 1000;
  assert.ok(waitS > 60 && waitS <= 120, 'short backoff: ' + waitS);
});

test('Retry-After wins over defaults, clamped to at least 60s', async (t) => {
  const f = stubFetch(() => ({ status: 429, headers: { ...RATE_ONLY, 'retry-after': '5' } })); t.after(f.restore);
  const e = await env();
  await call(e, '/job-search?q=engineer', { auth: false });
  const waitS = (JSON.parse(e.HIREFLOW_KV.m.get('jsearch:cooldown')).until - Date.now()) / 1000;
  assert.ok(waitS > 55 && waitS <= 60, String(waitS));
});

test('429 with no quota headers is reported as an unknown limit with a 6h backoff', async (t) => {
  const f = stubFetch(() => ({ status: 429 })); t.after(f.restore);
  const e = await env();
  await call(e, '/job-search?q=engineer', { auth: false });
  const cd = JSON.parse(e.HIREFLOW_KV.m.get('jsearch:cooldown'));
  assert.equal(cd.kind, 'unknown');
  assert.ok(Math.abs((cd.until - Date.now()) / 1000 - 6 * 3600) < 5);
});

test('without Adzuna, a JSearch 429 is an honest 503 and later searches do not call JSearch', async (t) => {
  const f = stubFetch(() => ({ status: 429, headers: QUOTA_GONE })); t.after(f.restore);
  const e = await env({}, { ADZUNA_APP_ID: undefined, ADZUNA_APP_KEY: undefined });
  const r = await call(e, '/job-search?q=engineer', { auth: false });
  assert.equal(r.status, 503);
  assert.match(r.body.error, /provider's limit/);
  assert.doesNotMatch(r.body.error, /minute/, 'no promise of a one-minute recovery');
  const r2 = await call(e, '/job-search?q=engineer', { auth: false });
  assert.equal(r2.status, 503);
  assert.equal(f.js().length, 1);
});

test('JSearch 5xx, 400, 401/403 and network errors fall back to Adzuna without starting a cooldown', async (t) => {
  let mode = 502;
  const f = stubFetch(() => { if (mode === 'throw') throw new Error('network'); return { status: mode }; }); t.after(f.restore);
  const e = await env();
  let r = await call(e, '/job-search?q=engineer', { auth: false });
  assert.equal(r.body.source, 'adzuna');
  for (mode of [400, 401, 403, 'throw']) {
    r = await call(e, '/job-search?q=engineer', { auth: false });
    assert.equal(r.status, 200, String(mode));
    assert.equal(r.body.source, 'adzuna', String(mode));
  }
  assert.equal(e.HIREFLOW_KV.m.has('jsearch:cooldown'), false, 'only a 429 starts the cooldown');
  assert.equal(JSON.parse(e.HIREFLOW_KV.m.get('jsearch:last')).ok, false);
});

test('a healthy JSearch call is used, tagged, and recorded with remaining quota', async (t) => {
  const f = stubFetch(() => ({ status: 200, body: JOBS, headers: { 'x-ratelimit-requests-limit': '200', 'x-ratelimit-requests-remaining': '150' } })); t.after(f.restore);
  const e = await env();
  const r = await call(e, '/job-search?q=engineer', { auth: false });
  assert.equal(r.status, 200);
  assert.equal(r.body.source, 'jsearch');
  assert.equal(r.body.results[0].title, 'Synthetic Engineer');
  const last = JSON.parse(e.HIREFLOW_KV.m.get('jsearch:last'));
  assert.equal(last.ok, true);
  assert.equal(last.remaining, 150);
  assert.equal(last.source, 'job-search');
});

test('probe spends no quota when a recent real call exists, and reports it as evidence', async (t) => {
  const f = stubFetch(() => ({ status: 200, body: JOBS })); t.after(f.restore);
  const e = await env({ 'jsearch:last': { at: Date.now() - 3600e3, status: 200, ok: true, source: 'job-search', limit: 200, remaining: 150 } });
  for (let i = 0; i < 5; i++) {
    const c = await probe(e);
    assert.equal(c.status, 'ok');
    assert.match(c.message, /Last real call OK .*150 of 200 requests left/);
  }
  assert.equal(f.js().length, 0, '5 probe runs, zero JSearch requests');
});

test('probe during a quota cooldown spends nothing; fallback search evidence is distinct from the categories check', async (t) => {
  const cd = { at: Date.now() - 60e3, until: Date.now() + 8 * 86400e3, kind: 'quota', limit: 200, remaining: 0, source: 'job-search' };
  let f = stubFetch(() => ({ status: 200, body: JOBS }));
  // No fallback search yet: Adzuna's categories check is reported as only that.
  let c = await probe(await env({ 'jsearch:cooldown': cd }));
  assert.equal(c.status, 'warn');
  assert.match(c.message, /^HTTP 429 since .* UTC: monthly quota used up \(0 of 200 left\); JSearch skipped for 8 days\. Adzuna fallback configured; Adzuna API answered this run's categories check \(ok\), but no fallback search has run yet, so fallback search is unverified$/);
  assert.doesNotMatch(c.message, /falls back to Adzuna:/);
  // A real fallback search worked.
  c = await probe(await env({ 'jsearch:cooldown': cd, 'jsearch:fallback:adzuna': { at: Date.now() - 600e3, ok: true, status: 200 } }));
  assert.equal(c.status, 'warn');
  assert.match(c.message, /Job search falls back to Adzuna: last fallback search response OK, possibly cached \(.* UTC\); salary skips JSearch$/);
  // A real fallback search failed: down, even though the categories check passes.
  c = await probe(await env({ 'jsearch:cooldown': cd, 'jsearch:fallback:adzuna': { at: Date.now() - 600e3, ok: false, status: 502 } }));
  assert.equal(c.status, 'fail');
  assert.match(c.message, /Adzuna fallback search failed: HTTP 502 .*job search unavailable$/);
  // Fallback evidence older than 24h is not used.
  c = await probe(await env({ 'jsearch:cooldown': cd, 'jsearch:fallback:adzuna': { at: Date.now() - 25 * 3600e3, ok: true, status: 200 } }));
  assert.match(c.message, /fallback search is unverified$/);
  assert.equal(f.js().length, 0);
  f.restore();

  // Adzuna credentials present but its check fails, and no fallback evidence.
  f = stubFetch(() => ({ status: 200, body: JOBS }), { adzunaCheck: 401 }); t.after(f.restore);
  c = await probe(await env({ 'jsearch:cooldown': cd }));
  assert.equal(c.status, 'fail');
  assert.match(c.message, /Adzuna fallback configured but its check reported fail \(HTTP 401\): job search likely unavailable$/);

  c = await probe(await env({ 'jsearch:cooldown': cd }, { ADZUNA_APP_ID: undefined, ADZUNA_APP_KEY: undefined }));
  assert.equal(c.status, 'fail');
  assert.match(c.message, /No Adzuna fallback configured: job search unavailable$/);
  assert.equal(f.js().length, 0);
  for (const k of ['fallback']) assert.equal(k in c, false, 'internal field not stored');
});

test('probe with no evidence runs one live search; a 429 there starts the same cooldown, and the next runs stay quiet', async (t) => {
  const f = stubFetch(() => ({ status: 429, headers: QUOTA_GONE })); t.after(f.restore);
  const e = await env();
  let c = await probe(e);
  assert.equal(c.status, 'warn');
  assert.match(c.message, /monthly quota used up.*fallback search is unverified/);
  for (let i = 0; i < 10; i++) c = await probe(e);
  assert.equal(c.status, 'warn');
  assert.equal(f.js().length, 1, '11 probe runs (55 minutes of cron) cost one request');
  const sent = f.js()[0].headers['x-rapidapi-key'];
  assert.equal(sent, KEY);
  assert.equal(JSON.stringify(c).includes(KEY), false, 'key never appears in the report');
});

test('when the cooldown ends, the next real search tries JSearch again (recovery needs real evidence)', async (t) => {
  let st = 429;
  const f = stubFetch(() => st === 429 ? { status: 429, headers: RATE_ONLY } : { status: 200, body: JOBS }); t.after(f.restore);
  const e = await env();
  await call(e, '/job-search?q=engineer', { auth: false });
  assert.ok(e.HIREFLOW_KV.m.get('jsearch:cooldown'));
  // Three minutes later the 2-minute rate cooldown has ended (KV TTL and the in-isolate copy).
  const realNow = Date.now, skew = 180e3;
  Date.now = () => realNow() + skew; t.after(() => { Date.now = realNow; });
  e.HIREFLOW_KV.m.delete('jsearch:cooldown');
  st = 200;
  const r = await call(e, '/job-search?q=engineer', { auth: false });
  assert.equal(r.body.source, 'jsearch');
  assert.equal((await probe(e)).status, 'ok');
});

test('a non-limit failure is re-checked live after 6h, not replayed forever and not every 5 minutes', async (t) => {
  const f = stubFetch(() => ({ status: 200, body: JOBS })); t.after(f.restore);
  let c = await probe(await env({ 'jsearch:last': { at: Date.now() - 3600e3, status: 500, ok: false } }));
  assert.equal(c.status, 'fail');
  assert.equal(f.js().length, 0);
  c = await probe(await env({ 'jsearch:last': { at: Date.now() - 7 * 3600e3, status: 500, ok: false } }));
  assert.equal(c.status, 'ok');
  assert.equal(f.js().length, 1);
});

test('salary: JSearch is skipped during a cooldown, and a 429 from salary starts it', async (t) => {
  const f = stubFetch(() => ({ status: 429, headers: QUOTA_GONE })); t.after(f.restore);
  const AI = { run: async () => ({ response: '{"low":50000,"median":60000,"high":70000,"currency":"USD"}' }) };
  const noAdz = { ADZUNA_APP_ID: undefined, ADZUNA_APP_KEY: undefined, AI };
  const e = await env({}, noAdz);
  await call(e, '/ai/salary', { method: 'POST', body: { role: 'Synthetic Engineer', location: 'Austin, TX' } });
  assert.equal(f.js().length, 1);
  assert.equal(JSON.parse(e.HIREFLOW_KV.m.get('jsearch:cooldown')).source, 'salary');
  await call(e, '/ai/salary', { method: 'POST', body: { role: 'Synthetic Designer', location: 'Austin, TX' } });
  assert.equal(f.js().length, 1, 'second lookup skips JSearch');
});

// ---- Review follow-ups -------------------------------------------------------

test('a 200 with a bad body is a failure: job search falls back, salary moves on, and the probe does not report OK', async (t) => {
  for (const body of ['not json', { status: 'ERROR', message: 'synthetic' }]) {
    const f = stubFetch(() => ({ status: 200, body }));
    const e = await env();
    const r = await call(e, '/job-search?q=engineer', { auth: false });
    assert.equal(r.status, 200);
    assert.equal(r.body.source, 'adzuna');
    const last = JSON.parse(e.HIREFLOW_KV.m.get('jsearch:last'));
    assert.equal(last.ok, false);
    const c = await probe(e);
    assert.equal(c.status, 'fail');
    assert.match(c.message, /Last call failed: HTTP 200 with an unexpected body/);
    assert.equal(f.js().length, 1, 'the probe replays the failure instead of spending a call');
    f.restore();
  }
  const f = stubFetch(() => ({ status: 200, body: 'not json' })); t.after(f.restore);
  const AI = { run: async () => ({ response: '{"low":50000,"median":60000,"high":70000,"currency":"USD"}' }) };
  const e = await env({}, { ADZUNA_APP_ID: undefined, ADZUNA_APP_KEY: undefined, AI });
  await call(e, '/ai/salary', { method: 'POST', body: { role: 'Synthetic Engineer', location: 'Austin, TX' } });
  assert.equal(JSON.parse(e.HIREFLOW_KV.m.get('jsearch:last')).ok, false);
});

test('KV writes failing: a 429 is still honored in-isolate, and the probe spends at most one call', async (t) => {
  let st = 429;
  const f = stubFetch(() => st === 429 ? { status: 429, headers: QUOTA_GONE } : { status: 200, body: JOBS }); t.after(f.restore);
  const e = await env();
  e.HIREFLOW_KV.put = async () => { throw new Error('KV write limit'); };
  for (let i = 0; i < 5; i++) assert.equal((await call(e, '/job-search?q=engineer', { auth: false })).body.source, 'adzuna');
  for (let i = 0; i < 5; i++) await call(e, '/admin/sentry/run', { method: 'POST' }).catch(() => {});
  assert.equal(f.js().length, 1, '5 searches + 5 probe runs cost one JSearch call');

  st = 200;
  const e2 = await env();
  e2.HIREFLOW_KV.put = async () => { throw new Error('KV write limit'); };
  const codes = [];
  for (let i = 0; i < 5; i++) { const r = await call(e2, '/admin/sentry/run', { method: 'POST' }); codes.push(r.status); }
  assert.equal(f.js().length, 2, 'one live probe, then later runs skip it');
});

test('KV reads failing: the probe skips the live call and says why', async (t) => {
  const f = stubFetch(() => ({ status: 200, body: JOBS })); t.after(f.restore);
  const e = await env();
  const get = e.HIREFLOW_KV.get.bind(e.HIREFLOW_KV);
  e.HIREFLOW_KV.get = async (k, ty) => { if (k.startsWith('jsearch:')) throw new Error('KV down'); return get(k, ty); };
  const c = await probe(e);
  assert.equal(c.status, 'warn');
  assert.match(c.message, /state unavailable .*live probe skipped to protect the quota/);
  assert.equal(f.js().length, 0);
});

test('an edge-cache hit is not recorded as fresh evidence', async (t) => {
  const f = stubFetch(() => ({ status: 200, body: JOBS, headers: { 'cf-cache-status': 'HIT' } })); t.after(f.restore);
  const e = await env();
  const r = await call(e, '/job-search?q=engineer', { auth: false });
  assert.equal(r.body.source, 'jsearch');
  assert.equal(e.HIREFLOW_KV.m.has('jsearch:last'), false);
});

test('JSearch limited and Adzuna search also failing: the user sees the error, and the probe reports job search down', async (t) => {
  const f = stubFetch(() => ({ status: 429, headers: QUOTA_GONE }), { adzunaSearch: 500 }); t.after(f.restore);
  const e = await env();
  const r = await call(e, '/job-search?q=engineer', { auth: false });
  assert.equal(r.status, 502);
  assert.match(r.body.error, /Job search failed/);
  assert.equal(JSON.parse(e.HIREFLOW_KV.m.get('jsearch:fallback:adzuna')).ok, false);
  const c = await probe(e);
  assert.equal(c.status, 'fail');
  assert.match(c.message, /Adzuna fallback search failed: HTTP 502/);
});

test('fallback evidence is written at most every 10 minutes while the outcome is unchanged', async (t) => {
  const f = stubFetch(() => ({ status: 429, headers: QUOTA_GONE })); t.after(f.restore);
  const e = await env();
  await call(e, '/job-search?q=a', { auth: false });
  const first = e.HIREFLOW_KV.m.get('jsearch:fallback:adzuna');
  for (let i = 0; i < 5; i++) await call(e, '/job-search?q=b' + i, { auth: false });
  assert.equal(e.HIREFLOW_KV.m.get('jsearch:fallback:adzuna'), first);
});

test('Retry-After as an HTTP-date is honored for a rate limit', async (t) => {
  const date = new Date(Date.now() + 300e3).toUTCString();
  const f = stubFetch(() => ({ status: 429, headers: { ...RATE_ONLY, 'retry-after': date } })); t.after(f.restore);
  const e = await env();
  await call(e, '/job-search?q=engineer', { auth: false });
  const waitS = (JSON.parse(e.HIREFLOW_KV.m.get('jsearch:cooldown')).until - Date.now()) / 1000;
  assert.ok(waitS > 240 && waitS <= 301, String(waitS));
});

test('a short Retry-After cannot shorten a spent monthly quota; a huge reset is clamped to 31 days', async (t) => {
  let h = { ...QUOTA_GONE, 'retry-after': '1' };
  const f = stubFetch(() => ({ status: 429, headers: h })); t.after(f.restore);
  let e = await env();
  await call(e, '/job-search?q=engineer', { auth: false });
  let waitS = (JSON.parse(e.HIREFLOW_KV.m.get('jsearch:cooldown')).until - Date.now()) / 1000;
  assert.ok(Math.abs(waitS - 8 * 86400) < 5, String(waitS));
  h = { ...QUOTA_GONE, 'x-rate-limit-rapid-free-plans-hard-limit-reset': String(Math.floor(Date.now() / 1000)) };
  e = await env();
  await call(e, '/job-search?q=engineer', { auth: false });
  waitS = (JSON.parse(e.HIREFLOW_KV.m.get('jsearch:cooldown')).until - Date.now()) / 1000;
  assert.ok(Math.abs(waitS - 31 * 86400) < 5, String(waitS));
});

test('after a cooldown ends, the probe re-checks live once instead of replaying the old 429; recovery comes from that evidence', async (t) => {
  let st = 200;
  const f = stubFetch(() => st === 200 ? { status: 200, body: JOBS } : { status: 429, headers: QUOTA_GONE }); t.after(f.restore);
  // Rate cooldown over 2 minutes ago, 429 record 5 minutes old: no 6h "Down" replay.
  let e = await env({ 'jsearch:last': { at: Date.now() - 300e3, status: 429, ok: false } });
  let c = await probe(e);
  assert.equal(c.status, 'ok');
  assert.equal(f.js().length, 1);
  c = await probe(e);
  assert.equal(c.status, 'ok');
  assert.equal(f.js().length, 1, 'then the stored OK is used');
  // Monthly quota still spent when re-checked: one call, then quiet again.
  st = 429;
  e = await env({ 'jsearch:last': { at: Date.now() - 9 * 86400e3, status: 429, ok: false } });
  for (let i = 0; i < 4; i++) c = await probe(e);
  assert.notEqual(c.status, 'ok');
  assert.equal(f.js().length, 2);
});

test('a limited (degraded) result does not resolve the open incident; a real OK does', async (t) => {
  const f = stubFetch(() => ({ status: 200, body: JOBS })); t.after(f.restore);
  const incKey = 'sentry:incident:1798545351144:jsearch';
  const inc = { service: 'jsearch', status: 'fail', message: 'HTTP 429', detectedAt: 1798545351144, lastSeenAt: 1798545351144, occurrences: 412, resolvedAt: null };
  const cd = { at: Date.now() - 60e3, until: Date.now() + 8 * 86400e3, kind: 'quota', limit: 200, remaining: 0, source: 'probe' };
  const e = await env({ [incKey]: inc, 'sentry:open:jsearch': incKey, 'jsearch:cooldown': cd, 'jsearch:fallback:adzuna': { at: Date.now() - 60e3, ok: true, status: 200 } });
  const c = await probe(e);
  assert.equal(c.status, 'warn');
  assert.equal(JSON.parse(e.HIREFLOW_KV.m.get(incKey)).resolvedAt, null);
  assert.equal(e.HIREFLOW_KV.m.get('sentry:open:jsearch'), incKey);
  const view = (await call(e, '/admin/sentry')).body;
  assert.match(JSON.stringify(view), /open_record_now_degraded/);

  e.HIREFLOW_KV.m.delete('jsearch:cooldown');
  e.HIREFLOW_KV.m.set('jsearch:last', JSON.stringify({ at: Date.now() - 60e3, status: 200, ok: true, source: 'job-search' }));
  assert.equal((await probe(e)).status, 'ok');
  assert.ok(JSON.parse(e.HIREFLOW_KV.m.get(incKey)).resolvedAt);
});

test('a cooldown with no working fallback counts on every run, so the incident opens', async (t) => {
  const f = stubFetch(() => ({ status: 200, body: JOBS })); t.after(f.restore);
  const cd = { at: Date.now() - 60e3, until: Date.now() + 8 * 86400e3, kind: 'quota', limit: 200, remaining: 0, source: 'job-search' };
  const e = await env({ 'jsearch:cooldown': cd }, { ADZUNA_APP_ID: undefined, ADZUNA_APP_KEY: undefined });
  await probe(e);
  await new Promise(r => setTimeout(r, 5));
  await probe(e);
  assert.equal(JSON.parse(e.HIREFLOW_KV.m.get('sentry:consecutive_fail:jsearch')).count, 2);
  assert.ok(e.HIREFLOW_KV.m.get('sentry:open:jsearch'), 'incident opened');
  assert.equal(f.js().length, 0);
});

test('a probe network error or timeout is stored, so the live probe is retried after 6h, not every run', async (t) => {
  const f = stubFetch(() => { throw new Error('timeout'); }); t.after(f.restore);
  const e = await env();
  let c = await probe(e);
  assert.equal(c.status, 'fail');
  for (let i = 0; i < 5; i++) c = await probe(e);
  assert.equal(c.status, 'fail');
  assert.match(c.message, /no response \(network error or timeout\)/);
  assert.equal(f.js().length, 1);
});
test('malformed Adzuna fallback is rejected and recorded failed', async (t) => {
  const old = globalThis.fetch;
  globalThis.fetch = async (input) => { const url = String(input?.url || input); if (url.includes('jsearch.p.rapidapi.com')) return new Response('limited', { status: 429, headers: QUOTA_GONE }); if (url.includes('api.adzuna.com') && url.includes('/search/')) return new Response('{}', { status: 200, headers: { 'cf-cache-status': 'HIT' } }); return new Response('{}', { status: 500 }); };
  t.after(() => { globalThis.fetch = old; });
  const e = await env();
  const res = await call(e, '/job-search?q=engineer', { auth: false });
  assert.equal(res.status, 502);
  const fb = JSON.parse(e.HIREFLOW_KV.m.get('jsearch:fallback:adzuna'));
  assert.equal(fb.ok, false);
  assert.equal(fb.status, 502);
  });
test('Adzuna requests use the documented content-type parameter (search fallback and salary histogram)', async (t) => {
  const f = stubFetch(() => ({ status: 429, headers: QUOTA_GONE })); t.after(f.restore);
  const e = await env();
  const r = await call(e, '/job-search?q=Synthetic%20Engineer&location=Austin', { auth: false });
  assert.equal(r.status, 200);
  await call(e, '/ai/salary', { method: 'POST', body: { role: 'Synthetic Engineer', location: 'Austin, TX' } });
  const adz = f.calls.filter(c => c.url.includes('api.adzuna.com') && !c.url.includes('/categories'));
  assert.ok(adz.some(c => c.url.includes('/search/')), 'fallback search called Adzuna');
  assert.ok(adz.some(c => c.url.includes('/histogram')), 'salary called the Adzuna histogram');
  for (const c of adz) {
    const q = new URL(c.url).searchParams;
    assert.equal(q.get('content-type'), 'application/json', c.url.split('?')[0]);
    assert.equal(q.has('content_type'), false, c.url.split('?')[0]);
  }
});
