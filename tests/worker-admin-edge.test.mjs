// Edge cases for admin analytics, cohorts, first-use writers, monitoring and
// delete, driven through the real worker fetch() handler with synthetic KV only.
// The KV mock follows the documented binding contract where it matters:
// get(string[]) takes at most 100 keys and resolves to a Map (missing -> null),
// list() pages at 1000 keys, one write per key per second (429 otherwise), and
// every call counts as one operation (limit: 1000 per invocation).
// Run: node --test tests/worker-admin-edge.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'applio-edge-'));
const modPath = join(dir, 'worker.mjs');
writeFileSync(modPath, readFileSync(join(here, '..', 'worker', 'worker.js'), 'utf8'));
const worker = (await import(pathToFileURL(modPath).href)).default;

const SECRET = 'test-secret-not-real';
const realNow = Date.now;
const at = (iso) => Date.parse(iso);
const DAY = 86400000;

// put/delete attempts, counted on entry (a no-op or failing write still counts).
const writes = (kv) => kv.stats.puts + kv.stats.deletes;
function kvMock(seed = {}, opt = {}) {
  const m = new Map(Object.entries(seed).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
  const lastWrite = new Map();
  const stats = { ops: 0, gets: 0, bulkGets: 0, bulkKeys: 0, lists: 0, puts: 0, deletes: 0, inflight: 0, peak: 0, e413: 0, gInflight: 0, getPeak: 0, bInflight: 0, bulkPeak: 0 };
  const fail = opt.fail || (() => false);
  const BULK_RESPONSE_LIMIT = 25 * 1024 * 1024;   // documented: larger bulk responses fail with 413
  const kv = {
    m, stats,
    async get(k, type) {
      stats.ops++;
      // peak = every call in flight (get + list); getPeak = gets only; bulkPeak = bulk gets only.
      const bulk = Array.isArray(k) && !opt.noBulk;
      stats.inflight++; stats.gInflight++; if (bulk) stats.bInflight++;
      stats.peak = Math.max(stats.peak, stats.inflight); stats.getPeak = Math.max(stats.getPeak, stats.gInflight); stats.bulkPeak = Math.max(stats.bulkPeak, stats.bInflight);
      try { if (opt.latencyMs) await new Promise(r => setTimeout(r, opt.latencyMs)); return await this._get(k, type); }
      finally { stats.inflight--; stats.gInflight--; if (bulk) stats.bInflight--; }
    },
    async _get(k, type) {
      if (Array.isArray(k)) {
        if (opt.noBulk) { stats.gets++; return null; }   // pre-bulk runtime: array coerced to one missing key
        if (k.length > 100) throw new Error('KV GET_BULK failed: too many keys');
        stats.bulkGets++; stats.bulkKeys += k.length;
        if (fail('bulk', k)) throw new Error('KV GET_BULK failed: 500');
        const bytes = k.reduce((n, x) => n + (m.has(x) ? m.get(x).length : 0), 0);
        if (bytes > BULK_RESPONSE_LIMIT) { stats.e413++; throw new Error('KV GET_BULK failed: 413 Request Entity Too Large'); }
        // Map in reverse order: callers must look values up by key, not position.
        return new Map([...k].reverse().map(x => [x, m.has(x) ? m.get(x) : null]));
      }
      stats.gets++;
      if (fail('get', k)) throw new Error('KV GET failed: 500');
      const v = m.has(k) ? m.get(k) : null;
      return v == null ? null : type === 'json' ? JSON.parse(v) : v;
    },
    async put(k, v) {
      stats.ops++; stats.puts++;
      if (fail('put', k)) throw new Error('KV PUT failed: 500');
      if (opt.writeRate) {
        const now = Date.now();
        if (lastWrite.has(k) && now - lastWrite.get(k) < 1000) throw new Error('KV PUT failed: 429 Too Many Requests');
        lastWrite.set(k, now);
      }
      m.set(k, typeof v === 'string' ? v : JSON.stringify(v));
    },
    async delete(k) { stats.ops++; stats.deletes++; if (fail('delete', k)) throw new Error('KV DELETE failed: 500'); m.delete(k); },
    async list({ prefix = '', limit = 1000, cursor } = {}) {
      stats.ops++; stats.lists++;
      stats.inflight++; stats.peak = Math.max(stats.peak, stats.inflight);
      try { if (opt.latencyMs) await new Promise(r => setTimeout(r, opt.latencyMs)); } finally { stats.inflight--; }
      const all = [...m.keys()].filter(k => k.startsWith(prefix)).sort();
      const start = cursor ? Number(cursor) : 0;
      const keys = all.slice(start, start + Math.min(limit, 1000)).map(name => ({ name }));
      const done = start + keys.length >= all.length;
      return { keys, list_complete: done, cursor: done ? undefined : String(start + keys.length) };
    },
  };
  return kv;
}
const b64 = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
async function sign(payload) {
  const enc = new TextEncoder();
  const body = b64(enc.encode(JSON.stringify(payload)));
  const key = await crypto.subtle.importKey('raw', enc.encode(SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return body + '.' + b64(await crypto.subtle.sign('HMAC', key, enc.encode(body)));
}
const tokenFor = (email, role) => sign({ email, ...(role ? { role } : {}), exp: Math.floor(Date.now() / 1000) + 3600 });
// Delete requests carry the row's deleteRef, as the current admin page does (from the list
// response); legacy: true sends none, like an older page.
const { createHash: _ch } = await import('node:crypto');
const deleteRef = (email) => _ch('sha256').update('delete-ref:user:' + String(email).trim().toLowerCase()).digest('hex').slice(0, 16);
async function call(env, path, { method = 'GET', body, token, legacy } = {}) {
  if (path === '/admin/users/delete' && body && !legacy && !('ref' in body) && body.email) body = { ...body, ref: deleteRef(body.email) };
  const headers = { 'Content-Type': 'application/json' };
  if (token !== null) headers.Authorization = 'Bearer ' + (token || await tokenFor('admin@example.test', 'admin'));
  const res = await worker.fetch(new Request('https://api.example.test' + path, { method, headers, body: body ? JSON.stringify(body) : undefined }), env);
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}
const envOf = (kv, extra = {}) => ({ JWT_SECRET: SECRET, ALLOWED_ORIGIN: '*', HIREFLOW_KV: kv, ...extra });
const setClock = (t, ms) => { let now = ms; Date.now = () => now; t.after(() => { Date.now = realNow; }); return (d) => { now += d; return now; }; };
const strip = (d) => { const c = structuredClone(d); delete c.quality.generatedAt; return c; };

// ---------------------------------------------------------------- bulk reads

function bigSeed({ users = 0, profiles = 0, onboarding = 0, countries = 0, cities = 0, days = 0, now }) {
  const seed = {};
  for (let i = 0; i < users; i++) seed[`user:u${i}@example.test`] = { email: `u${i}@example.test`, createdAt: now - (i % 90) * DAY, aiUsed: i % 3 === 0, features: i % 4 ? {} : { download_pdf: 1 } };
  for (let i = 0; i < profiles; i++) seed[`profile:u${i}@example.test`] = { company: i % 5 ? '' : 'Acme', targetRole: i % 2 ? 'Engineer' : '' };
  for (let i = 0; i < onboarding; i++) seed[`onboarding:u${i}@example.test`] = { stage: i % 2 ? 'Actively applying' : 'Actively applying now' };
  const cc = Array.from({ length: countries }, (_, i) => String.fromCharCode(65 + (i % 26)) + String.fromCharCode(65 + Math.floor(i / 26)));
  for (let d = 0; d < days; d++) {
    const day = new Date(now - d * DAY).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
    for (const c of cc) seed[`stats:pv:geo:country:${c}:${day}`] = '1';
    for (let i = 0; i < cities; i++) seed[`stats:pv:geo:city:City${i}, US:${day}`] = '1';
  }
  for (const c of cc) seed[`stats:pv:geo:country:${c}`] = String(days);
  for (let i = 0; i < cities; i++) seed[`stats:pv:geo:city:City${i}, US`] = String(days);
  return seed;
}

test('bulk and single-get runtimes give identical analytics (pagination, malformed and vanished records, reversed Map order)', async (t) => {
  const NOW = at('2027-01-20T20:00:00Z'); setClock(t, NOW);
  const seed = bigSeed({ users: 2300, profiles: 1200, onboarding: 1100, countries: 30, cities: 20, days: 10, now: NOW });
  seed['user:broken@example.test'] = '{not json';
  seed['onboarding:broken@example.test'] = '[1,2]';
  seed['stats:pv:geo:country:USA'] = '9';               // malformed: 3-letter code
  seed['stats:pv:geo:country:US:not-a-date'] = '9';     // malformed suffix
  const a = kvMock(seed), b = kvMock(seed, { noBulk: true });
  // Listed but gone by the time it is read (list-vs-get visibility).
  const vanish = (kv) => { const list = kv.list.bind(kv); kv.list = async (o) => { const r = await list(o); if (o.prefix === 'user:') kv.m.delete('user:u5@example.test'); return r; }; };
  vanish(a); vanish(b);
  const ra = await call(envOf(a), '/admin/analytics');
  const rb = await call(envOf(b), '/admin/analytics');
  assert.equal(ra.status, 200); assert.equal(rb.status, 200);
  assert.deepEqual(strip(ra.body), strip(rb.body), 'same result with and without bulk reads');
  assert.equal(ra.body.total, 2299, '2300 synthetic users, one vanished, malformed skipped');
  assert.equal(ra.body.visitorGeo.country.USA, undefined, 'malformed country key ignored');
  assert.equal(ra.body.visitorGeo.country.AA, 10);
  assert.ok(a.stats.ops < 1000, `bulk ops ${a.stats.ops} under the 1,000 per-invocation limit`);
  assert.ok(a.stats.bulkGets > 0 && a.stats.bulkKeys / a.stats.bulkGets <= 100);
});

test('geo: per-day keys are filtered by name, last-7 is today plus 6 prior New York days', async (t) => {
  const NOW = at('2027-01-20T04:30:00Z');   // 23:30 on Jan 19 in New York
  setClock(t, NOW);
  const seed = { 'stats:pv:geo:country:US': '100', 'stats:pv:geo:city:Austin, US': '7' };
  for (const day of ['2027-01-19', '2027-01-13', '2027-01-12', '2027-01-20']) seed[`stats:pv:geo:country:US:${day}`] = '1';
  seed['stats:pv:geo:city:Austin, US:2027-01-19'] = '1';
  const kv = kvMock(seed);
  const { body: d } = await call(envOf(kv), '/admin/analytics');
  assert.equal(d.visitorGeo.country.US, 100);
  assert.equal(d.visitorGeo.countryLast7.US, 2, 'Jan 19 and Jan 13 count; Jan 12 is day 8; Jan 20 is tomorrow in NY');
  assert.deepEqual(d.visitorGeo.city, { 'Austin, US': 7 }, 'daily city keys never reported as cities');
});

test('a failed KV read makes the endpoint fail, never return zeros', async (t) => {
  setClock(t, at('2027-01-20T20:00:00Z'));
  const kv = kvMock({ 'user:a@example.test': { email: 'a@example.test', createdAt: Date.now() }, 'testimonial:a@example.test': { quote: 'q' } }, { fail: (kind) => kind === 'bulk' });
  const r = await call(envOf(kv), '/admin/analytics');
  assert.equal(r.status, 500);
  assert.ok(r.body.error);
  const t2 = await call(envOf(kv), '/admin/testimonials');
  assert.equal(t2.status, 500, 'testimonials failure is an error, not "none yet"');
});

test('bulk reads: repeated 413 splits, peak in-flight calls bounded across splits and fallback, errors not masked', async (t) => {
  setClock(t, at('2027-01-20T20:00:00Z'));
  const big = (n, bytes) => { const o = {}; for (let i = 0; i < n; i++) o[`testimonial:t${String(i).padStart(4, '0')}@example.test`] = { quote: 'q' + i, updatedAt: i, pad: 'x'.repeat(bytes) }; return o; };
  // 1 MB values through the jobs scan (counts only): 100 keys (~100 MB) -> 50 -> 25 -> 13.
  const jobs = {};
  let expectJobs = 0;
  for (let i = 0; i < 150; i++) { const n = (i % 3) + 1; expectJobs += n; jobs[`jobs:u${String(i).padStart(4, '0')}@example.test`] = { jobs: Array.from({ length: n }, (_, j) => ({ id: j })), pad: 'x'.repeat(1024 * 1024) }; }
  let kv = kvMock(jobs, { latencyMs: 2 });
  let r = await call(envOf(kv), '/admin/analytics');
  assert.equal(r.status, 200);
  assert.equal(r.body.outcomes.jobTrackerUsers, 150, 'every record read once');
  assert.equal(r.body.outcomes.jobTrackerJobsTotal, expectJobs, 'values matched to their own keys');
  const splitAnalytics = r.body;
  assert.ok(kv.stats.e413 >= 6, 'repeated 413s: ' + kv.stats.e413);
  assert.ok(kv.stats.bulkPeak <= 6, 'bulk gets in flight ' + kv.stats.bulkPeak);
  assert.ok(kv.stats.ops < 1000, 'operations ' + kv.stats.ops);
  t.diagnostic(`1MB x 150 jobs: ops=${kv.stats.ops} bulk=${kv.stats.bulkGets} 413s=${kv.stats.e413} bulkPeak=${kv.stats.bulkPeak} getPeak=${kv.stats.getPeak} wholePeak=${kv.stats.peak}`);

  // Pre-bulk runtime fallback: single gets, still bounded.
  kv = kvMock(big(450, 10), { noBulk: true, latencyMs: 2 });
  r = await call(envOf(kv), '/admin/testimonials');
  assert.equal(r.status, 200);
  assert.equal(r.body.testimonials.length, 450);
  assert.ok(kv.stats.getPeak <= 6, 'fallback gets in flight ' + kv.stats.getPeak + ' (this endpoint makes no other gets)');
  t.diagnostic(`fallback 450 keys: ops=${kv.stats.ops} getPeak=${kv.stats.getPeak} wholePeak=${kv.stats.peak} (one op per key: ~1000 keys is the ceiling on such a runtime)`);

  // Same data through a pre-bulk single-get runtime: identical counts.
  const kvSingle = kvMock(jobs, { noBulk: true });
  const rs = await call(envOf(kvSingle), '/admin/analytics');
  assert.equal(rs.status, 200, JSON.stringify(rs.body));
  assert.deepEqual(strip(rs.body), strip(splitAnalytics), 'split path and single-get path agree');

  // Non-413 failure inside a split is a real error.
  let calls = 0;
  kv = kvMock(big(200, 1024 * 1024), { fail: (kind, k) => kind === 'bulk' && k.length < 20 && ++calls === 3 });
  r = await call(envOf(kv), '/admin/testimonials');
  assert.equal(r.status, 500);
  assert.match(r.body.error, /500/);
});

test('scale: analytics with 5,000 users stays under the 1,000-operation limit with bounded concurrency', async (t) => {
  const NOW = at('2027-01-20T20:00:00Z'); setClock(t, NOW);
  const seed = bigSeed({ users: 5000, profiles: 4000, onboarding: 3500, countries: 60, cities: 200, days: 120, now: NOW });
  for (let i = 0; i < 1500; i++) seed[`jobs:u${i}@example.test`] = { jobs: [{ id: 1 }] };
  for (let i = 0; i < 2000; i++) seed[`consent:u${i}@example.test`] = { research: { status: true } };
  const kv = kvMock(seed, { latencyMs: 1 });
  const t0 = performance.now();
  const r = await call(envOf(kv), '/admin/analytics');
  const ms = performance.now() - t0;
  assert.equal(r.status, 200);
  assert.equal(r.body.total, 5000);
  assert.ok(kv.stats.ops < 1000, 'operations ' + kv.stats.ops);
  assert.ok(kv.stats.bulkPeak <= 6, 'bulk gets in flight ' + kv.stats.bulkPeak);
  t.diagnostic(`5000 users, ${Object.keys(seed).length} keys: ops=${kv.stats.ops} lists=${kv.stats.lists} bulk=${kv.stats.bulkGets} singles=${kv.stats.gets} bulkPeak=${kv.stats.bulkPeak} getPeak=${kv.stats.getPeak} wholePeak(incl. lists)=${kv.stats.peak} wall=${ms.toFixed(0)}ms (1ms mock latency)`);
});

test('limiter is per request: overlapping requests on one binding do not share a queue; a failing request stops early and does not affect the other', async (t) => {
  const NOW = at('2027-01-20T20:00:00Z'); setClock(t, NOW);
  const seed = bigSeed({ users: 1500, profiles: 900, onboarding: 800, now: NOW });
  for (let i = 0; i < 600; i++) seed[`jobs:u${i}@example.test`] = { jobs: [{ id: 1 }] };
  let failNext = false;
  const kv = kvMock(seed, { latencyMs: 3, fail: (kind, k) => { if (failNext && kind === 'bulk' && k[0].startsWith('user:')) { failNext = false; return true; } return false; } });
  const env = envOf(kv);
  const solo = await call(env, '/admin/analytics');
  const soloOps = kv.stats.ops, soloPeak = kv.stats.peak;
  kv.stats.ops = 0; kv.stats.peak = 0;
  const [a, b] = await Promise.all([call(env, '/admin/analytics'), call(env, '/admin/analytics')]);
  assert.equal(a.status, 200); assert.equal(b.status, 200);
  assert.deepEqual(strip(a.body), strip(solo.body)); assert.deepEqual(strip(b.body), strip(solo.body));
  assert.ok(kv.stats.peak > soloPeak, `overlapping requests run side by side (peak ${kv.stats.peak} vs solo ${soloPeak}), not behind one global queue`);
  assert.ok(kv.stats.peak <= 2 * soloPeak);
  kv.stats.ops = 0;
  failNext = true;
  const [bad, good] = await Promise.all([call(env, '/admin/analytics'), call(env, '/admin/analytics')]);
  const statuses = [bad.status, good.status].sort();
  assert.deepEqual(statuses, [200, 500], 'exactly one request failed');
  const ok = bad.status === 200 ? bad : good;
  assert.deepEqual(strip(ok.body), strip(solo.body), 'the other request is complete and correct');
  assert.ok(kv.stats.ops < 2 * soloOps, `failing request stopped early: ${kv.stats.ops} ops vs ${2 * soloOps} for two full runs`);
  t.diagnostic(`solo ops=${soloOps} wholePeak=${soloPeak}; overlap wholePeak=${kv.stats.peak} bulkPeak=${kv.stats.bulkPeak}`);
});

test('fail-fast: 413s never poison a request; a terminal error stops queued work in its own request only', async (t) => {
  const NOW = at('2027-01-20T20:00:00Z'); setClock(t, NOW);
  const seed = {};
  for (let i = 0; i < 400; i++) seed[`jobs:u${String(i).padStart(4, '0')}@example.test`] = { jobs: [{ id: i }], pad: 'x'.repeat(600 * 1024) };
  let poison = 0;
  const kv = kvMock(seed, { latencyMs: 3, fail: (kind, k) => poison > 0 && kind === 'bulk' && k.length <= 25 && poison-- === 1 });
  const env = envOf(kv);
  const solo = await call(env, '/admin/analytics');
  assert.equal(solo.status, 200);
  assert.equal(solo.body.outcomes.jobTrackerUsers, 400);
  assert.ok(kv.stats.e413 > 0, 'this run needed 413 splits: ' + kv.stats.e413);
  const soloOps = kv.stats.ops;
  kv.stats.ops = 0; kv.stats.peak = 0; kv.stats.bulkGets = 0;
  poison = 1;                     // the next small bulk read fails terminally (500)
  const [x, y] = await Promise.all([call(env, '/admin/analytics'), call(env, '/admin/analytics')]);
  assert.deepEqual([x.status, y.status].sort(), [200, 500]);
  const good = x.status === 200 ? x : y;
  assert.deepEqual(strip(good.body), strip(solo.body), 'overlapping request unaffected, despite its own 413 splits');
  assert.ok(kv.stats.ops < 2 * soloOps, `failed request skipped its queued calls: ${kv.stats.ops} < ${2 * soloOps}`);
  assert.ok(kv.stats.bulkPeak <= 12, 'two requests, six bulk gets each at most: ' + kv.stats.bulkPeak);
  t.diagnostic(`solo ops=${soloOps}; two overlapping (one failing) ops=${kv.stats.ops}; bulkPeak=${kv.stats.bulkPeak} wholePeak(incl. lists)=${kv.stats.peak}`);
});

// ---------------------------------------------------------------- writers

const AI_STUB = { run: async () => ({ response: '{"improved":"ok"}' }) };
test('first-use writers: set once, never backfilled, only by real export events', async (t) => {
  const tick = setClock(t, at('2027-01-05T15:00:00Z'));
  const kv = kvMock({
    'user:new@example.test': { email: 'new@example.test', createdAt: at('2027-01-05T14:00:00Z') },
    'user:legacy@example.test': { email: 'legacy@example.test', createdAt: at('2026-10-01T14:00:00Z'), aiUsed: true, features: { download_pdf: 3 } },
  });
  const env = envOf(kv, { AI: AI_STUB });
  const tNew = await tokenFor('new@example.test'), tLeg = await tokenFor('legacy@example.test');
  const get = (e) => JSON.parse(kv.m.get('user:' + e));

  await call(env, '/track', { method: 'POST', token: tNew, body: { name: 'template_select', meta: { variant: 'harvard' } } });
  assert.equal(get('new@example.test').firstExportAt, undefined, 'non-export event');
  const t1 = tick(1000);
  await call(env, '/track', { method: 'POST', token: tNew, body: { name: 'export_print' } });
  assert.equal(get('new@example.test').firstExportAt, t1);
  tick(60000);
  await call(env, '/track', { method: 'POST', token: tNew, body: { name: 'download_pdf' } });
  await call(env, '/track', { method: 'POST', token: tNew, body: { name: 'export_gdoc' } });
  assert.equal(get('new@example.test').firstExportAt, t1, 'later exports on any path keep the first time');

  const t2 = tick(1000);
  assert.equal((await call(env, '/ai/improve', { method: 'POST', token: tNew, body: { text: 'Led a team.' } })).status, 200);
  assert.equal(get('new@example.test').firstAiAt, t2);
  tick(60000);
  await call(env, '/ai/improve', { method: 'POST', token: tNew, body: { text: 'Led a team.' } });
  assert.equal(get('new@example.test').firstAiAt, t2);

  await call(env, '/track', { method: 'POST', token: tLeg, body: { name: 'download_pdf' } });
  await call(env, '/ai/improve', { method: 'POST', token: tLeg, body: { text: 'Led a team.' } });
  const leg = get('legacy@example.test');
  assert.equal(leg.firstExportAt, undefined, 'legacy exporter is not given an invented first-export time');
  assert.equal(leg.firstAiAt, undefined, 'legacy AI user is not given an invented first-use time');
});

test('KV race (documented limit): an AI request rewrites the user it read earlier, so a concurrent export write can be lost', async (t) => {
  setClock(t, at('2027-01-05T15:00:00Z'));
  const kv = kvMock({ 'user:r@example.test': { email: 'r@example.test', createdAt: at('2027-01-05T14:00:00Z') } });
  let release;
  const gate = new Promise(r => { release = r; });
  const env = envOf(kv, { AI: { run: async () => { await gate; return { response: '{"improved":"ok"}' }; } } });
  const tok = await tokenFor('r@example.test');
  const aiCall = call(env, '/ai/improve', { method: 'POST', token: tok, body: { text: 'Led a team.' } });
  await new Promise(r => setTimeout(r, 20));           // AI request has read the user and is waiting on the model
  await call(env, '/track', { method: 'POST', token: tok, body: { name: 'download_pdf' } });
  assert.ok(JSON.parse(kv.m.get('user:r@example.test')).firstExportAt, 'export recorded');
  release(); await aiCall;
  const u = JSON.parse(kv.m.get('user:r@example.test'));
  assert.ok(u.firstAiAt, 'AI use recorded');
  assert.equal(u.firstExportAt, undefined, 'export flag and time lost to the last write: why "no record" is not "no event"');
  assert.equal((u.features || {}).download_pdf, undefined);
});

// ---------------------------------------------------------------- cohorts

test('7-day cohort: recorded / unknown / no-record, timestamp validity, window edges and maturity', async (t) => {
  const NOW = at('2027-01-20T20:00:00Z');   // Wed Jan 20, 15:00 New York
  setClock(t, NOW);
  const ny = (s) => at(s + '-05:00');       // New York standard time
  const U = (email, o) => ({ ['user:' + email + '@example.test']: { email: email + '@example.test', ...o } });
  const base = ny('2027-01-05T10:00:00');   // Tue Jan 5: mature (day 8 = Jan 13)
  const kv = kvMock({
    ...U('boundary', { createdAt: ny('2027-01-02T09:00:00'), features: { export_print: 1 }, firstExportAt: ny('2027-01-02T10:00:00') }),
    ...U('preboundary', { createdAt: ny('2026-12-30T09:00:00'), aiUsed: true }),
    ...U('oldfloor', { createdAt: ny('2026-11-01T09:00:00'), aiUsed: true, firstAiAt: ny('2026-12-01T09:00:00') }),
    ...U('a_day3', { createdAt: base, aiUsed: true, firstAiAt: base + 3 * DAY }),
    ...U('b_after', { createdAt: base, aiUsed: true, firstAiAt: base + 9 * DAY }),
    ...U('c_flag_no_ts', { createdAt: base, aiUsed: true }),
    ...U('d_after_and_missing', { createdAt: base, aiUsed: true, firstAiAt: base + 9 * DAY, features: { export_gdoc: 1 } }),
    ...U('e_nothing', { createdAt: base }),
    ...U('f_presignup', { createdAt: base, aiUsed: true, firstAiAt: base - 2 * DAY }),
    ...U('g_future', { createdAt: base, aiUsed: true, firstAiAt: NOW + DAY }),
    ...U('h_corrupt', { createdAt: base, aiUsed: true, firstAiAt: 'abc' }),
    ...U('i_export_day0', { createdAt: base, features: { download_pdf: 1 }, firstExportAt: base + 60000 }),
    // Signed up 23:30 Jan 5 NY (04:30 UTC Jan 6): day 7 = Jan 12 NY.
    ...U('j_edge_in', { createdAt: ny('2027-01-05T23:30:00'), aiUsed: true, firstAiAt: ny('2027-01-12T23:59:00') }),
    ...U('k_edge_out', { createdAt: ny('2027-01-05T23:30:00'), aiUsed: true, firstAiAt: ny('2027-01-13T00:01:00') }),
    // Maturity edges (week of Jan 11): Jan 12 + 8 = today -> mature; Jan 13 -> young.
    ...U('m_mature_today', { createdAt: ny('2027-01-12T09:00:00') }),
    ...U('n_young', { createdAt: ny('2027-01-13T09:00:00'), aiUsed: true, firstAiAt: ny('2027-01-13T10:00:00') }),
    ...U('nodate', { aiUsed: true }),
  });
  const { body: d } = await call(envOf(kv), '/admin/analytics');
  const q = d.quality;
  assert.equal(q.cohortMeta.firstObservedTimestamp, ny('2027-01-02T10:00:00'), 'pre-floor 2026-12-01 timestamp does not move the boundary');
  assert.equal(q.cohortMeta.invalidTimestamps, 4, 'pre-floor, pre-signup, future, corrupt');
  assert.match(q.cohortMeta.definition, /lower bound/);
  const wk = (w) => q.cohorts.find(c => c.week === w);
  const w4 = wk('2027-01-04');
  assert.equal(w4.signups, 11);
  assert.equal(w4.mature, 11);
  assert.equal(w4.d7TimedEligible, 11);
  assert.equal(w4.activatedD7, 3, 'a_day3, i_export_day0, j_edge_in');
  assert.equal(w4.activationUnknownD7, 5, 'c (flag, no ts), d (export flag, no ts; AI after window), f, g, h (invalid ts)');
  assert.equal(w4.noRecordedEventD7, 3, 'b_after, e_nothing, k_edge_out: not proven non-events');
  assert.equal(w4.recordedActivationD7Share, Math.round(3 / 11 * 1000) / 10, 'recorded / all eligible (lower bound)');
  assert.equal('activatedD7Rate' in w4, false, 'no "activation rate" that drops unknowns');
  const w11 = wk('2027-01-11');
  assert.equal(w11.signups, 2);
  assert.equal(w11.mature, 1, 'Jan 12 signup is mature on Jan 20; Jan 13 is not');
  assert.equal(w11.activatedD7, 0, 'young user is not counted even though they activated');
  assert.equal(w11.noRecordedEventD7, 1);
  const w28 = wk('2026-12-28');
  assert.equal(w28.mature, 2);
  assert.equal(w28.d7TimedEligible, 0, 'users created before the first observed timestamp (incl. the user who produced it) are outside the timed cohort');
  assert.equal(w28.recordedActivationD7Share, null, 'no eligible users -> unknown, not 0%');
  assert.equal(q.usersMissingCreatedAt, 1);
});

test('7-day return: day 7 counts, day 8 does not, truncated history and pre-NY days are unknown; DST week is 7 calendar days', async (t) => {
  const NOW = at('2027-03-25T16:00:00Z'); setClock(t, NOW);
  const ny = (s, off = '-04:00') => at(s + off);
  const U = (email, o) => ({ ['user:' + email + '@example.test']: { email: email + '@example.test', ...o } });
  // DST starts Sun Mar 14 2027. Signup Mar 10 (EST); day 7 = Mar 17 (EDT).
  const c = ny('2027-03-10T09:00:00', '-05:00');
  const sixty = Array.from({ length: 60 }, (_, i) => new Date(at('2027-03-11T12:00:00Z') + i * DAY).toISOString().slice(0, 10));
  const kv = kvMock({
    ...U('r7', { createdAt: c, days: ['2027-03-10', '2027-03-17'] }),
    ...U('r8', { createdAt: c, days: ['2027-03-10', '2027-03-18'] }),
    ...U('r0', { createdAt: c, days: ['2027-03-10'] }),
    ...U('trunc', { createdAt: c, days: sixty.slice(0, 60).map((d, i) => i === 0 ? '2027-03-12' : d) }),
  });
  const { body: d } = await call(envOf(kv), '/admin/analytics');
  const w = d.quality.cohorts.find(x => x.week === '2027-03-08');
  assert.equal(w.mature, 4);
  assert.equal(w.returnedD7, 1, 'r7 only');
  assert.equal(w.returnUnknown, 1, 'a full 60-day history starting after signup may have dropped days 1-7');
  assert.equal(w.d7Eligible, 3);
  assert.equal(w.returnD7Rate, Math.round(1 / 3 * 1000) / 10);
});

// ---------------------------------------------------------------- monitoring

const OK_ENV = { ADZUNA_APP_ID: 'x', ADZUNA_APP_KEY: 'y', RESEND_API_KEY: 'test-not-real', AI: { run: async () => ({ response: 'ok' }) } };
function stubFetch(statusFor) {
  const real = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    const u = String(url); calls.push(u);
    const st = statusFor(u);
    if (st === 'throw') throw new Error('network down');
    // JSearch answers with its jobs-list shape; a 200 without one is treated as a failure.
    return new Response(u.includes('jsearch.p.rapidapi.com') ? '{"status":"OK","data":{"jobs":[]}}' : '{}', { status: st });
  };
  return { calls, restore: () => { globalThis.fetch = real; } };
}
const freshCrons = (now) => ({ 'sentry:cron:weekly_win': String(now), 'sentry:cron:review_nudge': String(now), 'sentry:cron:testimonial_followup': String(now) });
const run = (env) => call(env, '/admin/sentry/run', { method: 'POST' });
const blsIncidentKeys = (kv) => [...kv.m.keys()].filter(k => k.startsWith('sentry:incident:') && k.endsWith(':bls'));

test('every probe failure is attributed to its own service', async (t) => {
  setClock(t, at('2027-01-20T20:00:00Z'));
  // Billing is retired, so there is no Stripe probe (asserted below).
  const hosts = { resend: 'api.resend.com', google_oauth: 'accounts.google.com', linkedin_oauth: 'linkedin.com',
    adzuna: 'api.adzuna.com', bls: 'api.bls.gov', jsearch: 'jsearch.p.rapidapi.com', browser_rendering: 'api.cloudflare.com', static_site: 'appliohq.com' };
  for (const [svc, host] of Object.entries(hosts)) {
    const f = stubFetch(u => u.includes(host) ? 'throw' : 200);
    try {
      const env = envOf(kvMock(freshCrons(Date.now())), { ...OK_ENV, STRIPE_SECRET_KEY: 'sk_test_x', JSEARCH_KEY: 'k', CF_BROWSER_RENDERING_ACCOUNT_ID: 'a', CF_BROWSER_RENDERING_TOKEN: 't' });
      const { body } = await run(env);
      const failing = body.report.checks.filter(c => c.status === 'fail').map(c => c.name);
      assert.deepEqual(failing, [svc], `${host} down -> only ${svc} fails`);
    } finally { f.restore(); }
  }
  // Probes that reject outside sentryProbe (their own KV reads) keep their names too.
  const f = stubFetch(() => 200); t.after(f.restore);
  const kv = kvMock(freshCrons(Date.now()), { fail: (kind, k) => kind === 'get' && (k === 'system:ai_disabled_until' || k === 'sentry:cron:weekly_win') });
  const { body } = await run(envOf(kv, OK_ENV));
  const failing = body.report.checks.filter(c => c.status === 'fail').map(c => c.name).sort();
  assert.deepEqual(failing, ['cron_health', 'system_flags']);
  const failAi = await run(envOf(kvMock(freshCrons(Date.now())), { ...OK_ENV, AI: { run: async () => { throw new Error('AI down'); } } }));
  assert.deepEqual(failAi.body.report.checks.filter(c => c.status === 'fail').map(c => c.name), ['workers_ai']);
  assert.equal(new Set(body.report.checks.map(c => c.name)).size, 12, 'twelve distinct names');
  // Even with a Stripe key still set, the sentry never probes or names Stripe.
  const fs2 = stubFetch(() => 200); t.after(fs2.restore);
  const withKey = await run(envOf(kvMock(freshCrons(Date.now())), { ...OK_ENV, STRIPE_SECRET_KEY: 'sk_test_x' }));
  assert.ok(!withKey.body.report.checks.some(c => c.name === 'stripe'), 'no stripe check');
  assert.ok(!fs2.calls.some(u => u.includes('api.stripe.com')), 'no call to api.stripe.com');
});

test('incidents: same-timestamp reruns do not double count; overlapping runs and an invisible open pointer reuse one incident', async (t) => {
  const tick = setClock(t, at('2027-01-20T20:00:00Z'));
  const f = stubFetch(u => u.includes('api.bls.gov') ? 500 : 200); t.after(f.restore);
  const kv = kvMock(freshCrons(Date.now()));
  const env = envOf(kv, OK_ENV);
  await run(env); tick(300000);
  await run(env);                                   // second failing check opens the incident
  assert.equal(blsIncidentKeys(kv).length, 1);
  let inc = JSON.parse(kv.m.get(blsIncidentKeys(kv)[0]));
  assert.equal(inc.occurrences, 2);
  await run(env);                                   // same clock: same evidence time
  inc = JSON.parse(kv.m.get(blsIncidentKeys(kv)[0]));
  assert.equal(inc.occurrences, 2, 'a rerun with the same check time is not a new occurrence');

  // Eventual consistency: a run in another location does not see the open pointer yet.
  tick(300000);
  kv.m.delete('sentry:open:bls');
  await run(env);
  assert.equal(blsIncidentKeys(kv).length, 1, 'key derived from the streak start, so the same incident is rewritten');
  inc = JSON.parse(kv.m.get(blsIncidentKeys(kv)[0]));
  assert.equal(inc.occurrences, 3);

  // Overlapping runs (cron + "Run check now") at the same instant.
  tick(300000);
  await Promise.all([run(env), run(env)]);
  assert.equal(blsIncidentKeys(kv).length, 1);
  inc = JSON.parse(kv.m.get(blsIncidentKeys(kv)[0]));
  assert.ok(inc.occurrences >= 3 && inc.occurrences <= 4, 'read-modify-write without atomicity: occurrences is approximate (' + inc.occurrences + ')');
  assert.equal(inc.service, 'bls');
});

test('KV races (documented limits): stale streak/pointer reads can delay detection or split one outage into two incidents; a racing failure can overwrite a recovery', async (t) => {
  const tick = setClock(t, at('2027-01-20T20:00:00Z'));
  let st = 500;
  const f = stubFetch(u => u.includes('api.bls.gov') ? st : 200); t.after(f.restore);
  const kv = kvMock(freshCrons(Date.now()));
  const env = envOf(kv, OK_ENV);
  // Per-run stale view: these keys read as they were in `snap` (another location's cache).
  const withStale = async (snap, fn) => {
    const get = kv.get;
    kv.get = async (k, ty) => (typeof k === 'string' && k in snap) ? snap[k] : get.call(kv, k, ty);
    try { return await fn(); } finally { kv.get = get; }
  };
  const T = Date.now();
  await run(env);                                            // A: fail #1, streak since T
  const streakA = kv.m.get('sentry:consecutive_fail:bls');
  tick(300000);
  await withStale({ 'sentry:consecutive_fail:bls': null, 'sentry:open:bls': null }, () => run(env));   // B: sees no streak
  assert.equal(blsIncidentKeys(kv).length, 0, 'two real failures, but B restarted the streak: detection delayed');
  tick(300000);
  await run(env);                                            // C: sees B's streak -> incident
  let keys = blsIncidentKeys(kv);
  assert.equal(keys.length, 1);
  assert.equal(JSON.parse(kv.m.get(keys[0])).detectedAt, T + 300000, 'detectedAt is the streak start this location saw, not the first failure (T)');
  tick(300000);
  await withStale({ 'sentry:consecutive_fail:bls': streakA, 'sentry:open:bls': null }, () => run(env));   // D: stale streak from A
  keys = blsIncidentKeys(kv);
  assert.equal(keys.length, 2, 'duplicate incident for one outage: not preventable without atomic storage');
  let v = (await call(env, '/admin/sentry')).body;
  let g = v.serviceGroups.find(x => x.service === 'bls');
  assert.equal(g.state, 'ongoing', 'status is still right: the latest fresh check fails');
  assert.equal(g.incidents, 2);

  // Late recovery racing a failure: R passes and resolves; F (stale read taken before R) fails and writes after.
  const openKey = kv.m.get('sentry:open:bls');
  const before = kv.m.get(openKey);
  const streakBefore = kv.m.get('sentry:consecutive_fail:bls');
  st = 200; kv.m.delete('sentry:probe_cache:bls'); tick(300000);
  await run(env);                                            // R
  assert.ok(JSON.parse(kv.m.get(openKey)).resolvedAt, 'R recorded the recovery');
  st = 500; tick(1000); kv.m.delete('sentry:probe_cache:bls');
  await withStale({ 'sentry:open:bls': openKey, [openKey]: before, 'sentry:consecutive_fail:bls': streakBefore }, () => run(env));   // F
  const after = JSON.parse(kv.m.get(openKey));
  assert.equal(after.resolvedAt, null, 'last write wins: the recovery record was overwritten by the racing failure');
  v = (await call(env, '/admin/sentry')).body;
  g = v.serviceGroups.find(x => x.service === 'bls');
  assert.equal(g.currentStatus, 'fail', 'shown as failing, which matches the newest evidence');
});

test('BLS: ok and 429 results are cached; failures are re-probed, never replayed as evidence', async (t) => {
  const tick = setClock(t, at('2027-01-20T20:00:00Z'));
  let st = 200;
  const f = stubFetch(u => u.includes('api.bls.gov') ? st : 200); t.after(f.restore);
  const kv = kvMock(freshCrons(Date.now()));
  const env = envOf(kv, OK_ENV);
  const bls = (b) => b.report.checks.find(c => c.name === 'bls');
  const blsCalls = () => f.calls.filter(u => u.includes('api.bls.gov')).length;
  await run(env); tick(300000); await run(env);
  assert.equal(blsCalls(), 1, 'ok result cached');
  kv.m.delete('sentry:probe_cache:bls');
  st = 429; tick(300000);
  let b = (await run(env)).body;
  assert.equal(bls(b).status, 'warn'); assert.match(bls(b).message, /quota/);
  tick(300000); b = (await run(env)).body;
  assert.equal(blsCalls(), 2, '429 cached: monitoring does not keep spending the quota');
  assert.equal(b.report.overallStatus, 'degraded', 'quota warning is visible, not hidden as ok');
  assert.equal(blsIncidentKeys(kv).length, 0, 'a quota warning is not an outage incident');
  kv.m.delete('sentry:probe_cache:bls');
  st = 503; tick(300000); await run(env); tick(300000); await run(env);
  assert.equal(blsCalls(), 4, 'each failing run probed live');
  assert.equal(kv.m.has('sentry:probe_cache:bls'), false);
  assert.equal(blsIncidentKeys(kv).length, 1);
});

test('stale or missing reports never read as healthy; late recovery is recorded with its evidence', async (t) => {
  const tick = setClock(t, at('2027-01-20T20:00:00Z'));
  let st = 500;
  const f = stubFetch(u => u.includes('api.bls.gov') ? st : 200); t.after(f.restore);
  const kv = kvMock(freshCrons(Date.now()));
  const env = envOf(kv, OK_ENV);
  let v = (await call(env, '/admin/sentry')).body;
  assert.equal(v.report, null); assert.equal(v.stale, true, 'never checked = stale/unknown');
  await run(env); tick(300000); await run(env);
  v = (await call(env, '/admin/sentry')).body;
  assert.equal(v.serviceGroups.find(g => g.service === 'bls').state, 'ongoing');
  tick(40 * 60000);                                  // cron stopped: no checks for 40 minutes
  v = (await call(env, '/admin/sentry')).body;
  assert.equal(v.stale, true);
  const g = v.serviceGroups.find(x => x.service === 'bls');
  assert.equal(g.state, 'open_record_status_unknown', 'no fresh check: neither "ongoing" nor "recovered"');
  assert.equal(g.currentStatus, 'unknown');
  st = 200; kv.m.delete('sentry:probe_cache:bls');
  const recoveredAt = tick(60000);
  await run(env);
  const inc = JSON.parse(kv.m.get(blsIncidentKeys(kv)[0]));
  assert.equal(inc.resolvedAt, recoveredAt);
  assert.equal(inc.resolvedBy.checkedAt, recoveredAt);
  assert.ok(inc.resolvedAt > inc.lastSeenAt, 'recovery time is the passing check, after the last failure');
  v = (await call(env, '/admin/sentry')).body;
  assert.equal(v.stale, false);
  assert.equal(v.serviceGroups.find(x => x.service === 'bls').state, 'resolved');
});

test('incident view reads at most the newest 500 records and says when it truncated', async (t) => {
  setClock(t, at('2027-01-20T20:00:00Z'));
  const seed = freshCrons(Date.now());
  for (let i = 0; i < 620; i++) seed[`sentry:incident:${1790000000000 + i}:kv`] = { service: 'kv', detectedAt: 1790000000000 + i, resolvedAt: 1790000000001 + i };
  const kv = kvMock(seed);
  const { body } = await call(envOf(kv), '/admin/sentry');
  assert.equal(body.incidentTotal, 620);
  assert.equal(body.incidentsRead, 500);
  assert.equal(body.truncated, true);
  assert.equal(body.incidents[0].detectedAt, 1790000000619, 'newest first');
  assert.ok(kv.stats.ops < 30, 'bounded: ' + kv.stats.ops + ' operations');
});

// ---------------------------------------------------------------- delete

test('delete: POST only, typed confirmation and admin role checked on every attempt, scope unchanged', async (t) => {
  setClock(t, at('2027-01-20T20:00:00Z'));
  const seed = { 'user:x@example.test': { email: 'x@example.test' }, 'resume:x@example.test': '{}', 'profile:x@example.test': {}, 'consent:x@example.test': {} };
  const kv = kvMock(seed);
  const env = envOf(kv);
  assert.equal((await call(env, '/admin/users/delete', { method: 'GET' })).status, 404, 'GET is not routed');
  assert.equal((await call(env, '/admin/users/delete', { method: 'POST', body: { email: 'x@example.test', confirm: 'x@example' } })).status, 400);
  assert.equal((await call(env, '/admin/users/delete', { method: 'POST', body: { email: 'x@example.test' } })).status, 400, 'cancelled dialog sends no confirm');
  assert.equal((await call(env, '/admin/users/delete', { method: 'POST', token: await tokenFor('u@example.test'), body: { email: 'x@example.test', confirm: 'x@example.test' } })).status, 403);
  assert.equal((await call(env, '/admin/users/delete', { method: 'POST', token: null, body: { email: 'x@example.test', confirm: 'x@example.test' } })).status, 401);
  assert.ok(kv.m.has('user:x@example.test') && kv.m.has('resume:x@example.test'), 'nothing deleted by refused attempts');
  assert.equal([...kv.m.keys()].filter(k => k.startsWith('audit:')).length, 0, 'refused attempts write no audit');
  const r = await call(env, '/admin/users/delete', { method: 'POST', body: { email: 'X@Example.test', confirm: ' x@example.test ' } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.deleted, ['resume', 'user']);
  assert.deepEqual(r.body.retained, ['profile', 'consent']);
  assert.ok(kv.m.has('profile:x@example.test') && kv.m.has('consent:x@example.test'), 'retained records untouched');
  const audits = [...kv.m.keys()].filter(k => k.startsWith('audit:'));
  assert.equal(audits.length, 2, 'started + completed');
  for (const k of audits) assert.equal(kv.m.get(k).includes('x@example.test'), false, 'no raw email in audit');
  assert.equal((await call(env, '/admin/users/delete', { method: 'POST', body: { email: 'x@example.test', confirm: 'x@example.test' } })).status, 404, 'second delete: nothing left');
});

test('delete failures: each step, safe retry, accurate audit, and a lost final audit write does not report a completed delete as failed', async (t) => {
  const tick = setClock(t, at('2027-01-20T20:00:00Z'));
  const mk = (failFn) => kvMock({ 'user:x@example.test': { email: 'x@example.test' }, 'resume:x@example.test': '{}' }, { fail: failFn, writeRate: true });
  const body = { email: 'x@example.test', confirm: 'x@example.test' };
  const audits = (kv) => [...kv.m.keys()].filter(k => k.startsWith('audit:')).map(k => [k, JSON.parse(kv.m.get(k))]);

  // 1. Audit "started" write fails: nothing deleted.
  let kv = mk((kind, k) => kind === 'put' && k.startsWith('audit:'));
  let r = await call(envOf(kv), '/admin/users/delete', { method: 'POST', body });
  assert.equal(r.status, 500);
  assert.ok(kv.m.has('user:x@example.test') && kv.m.has('resume:x@example.test'));

  // 2. Resume delete fails: account kept, partial audit, retry finishes.
  let failResume = true;
  kv = mk((kind, k) => kind === 'delete' && k === 'resume:x@example.test' && failResume);
  r = await call(envOf(kv), '/admin/users/delete', { method: 'POST', body });
  assert.equal(r.status, 500);
  assert.match(r.body.error, /resume: failed/);
  assert.ok(kv.m.has('user:x@example.test'), 'account kept so the request can be retried');
  assert.deepEqual(audits(kv).map(([k, v]) => v.outcome).sort(), ['partial', 'started']);
  failResume = false; tick(1500);
  r = await call(envOf(kv), '/admin/users/delete', { method: 'POST', body });
  assert.equal(r.status, 200);
  assert.equal(kv.m.has('user:x@example.test') || kv.m.has('resume:x@example.test'), false);

  // 3. User delete fails after resume is gone: retry still allowed (account exists).
  let failUser = true;
  kv = mk((kind, k) => kind === 'delete' && k === 'user:x@example.test' && failUser);
  r = await call(envOf(kv), '/admin/users/delete', { method: 'POST', body });
  assert.equal(r.status, 500);
  assert.match(r.body.error, /resume: deleted, user: failed/);
  failUser = false; tick(1500);
  r = await call(envOf(kv), '/admin/users/delete', { method: 'POST', body });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.steps, [{ name: 'resume', result: 'absent' }, { name: 'user', result: 'deleted' }]);

  // 4. Leftover resume only (earlier partial delete under the old order): still deletable.
  kv = mk(() => false); kv.m.delete('user:x@example.test');
  r = await call(envOf(kv), '/admin/users/delete', { method: 'POST', body });
  assert.equal(r.status, 200);
  assert.equal(kv.m.has('resume:x@example.test'), false);

  // 5. Final audit write fails after both deletes: success, flagged.
  kv = mk((kind, k) => kind === 'put' && /:completed$/.test(k));
  r = await call(envOf(kv), '/admin/users/delete', { method: 'POST', body });
  assert.equal(r.status, 200);
  assert.equal(r.body.auditRecorded, false);
  assert.deepEqual(audits(kv).map(([, v]) => v.outcome), ['started']);
});

test('delete: a partial delete whose outcome audit also fails reports both facts; retry then completes', async (t) => {
  const tick = setClock(t, at('2027-01-20T20:00:00Z'));
  let failing = true;
  const kv = kvMock({ 'user:x@example.test': { email: 'x@example.test' }, 'resume:x@example.test': '{}' },
    { fail: (kind, k) => failing && ((kind === 'delete' && k === 'user:x@example.test') || (kind === 'put' && /:partial$/.test(k))), writeRate: true });
  const body = { email: 'x@example.test', confirm: 'x@example.test' };
  let r = await call(envOf(kv), '/admin/users/delete', { method: 'POST', body });
  assert.equal(r.status, 500);
  assert.equal(r.body.partial, true);
  assert.equal(r.body.auditRecorded, false);
  assert.deepEqual(r.body.steps, [{ name: 'resume', result: 'deleted' }, { name: 'user', result: 'failed' }]);
  assert.match(r.body.error, /outcome audit entry was not saved/);
  const outcomes = () => [...kv.m.keys()].filter(k => k.startsWith('audit:')).map(k => JSON.parse(kv.m.get(k)).outcome).sort();
  assert.deepEqual(outcomes(), ['started'], 'only the start entry exists; no invented outcome');
  failing = false; tick(1500);
  r = await call(envOf(kv), '/admin/users/delete', { method: 'POST', body });
  assert.equal(r.status, 200);
  assert.equal(r.body.auditRecorded, true);
  assert.equal(kv.m.has('user:x@example.test'), false);
  assert.deepEqual(outcomes(), ['completed', 'started', 'started']);
});

// A copy of the worker with configured deploy dates.
let verifiedCopies = 0;
async function workerWithVerified(map) {
  const src = readFileSync(join(here, '..', 'worker', 'worker.js'), 'utf8');
  const marker = 'const ANALYTICS_DEPLOY_VERIFIED = {};';
  assert.ok(src.includes(marker));
  const p = join(dir, 'worker-verified-' + (++verifiedCopies) + '.mjs');
  writeFileSync(p, src.replace(marker, 'const ANALYTICS_DEPLOY_VERIFIED = ' + JSON.stringify(map) + ';'));
  return (await import(pathToFileURL(p).href)).default;
}
async function callWith(w, env, path) {
  const token = await tokenFor('admin@example.test', 'admin');
  const res = await w.fetch(new Request('https://api.test' + path, { headers: { Authorization: 'Bearer ' + token } }), env);
  return { status: res.status, body: await res.json() };
}
test('rollout: unverified code date gives a lower bound; a later verified deploy starts the cohort after it; returns before it stay approximate', async (t) => {
  setClock(t, at('2027-01-20T20:00:00Z'));
  const ny = (s) => Date.parse(s + '-05:00');
  const seed = {
    'user:admin@example.test': { email: 'admin@example.test', createdAt: ny('2026-06-01T09:00:00') },
    // firstTouch code date 2026-09-15; suppose the deploy really happened 2026-09-20.
    'user:a@example.test': { email: 'a@example.test', createdAt: ny('2026-09-16T09:00:00') },                          // pre-deploy, no field
    'user:b@example.test': { email: 'b@example.test', createdAt: ny('2026-09-20T09:00:00') },                          // deploy day: time unknown
    'user:c@example.test': { email: 'c@example.test', createdAt: ny('2026-09-22T09:00:00'), firstTouch: { ch: 'search' } },
    // Returns: signup 2027-01-05 with activity 2027-01-06; NY switch verified 2027-01-05.
    'user:r1@example.test': { email: 'r1@example.test', createdAt: ny('2027-01-05T09:00:00'), days: ['2027-01-05', '2027-01-06'] },
    'user:r2@example.test': { email: 'r2@example.test', createdAt: ny('2027-01-07T09:00:00'), days: ['2027-01-07', '2027-01-09'] },
  };
  const base = await call(envOf(kvMock(seed)), '/admin/analytics');
  assert.equal(base.status, 200);
  const ft0 = base.body.quality.coverage.find(c => c.key === 'firstTouch');
  assert.deepEqual([ft0.codeDate, ft0.deployVerified, ft0.cohortStart, ft0.eligible, ft0.withData, ft0.rolloutLowerBound, ft0.lowerBound], ['2026-09-15', null, '2026-09-15', 3 + 2, 1, true, true]);
  const wk0 = base.body.quality.cohorts.find(c => c.week === '2027-01-04');
  assert.equal(wk0.returnApproximate, 2, 'no verified NY deploy: every known return is approximate');
  assert.deepEqual(base.body.quality.cohortMeta.dayBucketsInNY, { codeDate: '2026-10-12', deployVerified: null, deployDateInvalid: null });

  const w = await workerWithVerified({ firstTouch: '2026-09-20', dayBucketsInNY: '2027-01-05', onboardingCompleteEvent: '2026-12-03' });
  const v = await callWith(w, envOf(kvMock(seed)), '/admin/analytics');
  assert.equal(v.status, 200);
  const ft = v.body.quality.coverage.find(c => c.key === 'firstTouch');
  assert.deepEqual([ft.codeDate, ft.deployVerified, ft.cohortStart, ft.rolloutLowerBound, ft.writeLossPossible, ft.lowerBound], ['2026-09-15', '2026-09-20', '2026-09-21', false, true, true],
    'verified rollout does not make a race-prone field exact');
  assert.equal(ft.eligible, 1 + 2, 'pre-deploy and deploy-day users leave the cohort (c, r1, r2)');
  assert.equal(v.body.quality.acquisition.since, '2026-09-21');
  const oc = v.body.quality.onboardingSameCohort;
  assert.deepEqual([oc.since, oc.lowerBound], ['2026-12-04', false]);
  const wk = v.body.quality.cohorts.find(c => c.week === '2027-01-04');
  assert.equal(wk.returnApproximate, 1, 'signup on the verified day is still approximate; after it is exact');
  assert.equal(wk.returnedD7, 2);
  const other = v.body.quality.coverage.find(c => c.key === 'selfReportedSource');
  assert.equal(other.rolloutLowerBound, true, 'keys without a verified date stay rollout lower bounds');
});

test('verified deploy dates: impossible, malformed, too-early and future dates are invalid and ignored; same-day, one-day zone slack and a past leap day are valid', async (t) => {
  const ny = (x) => Date.parse(x + '-05:00');
  const seed = { 'user:admin@example.test': { email: 'admin@example.test', createdAt: ny('2026-06-01T09:00:00') },
    'user:a@example.test': { email: 'a@example.test', createdAt: ny('2026-09-15T09:00:00') } };
  const cov = async (map) => {
    const w = await workerWithVerified(map);
    const r = await callWith(w, envOf(kvMock(seed)), '/admin/analytics');
    assert.equal(r.status, 200);
    return { by: Object.fromEntries(r.body.quality.coverage.map(c => [c.key, c])), q: r.body.quality };
  };
  const invalid = (c, k) => {
    assert.equal(c.deployVerified, null, k); assert.equal(c.cohortStart, c.codeDate, k + ' falls back to the code date');
    assert.equal(c.rolloutLowerBound, true, k); assert.ok(c.deployDateInvalid, k + ' reported as invalid');
  };

  setClock(t, at('2027-01-20T20:00:00Z'));   // NY today = 2027-01-20
  let { by, q } = await cov({
    firstTouch: '2026-09-15',             // same day as code: valid, cohort starts 09-16
    selfReportedSource: '2026-02-30',     // impossible civil date (Date.parse would normalize it)
    onboardingAnswers: '2026-8-30',       // malformed shape
    featureEvents: '2026-09-01',          // two days before its code date (09-03): too early in any zone
    onboardingCompleteEvent: '2026-11-30',// one day before code date 12-01: allowed zone slack
    outcomes: '2027-02-29',               // not a leap year
  });
  assert.deepEqual([by.firstTouch.deployVerified, by.firstTouch.cohortStart, by.firstTouch.rolloutLowerBound, by.firstTouch.deployDateInvalid], ['2026-09-15', '2026-09-16', false, null]);
  assert.equal(by.firstTouch.eligible, 0, 'the deploy-day user is excluded: deploy time within the day is unknown');
  invalid(by.selfReportedSource, 'impossible'); invalid(by.onboardingAnswers, 'malformed'); invalid(by.featureEvents, 'too early');
  assert.deepEqual([by.onboardingCompleteEvent.deployVerified, by.onboardingCompleteEvent.cohortStart, by.onboardingCompleteEvent.rolloutLowerBound, by.onboardingCompleteEvent.writeLossPossible], ['2026-11-30', '2026-12-01', false, true],
    'code dates are Central commit days; a code date read from a UTC timestamp can be one day late, so a deploy on the prior NY day is not rejected');
  assert.equal(q.outcomes.since, '2026-08-29', 'invalid outcomes date keeps the code date');

  // Today and future boundaries; a leap day that is still in the future.
  ({ by } = await cov({ firstTouch: '2027-01-20', selfReportedSource: '2027-01-21', featureEvents: '2028-02-29' }));
  assert.deepEqual([by.firstTouch.deployVerified, by.firstTouch.cohortStart], ['2027-01-20', '2027-01-21'], 'today is verifiable');
  invalid(by.selfReportedSource, 'tomorrow'); invalid(by.featureEvents, 'future leap day');

  // Clock moved past the leap day: now it is a valid verified date.
  setClock(t, at('2028-03-05T20:00:00Z'));
  ({ by } = await cov({ featureEvents: '2028-02-29' }));
  assert.deepEqual([by.featureEvents.deployVerified, by.featureEvents.cohortStart, by.featureEvents.rolloutLowerBound, by.featureEvents.writeLossPossible], ['2028-02-29', '2028-03-01', false, true]);
});

test('one report-time snapshot: a configured date that becomes valid mid-request (NY midnight) is judged once, consistently', async (t) => {
  const ny = (x) => Date.parse(x + '-05:00');
  const seed = { 'user:admin@example.test': { email: 'admin@example.test', createdAt: ny('2026-06-01T09:00:00') },
    'user:a@example.test': { email: 'a@example.test', createdAt: ny('2026-10-01T09:00:00'), features: { onboarding_complete: 1 } } };
  const w = await workerWithVerified({ firstTouch: '2027-01-20', onboardingCompleteEvent: '2027-01-20', dayBucketsInNY: '2027-01-20' });
  const T0 = at('2027-01-20T04:59:59Z');            // 23:59:59 on 2027-01-19 in New York
  let crossed = false;
  Date.now = () => crossed ? T0 + 2 * 3600000 : T0;  // after the first list() the wall clock is past NY midnight
  t.after(() => { Date.now = realNow; });
  const kv = kvMock(seed);
  const list = kv.list.bind(kv);
  kv.list = (...a) => { crossed = true; return list(...a); };
  const r = await callWith(w, envOf(kv), '/admin/analytics');
  assert.equal(r.status, 200);
  assert.ok(crossed, 'the clock really moved during the request');
  const q = r.body.quality;
  const ft = q.coverage.find(c => c.key === 'firstTouch'), oce = q.coverage.find(c => c.key === 'onboardingCompleteEvent');
  for (const c of [ft, oce]) {
    assert.equal(c.deployVerified, null, c.key + ': tomorrow at report time');
    assert.equal(c.deployDateInvalid, '2027-01-20');
    assert.equal(c.cohortStart, c.codeDate);
  }
  assert.equal(q.acquisition.since, ft.codeDate, 'acquisition agrees with coverage');
  assert.deepEqual([q.onboardingSameCohort.since, q.onboardingSameCohort.lowerBound], [oce.codeDate, true], 'same-cohort block agrees');
  assert.deepEqual(q.cohortMeta.dayBucketsInNY, { codeDate: '2026-10-12', deployVerified: null, deployDateInvalid: '2027-01-20' });
});

test('Sentry view: malformed or future checkedAt gives unknown age and stale; zero and valid ages are numbers', async (t) => {
  setClock(t, at('2027-01-20T20:00:00Z'));
  const now = Date.now();
  for (const [checkedAt, expect] of [['abc', null], ['', null], [true, null], [[now], null], [null, null], [now + 60000, null], [now, 0], [now - 60000, 60000], [now - 15 * 60000, 15 * 60000], [now - 15 * 60000 - 1, 15 * 60000 + 1]]) {
    const kv = kvMock({ 'sentry:latest': { overallStatus: 'ok', checkedAt, checks: [] } });
    const r = await call(envOf(kv), '/admin/sentry');
    assert.equal(r.status, 200);
    assert.equal(r.body.reportAgeMs, expect, 'checkedAt ' + JSON.stringify(checkedAt));
    assert.equal(r.body.stale, expect == null || expect > 15 * 60000, 'stale for ' + JSON.stringify(checkedAt));
    assert.equal(typeof r.body.staleAfterMs, 'number');
  }
});

// ---------------------------------------------------------------- counter metadata and AI repeat cohort

test('counterMeta: absent, valid zero, valid positive and invalid counter values are told apart; code dates are labeled as such', async (t) => {
  setClock(t, at('2027-01-20T20:00:00Z'));
  const user = { email: 'a@example.test', createdAt: Date.now() - 3 * DAY, aiUsed: true, aiUseCount: 3, aiFeatures: { tailor: 3 }, features: { download_pdf: 2, export_gdoc: 1 } };
  // No counters at all, user records only.
  let { body: d } = await call(envOf(kvMock({ 'user:a@example.test': user })), '/admin/analytics');
  assert.equal(d.counterMeta.aiTotal, 'absent');
  assert.deepEqual(d.counterMeta.aiActions, {});
  assert.deepEqual(d.counterMeta.features, {});
  assert.deepEqual(d.aiByAction, {}, 'absent counters contribute nothing');
  assert.equal(d.usersByFeature.tailor, 1, 'user-record counts are independent of counters');
  assert.equal(d.usersByNonAiFeature.download_pdf, 1);
  assert.equal(d.counterMeta.aiCodeDate, '2026-07-12');
  assert.equal(d.counterMeta.featureCodeDate, '2026-09-03');

  // Mixed: valid zero, valid positive and every invalid shape the reader could misparse.
  const seed = {
    'user:a@example.test': user,
    'stats:ai:total': '0',
    'stats:ai:action:tailor': '7', 'stats:ai:action:ats': '0',
    'stats:ai:action:analyze': '-5', 'stats:ai:action:improve': '12abc', 'stats:ai:action:letter': 'abc',
    'stats:ai:action:interview': '', 'stats:ai:action:assistant': '1.5', 'stats:ai:action:salary': 'Infinity',
    'stats:ai:action:skills': '007', 'stats:ai:action:win': ' 3', 'stats:ai:action:parse': '99999999999999999',
    'stats:feature:download_pdf': '4', 'stats:feature:export_gdoc': '0', 'stats:feature:export_print': 'NaN',
  };
  ({ body: d } = await call(envOf(kvMock(seed)), '/admin/analytics'));
  assert.equal(d.counterMeta.aiTotal, 'valid', 'stored "0" is a valid zero, not absent');
  assert.deepEqual(d.counterMeta.aiActions, {
    tailor: 'valid', ats: 'valid', analyze: 'invalid', improve: 'invalid', letter: 'invalid', interview: 'invalid',
    assistant: 'invalid', salary: 'invalid', skills: 'invalid', win: 'invalid', parse: 'invalid',
  });
  assert.deepEqual(d.counterMeta.features, { download_pdf: 'valid', export_gdoc: 'valid', export_print: 'invalid' });
  // The existing reader is unchanged: it still yields parseInt prefixes. The UI must rely on status.
  assert.equal(d.aiByAction.tailor, 7);
  assert.equal(d.aiByAction.analyze, -5);
  assert.equal(d.aiByAction.improve, 12);
  assert.equal('ats' in d.aiByAction, false, 'valid zero is still omitted from aiByAction');
});

test('AI repeat rate: one observed cohort (valid aiUseCount >= 1); legacy, inconsistent and malformed records are counted separately', async (t) => {
  setClock(t, at('2027-01-20T20:00:00Z'));
  const mk = (i, extra) => [`user:u${i}@example.test`, { email: `u${i}@example.test`, createdAt: Date.now() - 40 * DAY, ...extra }];
  const run = async (rows) => (await call(envOf(kvMock(Object.fromEntries(rows))), '/admin/analytics')).body;

  // Zero denominator: no counts at all, only legacy flags.
  let d = await run([mk(1, { aiUsed: true }), mk(2, { aiUsed: true })]);
  assert.equal(d.usedAi, 2);
  assert.equal(d.aiCounted, 0);
  assert.equal(d.aiRepeatRate, null, 'no cohort: unknown, not 0%');
  assert.equal(d.avgAiPerUser, null);
  assert.equal(d.aiUsedNoCount, 2);

  // Mixed records. The old formula (aiUseCount>=2 over aiUsed) would give 3/2 = 150% here.
  d = await run([
    mk(1, { aiUseCount: 2 }),                  // count without flag (differential lost write)
    mk(2, { aiUseCount: 5 }),                  // ditto
    mk(3, { aiUsed: true, aiUseCount: 4 }),
    mk(4, { aiUsed: true, aiUseCount: 1 }),
    mk(5, { aiUsed: true }),                   // legacy: flag, no count
    mk(6, { aiUseCount: '3' }),                // malformed: string
    mk(7, { aiUseCount: -2 }), mk(8, { aiUseCount: 1.5 }), mk(9, { aiUseCount: null }),
  ]);
  assert.equal(d.usedAi, 3);
  assert.equal(d.aiCounted, 4);
  assert.equal(d.aiRepeat, 3, 'numerator is a subset of the counted cohort');
  assert.ok(d.aiRepeat <= d.aiCounted);
  assert.equal(d.aiRepeatRate, 75);
  assert.equal(d.totalAiUses, 12);
  assert.equal(d.avgAiPerUser, 3);
  assert.equal(d.aiUsedNoCount, 1);
  assert.equal(d.aiCountNoFlag, 2);

  // Coherent records: plain ratio.
  d = await run([mk(1, { aiUsed: true, aiUseCount: 1 }), mk(2, { aiUsed: true, aiUseCount: 1 })]);
  assert.equal(d.aiRepeatRate, 0, 'a real 0% stays 0, not unknown');
  assert.equal(d.aiUsedNoCount, 0);
});

test('retention and activation rates: zero denominators are null (unknown), never 0%', async (t) => {
  setClock(t, at('2027-01-20T20:00:00Z'));
  let { body: d } = await call(envOf(kvMock({})), '/admin/analytics');
  assert.equal(d.total, 0);
  assert.equal(d.returnRate, null); assert.equal(d.stickiness, null); assert.equal(d.activationRate, null);
  assert.equal(d.activityCodeDate, '2026-07-12'); assert.equal(d.reportTimezone, 'America/New_York');
  // One old user, inactive this month: total > 0 but mau = 0.
  ({ body: d } = await call(envOf(kvMock({ 'user:a@example.test': { email: 'a@example.test', createdAt: Date.now() - 90 * DAY, activeDayCount: 3, days: ['2026-10-01'] } })), '/admin/analytics'));
  assert.equal(d.mau, 0); assert.equal(d.stickiness, null);
  assert.equal(d.returning, 1); assert.equal(d.returnRate, 100);
  assert.equal(d.activationRate, 0, 'a real 0% with users stays 0');
});

test('incident groups: an open record is healthy now only on a fresh ok; warn is degraded; unconfigured or unknown checks prove nothing', async (t) => {
  setClock(t, at('2027-01-20T20:00:00Z'));
  const now = Date.now();
  const open = (svc) => ({ [`sentry:incident:${now - DAY}:${svc}`]: { service: svc, status: 'fail', message: 'HTTP 503', detectedAt: now - DAY, lastSeenAt: now - DAY + 60000, occurrences: 2 } });
  const kv = kvMock({ ...open('a'), ...open('b'), ...open('c'), ...open('d'), ...open('e'),
    'sentry:latest': { overallStatus: 'degraded', checkedAt: now - 60000, checks: [
      { name: 'a', status: 'ok' }, { name: 'b', status: 'warn' }, { name: 'c', status: 'fail' }, { name: 'd', status: 'unconfigured' } ] } });
  const v = (await call(envOf(kv), '/admin/sentry')).body;
  const st = Object.fromEntries(v.serviceGroups.map(g => [g.service, [g.state, g.currentStatus]]));
  assert.deepEqual(st, {
    a: ['unresolved_record_now_healthy', 'ok'], b: ['open_record_now_degraded', 'warn'], c: ['ongoing', 'fail'],
    d: ['open_record_status_unknown', 'unconfigured'], e: ['open_record_status_unknown', 'unknown'] });
});

test('return rate: observed cohort only; legacy, missing and invalid day counts are excluded, not non-returners; WAU/MAU use days or lastSeen', async (t) => {
  setClock(t, at('2027-01-20T20:00:00Z'));
  const now = Date.now();
  const mk = (i, o) => [`user:r${i}@example.test`, { email: `r${i}@example.test`, ...o }];
  const seed = Object.fromEntries([
    mk(1, { createdAt: at('2026-06-01T12:00:00Z'), activeDayCount: 5 }),          // legacy (before the tracker code date)
    mk(2, { activeDayCount: 4 }),                                                 // no createdAt: unknown, not legacy
    mk(3, { createdAt: now - 10 * DAY, activeDayCount: 1 }),
    mk(4, { createdAt: now - 10 * DAY, activeDayCount: 2 }),
    mk(5, { createdAt: now - 10 * DAY }),                                        // untracked (missing)
    mk(6, { createdAt: now - 10 * DAY, activeDayCount: '3' }),                    // untracked (invalid)
    mk(7, { createdAt: now - 10 * DAY, activeDayCount: 0 }),                      // untracked (0 is not a tracked user)
    mk(8, { createdAt: now - 10 * DAY, activeDayCount: 3, lastSeen: now - 2 * DAY }),  // WAU via lastSeen only
    mk(9, { createdAt: now - 40 * DAY, activeDayCount: 2, days: ['2027-01-01'] }),      // MAU via days only
  ]);
  const { body: d } = await call(envOf(kvMock(seed)), '/admin/analytics');
  assert.equal(d.returnLegacy, 1);
  assert.equal(d.returnUnknownCreated, 1);
  assert.equal(d.returnEligible, 7);
  assert.equal(d.returnObserved, 4);
  assert.equal(d.returnUntracked, 3);
  assert.equal(d.returning, 3);
  assert.equal(d.returnRate, 75);
  assert.equal(d.returnObserved + d.returnUntracked, d.returnEligible);
  assert.equal(d.wau, 1); assert.equal(d.mau, 2); assert.equal(d.stickiness, 50);
});

test('createdAt validation: future, non-finite, malformed, seconds-scale and out-of-range values are unknown, never eligible or legacy, and never throw', async (t) => {
  setClock(t, at('2027-01-20T20:00:00Z'));
  const now = Date.now();
  const bad = [Infinity, -Infinity, NaN, '1767225600000', now + DAY, 1767225600 /* seconds */, -5, 0, true, [now], { t: now }, at('2019-12-31T00:00:00Z')];
  const seed = Object.fromEntries(bad.map((c, i) => [`user:b${i}@example.test`, { email: `b${i}@example.test`, createdAt: c, activeDayCount: 3 }]));
  seed['user:ok@example.test'] = { email: 'ok@example.test', createdAt: now - DAY, activeDayCount: 2 };
  seed['user:legacy@example.test'] = { email: 'legacy@example.test', createdAt: at('2026-07-11T12:00:00Z'), activeDayCount: 9 };
  seed['user:skew@example.test'] = { email: 'skew@example.test', createdAt: now + 60000, activeDayCount: 1 };   // 1 min in the future: invalid
  const r = await call(envOf(kvMock(seed)), '/admin/analytics');
  assert.equal(r.status, 200, 'Infinity/NaN createdAt must not make tzDay throw');
  const d = r.body;
  assert.equal(d.total, bad.length + 3);
  assert.equal(d.returnUnknownCreated, bad.length + 1, 'invalid times (incl. 1 min future) are unknown, not legacy');
  // KV stores JSON: Infinity/-Infinity/NaN serialize to null, so they arrive as missing
  // (unknown, not "invalid"); the other 9 values arrive as written and are invalid.
  assert.equal(d.createdInvalid, bad.length - 3 - 1 + 1, 'pre-2020 ms value is out of range, not invalid');
  assert.equal(d.createdClasses.out_of_range, 1);
  assert.equal(d.returnLegacy, 1);
  assert.equal(d.returnEligible, 1);
  assert.equal(d.returnObserved, 1);
  assert.equal(d.returning, 1);
  assert.equal(d.last7Signups, 1, 'only the valid record counts as a recent signup');
  assert.equal(d.quality.coverage.length > 0, true);
});

test('createdAt per case, through KV JSON storage: category for each value (missing vs malformed vs legacy vs eligible) and boundaries', async (t) => {
  setClock(t, at('2027-01-20T20:00:00Z'));
  const now = Date.now();
  const MIN = Date.UTC(2020, 0, 1);
  const codeDayStartNY = at('2026-07-12T04:00:00Z');   // 2026-07-12 00:00 in New York (EDT)
  const cases = [
    // [label, createdAt as written, stored JSON value, expected category]
    ['absent', undefined, undefined, 'missing'],
    ['null', null, null, 'missing'],
    ['Infinity (JSON -> null)', Infinity, null, 'missing'],
    ['-Infinity (JSON -> null)', -Infinity, null, 'missing'],
    ['NaN (JSON -> null)', NaN, null, 'missing'],
    ['numeric string', String(now - DAY), String(now - DAY), 'invalid'],
    ['seconds-scale', Math.floor((now - DAY) / 1000), Math.floor((now - DAY) / 1000), 'invalid'],
    ['negative', -5, -5, 'invalid'],
    ['zero', 0, 0, 'invalid'],
    ['boolean', true, true, 'invalid'],
    ['array', [now], [now], 'invalid'],
    ['one ms before 2020 (ms-scale, unverified)', MIN - 1, MIN - 1, 'out_of_range'],
    ['2015 ms value (unverified)', at('2015-06-01T00:00:00Z'), at('2015-06-01T00:00:00Z'), 'out_of_range'],
    ['seconds-scale 2026 value', Math.floor(at('2026-08-01T00:00:00Z') / 1000), Math.floor(at('2026-08-01T00:00:00Z') / 1000), 'invalid'],
    ['exactly 2020-01-01', MIN, MIN, 'legacy'],
    ['last NY ms of 2026-07-11', codeDayStartNY - 1, codeDayStartNY - 1, 'legacy'],
    ['first NY ms of 2026-07-12', codeDayStartNY, codeDayStartNY, 'eligible'],
    ['now', now, now, 'eligible'],
    ['now - 1 ms', now - 1, now - 1, 'eligible'],
    ['now + 1 ms', now + 1, now + 1, 'invalid'],
    ['now + 5 min', now + 300000, now + 300000, 'invalid'],
    ['earliest product evidence (repo start 2026-06-01)', at('2026-06-01T05:00:00Z'), at('2026-06-01T05:00:00Z'), 'legacy'],
    ['2021, older than any evidence but plausible ms', at('2021-03-01T00:00:00Z'), at('2021-03-01T00:00:00Z'), 'legacy'],
    ['far future', now + 365 * DAY, now + 365 * DAY, 'invalid'],
  ];
  for (const [label, written, stored, cat] of cases) {
    const rec = { email: 'x@example.test', activeDayCount: 2 };
    if (written !== undefined) rec.createdAt = written;
    const kv = kvMock({ 'user:x@example.test': rec });
    // The storage path itself: what the worker will read back.
    assert.deepEqual(JSON.parse(kv.m.get('user:x@example.test')).createdAt, stored, label + ': stored value');
    const r = await call(envOf(kv), '/admin/analytics');
    assert.equal(r.status, 200, label);
    const d = r.body;
    const got = d.returnEligible ? 'eligible' : d.returnLegacy ? 'legacy' : d.createdInvalid ? 'invalid' : d.createdClasses.out_of_range ? 'out_of_range' : d.returnUnknownCreated ? 'missing' : 'none';
    assert.equal(got, cat, label);
    assert.equal(d.returnUnknownCreated, ['missing', 'invalid', 'out_of_range'].includes(cat) ? 1 : 0, label + ' kept out of cohorts');
    assert.equal(d.createdClasses.out_of_range, cat === 'out_of_range' ? 1 : 0, label + ' out-of-range count');
    assert.equal(d.createdInvalid, cat === 'invalid' ? 1 : 0, label + ' invalid flag');
    assert.equal(d.last7Signups, cat === 'eligible' && (typeof stored === 'number' && stored > now - 7 * DAY) ? 1 : 0, label + ' recent signup');
  }
});

test('createdAt across report-zone midnight: 1 ms in the future is never today\'s or tomorrow\'s signup', async (t) => {
  setClock(t, at('2027-01-21T04:59:59.999Z'));   // 23:59:59.999 on 2027-01-20 in New York
  const now = Date.now();
  for (const [createdAt, expectToday, expectInvalid] of [[now, 1, 0], [now + 1, 0, 1], [now - 86400000, 0, 0]]) {
    const { body: d } = await call(envOf(kvMock({ 'user:m@example.test': { email: 'm@example.test', createdAt, activeDayCount: 1 } })), '/admin/analytics');
    assert.equal(d.signupsToday, expectToday, 'createdAt ' + (createdAt - now));
    assert.equal(d.createdInvalid, expectInvalid);
    assert.equal(Object.values(d.signupsByDay).reduce((a, b) => a + b, 0), expectInvalid ? 0 : 1, 'never bucketed into a day');
  }
});

test('counterMeta.last7: daily feature windows are absent, valid (including "0") or invalid', async (t) => {
  setClock(t, at('2027-01-20T20:00:00Z'));
  const today = '2027-01-20', earlier = '2027-01-15', outside = '2027-01-10';
  const seed = {
    [`stats:feature:download_pdf:${today}`]: '3',
    [`stats:feature:export_gdoc:${earlier}`]: '0',
    [`stats:feature:template_select:${today}`]: '2', [`stats:feature:template_select:${earlier}`]: '1.5',
    [`stats:feature:cover_letter_open:${outside}`]: '9',
  };
  const { body: d } = await call(envOf(kvMock(seed)), '/admin/analytics');
  assert.deepEqual(d.counterMeta.last7, { download_pdf: 'valid', export_gdoc: 'valid', template_select: 'invalid', cover_letter_open: 'absent', interview_prep_open: 'absent', export_print: 'absent' });
  assert.equal(d.featureLast7.download_pdf, 3);
  assert.equal(d.featureLast7.cover_letter_open, undefined, 'day outside the window is not counted');
});

test('dailyBreakdown status: visitors and aiUses per day are valid (including "0"), absent or invalid, while values keep the num() reading', async (t) => {
  setClock(t, at('2027-01-20T20:00:00Z'));
  const seed = { 'stats:uv:2027-01-20': '5', 'stats:uv:2027-01-19': '0', 'stats:uv:2027-01-18': '12abc', 'stats:ai:2027-01-20': '-1', 'stats:ai:2027-01-19': '2' };
  const { body: d } = await call(envOf(kvMock(seed)), '/admin/analytics');
  const by = Object.fromEntries(d.dailyBreakdown.map(r => [r.day, r]));
  assert.deepEqual({ visitors: by['2027-01-20'].status.visitors, aiUses: by['2027-01-20'].status.aiUses }, { visitors: 'valid', aiUses: 'invalid' });
  assert.deepEqual({ visitors: by['2027-01-19'].status.visitors, aiUses: by['2027-01-19'].status.aiUses }, { visitors: 'valid', aiUses: 'valid' });
  assert.deepEqual({ visitors: by['2027-01-18'].status.visitors, aiUses: by['2027-01-18'].status.aiUses }, { visitors: 'invalid', aiUses: 'absent' });
  assert.deepEqual({ visitors: by['2027-01-17'].status.visitors, aiUses: by['2027-01-17'].status.aiUses }, { visitors: 'absent', aiUses: 'absent' });
  assert.equal(by['2027-01-18'].visitors, 12, 'value unchanged (parseInt prefix); the status marks it invalid');
  assert.equal(by['2027-01-17'].visitors, 0);
});

test('dailyBreakdown exportParts: pdf/gdoc/print daily counters each classified; exports keeps the num() sum', async (t) => {
  setClock(t, at('2027-01-20T20:00:00Z'));
  const seed = { 'stats:feature:download_pdf:2027-01-20': '2', 'stats:feature:export_gdoc:2027-01-20': '0',
    'stats:feature:download_pdf:2027-01-19': '1', 'stats:feature:export_print:2027-01-19': '4x' };
  const { body: d } = await call(envOf(kvMock(seed)), '/admin/analytics');
  const by = Object.fromEntries(d.dailyBreakdown.map(r => [r.day, r]));
  assert.deepEqual(by['2027-01-20'].status.exportParts, { pdf: 'valid', gdoc: 'valid', print: 'absent' });
  assert.equal(by['2027-01-20'].exports, 2);
  assert.deepEqual(by['2027-01-19'].status.exportParts, { pdf: 'valid', gdoc: 'absent', print: 'invalid' });
  assert.equal(by['2027-01-19'].exports, 5, 'num() reads "4x" as 4; the invalid status flags it');
  assert.deepEqual(by['2027-01-18'].status.exportParts, { pdf: 'absent', gdoc: 'absent', print: 'absent' });
});

test('report-zone calendar days across DST: 30 distinct consecutive dates, 7-day windows and totals aligned at both transitions', async (t) => {
  const next = (d) => new Date(Date.parse(d + 'T12:00:00Z') + 86400000).toISOString().slice(0, 10);
  const cases = [
    ['2027-03-15T04:30:00Z', '2027-03-15', '2027-03-14'],   // 00:30 EDT, the day after spring-forward (old code skipped 03-14)
    ['2027-03-15T03:59:00Z', '2027-03-14', '2027-03-14'],   // 23:59 EDT on spring-forward day
    ['2027-03-14T05:30:00Z', '2027-03-14', '2027-03-13'],   // 00:30 EST on spring-forward day
    ['2027-11-08T04:30:00Z', '2027-11-07', '2027-11-07'],   // 23:30 EST on fall-back day (old code repeated 11-07)
    ['2027-11-07T04:30:00Z', '2027-11-07', '2027-11-06'],   // 00:30 EDT on fall-back day
    ['2027-11-08T05:30:00Z', '2027-11-08', '2027-11-07'],   // 00:30 EST the day after
  ];
  for (const [iso, today, probe] of cases) {
    const now = at(iso);
    setClock(t, now);
    const seed = { [`stats:uv:${probe}`]: '3', [`stats:ai:${probe}`]: '2', [`stats:feature:download_pdf:${probe}`]: '1', [`stats:pv:${probe}`]: '4' };
    const { body: d } = await call(envOf(kvMock(seed)), '/admin/analytics');
    const days = d.dailyBreakdown.map(r => r.day);
    assert.equal(days.length, 30, iso);
    assert.equal(new Set(days).size, 30, iso + ' distinct');
    assert.equal(days[29], today, iso + ' ends today');
    for (let i = 1; i < 30; i++) assert.equal(days[i], next(days[i - 1]), iso + ' consecutive at ' + i);
    assert.deepEqual(Object.keys(d.signupsByDay).sort(), days, iso + ' signup days match');
    const pr = d.dailyBreakdown.find(r => r.day === probe);
    assert.equal(pr.visitors, 3, iso + ' probe day prefetched'); assert.equal(pr.status.visitors, 'valid');
    assert.equal(d.counterMeta.last7.download_pdf, 'valid', iso + ' 7-day status window includes ' + probe);
    assert.equal(d.featureLast7.download_pdf, 1, iso + ' 7-day total');
    assert.equal(d.aiLast7, 2, iso + ' AI 7-day total');
  }
});

test('7-day window edges across DST: sentinels on today, -6, -7, -13, -14 land in exactly the current or prior calendar window', async (t) => {
  const off = (d, n) => new Date(Date.parse(d + 'T12:00:00Z') + n * 86400000).toISOString().slice(0, 10);
  for (const [iso, today] of [['2027-03-15T04:30:00Z', '2027-03-15'], ['2027-03-21T03:59:00Z', '2027-03-20'], ['2027-11-08T04:30:00Z', '2027-11-07'], ['2027-11-13T05:30:00Z', '2027-11-13']]) {
    const now = at(iso);
    setClock(t, now);
    const offsets = { 0: 1, '-6': 2, '-7': 4, '-13': 8, '-14': 16 };
    const seed = {};
    let k = 0;
    for (const [o, count] of Object.entries(offsets)) {
      const day = off(today, Number(o));
      const created = o === '0' ? now - 60000 : at(day + 'T17:00:00Z');   // 12:00 or 13:00 in New York
      for (let i = 0; i < count; i++) seed[`user:s${k++}@example.test`] = { email: `s${k}@example.test`, createdAt: created };
      for (const p of ['stats:feature:download_pdf:', 'stats:ai:', 'stats:pv:']) seed[p + day] = String(count);
    }
    seed[`stats:feature:export_gdoc:${off(today, -7)}`] = '5';     // only just outside the window
    seed[`stats:feature:template_select:${off(today, -6)}`] = '5'; // only just inside
    const { body: d } = await call(envOf(kvMock(seed)), '/admin/analytics');
    assert.equal(d.signupsToday, 1, iso);
    assert.equal(d.last7Signups, 1 + 2, iso + ' current window = today..-6');
    assert.equal(d.prev7Signups, 4 + 8, iso + ' prior window = -7..-13; -14 excluded');
    assert.equal(d.last30Signups, 31, iso);
    assert.equal(d.featureLast7.download_pdf, 3, iso);
    assert.equal(d.aiLast7, 3, iso);
    assert.equal(d.pageViewsLast7, 3, iso);
    assert.deepEqual(Object.keys(d.pvByDay).sort(), Array.from({ length: 7 }, (_, i) => off(today, i - 6)), iso + ' pv days');
    assert.equal(d.counterMeta.last7.export_gdoc, 'absent', iso + ' -7 is outside');
    assert.equal(d.counterMeta.last7.template_select, 'valid', iso + ' -6 is inside');
    assert.equal(d.featureLast7.export_gdoc, undefined, iso);
    assert.equal(d.dailyBreakdown.slice(-7).reduce((s, r) => s + r.signups, 0), 3, iso + ' breakdown last 7 rows agree with last7Signups');
  }
});

test('signupTrend: percent change only against a nonzero prior window; null otherwise; today partial counts in the current window', async (t) => {
  const now = at('2027-01-20T15:00:00Z');   // 10:00 in New York: today is partial
  setClock(t, now);
  const mk = (n, dayOff, tag) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`user:${tag}${i}@example.test`, { email: `${tag}${i}@example.test`, createdAt: dayOff === 0 ? now - 3600000 : now - dayOff * DAY }]));
  const run = async (seed) => (await call(envOf(kvMock(seed)), '/admin/analytics')).body;
  let d = await run({ ...mk(3, 2, 'c') });
  assert.deepEqual([d.last7Signups, d.prev7Signups, d.signupTrend, d.signupTrendPct, d.signupTrendBasis], [3, 0, 100, null, 'prior_zero'], '(positive, zero): legacy sentinel kept, new field undefined');
  d = await run({});
  assert.deepEqual([d.last7Signups, d.prev7Signups, d.signupTrend, d.signupTrendPct, d.signupTrendBasis], [0, 0, 0, null, 'both_zero']);
  d = await run({ ...mk(3, 2, 'c'), ...mk(2, 9, 'p') });
  assert.deepEqual([d.last7Signups, d.prev7Signups, d.signupTrend, d.signupTrendPct, d.signupTrendBasis], [3, 2, 50, 50, 'percent']);
  d = await run({ ...mk(1, 0, 'c'), ...mk(4, 9, 'p') });
  assert.deepEqual([d.signupsToday, d.last7Signups, d.prev7Signups, d.signupTrend, d.signupTrendPct], [1, 1, 4, -75, -75], 'partial today is in the current window');
  d = await run({ ...mk(2, 9, 'p'), 'user:bad@example.test': { email: 'bad@example.test', createdAt: 'yesterday' } });
  assert.deepEqual([d.last7Signups, d.prev7Signups, d.signupTrendPct, d.undatedAccounts], [0, 2, -100, 1], 'malformed creation time is not a signup in either window, and is counted as undated');
  // Undatable-only population: zero dated signups is not "none happened".
  const kv = kvMock({ 'user:f@example.test': { email: 'f@example.test', createdAt: now + DAY }, 'user:m@example.test': { email: 'm@example.test' }, 'user:x@example.test': 'not json' });
  d = (await call(envOf(kv), '/admin/analytics')).body;
  assert.deepEqual([d.total, d.last7Signups, d.prev7Signups, d.undatedAccounts, d.userRecordsUnreadable, d.signupTrendBasis], [2, 0, 0, 2, 1, 'both_zero']);
});

