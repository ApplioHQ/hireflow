// Job Tracker (jobs.html) and dashboard rendering in a real browser, served locally.
// Isolation: non-127.0.0.1 requests are aborted (the API worker gets synthetic 200s so the
// page behaves as signed in), service workers are blocked, and every case seeds synthetic jobs.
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
const DAY = 864e5, NOW = Date.now();
const MULTI = 'Senior Frontend Engineer\n\nAbout the role:\n- Build accessible UI\n- Mentor two engineers';
const CRLF = 'Line one\r\nLine two\r\n\r\nLast paragraph';
const HTMLISH = '<img src=x onerror="window.__xss=1"><b>not bold</b> & "q"';
const LONG = 'https://careers.example.test/jobs/0123456789/senior-staff-principal-platform-reliability-engineer-remote?utm_source=synthetic';
const JOBS = [
  { id: 101, addedAt: NOW - DAY, statusAt: NOW - DAY, title: 'Frontend Engineer', company: 'Example Labs', location: 'Remote', status: 'Saved', notes: MULTI, jd: '' },
  { id: 102, addedAt: NOW - 2 * DAY, statusAt: NOW - 12 * DAY, title: 'Product Designer', company: 'Acme Test Co', location: 'Austin, TX', status: 'Applied', notes: CRLF, jd: '' },
  { id: 103, addedAt: NOW - 3 * DAY, statusAt: NOW, title: 'Data Analyst', company: 'Sample Health', location: '', status: 'Interviewing', notes: HTMLISH, jd: '' },
  { id: 104, addedAt: NOW - 4 * DAY, statusAt: NOW, title: 'Principal Distributed Systems and Developer Productivity Platform Engineer', company: 'Synthetic Interplanetary Logistics Holdings Ltd', location: 'New York, NY', status: 'Offer', notes: LONG, jd: '' },
  { id: 105, addedAt: NOW - 5 * DAY, statusAt: NOW, title: 'Teacher', company: 'Fixture Inc', location: 'Remote', status: 'Rejected', notes: '', jd: '' },
];

async function open(t, { viewport = DESKTOP, theme = 'dark', path = '/jobs.html', jobs = JOBS } = {}) {
  const ctx = await browser.newContext({ viewport, serviceWorkers: 'block' });
  await ctx.route('**/*', r => {
    const u = new URL(r.request().url());
    if (u.hostname === '127.0.0.1') return r.continue();
    if (u.hostname.endsWith('.workers.dev')) { apiCalls.push(r.request().method() + ' ' + u.pathname); return r.fulfill({ status: 200, contentType: 'application/json', body: u.pathname === '/jobs' && r.request().method() === 'GET' ? '{"jobs":[],"updatedAt":0}' : '{}' }); }
    blocked.add(u.origin); return r.abort();
  });
  const seeded = JSON.stringify(jobs);
  await ctx.addInitScript(([s, th]) => {
    if (sessionStorage.getItem('__seeded')) return;
    localStorage.setItem('hf_token', 'synthetic-test-token'); localStorage.setItem('hf_email', 'tester@example.test');
    localStorage.setItem('hf_theme', th); localStorage.setItem('hf_jobs', s); localStorage.setItem('hf_jobs_ts', String(Date.now()));
    localStorage.setItem('hf_whatsnew_seen', '2026-10c'); ['hf_welcome', 'hf_onboarded', 'hf_walkthrough_done'].forEach(k => localStorage.setItem(k, '1'));
    sessionStorage.setItem('__seeded', '1');
  }, [seeded, theme]);
  const page = await ctx.newPage(); const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(BASE + path, { waitUntil: 'load' });
  await page.waitForTimeout(500);
  t.after(async () => { await ctx.close(); assert.deepEqual(errors, [], 'no page errors'); });
  return { page, seeded };
}

