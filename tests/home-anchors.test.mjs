// Homepage in-page anchors (Pricing and others) in a real browser, served locally.
// Isolation: every non-127.0.0.1 request is aborted and recorded (fonts, the API worker,
// analytics), service workers are blocked, and each case uses a throwaway context.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { existsSync, readdirSync } from 'node:fs';
import { join, dirname, normalize, extname, sep } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inflateSync } from 'node:zlib';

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
// HOME_ANCHORS_ENGINE=webkit|firefox runs the same cases on Playwright's own build of that engine.
const ENGINE = process.env.HOME_ANCHORS_ENGINE || 'chromium';
const exe = ENGINE === 'chromium' ? findChromium() : null;
const skip = (ENGINE === 'chromium' && !exe) || !existsSync(join(ROOT, 'node_modules/playwright')) ? 'no local Chromium/playwright' : false;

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
// WebKit on macOS leaves links out of the Tab order unless the user turns on full keyboard
// access; Option-Tab is the platform's key for walking every focusable element, so it stands in
// for Tab there. Launch-level only: every assertion is unchanged.
const TAB = ENGINE === 'webkit' && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab';
// asset 'min' = what index.html ships (js/home.min.js); 'src' swaps in js/home.js for an equivalence run.
async function open(t, { viewport = DESKTOP, reducedMotion = 'no-preference', path = '/', asset = 'min' } = {}) {
  const ctx = await browser.newContext({ viewport, reducedMotion, serviceWorkers: 'block' });
  t.after(() => ctx.close());
  await ctx.route('**/*', r => {
    const u = new URL(r.request().url());
    if (u.hostname === '127.0.0.1' && asset === 'src' && u.pathname === '/js/home.min.js')
      return readFile(join(ROOT, 'js/home.js')).then(body => r.fulfill({ status: 200, contentType: 'text/javascript', body }));
    if (u.hostname === '127.0.0.1') return r.continue();
    blocked.add(u.origin); return r.abort();
  });
  const page = await ctx.newPage();
  const errors = [], scripts = [];
  page.on('pageerror', e => errors.push(String(e)));
  page.on('response', r => { if (/\/js\/home(\.min)?\.js/.test(r.url())) scripts.push(new URL(r.url()).pathname + new URL(r.url()).search); });
  t.after(() => assert.deepEqual(errors, [], 'no page errors'));
  await page.goto(BASE + path, { waitUntil: 'load' });
  await settle(page);
  return { page, ctx, errors, scripts };
}
// Wait until scrollY has not changed for 15 frames.
const settle = page => page.waitForFunction(() => new Promise(r => {
  let last = -1, same = 0;
  const tick = () => { if (scrollY === last) { if (++same > 15) return r(true); } else same = 0; last = scrollY; requestAnimationFrame(tick); };
  tick();
}), null, { timeout: 15000 });
// Heading and $0 fully visible below whatever part of the sticky nav is on screen.
async function pricingView(page) {
  return page.evaluate(() => {
    const nav = document.querySelector('.home-nav').getBoundingClientRect();
    const h2 = document.querySelector('#pricing .section-title').getBoundingClientRect();
    const price = document.querySelector('#pricing .price-num').getBoundingClientRect();
    return { navBottom: Math.max(0, nav.bottom), h2Top: h2.top, priceBottom: price.bottom, vh: innerHeight, hash: location.hash, y: scrollY };
  });
}
function assertPricingVisible(v, label) {
  assert.ok(v.h2Top >= v.navBottom - 1, `${label}: heading top ${v.h2Top} below nav bottom ${v.navBottom}`);
  assert.ok(v.h2Top < v.vh / 3, `${label}: heading near the top, at ${v.h2Top}`);
  assert.ok(v.priceBottom <= v.vh, `${label}: $0 visible (bottom ${v.priceBottom} of ${v.vh})`);
  assert.equal(v.hash, '#pricing', label + ': URL has the fragment');
}
async function clickPricing(page, mobile) {
  if (mobile) {
    await page.click('#nav-hamburger');
    await page.locator('.home-nav-links.nav-open a[href="#pricing"]').waitFor();
  }
  await page.click('.home-nav-links a[href="#pricing"]');
  await settle(page);
}

