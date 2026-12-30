// Outcomes & feedback view: masked feedback (who/uid), legacy email fallback, search,
// grouping, states, testimonials and layout. Real worker in Node, synthetic KV, real
// Chromium; nothing leaves the machine. Run: node --test tests/admin-outcomes.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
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
// Worker clock (Node only): late enough that weeks after the first-use
// timestamp code existed are mature. The browser keeps its own clock.
const FAKE_NOW = Date.parse('2027-01-20T20:00:00Z');
const realNow = Date.now;

function memKV(seed = {}) {
  const m = new Map(Object.entries(seed).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
  return {
    m,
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
async function openAdmin(t, seed, ctl, opts = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'applio-adminstates-'));
  let src = opts.workerSrc || readFileSync(join(ROOT, 'worker', 'worker.js'), 'utf8');
  if (opts.verified) {
    const marker = 'const ANALYTICS_DEPLOY_VERIFIED = {};';
    assert.ok(src.includes(marker));
    src = src.replace(marker, 'const ANALYTICS_DEPLOY_VERIFIED = ' + JSON.stringify(opts.verified) + ';');
  }
  writeFileSync(join(dir, 'w.mjs'), src);
  const worker = (await import(pathToFileURL(join(dir, 'w.mjs')).href)).default;
  Date.now = () => FAKE_NOW; t.after(() => { Date.now = realNow; });
  const env = { JWT_SECRET: SECRET, ALLOWED_ORIGIN: '*', HIREFLOW_KV: memKV(seed) };
  const token = await sign({ email: 'admin@example.test', role: 'admin', exp: Math.floor(FAKE_NOW / 1000) + 3600 });   // the worker checks expiry on its own (frozen) clock
  const { chromium } = await import(pathToFileURL(join(ROOT, 'node_modules/playwright/index.mjs')).href);
  const browser = await chromium.launch({ executablePath: exe });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: opts.viewport || { width: 1280, height: 900 }, acceptDownloads: true, timezoneId: opts.timezoneId || 'America/New_York', ...(process.env.ADMIN_SHOTS && !opts.normalMotion ? { reducedMotion: 'reduce' } : {}) });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  const calls = [];
  await page.route('**/*', async (route) => {
    const req = route.request(), url = req.url();
    if (url.startsWith(API)) {
      const path = new URL(url).pathname;
      calls.push(req.method() + ' ' + path);
      const c = ctl[path];
      if (c && c.hold) await c.hold;
      if (c && c.respond) { const o = c.respond(); return route.fulfill({ status: o.status, headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' }, body: typeof o.body === 'string' ? o.body : JSON.stringify(o.body) }); }
      if (c && c.fail) return route.fulfill({ status: 500, headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' }, body: JSON.stringify({ error: 'synthetic failure' }) });
      const res = await worker.fetch(new Request(url, { method: req.method(), headers: req.headers(), body: ['GET', 'HEAD'].includes(req.method()) ? undefined : req.postData() }), env);
      return route.fulfill({ status: res.status, headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' }, body: await res.text() });
    }
    if (url.startsWith('file:')) return route.continue();
    return route.fulfill({ status: 204, body: '' });
  });
  await page.addInitScript(tk => { localStorage.setItem('hf_token', tk); }, token);
  if (opts.initScript) await page.addInitScript(opts.initScript);
  if (opts.clock) await page.clock.install({ time: FAKE_NOW });   // browser clock in step with the worker's
  await page.goto(pathToFileURL(join(ROOT, 'admin.html')).href + (opts.view ? '#' + opts.view : ''));
  return { page, errors, calls, env };
}
// The console shows one view at a time. Open one the way a user does (its sidebar link) and wait until it is displayed.
async function showView(page, id) {
  await page.evaluate(v => { const a = document.querySelector('#admin-nav a[href="#' + v + '"]'); if (a) a.click(); else location.hash = '#' + v; }, id);
  await page.waitForFunction(v => { const el = document.getElementById(v); return !!el && !el.hidden && !!el.closest('[data-view]') && !el.closest('[data-view]').hidden; }, id);
}
const skip = exe ? false : 'no local Chromium; set PDF_CHROMIUM';

const DAY = 86400000;
const fb = (i, o) => ({ [`feedback:${FAKE_NOW - i * DAY}:k${i}`]: { ts: FAKE_NOW - i * DAY, plan: 'free', ...o } });
function seed() {
  return {
    'user:admin@example.test': { email: 'admin@example.test', createdAt: FAKE_NOW - 90 * DAY },
    ...fb(1, { email: 'alice@example.test', rating: 'up', message: 'The PDF export looks great.', context: 'export', page: '/editor' }),
    ...fb(2, { email: 'alice@example.test', rating: 'down', message: 'Font picker is hidden on mobile.', context: 'editor', page: '/editor' }),
    ...fb(3, { email: 'bob@example.test', rating: 'up', message: '', context: 'editor', page: '/editor' }),
    ...fb(4, { rating: 'none', message: 'No email on this one <b>bold</b>', context: 'landing', page: '/' }),
    'testimonial:carol@example.test': { email: 'carol@example.test', status: 'approved', quote: 'Two callbacks in a week.', attribution: 'name', name: 'Carol Q', title: 'Analyst', company: 'Acme', channels: ['website', 'social'], updatedAt: FAKE_NOW - DAY },
    'testimonial:dave@example.test': { email: 'dave@example.test', status: 'submitted', quote: 'Fast and clean.', attribution: 'anonymous', name: 'Dave Secret', title: 'Hidden Title', company: 'Hidden Co', channels: [], updatedAt: FAKE_NOW - 2 * DAY },
    'testimonial:erin@example.test': { email: 'erin@example.test', status: 'approved', quote: '', channels: ['website'], updatedAt: FAKE_NOW - 3 * DAY },
  };
}
const txt = (page, sel) => page.$eval(sel, e => e.innerText.replace(/\s+/g, ' ').trim());
const ready = (page) => page.waitForFunction(() => document.querySelector('#fb-body .fb-card, #fb-body .oc-empty, #fb-body .oc-err'), null, { timeout: 15000 });

test('feedback from the current worker: renders masked who, groups repeat notes by uid, never a raw email', { skip }, async (t) => {
  const { page, errors } = await openAdmin(t, seed(), {}, { view: 'outcomes' });
  await ready(page);
  const body = await txt(page, '#fb-body');
  assert.match(body, /a---@e---\.test/);
  assert.match(body, /b---@e---\.test/);
  assert.match(body, /No email on record/, 'a record with no usable email says so');
  assert.doesNotMatch(await page.$eval('#outcomes', e => e.innerHTML), /alice|bob@|carol@|dave@|@example\.test/, 'no raw email anywhere in the view');
  assert.equal((body.match(/2 notes from this person/g) || []).length, 2, 'both of alice\'s notes are linked by uid');
  assert.match(body, /No email on this one <b>bold<\/b>/, 'message text is escaped, not parsed');
  assert.equal(await page.$$eval('#fb-body b', bs => bs.length), 0);
  const cnt = await txt(page, '#fb-count');
  assert.match(cnt, /4 total 2 positive 1 negative 1 no rating 3 with message/);
  assert.match(cnt, /67% positive of 3 rated/, 'share uses rated feedback only');
  assert.deepEqual(errors, []);
});

test('legacy worker records: email is masked here, who wins when present, "-----" reads as no email', { skip }, async (t) => {
  const feedback = [
    { ts: FAKE_NOW - DAY, email: 'legacy.person@oldmail.test', rating: 'up', message: 'old shape' },
    { ts: FAKE_NOW - 2 * DAY, who: 'Z---@Q---.test', uid: null, email: 'should.not.show@x.test', rating: 'down', message: 'mixed shape' },
    { ts: FAKE_NOW - 3 * DAY, who: '-----', uid: null, rating: 'up', message: 'no usable email' },
    { ts: 'garbage', rating: 'up', message: 'bad date' },
  ];
  const { page, errors } = await openAdmin(t, seed(), { '/feedback/list': { respond: () => ({ status: 200, body: { feedback } }) } }, { view: 'outcomes' });
  await ready(page);
  const body = await txt(page, '#fb-body');
  assert.match(body, /l---@o---\.test/);
  assert.match(body, /Z---@Q---\.test/);
  assert.doesNotMatch(body, /legacy\.person|should\.not\.show|oldmail/);
  assert.equal((body.match(/No email on record/g) || []).length, 2);
  assert.match(body, /Date not recorded/);
  assert.doesNotMatch(body, /notes from this person/, 'null uids are never grouped together');
  assert.deepEqual(errors, []);
});

test('search, filter and grouping: matches are highlighted, counts follow, empty matches are labeled', { skip }, async (t) => {
  const { page, errors } = await openAdmin(t, seed(), {}, { view: 'outcomes' });
  await ready(page);
  await page.fill('#fb-search', 'pdf');
  assert.equal(await txt(page, '#fb-shown'), 'Showing 1 of 4 matching "pdf"');
  assert.equal(await page.$$eval('#fb-body .fb-card', c => c.length), 1);
  assert.equal(await txt(page, '#fb-body mark'), 'PDF');
  await page.fill('#fb-search', 'EDITOR');
  assert.equal(await page.$$eval('#fb-body .fb-card', c => c.length), 3, 'search covers page and context, case-insensitive');
  await page.click('#fb-filters [data-f="msg"]');
  assert.equal(await page.$$eval('#fb-body .fb-card', c => c.length), 2, 'filter and search combine');
  await page.fill('#fb-search', 'zzz-nothing');
  assert.match(await txt(page, '#fb-body'), /No feedback matches this search\./);
  await page.fill('#fb-search', '');
  await page.click('#fb-filters [data-f="down"]');
  assert.equal(await page.getAttribute('#fb-filters [data-f="down"]', 'aria-pressed'), 'true');
  assert.equal(await txt(page, '#fb-shown'), 'Showing 1 of 4');
  await page.click('#fb-filters [data-f="all"]');
  await page.click('#fb-group [data-g="page"]');
  const heads = await page.$$eval('#fb-body .fb-group h3', hs => hs.map(h => h.innerText.replace(/\s+/g, ' ').trim()));
  assert.deepEqual(heads, ['editor - /editor 2 1 positive 1 negative', 'export - /editor 1 1 positive 0 negative', 'landing - / 1 0 positive 0 negative']);
  assert.deepEqual(errors, []);
});

test('feedback states: empty, failed, malformed and stale are distinct; no share without ratings', { skip }, async (t) => {
  const ctl = { '/feedback/list': { respond: () => ({ status: 200, body: { feedback: [] } }) } };
  const { page, errors } = await openAdmin(t, seed(), ctl, { view: 'outcomes' });
  await ready(page);
  assert.equal(await txt(page, '#fb-body'), 'No feedback yet.');
  assert.match(await txt(page, '#fb-count'), /0 total.*No thumbs ratings yet, so no positive share/);
  assert.doesNotMatch(await txt(page, '#fb-count'), /\d%/);

  ctl['/feedback/list'] = { respond: () => ({ status: 200, body: { feedback: [{ ts: FAKE_NOW, rating: 'none', message: 'only unrated' }] } }) };
  await page.click('#refresh-btn'); await page.waitForFunction(() => /only unrated/.test(document.getElementById('fb-body').textContent), null, { timeout: 15000 });
  assert.match(await txt(page, '#fb-count'), /No thumbs ratings yet/, 'unrated only: still no 0%');

  ctl['/feedback/list'] = { fail: true };
  await page.click('#refresh-btn'); await page.waitForFunction(() => /Refresh failed/.test(document.getElementById('fb-body').textContent), null, { timeout: 15000 });
  assert.match(await txt(page, '#fb-body'), /^Refresh failed \(synthetic failure\)\. Showing feedback loaded .*only unrated/, 'stale data stays and is labeled');
  assert.deepEqual(errors, []);
});

test('feedback failing on first load (error and malformed body): labeled unavailable, never an empty list', { skip }, async (t) => {
  for (const c of [{ fail: true }, { respond: () => ({ status: 200, body: { feedback: { not: 'a list' } } }) }]) {
    const { page, errors } = await openAdmin(t, seed(), { '/feedback/list': c }, { view: 'outcomes' });
    await ready(page);
    assert.equal(await txt(page, '#fb-count'), 'Unavailable');
    assert.match(await txt(page, '#fb-body'), /^Could not load feedback: (synthetic failure|malformed response)\./);
    assert.doesNotMatch(await txt(page, '#fb-body'), /No feedback/);
    await page.click('#fb-filters [data-f="up"]');
    assert.match(await txt(page, '#fb-body'), /^Could not load feedback/, 'changing the filter does not hide the failure');
    assert.match(await txt(page, '#refresh-error'), /Feedback: /);
    assert.deepEqual(errors, []);
  }
});

test('testimonials: approved vs not cleared, cleared channels, anonymous stays anonymous, email never shown', { skip }, async (t) => {
  const { page, errors } = await openAdmin(t, seed(), {}, { view: 'outcomes' });
  await page.waitForFunction(() => document.querySelector('#testimonials-body .tst-card'), null, { timeout: 15000 });
  assert.equal(await txt(page, '#tst-count'), '2 with a quote, 1 approved to publish; 1 record(s) without a quote');
  const b = await txt(page, '#testimonials-body');
  assert.match(b, /^1 Approved to publish 1 Not cleared Cleared channels (website 1 social 1|social 1 website 1)/);
  assert.match(b, /Two callbacks in a week\. Carol Q Analyst at Acme Approved website social/);
  assert.match(b, /Fast and clean\. Anonymous Pending/);
  assert.doesNotMatch(b, /Dave Secret|Hidden Title|Hidden Co|@example\.test/);
  assert.deepEqual(errors, []);
});

test('layout: no page overflow at 320 and 390, text >= 12px, touch targets >= 40px on phones', { skip }, async (t) => {
  for (const width of [320, 390, 1440]) {
    const { page, errors } = await openAdmin(t, seed(), {}, { view: 'outcomes', viewport: { width, height: 900 } });
    await ready(page);
    await page.waitForSelector('#win-share');
    await page.click('#fb-group [data-g="page"]');
    // Tiles reveal with a scale transition; measure after finite animations end, not mid-transition.
    await page.evaluate(() => Promise.all(document.getAnimations().filter(a => Number.isFinite(a.effect?.getComputedTiming().endTime)).map(a => a.finished.catch(() => {}))));
    const m = await page.evaluate(() => {
      const small = [], tiny = [];
      document.querySelectorAll('#outcomes *').forEach(e => {
        if (e.closest('svg') || !e.getClientRects().length) return;
        if ([...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim()) && parseFloat(getComputedStyle(e).fontSize) < 12) small.push(e.textContent.trim().slice(0, 20));
      });
      document.querySelectorAll('#outcomes button, #outcomes input').forEach(e => { const r = e.getBoundingClientRect(); if (r.height < 40) tiny.push(e.textContent || e.id); });
      return { small, tiny, over: document.documentElement.scrollWidth - innerWidth };
    });
    assert.ok(m.over <= 0, width + ': no horizontal page overflow');
    assert.deepEqual(m.small, [], width + ': text >= 12px');
    if (width < 768) assert.deepEqual(m.tiny, [], width + ': touch targets');
    assert.deepEqual(errors, []);
  }
});
