// job-search.html in a real browser, served locally. Non-127.0.0.1 requests are aborted;
// the API worker gets synthetic responses; service workers are blocked.
// Run: node --test tests/job-search-page.test.mjs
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
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
let server, BASE, browser;

before(async () => {
  if (skip) return;
  server = http.createServer(async (req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.split('/').some(s => s.startsWith('.'))) return res.writeHead(404).end();
    let f = normalize(join(ROOT, p));
    if (!f.startsWith(ROOT + sep)) return res.writeHead(403).end();
    let s = await stat(f).catch(() => null);
    if (!s && !extname(f)) { f += '.html'; s = await stat(f).catch(() => null); }
    if (!s || s.isDirectory()) return res.writeHead(404).end();
    res.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(await readFile(f));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  BASE = 'http://127.0.0.1:' + server.address().port;
  const pw = await import(pathToFileURL(join(ROOT, 'node_modules/playwright/index.mjs')).href);
  browser = await pw.chromium.launch({ executablePath: exe });
});
after(async () => { await browser?.close(); await new Promise(r => server ? server.close(r) : r()); });

const DAY = 864e5;
const iso = d => new Date(Date.now() - d * DAY).toISOString();
const DATA = { source: 'adzuna', country: 'US', total: 2, page: 1, pages: 1, filters: { days: 'provider' }, filtered_out: 0, results: [
  { title: 'Data Analyst', company: 'Example Health', location: 'St. Louis, MO', description: 'Build dashboards in SQL and Tableau for the finance team and automate reports with Python.', url: 'https://jobs.example.test/1', salary_min: 68000, salary_max: 82000, currency: 'USD', salary_source: 'listed', created: iso(2), source: 'adzuna' },
  { title: 'Senior Analyst', company: '', location: 'St. Louis, MO', description: 'Urgently hiring an analyst for weekly reporting across the operations group.', url: 'https://jobs.example.test/2', salary_min: 74500, salary_max: 74500, currency: 'USD', salary_source: 'estimated', created: '2025-01-15T10:00:00Z', source: 'adzuna' },
] };

async function open(t, { token = false, viewport = { width: 1280, height: 900 }, path = '/job-search?q=analyst&location=St+Louis', data = DATA } = {}) {
  const ctx = await browser.newContext({ viewport, serviceWorkers: 'block' });
  const api = [];
  await ctx.route('**/*', async r => {
    const u = new URL(r.request().url());
    if (u.hostname === '127.0.0.1') return r.continue();
    if (u.hostname.endsWith('.workers.dev')) {
      api.push({ method: r.request().method(), path: u.pathname, params: Object.fromEntries(u.searchParams), body: r.request().postData() });
      const body = u.pathname === '/job-search' ? data : u.pathname === '/jobs' && r.request().method() === 'GET' ? { jobs: null, updatedAt: 0 } : { ok: true };
      return r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
    }
    return r.abort();
  });
  await ctx.addInitScript(([tok]) => {
    if (sessionStorage.getItem('__seeded')) return;
    sessionStorage.setItem('__seeded', '1');
    localStorage.setItem('hf_resume', JSON.stringify({ summary: 'Analyst with SQL, Python and Tableau.', experience: [{ title: 'Analyst', company: 'Co', description: 'Built Tableau dashboards with SQL and Python for finance.' }] }));
    if (tok) localStorage.setItem('hf_token', 'synthetic-test-token');
  }, [token]);
  const page = await ctx.newPage(); const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(BASE + path, { waitUntil: 'load' });
  t.after(async () => { await ctx.close(); assert.deepEqual(errors, [], 'no page errors'); });
  return { page, api };
}

test('results show posted date, source, pay provenance and grounded notes', { skip }, async t => {
  const { page, api } = await open(t);
  await page.waitForSelector('.js-card');
  const s = api.find(a => a.path === '/job-search').params;
  assert.equal(s.days, '30', 'default asks for the last 30 days');
  assert.equal(s.sort, 'relevance');
  const cards = await page.$$eval('.js-card', els => els.map(e => e.innerText));
  assert.match(cards[0], /Posted 2 days ago/);
  assert.match(cards[0], /via Adzuna/);
  assert.match(cards[0], /\$68,000 - \$82,000/);
  assert.match(cards[0], /Listed pay/);
  assert.match(cards[1], /~\$74,500/);
  assert.match(cards[1], /Estimated by Adzuna/);
  assert.doesNotMatch(cards[1], /Listed pay/);
  assert.match(cards[1], /Posted Jan 15, 2025/);
  assert.match(cards[1], /it may already be filled or closed/);
  assert.match(cards[1], /No company name listed/);
  assert.match(cards[1], /Snippet mentions: Urgently hiring/);
  assert.match(cards[0], /Rough keyword overlap with your resume: \d+ of \d+ terms in this snippet/);
  assert.match(await page.textContent('.js-region'), /Results from Adzuna/);
});

test('anonymous: save needs an account, disclosed before any click; nothing is written', { skip }, async t => {
  const { page, api } = await open(t);
  await page.waitForSelector('.js-card');
  assert.match(await page.textContent('.js-hint'), /Saving jobs to your tracker needs a free account/);
  const hrefs = await page.$$eval('a.js-save', els => els.map(e => [e.textContent, e.getAttribute('href')]));
  assert.equal(hrefs.length, 2);
  assert.match(hrefs[0][0], /^Sign in to save/);
  assert.equal(hrefs[0][1], '/login?mode=signup');
  assert.equal(await page.$('button.js-save'), null);
  assert.equal(await page.evaluate(() => localStorage.getItem('hf_jobs')), null);
  assert.ok(!api.some(a => a.path === '/jobs'), 'no tracker sync calls when signed out');
});

test('signed in: Save to tracker stores the listing with link, date and source, then syncs', { skip }, async t => {
  const { page, api } = await open(t, { token: true });
  await page.waitForSelector('button.js-save');
  await page.click('button.js-save[data-i="0"]');
  await page.waitForFunction(() => document.querySelector('button.js-save[data-i="0"]').disabled);
  const jobs = await page.evaluate(() => JSON.parse(localStorage.getItem('hf_jobs')));
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].title, 'Data Analyst');
  assert.equal(jobs[0].status, 'Saved');
  assert.equal(jobs[0].url, 'https://jobs.example.test/1');
  assert.equal(jobs[0].source, 'adzuna');
  assert.ok(jobs[0].postedAt);
  assert.match(jobs[0].notes, /^Link: https:\/\/jobs\.example\.test\/1/);
  await page.waitForFunction(() => document.getElementById('js-live').textContent.includes('Saved'));
  const get = api.findIndex(a => a.path === '/jobs' && a.method === 'GET');
  const post = api.findIndex(a => a.path === '/jobs' && a.method === 'POST');
  assert.ok(get >= 0 && post > get, 'pulled the cloud tracker before pushing');
  assert.equal(JSON.parse(api[post].body).jobs[0].url, 'https://jobs.example.test/1');
  await page.click('button.js-save[data-i="0"]', { force: true });
  assert.equal((await page.evaluate(() => JSON.parse(localStorage.getItem('hf_jobs')))).length, 1, 'no duplicate save');
  await page.reload();
  await page.waitForSelector('button.js-save');
  assert.equal(await page.$eval('button.js-save[data-i="0"]', b => b.disabled), true, 'already-saved listing shows as saved');
});

