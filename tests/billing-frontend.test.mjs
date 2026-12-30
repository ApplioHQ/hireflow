// Applio is free and unlimited: the frontend must show no paid-plan UI, never call a
// billing endpoint, and keep old checkout return links working.
// Isolation: served locally, the API worker answered with synthetic users in-process,
// every other non-127.0.0.1 request aborted, service workers blocked.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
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

const API = 'https://hireflow-api.pritamavuthu7.workers.dev';
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon' };
// Synthetic /me shapes: the current worker (isPaid true for everyone), a legacy record that
// once paid, a stale or degraded response with isPaid false, and an admin.
const USERS = {
  free: { email: 'free@example.test', plan: 'free', isPaid: true, role: null, downloadsUsed: 3, downloadLimit: 999999, currentPeriodEnd: null, hasStripeCustomer: false, aiTrials: {} },
  legacy: { email: 'legacy@example.test', plan: 'premium', isPaid: true, role: null, downloadsUsed: 40, downloadLimit: 999999, currentPeriodEnd: 1893456000, hasStripeCustomer: true, aiTrials: { tailor: 2 } },
  unpaid: { email: 'old@example.test', plan: 'free', isPaid: false, role: null, downloadsUsed: 12, downloadLimit: 10, currentPeriodEnd: null, hasStripeCustomer: false, aiTrials: { ats: 2, tailor: 2 } },
  admin: { email: 'admin@example.test', plan: 'premium', isPaid: true, role: 'admin', downloadsUsed: 0, downloadLimit: 999999, currentPeriodEnd: null, hasStripeCustomer: false },
};
const PAID_COPY = /\b(Premium|Lifetime|Upgrade|upgrade to|Go unlimited|free tries|free try|downloads left|of 10 free|Sync now|payment is|Manage (billing|subscription))\b/;
const BILLING_PATH = /^\/(stripe\/|me\/sync|downloads\/increment|promo\/|student\/)/;

let server, BASE, browser;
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
after(async () => { await browser?.close(); await new Promise(r => server ? server.close(r) : r()); });

