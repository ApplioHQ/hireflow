// Behavior test for the worker's /ai/cover-letter path, driven through the real
// default fetch() handler with an in-memory KV and a stubbed Workers AI binding.
// Run: node --test tests/worker-cover-letter.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
// worker.js is an ES module without a package.json "type" field; load a .mjs copy.
const dir = mkdtempSync(join(tmpdir(), 'applio-worker-'));
const modPath = join(dir, 'worker.mjs');
writeFileSync(modPath, readFileSync(process.env.WORKER_PATH || join(here, '..', 'worker', 'worker.js'), 'utf8'));
const worker = (await import(pathToFileURL(modPath).href)).default;

const SECRET = 'test-secret-not-real';
const LETTER = 'Dear Hiring Manager,\n\nI am applying for the QA Analyst role at Example Co. In my current position I test product workflows and document defects so releases ship with fewer regressions. I would bring the same steady attention to detail to your team.\n\nThank you for your time and consideration.\n\nSincerely,\nPat Doe';

function memKV(seed = {}) {
  const m = new Map(Object.entries(seed));
  return {
    m,
    async get(k, type) { const v = m.has(k) ? m.get(k) : null; if (v == null) return null; return type === 'json' ? JSON.parse(v) : v; },
    async put(k, v) { m.set(k, typeof v === 'string' ? v : JSON.stringify(v)); },
    async delete(k) { m.delete(k); },
    async list({ prefix = '' } = {}) { return { keys: [...m.keys()].filter(k => k.startsWith(prefix)).map(name => ({ name })), list_complete: true }; },
  };
}

async function sign(payload) {
  const enc = new TextEncoder();
  const b64 = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const body = b64(enc.encode(JSON.stringify(payload)));
  const key = await crypto.subtle.importKey('raw', enc.encode(SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return body + '.' + b64(await crypto.subtle.sign('HMAC', key, enc.encode(body)));
}

// The per-IP limiters are Workers Rate Limiting bindings (RL_* in worker/wrangler.toml).
// Tests leave them unbound (the worker fails open) unless they opt in with
// { ipLimit: true }, which binds a fake RL_AI with the same contract and limit.
function makeEnv(userOverrides = {}, kvSeed = {}, { ipLimit = false } = {}) {
  const email = 'qa-fixture@example.test';
  const user = { email, created: Date.now(), ...userOverrides };
  const env = {
    JWT_SECRET: SECRET,
    ALLOWED_ORIGIN: '*',
    HIREFLOW_KV: memKV({ ['user:' + email]: JSON.stringify(user), ...kvSeed }),
    aiCalls: 0,
    AI: { run: async (_m, opts) => {
      env.aiCalls++;
      if (opts && opts.stream) return new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('data: {"response":"Improved line"}\n\ndata: [DONE]\n\n')); c.close(); } });
      return { response: LETTER };
    } },
  };
  if (ipLimit) {
    const counts = new Map();
    env.RL_AI = { async limit({ key }) { const n = (counts.get(key) || 0) + 1; counts.set(key, n); return { success: n <= 20 }; } };
  }
  return { env, email };
}

async function callCoverLetter(env, token, ip = '203.0.113.7') {
  const headers = { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip };
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await worker.fetch(new Request('https://api.example.test/ai/cover-letter', {
    method: 'POST', headers,
    body: JSON.stringify({ role: 'QA Analyst', company: 'Example Co', tone: 'professional', length: 'standard', resume: { personal: { fullName: 'Pat Doe' }, experience: [{ title: 'QA Tester', description: 'Tested product workflows and documented defects' }] } }),
  }), env);
  let body = null; try { body = await res.json(); } catch (_) {}
  return { status: res.status, body };
}

test('signed-in user can generate 12 cover letters in a row with no cap and no quota field', async () => {
  const { env, email } = makeEnv();
  const token = await sign({ email, exp: Math.floor(Date.now() / 1000) + 3600 });
  for (let i = 1; i <= 12; i++) {
    const r = await callCoverLetter(env, token);
    assert.equal(r.status, 200, 'call ' + i + ' status (' + JSON.stringify(r.body) + ')');
    assert.ok(r.body.text && r.body.text.length > 60, 'call ' + i + ' returned letter text');
    assert.equal('freeRemaining' in r.body, false, 'call ' + i + ' has no freeRemaining quota field');
  }
  const saved = JSON.parse(env.HIREFLOW_KV.m.get('user:' + email));
  assert.equal(saved.coverLettersUsed, 12, 'usage is still counted for metrics');
});

test('a legacy account with a high cover-letter count is not blocked', async () => {
  const { env, email } = makeEnv({ coverLettersUsed: 50 });
  const token = await sign({ email, exp: Math.floor(Date.now() / 1000) + 3600 });
  const r = await callCoverLetter(env, token);
  assert.equal(r.status, 200);
  assert.notEqual(r.status, 402);
});

test('security: generation still requires a valid account token', async () => {
  const { env } = makeEnv();
  const r = await callCoverLetter(env, null);
  assert.equal(r.status, 401);
  assert.equal(env.aiCalls, 0, 'model never called without auth');
});

// Pin the clock so per-minute windows are deterministic.
function withClock(startMs) {
  const real = Date.now; let now = startMs;
  Date.now = () => now;
  return { advance(ms) { now += ms; }, restore() { Date.now = real; } };
}
const MIN0 = Math.floor(Date.UTC(2026, 11, 22, 15, 0, 5) / 60000) * 60000 + 5000;

