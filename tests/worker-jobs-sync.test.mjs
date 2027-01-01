// Job tracker cloud sync (/jobs GET/POST): the worker stores the client's job list as-is,
// so the optional tracker fields (url, followUpAt, contacts, resumeSent) round-trip and
// legacy records come back byte-identical. Real worker fetch() with an in-memory KV.
// Run: node --test tests/worker-jobs-sync.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'applio-jobs-'));
const modPath = join(dir, 'worker.mjs');
writeFileSync(modPath, readFileSync(join(here, '..', 'worker', 'worker.js'), 'utf8'));
const worker = (await import(pathToFileURL(modPath).href)).default;
const SECRET = 'test-secret-not-real';

function memKV() {
  const m = new Map();
  return { m, async get(k, type) { const v = m.has(k) ? m.get(k) : null; return v == null ? null : type === 'json' ? JSON.parse(v) : v; },
    async put(k, v) { m.set(k, typeof v === 'string' ? v : JSON.stringify(v)); }, async delete(k) { m.delete(k); },
    async list({ prefix = '' } = {}) { return { keys: [...m.keys()].filter(k => k.startsWith(prefix)).map(name => ({ name })), list_complete: true }; } };
}
async function sign(payload) {
  const enc = new TextEncoder();
  const b64 = buf => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const body = b64(enc.encode(JSON.stringify(payload)));
  const key = await crypto.subtle.importKey('raw', enc.encode(SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return body + '.' + b64(await crypto.subtle.sign('HMAC', key, enc.encode(body)));
}
const tokenFor = email => sign({ email, exp: Math.floor(Date.now() / 1000) + 3600 });
async function call(env, method, token, body) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await worker.fetch(new Request('https://api.example.test/jobs', { method, headers, body: body ? JSON.stringify(body) : undefined }), env);
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}
const realFetch = globalThis.fetch;
globalThis.fetch = async () => { throw new Error('no network in tests'); };
process.on('exit', () => { globalThis.fetch = realFetch; });

const LEGACY = { id: 1700000000001, addedAt: 1700000000001, statusAt: 1700000000001, title: 'Legacy Role', company: 'Old Co', location: '', status: 'Applied', notes: 'https://careers.example.test/job/9', jd: '', tailored: true };
const RICH = { id: 1700000000002, addedAt: 1700000000002, statusAt: 1700000000002, title: 'Product Designer', company: 'Acme Test Co', location: 'Austin, TX', status: 'Interviewing', notes: '', jd: '',
  url: 'https://boards.greenhouse.io/acmetestco/jobs/123', followUpAt: '2027-01-05',
  contacts: [{ name: 'Jordan Sample', role: 'Recruiter', email: 'jordan@example.test', linkedin: '', notes: 'Met at meetup' }],
  resumeSent: { id: 'r-design', name: 'Design resume', updatedAt: 1699000000000, linkedAt: 1700000000500 } };

test('optional tracker fields and legacy records round-trip unchanged, per user', async () => {
  const env = { JWT_SECRET: SECRET, HIREFLOW_KV: memKV(), ALLOWED_ORIGIN: '*' };
  const a = await tokenFor('Person@Example.test'), b = await tokenFor('other@example.test');
  assert.deepEqual((await call(env, 'GET', a)).body, { jobs: null, updatedAt: 0 });
  assert.deepEqual((await call(env, 'POST', a, { jobs: [RICH, LEGACY], updatedAt: 1700000001000 })).body, { ok: true });
  const got = await call(env, 'GET', a);
  assert.equal(got.status, 200);
  assert.deepEqual(got.body, { jobs: [RICH, LEGACY], updatedAt: 1700000001000 });
  assert.equal(JSON.stringify(got.body.jobs[1]), JSON.stringify(LEGACY), 'legacy record is byte-identical');
  assert.ok(env.HIREFLOW_KV.m.has('jobs:person@example.test'), 'stored under the lowercased account email');
  assert.deepEqual((await call(env, 'GET', b)).body, { jobs: null, updatedAt: 0 }, 'one account never sees another account\'s jobs');
});

test('/jobs requires a valid token and keeps the 200 KB cap', async () => {
  const env = { JWT_SECRET: SECRET, HIREFLOW_KV: memKV(), ALLOWED_ORIGIN: '*' };
  assert.equal((await call(env, 'GET', null)).status, 401);
  assert.equal((await call(env, 'POST', 'not.a-token', { jobs: [RICH] })).status, 401);
  const big = Array.from({ length: 30 }, (_, i) => ({ ...RICH, id: i, jd: 'x'.repeat(8000) }));
  assert.equal((await call(env, 'POST', await tokenFor('p@example.test'), { jobs: big, updatedAt: 1 })).status, 413);
  assert.equal(env.HIREFLOW_KV.m.size, 0);
});
