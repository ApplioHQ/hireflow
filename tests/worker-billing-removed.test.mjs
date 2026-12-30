// Billing is retired: legacy billing routes answer harmlessly, nothing grants or
// gates a paid plan, and existing accounts keep their data. Driven through the real
// worker fetch() handler with an in-memory KV, synthetic records and a stubbed fetch.
// Run: node --test tests/worker-billing-removed.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHmac } from 'node:crypto';

const here = dirname(fileURLToPath(import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'applio-billing-'));
const modPath = join(dir, 'worker.mjs');
writeFileSync(modPath, readFileSync(join(here, '..', 'worker', 'worker.js'), 'utf8'));
const worker = (await import(pathToFileURL(modPath).href)).default;

const SECRET = 'test-secret-not-real';
const WHSEC = 'whsec_test_not_real';
const PAYWALL = /\b(premium|lifetime|upgrade|paywall|subscribe|subscription|free tries|limit reached|quota|plan required)\b/i;

function memKV(seed = {}) {
  const m = new Map(Object.entries(seed).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
  const writes = [];
  return {
    m, writes,
    async get(k, type) { const v = m.has(k) ? m.get(k) : null; if (v == null) return null; return type === 'json' ? JSON.parse(v) : v; },
    async put(k, v) { writes.push(k); m.set(k, typeof v === 'string' ? v : JSON.stringify(v)); },
    async delete(k) { writes.push('delete:' + k); m.delete(k); },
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
const tokenFor = (email) => sign({ email, exp: Math.floor(Date.now() / 1000) + 3600 });

// Every outbound fetch is recorded and fails, so nothing can leave the process and
// fail-open paths (e.g. signup MX lookup) are exercised.
function stubFetch(t) {
  const real = globalThis.fetch, calls = [];
  globalThis.fetch = async (url) => { calls.push(String(url && url.url || url)); throw new Error('network disabled in test'); };
  t.after(() => { globalThis.fetch = real; });
  return calls;
}
async function call(env, path, { method = 'GET', body, token, headers: extra = {}, raw } = {}) {
  const headers = { 'Content-Type': 'application/json', Origin: 'https://appliohq.com', ...extra };
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await worker.fetch(new Request('https://api.example.test' + path, {
    method, headers, body: raw != null ? raw : (body ? JSON.stringify(body) : undefined),
  }), env, { waitUntil() {} });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch {}
  return { status: res.status, body: json, text, headers: res.headers };
}
const envWith = (seed, extra = {}) => ({ JWT_SECRET: SECRET, ALLOWED_ORIGIN: '*', ONE_ACCOUNT_PER_IP: 'off', HIREFLOW_KV: memKV(seed), ...extra });

// Legacy accounts from before Applio became free, with every billing field they may carry.
const LEGACY = {
  'premium@example.test': { email: 'premium@example.test', plan: 'premium', isPaid: true, stripeCustomerId: 'cus_TEST1', stripeSubscriptionId: 'sub_TEST1', currentPeriodEnd: 4102444800, createdAt: Date.parse('2026-05-01T00:00:00Z'), downloadsUsed: 3 },
  'lifetime@example.test': { email: 'lifetime@example.test', plan: 'lifetime', stripeCustomerId: 'cus_TEST2', currentPeriodEnd: null, createdAt: Date.parse('2026-04-01T00:00:00Z') },
  'comp@example.test': { email: 'comp@example.test', plan: 'premium', promoEarlyBird: true, promoGrantedAt: 1, currentPeriodEnd: 1, studentUntil: 4102444800, studentClaimedAt: 1, referralCode: 'ABCDEF', referralCount: 2, createdAt: Date.parse('2026-06-01T00:00:00Z') },
};
const BILLING_FIELDS = ['plan', 'isPaid', 'stripeCustomerId', 'stripeSubscriptionId', 'currentPeriodEnd', 'promoEarlyBird', 'promoGrantedAt', 'studentUntil', 'studentClaimedAt', 'referralCode', 'referralCount'];
const legacySeed = () => Object.fromEntries(Object.entries(LEGACY).map(([e, u]) => ['user:' + e, u]));
const pick = (o) => Object.fromEntries(BILLING_FIELDS.filter(k => k in o).map(k => [k, o[k]]));
const userIn = (env, email) => JSON.parse(env.HIREFLOW_KV.m.get('user:' + email));
const accountWrites = (kv) => kv.writes.filter(k => k.startsWith('user:') || k.startsWith('stripe') || k.startsWith('promo:') || k.startsWith('stats:student'));

test('checkout and portal: 410 with CORS and a free message; no Stripe call, no account write', async (t) => {
  const calls = stubFetch(t);
  const env = envWith(legacySeed(), { STRIPE_SECRET_KEY: 'sk_test_x', PREMIUM_PRICE_ID: 'price_x', LIFETIME_PRICE_ID: 'price_y' });
  const token = await tokenFor('premium@example.test');
  for (const path of ['/stripe/checkout', '/stripe/portal']) {
    for (const body of [{ plan: 'premium' }, { plan: 'lifetime' }, {}]) {
      const r = await call(env, path, { method: 'POST', body, token });
      assert.equal(r.status, 410, path);
      assert.equal(r.body.error, 'Applio is free; there is nothing to buy.');
      assert.ok(!('url' in r.body), 'never returns a checkout or portal URL');
      assert.equal(r.headers.get('Access-Control-Allow-Origin'), '*', 'CORS so a stale page can read the error');
    }
    const anon = await call(env, path, { method: 'POST', body: { plan: 'premium' } });
    assert.equal(anon.status, 410, 'unauthenticated callers get the same answer');
  }
  assert.ok(!calls.some(u => u.includes('stripe.com')), 'no Stripe call');
  assert.deepEqual(accountWrites(env.HIREFLOW_KV), [], 'no account or billing writes');
});

test('/me/sync: says everything is unlocked, never calls Stripe or changes the account', async (t) => {
  const calls = stubFetch(t);
  const env = envWith(legacySeed(), { STRIPE_SECRET_KEY: 'sk_test_x' });
  for (const email of Object.keys(LEGACY)) {
    const before = env.HIREFLOW_KV.m.get('user:' + email);
    const r = await call(env, '/me/sync', { method: 'POST', token: await tokenFor(email) });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { ok: true, linked: false, plan: 'free', hasStripeCustomer: false, message: 'Applio is free. Every feature is already unlocked.' });
    assert.equal(env.HIREFLOW_KV.m.get('user:' + email), before, 'user record byte-identical');
  }
  assert.equal((await call(env, '/me/sync', { method: 'POST' })).status, 401, 'still requires sign-in');
  assert.ok(!calls.some(u => u.includes('stripe.com')));
  assert.ok(![...env.HIREFLOW_KV.m.keys()].some(k => k.startsWith('stripeCustomer:')), 'no customer index written');
});

function stripeSig(body, secret = WHSEC, ts = Math.floor(Date.now() / 1000)) {
  return `t=${ts},v1=${createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex')}`;
}
const evt = (type, object) => JSON.stringify({ id: 'evt_test', type, livemode: false, data: { object } });

test('webhook: signed events are acknowledged with 200 and change no account; bad or missing signatures are 400', async (t) => {
  const calls = stubFetch(t);
  const env = envWith({ ...legacySeed(), 'stripeCustomer:cus_TEST1': 'premium@example.test' }, { STRIPE_WEBHOOK_KEY: WHSEC, STRIPE_SECRET_KEY: 'sk_test_x' });
  const snapshot = new Map([...env.HIREFLOW_KV.m].filter(([k]) => k.startsWith('user:')));
  const events = [
    evt('checkout.session.completed', { client_reference_id: 'comp@example.test', customer: 'cus_NEW', mode: 'subscription', subscription: 'sub_NEW', metadata: { plan: 'premium', email: 'comp@example.test' } }),
    evt('checkout.session.completed', { customer_email: 'lifetime@example.test', mode: 'payment', metadata: { plan: 'lifetime' } }),
    evt('customer.subscription.updated', { id: 'sub_TEST1', customer: 'cus_TEST1', status: 'active', current_period_end: 1 }),
    evt('customer.subscription.created', { id: 'sub_X', customer: 'cus_UNKNOWN', status: 'trialing', current_period_end: 1 }),
    evt('customer.subscription.deleted', { id: 'sub_TEST1', customer: 'cus_TEST1' }),
    evt('invoice.paid', { customer: 'cus_TEST1' }),
  ];
  for (const raw of events) {
    const r = await call(env, '/stripe/webhook', { method: 'POST', raw, headers: { 'Stripe-Signature': stripeSig(raw) } });
    assert.equal(r.status, 200, JSON.parse(raw).type);
    assert.deepEqual(r.body, { received: true });
  }
  for (const [k, v] of snapshot) assert.equal(env.HIREFLOW_KV.m.get(k), v, `${k} unchanged`);
  const last = JSON.parse(env.HIREFLOW_KV.m.get('system:stripe_webhook_last'));
  assert.deepEqual(Object.keys(last).sort(), ['at', 'livemode', 'type']);
  assert.equal(last.type, 'invoice.paid');
  assert.doesNotMatch(env.HIREFLOW_KV.m.get('system:stripe_webhook_last'), /@|cus_|sub_/, 'no customer data stored');
  assert.deepEqual(accountWrites(env.HIREFLOW_KV), [], 'no account or billing writes');

  const raw = events[0];
  assert.equal((await call(env, '/stripe/webhook', { method: 'POST', raw })).status, 400, 'missing signature');
  assert.equal((await call(env, '/stripe/webhook', { method: 'POST', raw, headers: { 'Stripe-Signature': stripeSig(raw, 'whsec_wrong') } })).status, 400, 'wrong secret');
  assert.equal((await call(env, '/stripe/webhook', { method: 'POST', raw, headers: { 'Stripe-Signature': stripeSig(raw, WHSEC, Math.floor(Date.now() / 1000) - 3600) } })).status, 400, 'replayed (stale timestamp)');
  const noKey = envWith(legacySeed());
  assert.equal((await call(noKey, '/stripe/webhook', { method: 'POST', raw, headers: { 'Stripe-Signature': stripeSig(raw) } })).status, 400, 'no webhook secret configured: rejected, not crashed');
  assert.ok(!calls.some(u => u.includes('stripe.com')), 'no Stripe call');
});

test('legacy paid, lifetime, comped and student accounts load unchanged with full access', async (t) => {
  stubFetch(t);
  const env = envWith(legacySeed());
  for (const [email, rec] of Object.entries(LEGACY)) {
    const token = await tokenFor(email);
    const me = await call(env, '/me', { token });
    assert.equal(me.status, 200, email);
    assert.equal(me.body.email, email);
    assert.equal(me.body.isPaid, true, 'full access');
    assert.equal(me.body.plan, 'free', 'no paid tier is presented');
    assert.ok(me.body.downloadLimit >= 999999);
    const prof = await call(env, '/profile', { token });
    assert.equal(prof.status, 200, `${email} profile loads`);
    for (let i = 0; i < 3; i++) {
      const d = await call(env, '/downloads/increment', { method: 'POST', token });
      assert.equal(d.status, 200);
      assert.equal(d.body.allowed, true);
      assert.equal(d.body.ok, true);
    }
    assert.deepEqual(pick(userIn(env, email)), pick(rec), `${email} keeps every billing field as stored`);
  }
});

test('downloads stay unlimited far past the old 10-download limit, even with FREE_DOWNLOAD_LIMIT set', async (t) => {
  stubFetch(t);
  const env = envWith({ 'user:heavy@example.test': { email: 'heavy@example.test', plan: 'free', downloadsUsed: 500, createdAt: 1 } }, { FREE_DOWNLOAD_LIMIT: '10' });
  const r = await call(env, '/downloads/increment', { method: 'POST', token: await tokenFor('heavy@example.test') });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: true, downloadsUsed: 501, allowed: true });
});