test('no daily allowance: 450 generations in one day (old cap was 400) all succeed when paced', async () => {
  const clock = withClock(MIN0);
  try {
    const { env, email } = makeEnv();
    const token = await sign({ email, exp: Math.floor(MIN0 / 1000) + 86400 });
    let ok = 0;
    for (let i = 0; i < 450; i++) {
      if (i && i % 30 === 0) clock.advance(60000);
      const r = await callCoverLetter(env, token);
      if (r.status === 200) ok++; else assert.fail('call ' + (i + 1) + ' -> ' + r.status + ' ' + JSON.stringify(r.body));
    }
    assert.equal(ok, 450);
    assert.equal([...env.HIREFLOW_KV.m.keys()].some(k => k.startsWith('airate:')), false, 'no daily counter is written');
  } finally { clock.restore(); }
});

test('a legacy daily counter at the old cap no longer blocks anything', async () => {
  const day = new Date().toISOString().slice(0, 10);
  const { env, email } = makeEnv({}, { ['airate:qa-fixture@example.test:' + day]: '400' });
  const token = await sign({ email, exp: Math.floor(Date.now() / 1000) + 3600 });
  const r = await callCoverLetter(env, token);
  assert.equal(r.status, 200);
});

test('abuse guard: a burst over 30/min per account gets a short 429 with Retry-After, then recovers', async () => {
  const clock = withClock(MIN0);
  try {
    const { env, email } = makeEnv();
    const token = await sign({ email, exp: Math.floor(MIN0 / 1000) + 3600 });
    for (let i = 0; i < 30; i++) assert.equal((await callCoverLetter(env, token)).status, 200, 'burst call ' + (i + 1));
    const before = env.aiCalls;
    const res = await worker.fetch(new Request('https://api.example.test/ai/cover-letter', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ role: 'QA Analyst', company: 'Example Co', resume: { personal: { fullName: 'Pat Doe' } } }),
    }), env);
    const body = await res.json();
    assert.equal(res.status, 429);
    assert.equal(env.aiCalls, before, 'model not called when throttled');
    const ra = Number(res.headers.get('Retry-After'));
    assert.ok(ra >= 1 && ra <= 60, 'Retry-After within the minute: ' + ra);
    assert.equal(body.retryAfter, ra);
    assert.match(body.error, /wait \d+ seconds/);
    assert.doesNotMatch(body.error, /daily|today|tomorrow|midnight|limit reached|upgrade|plan/i);
    clock.advance(ra * 1000);
    assert.equal((await callCoverLetter(env, token)).status, 200, 'works again after Retry-After');
  } finally { clock.restore(); }
});

test('abuse guard is per account: another account is unaffected by one account\'s burst', async () => {
  const clock = withClock(MIN0);
  try {
    const { env, email } = makeEnv();
    const other = 'qa-other@example.test';
    await env.HIREFLOW_KV.put('user:' + other, JSON.stringify({ email: other, created: Date.now() }));
    const t1 = await sign({ email, exp: Math.floor(MIN0 / 1000) + 3600 });
    const t2 = await sign({ email: other, exp: Math.floor(MIN0 / 1000) + 3600 });
    for (let i = 0; i < 31; i++) await callCoverLetter(env, t1);
    assert.equal((await callCoverLetter(env, t1)).status, 429);
    assert.equal((await callCoverLetter(env, t2)).status, 200);
  } finally { clock.restore(); }
});

test('per-IP limiter logic (20/min) works when its RL_AI binding exists', async () => {
  const { env, email } = makeEnv({}, {}, { ipLimit: true });
  const token = await sign({ email, exp: Math.floor(Date.now() / 1000) + 3600 });
  const statuses = [];
  for (let i = 0; i < 21; i++) statuses.push((await callCoverLetter(env, token, '198.51.100.9')).status);
  assert.deepEqual(statuses.slice(0, 20), Array(20).fill(200));
  assert.equal(statuses[20], 429);
});

async function callStream(env, token) {
  const res = await worker.fetch(new Request('https://api.example.test/ai/stream/improve', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify({ text: 'Tested product workflows and documented defects', section: 'experience', title: 'QA Analyst' }),
  }), env);
  return { status: res.status, retryAfter: res.headers.get('Retry-After'), text: await res.text() };
}

test('streaming AI (editor improve): no daily cap, same short burst guard', async () => {
  const clock = withClock(MIN0);
  try {
    const day = new Date(MIN0).toISOString().slice(0, 10);
    const { env, email } = makeEnv({}, { ['airate:qa-fixture@example.test:' + day]: '400' });
    const token = await sign({ email, exp: Math.floor(MIN0 / 1000) + 3600 });
    const first = await callStream(env, token);
    assert.equal(first.status, 200, 'legacy daily counter does not block: ' + first.text.slice(0, 120));
    for (let i = 1; i < 30; i++) await callStream(env, token);
    const r = await callStream(env, token);
    assert.equal(r.status, 429);
    assert.ok(Number(r.retryAfter) >= 1);
    assert.doesNotMatch(r.text, /daily|tomorrow|today/i);
  } finally { clock.restore(); }
});

test('security: global AI kill switch still applies', async () => {
  const { env, email } = makeEnv({}, { 'system:ai_disabled_until': String(Math.floor(Date.now() / 1000) + 600) });
  const token = await sign({ email, exp: Math.floor(Date.now() / 1000) + 3600 });
  const r = await callCoverLetter(env, token);
  assert.equal(r.status, 503);
});
