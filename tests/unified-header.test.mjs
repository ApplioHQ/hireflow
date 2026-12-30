// Shared public header (scripts/lib/site-header.js, css/site-nav.css, js/site-nav.js) on a
// sample of every public page family, in a real browser served locally.
// Isolation: every non-127.0.0.1 request is aborted and recorded, service workers are
// blocked, and each case uses a throwaway context. UNIFIED_HEADER_ENGINE=webkit|firefox
// runs the same cases on Playwright's build of that engine.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, dirname, normalize, extname, sep } from 'node:path';
import { homedir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const { transform } = require(join(ROOT, 'scripts/apply-site-header.js'));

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
const ENGINE = process.env.UNIFIED_HEADER_ENGINE || 'chromium';
const exe = ENGINE === 'chromium' ? findChromium() : null;
const skip = (ENGINE === 'chromium' && !exe) || !existsSync(join(ROOT, 'node_modules/playwright')) ? 'no local browser/playwright' : false;

const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };
let server, BASE, browser;
const blocked = new Set();

before(async () => {
  if (skip) return;
  server = http.createServer(async (req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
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
  browser = await pw[ENGINE].launch(exe ? { executablePath: exe } : {});
});
after(async () => {
  await browser?.close();
  await new Promise(r => server ? server.close(r) : r());
  if (!skip) assert.ok([...blocked].every(o => !o.startsWith('http://127.0.0.1')), 'only non-local origins are blocked');
});

const DESKTOP = { width: 1440, height: 900 }, MOBILE = { width: 390, height: 844 };
const EXPECTED = ['/resume-templates/', '/ats-checker', '/job-search', '/pricing', '/resume-examples/', '/tools/', '/guides/', '/salary', '/#faq', '/login', '/login', '/editor'];
// [path, link that must carry aria-current="page" (or null)]
const PAGES = [
  ['/pricing', '/pricing'],
  ['/ats-checker', '/ats-checker'],
  ['/job-search', '/job-search'],
  ['/resume-templates/', '/resume-templates/'],
  ['/resume-templates/classic', null],
  ['/resume-examples/accountant', null],
  ['/guides/how-to-write-a-resume', null],
  ['/salary', '/salary'],
  ['/salary/data-analyst/austin', null],
  ['/tools/', '/tools/'],
  ['/blog/beyond-the-resume', null],
  ['/compare/rezi-vs-teal', null],
  ['/resume-builder', null],
  ['/cover-letter-examples/accountant', null]
];

async function open(t, path, { viewport = DESKTOP, theme = 'dark', reducedMotion = 'no-preference' } = {}) {
  const ctx = await browser.newContext({ viewport, reducedMotion, serviceWorkers: 'block' });
  t.after(() => ctx.close());
  await ctx.route('**/*', r => {
    const u = new URL(r.request().url());
    if (u.hostname === '127.0.0.1') return r.continue();
    blocked.add(u.origin); return r.abort();
  });
  if (theme === 'light') await ctx.addInitScript(() => { try { localStorage.setItem('hf_theme', 'light'); } catch (_) {} });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  t.after(() => assert.deepEqual(errors, [], 'no page errors'));
  await page.goto(BASE + path, { waitUntil: 'load' });
  // Pages without js/theme.js (ats-checker) get the class after load; let color transitions finish.
  if (theme === 'light') {
    const added = await page.evaluate(() => { const c = document.documentElement.classList; if (c.contains('light-mode')) return false; c.add('light-mode'); return true; });
    if (added) await page.waitForTimeout(400);
  }
  return page;
}

// Contrast of header text against the header bar composited over the page background.
const headerFacts = page => page.evaluate(() => {
  const rgba = s => { const m = s.match(/[\d.]+/g).map(Number); return [m[0], m[1], m[2], m.length > 3 ? m[3] : 1]; };
  const over = (top, bot) => [0, 1, 2].map(i => top[i] * top[3] + bot[i] * (1 - top[3])).concat(1);
  const lum = c => { const [r, g, b] = c.slice(0, 3).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  let pageBg = rgba(getComputedStyle(document.body).backgroundColor);
  if (pageBg[3] === 0) pageBg = rgba(getComputedStyle(document.documentElement).backgroundColor);
  if (pageBg[3] === 0) pageBg = [255, 255, 255, 1];
  const bar = over(rgba(getComputedStyle(document.querySelector('.site-nav .home-nav-in')).backgroundColor), pageBg);
  const visible = e => { const r = e.getBoundingClientRect(); const cs = getComputedStyle(e); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none'; };
  const texts = [...document.querySelectorAll('.site-nav .home-brand, .site-nav .home-nav-links > a, .site-nav .nav-dd-trigger, .site-nav .nav-actions .btn-ghost')].filter(visible);
  const header = document.querySelectorAll('.site-nav');
  return {
    headers: header.length,
    oldTopbars: document.querySelectorAll('.topbar-nav').length,
    hrefs: [...document.querySelectorAll('.site-nav a')].filter(a => !a.classList.contains('home-brand')).map(a => a.getAttribute('href')),
    current: [...document.querySelectorAll('.site-nav [aria-current]')].map(a => [a.getAttribute('href'), a.getAttribute('aria-current')]),
    minContrast: Math.min(...texts.map(e => ratio(rgba(getComputedStyle(e).color), bar))),
    lowest: texts.map(e => [e.textContent.trim().slice(0, 20), +ratio(rgba(getComputedStyle(e).color), bar).toFixed(2)]).sort((a, b) => a[1] - b[1])[0],
    overflowX: document.documentElement.scrollWidth > innerWidth + 1,
    skipFirst: document.querySelector('a[href], button, input, select, textarea') === document.querySelector('.skip-link'),
    mainId: !!document.getElementById('main-content'),
    signupInBody: [...document.querySelectorAll('main a[href*="mode=signup"]')].filter(a => !/tpl=/.test(a.href)).length
  };
});

test('static: every public page carries the current shared header (no drift)', { skip: false }, () => {
  const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '*.html'], { cwd: ROOT, encoding: 'utf8' })
    .split('\n').filter(f => f && !/^(node_modules|tests|graphify-out|_archive)/.test(f));
  let n = 0; const stale = [];
  for (const rel of files) {
    const html = readFileSync(join(ROOT, rel), 'utf8');
    const out = transform(rel, html);
    if (out === null) { assert.equal(html.includes('class="topbar-nav"'), false, `${rel} still has the old marketing topbar`); continue; }
    n++;
    if (out !== html) stale.push(rel);
  }
  assert.ok(n >= 623, `expected at least 623 public pages with the header, found ${n}`);
  assert.deepEqual(stale, [], 'pages whose header differs from scripts/lib/site-header.js output');
});

for (const [path, current] of PAGES) for (const [vpName, viewport] of [['desktop', DESKTOP], ['mobile', MOBILE]]) for (const theme of ['dark', 'light']) {
  test(`${path} ${vpName} ${theme}: links, current page, contrast, overflow`, { skip }, async t => {
    const page = await open(t, path, { viewport, theme });
    const f = await headerFacts(page);
    assert.equal(f.headers, 1, 'one shared header');
    assert.equal(f.oldTopbars, 0, 'old topbar gone');
    assert.deepEqual(f.hrefs, EXPECTED, 'same link set and order on every page');
    assert.deepEqual(f.current, current ? [[current, 'page']] : [], 'aria-current only on the page itself');
    assert.ok(f.minContrast >= 4.5, `header text contrast ${f.minContrast.toFixed(2)} >= 4.5 (lowest ${JSON.stringify(f.lowest)})`);
    assert.equal(f.overflowX, false, 'no horizontal overflow');
    assert.equal(f.skipFirst, true, 'skip link is the first focusable element');
    assert.equal(f.mainId, true, 'skip-link target exists');
    if (!/ats-checker|linkedin-to-resume/.test(path)) assert.equal(f.signupInBody, 0, 'in-body sign-up CTAs go to /editor');
  });
}

// Waits for the Resources menu's visibility to settle (its fade uses a .25s visibility transition).
const menuVis = (page, v) => page.waitForFunction(want => getComputedStyle(document.querySelector('.nav-dd-menu')).visibility === want, v, { timeout: 5000 }).then(() => v, () => 'not ' + v);

test('desktop: Resources disclosure by keyboard (focus opens, Escape closes and restores focus, Enter pins open)', { skip }, async t => {
  const page = await open(t, '/guides/how-to-write-a-resume');
  const state = () => page.evaluate(() => ({ exp: document.querySelector('.nav-dd-trigger').getAttribute('aria-expanded'), vis: getComputedStyle(document.querySelector('.nav-dd-menu')).visibility, active: document.activeElement.className }));
  assert.equal((await state()).exp, 'false', 'closed at load');
  await page.focus('.nav-dd-trigger');
  await menuVis(page, 'visible');
  let s = await state(); assert.equal(s.exp, 'true'); assert.equal(s.vis, 'visible', 'menu shows on focus');
  await page.keyboard.press('Escape'); await menuVis(page, 'hidden');
  s = await state(); assert.equal(s.exp, 'false'); assert.equal(s.vis, 'hidden', 'Escape hides'); assert.match(s.active, /nav-dd-trigger/, 'focus back on trigger');
  await page.keyboard.press('Enter'); await menuVis(page, 'visible');
  s = await state(); assert.equal(s.exp, 'true'); assert.equal(s.vis, 'visible', 'Enter opens');
  await page.focus('.nav-dd-menu a[href="/salary"]');
  s = await state(); assert.equal(s.exp, 'true', 'stays open while focus is inside');
  await page.keyboard.press('Escape'); await menuVis(page, 'hidden');
  s = await state(); assert.equal(s.vis, 'hidden'); assert.match(s.active, /nav-dd-trigger/, 'Escape from a menu link returns to trigger');
});

test('desktop: Resources opens on hover and a click on the trigger keeps it open', { skip }, async t => {
  const page = await open(t, '/pricing');
  await page.hover('.nav-dd-trigger'); await page.waitForTimeout(350);
  assert.equal(await page.isVisible('.nav-dd-menu a[href="/tools/"]'), true, 'hover opens');
  await page.click('.nav-dd-trigger'); await page.waitForTimeout(350);
  assert.equal(await page.isVisible('.nav-dd-menu a[href="/tools/"]'), true, 'click keeps it open');
  assert.equal(await page.getAttribute('.nav-dd-trigger', 'aria-expanded'), 'true');
});

test('home page: Resources trigger reports its state and Escape closes it', { skip }, async t => {
  const page = await open(t, '/');
  assert.equal(await page.evaluate(() => document.querySelectorAll('.nav-dd-menu[role], .nav-dd-menu [role="menuitem"]').length), 0, 'no menu roles on plain links');
  await page.focus('.nav-dd-trigger'); await menuVis(page, 'visible');
  assert.equal(await page.getAttribute('.nav-dd-trigger', 'aria-expanded'), 'true');
  await page.keyboard.press('Escape');
  assert.equal(await menuVis(page, 'hidden'), 'hidden');
  assert.equal(await page.getAttribute('.nav-dd-trigger', 'aria-expanded'), 'false');
});

for (const theme of ['dark', 'light']) test(`mobile ${theme}: menu opens with focus inside, Escape closes and restores focus, overlay closes`, { skip }, async t => {
  const page = await open(t, '/resume-examples/accountant', { viewport: MOBILE, theme });
  const st = () => page.evaluate(() => ({ exp: document.getElementById('nav-hamburger').getAttribute('aria-expanded'), open: document.getElementById('nav-links').classList.contains('nav-open'), active: document.activeElement.getAttribute('href') || document.activeElement.id, panelBg: getComputedStyle(document.getElementById('nav-links')).backgroundColor }));
  assert.equal(await page.isVisible('#nav-links a[href="/pricing"]'), false, 'links hidden while closed');
  await page.click('#nav-hamburger');
  let s = await st();
  assert.equal(s.exp, 'true'); assert.equal(s.open, true); assert.equal(s.active, '/resume-templates/', 'focus moves to first link');
  assert.equal(await page.isVisible('#nav-links a[href="/salary"]'), true, 'Resources links listed in the menu');
  const hit = await page.evaluate(() => { const r = document.querySelector('#nav-links a[href="/pricing"]').getBoundingClientRect(); return r.height; });
  assert.ok(hit >= 44, `menu link touch target ${hit}px >= 44`);
  if (theme === 'light') assert.equal(s.panelBg, 'rgb(255, 255, 255)', 'light menu panel');
  await page.keyboard.press('Escape');
  s = await st(); assert.equal(s.exp, 'false'); assert.equal(s.open, false); assert.equal(s.active, 'nav-hamburger', 'focus restored to the menu button');
  await page.click('#nav-hamburger');
  await page.mouse.click(200, 800);
  s = await st(); assert.equal(s.open, false, 'outside tap closes');
});

test('skip link moves to the main content below the header', { skip }, async t => {
  const page = await open(t, '/guides/how-to-write-a-resume');
  await page.focus('.skip-link');
  await page.waitForTimeout(400);
  const vis = await page.evaluate(() => document.querySelector('.skip-link').getBoundingClientRect().top >= 0);
  assert.equal(vis, true, 'skip link visible when focused');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(600);
  const r = await page.evaluate(() => ({ hash: location.hash, mainTop: document.getElementById('main-content').getBoundingClientRect().top, navBottom: Math.max(0, document.querySelector('.site-nav').getBoundingClientRect().bottom) }));
  assert.equal(r.hash, '#main-content');
  assert.ok(r.mainTop >= r.navBottom - 1, `main top ${r.mainTop} not under header bottom ${r.navBottom}`);
});

test('header becomes solid on scroll and in-page sticky bars stay below it', { skip }, async t => {
  const page = await open(t, '/ats-checker', { reducedMotion: 'reduce' });
  await page.mouse.wheel(0, 600); await page.waitForTimeout(500);
  await page.mouse.wheel(0, -200); await page.waitForTimeout(700);
  const r = await page.evaluate(() => ({ solid: document.querySelector('.site-nav').classList.contains('home-nav-solid'), navBottom: Math.max(0, document.querySelector('.site-nav').getBoundingClientRect().bottom), sideTop: parseFloat(getComputedStyle(document.querySelector('.ac-side')).top) }));
  assert.equal(r.solid, true, 'solid after scrolling');
  assert.ok(Math.abs(r.sideTop - (r.navBottom + 20)) <= 2, `sticky sidebar top ${r.sideTop} follows header bottom ${r.navBottom} + 20`);
});

test('CTA and sign-in targets', { skip }, async t => {
  const page = await open(t, '/resume-templates/classic');
  assert.equal(await page.getAttribute('.site-nav .nav-actions .btn-primary', 'href'), '/editor');
  assert.equal(await page.getAttribute('.site-nav .nav-actions .btn-ghost', 'href'), '/login');
  const tpl = await page.evaluate(() => [...document.querySelectorAll('main a[href*="tpl="]')].map(a => a.getAttribute('href')));
  assert.ok(tpl.length >= 1 && tpl.every(h => h === '/login?mode=signup&tpl=classic'), 'template CTAs keep the template choice');
});

// Nav links centered in the viewport whatever the logo and action widths are.
for (const path of ['/', '/guides/how-to-write-a-resume', '/salary']) for (const width of [1024, 1280, 1440, 1920, 2560]) {
  test(`${path} at ${width}px: nav links centered within 1px of the viewport center`, { skip }, async t => {
    const page = await open(t, path, { viewport: { width, height: 900 }, reducedMotion: 'reduce' });
    const r = await page.evaluate(() => {
      const nav = document.querySelector('.home-nav-links').getBoundingClientRect();
      const brand = document.querySelector('.home-brand').getBoundingClientRect();
      const act = document.querySelector('.nav-actions').getBoundingClientRect();
      return { center: nav.left + nav.width / 2, vw: document.documentElement.clientWidth, overlapL: brand.right > nav.left, overlapR: act.left < nav.right };
    });
    assert.ok(Math.abs(r.center - r.vw / 2) <= 1, `nav center ${r.center} vs viewport center ${r.vw / 2}`);
    assert.equal(r.overlapL || r.overlapR, false, 'logo and actions do not overlap the links');
  });
}

for (const path of ['/', '/guides/how-to-write-a-resume']) test(`${path} mobile: layout unchanged (logo left, actions right, no inline links)`, { skip }, async t => {
  const page = await open(t, path, { viewport: MOBILE, reducedMotion: 'reduce' });
  const r = await page.evaluate(() => {
    const b = document.querySelector('.home-brand').getBoundingClientRect(), h = document.getElementById('nav-hamburger').getBoundingClientRect(), bar = document.querySelector('.home-nav-in').getBoundingClientRect();
    return { brandLeft: b.left, hamRight: h.right, vw: document.documentElement.clientWidth, sameRow: Math.abs((b.top + b.bottom) / 2 - (h.top + h.bottom) / 2) < 4, linksShown: getComputedStyle(document.getElementById('nav-links')).display !== 'none', barH: bar.height };
  });
  assert.ok(r.brandLeft <= 24, `logo at the left edge (${r.brandLeft})`);
  assert.ok(r.vw - r.hamRight <= 24, `menu button at the right edge (${r.vw - r.hamRight})`);
  assert.equal(r.sameRow, true, 'logo and menu button on one row');
  assert.equal(r.linksShown, false, 'links collapsed into the menu');
  assert.ok(r.barH < 80, `bar height ${r.barH}`);
});

for (const path of ['/', '/resume-examples/accountant']) test(`${path} mobile: open menu keeps Tab inside the header, labels the toggle, frees the page on close`, { skip }, async t => {
  const page = await open(t, path, { viewport: MOBILE, reducedMotion: 'reduce' });
  const label = () => page.getAttribute('#nav-hamburger', 'aria-label');
  assert.equal(await label(), 'Open menu');
  await page.click('#nav-hamburger');
  await page.waitForTimeout(100);
  assert.equal(await page.getAttribute('#nav-hamburger', 'aria-expanded'), 'true');
  assert.equal(await label(), 'Close menu', 'toggle names its action while open');
  assert.equal(await page.evaluate(() => document.querySelector('main').closest('[inert]') !== null), true, 'page content is inert');
  const outside = [];
  for (let i = 0; i < 30; i++) {
    await page.keyboard.press('Tab');
    const where = await page.evaluate(() => { const a = document.activeElement; if (!a || a === document.body) return 'body'; return document.querySelector('.home-nav').contains(a) ? 'header' : (a.outerHTML || '').slice(0, 80); });
    if (where !== 'header' && where !== 'body') outside.push(where);
  }
  assert.deepEqual(outside, [], 'Tab never reaches page content behind the open menu');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(100);
  assert.equal(await label(), 'Open menu');
  assert.equal(await page.evaluate(() => document.querySelectorAll('body > [inert]').length), 0, 'nothing left inert after closing');
});

test('mobile menu open, then widening to desktop closes it and leaves nothing inert', { skip }, async t => {
  const page = await open(t, '/guides/how-to-write-a-resume', { viewport: MOBILE, reducedMotion: 'reduce' });
  await page.click('#nav-hamburger');
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.waitForTimeout(200);
  assert.equal(await page.getAttribute('#nav-hamburger', 'aria-expanded'), 'false');
  assert.equal(await page.evaluate(() => document.querySelectorAll('body > [inert]').length), 0);
});