test('user records: arrays, scalars, null and bad JSON are unreadable in both analytics and the user list, never counted as accounts', async (t) => {
  setClock(t, at('2027-01-20T20:00:00Z'));
  const now = Date.now();
  const seed = {
    'user:ok@example.test': { email: 'ok@example.test', createdAt: now - DAY },
    'user:arr@example.test': JSON.stringify([{ email: 'arr@example.test' }]),
    'user:num@example.test': '42', 'user:str@example.test': '"x"', 'user:null@example.test': 'null', 'user:bad@example.test': '{not json',
    'user:undated@example.test': { email: 'undated@example.test' },
  };
  const env = envOf(kvMock(seed));
  const a = (await call(env, '/admin/analytics')).body;
  assert.deepEqual([a.total, a.userRecordsUnreadable, a.undatedAccounts, a.last7Signups], [2, 5, 1, 1]);
  const u = (await call(env, '/admin/users')).body;
  assert.deepEqual([u.total, u.unreadable, u.users.map(x => x.email).sort()], [2, 5, ['ok@example.test', 'undated@example.test']]);
  const empty = (await call(envOf(kvMock({})), '/admin/users')).body;
  assert.deepEqual([empty.total, empty.unreadable], [0, 0]);
});

test('activation signals: recorded vs absent vs malformed; overlap; dormant/new/undated split by usable createdAt; legacy fields unchanged', async (t) => {
  setClock(t, at('2027-01-20T20:00:00Z'));
  const now = Date.now(), old = now - 30 * DAY, recent = now - 2 * DAY;
  const users = {
    ai_only: { aiUsed: true, createdAt: old },
    both: { aiUsed: true, features: { download_pdf: 2 }, createdAt: old },
    exp_only: { downloadsUsed: 1, createdAt: recent },
    absent_old: { createdAt: old },                          // no recorded signal, dormant
    false_old: { aiUsed: false, features: { download_pdf: 0 }, createdAt: old },   // explicit false/zero = no recorded
    absent_recent: { createdAt: recent },
    exactly7: { createdAt: now - 7 * DAY },                  // not > 7 x 24 h: newer
    undated: {},
    future: { createdAt: now + 60000 },
    secs: { createdAt: Math.floor(old / 1000) },             // malformed (seconds scale)
    pre2020: { createdAt: Date.UTC(2019, 5, 1) },            // out of range: unverified, not dated
    bad_ai: { aiUsed: 'true', createdAt: old },              // malformed signal: legacy truthy, strict unknown
    bad_cnt: { features: { export_gdoc: '3' }, createdAt: old },
    bad_feat: { features: [1], createdAt: old },
    ai_with_bad_exp: { aiUsed: true, downloadsUsed: 'x', createdAt: old },   // a recorded signal still counts
    ai_false_str: { aiUsed: 'false', createdAt: old },       // legacy truthy -> Used AI; strict -> malformed
    frac: { downloadsUsed: 1.5, createdAt: old },            // legacy Number>0 -> exported; strict -> malformed
    neg: { features: { export_print: -1 }, createdAt: old }, // legacy no; strict malformed
    exp_with_bad_ai: { aiUsed: 1, features: { export_print: 2 }, createdAt: recent },   // cross-signal mixed
    exp_mixed: { downloadsUsed: 2, features: { export_gdoc: 'x' }, createdAt: old },     // same-family mixed: positive kept, bad seen
  };
  const seed = {};
  for (const [k, v] of Object.entries(users)) seed['user:' + k + '@example.test'] = { email: k + '@example.test', ...v };
  const { body: d } = await call(envOf(kvMock(seed)), '/admin/analytics');
  assert.equal(d.total, 20);
  assert.deepEqual(d.activationSignals, { recordedAi: 3, recordedExport: 4, recordedAny: 6, recordedBoth: 1, recordedWithMalformed: 3,
    signalMalformed: 6, noSignalOld: 2, noSignalRecent: 2, noSignalUndated: 4 });
  const S = d.activationSignals;
  assert.equal(S.recordedAny + S.signalMalformed + S.noSignalOld + S.noSignalRecent + S.noSignalUndated, d.total, 'strict buckets partition all users');
  assert.equal(S.recordedAi + S.recordedExport - S.recordedBoth, S.recordedAny, 'overlap identity');
  // Legacy fields keep their existing coercive meaning (backward compatible, not strict).
  assert.equal(d.usedAi, 6, 'ai_only, both, ai_with_bad_exp, bad_ai, ai_false_str, exp_with_bad_ai');
  assert.equal(d.exportedUsers, 6, 'both, exp_only, bad_cnt, frac, exp_with_bad_ai, exp_mixed');
  assert.equal(d.activated, 10);
  assert.equal(d.dormant, 4, 'absent_old, false_old, bad_feat, neg');
});

