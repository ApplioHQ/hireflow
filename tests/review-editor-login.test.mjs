// Logged-out editor signup bar and the login page's per-mode semantics.
// The bar must be earned by an edit in this visit (not by content restored from an earlier
// one), say only what signing up adds, and stay dismissed for the session. Login: one visible
// H1 per mode, a per-mode document title, real (non-"#") links between modes, history support.
// Isolation: served locally, the API answered with an empty synthetic response, every other
// non-127.0.0.1 request aborted, service workers blocked. REVIEW_ENGINE=webkit|firefox switches
// the browser (default chromium).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, dirname, normalize, extname, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ENGINE = process.env.REVIEW_ENGINE || 'chromium';
const skip = !existsSync(join(ROOT, 'node_modules/playwright')) ? 'no local playwright' : false;
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon' };
const BAR_COPY = 'Looking good. Sign up free to save and download your PDF.';

let server, BASE, browser;
before(async () => {
  if (skip) return;
  server = http.createServer(async (req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.split('/').some(s => s.startsWith('.'))) return res.writeHead(404).end();
    let f = normalize(join(ROOT, p));
    if (!f.startsWith(ROOT + sep) && f !== ROOT) return res.writeHead(403).end();
    let s = await stat(f).catch(() => null);
    if (s && s.isDirectory()) { f = join(f, 'index.html'); s = await stat(f).catch(() => null); }
    if (!s && !extname(f)) { f += '.html'; s = await stat(f).catch(() => null); }
    if (!s) return res.writeHead(404).end();
    res.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(await readFile(f));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  BASE = 'http://127.0.0.1:' + server.address().port;
  const pw = await import(pathToFileURL(join(ROOT, 'node_modules/playwright/index.mjs')).href);
  browser = await pw[ENGINE].launch();
});
after(async () => { await browser?.close(); await new Promise(r => server ? server.close(r) : r()); });

async function open(t, { viewport = { width: 1440, height: 900 }, storage = null } = {}) {
  const ctx = await browser.newContext({ viewport, serviceWorkers: 'block' });
  t.after(() => ctx.close());
  if (storage) await ctx.addInitScript(s => { if (!sessionStorage.getItem('__seeded')) { for (const [k, v] of Object.entries(s)) localStorage.setItem(k, v); sessionStorage.setItem('__seeded', '1'); } }, storage);
  const external = [];
  await ctx.route('**/*', r => {
    const u = new URL(r.request().url());
    if (u.hostname === '127.0.0.1') return r.continue();
    if (u.hostname.endsWith('workers.dev')) return r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: '{}' });
    external.push(u.origin); return r.abort();
  });
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  t.after(() => assert.deepEqual(errors, [], 'no page errors'));
  return page;
}
const barState = p => p.evaluate(() => { const b = document.getElementById('anon-bar'); return { exists: !!b, shown: !!b && b.classList.contains('show') && getComputedStyle(b).display !== 'none', text: b?.querySelector('.anon-bar-msg')?.textContent || null }; });
const RETURNING = { hf_tpl_picked: '1', hf_resume: JSON.stringify({ personal: { fullName: 'Sam Rivera (synthetic)' }, experience: [] }) };

