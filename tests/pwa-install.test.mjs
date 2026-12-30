// Install prompt (js/pwa.js): only signed-in users on app pages get it automatically, once,
// with "Not now"; the profile page offers an opt-in "Install app" button. Served locally;
// non-local requests are aborted (the worker gets synthetic 200s) and service workers are blocked.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { existsSync, readdirSync } from 'node:fs';
import { join, dirname, normalize, extname, sep } from 'node:path';
import { homedir } from 'node:os';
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
const skip = !exe || !existsSync(join(ROOT, 'node_modules/playwright')) ? 'no local Chromium/playwright' : false;

const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };
let server, BASE, browser;
const blocked = new Set(), apiCalls = [];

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
  browser = await pw.chromium.launch({ executablePath: exe });
});
after(async () => {
  await browser?.close();
  await new Promise(r => server ? server.close(r) : r());
  if (!skip) assert.ok([...blocked].every(o => !o.startsWith('http://127.0.0.1')), 'only non-local origins are blocked');
});

const DESKTOP = { width: 1440, height: 900 }, MOBILE = { width: 390, height: 844 };
const IOS_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

async function open(t, { path, signedIn, ios = false, dismissed = false, firstVisit = false }) {
  const ctx = await browser.newContext({ viewport: ios ? MOBILE : DESKTOP, serviceWorkers: 'block', ...(ios ? { userAgent: IOS_UA, hasTouch: true, isMobile: true } : {}) });
  await ctx.route('**/*', r => {
    const u = new URL(r.request().url());
    if (u.hostname === '127.0.0.1') return r.continue();
    if (u.hostname.endsWith('.workers.dev')) { apiCalls.push(r.request().method() + ' ' + u.pathname); return r.fulfill({ status: 200, contentType: 'application/json', body: '{}' }); }
    blocked.add(u.origin); return r.abort();
  });
  await ctx.addInitScript(([si, dis, ios, fv]) => {
    if (!sessionStorage.getItem('__seeded')) {
      if (si) { localStorage.setItem('hf_token', 'synthetic-test-token'); localStorage.setItem('hf_email', 'tester@example.test'); }
      if (dis) localStorage.setItem('applio_pwa_install_dismissed', '1');
      if (!fv) localStorage.setItem('hf_whatsnew_seen', '2026-10c');
      ['hf_welcome', 'hf_onboarded', 'hf_walkthrough_done'].forEach(k => localStorage.setItem(k, '1'));
      sessionStorage.setItem('__seeded', '1');
    }
    // Stand-in for Chrome's install event (iOS never fires one): fired once the page has loaded.
    window.__prompted = 0;
    if (ios) return;
    window.addEventListener('load', () => setTimeout(() => {
      const e = new Event('beforeinstallprompt', { cancelable: true });
      e.prompt = () => { window.__prompted++; };
      e.userChoice = Promise.resolve({ outcome: 'accepted' });
      window.dispatchEvent(e);
    }, 100));
  }, [signedIn, dismissed, ios, firstVisit]);
  const page = await ctx.newPage();
  await page.goto(BASE + path, { waitUntil: 'load' });
  t.after(async () => { await ctx.close(); });
  return page;
}
const banner = page => page.locator('[data-applio-install]');
const WAIT = 5200;

test('signed-in editor: banner appears after a delay, "Not now" dismisses it for good', { skip }, async t => {
  const page = await open(t, { path: '/editor.html', signedIn: true });
  await page.waitForTimeout(1500);
  assert.equal(await banner(page).count(), 0, 'not shown immediately');
  await page.waitForTimeout(WAIT - 1500);
  assert.equal(await banner(page).count(), 1, 'shown after delay');
  assert.ok(await banner(page).getByRole('button', { name: 'Not now' }).isVisible());
  await banner(page).getByRole('button', { name: 'Not now' }).click();
  await page.waitForTimeout(600);
  assert.equal(await banner(page).count(), 0, 'gone after Not now');
  assert.equal(await page.evaluate(() => window.__prompted), 0, 'Not now never opens the install dialog');
  await page.reload({ waitUntil: 'load' });
  await page.waitForTimeout(WAIT);
  assert.equal(await banner(page).count(), 0, 'stays dismissed after reload');
});