test('directory identity: each listed row keeps its exact storage key across skipped records and a 100-key chunk; deletable only when the delete key equals it exactly', async (t) => {
  setClock(t, at('2027-01-20T20:00:00Z'));
  const seed = {};
  // 150 consistent users with unreadable records interleaved, so a chunk boundary (100 keys) falls among them.
  for (let i = 0; i < 150; i++) {
    const e = 'p' + String(i).padStart(3, '0') + '@example.test';
    seed['user:' + e] = { email: e };
    if (i % 25 === 3) seed['user:' + e + '-gap'] = i % 2 ? 'not json' : 'null';
  }
  Object.assign(seed, {
    'user:case@example.test': { email: 'Case@Example.test' },          // writer form: key is lowercase(email) -> deletable
    'user:Upper@example.test': { email: 'Upper@example.test' },        // key not lowercased: delete would build user:upper@... -> not deletable
    'user: space@example.test': { email: ' space@example.test' },      // key keeps a space; delete trims -> not deletable
    'user:ws@example.test': { email: '   ' },                          // whitespace-only email
    'user:swap-a@example.test': { email: 'swap-b@example.test' },      // swapped pair: row A shows B's email
    'user:swap-b@example.test': { email: 'swap-a@example.test' },
    'user:arr@example.test': [1, 2],                                   // non-object: skipped as unreadable
  });
  const kv = kvMock(seed), env = envOf(kv);
  const { body } = await call(env, '/admin/users');
  const by = Object.fromEntries(body.users.filter(u => typeof u.email === 'string').map(u => [u.email, u.deletable]));
  for (let i = 0; i < 150; i++) assert.equal(by['p' + String(i).padStart(3, '0') + '@example.test'], true, 'consistent record ' + i + ' paired with its own key');
  assert.equal(body.unreadable, 7, '6 gap records + 1 array, counted not listed');
  assert.equal(by['Case@Example.test'], true);
  assert.equal(by['Upper@example.test'], false, 'case-variant key');
  assert.equal(by[' space@example.test'], false, 'whitespace key');
  assert.equal(by['   '], false, 'whitespace-only email');
  assert.equal(by['swap-b@example.test'], false); assert.equal(by['swap-a@example.test'], false, 'swapped pair: neither row deletable');
  assert.equal(JSON.stringify(body).includes('_key'), false, 'storage key not serialized');

  // Stale client (ignores deletable): the endpoint re-reads the target and refuses a mismatched record before any audit or delete.
  const snap0 = JSON.stringify([...kv.m.entries()].sort()), w0 = writes(kv);
  let r = await call(env, '/admin/users/delete', { method: 'POST', body: { email: 'swap-b@example.test', confirm: 'swap-b@example.test' } });
  assert.equal(r.status, 409);
  assert.equal(JSON.stringify([...kv.m.entries()].sort()), snap0, 'target mismatch: every entry unchanged');
  assert.equal(writes(kv), w0, 'target mismatch: no put/delete/audit attempted');
  r = await call(env, '/admin/users/delete', { method: 'POST', body: { email: '   ', confirm: '   ' } });
  assert.equal(r.status, 400, 'whitespace-only email refused');
  r = await call(env, '/admin/users/delete', { method: 'POST', body: { email: 'Upper@example.test', confirm: 'upper@example.test' } });
  assert.equal(r.status, 404, 'case-variant key is not reachable by the delete key'); assert.ok(kv.m.has('user:Upper@example.test'));
  // Not prevented (documented): a stale client can still delete a CONSISTENT account the admin typed, even if the row
  // they clicked was a different (corrupt) one - the endpoint cannot know which row was clicked.
  seed; r = await call(env, '/admin/users/delete', { method: 'POST', body: { email: 'case@example.test', confirm: 'case@example.test' } });
  assert.equal(r.status, 200); assert.equal(kv.m.has('user:case@example.test'), false);
  // Race: the record at the key changes between list and delete -> judged on the current record.
  kv.m.set('user:p000@example.test', JSON.stringify({ email: 'someone-else@example.test' }));
  const w1 = writes(kv);
  r = await call(env, '/admin/users/delete', { method: 'POST', body: { email: 'p000@example.test', confirm: 'p000@example.test' } });
  assert.equal(r.status, 409, 'checked at delete time, not list time'); assert.equal(writes(kv), w1, 'race mismatch: no write attempted'); assert.ok(kv.m.has('user:p000@example.test'));
  // Resume-only leftover (no user record) keeps its retry path.
  kv.m.set('resume:gone@example.test', '{}');
  r = await call(env, '/admin/users/delete', { method: 'POST', body: { email: 'gone@example.test', confirm: 'gone@example.test' } });
  assert.equal(r.status, 200); assert.equal(kv.m.has('resume:gone@example.test'), false);
});