for (const [vn, viewport] of [['desktop', { width: 1440, height: 900 }], ['mobile', { width: 390, height: 844 }]]) {
  test(`${vn}: returning guest with stored content sees no signup bar until they edit; then the truthful copy`, { skip }, async t => {
    const p = await open(t, { viewport, storage: RETURNING });
    await p.goto(BASE + '/editor'); await p.waitForTimeout(2000);
    const atLoad = await barState(p);
    assert.equal(atLoad.exists, true);
    assert.equal(atLoad.shown, false, 'not shown before any edit');
    await p.evaluate(() => goSection('personal')); await p.waitForTimeout(300);
    assert.equal((await barState(p)).shown, false, 'navigating sections is not an edit');
    await p.click('[id="field-personal.fullName"]'); await p.keyboard.press('End'); await p.keyboard.type(' Jr');
    await p.waitForTimeout(400);
    const after = await barState(p);
    assert.equal(after.shown, true, 'shown after a real edit');
    assert.equal(after.text, BAR_COPY);
    assert.doesNotMatch(after.text, /unlock|templates|customiz/i);
    assert.equal(await p.getAttribute('#anon-bar a', 'href'), '/login?mode=signup');
  });

  test(`${vn}: fresh guest: no bar at load; programmatic content changes do not count as an edit`, { skip }, async t => {
    const p = await open(t, { viewport, storage: { hf_tpl_picked: '1' } });
    await p.goto(BASE + '/editor'); await p.waitForTimeout(2000);
    assert.equal((await barState(p)).shown, false);
    await p.evaluate(() => { resume.personal.fullName = 'Scripted (synthetic)'; save(); });
    await p.waitForTimeout(300);
    assert.equal((await barState(p)).shown, false, 'script-driven save is not a visitor edit');
  });
}

test('dismissal holds for the session, including after a reload and further edits', { skip }, async t => {
  const p = await open(t, { storage: RETURNING });
  await p.goto(BASE + '/editor'); await p.waitForTimeout(1800);
  await p.evaluate(() => goSection('personal')); await p.waitForTimeout(300);
  await p.click('[id="field-personal.fullName"]'); await p.keyboard.type('x'); await p.waitForTimeout(300);
  assert.equal((await barState(p)).shown, true);
  await p.click('#anon-bar .anon-bar-x'); await p.waitForTimeout(200);
  assert.equal((await barState(p)).shown, false);
  await p.reload(); await p.waitForTimeout(1800);
  await p.evaluate(() => goSection('personal')); await p.waitForTimeout(300);
  await p.click('[id="field-personal.fullName"]'); await p.keyboard.type('y'); await p.waitForTimeout(300);
  assert.equal((await barState(p)).shown, false, 'stays dismissed this session');
});

test('guest template picker copy is truthful: free with a free account', { skip }, async t => {
  const p = await open(t);
  await p.goto(BASE + '/editor'); await p.waitForTimeout(1500);
  assert.equal(await p.textContent('.tplp-sub'), 'Harvard and Modern work right away, no account needed. The other 29 are free with a free account (no credit card). You can change anytime.');
});

test('editor page links are root-relative', { skip }, async t => {
  const p = await open(t, { storage: { hf_tpl_picked: '1' } });
  await p.goto(BASE + '/editor'); await p.waitForTimeout(1500);
  const rel = await p.evaluate(() => [...document.querySelectorAll('a[href]')].map(a => a.getAttribute('href'))
    .filter(h => /^(export|login|cover-letter|profile|admin|editor|pricing|dashboard)\b/.test(h)));
  assert.deepEqual(rel, []);
  assert.equal(await p.getAttribute('#btn-export', 'href'), '/export');
  assert.equal(await p.getAttribute('#anon-signin-btn', 'href'), '/login');
  assert.equal(await p.getAttribute('#anon-signup-btn', 'href'), '/login?mode=signup');
});

const MODES = [
  ['/login', 'view-signin', 'Sign in | Applio', 'Welcome'],
  ['/login?mode=signup', 'view-signup', 'Sign up | Applio', 'Create your free account'],
  ['/login?mode=reset', 'view-reset', 'Reset password | Applio', 'Reset your password'],
  ['/login?mode=bogus', 'view-signin', 'Sign in | Applio', 'Welcome'],
];
for (const [vn, viewport] of [['desktop', { width: 1440, height: 900 }], ['mobile', { width: 390, height: 844 }]]) {
  for (const [url, view, title, h1] of MODES) {
    test(`${vn} ${url}: title, exactly one visible H1, no "#" links`, { skip }, async t => {
      const p = await open(t, { viewport });
      await p.goto(BASE + url); await p.waitForTimeout(500);
      const r = await p.evaluate(() => ({
        title: document.title,
        view: [...document.querySelectorAll('[id^=view-]')].find(v => v.style.display !== 'none')?.id,
        h1: [...document.querySelectorAll('h1')].filter(h => h.getClientRects().length).map(h => h.textContent.trim()),
        hashLinks: [...document.querySelectorAll('a[href="#"]')].length,
      }));
      assert.deepEqual(r, { title, view, h1: [h1], hashLinks: 0 });
    });
  }
}

