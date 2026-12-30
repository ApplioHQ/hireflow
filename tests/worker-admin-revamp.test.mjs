// Admin revamp backend: user detail endpoint, masked feedback list, and
// opt-in + minimum-group company/role aggregates. Real worker fetch() handler,
// in-memory KV, synthetic records only.
// Run: node --test tests/worker-admin-revamp.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';

const here = dirname(fileURLToPath(import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'applio-admin-revamp-'));
const modPath = join(dir, 'worker.mjs');
writeFileSync(modPath, readFileSync(join(here, '..', 'worker', 'worker.js'), 'utf8'));
const worker = (await import(pathToFileURL(modPath).href)).default;

const SECRET = 'test-secret-not-real';

function memKV(seed = {}) {
  const m = new Map(Object.entries(seed).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
  return {
    m,
    async get(k, type) { const v = m.has(k) ? m.get(k) : null; if (v == null) return null; return type === 'json' ? JSON.parse(v) : v; },
    async put(k, v) { m.set(k, typeof v === 'string' ? v : JSON.stringify(v)); },
    async delete(k) { m.delete(k); },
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
const exp = () => Math.floor(Date.now() / 1000) + 3600;
const adminToken = () => sign({ email: 'admin@example.test', role: 'admin', exp: exp() });
const userToken = () => sign({ email: 'plain@example.test', exp: exp() });
const deleteRef = (email) => createHash('sha256').update('delete-ref:user:' + String(email).trim().toLowerCase()).digest('hex').slice(0, 16);
const uidOf = (email) => createHash('sha256').update(String(email).trim().toLowerCase()).digest('hex').slice(0, 16);

// `path` is a string (GET) or { path, body } (JSON POST).
async function call(env, path, { token } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token !== null) headers.Authorization = 'Bearer ' + (token || await adminToken());
  const post = typeof path === 'object';
  const init = post ? { method: 'POST', headers, body: JSON.stringify(path.body) } : { method: 'GET', headers };
  const res = await worker.fetch(new Request('https://api.example.test' + (post ? path.path : path), init), env);
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}
function envWith(seed) { return { JWT_SECRET: SECRET, ALLOWED_ORIGIN: '*', HIREFLOW_KV: memKV(seed) }; }
const detailPath = (email, ref = deleteRef(email)) => ({ path: '/admin/users/detail', body: { email, ref } });

// A record carrying every sensitive field the detail view must never return.
const FULL = 'full@example.test';
const fullSeed = () => ({
  ['user:' + FULL]: {
    email: FULL, name: 'Full Person', createdAt: 1766000000000, lastSeen: 1766900000000,
    salt: 'SALT-SECRET', hash: 'HASH-SECRET', plan: 'free', downloadsUsed: 4,
    geo: { country: 'US', city: 'CITY-SECRET', region: 'REGION-SECRET', timezone: 'TZ-SECRET', continent: 'NA' },
    category: 'student', attribution: 'reddit',
    firstTouch: { ch: 'search', ref: 'https://REF-SECRET.example/', lp: '/LP-SECRET', utm: { source: 'UTM-SECRET' } },
    activeDayCount: 3, days: ['2026-12-01', '2026-12-02', '2026-12-03'],
    aiUseCount: 7, aiFeatures: { bullet: 5, summary: 2 }, features: { download_pdf: 2, template_select: 1 },
    firstAiAt: 1766100000000, firstExportAt: 1766200000000,
    interviewWins: [{ outcome: 'interview', ts: 1766300 }],
    referralCount: 2, referralCode: 'REFCODE-SECRET', referredBy: 'REFBY-SECRET',
    driveRefreshToken: 'DRIVE-TOKEN-SECRET', stripeCustomerId: 'cus_SECRET', ip: '203.0.113.99', lastIp: '203.0.113.98',
  },
  ['onboarding:' + FULL]: { email: FULL, stage: 'applying', targetRole: 'Analyst', company: 'COMPANY-SECRET',
    currentRole: 'CURROLE-SECRET', seniority: 'entry', location: 'LOCATION-SECRET', importChoice: 'scratch',
    challenge: 'callbacks', heardFrom: 'friend', template: 'modern', ts: 1 },
  ['consent:' + FULL]: { email: FULL, marketing: { status: true, wording: 'x' }, research: { status: false }, testimonial_contact: { status: true } },
  ['testimonial:' + FULL]: { email: FULL, status: 'submitted', quote: 'QUOTE-SECRET', name: 'TNAME-SECRET', company: 'TCOMPANY-SECRET' },
  ['resume:' + FULL]: { name: 'RESUME-NAME-SECRET', summary: 'RESUME-CONTENT-SECRET', phone: '555-RESUME-SECRET' },
  ['sitecfg:' + FULL]: { published: true, slug: 'SITE-SLUG-SECRET', theme: 'x' },
  ['profile:' + FULL]: { company: 'PROFILE-COMPANY-SECRET', role: 'PROFILE-ROLE-SECRET' },
  ['jobs:' + FULL]: { jobs: [{ company: 'JOB-SECRET' }] },
  [`feedback:1766000000000:${FULL}`]: { ts: 1766000000000, email: FULL, message: 'FEEDBACK-TEXT-SECRET' },
});

test('detail: 401 without a token, 403 for a non-admin token', async () => {
  const env = envWith(fullSeed());
  assert.equal((await call(env, detailPath(FULL), { token: null })).status, 401);
  assert.equal((await call(env, detailPath(FULL), { token: await userToken() })).status, 403);
});

test('detail: 400 on missing params, 409 on a ref for another row, 404 when absent', async () => {
  const env = envWith(fullSeed());
  assert.equal((await call(env, { path: '/admin/users/detail', body: {} })).status, 400);
  assert.equal((await call(env, { path: '/admin/users/detail', body: { email: FULL } })).status, 400, 'ref missing');
  assert.equal((await call(env, { path: '/admin/users/detail', body: { ref: deleteRef(FULL) } })).status, 400, 'email missing');
  assert.equal((await call(env, detailPath(FULL, deleteRef('other@example.test')))).status, 409);
  assert.equal((await call(env, detailPath(FULL, 'deadbeefdeadbeef'))).status, 409);
  assert.equal((await call(env, detailPath('nobody@example.test'))).status, 404);
  // Email is normalized the same way the directory/delete binding is.
  assert.equal((await call(env, detailPath('  FULL@Example.test '))).status, 200);
});

test('detail: 409 when the record at the key names a different identity', async () => {
  const env = envWith({ 'user:a@example.test': { email: 'b@example.test', name: 'B' } });
  assert.equal((await call(env, detailPath('a@example.test'))).status, 409);
  const env2 = envWith({ 'user:a@example.test': '[1,2]' });
  assert.equal((await call(env2, detailPath('a@example.test'))).status, 409);
});

test('detail: whitelisted fields only; sensitive values never appear', async () => {
  const env = envWith(fullSeed());
  const { status, body } = await call(env, detailPath(FULL));
  assert.equal(status, 200, JSON.stringify(body));
  const u = body.user;
  assert.deepEqual(Object.keys(body), ['user']);
  assert.deepEqual(Object.keys(u).sort(), ['activeDayCount', 'aiFeatures', 'aiUseCount', 'attribution', 'category', 'consent',
    'country', 'createdAt', 'days', 'downloadsUsed', 'email', 'features', 'firstAiAt', 'firstExportAt', 'firstTouchChannel',
    'hasPublishedSite', 'hasResume', 'lastSeen', 'name', 'onboarding', 'outcomes', 'referralCount', 'signIn', 'testimonialStatus'].sort());
  assert.equal(u.email, FULL);
  assert.equal(u.name, 'Full Person');
  assert.equal(u.country, 'US');
  assert.equal(u.signIn, 'email');
  assert.equal(u.category, 'student');
  assert.equal(u.attribution, 'reddit');
  assert.equal(u.firstTouchChannel, 'search');
  assert.equal(u.activeDayCount, 3);
  assert.deepEqual(u.days, ['2026-12-01', '2026-12-02', '2026-12-03']);
  assert.equal(u.aiUseCount, 7);
  assert.deepEqual(u.aiFeatures, { bullet: 5, summary: 2 });
  assert.deepEqual(u.features, { download_pdf: 2, template_select: 1 });
  assert.equal(u.downloadsUsed, 4);
  assert.equal(u.firstAiAt, 1766100000000);
  assert.equal(u.firstExportAt, 1766200000000);
  assert.deepEqual(u.outcomes, [{ outcome: 'interview', ts: 1766300 }]);
  assert.equal(u.referralCount, 2);
  assert.deepEqual(u.onboarding, { stage: 'applying', targetRole: 'Analyst', seniority: 'entry', challenge: 'callbacks', heardFrom: 'friend', template: 'modern' });
  assert.deepEqual(u.consent, { marketing: true, research: false, testimonial_contact: true });
  assert.equal(u.hasResume, true);
  assert.equal(u.hasPublishedSite, true);
  assert.equal(u.testimonialStatus, 'submitted');
  const text = JSON.stringify(body);
  for (const s of ['SECRET', 'CITY', 'REGION', 'TZ-', '203.0.113', 'salt', 'hash', 'driveRefreshToken', 'referralCode', 'referredBy',
    'stripe', 'city', 'region', 'timezone', 'continent', 'plan', 'quote', 'company', 'currentRole', 'location', 'importChoice'])
    assert.ok(!text.includes(s), `must not include ${s}: ${text}`);
});

test('detail: absent fields are null, never 0 or ""', async () => {
  const env = envWith({ 'user:bare@example.test': { email: 'bare@example.test' } });
  const { status, body } = await call(env, detailPath('bare@example.test'));
  assert.equal(status, 200, JSON.stringify(body));
  const u = body.user;
  for (const k of ['name', 'createdAt', 'lastSeen', 'country', 'signIn', 'category', 'attribution', 'firstTouchChannel',
    'activeDayCount', 'days', 'aiUseCount', 'aiFeatures', 'features', 'downloadsUsed', 'firstAiAt', 'firstExportAt',
    'outcomes', 'referralCount', 'onboarding', 'consent'])
    assert.strictEqual(u[k], null, k);
  assert.equal(u.hasResume, false);
  assert.equal(u.hasPublishedSite, false);
  assert.equal(u.testimonialStatus, 'none', 'no testimonial record is the known state "none"');
  for (const v of Object.values(u)) { assert.notStrictEqual(v, 0); assert.notStrictEqual(v, ''); }
});

test('detail: blank onboarding answers, Google sign-in, unpublished site, malformed values', async () => {
  const E = 'g@example.test';
  const env = envWith({
    ['user:' + E]: { email: E, oauth: 'google', name: '', geo: { city: 'X' }, downloadsUsed: 'lots', days: 'nope', aiFeatures: [1], features: { a: 'x', b: 2 } },
    ['onboarding:' + E]: { stage: '', targetRole: '', seniority: '', challenge: 'time', heardFrom: '', template: '' },
    ['sitecfg:' + E]: { published: false },
    ['testimonial:' + E]: 'not json',
  });
  const { status, body } = await call(env, detailPath(E));
  assert.equal(status, 200, JSON.stringify(body));
  const u = body.user;
  assert.equal(u.signIn, 'google');
  assert.equal(u.name, null);
  assert.equal(u.country, null);
  assert.equal(u.downloadsUsed, null);
  assert.equal(u.days, null);
  assert.equal(u.aiFeatures, null);
  assert.deepEqual(u.features, { b: 2 });
  assert.deepEqual(u.onboarding, { stage: null, targetRole: null, seniority: null, challenge: 'time', heardFrom: null, template: null });
  assert.equal(u.hasPublishedSite, false);
  assert.equal(u.testimonialStatus, null, 'unreadable record is unknown, not "none"');
});

test('feedback list: masked who + uid, no raw email', async () => {
  const env = envWith({
    'feedback:1000:user@example.test': { ts: 1000, email: 'user@example.test', plan: 'free', rating: 'up', message: 'hi', context: 'c', page: '/app' },
    'feedback:2000:User@Example.test': { ts: 2000, email: 'User@Example.test', plan: 'free', rating: 'down', message: 'yo', context: '', page: '' },
    'feedback:3000:unknown': { ts: 3000, email: 'unknown', plan: 'free', rating: 'none', message: 'm', context: '', page: '' },
    'feedback:4000:x': { ts: 4000, message: 'no email' },
    'feedback:5000:bad': 'not json',
  });
  assert.equal((await call(env, '/feedback/list', { token: null })).status, 401);
  assert.equal((await call(env, '/feedback/list', { token: await userToken() })).status, 403);
  const { status, body } = await call(env, '/feedback/list');
  assert.equal(status, 200);
  const f = body.feedback;
  assert.equal(f.length, 4);
  assert.deepEqual(f.map(r => r.ts), [4000, 3000, 2000, 1000]);
  assert.ok(!JSON.stringify(body).includes('@example'), JSON.stringify(body));
  for (const r of f) assert.ok(!('email' in r));
  const one = f.find(r => r.ts === 1000);
  assert.deepEqual(one, { ts: 1000, who: 'u---@e---.test', uid: uidOf('user@example.test'), plan: 'free', rating: 'up', message: 'hi', context: 'c', page: '/app' });
  assert.equal(one.uid.length, 16);
  assert.equal(f.find(r => r.ts === 2000).who, 'U---@E---.test');
  assert.equal(f.find(r => r.ts === 2000).uid, one.uid, 'same person, any case, same uid');
  assert.equal(f.find(r => r.ts === 3000).who, '-----');
  assert.equal(f.find(r => r.ts === 3000).uid, null);
  assert.equal(f.find(r => r.ts === 4000).who, '-----');
});

test('profile companies: opt-in only, groups under 3 dropped; roles under 3 dropped; other counts unchanged', async () => {
  const seed = {};
  const p = (i, o) => { seed[`profile:p${i}@example.test`] = o; };
  // Acme: 3 opted in (shown) + 2 not opted in.
  p(1, { company: 'Acme', companyAggregateOptIn: true, role: 'Engineer' });
  p(2, { company: 'acme ', companyAggregateOptIn: true, role: 'engineer' });
  p(3, { company: 'ACME', companyAggregateOptIn: true, targetRole: 'Engineer' });
  p(4, { company: 'Acme', role: 'Designer' });
  p(5, { company: 'Acme', companyAggregateOptIn: 'true', role: 'Designer' });
  // Beta: 2 opted in (suppressed).
  p(6, { company: 'Beta', companyAggregateOptIn: true, testimonialFollowupEmail: true });
  p(7, { company: 'Beta', companyAggregateOptIn: true });
  // Solo: 1 opted in (suppressed); constructor-named company counts like any name.
  p(8, { company: 'constructor', companyAggregateOptIn: true, role: 'constructor' });
  p(9, { currentRole: 'Analyst' });
  seed['user:p1@example.test'] = { email: 'p1@example.test', createdAt: Date.now() - 1000 };
  const env = envWith(seed);
  const { status, body: d } = await call(env, '/admin/analytics');
  assert.equal(status, 200, JSON.stringify(d));
  const pr = d.onboarding.profile;
  assert.deepEqual({ ...pr.topCompanies }, { acme: 3 });
  assert.equal(pr.companiesMinGroup, 3);
  assert.equal(pr.companiesSuppressed, 3, 'Beta 2 + constructor 1');
  assert.equal(pr.companiesNotOptedIn, 2, 'p4 has no flag, p5 has a string, not true');
  assert.deepEqual({ ...pr.topRoles }, { engineer: 3 });
  assert.equal(pr.rolesSuppressed, 4, 'designer 2 + constructor 1 + analyst 1');
  assert.equal(pr.hasCompany, 8);
  assert.equal(pr.hasRole, 7);
  assert.equal(pr.companyOptInCount, 6);
  assert.equal(pr.emailConsentCount, 1);
});

test('profile aggregates: no profiles gives empty maps and zero suppression counts', async () => {
  const env = envWith({ 'user:a@example.test': { email: 'a@example.test', createdAt: Date.now() - 1000 } });
  const { body: d } = await call(env, '/admin/analytics');
  const pr = d.onboarding.profile;
  assert.deepEqual({ ...pr.topCompanies }, {});
  assert.deepEqual({ ...pr.topRoles }, {});
  assert.equal(pr.companiesSuppressed, 0);
  assert.equal(pr.rolesSuppressed, 0);
  assert.equal(pr.companiesNotOptedIn, 0);
});

test('detail: the email travels in the POST body; a GET with the email in the URL returns no account data', async () => {
  const env = envWith(fullSeed());
  const r = await call(env, '/admin/users/detail?email=' + encodeURIComponent(FULL) + '&ref=' + encodeURIComponent(deleteRef(FULL)));
  assert.notEqual(r.status, 200);
  assert.ok(!r.body || !r.body.user, 'no user record via the query-string form: ' + JSON.stringify(r.body));
  assert.equal((await call(env, detailPath(FULL))).status, 200);
});

test('admin testimonials: only display fields leave the worker; email and unknown stored fields never do', async () => {
  const env = envWith({
    'testimonial:named@example.test': { email: 'named@example.test', quote: 'Great', attribution: 'name', name: 'Nia', title: 'PM', company: 'Co',
      outcomeClaim: 'Got a role', photoConsent: false, channels: ['website'], status: 'approved', version: 'v1', approvedAt: 5, updatedAt: 6, ip: 'IP-SECRET', internalNote: 'NOTE-SECRET' },
    'testimonial:anon@example.test': { email: 'anon@example.test', quote: 'Quiet', attribution: 'anonymous', name: 'SHOULD-NOT-SHOW', status: 'submitted', updatedAt: 3 },
  });
  const { status, body } = await call(env, '/admin/testimonials');
  assert.equal(status, 200);
  const text = JSON.stringify(body);
  for (const secret of ['named@example.test', 'anon@example.test', 'IP-SECRET', 'NOTE-SECRET', 'SHOULD-NOT-SHOW', '"email"']) assert.ok(!text.includes(secret), secret + ' leaked: ' + text);
  const [named, anon] = body.testimonials;
  assert.deepEqual(Object.keys(named).sort(), ['approvedAt', 'attribution', 'channels', 'company', 'name', 'outcomeClaim', 'photoConsent', 'publishable', 'quote', 'status', 'title', 'updatedAt', 'version']);
  assert.equal(named.name, 'Nia'); assert.equal(named.publishable, true); assert.equal(anon.name, ''); assert.equal(anon.publishable, false);
});