for (const [label, viewport, mobile] of [['desktop', DESKTOP, false], ['mobile', MOBILE, true]]) {
  for (const reducedMotion of ['no-preference', 'reduce']) {
    test(`Pricing nav click lands with heading and $0 below the sticky nav (${label}, motion ${reducedMotion})`, { skip }, async (t) => {
      const { page } = await open(t, { viewport, reducedMotion });
      await clickPricing(page, mobile);
      assertPricingVisible(await pricingView(page), label);
      if (mobile) assert.equal(await page.getAttribute('#nav-hamburger', 'aria-expanded'), 'false', 'menu closes');
      // Stays put: no late correction or drift after the scroll ends.
      const y = (await pricingView(page)).y; await page.waitForTimeout(700);
      assert.equal((await pricingView(page)).y, y, 'no drift after settling');
    });
    test(`direct /#pricing load lands with heading and $0 visible (${label}, motion ${reducedMotion})`, { skip }, async (t) => {
      const { page } = await open(t, { viewport, reducedMotion, path: '/#pricing' });
      assertPricingVisible(await pricingView(page), label + ' direct');
    });
    test(`reload of /#pricing keeps the heading and $0 visible (${label}, motion ${reducedMotion})`, { skip }, async (t) => {
      const { page } = await open(t, { viewport, reducedMotion, path: '/#pricing' });
      await page.reload({ waitUntil: 'load' });
      await page.waitForTimeout(400); // past WebKit's post-load scroll restoration
      await settle(page);
      assertPricingVisible(await pricingView(page), label + ' reload');
      const y = (await pricingView(page)).y; await page.waitForTimeout(1300);
      assert.equal((await pricingView(page)).y, y, 'no drift after the pin releases');
    });
  }
}

test('reduced motion: the page never opts into smooth scrolling; default motion does after an anchor click', { skip }, async (t) => {
  const r = await open(t, { reducedMotion: 'reduce' });
  await clickPricing(r.page, false);
  assert.equal(await r.page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior), 'auto');
  const n = await open(t, { reducedMotion: 'no-preference' });
  assert.equal(await n.page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior), 'auto', 'not smooth before any anchor use');
  await clickPricing(n.page, false);
  assert.equal(await n.page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior), 'smooth');
});

test('keyboard: Enter on Pricing lands correctly and the next Tab continues inside Pricing (native focus start point)', { skip }, async (t) => {
  const { page } = await open(t);
  await page.focus('.home-nav-links a[href="#pricing"]');
  await page.keyboard.press('Enter');
  await settle(page);
  assertPricingVisible(await pricingView(page), 'keyboard');
  await page.keyboard.press(TAB);
  assert.equal(await page.evaluate(() => !!document.activeElement.closest('#pricing')), true, 'Tab moves into Pricing, not back to the nav');
  assert.equal(await page.evaluate(() => document.getElementById('pricing').hasAttribute('tabindex')), false, 'no tabindex added to the section');
});

test('skip link: activating it moves the focus start point into main content', { skip }, async (t) => {
  const { page } = await open(t);
  await page.keyboard.press(TAB);
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('href')), '#main-content', 'skip link is first');
  await page.keyboard.press('Enter');
  await settle(page);
  assert.equal(await page.evaluate(() => location.hash), '#main-content');
  await page.keyboard.press(TAB);
  assert.equal(await page.evaluate(() => !!document.activeElement.closest('#main-content')), true, 'next Tab is inside main');
});