test('switching modes: real hrefs, heading focus, history Back/Forward, modified click left to the browser', { skip }, async t => {
  const p = await open(t);
  await p.goto(BASE + '/login'); await p.waitForTimeout(400);
  assert.equal(await p.getAttribute('a:has-text("Create account")', 'href'), '/login?mode=signup');
  await p.click('a:has-text("Create account")'); await p.waitForTimeout(200);
  let s = await p.evaluate(() => ({ search: location.search, title: document.title, focus: document.activeElement?.textContent.trim() }));
  assert.deepEqual(s, { search: '?mode=signup', title: 'Sign up | Applio', focus: 'Create your free account' });
  const back = p.locator('#view-signup a:has-text("Back to sign in")');
  assert.equal(await back.getAttribute('href'), '/login');
  await back.click(); await p.waitForTimeout(200);
  s = await p.evaluate(() => ({ search: location.search, title: document.title, focus: document.activeElement?.textContent.trim() }));
  assert.deepEqual(s, { search: '', title: 'Sign in | Applio', focus: 'Welcome' });
  await p.goBack(); await p.waitForTimeout(300);
  assert.equal(await p.evaluate(() => document.title), 'Sign up | Applio');
  assert.equal(await p.isVisible('#view-signup'), true);
  await p.goForward(); await p.waitForTimeout(300);
  assert.equal(await p.isVisible('#view-signin'), true);
  // Keyboard activation follows the same path.
  await p.focus('a:has-text("Reset password")'); await p.keyboard.press('Enter'); await p.waitForTimeout(200);
  assert.equal(await p.evaluate(() => location.search + '|' + document.title), '?mode=reset|Reset password | Applio');
  // A modified click is not intercepted (the browser may open it in a new tab).
  const prevented = await p.evaluate(() => {
    const a = document.querySelector('#view-reset a.btn-ghost');
    const ev = new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true, ctrlKey: true });
    let def = false; document.addEventListener('click', e => { def = e.defaultPrevented; e.preventDefault(); }, { once: true });
    a.dispatchEvent(ev); return def;
  });
  assert.equal(prevented, false);
  assert.equal(await p.isVisible('#view-reset'), true, 'modified click did not switch the view in place');
});

