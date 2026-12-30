// Home: the back-to-top button and sticky "Build" bar step aside while the pricing card is on screen.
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
  browser = await pw.chromium.launch({ executablePath: exe });
});
after(async () => {
  await browser?.close();
  await new Promise(r => server ? server.close(r) : r());
  if (!skip) assert.ok([...blocked].every(o => !o.startsWith('http://127.0.0.1')), 'only non-local origins are blocked');
});


const shown = (page, sel) => page.$eval(sel, el => el.classList.contains('visible'));
for (const asset of ['min', 'src']) {
  test(`phone (${asset}): floating controls never cover the pricing checklist, and come back after it`, { skip }, async t => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true, serviceWorkers: 'block', reducedMotion: 'reduce' });
    await ctx.route('**/*', r => {
      const u = new URL(r.request().url());
      if (u.hostname === '127.0.0.1') {
        if (asset === 'src' && u.pathname === '/js/home.min.js') return r.fulfill({ path: join(ROOT, 'js/home.js'), contentType: 'text/javascript' });
        return r.continue();
      }
      if (u.hostname.endsWith('.workers.dev')) return r.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
      blocked.add(u.origin); return r.abort();
    });
    const page = await ctx.newPage();
    t.after(() => ctx.close());
    await page.goto(BASE + '/index.html', { waitUntil: 'load' });
    // Mid-page, between the hero and pricing: both controls are offered.
    await page.$eval('#pricing', el => window.scrollTo(0, el.offsetTop - innerHeight * 2));
    await page.waitForTimeout(500);
    assert.equal(await shown(page, '#back-to-top'), true, 'back-to-top shown mid-page');
    // Reading the checklist: neither control is shown.
    await page.$eval('#pricing .price-list', el => window.scrollTo(0, el.getBoundingClientRect().top + scrollY - 120));
    await page.waitForTimeout(500);
    assert.equal(await shown(page, '#back-to-top'), false, 'back-to-top hidden over pricing');
    assert.equal(await shown(page, '#sticky-cta'), false, 'sticky bar hidden over pricing');
    // Past the card: back-to-top returns.
    await page.$eval('#pricing .price-card', el => window.scrollTo(0, el.getBoundingClientRect().bottom + scrollY + 40));
    await page.waitForTimeout(500);
    assert.equal(await shown(page, '#back-to-top'), true, 'back-to-top back after pricing');
  });
}