test('history: anchor clicks push entries; Back and Forward restore Pricing and the top', { skip }, async (t) => {
  const { page } = await open(t);
  const len0 = await page.evaluate(() => history.length);
  await clickPricing(page, false);
  assert.equal(await page.evaluate(() => history.length), len0 + 1, 'one native history entry');
  const atPricing = await pricingView(page);
  await page.goBack(); await settle(page);
  assert.equal(await page.evaluate(() => location.hash), '');
  assert.ok(await page.evaluate(() => scrollY) < 5, 'Back returns to the top');
  await page.goForward(); await settle(page);
  const fwd = await pricingView(page);
  assertPricingVisible(fwd, 'forward');
  assert.ok(Math.abs(fwd.y - atPricing.y) <= 2, `Forward restores the same position (${fwd.y} vs ${atPricing.y})`);
  // A second click on the same anchor does not add another entry.
  await page.click('.home-nav-links a[href="#pricing"]'); await settle(page);
  assert.equal(await page.evaluate(() => history.length), len0 + 1);
});

test('modified clicks are not intercepted: Cmd and Shift open #pricing in a new page with the default unprevented; this page does not scroll', { skip }, async (t) => {
  const { page, ctx } = await open(t);
  await page.evaluate(() => { window.__clicks = []; document.addEventListener('click', e => window.__clicks.push({ prevented: e.defaultPrevented, meta: e.metaKey, shift: e.shiftKey })); });
  for (const mod of ['Meta', 'Shift']) {
    const popup = ctx.waitForEvent('page', { timeout: 5000 });
    await page.click('.home-nav-links a[href="#pricing"]', { modifiers: [mod] });
    const p = await popup;
    // Read the destination from inside the new page: for a Cmd-click background tab, headless
    // Chromium commits before Playwright attaches, so p.url() stays about:blank (same with the
    // anchor handler removed), while the document itself is at the fragment URL.
    await p.waitForFunction(() => location.href.endsWith('/#pricing'), null, { timeout: 10000 });
    assert.equal(await p.evaluate(() => location.pathname + location.hash), '/#pricing', mod + '-click opens the fragment URL in a new page');
    await p.close();
    await settle(page);
    assert.ok(await page.evaluate(() => scrollY) < 5, mod + '-click leaves this page at the top');
    assert.equal(await page.evaluate(() => location.hash), '', mod + '-click does not change this page URL');
  }
  assert.deepEqual(await page.evaluate(() => window.__clicks), [{ prevented: false, meta: true, shift: false }, { prevented: false, meta: false, shift: true }], 'one unprevented click per modifier');
});

test('Control-click keeps the platform default: macOS secondary click (contextmenu, no click); elsewhere an unprevented click', { skip }, async (t) => {
  const { page, ctx } = await open(t);
  await page.evaluate(() => {
    window.__ev = [];
    document.addEventListener('click', e => window.__ev.push(['click', e.defaultPrevented]));
    document.addEventListener('contextmenu', e => window.__ev.push(['contextmenu', e.defaultPrevented]));
  });
  const popup = ctx.waitForEvent('page', { timeout: 2500 }).catch(() => null);
  await page.click('.home-nav-links a[href="#pricing"]', { modifiers: ['Control'] });
  const p = await popup; if (p) await p.close();
  await settle(page);
  const ev = await page.evaluate(() => window.__ev);
  if (process.platform === 'darwin') {
    assert.deepEqual(ev, [['contextmenu', false]], 'secondary click: context menu not suppressed, no click dispatched');
    assert.equal(p, null, 'no new page');
  } else {
    assert.deepEqual(ev, [['click', false]], 'Ctrl-click default not prevented');
  }
  assert.ok(await page.evaluate(() => scrollY) < 5, 'this page does not scroll');
  assert.equal(await page.evaluate(() => location.hash), '', 'this page URL unchanged');
});

test('plain click is not prevented: the browser performs the fragment navigation', { skip }, async (t) => {
  const { page } = await open(t);
  await page.evaluate(() => { window.__prevented = null; document.addEventListener('click', e => { window.__prevented = e.defaultPrevented; }); });
  await clickPricing(page, false);
  assert.equal(await page.evaluate(() => window.__prevented), false);
});

