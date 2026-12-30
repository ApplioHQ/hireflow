// Admin page in a real Chromium, with every API call routed into the real worker
// code running in Node against an in-memory KV of synthetic records. Nothing
// leaves the machine: the production API host is intercepted, never contacted.
// Run: node --test tests/admin-ui.test.mjs  (needs a local Chromium; see
// tests/pdf-pagination.test.mjs. Skips, never passes silently, without one.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
function findChromium() {
  if (process.env.PDF_CHROMIUM && existsSync(process.env.PDF_CHROMIUM)) return process.env.PDF_CHROMIUM;
  const base = join(homedir(), 'Library/Caches/ms-playwright');
  if (!existsSync(base)) return null;
  for (const d of readdirSync(base).filter(n => n.startsWith('chromium_headless_shell-')).sort().reverse())
    for (const sub of ['chrome-headless-shell-mac-arm64', 'chrome-headless-shell-mac-x64']) {
      const p = join(base, d, sub, 'chrome-headless-shell'); if (existsSync(p)) return p;
    }
  return null;
}
const exe = findChromium();
const API = 'https://hireflow-api.pritamavuthu7.workers.dev';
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
      const s = cursor ? Number(cursor) : 0, done = s + limit >= all.length;
      return { keys: all.slice(s, s + limit).map(name => ({ name })), list_complete: done, cursor: done ? undefined : String(s + limit) };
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

test('admin page: data quality, grouped incidents, masked emails, typed-confirm delete', { skip: exe ? false : 'no local Chromium; set PDF_CHROMIUM' }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'applio-adminui-'));
  writeFileSync(join(dir, 'w.mjs'), readFileSync(join(ROOT, 'worker', 'worker.js'), 'utf8'));
  const worker = (await import(pathToFileURL(join(dir, 'w.mjs')).href)).default;
  const now = Date.now(), day = 86400000;
  const seed = {
    'user:admin@example.test': { email: 'admin@example.test', createdAt: now - 90 * day },
    'user:pat@example.test': { email: 'pat@example.test', createdAt: now - 3 * day, firstTouch: { ch: 'search' }, aiUsed: true },
    'user:sam@example.test': { email: 'sam@example.test', createdAt: now - 20 * day, attribution: 'friend', features: { download_pdf: 2 } },
    'onboarding:pat@example.test': { stage: 'Actively applying now' },
    'profile:sam@example.test': { targetRole: 'QA Analyst' },
  };
  for (let i = 0; i < 3; i++) seed[`sentry:incident:${now - 10 * day + i * 300000}:bls`] = { service: 'bls', status: 'fail', message: 'HTTP 429', detectedAt: now - 10 * day + i * 300000, resolvedAt: null };
  seed['sentry:latest'] = { overallStatus: 'ok', checkedAt: now, selfLatencyMs: 5, checks: [{ name: 'bls', status: 'ok', latencyMs: 40, message: 'API reachable', checkedAt: now }, { name: 'browser_rendering', status: 'unconfigured', message: 'Not configured; PDF downloads open the browser print dialog', checkedAt: now }] };
  const env = { JWT_SECRET: SECRET, ALLOWED_ORIGIN: '*', HIREFLOW_KV: memKV(seed) };
  const kv = env.HIREFLOW_KV.m;
  const token = await sign({ email: 'admin@example.test', role: 'admin', exp: Math.floor(now / 1000) + 3600 });

  const { chromium } = await import(pathToFileURL(join(ROOT, 'node_modules/playwright/index.mjs')).href);
  const browser = await chromium.launch({ executablePath: exe });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  const apiCalls = [];
  await page.route('**/*', async (route) => {
    const req = route.request(), url = req.url();
    if (url.startsWith(API)) {
      apiCalls.push(req.method() + ' ' + url.slice(API.length));
      const res = await worker.fetch(new Request(url, { method: req.method(), headers: req.headers(), body: ['GET', 'HEAD'].includes(req.method()) ? undefined : req.postData() }), env);
      return route.fulfill({ status: res.status, headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' }, body: await res.text() });
    }
    if (url.startsWith('file:')) return route.continue();
    return route.fulfill({ status: 204, body: '' });   // fonts, CDNs: offline
  });
  await page.addInitScript(tk => { localStorage.setItem('hf_token', tk); }, token);
  await page.goto(pathToFileURL(join(ROOT, 'admin.html')).href);
  await page.waitForFunction(() => document.querySelectorAll('#q-coverage tbody tr').length > 2, null, { timeout: 15000 });

  await t.test('coverage table and definitions render from the worker', async () => {
    const rows = await page.$$eval('#q-coverage tbody tr', trs => trs.map(tr => tr.innerText));
    assert.ok(rows.some(r => r.startsWith('First-touch channel')), JSON.stringify(rows));
    const defs = await page.textContent('#q-defs');
    assert.match(defs, /America\/New_York/);
    const tax = await page.textContent('#q-tax');
    assert.match(tax, /Actively applying\s*1/);
    assert.equal(/Actively applying now/.test(tax), false, 'retired wording folded into the current label');
  });
  await t.test('Sentry: unconfigured is not "Down"; legacy open incidents are not claimed as recovered', async () => {
    const grid = await page.textContent('#sentry-grid');
    assert.match(grid, /Not configured/);
    const inc = await page.textContent('#sentry-incidents');
    assert.match(inc, /Open record; service healthy now/);
    assert.match(inc, /3 incident\(s\)/);
    assert.equal(/last recovery recorded/.test(inc), false);
  });
  await t.test('emails are masked by default', async () => {
    await page.click('#admin-nav a[href="#users"]');   // one view at a time: open Users like a user would
    await page.waitForFunction(() => !document.getElementById('users').hidden);
    const first = await page.textContent('#user-dir-body tr td');
    assert.equal(first.includes('pat@example.test') || first.includes('sam@example.test') || first.includes('admin@example.test'), false, first);
  });
  await t.test('delete needs the typed email; then removes the account and writes an audit row', async () => {
    const idx = await page.$$eval('#user-dir-body [data-delete-index]', bs => bs.length);
    assert.ok(idx >= 1);
    await page.click('#user-dir-body tr:has-text("") [data-delete-index]');
    await page.waitForSelector('#delete-dialog[open]');
    const target = await page.textContent('#delete-email');
    assert.ok(target.endsWith('@example.test'));
    assert.equal(await page.isDisabled('#delete-go'), true);
    await page.fill('#delete-confirm', target.slice(0, -1));
    assert.equal(await page.isDisabled('#delete-go'), true, 'near-miss stays disabled');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#delete-dialog:not([open])', { state: 'attached' });
    assert.ok(kv.has('user:' + target), 'Esc deletes nothing');
    await page.click('#user-dir-body tr:has-text("") [data-delete-index]');
    await page.fill('#delete-confirm', target);
    await page.click('#delete-go');
    await page.waitForFunction(() => !document.querySelector('#delete-dialog[open]'));
    await page.waitForTimeout(300);
    assert.equal(kv.has('user:' + target), false);
    assert.ok([...kv.keys()].some(k => k.startsWith('audit:admin:')));
    assert.ok(apiCalls.includes('POST /admin/users/delete'));
  });
  await t.test('no page errors', async () => { assert.deepEqual(errors, []); });
});