// Contrast of an element's text against the first opaque ancestor background, colours resolved by canvas
// (computed colours may be color(srgb ...) or oklch(...)).
const READ = () => {
  const cv = document.createElement('canvas'); cv.width = cv.height = 1; const cx = cv.getContext('2d', { willReadFrequently: true });
  const rgba = c => { cx.clearRect(0, 0, 1, 1); cx.fillStyle = '#000'; cx.fillStyle = c; cx.fillRect(0, 0, 1, 1); const d = cx.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
  const lum = ([r, g, b]) => { const f = v => (v /= 255) <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; return .2126 * f(r) + .7152 * f(g) + .0722 * f(b); };
  window.__readable = el => {
    let bg = null; for (let e = el; e && !bg; e = e.parentElement) { const v = rgba(getComputedStyle(e).backgroundColor); if (v[3] > .5) bg = v; }
    bg = bg || [255, 255, 255, 1];
    const cs = getComputedStyle(el), fg = rgba(cs.color), mix = fg.slice(0, 3).map((v, i) => v * fg[3] + bg[i] * (1 - fg[3]));
    const a = lum(mix), b = lum(bg), r = el.getBoundingClientRect();
    return { contrast: +((Math.max(a, b) + .05) / (Math.min(a, b) + .05)).toFixed(2), fontSize: parseFloat(cs.fontSize), height: Math.round(r.height), right: r.right };
  };
};

test('multiline notes keep their line breaks (LF, CRLF, blank lines) without changing stored data', { skip }, async t => {
  const { page, seeded } = await open(t);
  const r = await page.evaluate(() => [...document.querySelectorAll('.jt-card')].slice(0, 2).map(c => {
    const p = c.querySelector('.jt-notes'), range = document.createRange(); range.selectNodeContents(p);
    const tops = new Set([...range.getClientRects()].map(x => Math.round(x.top)));
    return { ws: getComputedStyle(p).whiteSpace, text: p.textContent, lines: tops.size, children: p.children.length };
  }));
  assert.equal(r[0].ws, 'pre-line');
  assert.equal(r[0].text, 'Senior Frontend Engineer\n\nAbout the role:\n- Build accessible UI\n- Mentor two engineers');
  assert.ok(r[0].lines >= 4, `LF notes render on separate lines (got ${r[0].lines})`);
  assert.equal(r[1].text, 'Line one\nLine two\n\nLast paragraph', 'CRLF normalized for display only');
  assert.ok(r[1].lines >= 3, `CRLF notes render on separate lines (got ${r[1].lines})`);
  assert.equal(r[0].children + r[1].children, 0);
  assert.equal(await page.evaluate(() => localStorage.getItem('hf_jobs')), seeded, 'rendering does not rewrite stored jobs');
  // A status change saves the job but must keep the original notes (with \r\n) byte for byte.
  await page.selectOption('.jt-card:nth-child(2) .jt-status', 'Offer');
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('hf_jobs')).find(j => j.id === 102));
  assert.equal(stored.notes, CRLF);
  assert.equal(stored.status, 'Offer');
});

test('HTML-like notes render as text, never markup', { skip }, async t => {
  const { page } = await open(t);
  const r = await page.evaluate(() => { const p = document.querySelectorAll('.jt-card')[2].querySelector('.jt-notes'); return { text: p.textContent, imgs: p.querySelectorAll('img,b').length, xss: window.__xss || 0 }; });
  assert.equal(r.text, '<img src=x onerror="window.__xss=1"><b>not bold</b> & "q"');
  assert.equal(r.imgs, 0); assert.equal(r.xss, 0);
});

for (const theme of ['dark', 'light']) for (const [vn, viewport] of [['desktop', DESKTOP], ['mobile', MOBILE]]) {
  test(`tracker metadata, badges, status control and follow-up are legible (${theme}, ${vn})`, { skip }, async t => {
    const { page } = await open(t, { theme, viewport });
    await page.evaluate(READ);
    const r = await page.evaluate(() => {
      const cards = [...document.querySelectorAll('.jt-card')], q = s => document.querySelector(s);
      return {
        meta: __readable(q('.jt-meta')), notes: __readable(q('.jt-notes')), statLabel: __readable(q('.jt-stat-label')),
        badges: cards.map(c => __readable(c.querySelector('.jt-badge'))), statNums: [...document.querySelectorAll('.jt-stat-num')].map(__readable),
        selects: cards.map(c => ({ ...__readable(c.querySelector('.jt-status')), label: c.querySelector('.jt-status').getAttribute('aria-label') })),
        due: __readable(q('.jt-due')), followText: __readable(q('.jt-followup span')), followBtn: __readable(q('.jt-followup-btn')),
        overflowX: document.documentElement.scrollWidth - innerWidth,
        actionsInside: cards.every(c => [...c.querySelectorAll('.jt-actions .btn')].every(b => b.getBoundingClientRect().right <= c.getBoundingClientRect().right + 0.5)),
      };
    });
    for (const [k, v] of Object.entries({ meta: r.meta, notes: r.notes, statLabel: r.statLabel, due: r.due, followText: r.followText, followBtn: r.followBtn })) {
      assert.ok(v.contrast >= 4.5, `${k} contrast ${v.contrast}`); assert.ok(v.fontSize >= 12, `${k} font ${v.fontSize}`);
    }
    assert.ok(r.meta.fontSize >= 13 && r.notes.fontSize >= 14);
    r.badges.forEach((b, i) => { assert.ok(b.contrast >= 4.5, `badge ${i} contrast ${b.contrast}`); assert.ok(b.fontSize >= 12); });
    r.statNums.forEach((s, i) => assert.ok(s.contrast >= 3, `stat number ${i} contrast ${s.contrast} (24px bold)`));
    r.selects.forEach((s, i) => { assert.ok(s.fontSize >= 13 && s.height >= 32, `status select ${i} ${s.fontSize}px/${s.height}px`); assert.match(s.label, /^Status for .+ at .+/); });
    assert.ok(r.followBtn.height >= 32);
    assert.equal(r.overflowX, 0, 'no horizontal page scroll');
    assert.ok(r.actionsInside, 'card actions stay inside their card');
  });
}

