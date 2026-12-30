// System view (health hero, service grid, incident timeline, controls) in a real Chromium.
// API calls are routed into the real worker (Node, synthetic KV); nothing leaves the machine.
// Run: node --test tests/admin-system.test.mjs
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
const skip = exe ? false : 'no local Chromium; set PDF_CHROMIUM';
const API = 'https://hireflow-api.pritamavuthu7.workers.dev';
const SECRET = 'test-secret-not-real';
const FAKE_NOW = Date.parse('2027-01-20T20:00:00Z');
const realNow = Date.now;

function memKV(seed = {}) {
  const m = new Map(Object.entries(seed).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
  return {
    async get(k, type) {
      if (Array.isArray(k)) return new Map(k.map(x => [x, m.has(x) ? m.get(x) : null]));
      const v = m.has(k) ? m.get(k) : null; if (v == null) return null; return type === 'json' ? JSON.parse(v) : v;
    },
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

const CHECKS = ['kv', 'resend', 'google_oauth', 'workers_ai', 'static_site', 'bls'];
function seed({ ageMs = 60000, statuses = ['ok', 'ok', 'ok', 'warn', 'ok', 'fail'] } = {}) {
  return {
    'user:admin@example.test': { email: 'admin@example.test', createdAt: FAKE_NOW - 90 * 86400000 },
    'sentry:latest': { overallStatus: 'degraded', checkedAt: FAKE_NOW - ageMs, selfLatencyMs: 4,
      checks: CHECKS.map((name, i) => ({ name, status: statuses[i], latencyMs: 20 + i, message: 'probe ' + i, checkedAt: FAKE_NOW - ageMs })) },
    [`sentry:incident:${FAKE_NOW - 3 * 3600000}:bls`]: { service: 'bls', status: 'fail', message: 'HTTP 503', detectedAt: FAKE_NOW - 3 * 3600000, lastSeenAt: FAKE_NOW - ageMs, resolvedAt: null },
  };
}

// role: 'admin' uses the worker's real /me; 'super' mocks /me (layout and dialogs only).
async function openAdmin(t, kv, { role = 'admin', view, viewport = { width: 1440, height: 900 }, capture } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'applio-adminsystem-'));
  writeFileSync(join(dir, 'w.mjs'), readFileSync(join(ROOT, 'worker', 'worker.js'), 'utf8'));
  const worker = (await import(pathToFileURL(join(dir, 'w.mjs')).href)).default;
  Date.now = () => FAKE_NOW; t.after(() => { Date.now = realNow; });
  const env = { JWT_SECRET: SECRET, ALLOWED_ORIGIN: '*', HIREFLOW_KV: memKV(kv) };
  const token = await sign({ email: 'admin@example.test', role: 'admin', exp: Math.floor(FAKE_NOW / 1000) + 3600 });
  const { chromium } = await import(pathToFileURL(join(ROOT, 'node_modules/playwright/index.mjs')).href);
  const browser = await chromium.launch({ executablePath: exe });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport, timezoneId: 'America/New_York', reducedMotion: 'reduce' });
  const errors = [], posts = [];
  page.on('pageerror', e => errors.push(String(e)));
  const json = (status, body) => ({ status, headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
  await page.route('**/*', async (route) => {
    const req = route.request(), url = req.url();
    if (url.startsWith(API)) {
      const path = new URL(url).pathname;
      if (req.method() === 'POST') posts.push({ path, body: req.postData() });
      if (role === 'super' && path === '/me') return route.fulfill(json(200, { email: 'admin@example.test', role: 'super' }));
      if (capture && capture.includes(path)) return route.fulfill(json(200, { ok: true }));
      const res = await worker.fetch(new Request(url, { method: req.method(), headers: req.headers(), body: ['GET', 'HEAD'].includes(req.method()) ? undefined : req.postData() }), env);
      return route.fulfill({ status: res.status, headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' }, body: await res.text() });
    }
    if (url.startsWith('file:')) return route.continue();
    return route.fulfill({ status: 204, body: '' });
  });
  await page.addInitScript(tk => { localStorage.setItem('hf_token', tk); }, token);
  await page.goto(pathToFileURL(join(ROOT, 'admin.html')).href + (view ? '#' + view : ''));
  return { page, errors, posts };
}
async function showView(page, id) {
  await page.evaluate(v => { document.querySelector('#admin-nav a[href="#' + v + '"]').click(); }, id);
  await page.waitForFunction(v => !document.getElementById(v).hidden, id);
}
const rows = (page) => page.evaluate(async () => {
  await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  const g = document.getElementById('sentry-grid'), r = {};
  g.querySelectorAll('.sentry-card').forEach(c => { const y = Math.round(c.getBoundingClientRect().top); r[y] = (r[y] || 0) + 1; });
  return { rows: Object.values(r), fit: Math.max(1, Math.floor((g.clientWidth + 12) / 222)), w: g.clientWidth };
});

test('service grid rendered while System was hidden balances once the view is shown', { skip }, async (t) => {
  const { page, errors } = await openAdmin(t, seed(), { view: 'overview' });
  await page.waitForFunction(() => document.querySelectorAll('#sentry-grid .sentry-card').length === 6, null, { timeout: 15000 });
  assert.equal(await page.evaluate(() => document.getElementById('system').hidden), true, 'rendered while hidden');
  await showView(page, 'system');
  const g = await rows(page);
  assert.ok(g.fit > 1, 'grid has real width once shown: ' + JSON.stringify(g));
  const r = Math.ceil(6 / g.fit), cols = Math.ceil(6 / r);
  assert.deepEqual(g.rows, Array.from({ length: r }, (_, i) => i < r - 1 ? cols : 6 - cols * (r - 1)), JSON.stringify(g));
  // Hidden again and resized, then shown: balanced for the new width.
  await showView(page, 'overview');
  await page.setViewportSize({ width: 900, height: 900 });
  await showView(page, 'system');
  const g2 = await rows(page), r2 = Math.ceil(6 / g2.fit);
  assert.equal(g2.rows.length, r2, '900px after re-show: ' + JSON.stringify(g2));
  assert.deepEqual(errors, []);
});

test('health hero: fresh counts and freshness meter; stale report is labeled as the last report, never healthy', { skip }, async (t) => {
  const { page, errors } = await openAdmin(t, seed(), { view: 'system' });
  await page.waitForSelector('#sentry-grid .sentry-card', { timeout: 15000 });
  const hero = () => page.evaluate(() => ({ state: document.getElementById('sentry-hero').dataset.state, pill: document.getElementById('sentry-overall-pill').textContent,
    counts: document.getElementById('sentry-counts').innerText.replace(/\s+/g, ' ').trim(), age: document.getElementById('sentry-age').hidden ? null : document.getElementById('sentry-age-txt').textContent }));
  let h = await hero();
  assert.equal(h.state, 'degraded'); assert.equal(h.pill, 'DEGRADED');
  assert.match(h.counts, /^6 services on the latest check 4 Healthy 1 Degraded 1 Down 0 Not configured$/);
  assert.match(h.age, /^Report age 1m of a 15m freshness window$/);
  // Same report aged past the window in the open tab: unknown, counts kept but labeled.
  await page.evaluate(() => { SENTRY_VIEW.wall -= 20 * 60000; renderSentryView(); });
  h = await hero();
  assert.equal(h.state, 'unknown'); assert.equal(h.pill, 'STATUS UNKNOWN');
  assert.match(h.counts, /^Last report, not current status /);
  assert.match(h.age, /^Older than the 15m freshness window$/);
  // Unknown age: no meter. No report: no counts, explicit empty state.
  await page.evaluate(() => showSentry({ report: { overallStatus: 'ok', checkedAt: Date.now(), selfLatencyMs: 1, checks: [{ name: 'kv', status: 'ok' }] }, reportAgeMs: null, staleAfterMs: 900000, serviceGroups: [] }));
  h = await hero(); assert.equal(h.state, 'unknown'); assert.equal(h.age, null);
  await page.evaluate(() => showSentry({ report: null, serviceGroups: [], incidentTotal: 0 }));
  h = await hero(); assert.equal(h.state, 'unknown'); assert.equal(h.counts, 'No health check has been recorded yet.');
  // An unrecognised check status is counted as Unknown, not folded into Healthy.
  await page.evaluate(() => showSentry({ report: { overallStatus: 'ok', checkedAt: Date.now(), selfLatencyMs: 1, checks: [{ name: 'kv', status: 'ok' }, { name: 'x', status: 'weird' }] }, reportAgeMs: 0, staleAfterMs: 900000, serviceGroups: [] }));
  h = await hero(); assert.match(h.counts, /1 Healthy .*1 Unknown$/);
  // Incident timeline keeps history and the current state on separate lines.
  await page.evaluate(() => loadSentry());
  const row = await page.$eval('#sentry-incidents .sg-row', r => ({ meta: r.querySelector('.sg-meta').textContent, now: r.querySelector('.sg-now').textContent }));
  assert.doesNotMatch(row.meta, /current:/); assert.match(row.now, /^current: /);
  assert.deepEqual(errors, []);
});

test('plain admin: super-only controls are not rendered visible; shared tools are', { skip }, async (t) => {
  const { page, errors } = await openAdmin(t, seed(), { view: 'system' });
  await page.waitForSelector('#sentry-grid .sentry-card', { timeout: 15000 });
  await page.waitForFunction(() => !document.getElementById('excluded-ips').disabled, null, { timeout: 15000 });
  for (const sel of ['#super-controls', '#status-readout', '#ai-mins', '#maint-mins', '#ai-state', '#adminacc-state'])
    assert.equal(await page.isVisible(sel), false, sel + ' hidden for a plain admin');
  assert.equal(await page.$$eval('#system .sys-danger', els => els.filter(e => e.getClientRects().length).length), 0, 'no danger tile visible');
  for (const sel of ['#excluded-ips', '#your-ip', '#testnudge-email', '#sentry-run-btn']) assert.equal(await page.isVisible(sel), true, sel);
  assert.match(await page.locator('#excluded-ips').ariaSnapshot(), /textbox "IP addresses to exclude \(comma separated\)"/);
  assert.deepEqual(errors, []);
});

test('destructive controls ask first: cancel sends nothing; confirm sends the unchanged payload; undo actions need no dialog', { skip }, async (t) => {
  const capture = ['/admin/ai-disable', '/admin/maintenance', '/admin/admin-access'];
  const { page, errors, posts } = await openAdmin(t, seed(), { role: 'super', view: 'system', capture });
  await page.waitForFunction(() => document.getElementById('super-controls').style.display === '' && /as of/.test(document.getElementById('ai-state').textContent), null, { timeout: 15000 });
  for (const id of ['ai-state', 'maint-state', 'adminacc-state']) assert.match(await page.textContent('#' + id), /\(as of /, id + ' shows the current state');
  const dialog = () => page.waitForSelector('.app-dialog [data-act="confirm"]', { state: 'visible' });
  const gone = () => page.waitForSelector('.app-dialog', { state: 'detached' });
  const sent = (path) => posts.filter(p => p.path === path);
  const until = async (f) => { for (let i = 0; i < 100 && !f(); i++) await page.waitForTimeout(20); };
  const cases = [
    ['/admin/ai-disable', '#ai-mins', '15', 'button:text-is("Disable")', /Disable AI for everyone\?/, { minutes: 15 }],
    ['/admin/maintenance', '#maint-mins', '20', 'button:text-is("Take offline")', /Take site offline\?/, { minutes: 20 }],
    ['/admin/admin-access', null, null, 'button:text-is("Disable")', /Disable ADMIN tier\?/, { enabled: false }],
  ];
  for (const [path, input, val, btn, title, payload] of cases) {
    const card = input ? page.locator('.ctrl-card', { has: page.locator(input) }) : page.locator('.ctrl-card', { hasText: 'Shared ADMIN account sign-in' });
    if (input) await page.fill(input, val);
    await card.locator(btn).click();
    await dialog();
    assert.match(await page.textContent('.app-dialog'), title);
    assert.ok(await page.$eval('.app-dialog [data-act="confirm"]', b => b.classList.contains('btn-danger')), path + ': danger styling');
    await page.click('.app-dialog [data-act="cancel"]'); await gone();
    assert.equal(sent(path).length, 0, path + ': cancel sends nothing');
    await card.locator(btn).click();
    await dialog(); await page.click('.app-dialog [data-act="confirm"]'); await gone();
    await until(() => sent(path).length > 0);
    assert.deepEqual(sent(path).map(p => JSON.parse(p.body)), [payload], path + ': one request, unchanged payload');
  }
  // Re-enable / bring online / enable are not destructive and send directly.
  for (const [path, input, btn, payload] of [['/admin/ai-disable', '#ai-mins', 'Re-enable', { minutes: 0 }], ['/admin/maintenance', '#maint-mins', 'Bring online', { minutes: 0 }]]) {
    const before = sent(path).length;
    await page.locator('.ctrl-card', { has: page.locator(input) }).locator(`button:text-is("${btn}")`).click();
    await until(() => sent(path).length > before);
    assert.equal(await page.$('.app-dialog'), null, btn + ': no dialog');
    assert.deepEqual(JSON.parse(sent(path).at(-1).body), payload, btn);
  }
  assert.deepEqual(errors, []);
});

test('layout at 320/390/1440 (super): no page overflow, tiles inside the view, text >= 12px, narrow touch targets >= 40px', { skip }, async (t) => {
  for (const w of [320, 390, 1440]) {
    const { page, errors } = await openAdmin(t, seed(), { role: 'super', view: 'system', viewport: { width: w, height: 900 } });
    await page.waitForSelector('#sentry-grid .sentry-card', { timeout: 15000 });
    await page.waitForFunction(() => document.getElementById('super-controls').style.display === '' && !document.getElementById('excluded-ips').disabled, null, { timeout: 15000 });
    await page.evaluate(() => loadSentry());
    const r = await page.evaluate((w) => {
      const doc = document.documentElement, view = document.getElementById('system').getBoundingClientRect();
      const tiles = [...document.querySelectorAll('#system .sys-tile, #system .ctrl-card')].filter(e => e.getClientRects().length);
      const out = tiles.filter(e => { const b = e.getBoundingClientRect(); return b.left < view.left - 1 || b.right > view.right + 1 || b.right > doc.clientWidth; }).map(e => e.className);
      const small = [];
      document.querySelectorAll('#system *').forEach(e => {
        if (!e.getClientRects().length) return;
        const hasText = [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
        if (hasText && parseFloat(getComputedStyle(e).fontSize) < 12) small.push(e.tagName + '.' + e.className + ' ' + getComputedStyle(e).fontSize);
      });
      const targets = [...document.querySelectorAll('#system button, #system input, #system summary')].filter(e => e.getClientRects().length)
        .map(e => ({ id: e.id || e.textContent.trim().slice(0, 20), h: e.getBoundingClientRect().height })).filter(x => w <= 700 && x.h < 40);
      return { overflow: doc.scrollWidth - doc.clientWidth, out, small, targets, tiles: tiles.length };
    }, w);
    assert.equal(r.overflow, 0, w + 'px: no horizontal page overflow');
    assert.ok(r.tiles >= 9, w + 'px: tiles rendered ' + r.tiles);
    assert.deepEqual(r.out, [], w + 'px: tiles inside the view');
    assert.deepEqual(r.small, [], w + 'px: text >= 12px');
    assert.deepEqual(r.targets, [], w + 'px: touch targets');
    // Tiles stack into one column on phones; the hero leads.
    if (w <= 390) {
      const lefts = await page.$$eval('#system .sys-tile, #system .ctrl-card', els => [...new Set(els.filter(e => e.getClientRects().length).map(e => Math.round(e.getBoundingClientRect().left)))]);
      assert.equal(lefts.length, 1, w + 'px: one column ' + lefts);
    }
    assert.deepEqual(errors, []);
    await page.close();
  }
});