test('signup grants no comp or referral premium; referral tracking and promo config are preserved', async (t) => {
  const calls = stubFetch(t);
  const promo = JSON.stringify({ enabled: true, limit: 100, endsAt: 4102444800, grantDays: 60, granted: 5 });
  const env = envWith({ ...legacySeed(), 'promo:earlybird': promo, 'ref:ABCDEF': 'comp@example.test' });
  const r = await call(env, '/auth/signup', { method: 'POST', body: { email: 'new@example.test', password: 'correct-horse-battery', referralCode: 'abcdef' } });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.promoEarlyBird, false, 'response field kept for old clients, always false');
  const nu = userIn(env, 'new@example.test');
  assert.equal(nu.plan, 'free');
  assert.ok(!('currentPeriodEnd' in nu) && !nu.promoEarlyBird, 'no comp period');
  assert.equal(nu.referredBy, 'ABCDEF', 'referral attribution kept');
  const ref = userIn(env, 'comp@example.test');
  assert.equal(ref.referralCount, 3, 'referrer count still increments');
  assert.equal(ref.plan, 'premium', 'referrer plan untouched (no premium days added)');
  assert.equal(ref.currentPeriodEnd, 1, 'referrer period untouched');
  assert.equal(env.HIREFLOW_KV.m.get('promo:earlybird'), promo, 'promo config not bumped');
  assert.ok(!calls.some(u => u.includes('stripe.com')));
});

