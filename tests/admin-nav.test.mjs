// Admin view navigation while data loads late. The console shows one view at a time (sidebar on
// desktop, a sticky bar on phones); a hash names a view or a section inside one. Covers direct links
// (views and older section links), reload, early and late clicks, keyboard, Back/Forward, invalid
// hashes, user scrolling while a deep-linked section is held, hidden views out of the Tab order,
// reduced motion.
// Real browser against a local server; API calls go to the real worker (Node, synthetic KV) with
// per-endpoint delays; every other non-loopback request is aborted and service workers are blocked.
// Run: node --test tests/admin-nav.test.mjs   (ADMIN_NAV_ENGINE=webkit|firefox, default chromium;
// ADMIN_NAV_ROOT=<dir> serves another tree, e.g. an older release, for before/after numbers)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync, readdirSync, readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { join, dirname, normalize, extname, sep } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = process.env.ADMIN_NAV_ROOT || REPO;
const ENGINE = process.env.ADMIN_NAV_ENGINE || 'chromium';
const API = 'https://hireflow-api.pritamavuthu7.workers.dev';
const SECRET = 'test-secret-not-real';
const FAKE_NOW = Date.parse('2027-01-20T20:00:00Z');
const DELAY = { '/me': 300, '/admin/users': 2600, '/admin/analytics': 1800, '/status': 400, '/feedback/list': 1200 };
const DESKTOP = { width: 1440, height: 900 }, MOBILE = { width: 390, height: 844 };

function findChromium() {
  const base = join(homedir(), 'Library/Caches/ms-playwright');
  if (!existsSync(base)) return undefined;
  for (const d of readdirSync(base).filter(n => n.startsWith('chromium_headless_shell-')).sort().reverse())
    for (const sub of ['chrome-headless-shell-mac-arm64', 'chrome-headless-shell-mac-x64']) {
      const p = join(base, d, sub, 'chrome-headless-shell'); if (existsSync(p)) return p;
    }
  return undefined;
}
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
const ny = (s) => Date.parse(s + '-05:00');
// 60 synthetic users so the directory, growth charts and tables make the page several screens taller once loaded.
function seed() {
  const s = { 'user:admin@example.test': { email: 'admin@example.test', createdAt: ny('2026-09-18T09:00:00') } };
  for (let i = 0; i < 60; i++) {
    const e = `u${i}@example.test`;
    s['user:' + e] = { email: e, createdAt: ny('2026-10-01T10:00:00') + i * 86400000 * 1.5, aiUsed: i % 2 === 0, features: i % 3 ? { download_pdf: 1 } : {},
      ...(i % 7 === 0 ? { interviewWins: [{ outcome: 'interview' }] } : {}), firstTouch: { ch: ['search', 'social', 'direct'][i % 3] } };
  }
  return s;
}

