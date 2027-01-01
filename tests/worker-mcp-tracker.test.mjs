// MCP connector tokens and the personal job-tracker tools (list_jobs, save_job,
// update_job_status, add_job_note). Driven through the real worker fetch() handler with
// an in-memory KV, fake rate limiters and synthetic tokens. No network, no real keys.
// Run: node --test tests/worker-mcp-tracker.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'applio-mcp-tracker-'));
const modPath = join(dir, 'worker.mjs');
writeFileSync(modPath, readFileSync(join(here, '..', 'worker', 'worker.js'), 'utf8'));
const worker = (await import(pathToFileURL(modPath).href)).default;

const SECRET = 'test-secret-not-real';
const A = 'alice@example.test';
const B = 'bob@example.test';

function memKV(seed = {}) {
  const m = new Map(Object.entries(seed).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
  const kv = {
    m, puts: 0,
    async get(k, type) { const v = m.has(k) ? m.get(k) : null; if (v == null) return null; return type === 'json' ? JSON.parse(v) : v; },
    async put(k, v) { kv.puts++; m.set(k, typeof v === 'string' ? v : JSON.stringify(v)); },
    async delete(k) { m.delete(k); },
    async list({ prefix = '' } = {}) { return { keys: [...m.keys()].filter(k => k.startsWith(prefix)).sort().map(name => ({ name })), list_complete: true }; },
  };
  return kv;
}
function fakeLimiter(limit) {
  const counts = new Map();
  return { counts, async limit({ key }) { const n = (counts.get(key) || 0) + 1; counts.set(key, n); return { success: n <= limit }; } };
}
async function sign(payload) {
  const enc = new TextEncoder();
  const b64 = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const body = b64(enc.encode(JSON.stringify(payload)));
  const key = await crypto.subtle.importKey('raw', enc.encode(SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return body + '.' + b64(await crypto.subtle.sign('HMAC', key, enc.encode(body)));
}
const session = (email) => sign({ email, exp: Math.floor(Date.now() / 1000) + 3600 });
const user = (email) => ({ email, plan: 'free', createdAt: 1, hash: 'x', salt: 'y' });

function makeEnv(seed = {}, extra = {}) {
  return {
    JWT_SECRET: SECRET, ALLOWED_ORIGIN: '*',
    HIREFLOW_KV: memKV({ [`user:${A}`]: user(A), [`user:${B}`]: user(B), ...seed }),
    RL_GLOBAL: fakeLimiter(10000), RL_AUTH: fakeLimiter(10000), RL_AI: fakeLimiter(10000), RL_JOBS: fakeLimiter(10000),
    ...extra,
  };
}
async function call(env, path, { method = 'GET', body, token, query = '' } = {}) {
  const headers = { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.7' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await worker.fetch(new Request('https://api.example.test' + path + query, { method, headers, body: body ? JSON.stringify(body) : undefined }), env);
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}
let rid = 0;
async function tool(env, name, args, { token, query } = {}) {
  const r = await call(env, '/mcp', { method: 'POST', token, query, body: { jsonrpc: '2.0', id: ++rid, method: 'tools/call', params: { name, arguments: args } } });
  assert.equal(r.status, 200);
  const res = r.body.result;
  return { text: res.content.map(c => c.text).join('\n'), isError: !!res.isError };
}
async function mintToken(env, email, opts = {}) {
  const r = await call(env, '/mcp/token', { method: 'POST', token: await session(email), body: opts });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
}
const jobsDoc = (env, email) => JSON.parse(env.HIREFLOW_KV.m.get(`jobs:${email}`) || 'null');
const EXISTING = { id: 1700000000000, addedAt: 1700000000000, statusAt: 1700000000000, title: 'Data Analyst', company: 'Example Co', location: 'Austin, TX', status: 'Applied', notes: 'Referred by a friend', jd: 'synthetic jd',
  contacts: [{ name: 'Sam Example', email: 'sam@example.test' }], followUpAt: 1700900000000, resumeRef: { id: 'r1', label: 'Analyst v2' }, someFutureField: { keep: true } };
const seededJobs = (email = A) => ({ [`jobs:${email}`]: { jobs: [structuredClone(EXISTING)], updatedAt: 1700000000000, futureDocKey: 'keep-me' } });

test('tools/list: tracker tools are listed with MCP annotations; read tools are read-only', async () => {
  const env = makeEnv();
  const r = await call(env, '/mcp', { method: 'POST', body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } });
  const tools = Object.fromEntries(r.body.result.tools.map(t => [t.name, t]));
  for (const n of ['list_jobs', 'save_job', 'update_job_status', 'add_job_note']) assert.ok(tools[n], n + ' listed');
  assert.equal(tools.list_jobs.annotations.readOnlyHint, true);
  assert.equal(tools.save_job.annotations.readOnlyHint, false);
  assert.equal(tools.save_job.annotations.destructiveHint, false);
  assert.equal(tools.update_job_status.annotations.destructiveHint, true);
  assert.equal(tools.add_job_note.annotations.idempotentHint, false);
  for (const n of ['search_jobs', 'ats_score', 'extract_job_keywords', 'list_resume_templates', 'tailor_resume']) assert.equal(tools[n].annotations.readOnlyHint, true, n);
  assert.deepEqual(tools.update_job_status.inputSchema.properties.status.enum, ['Saved', 'Applied', 'Interviewing', 'Offer', 'Rejected']);
  assert.ok(!r.body.result.tools.some(t => /delete|remove/i.test(t.name)), 'no delete tool');
});

test('connector token: tracker scopes are opt-in, status is readable, and it is not a session token', async () => {
  const env = makeEnv(seededJobs());
  const basic = await mintToken(env, A);
  assert.deepEqual(basic.scopes, ['ai']);
  const read = await mintToken(env, A, { tracker_read: true });
  assert.deepEqual(read.scopes, ['ai', 'tracker:read']);
  const write = await mintToken(env, A, { tracker_write: true });
  assert.deepEqual(write.scopes, ['ai', 'tracker:read', 'tracker:write']);
  const status = await call(env, '/mcp/token', { token: await session(A) });
  assert.equal(status.body.active, true);
  assert.deepEqual(status.body.scopes, ['ai', 'tracker:read', 'tracker:write']);
  assert.ok(!('token' in status.body), 'status never re-shows the token');
  // The connector token cannot be used on the regular API.
  assert.equal((await call(env, '/jobs', { token: write.token })).status, 401);
  assert.equal((await call(env, '/mcp/token', { method: 'POST', token: write.token, body: { tracker_write: true } })).status, 401);
  assert.equal((await call(env, '/mcp/token')).status, 401, 'minting needs a sign-in');
});

test('admin tokens cannot mint connector tokens', async () => {
  const env = makeEnv();
  const admin = await sign({ email: 'ADMIN', role: 'admin', exp: Math.floor(Date.now() / 1000) + 3600 });
  assert.equal((await call(env, '/mcp/token', { method: 'POST', token: admin, body: { tracker_write: true } })).status, 403);
});

test('without the right scope, tracker tools refuse and nothing is written', async () => {
  const env = makeEnv(seededJobs());
  const before = env.HIREFLOW_KV.m.get(`jobs:${A}`);
  const none = await tool(env, 'list_jobs', {});
  assert.match(none.text, /connector URL with tracker access/);
  const legacy = await session(A);
  const l1 = await tool(env, 'list_jobs', {}, { token: legacy });
  assert.equal(l1.isError, true); assert.match(l1.text, /not given permission to view your tracker/);
  const l2 = await tool(env, 'save_job', { title: 'X', company: 'Y' }, { token: legacy });
  assert.equal(l2.isError, true); assert.match(l2.text, /save and update jobs/);
  const ro = (await mintToken(env, A, { tracker_read: true })).token;
  const list = await tool(env, 'list_jobs', {}, { token: ro });
  assert.equal(list.isError, false); assert.match(list.text, /\[1700000000000\] Data Analyst at Example Co \| Applied/);
  for (const [n, a] of [['save_job', { title: 'X', company: 'Y' }], ['update_job_status', { job_id: EXISTING.id, status: 'Offer' }], ['add_job_note', { job_id: EXISTING.id, note: 'hi' }]]) {
    const r = await tool(env, n, a, { token: ro });
    assert.equal(r.isError, true, n); assert.match(r.text, /not given permission/);
  }
  assert.equal(env.HIREFLOW_KV.m.get(`jobs:${A}`), before);
});

test('scopes come from the stored record, so a signed token claiming more scope gets no more', async () => {
  const env = makeEnv(seededJobs());
  const ro = await mintToken(env, A, { tracker_read: true });
  const jti = env.HIREFLOW_KV.m.get(`mcptok:${A}`) && JSON.parse(env.HIREFLOW_KV.m.get(`mcptok:${A}`)).jti;
  const claimed = await sign({ email: A, purpose: 'mcp', jti, scope: ['ai', 'tracker:read', 'tracker:write'], exp: Math.floor(Date.now() / 1000) + 3600 });
  const r = await tool(env, 'save_job', { title: 'X', company: 'Y' }, { token: claimed });
  assert.equal(r.isError, true); assert.match(r.text, /not given permission/);
  assert.ok(ro.token);
});

test('save_job: needs a synced tracker, validates input, keeps every existing field, and dedupes', async () => {
  const env = makeEnv();
  const tok = (await mintToken(env, A, { tracker_write: true })).token;
  const unsynced = await tool(env, 'save_job', { title: 'Engineer', company: 'Acme' }, { token: tok });
  assert.equal(unsynced.isError, true); assert.match(unsynced.text, /has not synced yet/);
  assert.equal(env.HIREFLOW_KV.m.get(`jobs:${A}`), undefined, 'no doc created');

  env.HIREFLOW_KV.m.set(`jobs:${A}`, JSON.stringify(seededJobs()[`jobs:${A}`]));
  for (const [args, re] of [
    [{ title: 'Eng', company: 'Acme', url: 'javascript:alert(1)' }, /http or https/],
    [{ title: 'Eng', company: 'Acme', url: 'ftp://example.test/x' }, /http or https/],
    [{ title: 'Eng', company: 'Acme', status: 'Hired' }, /status must be one of/],
    [{ title: 'x'.repeat(201), company: 'Acme' }, /200 characters or fewer/],
    [{ title: 'Eng', company: '' }, /company is required/],
    [{ title: 'Eng', company: 'Acme', notes: 'n'.repeat(2001) }, /2000 characters/],
  ]) {
    const r = await tool(env, 'save_job', args, { token: tok });
    assert.equal(r.isError, true, JSON.stringify(args)); assert.match(r.text, re);
  }
  assert.equal(jobsDoc(env, A).jobs.length, 1, 'invalid input wrote nothing');

  const saved = await tool(env, 'save_job', { title: 'Platform Engineer', company: 'Acme', url: 'https://jobs.example.test/42', location: 'Remote', notes: 'Looks good' }, { token: tok });
  assert.equal(saved.isError, false, saved.text); assert.match(saved.text, /Saved to your tracker/);
  const doc = jobsDoc(env, A);
  assert.equal(doc.futureDocKey, 'keep-me');
  assert.ok(doc.updatedAt > 1700000000000);
  assert.equal(doc.jobs.length, 2);
  const [job, old] = doc.jobs;
  assert.equal(job.title, 'Platform Engineer'); assert.equal(job.status, 'Saved'); assert.equal(job.url, 'https://jobs.example.test/42');
  assert.equal(job.notes, 'Looks good\nhttps://jobs.example.test/42');
  assert.equal(typeof job.id, 'number'); assert.ok(job.id > EXISTING.id); assert.equal(job.addedAt, job.statusAt);
  assert.deepEqual(old, EXISTING, 'existing job is untouched, unknown fields included');

  const again = await tool(env, 'save_job', { title: 'Other title', company: 'Other', url: 'https://jobs.example.test/42' }, { token: tok });
  assert.match(again.text, /Already in your tracker/);
  const sameName = await tool(env, 'save_job', { title: 'data analyst', company: 'EXAMPLE CO' }, { token: tok });
  assert.match(sameName.text, /Already in your tracker/);
  assert.equal(jobsDoc(env, A).jobs.length, 2);
});

test('update_job_status returns before and after and keeps the rest of the record', async () => {
  const env = makeEnv(seededJobs());
  const tok = (await mintToken(env, A, { tracker_write: true })).token;
  const r = await tool(env, 'update_job_status', { job_id: String(EXISTING.id), status: 'interviewing' }, { token: tok });
  assert.equal(r.isError, false, r.text);
  assert.match(r.text, /Applied -> Interviewing/);
  const job = jobsDoc(env, A).jobs[0];
  assert.equal(job.status, 'Interviewing'); assert.ok(job.statusAt > EXISTING.statusAt);
  const { status, statusAt, ...rest } = job; const { status: s0, statusAt: t0, ...rest0 } = EXISTING;
  assert.deepEqual(rest, rest0);
  const puts = env.HIREFLOW_KV.puts;
  const same = await tool(env, 'update_job_status', { job_id: EXISTING.id, status: 'Interviewing' }, { token: tok });
  assert.match(same.text, /No change/); assert.equal(env.HIREFLOW_KV.puts, puts, 'no-op does not write');
  const missing = await tool(env, 'update_job_status', { job_id: 123, status: 'Offer' }, { token: tok });
  assert.equal(missing.isError, true); assert.match(missing.text, /No job with id 123/);
});

test('add_job_note appends a dated line, keeps prior notes, and is bounded', async () => {
  const env = makeEnv(seededJobs());
  const tok = (await mintToken(env, A, { tracker_write: true })).token;
  const r = await tool(env, 'add_job_note', { job_id: EXISTING.id, note: 'Phone screen booked' }, { token: tok });
  assert.equal(r.isError, false, r.text);
  const notes = jobsDoc(env, A).jobs[0].notes;
  assert.match(notes, /^Referred by a friend\n\[\d{4}-\d{2}-\d{2}\] Phone screen booked$/);
  assert.match((await tool(env, 'add_job_note', { job_id: EXISTING.id, note: 'n'.repeat(1001) }, { token: tok })).text, /1000 characters/);
  for (let i = 0; i < 3; i++) await tool(env, 'add_job_note', { job_id: EXISTING.id, note: 'm'.repeat(990) }, { token: tok });
  const full = await tool(env, 'add_job_note', { job_id: EXISTING.id, note: 'm'.repeat(990) }, { token: tok });
  assert.equal(full.isError, true); assert.match(full.text, /notes are full/);
  assert.ok(jobsDoc(env, A).jobs[0].notes.length <= 4000);
});

test('each token only sees and changes its own tracker', async () => {
  const env = makeEnv({ ...seededJobs(A), [`jobs:${B}`]: { jobs: [{ id: 5, title: 'Bob Secret Role', company: 'Bob Co', status: 'Offer' }], updatedAt: 5 } });
  const tokA = (await mintToken(env, A, { tracker_write: true })).token;
  const list = await tool(env, 'list_jobs', {}, { token: tokA });
  assert.doesNotMatch(list.text, /Bob Secret Role/);
  const r = await tool(env, 'update_job_status', { job_id: 5, status: 'Rejected' }, { token: tokA });
  assert.equal(r.isError, true);
  assert.equal(jobsDoc(env, B).jobs[0].status, 'Offer');
});

test('revoking or replacing a connector token disables the old one; expired tokens fail', async () => {
  const env = makeEnv(seededJobs());
  const first = (await mintToken(env, A, { tracker_read: true })).token;
  const second = (await mintToken(env, A, { tracker_read: true })).token;
  assert.equal((await tool(env, 'list_jobs', {}, { token: first })).isError, true, 'replaced token is dead');
  assert.equal((await tool(env, 'list_jobs', {}, { token: second })).isError, false);
  assert.equal((await call(env, '/mcp/token/revoke', { method: 'POST', token: await session(A) })).status, 200);
  const dead = await tool(env, 'list_jobs', {}, { query: '?token=' + encodeURIComponent(second) });
  assert.equal(dead.isError, true); assert.match(dead.text, /revoked/);
  assert.equal((await call(env, '/mcp/token', { token: await session(A) })).body.active, false);
  const jti = 'synthetic-jti';
  env.HIREFLOW_KV.m.set(`mcptok:${A}`, JSON.stringify({ jti, scopes: ['ai', 'tracker:read'] }));
  const expired = await sign({ email: A, purpose: 'mcp', jti, scope: ['ai', 'tracker:read'], exp: Math.floor(Date.now() / 1000) - 10 });
  assert.equal((await tool(env, 'list_jobs', {}, { token: expired })).isError, true);
  // A deleted account's token stops working even if the record is left behind.
  env.HIREFLOW_KV.m.set(`mcptok:${A}`, JSON.stringify({ jti, scopes: ['ai', 'tracker:read'] }));
  const live = await sign({ email: A, purpose: 'mcp', jti, scope: ['ai', 'tracker:read'], exp: Math.floor(Date.now() / 1000) + 3600 });
  assert.equal((await tool(env, 'list_jobs', {}, { token: live })).isError, false);
  env.HIREFLOW_KV.m.delete(`user:${A}`);
  assert.equal((await tool(env, 'list_jobs', {}, { token: live })).isError, true);
});

test('tracker writes are rate limited per account through RL_AI', async () => {
  const env = makeEnv(seededJobs(), { RL_AI: fakeLimiter(2) });
  const tok = (await mintToken(env, A, { tracker_write: true })).token;
  assert.equal((await tool(env, 'add_job_note', { job_id: EXISTING.id, note: 'one' }, { token: tok })).isError, false);
  assert.equal((await tool(env, 'add_job_note', { job_id: EXISTING.id, note: 'two' }, { token: tok })).isError, false);
  const third = await tool(env, 'add_job_note', { job_id: EXISTING.id, note: 'three' }, { token: tok });
  assert.equal(third.isError, true); assert.match(third.text, /Too many tracker changes/);
  assert.doesNotMatch(jobsDoc(env, A).jobs[0].notes, /three/);
  assert.ok(env.RL_AI.counts.has('mcp-tracker:' + A));
  // Reads are not counted against the write budget.
  assert.equal((await tool(env, 'list_jobs', {}, { token: tok })).isError, false);
});

test('list_jobs filters by status and bounds the limit', async () => {
  const jobs = Array.from({ length: 60 }, (_, i) => ({ id: 1000 + i, title: 'Role ' + i, company: 'Co', status: i % 2 ? 'Applied' : 'Saved', addedAt: 1700000000000 }));
  const env = makeEnv({ [`jobs:${A}`]: { jobs, updatedAt: 1 } });
  const tok = (await mintToken(env, A, { tracker_read: true })).token;
  const all = await tool(env, 'list_jobs', { limit: 999 }, { token: tok });
  assert.match(all.text, /60 jobs in your tracker \(showing 50\)/);
  const applied = await tool(env, 'list_jobs', { status: 'applied', limit: 3 }, { token: tok });
  assert.match(applied.text, /30 jobs with status Applied/);
  assert.equal((applied.text.match(/^- \[/gm) || []).length, 3);
  assert.equal((await tool(env, 'list_jobs', { status: 'Nope' }, { token: tok })).isError, true);
});

test('AI tools: a connector token reaches the AI handler as its own account; legacy sign-in tokens still work', async () => {
  // ai() checks the global kill switch after authenticating; a 503 here proves auth passed.
  const env = makeEnv({ 'system:ai_disabled_until': String(Math.floor(Date.now() / 1000) + 600) });
  const tok = (await mintToken(env, A)).token;
  const viaConnector = await tool(env, 'career_coach', { message: 'hi' }, { token: tok });
  assert.match(viaConnector.text, /temporarily unavailable/);
  const viaLegacy = await tool(env, 'career_coach', { message: 'hi' }, { token: await session(A) });
  assert.match(viaLegacy.text, /temporarily unavailable/);
  const bad = await tool(env, 'career_coach', { message: 'hi' }, { token: 'not.a-token' });
  assert.equal(bad.isError, true); assert.match(bad.text, /invalid/);
});

test('ats_score labels the score as a heuristic, not a guarantee', async () => {
  const env = makeEnv();
  const r = await tool(env, 'ats_score', { resume_text: 'Experience\nLed a team\nEducation\nSkills: python', job_description: 'We need a python developer with sql and aws experience.' });
  assert.match(r.text, /heuristic estimate/);
  assert.match(r.text, /not a guarantee/);
});

test('a password-reset token is not accepted as a session, while a normal session still is', async () => {
  const env = makeEnv(seededJobs());
  const reset = await sign({ email: A, purpose: 'pwreset', exp: Math.floor(Date.now() / 1000) + 3600 });
  const denied = await call(env, '/jobs', { token: reset });
  assert.equal(denied.status, 401);
  const ok = await call(env, '/jobs', { token: await session(A) });
  assert.equal(ok.status, 200);
});