// Logged-out visitors in the editor see only resume-editing navigation: the app dock of other
// tools is hidden (not locked) until they sign in, and a four-link guest dock (Applio home, this
// editor, templates, sign in) keeps phones navigable. Signed-in users keep the full dock.
const ME = { email: 'free@example.test', plan: 'free', isPaid: true, role: null, downloadsUsed: 0, downloadLimit: 999999, currentPeriodEnd: null, hasStripeCustomer: false, aiTrials: {} };
async function openApp(t, { viewport = { width: 1440, height: 900 }, signedIn = false } = {}) {
  const ctx = await browser.newContext({ viewport, serviceWorkers: 'block' });
  t.after(() => ctx.close());
  await ctx.addInitScript(s => {
    localStorage.setItem('hf_tpl_picked', '1'); localStorage.setItem('hf_whatsnew_seen', '2026-10c'); localStorage.setItem('hf_walkthrough_done', '1');
    if (s && !sessionStorage.getItem('__signed')) { localStorage.setItem('hf_token', 'synthetic.test.token'); localStorage.setItem('hf_email', 'free@example.test'); localStorage.setItem('hf_onboarded', '1'); sessionStorage.setItem('__signed', '1'); }
  }, signedIn);
  await ctx.route('**/*', r => {
    const u = new URL(r.request().url());
    if (u.hostname === '127.0.0.1') return r.continue();
    if (u.hostname.endsWith('workers.dev')) return r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(u.pathname === '/me' ? ME : {}) });
    return r.abort();
  });
  const page = await ctx.newPage();
  // Chromium reports an aborted cross-document view transition when a page redirects guests
  // to /login mid-load; that comes from the existing redirect, not from these pages' code.
  const errors = []; page.on('pageerror', e => { if (!/^Transition was aborted because of invalid state/.test(e.message)) errors.push(e.message); });
  t.after(() => assert.deepEqual(errors, [], 'no page errors'));
  return { ctx, page };
}
const dockState = (p, sel = '.app-dock:not(.app-dock-guest)') => p.evaluate(sel => {
  const d = document.querySelector(sel);
  return { exists: !!d, visible: !!d && d.getClientRects().length > 0, items: d ? [...d.querySelectorAll('.dock-item')].filter(a => a.getClientRects().length).map(a => a.getAttribute('href')) : [], hasDock: document.body.classList.contains('has-dock') };
}, sel);
const guestDockState = p => dockState(p, '.app-dock-guest');
const GUEST_HREFS = ['/', '/editor', '/resume-templates/', '/login'];
const TOOL_HREFS = ['/autopilot', '/brag-doc', '/first-90-days', '/skill-gap'];

for (const [vn, viewport] of [['desktop', { width: 1440, height: 900 }], ['mobile', { width: 390, height: 844 }]]) {
  test(`${vn}: guest editor hides the tools dock on every section, shows the guest dock; resume sections remain`, { skip }, async t => {
    const { page: p } = await openApp(t, { viewport });
    await p.goto(BASE + '/editor'); await p.waitForTimeout(1800);
    for (const sec of ['personal', 'dashboard']) {
      await p.evaluate(s => goSection(s), sec); await p.waitForTimeout(300);
      const d = await dockState(p);
      assert.equal(d.visible, false, sec + ': tools dock hidden');
      assert.deepEqual(d.items, []);
      const g = await guestDockState(p);
      assert.equal(g.hasDock, true, sec + ': dock padding reserved for the guest dock');
      // On phones a resume section has the editor's own section bar instead of a dock (signed-in
      // users too); every other view shows the guest dock.
      if (vn === 'mobile' && sec !== 'dashboard') {
        assert.equal(g.visible, false, sec + ': section bar replaces the dock on phones');
        assert.equal(await p.evaluate(() => { const n = document.querySelector('.mobile-nav'); return !!n && n.getClientRects().length > 0; }), true, sec + ': section bar shown');
        continue;
      }
      assert.equal(g.visible, true, sec + ': guest dock shown');
      assert.deepEqual(g.items, GUEST_HREFS, sec + ': guest dock links');
      const box = await p.evaluate(() => { const r = document.querySelector('.app-dock-guest .dock-panel').getBoundingClientRect(); return { left: r.left, right: r.right, bottom: r.bottom, vw: innerWidth, vh: innerHeight }; });
      assert.ok(box.left >= 0 && box.right <= box.vw && box.bottom <= box.vh, sec + ': guest dock fully on screen ' + JSON.stringify(box));
    }
    assert.equal(await p.evaluate(() => document.querySelector('.app-dock-guest [aria-current="page"]')?.getAttribute('href')), '/editor');
    assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll('.app-dock-guest .dock-item')].map(a => a.getAttribute('aria-label'))), ['Applio home', 'Resume Builder', 'Templates', 'Sign in']);
    // The guest dashboard's cover letter card says it needs an account and leads to sign-up.
    await p.evaluate(() => goSection('dashboard')); await p.waitForTimeout(300);
    const cl = await p.evaluate(() => { const a = [...document.querySelectorAll('a.rb-action')].find(x => /cover letter/i.test(x.textContent)); return a && { href: a.getAttribute('href'), text: a.textContent.replace(/\s+/g, ' ').trim() }; });
    assert.equal(cl.href, '/login?mode=signup');
    assert.match(cl.text, /Free account needed/);
    const sections = await p.evaluate(() => [...document.querySelectorAll('.sidebar .sidebar-item[data-section]')].map(e => e.dataset.section));
    for (const s of ['personal', 'experience', 'education', 'skills', 'projects']) assert.ok(sections.includes(s), s);
    // No tools-dock link is reachable from the keyboard; the guest dock's links are.
    const focusable = await p.evaluate(() => [...document.querySelectorAll('.app-dock:not(.app-dock-guest) a')].filter(a => { a.focus(); return document.activeElement === a; }).length);
    assert.equal(focusable, 0);
    const guestFocusable = await p.evaluate(() => [...document.querySelectorAll('.app-dock-guest a')].filter(a => { a.focus(); return document.activeElement === a; }).length);
    assert.equal(guestFocusable, 4);
  });

  test(`${vn}: signed-in editor keeps the full dock`, { skip }, async t => {
    const { page: p } = await openApp(t, { viewport, signedIn: true });
    await p.goto(BASE + '/editor'); await p.waitForTimeout(1800);
    await p.evaluate(() => goSection('dashboard')); await p.waitForTimeout(300);
    const d = await dockState(p);
    assert.equal(d.visible, true);
    assert.equal(d.items.length, 13);
    for (const h of TOOL_HREFS) assert.ok(d.items.includes(h), h);
    assert.equal((await guestDockState(p)).visible, false, 'no guest dock when signed in');
    const cl = await p.evaluate(() => [...document.querySelectorAll('a.rb-action')].find(x => /cover letter/i.test(x.textContent))?.getAttribute('href'));
    assert.equal(cl, '/cover-letter');
  });
}