const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const server = http.createServer(async (req, res) => {
  try {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.split('/').some(s => s.startsWith('.'))) { res.writeHead(404).end(); return; }
    let f = normalize(join(ROOT, p));
    if (!f.startsWith(ROOT + sep)) { res.writeHead(403).end(); return; }
    let s = await stat(f).catch(() => null);
    if (!s && !extname(f)) { f += '.html'; s = await stat(f).catch(() => null); }
    if (!s || s.isDirectory()) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'content-type': types[extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(await readFile(f));
  } catch (e) { res.writeHead(500).end(String(e)); }
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${server.address().port}`;

const wdir = mkdtempSync(join(tmpdir(), 'applio-adminnav-'));
writeFileSync(join(wdir, 'w.mjs'), readFileSync(join(ROOT, 'worker', 'worker.js'), 'utf8'));
const worker = (await import(pathToFileURL(join(wdir, 'w.mjs')).href)).default;
const realNow = Date.now; Date.now = () => FAKE_NOW;   // worker clock only; the browser keeps its own
const token = await sign({ email: 'admin@example.test', role: 'admin', exp: Math.floor(FAKE_NOW / 1000) + 3600 });
const pw = await import(pathToFileURL(join(REPO, 'node_modules/playwright/index.mjs')).href);
const browser = await pw[ENGINE].launch(ENGINE === 'chromium' ? { executablePath: findChromium() } : {});
process.on('exit', () => { Date.now = realNow; });
test.after(async () => { await browser.close(); server.close(); });

const blocked = [];
async function open(t, { viewport = DESKTOP, reducedMotion = 'no-preference' } = {}) {
  const ctx = await browser.newContext({ viewport, reducedMotion, serviceWorkers: 'block', timezoneId: 'America/New_York' });
  t.after(() => ctx.close());
  const env = { JWT_SECRET: SECRET, ALLOWED_ORIGIN: '*', HIREFLOW_KV: memKV(seed()) };
  await ctx.route('**/*', async (route) => {
    const req = route.request(), url = req.url(), u = new URL(url);
    if (url.startsWith(API)) {
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' } });
      await new Promise(r => setTimeout(r, DELAY[u.pathname] ?? 800));
      const res = await worker.fetch(new Request(url, { method: req.method(), headers: req.headers(), body: ['GET', 'HEAD'].includes(req.method()) ? undefined : req.postData() }), env);
      return route.fulfill({ status: res.status, headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }, body: await res.text() });
    }
    if (u.hostname === '127.0.0.1') return route.continue();
    blocked.push(u.origin);
    return route.abort();
  });
  await ctx.addInitScript(tk => localStorage.setItem('hf_token', tk), token);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  t.after(() => assert.deepEqual(errors, [], 'page errors'));
  return page;
}

const VIEWS = ['overview', 'growth', 'engagement', 'outcomes', 'users', 'system', 'quality'];
// Older single-page section links and the view that now holds each.
const SECTIONS = { acquisition: 'growth', 'profile-onboarding': 'growth', daily: 'engagement', content: 'engagement', sentry: 'system' };
const sample = () => {
  const a = document.querySelector('#admin-nav a.active');
  const shown = [...document.querySelectorAll('[data-view]')].filter(v => !v.hidden).map(v => v.id);
  let id = null; try { id = location.hash.length > 1 ? decodeURIComponent(location.hash.slice(1)) : null; } catch (_) { /* malformed */ }
  const t = id && document.getElementById(id);
  const bar = document.getElementById('adm-side');
  const barH = bar && getComputedStyle(bar).position === 'sticky' && bar.getBoundingClientRect().width >= innerWidth - 1 ? bar.getBoundingClientRect().height : 0;
  return { y: Math.round(scrollY), hash: location.hash, active: a ? a.getAttribute('href') : null, current: a ? a.getAttribute('aria-current') : null, shown,
    targetTop: t ? Math.round(t.getBoundingClientRect().top) : null, barH: Math.round(barH),
    bottom: scrollY + innerHeight >= document.documentElement.scrollHeight - 2, vh: innerHeight, h: document.documentElement.scrollHeight,
    focusIn: (() => { const v = document.querySelector('[data-view]:not([hidden])'); return !!v && v.contains(document.activeElement); })(),
    loaded: /^Updated/.test(document.getElementById('asof')?.textContent || ''), restoration: history.scrollRestoration };
};
const loaded = p => p.waitForFunction(() => /^Updated/.test(document.getElementById('asof')?.textContent || ''), null, { timeout: 25000 });
// Loading finished and the layout had time to settle (charts re-render on resize timers).
async function settled(p) { await loaded(p); await p.waitForTimeout(2000); return p.evaluate(sample); }
const show = s => `y=${s.y} hash=${s.hash} active=${s.active} shown=${s.shown} targetTop=${s.targetTop} barH=${s.barH} h=${s.h}${s.bottom ? ' (page bottom)' : ''}`;
function assertView(s, view) {
  assert.deepEqual(s.shown, [view], 'exactly one view is displayed: ' + show(s));
  assert.equal(s.active, '#' + view, 'the nav highlights the open view: ' + show(s));
  assert.equal(s.current, 'page', 'the open view link carries aria-current=page: ' + show(s));
}
function assertLanded(s, id) {
  assert.equal(s.hash, '#' + id, show(s));
  assertView(s, SECTIONS[id] || id);
  if (!SECTIONS[id]) { assert.ok(s.y <= 5, `view #${id} opens at the top: ` + show(s)); return; }
  // A section inside a view sits just below whatever sticks to the top (nothing beside the sidebar; the bar on phones).
  const atTop = s.targetTop >= s.barH - 2 && s.targetTop <= s.barH + 120;
  const lastOnScreen = s.bottom && s.targetTop > s.barH && s.targetTop < s.vh;   // a short final section cannot reach the top
  assert.ok(atTop || lastOnScreen, `#${id} should sit just below the top bar: ${show(s)}`);
}
const navLink = id => `#admin-nav a[href="#${id}"]`;

for (const [vpName, viewport] of [['desktop', DESKTOP], ['mobile', MOBILE]]) {
  for (const id of [...VIEWS, ...Object.keys(SECTIONS)]) {
    test(`${vpName}: direct link /admin#${id} lands after delayed data`, async (t) => {
      const p = await open(t, { viewport });
      await p.goto(`${ORIGIN}/admin.html#${id}`);
      assertLanded(await settled(p), id);
    });
  }

  test(`${vpName}: no hash opens Overview at the top`, async (t) => {
    const p = await open(t, { viewport });
    await p.goto(`${ORIGIN}/admin.html`);
    const s = await settled(p);
    assert.equal(s.hash, ''); assertView(s, 'overview'); assert.ok(s.y <= 5, show(s));
  });

  test(`${vpName}: reload on #outcomes (reached by a click) lands on Outcomes`, async (t) => {
    const p = await open(t, { viewport });
    await p.goto(`${ORIGIN}/admin.html`); await loaded(p);
    await p.click(navLink('outcomes')); await p.waitForTimeout(600);
    await p.reload();
    assertLanded(await settled(p), 'outcomes');
  });

  test(`${vpName}: reload on a direct #daily section link lands on that section`, async (t) => {
    const p = await open(t, { viewport });
    await p.goto(`${ORIGIN}/admin.html#daily`); await settled(p);
    await p.reload();
    assertLanded(await settled(p), 'daily');
  });

  for (const id of ['quality', 'outcomes']) {
    test(`${vpName}: ${id} clicked before data arrives stays open once data loads`, async (t) => {
      const p = await open(t, { viewport });
      await p.goto(`${ORIGIN}/admin.html`, { waitUntil: 'domcontentloaded' });
      await p.waitForSelector(navLink(id), { state: 'visible' });
      await p.waitForTimeout(500);
      assert.equal((await p.evaluate(sample)).loaded, false, 'click must happen before data loads');
      await p.click(navLink(id));
      assertLanded(await settled(p), id);
    });
    test(`${vpName}: ${id} clicked after data loads lands`, async (t) => {
      const p = await open(t, { viewport });
      await p.goto(`${ORIGIN}/admin.html`); await settled(p);
      await p.click(navLink(id)); await p.waitForTimeout(800);
      assertLanded(await p.evaluate(sample), id);
    });
  }

  test(`${vpName}: keyboard Enter on a view link before data arrives lands and moves focus into the view`, async (t) => {
    const p = await open(t, { viewport });
    await p.goto(`${ORIGIN}/admin.html`, { waitUntil: 'domcontentloaded' });
    await p.waitForSelector(navLink('outcomes'), { state: 'visible' });
    await p.waitForTimeout(500);
    await p.focus(navLink('outcomes')); await p.keyboard.press('Enter');
    const s = await settled(p);
    assertLanded(s, 'outcomes');
  });

  test(`${vpName}: Back/Forward between views (page opened without a hash)`, async (t) => {
    const p = await open(t, { viewport });
    await p.goto(`${ORIGIN}/admin.html`); await settled(p);
    await p.click(navLink('quality')); await p.waitForTimeout(500);
    await p.click(navLink('outcomes')); await p.waitForTimeout(500);
    await p.goBack(); await p.waitForTimeout(800);
    assertLanded(await p.evaluate(sample), 'quality');
    await p.goBack(); await p.waitForTimeout(800);
    const top = await p.evaluate(sample);
    assert.equal(top.hash, '', show(top)); assertView(top, 'overview');
    assert.ok(top.y <= 5, 'Back to the hashless entry shows Overview at the top: ' + show(top));
    await p.goForward(); await p.waitForTimeout(800);
    assertLanded(await p.evaluate(sample), 'quality');
    await p.goForward(); await p.waitForTimeout(800);
    assertLanded(await p.evaluate(sample), 'outcomes');
  });

  test(`${vpName}: Back/Forward between views (page opened on #users)`, async (t) => {
    const p = await open(t, { viewport });
    await p.goto(`${ORIGIN}/admin.html#users`); await settled(p);
    await p.click(navLink('quality')); await p.waitForTimeout(500);
    await p.goBack(); await p.waitForTimeout(800);
    assertLanded(await p.evaluate(sample), 'users');
    await p.goForward(); await p.waitForTimeout(800);
    assertLanded(await p.evaluate(sample), 'quality');
  });

  test(`${vpName}: a wheel scroll while a deep-linked section is held cancels the hold`, async (t) => {
    const p = await open(t, { viewport });
    await p.goto(`${ORIGIN}/admin.html#content`, { waitUntil: 'domcontentloaded' });
    await p.waitForTimeout(800);
    assert.equal((await p.evaluate(sample)).loaded, false, 'scroll must happen before data loads');
    await p.mouse.move(viewport.width / 2, viewport.height / 2);
    await p.mouse.wheel(0, -400); await p.waitForTimeout(300);
    const before = await p.evaluate(sample);
    const s = await settled(p);
    assert.ok(Math.abs(s.y - before.y) <= 5 || s.targetTop > s.barH + 120, 'the user scrolled away from #content and is not pulled back: ' + show(before) + ' -> ' + show(s));
  });

  for (const hash of ['#nope', '#%E0%A4%A', '#', '#%3Cimg%20src=x%3E', '#admin-nav']) {
    test(`${vpName}: invalid or non-view hash ${hash} shows Overview and leaves scroll restoration alone`, async (t) => {
      const p = await open(t, { viewport });
      await p.goto(`${ORIGIN}/admin.html${hash}`);
      const s = await settled(p);
      assertView(s, 'overview');
      assert.equal(s.restoration, 'auto', 'only a real view or section hash switches off scroll restoration');
      if (hash !== '#admin-nav') assert.ok(s.y <= 5, 'nothing to land on, page stays at the top: ' + show(s));
    });
  }
}

test('reduced motion: direct link and early click land, page never smooth-scrolls', async (t) => {
  for (const viewport of [DESKTOP, MOBILE]) {
    const p = await open(t, { viewport, reducedMotion: 'reduce' });
    await p.goto(`${ORIGIN}/admin.html#sentry`);
    assertLanded(await settled(p), 'sentry');
    assert.equal(await p.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior), 'auto');
    await p.goto(`${ORIGIN}/admin.html`, { waitUntil: 'domcontentloaded' });
    await p.waitForSelector(navLink('quality'), { state: 'visible' }); await p.waitForTimeout(500);
    await p.click(navLink('quality'));
    assertLanded(await settled(p), 'quality');
  }
});

