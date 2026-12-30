// Editor template picker (guest first visit): "Start building" and "Skip" stay on screen on phones, and Skip is a 44px target.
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

for (const vp of [{ width: 390, height: 664 }, { width: 375, height: 600 }, { width: 1280, height: 700 }]) {
  test(`template picker actions are visible at ${vp.width}x${vp.height}, before and after scrolling`, { skip }, async t => {
    const ctx = await browser.newContext({ viewport: vp, serviceWorkers: 'block', ...(vp.width < 600 ? { hasTouch: true, isMobile: true } : {}) });
    await ctx.route('**/*', r => {
      const u = new URL(r.request().url());
      if (u.hostname === '127.0.0.1') return r.continue();
      if (u.hostname.endsWith('.workers.dev')) return r.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
      blocked.add(u.origin); return r.abort();
    });
    const page = await ctx.newPage();
    t.after(() => ctx.close());
    await page.goto(BASE + '/editor.html', { waitUntil: 'load' });
    await page.locator('#tplp-overlay').waitFor({ state: 'visible', timeout: 8000 });
    const inView = async sel => page.$eval(sel, el => { const r = el.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight && r.height > 0; });
    assert.equal(await inView('#tplp-go'), true, 'Start building on screen');
    assert.equal(await inView('#tplp-skip'), true, 'Skip on screen');
    await page.$eval('#tplp-overlay', el => el.scrollTo(0, el.scrollHeight / 2));
    await page.click('#tplp-browse-btn');
    await page.waitForTimeout(200);
    assert.equal(await inView('#tplp-go'), true, 'Start building still on screen after browsing all');
    const box = await page.locator('#tplp-skip').boundingBox();
    assert.ok(box.width >= 44 && box.height >= 44, `Skip is ${box.width}x${box.height}`);
    await page.locator('.tplp-card:visible').first().click();
    assert.equal(await page.locator('#tplp-go').isEnabled(), true);
  });
}
