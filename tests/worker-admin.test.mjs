// Admin analytics, monitoring and safety, driven through the real worker fetch()
// handler with an in-memory KV and synthetic records only.
// Run: node --test tests/worker-admin.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'applio-admin-'));
const modPath = join(dir, 'worker.mjs');
writeFileSync(modPath, readFileSync(join(here, '..', 'worker', 'worker.js'), 'utf8'));
const worker = (await import(pathToFileURL(modPath).href)).default;

const SECRET = 'test-secret-not-real';
// Fixed clock: 2026-12-28 15:00 New York (20:00 UTC).
const NOW = Date.parse('2026-12-28T20:00:00Z');
const realNow = Date.now;
const at = (iso) => Date.parse(iso);

function memKV(seed = {}) {
  const m = new Map(Object.entries(seed).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
  return {
    m,
    async get(k, type) { const v = m.has(k) ? m.get(k) : null; if (v == null) return null; return type === 'json' ? JSON.parse(v) : v; },
    async put(k, v) { m.set(k, typeof v === 'string' ? v : JSON.stringify(v)); },
    async delete(k) { m.delete(k); },
    // Sorted like KV and paged (limit honored) so capped scans behave like production.
    async list({ prefix = '', limit = 1000, cursor } = {}) {
      const all = [...m.keys()].filter(k => k.startsWith(prefix)).sort();
      const start = cursor ? Number(cursor) : 0;
      const keys = all.slice(start, start + limit).map(name => ({ name }));
      const done = start + limit >= all.length;
      return { keys, list_complete: done, cursor: done ? undefined : String(start + limit) };
    },
  };
}
async function sign(payload) {
  const enc = new TextEncoder();
  const b64 = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const body = b64(enc.encode(JSON.stringify(payload)));
  const key = await crypto.subtle.importKey('raw', enc.encode(SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return body + '.' + b64(await crypto.subtle.sign('HMAC', key, enc.encode(body)));
}
// Valid under both the frozen clock (NOW) and the real clock some tests run on.
const adminToken = (role = 'admin') => sign({ email: 'admin@example.test', role, exp: Math.floor(Math.max(NOW, realNow()) / 1000) + 3600 });
// Delete requests carry the row's deleteRef, as the current admin page does (from the list
// response); legacy: true sends none, like an older page.
const { createHash: _ch } = await import('node:crypto');
const deleteRef = (email) => _ch('sha256').update('delete-ref:user:' + String(email).trim().toLowerCase()).digest('hex').slice(0, 16);
async function call(env, path, { method = 'GET', body, token, legacy } = {}) {
  if (path === '/admin/users/delete' && body && !legacy && !('ref' in body) && body.email) body = { ...body, ref: deleteRef(body.email) };
  const headers = { 'Content-Type': 'application/json' };
  if (token !== null) headers.Authorization = 'Bearer ' + (token || await adminToken());
  const res = await worker.fetch(new Request('https://api.example.test' + path, { method, headers, body: body ? JSON.stringify(body) : undefined }), env);
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}
function envWith(seed) { return { JWT_SECRET: SECRET, ALLOWED_ORIGIN: '*', HIREFLOW_KV: memKV(seed) }; }
const user = (email, o = {}) => ({ ['user:' + email]: { email, ...o } });

test('signup windows are calendar days in New York, and every card uses the same definition', async (t) => {
  Date.now = () => NOW;
  t.after(() => { Date.now = realNow; });
  const env = envWith({
    // 29 calendar days back at 00:30 NY: inside "last 30 days" (today counts as day 1).
    ...user('a@example.test', { createdAt: at('2026-11-29T05:30:00Z') }),
    // 30 calendar days back: outside, even though it is under 30x24h old
    // at 23:30 NY = 04:30 UTC next day... kept simple: 2026-11-28 23:00 NY.
    ...user('b@example.test', { createdAt: at('2026-11-29T04:00:00Z') }),
    // Today 00:10 NY, which is still "yesterday" in UTC.
    ...user('c@example.test', { createdAt: at('2026-12-28T05:10:00Z') }),
    // 7-day edge: 2026-12-22 NY is day 7; 2026-12-21 is not.
    ...user('d@example.test', { createdAt: at('2026-12-22T15:00:00Z') }),
    ...user('e@example.test', { createdAt: at('2026-12-21T15:00:00Z') }),
    ...user('nodate@example.test', {}),
  });
  const { status, body: d } = await call(env, '/admin/analytics');
  assert.equal(status, 200);
  const sumDaily = d.dailyBreakdown.reduce((s, r) => s + (r.signups || 0), 0);
  assert.equal(d.last30Signups, 4, 'a, c, d, e');
  assert.equal(sumDaily, d.last30Signups, 'Growth (daily sum) and Users (last 30) agree');
  assert.equal(d.signupsToday, 1);
  assert.equal(d.last7Signups, 2, 'c and d');
  assert.equal(d.prev7Signups, 1, 'e');
  assert.deepEqual(d.quality.windows.last30, ['2026-11-29', '2026-12-28']);
  assert.equal(d.quality.timezone, 'America/New_York');
  assert.equal(d.quality.usersMissingCreatedAt, 1);
});

test('coverage uses the eligible cohort, and no data is "unknown" (null), not 0%', async (t) => {
  Date.now = () => NOW;
  t.after(() => { Date.now = realNow; });
  const env = envWith({
    // Before first-touch capture existed: not eligible, so cannot drag coverage down.
    ...user('old@example.test', { createdAt: at('2026-08-01T12:00:00Z'), attribution: 'google' }),
    ...user('ft@example.test', { createdAt: at('2026-12-10T12:00:00Z'), firstTouch: { ch: 'search' }, attribution: 'google' }),
    ...user('none@example.test', { createdAt: at('2026-12-11T12:00:00Z') }),
    ...user('sr@example.test', { createdAt: at('2026-12-12T12:00:00Z'), attribution: 'friend' }),
    // Onboarding answered after the event existed, but event missing -> visible gap.
    ...user('ob1@example.test', { createdAt: at('2026-12-05T12:00:00Z'), features: { onboarding_complete: 1 } }),
    ...user('ob2@example.test', { createdAt: at('2026-12-06T12:00:00Z') }),
    'onboarding:ob1@example.test': { stage: 'Actively applying' },
    'onboarding:ob2@example.test': { stage: 'Actively applying now' },
    'onboarding:old@example.test': { stage: 'Starting to look' },
  });
  const { body: d } = await call(env, '/admin/analytics');
  const q = d.quality;
  const ft = q.coverage.find(c => c.metric === 'First-touch channel');
  assert.equal(ft.eligible, 5, 'only users created since 2026-09-15');
  assert.equal(ft.withData, 1);
  assert.equal(q.acquisition.both, 1);
  assert.equal(q.acquisition.selfReportOnly, 1);
  assert.equal(q.acquisition.neither, 3);
  assert.equal(q.onboardingSameCohort.answered, 2);
  assert.equal(q.onboardingSameCohort.eventRecorded, 1);
  // Stage labels normalized for reporting only; raw kept.
  assert.equal(q.stages['Actively applying'], 2);
  assert.equal(q.stagesRaw['Actively applying now'], 1);
  assert.equal(q.stages['Starting to look (retired option)'], 1);
  assert.equal(env.HIREFLOW_KV.m.get('onboarding:ob2@example.test'), JSON.stringify({ stage: 'Actively applying now' }), 'history not rewritten');

  const empty = await call(envWith({}), '/admin/analytics');
  for (const c of empty.body.quality.coverage) assert.equal(c.rate, null, c.metric + ' with no eligible users is unknown, not 0');
  assert.equal(empty.body.quality.outcomes.responseRateProxy, null);
});

test('signup category: hidden-field "other" after 2026-12-06 is "not asked", not a real answer', async (t) => {
  Date.now = () => NOW;
  t.after(() => { Date.now = realNow; });
  const env = envWith({
    ...user('x1@example.test', { createdAt: at('2026-12-20T12:00:00Z'), category: 'other' }),
    ...user('x2@example.test', { createdAt: at('2026-11-20T12:00:00Z'), category: 'other' }),
    ...user('x3@example.test', { createdAt: at('2026-11-20T12:00:00Z'), category: 'student' }),
    ...user('x4@example.test', { createdAt: at('2026-11-20T12:00:00Z') }),
  });
  const { body: d } = await call(env, '/admin/analytics');
  assert.deepEqual(d.quality.categories, { not_asked: 1, other_or_default: 1, student: 1, not_provided: 1 });
});

test('profile role reads targetRole/currentRole/role; opt-in flags without a consent record are flagged', async (t) => {
  Date.now = () => NOW;
  t.after(() => { Date.now = realNow; });
  const env = envWith({
    ...user('p1@example.test', { createdAt: NOW - 1000 }),
    'profile:p1@example.test': { targetRole: 'QA Analyst', testimonialFollowupEmail: true },
    'profile:p2@example.test': { currentRole: 'Designer', company: 'Example Co', companyAggregateOptIn: true },
    'profile:p3@example.test': { role: 'Engineer', testimonialFollowupEmail: true },
    'consent:p3@example.test': { email: 'p3@example.test', testimonial_contact: { status: true } },
  });
  const { status, body: d } = await call(env, '/admin/analytics');
  assert.equal(status, 200, JSON.stringify(d));
  assert.equal(d.onboarding.profile.hasRole, 3);
  assert.equal(d.onboarding.profile.companyOptInCount, 1);
  assert.equal(d.quality.consent.profileFollowupFlag, 2);
  assert.equal(d.quality.consent.flagWithoutConsent, 1, 'p1 has the profile flag but no consent record');
  assert.equal(d.quality.consent.testimonial_contact, 1);
});

test('cohorts: activation/export "ever", day-7 return pending for young cohorts, outcomes show response counts', async (t) => {
  Date.now = () => NOW;
  t.after(() => { Date.now = realNow; });
  const env = envWith({
    ...user('c1@example.test', { createdAt: at('2026-12-01T15:00:00Z'), aiUsed: true, days: ['2026-12-01', '2026-12-04'], features: { download_pdf: 1 }, interviewWins: [{ outcome: 'no' }] }),
    ...user('c2@example.test', { createdAt: at('2026-12-02T15:00:00Z'), days: ['2026-12-02', '2026-12-20'] }),
    ...user('young@example.test', { createdAt: at('2026-12-27T15:00:00Z'), aiUsed: true }),
  });
  const { body: d } = await call(env, '/admin/analytics');
  const wk = d.quality.cohorts.find(c => c.week === '2026-11-30');
  assert.equal(wk.signups, 2);
  assert.equal(wk.activated, 1);
  assert.equal(wk.exported, 1);
  assert.equal(wk.returnedD7, 1, 'c1 came back on day 3; c2 only on day 18');
  const young = d.quality.cohorts.find(c => c.week === '2026-12-21');
  assert.equal(young.d7Eligible, 0);
  assert.equal(young.returnD7Rate, null, 'pending, not 0%');
  const o = d.quality.outcomes;
  assert.equal(o.respondents, 1);
  assert.equal(o.no, 1);
  assert.equal(o.respondentsWithWin, 0);
  assert.equal(o.exportersSince, 1);
});

test('admin endpoints require an admin token', async () => {
  const env = envWith({ ...user('u@example.test', {}) });
  assert.equal((await call(env, '/admin/analytics', { token: null })).status, 401);
  const plain = await sign({ email: 'u@example.test', exp: Math.floor(Date.now() / 1000) + 3600 });
  assert.equal((await call(env, '/admin/users', { token: plain })).status, 403);
  assert.equal((await call(env, '/admin/users/delete', { method: 'POST', token: plain, body: { email: 'u@example.test', confirm: 'u@example.test' } })).status, 403);
  assert.ok(env.HIREFLOW_KV.m.has('user:u@example.test'));
});

test('user list omits referral codes, provider data and full geo', async () => {
  const env = envWith({ ...user('u@example.test', { referralCode: 'SECRETREF', oauth: { sub: '123' }, studentUntil: 1, geo: { country: 'US', city: 'Springfield', lat: 1, lon: 2, ip: '203.0.113.9' } }) });
  const { body } = await call(env, '/admin/users');
  const u = body.users[0];
  assert.equal('referralCode' in u, false);
  assert.equal('studentUntil' in u, false);
  assert.equal(u.oauth, 'google');
  assert.deepEqual(u.geo, { country: 'US' }, 'country only: city, coordinates and IP stay server-side');
});

test('delete needs the typed email, refuses unknown accounts, and writes an audit row without the raw email', async () => {
  const env = envWith({ ...user('del@example.test', {}), 'resume:del@example.test': '{}', 'profile:del@example.test': '{}' });
  const kv = env.HIREFLOW_KV.m;
  let r = await call(env, '/admin/users/delete', { method: 'POST', body: { email: 'del@example.test' } });
  assert.equal(r.status, 400);
  r = await call(env, '/admin/users/delete', { method: 'POST', body: { email: 'del@example.test', confirm: 'del@example.tes' } });
  assert.equal(r.status, 400);
  assert.ok(kv.has('user:del@example.test'), 'nothing deleted on a mismatch');
  r = await call(env, '/admin/users/delete', { method: 'POST', body: { email: 'nobody@example.test', confirm: 'nobody@example.test' } });
  assert.equal(r.status, 404);
  assert.equal([...kv.keys()].some(k => k.startsWith('audit:')), false);
  r = await call(env, '/admin/users/delete', { method: 'POST', body: { email: 'DEL@example.test', confirm: 'del@example.test' } });
  assert.equal(r.status, 200);
  assert.equal(kv.has('user:del@example.test'), false);
  assert.equal(kv.has('resume:del@example.test'), false);
  assert.deepEqual(r.body.retained, ['profile']);
  const auditKey = [...kv.keys()].find(k => k.startsWith('audit:admin:'));
  const audit = JSON.parse(kv.get(auditKey));
  assert.equal(audit.actor, 'admin@example.test');
  assert.equal(JSON.stringify(audit).includes('del@example.test'), false);
  assert.equal(audit.targetHash.length, 16);
});

// ---- Monitoring ------------------------------------------------------------
function stubFetch(statusFor) {
  const real = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    const u = String(url); calls.push(u);
    const st = statusFor(u);
    // JSearch answers with its jobs-list shape; a 200 without one is treated as a failure.
    const ok = u.includes('jsearch.p.rapidapi.com') ? '{"status":"OK","data":{"jobs":[]}}' : '{"status":"REQUEST_SUCCEEDED"}';
    return new Response(st === 200 ? ok : 'x', { status: st });
  };
  return { calls, restore: () => { globalThis.fetch = real; } };
}
const OK_ENV = { ADZUNA_APP_ID: 'x', ADZUNA_APP_KEY: 'y', RESEND_API_KEY: 'test-not-real', AI: { run: async () => ({ response: 'ok' }) } };

test('unconfigured optional services report their fallback and do not degrade overall status; JSearch checks JSEARCH_KEY', async (t) => {
  const f = stubFetch(() => 200); t.after(f.restore);
  const fresh = String(Date.now());
  const env = { ...envWith({ 'sentry:cron:weekly_win': fresh, 'sentry:cron:review_nudge': fresh, 'sentry:cron:testimonial_followup': fresh }), ...OK_ENV };
  const { body } = await call(env, '/admin/sentry/run', { method: 'POST' });
  const by = Object.fromEntries(body.report.checks.map(c => [c.name, c]));
  assert.equal(by.browser_rendering.status, 'unconfigured');
  assert.match(by.browser_rendering.message, /print dialog/);
  assert.equal(by.jsearch.status, 'unconfigured');
  assert.match(by.jsearch.message, /Adzuna/);
  for (const c of body.report.checks) if (c.status === 'warn' || c.status === 'fail') assert.fail('unexpected ' + c.name + ' ' + c.status + ' ' + c.message);
  assert.equal(body.report.overallStatus, 'ok');

  const env2 = { ...envWith({}), ...OK_ENV, JSEARCH_KEY: 'k' };
  const r2 = await call(env2, '/admin/sentry/run', { method: 'POST' });
  assert.equal(r2.body.report.checks.find(c => c.name === 'jsearch').status, 'ok', 'probe uses the key job search uses');
  assert.ok(f.calls.some(u => u.includes('jsearch.p.rapidapi.com')));
});

test('BLS is probed at most once per 6h window, so monitoring cannot spend the 25/day quota', async (t) => {
  const f = stubFetch(() => 200); t.after(f.restore);
  const env = { ...envWith({}), ...OK_ENV };
  for (let i = 0; i < 5; i++) await call(env, '/admin/sentry/run', { method: 'POST' });
  assert.equal(f.calls.filter(u => u.includes('api.bls.gov')).length, 1);
});

test('incidents: one per outage with occurrences and last-seen, resolved with evidence, even past 50 stored incidents', async (t) => {
  let blsStatus = 500;
  const f = stubFetch(u => u.includes('api.bls.gov') ? blsStatus : 200); t.after(f.restore);
  // 60 old resolved incidents sort before the new ones (the old scan read only 50).
  const seed = {};
  for (let i = 0; i < 60; i++) seed[`sentry:incident:${1700000000000 + i}:kv`] = { service: 'kv', detectedAt: 1700000000000 + i, resolvedAt: 1700000000001 + i };
  const env = { ...envWith(seed), ...OK_ENV };
  const kv = env.HIREFLOW_KV.m;
  // Cron cadence: each run 5 minutes after the last (checks dedupe on check time).
  let clock = realNow();
  Date.now = () => clock; t.after(() => { Date.now = realNow; });
  const run = async () => { clock += 300000; kv.delete('sentry:probe_cache:bls'); return (await call(env, '/admin/sentry/run', { method: 'POST' })).body; };
  for (let i = 0; i < 6; i++) await run();
  let blsIncidents = [...kv.keys()].filter(k => k.startsWith('sentry:incident:') && k.endsWith(':bls'));
  assert.equal(blsIncidents.length, 1, 'repeated failures update one incident');
  let inc = JSON.parse(kv.get(blsIncidents[0]));
  assert.equal(inc.occurrences, 6, 'every failing check of the streak, #1..#6');
  assert.ok(inc.lastSeenAt >= inc.detectedAt);
  let view = await call(env, '/admin/sentry');
  let g = view.body.serviceGroups.find(x => x.service === 'bls');
  assert.equal(g.state, 'ongoing');
  assert.equal(view.body.incidentTotal, 61, 'all incidents read, not the oldest 50/100');

  blsStatus = 200;
  await run();
  inc = JSON.parse(kv.get(blsIncidents[0]));
  assert.ok(inc.resolvedAt, 'resolved');
  assert.equal(inc.resolvedBy.status, 'ok');
  assert.equal(kv.has('sentry:open:bls'), false);
  view = await call(env, '/admin/sentry');
  g = view.body.serviceGroups.find(x => x.service === 'bls');
  assert.equal(g.state, 'resolved');
});

test('legacy open incidents for a now-healthy service are "unresolved record", never claimed as recovered', async (t) => {
  const f = stubFetch(() => 200); t.after(f.restore);
  const seed = {};
  for (let i = 0; i < 3; i++) seed[`sentry:incident:${at('2026-12-09T12:00:00Z') + i * 300000}:bls`] = { service: 'bls', status: 'fail', message: 'HTTP 429', detectedAt: at('2026-12-09T12:00:00Z') + i * 300000, resolvedAt: null };
  const env = { ...envWith(seed), ...OK_ENV };
  await call(env, '/admin/sentry/run', { method: 'POST' });
  const { body } = await call(env, '/admin/sentry');
  const g = body.serviceGroups.find(x => x.service === 'bls');
  assert.equal(g.incidents, 3);
  assert.equal(g.state, 'unresolved_record_now_healthy');
  assert.equal(g.lastResolvedAt, null);
  for (const k of Object.keys(seed)) assert.equal(JSON.parse(env.HIREFLOW_KV.m.get(k)).resolvedAt, null, 'history untouched');
});

test('export variants are accepted as aggregate-only counters', async () => {
  const env = envWith({ ...user('t@example.test', {}) });
  const tok = await sign({ email: 't@example.test', exp: Math.floor(Date.now() / 1000) + 3600 });
  await call(env, '/track', { method: 'POST', token: tok, body: { name: 'download_pdf', meta: { variant: 'print_fallback' } } });
  await call(env, '/track', { method: 'POST', token: tok, body: { name: 'export_template', meta: { variant: 'harvard' } } });
  const { body: d } = await call(env, '/admin/analytics');
  assert.deepEqual(d.pdfPath, { print_fallback: 1 });
  assert.deepEqual(d.templateExports, { harvard: 1 });
  const u = JSON.parse(env.HIREFLOW_KV.m.get('user:t@example.test'));
  assert.equal('download_pdf:print_fallback' in (u.features || {}), false, 'variant never stored per user');
  assert.deepEqual(u.features, { download_pdf: 1 }, 'template tracking must not rewrite the account');
});

test('one count per format event across admin list, detail and analytics, including older accounts', async () => {
  const email = 'exports@example.test';
  const token = await sign({ email, exp: Math.floor(Date.now() / 1000) + 3600 });
  for (const [legacy, pdfs, expected] of [[0, 5, 5], [5, 5, 5], [7, 2, 7], [4, 0, 4], [0, 0, 0]]) {
    const env = envWith(user(email, { downloadsUsed: legacy, features: { download_pdf: pdfs, export_template: 9, template_select: 10 } }));
    const check = async n => {
      const list = (await call(env, '/admin/users')).body;
      const detail = (await call(env, '/admin/users/detail', { method: 'POST', body: { email, ref: list.users[0].deleteRef } })).body.user;
      const d = (await call(env, '/admin/analytics')).body;
      assert.deepEqual([list.users[0].downloadsUsed, detail.downloadsUsed, d.totalDownloads, d.avgDownloads], [n,n,n,n]);
      assert.equal(d.everDownloaded, n ? 1 : 0);
      assert.equal(d.exportedUsers, n ? 1 : 0);
      assert.equal('export_template' in detail.features, false);
      return d;
    };
    await check(expected);
    const track = name => call(env, '/track', { method: 'POST', token, body: { name } });
    await Promise.all([track('download_pdf'), track('export_template')]);
    await check(expected + 1);
    await track('export_gdoc');
    await track('export_print');
    const d = await check(expected + 3);
    assert.equal(d.dailyBreakdown.at(-1).exports, 3, 'only new format events enter daily totals');
    assert.equal(JSON.parse(env.HIREFLOW_KV.m.get('user:' + email)).downloadsUsed, legacy, 'no quota writes');
  }
});

// ---- Outcome coverage and onboarding display buckets (synthetic data only) ----
test('outcomes: coverage counts only exporters in the cohort; no respondents gives null rates, never 0%', async (t) => {
  Date.now = () => NOW;
  t.after(() => { Date.now = realNow; });
  // e1 exported and answered; e2 exported, no answer; r1 answered without exporting (counts as a
  // respondent, not in the coverage numerator); old answered but signed up before the outcomes cohort.
  const env = envWith({
    ...user('e1@example.test', { createdAt: at('2026-12-01T15:00:00Z'), features: { download_pdf: 1 }, interviewWins: [{ outcome: 'interview' }, { outcome: 'offer' }] }),
    ...user('e2@example.test', { createdAt: at('2026-12-02T15:00:00Z'), features: { download_pdf: 2 } }),
    ...user('r1@example.test', { createdAt: at('2026-12-03T15:00:00Z'), interviewWins: [{ outcome: 'no' }] }),
    ...user('old@example.test', { createdAt: at('2026-07-01T15:00:00Z'), features: { download_pdf: 1 }, interviewWins: [{ outcome: 'no' }] }),
  });
  const o = (await call(env, '/admin/analytics')).body.quality.outcomes;
  assert.equal(o.exportersSince, 2, 'e1 and e2; old is before the cohort start');
  assert.equal(o.respondentsAmongExporters, 1, 'only e1 is both an exporter in the cohort and a respondent');
  assert.equal(o.respondents, 3, 'all-time respondents include r1 and old');
  assert.ok(o.respondentsAmongExporters <= o.exportersSince);
  assert.equal(o.responseRateProxy, 50);
  assert.equal(o.respondentsWithWin, 1);
  assert.equal(o.winShareOfRespondents, 33.3);

  const none = (await call(envWith({ ...user('n@example.test', { createdAt: at('2026-12-01T15:00:00Z'), features: { download_pdf: 1 } }) }), '/admin/analytics')).body.quality.outcomes;
  assert.equal(none.respondents, 0);
  assert.equal(none.exportersSince, 1);
  assert.equal(none.responseRateProxy, 0, 'a real 0 of 1 exporters answered');
  assert.equal(none.winShareOfRespondents, null, 'no respondents: no win share, not 0%');

  const empty = (await call(envWith({}), '/admin/analytics')).body.quality.outcomes;
  assert.equal(empty.exportersSince, 0);
  assert.equal(empty.responseRateProxy, null, 'no exporters: coverage unknown, not 0%');
});

test('onboarding: "other" splits by when it was sent; stage aliases merge for display only, raw stage kept', async (t) => {
  Date.now = () => NOW;
  t.after(() => { Date.now = realNow; });
  const env = envWith({
    ...user('o1@example.test', { createdAt: at('2026-11-01T15:00:00Z'), category: 'other' }),
    ...user('o2@example.test', { createdAt: at('2026-12-10T15:00:00Z'), category: 'other' }),
    ...user('t1@example.test', { createdAt: at('2026-12-10T15:00:00Z'), category: 'tech' }),
    ...user('none@example.test', { createdAt: at('2026-12-10T15:00:00Z') }),
    'onboarding:o1@example.test': { stage: 'Actively applying now' },
    'onboarding:o2@example.test': { stage: 'Actively applying' },
    'onboarding:t1@example.test': { stage: 'Starting to look' },
  });
  const ob = (await call(env, '/admin/analytics')).body.onboarding;
  assert.deepEqual(ob.category, { other_or_default: 1, not_asked: 1, tech: 1 }, 'no category is not counted as "other"');
  assert.deepEqual(ob.stage, { 'Actively applying now': 1, 'Actively applying': 1, 'Starting to look': 1 }, 'raw answers unchanged');
  assert.deepEqual(ob.stageNormalized, { 'Actively applying': 2, 'Starting to look (retired option)': 1 });
  assert.deepEqual(ob.stageAliasesMerged, { 'Actively applying now': 1 });
  assert.equal(JSON.parse(env.HIREFLOW_KV.m.get('user:o1@example.test')).category, 'other', 'stored value untouched');
});

test('delete scope: only the confirmed account and its own keys are removed; other users stay', async () => {
  const env = envWith({ ...user('gone@example.test', {}), 'resume:gone@example.test': '{}', ...user('keep@example.test', {}), 'resume:keep@example.test': '{}', 'resume:gone@example.test.bak': '{}' });
  const kv = env.HIREFLOW_KV.m;
  const r = await call(env, '/admin/users/delete', { method: 'POST', body: { email: 'gone@example.test', confirm: 'gone@example.test' } });
  assert.equal(r.status, 200);
  assert.equal(kv.has('user:gone@example.test'), false);
  assert.ok(kv.has('user:keep@example.test') && kv.has('resume:keep@example.test'), 'another user is untouched');
  assert.ok(kv.has('resume:gone@example.test.bak'), 'a key that only starts with the same text is not in scope');
});