test('directory identity collision: A (key a) holds the email of B beside a consistent B; rows judged individually; stale-client B request outcome; own _key field untouched', async (t) => {
  setClock(t, at('2027-01-20T20:00:00Z'));
  const kv = kvMock({
    'user:coll-a@example.test': { email: 'coll-b@example.test', name: 'Source A' },
    'user:coll-b@example.test': { email: 'coll-b@example.test', name: 'Target B' },
    'user:ownkey@example.test': { email: 'ownkey@example.test', _key: 'user-data-value', createdAt: Date.now() - 86400000 },
  });
  const env = envOf(kv);
  const { body } = await call(env, '/admin/users');
  const rows = body.users.filter(u => u.email === 'coll-b@example.test').map(u => [u.name, u.deletable]).sort();
  assert.deepEqual(rows, [['Source A', false], ['Target B', true]], 'two rows with the same email, judged by their own keys');
  // A record with its own "_key" field: listed and deletable by its real key; the field is not clobbered.
  assert.equal(body.users.find(u => u.email === 'ownkey@example.test').deletable, true);
  const { body: an } = await call(env, '/admin/analytics');
  assert.equal(an.total, 3, 'analytics counts unchanged by the association');
  assert.equal(JSON.parse(kv.m.get('user:ownkey@example.test'))._key, 'user-data-value', 'stored data untouched');
  // List refs: A (mismatched) gets none; B gets the digest of its own key, never the raw key.
  const refs = body.users.filter(u => u.email === 'coll-b@example.test').map(u => [u.name, u.deleteRef]).sort();
  assert.equal(refs[0][1], null); assert.equal(refs[1][1], deleteRef('coll-b@example.test'));
  assert.equal(JSON.stringify(body).includes('user:coll'), false, 'no raw storage keys in the response');
  // Stale client (no ref) clicking row A sends B's email: now refused with an upgrade response; nothing deleted, no audit.
  const snap = () => JSON.stringify([...kv.m.entries()].sort());
  const before = snap(), w0 = writes(kv);
  let r = await call(env, '/admin/users/delete', { method: 'POST', legacy: true, body: { email: 'coll-b@example.test', confirm: 'coll-b@example.test' } });
  assert.equal(r.status, 428); assert.match(r.body.error, /out of date\. Reload/);
  assert.equal(snap(), before, 'legacy request: every entry unchanged'); assert.equal(writes(kv), w0, 'missing ref: no write attempted');
  // A ref for another key (e.g. a client bound to a different row) is refused too.
  r = await call(env, '/admin/users/delete', { method: 'POST', body: { email: 'coll-b@example.test', confirm: 'coll-b@example.test', ref: deleteRef('coll-a@example.test') } });
  assert.equal(r.status, 409); assert.equal(snap(), before); assert.equal(writes(kv), w0, 'wrong ref: no write attempted');
  // Residual (documented): the ref is unkeyed, so a caller who computes the digest of B can still delete consistent B.
  r = await call(env, '/admin/users/delete', { method: 'POST', body: { email: 'coll-b@example.test', confirm: 'coll-b@example.test' } });
  assert.equal(r.status, 200); assert.equal(kv.m.has('user:coll-b@example.test'), false);
  assert.ok(kv.m.has('user:coll-a@example.test'), 'A untouched');
});