test('filters: changes re-run the search with provider params; distance needs a location; notes explain local filters', { skip }, async t => {
  const local = { ...DATA, source: 'jsearch', filters: { days: 'local', distance: 'unsupported', remote: 'local' }, filtered_out: 3 };
  const { page, api } = await open(t, { path: '/job-search', data: local });
  assert.equal(await page.$eval('#f-distance', e => e.disabled), true);
  assert.equal(await page.isVisible('#f-distance-hint'), true);
  await page.fill('#q', 'engineer');
  await page.fill('#loc', 'Austin');
  assert.equal(await page.$eval('#f-distance', e => e.disabled), false);
  await page.click('#search-btn');
  await page.waitForSelector('.js-card');
  await page.selectOption('#f-days', '7');
  await page.selectOption('#f-distance', '40');
  await page.selectOption('#f-pay', '75000');
  await page.check('#f-remote');
  await page.selectOption('#f-sort', 'date');
  await page.waitForFunction(() => document.querySelector('.js-card'));
  await page.waitForTimeout(700);
  const searches = api.filter(a => a.path === '/job-search');
  assert.equal(searches.length, 2, 'five quick filter changes run one search (debounced)');
  const last = searches.pop().params;
  assert.deepEqual({ ...last }, { q: 'engineer', page: '1', days: '7', sort: 'date', location: 'Austin', distance: '40', salary_min: '75000', remote: '1' });
  const notes = await page.textContent('.js-notes');
  assert.match(notes, /Distance: JSearch does not support it/);
  assert.match(notes, /3 listings on this page were hidden/);
  assert.match(await page.textContent('.js-count'), /2 jobs on this page/);
  const labels = await page.$$eval('.js-filters select, .js-filters input', els => els.map(e => e.labels && e.labels[0] && e.labels[0].textContent.trim()));
  assert.ok(labels.every(Boolean), 'every filter control has a label');
});

test('mobile 375: no horizontal overflow, actions stay tappable', { skip }, async t => {
  const { page } = await open(t, { token: true, viewport: { width: 375, height: 812 } });
  await page.waitForSelector('.js-card');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  const h = await page.$$eval('.js-apply, .js-save, .js-filters select', els => els.map(e => e.getBoundingClientRect().height));
  assert.ok(h.every(v => v >= 32), 'controls at least 32px tall: ' + h.join(','));
});