for (const path of ['/#nope', '/#', '/#%E0%A4%A', '/#pricing%', '/#%3Cimg%20src%3Dx%3E']) {
  test(`missing or malformed hash ${path}: no error, no forced scroll, homepage script still runs`, { skip }, async (t) => {
    const { page } = await open(t, { path });
    assert.ok(await page.evaluate(() => scrollY) < 5, 'stays at the top');
    assert.equal(await page.evaluate(() => typeof renderAllSections), 'function', 'script ran past the hash handling');
    // The rest of home.js still works: the nav still navigates.
    await clickPricing(page, false);
    assertPricingVisible(await pricingView(page), path + ' then click');
  });
}

for (const [href, viewport, mobile] of [['#faq', DESKTOP, false], ['#spotlights', DESKTOP, false], ['#faq', MOBILE, true]]) {
  test(`other in-page anchor ${href} (${mobile ? 'mobile' : 'desktop'}) lands with its section top below the nav`, { skip }, async (t) => {
    const { page } = await open(t, { viewport });
    if (mobile) { await page.click('#nav-hamburger'); await page.locator('.home-nav-links.nav-open').waitFor(); }
    const link = page.locator(`.home-nav-links a[href="${href}"]`);
    if (!(await link.isVisible())) { await page.click('.nav-dd-trigger'); await link.waitFor({ state: 'visible' }); }
    await link.click(); await settle(page);
    const v = await page.evaluate(id => {
      const nav = document.querySelector('.home-nav').getBoundingClientRect(), s = document.getElementById(id).getBoundingClientRect();
      return { top: s.top, navBottom: Math.max(0, nav.bottom), hash: location.hash };
    }, href.slice(1));
    assert.equal(v.hash, href);
    assert.ok(v.top >= v.navBottom - 1 && v.top < 200, `${href} top ${v.top}, nav bottom ${v.navBottom}`);
  });
}

test('#top brand link returns to the top after visiting Pricing', { skip }, async (t) => {
  const { page } = await open(t);
  await clickPricing(page, false);
  await page.click('.home-brand'); await settle(page);
  assert.ok(await page.evaluate(() => scrollY) < 5);
  assert.equal(await page.evaluate(() => location.hash), '#top');
});

for (const [label, viewport, mobile] of [['desktop', DESKTOP, false], ['mobile', MOBILE, true]]) {
  test(`user scrolling after Pricing navigation is not pulled back (${label})`, { skip }, async (t) => {
    const { page } = await open(t, { viewport });
    await clickPricing(page, mobile);
    const y0 = (await pricingView(page)).y;
    await page.mouse.move(viewport.width / 2, viewport.height / 2);
    await page.mouse.wheel(0, -600); await settle(page);
    const up = await page.evaluate(() => scrollY);
    assert.ok(y0 - up > 400, `scrolled up (${y0} -> ${up})`);
    await page.waitForTimeout(800);
    assert.equal(await page.evaluate(() => scrollY), up, 'stays where the user left it');
    await page.mouse.wheel(0, 1200); await settle(page);
    assert.ok(await page.evaluate(() => scrollY) > y0, 'can scroll past Pricing');
  });
}

test('index.html loads the shipped js/home.min.js with the bumped cache key, and css/home.css likewise', { skip }, async (t) => {
  const { scripts, page } = await open(t);
  assert.deepEqual(scripts, ['/js/home.min.js?v=20261230a']);
  assert.equal(await page.evaluate(() => [...document.styleSheets].some(s => /\/css\/home\.css\?v=20261229$/.test(s.href || ''))), true);
});

// Same anchor behavior from the unminified source, served in place of the minified file.
for (const asset of ['min', 'src']) {
  test(`equivalence (${asset}): Pricing click, history, modified click, malformed hash`, { skip }, async (t) => {
    const a = await open(t, { asset });
    assert.equal(await a.page.evaluate(() => typeof renderAllSections), 'function');
    await clickPricing(a.page, false);
    assertPricingVisible(await pricingView(a.page), asset + ' click');
    await a.page.goBack(); await settle(a.page);
    assert.ok(await a.page.evaluate(() => scrollY) < 5, asset + ' back');
    const b = await open(t, { asset, path: '/#pricing' });
    assertPricingVisible(await pricingView(b.page), asset + ' direct');
    const c = await open(t, { asset, path: '/#%E0%A4%A' });
    assert.ok(await c.page.evaluate(() => scrollY) < 5, asset + ' malformed');
    const popup = c.ctx.waitForEvent('page', { timeout: 3000 }).catch(() => null);
    await c.page.click('.home-nav-links a[href="#pricing"]', { modifiers: ['Meta'] });
    const p = await popup; if (p) await p.close();
    await settle(c.page);
    assert.ok(await c.page.evaluate(() => scrollY) < 5, asset + ' modified click');
  });
}