test('signed-in dashboard: "Add to home screen" opens the install dialog', { skip }, async t => {
  const page = await open(t, { path: '/dashboard.html', signedIn: true });
  await page.waitForTimeout(WAIT);
  await banner(page).getByRole('button', { name: 'Add to home screen' }).click();
  assert.equal(await page.evaluate(() => window.__prompted), 1);
});

for (const [name, path, signedIn] of [
  ['home, signed in', '/index.html', true],
  ['home, signed out', '/index.html', false],
  ['editor, signed out', '/editor.html', false],
  ['a resume example, signed in', '/resume-examples/index.html', true],
]) {
  test(`no automatic banner: ${name}`, { skip }, async t => {
    const page = await open(t, { path, signedIn });
    await page.waitForTimeout(WAIT);
    assert.equal(await banner(page).count(), 0);
  });
}

test('profile: opt-in "Install app" button works even after the banner was dismissed', { skip }, async t => {
  const page = await open(t, { path: '/profile.html', signedIn: true, dismissed: true });
  const btn = page.locator('[data-install-app]');
  await page.waitForTimeout(800);
  assert.ok(await btn.isVisible(), 'button visible once install is possible');
  await page.waitForTimeout(WAIT);
  assert.equal(await banner(page).count(), 0, 'dismissed users get no banner');
  await btn.click();
  assert.equal(await page.evaluate(() => window.__prompted), 1, 'button opens the install dialog');
});

test('profile: "Install app" stays hidden when install is not possible', { skip }, async t => {
  const ctx = await browser.newContext({ viewport: DESKTOP, serviceWorkers: 'block' });
  await ctx.route('**/*', r => new URL(r.request().url()).hostname === '127.0.0.1' ? r.continue() : r.fulfill({ status: 200, contentType: 'application/json', body: '{}' }));
  await ctx.addInitScript(() => localStorage.setItem('hf_token', 'synthetic-test-token'));
  const page = await ctx.newPage();
  t.after(() => ctx.close());
  await page.goto(BASE + '/profile.html', { waitUntil: 'load' });
  await page.waitForTimeout(800);
  assert.equal(await page.locator('[data-install-app]').isVisible(), false);
});

test('iOS: Share hint only for signed-in users on app pages', { skip }, async t => {
  const home = await open(t, { path: '/index.html', signedIn: true, ios: true });
  await home.waitForTimeout(WAIT);
  assert.equal(await banner(home).count(), 0, 'no hint on home');
  const dash = await open(t, { path: '/dashboard.html', signedIn: true, ios: true });
  await dash.waitForTimeout(WAIT);
  assert.equal(await banner(dash).count(), 1, 'hint on dashboard');
  assert.match(await banner(dash).innerText(), /Add to Home Screen/);
});

for (const ios of [false, true]) {
  test(`first visit (${ios ? 'iOS' : 'Android'}): install card waits for "What's new" to close, then sits above the dock`, { skip }, async t => {
    const page = await open(t, { path: '/dashboard.html', signedIn: true, ios, firstVisit: true });
    const wn = page.locator('#wn-overlay');
    await wn.waitFor({ state: 'visible', timeout: 5000 });
    await page.waitForTimeout(WAIT + 1500);
    assert.equal(await banner(page).count(), 0, 'no install card on top of the open dialog');
    await page.locator('[data-wn-close]').click();
    await wn.waitFor({ state: 'detached', timeout: 3000 });
    await banner(page).waitFor({ state: 'visible', timeout: 4000 });
    await page.waitForTimeout(600);
    const card = await banner(page).boundingBox();
    const dock = await page.locator('.app-dock:not([hidden])').boundingBox().catch(() => null);
    if (dock && dock.height) assert.ok(card.y + card.height <= dock.y + 1, `card bottom ${card.y + card.height} above dock top ${dock.y}`);
    else assert.ok(card.y + card.height <= page.viewportSize().height - 15, 'card clears the bottom edge');
  });
}