test('guest editor flips to the full dock without a reload when signed in from another tab', { skip }, async t => {
  const { ctx, page: p } = await openApp(t);
  await p.goto(BASE + '/editor'); await p.waitForTimeout(1800);
  assert.equal((await dockState(p)).visible, false);
  assert.equal((await guestDockState(p)).visible, true);
  const other = await ctx.newPage();
  await other.goto(BASE + '/404'); await other.evaluate(() => localStorage.setItem('hf_token', 'synthetic.test.token'));
  await p.waitForTimeout(400);
  const d = await dockState(p);
  assert.equal(d.visible, true); assert.equal(d.items.length, 13); assert.equal(d.hasDock, true);
  assert.equal((await guestDockState(p)).visible, false, 'guest dock gives way');
  await other.evaluate(() => localStorage.removeItem('hf_token')); await p.waitForTimeout(400);
  assert.equal((await dockState(p)).visible, false, 'signing out hides it again');
  assert.equal((await guestDockState(p)).visible, true, 'and brings the guest dock back');
});

test('tool pages behave for guests exactly as before: no new gating, their own dock intact', { skip }, async t => {
  const { page: p } = await openApp(t);
  // Measured on the tree before this change: Brag Doc, First 90 Days and Skill Gap already
  // send guests to sign in (their own page scripts); Autopilot renders with its full dock.
  const EXPECT = { '/autopilot': '/autopilot', '/brag-doc': '/login', '/first-90-days': '/login', '/skill-gap': '/login' };
  for (const [h, landing] of Object.entries(EXPECT)) {
    const r = await p.goto(BASE + h); assert.equal(r.status(), 200, h);
    await p.waitForTimeout(700);
    assert.equal(await p.evaluate(() => location.pathname), landing, h);
    if (landing !== h) continue;
    const d = await dockState(p);
    assert.equal(d.visible, true, h + ' keeps its dock');
    assert.equal(d.items.length, 13, h);
  }
});