test('reader seam: a record with its own _key field keeps it in memory (WeakMap association); the earlier defineProperty attachment fails this', async (t) => {
  const src = readFileSync(join(here, '..', 'worker', 'worker.js'), 'utf8');
  const load = async (code, tag) => { const f = join(dir, 'seam-' + tag + '.mjs'); writeFileSync(f, code + '\nexport { _readAllUserRecords as __readAll };'); return (await import(pathToFileURL(f).href)).__readAll; };
  const env = envOf(kvMock({ 'user:own@example.test': { email: 'own@example.test', _key: 'user-data-value' } }));
  const check = async (readAll) => { const [u] = await readAll(env); const d = Object.getOwnPropertyDescriptor(u, '_key'); return { v: u._key, enumerable: d && d.enumerable, keys: Object.keys(u) }; };
  assert.deepEqual(await check(await load(src, 'cur')), { v: 'user-data-value', enumerable: true, keys: ['email', '_key'] }, 'current reader leaves the field alone');
  const marker = '_recordKey.set(u, keys[i]);';
  assert.ok(src.includes(marker));
  const old = await check(await load(src.replace(marker, 'Object.defineProperty(u, "_key", { value: keys[i], enumerable: false });'), 'old'));
  assert.notDeepEqual(old, { v: 'user-data-value', enumerable: true, keys: ['email', '_key'] }, 'negative control: the earlier attachment clobbers it');
  assert.equal(old.v, 'user:own@example.test');
});


