// Touch screens: no field renders under 16px, so iOS Safari never zooms the page on focus.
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


// iOS Safari zooms the page when a focused field's font is under 16px. On touch screens
// every text field, select and textarea must render at 16px or more; desktop keeps its sizes.
const PAGES = ['/ats-checker.html', '/dashboard.html', '/export.html', '/admin.html', '/match.html', '/autopilot.html', '/editor.html', '/tools/resume-scorer.html', '/tools/resume-bullet-generator.html', '/login.html'];
const FIELDS = 'input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=hidden]):not([type=file]):not([type=color]):not([type=submit]):not([type=button]), select, textarea';

async function sizes(t, path, touch) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block', ...(touch ? { hasTouch: true, isMobile: true } : {}) });
  await ctx.route('**/*', r => {
    const u = new URL(r.request().url());
    if (u.hostname === '127.0.0.1') return r.continue();
    if (u.hostname.endsWith('.workers.dev')) return r.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    blocked.add(u.origin); return r.abort();
  });
  await ctx.addInitScript(() => { localStorage.setItem('hf_token', 'synthetic-test-token'); localStorage.setItem('hf_email', 'tester@example.test'); });
  const page = await ctx.newPage();
  t.after(() => ctx.close());
  await page.goto(BASE + path, { waitUntil: 'load' });
  await page.waitForTimeout(400);
  return page.$$eval(FIELDS, els => els.map(e => ({ id: e.id || e.name || e.className || e.tagName, px: parseFloat(getComputedStyle(e).fontSize) })));
}

for (const path of PAGES) {
  test(`touch screens: fields on ${path} are 16px or larger`, { skip }, async t => {
    const small = (await sizes(t, path, true)).filter(f => f.px < 16);
    assert.deepEqual(small, []);
  });
}

test('mouse screens keep their compact field sizes', { skip }, async t => {
  const all = await sizes(t, '/ats-checker.html', false);
  assert.ok(all.some(f => f.px < 16), 'desktop sizes untouched');
});