test('follow-up dialog is a labelled modal: 44px close, Escape closes and focus returns', { skip }, async t => {
  const { page } = await open(t, { viewport: MOBILE });
  await page.focus('.jt-followup-btn'); await page.keyboard.press('Enter');
  const r = await page.evaluate(() => { const d = document.querySelector('#mail-dialog-bd [role="dialog"]'), x = document.getElementById('md-x').getBoundingClientRect();
    return { modal: d && d.getAttribute('aria-modal'), name: d && document.getElementById(d.getAttribute('aria-labelledby')).textContent, close: document.getElementById('md-x').getAttribute('aria-label'), w: x.width, h: x.height, focus: document.activeElement.id }; });
  assert.equal(r.modal, 'true'); assert.match(r.name, /Follow-up email/); assert.equal(r.close, 'Close');
  assert.ok(r.w >= 44 && r.h >= 44, `close target ${r.w}x${r.h}`); assert.equal(r.focus, 'md-subj');
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => !!document.getElementById('mail-dialog-bd')), false);
  assert.equal(await page.evaluate(() => document.activeElement.classList.contains('jt-followup-btn')), true);
});

test('filters expose pressed state; search has an accessible name', { skip }, async t => {
  const { page } = await open(t);
  await page.click('[data-filter="Offer"]');
  const r = await page.evaluate(() => ({ pills: [...document.querySelectorAll('[data-filter]')].map(b => b.dataset.filter + '=' + b.getAttribute('aria-pressed')), stat: [...document.querySelectorAll('.jt-stat')].map(b => b.getAttribute('aria-pressed')), search: document.getElementById('jt-search').getAttribute('aria-label'), cards: document.querySelectorAll('.jt-card').length }));
  assert.deepEqual(r.pills, ['all=false', 'Saved=false', 'Applied=false', 'Interviewing=false', 'Offer=true', 'Rejected=false']);
  assert.deepEqual(r.stat, ['false', 'false', 'false', 'true', 'false']);
  assert.equal(r.search, 'Search jobs'); assert.equal(r.cards, 1);
});

for (const theme of ['dark', 'light']) {
  test(`dashboard pipeline numbers and nudge links are legible (${theme})`, { skip }, async t => {
    const { page } = await open(t, { theme, path: '/dashboard.html' });
    await page.evaluate(READ);
    const r = await page.evaluate(() => ({ nums: [...document.querySelectorAll('.pipe-num')].map(__readable), labels: [...document.querySelectorAll('.pipe-label')].map(__readable), ctas: [...document.querySelectorAll('.nudge-cta')].map(e => ({ t: e.textContent, ...__readable(e) })) }));
    assert.ok(r.nums.length >= 5 && r.ctas.length >= 1);
    r.nums.forEach((n, i) => assert.ok(n.contrast >= 3, `pipe number ${i} contrast ${n.contrast}`));
    r.labels.forEach((l, i) => assert.ok(l.contrast >= 4.5 && l.fontSize >= 12, `pipe label ${i} ${l.contrast} ${l.fontSize}px`));
    r.ctas.forEach(c => assert.ok(c.contrast >= 4.5, `nudge "${c.t}" contrast ${c.contrast}`));
  });
}

test('empty tracker shows the empty state and no cards', { skip }, async t => {
  const { page } = await open(t, { jobs: [] });
  const r = await page.evaluate(() => ({ empty: getComputedStyle(document.getElementById('empty')).display, cards: document.querySelectorAll('.jt-card').length, count: document.getElementById('job-count').textContent }));
  assert.notEqual(r.empty, 'none'); assert.equal(r.cards, 0); assert.equal(r.count, '0 jobs tracked');
});