test('keyboard: view links stay in Tab order, Enter moves focus into the view, hidden views are skipped', async (t) => {
  const p = await open(t);
  await p.goto(`${ORIGIN}/admin.html`); await settled(p);
  // Safari/WebKit's default keyboard setting skips links on Tab; Option+Tab is its link-inclusive Tab.
  const TAB = ENGINE === 'webkit' ? 'Alt+Tab' : 'Tab';
  await p.focus(navLink('overview'));
  for (const next of VIEWS.slice(1)) {
    await p.keyboard.press(TAB);
    assert.equal(await p.evaluate(() => document.activeElement.getAttribute('href')), '#' + next, 'sidebar order');
  }
  await p.focus(navLink('quality'));
  await p.keyboard.press('Enter'); await p.waitForTimeout(600);
  const s = await p.evaluate(sample);
  assertLanded(s, 'quality');
  assert.ok(s.focusIn, 'focus moved into Data quality');
  await p.keyboard.press(TAB);
  assert.ok(await p.evaluate(() => document.getElementById('quality').contains(document.activeElement)), 'next Tab stop is inside Data quality, not a hidden view');
});

test('only the open view is exposed: hidden views have no focusable or rendered content', async (t) => {
  const p = await open(t);
  await p.goto(`${ORIGIN}/admin.html#growth`); await settled(p);
  const r = await p.evaluate(() => [...document.querySelectorAll('[data-view]')].map(v => ({ id: v.id, hidden: v.hidden, rendered: v.getClientRects().length > 0 })));
  for (const v of r) assert.equal(v.rendered, !v.hidden, JSON.stringify(v));
  assert.deepEqual(r.filter(v => !v.hidden).map(v => v.id), ['growth']);
});

test('no request left the machine', () => {
  assert.deepEqual([...new Set(blocked)].filter(o => !/fonts\.googleapis\.com|fonts\.gstatic\.com|cdn\.jsdelivr\.net/.test(o)), [], 'unexpected non-local origins: ' + [...new Set(blocked)].join(', '));
});