// Google sign-in: /auth/google verifies an ID token (tokeninfo?id_token=), so the page must use
// Google Identity Services' ID-token flow. Synthetic only: config.js is served with a fake client
// id, the GIS script request is aborted, and window.google is a local stub.
async function openGoogle(t, clientId, { stub = true } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  t.after(() => ctx.close());
  if (stub) await ctx.addInitScript(() => {
    window.__gis = { init: [], prompts: 0 };
    window.google = { accounts: {
      id: { initialize: o => window.__gis.init.push(o), prompt: () => { window.__gis.prompts++; } },
      oauth2: { initCodeClient: () => { throw new Error('code client must not be used'); } }
    } };
  });
  const posts = [];
  await ctx.route('**/*', async r => {
    const u = new URL(r.request().url());
    if (u.hostname === '127.0.0.1' && u.pathname === '/js/config.js') return r.fulfill({ status: 200, contentType: 'text/javascript', body: `window.HIREFLOW_CONFIG = { API_URL: "https://synthetic-api.workers.dev", GOOGLE_CLIENT_ID: ${JSON.stringify(clientId)}, LINKEDIN_CLIENT_ID: "" };` });
    if (u.hostname === '127.0.0.1') return r.continue();
    if (u.hostname.endsWith('workers.dev')) {
      if (r.request().method() === 'POST') posts.push({ path: u.pathname, body: JSON.parse(r.request().postData() || '{}') });
      return r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(u.pathname === '/auth/google' ? { token: 'synthetic.jwt', email: 'g@example.test', isNew: false } : {}) });
    }
    return r.abort();
  });
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  t.after(() => assert.deepEqual(errors, [], 'no page errors'));
  await page.goto(BASE + '/login'); await page.waitForTimeout(500);
  return { page, posts };
}

test('Google sign-in: hidden and inert while GOOGLE_CLIENT_ID is empty', { skip }, async t => {
  const { page: p } = await openGoogle(t, '');
  assert.equal(await p.isVisible('#google-signin-btn'), false);
  assert.equal(await p.isVisible('#google-signup-btn'), false);
  await p.evaluate(() => googleSignIn());
  assert.deepEqual(await p.evaluate(() => window.__gis), { init: [], prompts: 0 });
});

test('Google sign-in: uses the ID-token flow the worker verifies and posts the credential', { skip }, async t => {
  const { page: p, posts } = await openGoogle(t, 'synthetic-client.apps.googleusercontent.com');
  assert.equal(await p.isVisible('#google-signin-btn'), true);
  await p.click('#google-signin-btn button');
  const gis = await p.evaluate(() => ({ n: window.__gis.init.length, id: window.__gis.init[0]?.client_id, cb: typeof window.__gis.init[0]?.callback, prompts: window.__gis.prompts }));
  assert.deepEqual(gis, { n: 1, id: 'synthetic-client.apps.googleusercontent.com', cb: 'function', prompts: 1 });
  await p.click('#google-signin-btn button');
  assert.deepEqual(await p.evaluate(() => [window.__gis.init.length, window.__gis.prompts]), [1, 2], 'initialized once, prompted again');
  const nav = p.waitForURL(/\/dashboard/, { timeout: 5000 });
  await p.evaluate(() => window.__gis.init[0].callback({ credential: 'synthetic.id.token' }));
  await nav;
  const g = posts.find(x => x.path === '/auth/google');
  assert.equal(g.body.credential, 'synthetic.id.token');
  assert.equal(await p.evaluate(() => localStorage.getItem('hf_token')), 'synthetic.jwt');
});

test('Google sign-in: a click before the Google script loads explains instead of throwing', { skip }, async t => {
  const { page: p } = await openGoogle(t, 'synthetic-client.apps.googleusercontent.com', { stub: false });
  await p.click('#google-signin-btn button');
  assert.match(await p.textContent('#msg-signin'), /still loading/i);
});