test('smoke: unrelated homepage JS still works (menu, FAQ, scroll UI, rotator, nav state) with no page errors', { skip }, async (t) => {
  const m = await open(t, { viewport: MOBILE });
  await m.page.click('#nav-hamburger');
  assert.equal(await m.page.getAttribute('#nav-hamburger', 'aria-expanded'), 'true', 'menu opens');
  assert.equal(await m.page.evaluate(() => document.querySelector('.nav-mobile-overlay').classList.contains('active')), true, 'overlay shown');
  await m.page.click('.nav-mobile-overlay', { position: { x: 20, y: 800 } });
  assert.equal(await m.page.getAttribute('#nav-hamburger', 'aria-expanded'), 'false', 'outside click closes');

  const { page } = await open(t);
  assert.ok((await page.textContent('#hero-rotator')).trim().length > 0, 'hero rotator types');
  await page.mouse.wheel(0, 2500); await settle(page);
  assert.equal(await page.evaluate(() => document.querySelector('.home-nav').classList.contains('home-nav-solid')), true, 'nav solidifies on scroll');
  assert.equal(await page.evaluate(() => document.getElementById('back-to-top')?.classList.contains('visible') ?? true), true, 'back-to-top shows');
  assert.ok(await page.evaluate(() => parseFloat(document.getElementById('scroll-progress')?.style.width || '1')) > 0, 'scroll progress advances');
  const faq = page.locator('.faq details').first();
  await faq.locator('summary').scrollIntoViewIfNeeded();
  await faq.locator('summary').click();
  await page.waitForFunction(() => document.querySelector('.faq details').open);
  assert.equal(await faq.evaluate(d => d.open), true, 'FAQ item opens');
});

// Minimal PNG reader (8-bit RGB/RGBA, non-interlaced: what Chromium screenshots produce).
function readPng(buf) {
  let p = 8, w, h, ct, idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p), type = buf.toString('ascii', p + 4, p + 8), data = buf.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); ct = data[9]; assert.equal(data[8], 8); assert.equal(data[12], 0); }
    if (type === 'IDAT') idat.push(data);
    p += 12 + len;
  }
  const bpp = ct === 6 ? 4 : 3, stride = w * bpp, raw = inflateSync(Buffer.concat(idat)), px = Buffer.alloc(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], src = y * (stride + 1) + 1, dst = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? px[dst + x - bpp] : 0, b = y ? px[dst - stride + x] : 0, c = x >= bpp && y ? px[dst - stride + x - bpp] : 0;
      const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
      px[dst + x] = (raw[src + x] + [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][f]) & 255;
    }
  }
  return { w, h, bpp, px };
}
const lum = (r, g, b) => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
const ratio = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
// Readability of the Pricing heading as rendered: computed contrast, pixel ink vs background
// from a real screenshot (catches overlays, shadows, opacity, transparent fills), the top layer
// under the text, and the opacity chain.
async function headingReadability(page) {
  const sel = '#pricing .section-title';
  const comp = await page.evaluate(s => {
    const h = document.querySelector(s), parse = c => c.match(/[\d.]+/g).map(Number);
    let bg = null; for (let e = h; e; e = e.parentElement) { const c = parse(getComputedStyle(e).backgroundColor); if (c.length < 4 || c[3] === 1) { bg = c.slice(0, 3); break; } }
    let op = 1; for (let e = h; e; e = e.parentElement) op *= parseFloat(getComputedStyle(e).opacity);
    const r = h.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { fg: parse(getComputedStyle(h).color).slice(0, 3), fill: getComputedStyle(h).webkitTextFillColor, bg: bg || [255, 255, 255], op, topIsHeading: !!hit && (hit === h || h.contains(hit)) };
  }, sel);
  const png = readPng(await page.locator(sel).screenshot({ animations: 'disabled' }));
  const L = []; for (let i = 0; i < png.px.length; i += png.bpp) L.push(lum(png.px[i], png.px[i + 1], png.px[i + 2]));
  L.sort((a, b) => a - b);
  return { ...comp, computed: ratio(lum(...comp.fg), lum(...comp.bg)), pixel: ratio(L[Math.floor(L.length * 0.01)], L[Math.floor(L.length * 0.5)]) };
}
function assertReadable(r, label) {
  assert.ok(r.computed >= 4.5, `${label}: computed contrast ${r.computed.toFixed(2)} (fg ${r.fg} on ${r.bg})`);
  assert.ok(r.pixel >= 4.5, `${label}: rendered ink-to-background contrast ${r.pixel.toFixed(2)}`);
  assert.ok(r.op > 0.99, `${label}: effective opacity ${r.op}`);
  assert.equal(r.topIsHeading, true, label + ': nothing covers the heading');
}