test('retired promo and student endpoints answer harmlessly without writes', async (t) => {
  stubFetch(t);
  const env = envWith({ ...legacySeed(), 'user:s@school.edu': { email: 's@school.edu', plan: 'free', createdAt: 1 } });
  const eb = await call(env, '/promo/earlybird');
  assert.equal(eb.status, 200);
  assert.equal(eb.body.active, false);
  assert.equal(eb.body.remaining, 0);
  for (const email of ['s@school.edu', 'premium@example.test']) {
    const before = env.HIREFLOW_KV.m.get('user:' + email);
    const r = await call(env, '/student/claim', { method: 'POST', token: await tokenFor(email) });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { ok: true, free: true, message: 'Applio is free for everyone, students included.' });
    assert.equal(env.HIREFLOW_KV.m.get('user:' + email), before);
  }
  assert.ok(!env.HIREFLOW_KV.m.has('stats:student_claims'));
  assert.equal((await call(env, '/student/claim', { method: 'POST' })).status, 401);
});

test('no response on these paths carries paywall or paid-plan copy, and none is a 402', async (t) => {
  stubFetch(t);
  const env = envWith(legacySeed(), { STRIPE_WEBHOOK_KEY: WHSEC });
  const token = await tokenFor('premium@example.test');
  for (const [path, opts] of [
    ['/stripe/checkout', { method: 'POST', body: { plan: 'premium' }, token }], ['/stripe/portal', { method: 'POST', token }],
    ['/me/sync', { method: 'POST', token }], ['/me', { token }], ['/promo/earlybird', {}],
    ['/student/claim', { method: 'POST', token }], ['/downloads/increment', { method: 'POST', token }],
  ]) {
    const r = await call(env, path, opts);
    assert.notEqual(r.status, 402, `${path}: never 402`);
    // The fixture email itself contains "premium"; strip it so only response copy is checked.
    assert.doesNotMatch(r.text.split('premium@example.test').join(''), PAYWALL, `${path}: ${r.text.slice(0, 200)}`);
  }
});

test('admin analytics: no revenue or promo figures; read-only legacy billing counts instead', async (t) => {
  stubFetch(t);
  const env = envWith(legacySeed());
  const adminToken = await sign({ email: 'admin@example.test', role: 'admin', exp: Math.floor(Date.now() / 1000) + 3600 });
  const r = await call(env, '/admin/analytics', { token: adminToken });
  assert.equal(r.status, 200, r.text.slice(0, 200));
  for (const k of ['mrr', 'lifetimeRevenue', 'payingCustomers', 'activePremiumSubs', 'compedPremium', 'earlyBird', 'plans', 'conversionRate', 'activeSubs', 'stripeLinked']) {
    assert.ok(!(k in r.body), `${k} removed`);
  }
  assert.deepEqual(r.body.legacyBilling, { stripeLinked: 2, withSubscriptionId: 1, lifetimePlan: 1, premiumPeriodActive: 1 });
  assert.equal(r.body.total, 3);
});