// api: optional (pathname, method) => response override for the synthetic worker.
async function open(t, path, { user = null, viewport = { width: 1440, height: 900 }, api = null, wait = 2500 } = {}) {
  const ctx = await browser.newContext({ viewport, serviceWorkers: 'block', reducedMotion: 'reduce' });
  t.after(() => ctx.close());
  const u = user ? USERS[user] : null;
  await ctx.addInitScript(u => {
    try {
      localStorage.setItem('hf_whatsnew_seen', '2026-10c');
      if (u) { localStorage.setItem('hf_token', 'synthetic.test.token'); localStorage.setItem('hf_email', u.email); localStorage.setItem('hf_onboarded', '1'); }
    } catch (e) {}
  }, u);
  const calls = [];
  await ctx.route('**/*', r => {
    const url = new URL(r.request().url());
    if (url.hostname === '127.0.0.1') return r.continue();
    if (url.origin === API) {
      calls.push(r.request().method() + ' ' + url.pathname);
      const o = api && api(url.pathname, r.request().method());
      if (o) return r.fulfill(o);
      if (url.pathname === '/me') return u ? r.fulfill({ json: u }) : r.fulfill({ status: 401, json: { error: 'Unauthorized' } });
      if (url.pathname === '/status') return r.fulfill({ json: { ai: true, maintenance: false } });
      return r.fulfill({ json: {} });
    }
    return r.abort();
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  page.on('dialog', d => d.dismiss());
  t.after(() => assert.deepEqual(errors, [], 'no page errors'));
  await page.goto(BASE + path, { waitUntil: 'load' });
  await page.waitForTimeout(wait);
  return { page, calls };
}
const visibleText = page => page.evaluate(() => document.body.innerText);

test('source: no checkout, portal, sync, paywall or Stripe key left in shipped frontend code', { skip: false }, () => {
  const files = ['js/plan.js', 'js/plan.min.js', 'js/editor.js', 'js/autopilot.js', 'js/config.js', 'success.html', 'export.html', 'interview.html', 'match.html', 'assistant.html', 'autopilot.html', 'pricing.html', 'index.html'];
  for (const f of files) {
    const s = readFileSync(join(ROOT, f), 'utf8');
    for (const bad of ['/stripe/', '/me/sync', 'startCheckout', 'syncWithStripe', '_openStripePortal', 'STRIPE_PUBLISHABLE_KEY', 'Welcome to Premium', 'upgrade for unlimited', "'Premium required'", 'downloads/increment'])
      assert.ok(!s.includes(bad), `${f} still contains ${bad}`);
    if (!/^js\/plan(\.min)?\.js$/.test(f)) assert.ok(!/showUpgradeModal\(|consumeFreeAiUse\(|canUseAi\(|isFree\(\)/.test(s), `${f} still calls a paywall helper`);
  }
});

for (const [label, q] of [['legacy premium return', '?plan=premium&session_id=cs_test_synthetic'], ['legacy lifetime return', '?plan=lifetime&session_id=cs_test_synthetic'], ['hostile params', '?plan=%3Cimg%20src%3Dx%20onerror%3D%22window.__x%3D1%22%3E&session_id=%3Cscript%3Ewindow.__x%3D2%3C%2Fscript%3E'], ['no params', '']]) {
  for (const user of [null, 'legacy']) test(`success page (${label}, ${user || 'signed out'}): free confirmation, no billing call, query dropped`, { skip }, async t => {
    const { page, calls } = await open(t, '/success' + q, { user, wait: 800 });
    const r = await page.evaluate(() => ({ h1: document.querySelector('h1').textContent, title: document.title, search: location.search, x: window.__x, imgs: document.querySelectorAll('main img').length, robots: (document.querySelector('meta[name=robots]') || {}).content, editor: (document.querySelector('main a[href="editor"]') || {}).textContent }));
    assert.equal(r.h1, "You're all set");
    assert.match(r.title, /^You're all set/);
    assert.equal(r.search, '', 'checkout query removed from the address bar');
    assert.equal(r.x, undefined, 'nothing from the URL executes');
    assert.equal(r.imgs, 0, 'nothing from the URL is rendered');
    assert.equal(r.robots, 'noindex, nofollow');
    assert.match(r.editor, /Open Editor/);
    assert.doesNotMatch(await visibleText(page), PAID_COPY);
    assert.deepEqual(calls, [], 'the success page makes no API calls');
  });
}

for (const path of ['/editor', '/export', '/interview', '/autopilot', '/match', '/assistant', '/pricing', '/']) {
  for (const user of ['free', 'legacy', 'unpaid', 'admin']) {
    if (path === '/pricing' || path === '/') { if (user !== 'free') continue; }
    test(`${path} as ${user}: no paid-plan copy, no billing request`, { skip }, async t => {
      const { page, calls } = await open(t, path, { user: path === '/pricing' || path === '/' ? null : user });
      const text = await visibleText(page);
      assert.doesNotMatch(text, PAID_COPY);
      if (path === '/pricing') assert.doesNotMatch(text.replace(/\$0\b/g, ''), /\$\d/, 'no price other than $0');
      assert.deepEqual(calls.filter(c => BILLING_PATH.test(c.split(' ')[1])), [], 'no billing endpoint called');
      assert.equal(await page.locator('#upgrade-modal-bd').count(), 0);
    });
  }
}

test('plan.js legacy shims never gate, and the account menu keeps both names', { skip }, async t => {
  const { page } = await open(t, '/export', { user: 'legacy' });
  const r = await page.evaluate(() => {
    const before = document.body.children.length;
    showUpgradeModal('ai', 'tailor');
    return { isPaid: isPaid(), isFree: isFree(), canUseAi: canUseAi('tailor'), downloadsLeft: downloadsLeft(), consume: typeof consumeFreeAiUse, alias: openBillingPortal === openAccountMenu,
      gone: [typeof startCheckout, typeof syncWithStripe, typeof closeUpgradeModal, typeof _openStripePortal], added: document.body.children.length - before };
  });
  assert.deepEqual(r, { isPaid: true, isFree: false, canUseAi: true, downloadsLeft: Infinity, consume: 'function', alias: true, gone: ['undefined', 'undefined', 'undefined', 'undefined'], added: 0 });
  await page.evaluate(() => openAccountMenu());
  const menu = page.locator('#account-menu-bd');
  await menu.waitFor();
  assert.match(await menu.innerText(), /Everything free/);
  assert.doesNotMatch(await menu.innerText(), PAID_COPY);
});

test('editor AI: a 402 from an older backend shows a neutral error, a _trial field shows no upsell', { skip }, async t => {
  const { page, calls } = await open(t, '/editor', { user: 'unpaid', api: (p) => {
    if (p === '/ai/tailor') return { status: 402, json: { error: 'Upgrade to Premium to use this AI feature.' } };
    if (p === '/ai/analyze') return { json: { score: 80, _trial: { feature: 'analyze', used: 2, limit: 2, remaining: 0 } } };
    return null;
  } });
  const r = await page.evaluate(async () => {
    let tailor; try { await ai('tailor', { resume: {} }); tailor = 'resolved'; } catch (e) { tailor = e.message; }
    const analyze = await ai('analyze', { resume: {} });
    await new Promise(res => setTimeout(res, 1600));
    return { tailor, analyze: analyze.score, modal: !!document.getElementById('upgrade-modal-bd') };
  });
  assert.equal(r.tailor, 'This AI feature is temporarily unavailable. Please try again in a moment.');
  assert.equal(r.analyze, 80);
  assert.equal(r.modal, false);
  assert.doesNotMatch(await visibleText(page), PAID_COPY);
  assert.ok(calls.includes('POST /ai/tailor') && calls.includes('POST /ai/analyze'), 'AI calls went to the synthetic worker');
});

test('narrow width: success page fits and the editor link is a usable target', { skip }, async t => {
  const { page } = await open(t, '/success?plan=premium&session_id=cs_test_synthetic', { viewport: { width: 390, height: 844 }, wait: 600 });
  const r = await page.evaluate(() => { const a = document.querySelector('main a[href="editor"]').getBoundingClientRect(); return { overflow: document.documentElement.scrollWidth - innerWidth, h: Math.round(a.height), inView: a.bottom <= innerHeight }; });
  assert.equal(r.overflow, 0);
  assert.ok(r.h >= 44, `editor link is ${r.h}px tall`);
  assert.ok(r.inView);
});