for (const [label, viewport] of [['436px', { width: 436, height: 860 }], ['390px', MOBILE]]) {
  test(`mobile menu: Pricing closes menu and overlay, restores ARIA and interaction; heading readable after settling (${label})`, { skip }, async (t) => {
    const { page } = await open(t, { viewport });
    await clickPricing(page, true);
    await page.waitForTimeout(1500);
    const st = await page.evaluate(() => ({
      expanded: document.getElementById('nav-hamburger').getAttribute('aria-expanded'),
      open: document.getElementById('nav-hamburger').classList.contains('open'),
      menu: document.querySelector('.home-nav-links').classList.contains('nav-open'),
      overlay: document.querySelector('.nav-mobile-overlay').classList.contains('active'),
      overlayDisplay: getComputedStyle(document.querySelector('.nav-mobile-overlay')).display,
    }));
    assert.deepEqual(st, { expanded: 'false', open: false, menu: false, overlay: false, overlayDisplay: 'none' });
    assertPricingVisible(await pricingView(page), label);
    assertReadable(await headingReadability(page), label);
    // Interaction restored: the CTA is hit-testable and the page scrolls.
    assert.equal(await page.evaluate(() => { const a = document.querySelector('#pricing .price-card .btn'); a.scrollIntoView({ block: 'center', behavior: 'instant' }); const r = a.getBoundingClientRect(); const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!hit && (hit === a || a.contains(hit)); }), true, 'CTA is not covered');
  });
}

test('desktop: Pricing heading readable after nav click (computed and rendered contrast)', { skip }, async (t) => {
  const { page } = await open(t);
  await clickPricing(page, false);
  assertReadable(await headingReadability(page), 'desktop');
});

const activeDesc = page => page.evaluate(() => { const a = document.activeElement; return (a.id ? '#' + a.id : '') + (a.getAttribute('href') || ''); });
async function tabTo(page, re, key = TAB, max = 15) {
  const seen = [];
  for (let i = 0; i < max; i++) { await page.keyboard.press(key); const d = await activeDesc(page); seen.push(d); if (re.test(d)) return seen; }
  assert.fail(`never reached ${re} with ${key}: ${seen.join(' | ')}`);
}
const menuState = page => page.evaluate(() => [document.getElementById('nav-hamburger').getAttribute('aria-expanded'), document.getElementById('nav-hamburger').classList.contains('open'), document.querySelector('.home-nav-links').classList.contains('nav-open'), document.querySelector('.nav-mobile-overlay').classList.contains('active')]);
const OPEN = ['true', true, true, true], CLOSED = ['false', false, false, false];