test('deleteRef limits: same-key delete-and-recreate is NOT detected; resume-only retry; legacy and wrong refs write no audit and delete nothing', async (t) => {
  setClock(t, at('2027-01-20T20:00:00Z'));
  const kv = kvMock({ 'user:same@example.test': { email: 'same@example.test', name: 'Original' }, 'resume:left@example.test': '{}' });
  const env = envOf(kv);
  const ref = (await call(env, '/admin/users')).body.users.find(u => u.email === 'same@example.test').deleteRef;
  // The account is replaced at the same key after the list was read.
  kv.m.set('user:same@example.test', JSON.stringify({ email: 'same@example.test', name: 'Recreated' }));
  let r = await call(env, '/admin/users/delete', { method: 'POST', body: { email: 'same@example.test', confirm: 'same@example.test', ref } });
  assert.equal(r.status, 200, 'documented limit: the old ref still matches the same key, so the recreated account is deleted');
  assert.equal(kv.m.has('user:same@example.test'), false, 'the recreated synthetic record is gone');
  // Resume-only leftover: no listed row, the ref is the digest of user:<email>; legacy is refused first.
  const snap = () => JSON.stringify([...kv.m.entries()].sort());
  const before = snap(), w0 = writes(kv);
  r = await call(env, '/admin/users/delete', { method: 'POST', legacy: true, body: { email: 'left@example.test', confirm: 'left@example.test' } });
  assert.equal(r.status, 428); assert.equal(snap(), before, 'no audit, nothing deleted: every entry unchanged'); assert.equal(writes(kv), w0, 'missing ref: no write attempted');
  r = await call(env, '/admin/users/delete', { method: 'POST', body: { email: 'left@example.test', confirm: 'left@example.test', ref: '' } });
  assert.equal(r.status, 428, 'empty ref = missing'); assert.equal(snap(), before); assert.equal(writes(kv), w0, 'empty ref: no write attempted');
  r = await call(env, '/admin/users/delete', { method: 'POST', body: { email: 'left@example.test', confirm: 'left@example.test', ref: 'ffffffffffffffff' } });
  assert.equal(r.status, 409); assert.equal(snap(), before); assert.equal(writes(kv), w0, 'wrong ref: no write attempted');
  r = await call(env, '/admin/users/delete', { method: 'POST', body: { email: 'left@example.test', confirm: 'left@example.test' } });
  assert.equal(r.status, 200, 'resume-only retry with the right ref'); assert.equal(kv.m.has('resume:left@example.test'), false);
});