for (const asset of ['min', 'src']) {
  test(`mobile menu keyboard (${asset}): Tab to the menu button, Enter opens with focus on the first link, Tab walks to Pricing, Enter lands and closes`, { skip }, async (t) => {
    const { page } = await open(t, { viewport: MOBILE, asset });
    await tabTo(page, /^#nav-hamburger$/);
    await page.keyboard.press('Enter');
    assert.deepEqual(await menuState(page), OPEN);
    assert.equal(await page.evaluate(() => document.activeElement === document.querySelector('.home-nav-links a')), true, 'focus moves to the first menu link');
    const walk = await tabTo(page, /^#pricing$/, TAB, 6);
    assert.ok(walk.length <= 4, 'Pricing reached in menu order: ' + walk.join(' | '));
    await page.keyboard.press('Enter');
    await settle(page);
    assert.deepEqual(await menuState(page), CLOSED);
    assertPricingVisible(await pricingView(page), asset + ' mobile keyboard');
    await page.keyboard.press(TAB);
    assert.equal(await page.evaluate(() => !!document.activeElement.closest('#pricing')), true, 'next Tab continues inside Pricing');
  });

  test(`mobile menu Escape (${asset}): closes menu, button state, overlay and ARIA; focus returns to the menu button; no scroll`, { skip }, async (t) => {
    const { page } = await open(t, { viewport: MOBILE, asset });
    await tabTo(page, /^#nav-hamburger$/);
    await page.keyboard.press('Enter');
    await page.keyboard.press(TAB);
    assert.deepEqual(await menuState(page), OPEN);
    await page.keyboard.press('Escape');
    assert.deepEqual(await menuState(page), CLOSED);
    assert.equal(await activeDesc(page), '#nav-hamburger', 'focus restored to the menu button');
    assert.ok(await page.evaluate(() => scrollY) < 5);
    assert.equal(await page.evaluate(() => location.hash), '');
    // Pointer-opened menu also closes on Escape.
    await page.click('#nav-hamburger');
    assert.deepEqual(await menuState(page), OPEN);
    await page.keyboard.press('Escape');
    assert.deepEqual(await menuState(page), CLOSED);
    // Reopen still works after an Escape close.
    await page.keyboard.press('Enter');
    assert.deepEqual(await menuState(page), OPEN);
  });

  test(`Escape with the menu closed is untouched (${asset}): not prevented, no state or focus change`, { skip }, async (t) => {
    const { page } = await open(t, { viewport: MOBILE, asset });
    await page.evaluate(() => { window.__esc = []; document.addEventListener('keydown', e => { if (e.key === 'Escape') window.__esc.push(e.defaultPrevented); }); });
    await tabTo(page, /editor$/);
    const before = await activeDesc(page);
    await page.keyboard.press('Escape');
    assert.deepEqual(await menuState(page), CLOSED);
    assert.equal(await activeDesc(page), before, 'focus unchanged');
    assert.deepEqual(await page.evaluate(() => window.__esc), [false]);
  });
}

test('mobile menu: Cmd-click on Pricing opens #pricing elsewhere; this page stays put with menu, overlay and ARIA consistent', { skip }, async (t) => {
  const { page, ctx } = await open(t, { viewport: MOBILE });
  await page.click('#nav-hamburger');
  const popup = ctx.waitForEvent('page', { timeout: 5000 });
  await page.click('.home-nav-links.nav-open a[href="#pricing"]', { modifiers: ['Meta'] });
  const p = await popup;
  await p.waitForFunction(() => location.href.endsWith('/#pricing'), null, { timeout: 10000 });
  await p.close();
  await settle(page);
  assert.ok(await page.evaluate(() => scrollY) < 5);
  assert.equal(await page.evaluate(() => location.hash), '');
  const st = await page.evaluate(() => [document.getElementById('nav-hamburger').getAttribute('aria-expanded'), document.querySelector('.home-nav-links').classList.contains('nav-open'), document.querySelector('.nav-mobile-overlay').classList.contains('active')]);
  // The existing menu-link handler closes the menu on any link click; overlay and ARIA follow it.
  assert.deepEqual(st, ['false', false, false]);
});
