// Engagement view: bento layout at 1440/390/320, daily table sorting and sticky header,
// and the honest states of the exports, feature and template tiles, in a real Chromium.
// API calls are routed into the real worker (Node, synthetic KV). Nothing leaves the machine.
// Run: node --test tests/admin-engagement.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir, tmpdir } from 'node:os';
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
const skip = exe ? false : 'no local Chromium; set PDF_CHROMIUM';
const API = 'https://hireflow-api.pritamavuthu7.workers.dev';
const SECRET = 'test-secret-not-real';
const FAKE_NOW = Date.parse('2027-01-20T20:00:00Z');
const DAY = 86400000;
const realNow = Date.now;

function memKV(seed = {}) {
  const m = new Map(Object.entries(seed).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
  return {
    m,
    async get(k, type) {
      if (Array.isArray(k)) return new Map(k.map(x => [x, m.has(x) ? m.get(x) : null]));
      const v = m.has(k) ? m.get(k) : null; if (v == null) return null; return type === 'json' ? JSON.parse(v) : v;
    },
    async put(k, v) { m.set(k, typeof v === 'string' ? v : JSON.stringify(v)); },
    async delete(k) { m.delete(k); },
    async list({ prefix = '', limit = 1000, cursor } = {}) {
      const all = [...m.keys()].filter(k => k.startsWith(prefix)).sort();
      const s = cursor ? Number(cursor) : 0, done = s + limit >= all.length;
      return { keys: all.slice(s, s + limit).map(name => ({ name })), list_complete: done, cursor: done ? undefined : String(s + limit) };
    },
  };
}
async function sign(payload) {
  const enc = new TextEncoder();
  const b64 = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const body = b64(enc.encode(JSON.stringify(payload)));
  const key = await crypto.subtle.importKey('raw', enc.encode(SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return body + '.' + b64(await crypto.subtle.sign('HMAC', key, enc.encode(body)));
}

// 40 users over 30 days with AI and feature use, daily counters, all-time counters and template picks.
function engSeed() {
  const s = { 'user:admin@example.test': { email: 'admin@example.test', createdAt: FAKE_NOW - 200 * DAY } };
  const feats = ['tailor', 'ats', 'cover-letter', 'skills'];
  for (let i = 0; i < 40; i++) {
    const e = `u${i}@example.test`, created = FAKE_NOW - (i % 30) * DAY - 3600000;
    const days = []; for (let d = 0; d < i % 5; d++) days.push(new Date(created + d * DAY).toISOString().slice(0, 10));
    const u = { email: e, createdAt: created, lastSeen: FAKE_NOW - (i % 9) * DAY, days, activeDayCount: days.length };
    if (i % 3) { u.aiUsed = true; u.aiUseCount = 1 + (i % 4); u.aiFeatures = {}; for (let k = 0; k <= i % feats.length; k++) u.aiFeatures[feats[k]] = 1; }
    if (i % 4 !== 3) { u.features = { download_pdf: 1 + (i % 2), template_select: 1, job_tracker_open: i % 2 }; u.firstExportAt = created + 7200000; }
    s['user:' + e] = u;
  }
  for (let d = 0; d < 32; d++) {
    const k = new Date(FAKE_NOW - d * DAY).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
    s['stats:pv:' + k] = String(200 + ((d * 53) % 120)); s['stats:uv:' + k] = String(60 + ((d * 31) % 50));
    s['stats:ai:' + k] = String(20 + ((d * 17) % 40));
    s['stats:feature:download_pdf:' + k] = String(5 + (d % 9)); s['stats:feature:export_print:' + k] = String(d % 4); s['stats:feature:export_gdoc:' + k] = String(d % 3);
  }
  s['stats:ai:total'] = '640';
  for (const [f, n] of Object.entries({ tailor: 300, ats: 200, 'cover-letter': 90, skills: 50 })) s['stats:ai:action:' + f] = String(n);
  for (const [f, n] of Object.entries({ download_pdf: 400, export_print: 40, export_gdoc: 30, template_select: 500, job_tracker_open: 70 })) s['stats:feature:' + f] = String(n);
  for (const [t, n] of Object.entries({ harvard: 120, modern: 90, clean: 60, executive: 40 })) s['stats:feature:template_select:' + t] = String(n);
  return s;
}

async function openAdmin(t, seed, opts = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'applio-engagement-'));
  writeFileSync(join(dir, 'w.mjs'), readFileSync(join(ROOT, 'worker', 'worker.js'), 'utf8'));
  const worker = (await import(pathToFileURL(join(dir, 'w.mjs')).href)).default;
  Date.now = () => FAKE_NOW; t.after(() => { Date.now = realNow; });
  const env = { JWT_SECRET: SECRET, ALLOWED_ORIGIN: '*', HIREFLOW_KV: memKV(seed) };
  const token = await sign({ email: 'admin@example.test', role: 'admin', exp: Math.floor(FAKE_NOW / 1000) + 3600 });
  const { chromium } = await import(pathToFileURL(join(ROOT, 'node_modules/playwright/index.mjs')).href);
  const browser = await chromium.launch({ executablePath: exe });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: opts.viewport || { width: 1440, height: 900 }, timezoneId: 'America/New_York', reducedMotion: opts.motion || 'reduce' });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.route('**/*', async (route) => {
    const req = route.request(), url = req.url();
    if (url.startsWith(API)) {
      const res = await worker.fetch(new Request(url, { method: req.method(), headers: req.headers(), body: ['GET', 'HEAD'].includes(req.method()) ? undefined : req.postData() }), env);
      return route.fulfill({ status: res.status, headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' }, body: await res.text() });
    }
    if (url.startsWith('file:')) return route.continue();
    return route.fulfill({ status: 204, body: '' });
  });
  await page.addInitScript(tk => { localStorage.setItem('hf_token', tk); }, token);
  await page.goto(pathToFileURL(join(ROOT, 'admin.html')).href + '#' + (opts.hash || 'engagement'));
  await page.waitForSelector('#daily-tbody tr:nth-child(20)', { timeout: 20000 });
  await page.waitForSelector('#ai-bars .use-row');
  return { page, errors };
}

test('layout at 1440, 390 and 320: bento tiles contained, no page overflow, readable text, 40px touch targets on phones', { skip }, async (t) => {
  for (const w of [1440, 390, 320]) {
    const { page, errors } = await openAdmin(t, engSeed(), { viewport: { width: w, height: 900 } });
    await page.waitForTimeout(300);
    const m = await page.evaluate(() => {
      const R = (e) => e.getBoundingClientRect();
      const view = document.getElementById('engagement'), bento = view.querySelector('.eng-bento'), b = R(bento);
      const tiles = [...bento.children].filter(e => !e.classList.contains('eng-sub')).map(e => ({ id: e.id || e.className, ...JSON.parse(JSON.stringify(R(e))), sw: e.scrollWidth, cw: e.clientWidth }));
      const cards = [...document.querySelectorAll('#retention-grid .mini-stat')].map(c => ({ id: c.id, w: R(c).width, l: R(c).left, r: R(c).right, t: R(c).top, b: R(c).bottom, clipX: c.scrollWidth - c.clientWidth, clipY: c.scrollHeight - c.clientHeight }));
      const overlap = (xs) => xs.some((a, i) => xs.some((c, j) => i < j && a.left < c.right - 1 && c.left < a.right - 1 && a.top < c.bottom - 1 && c.top < a.bottom - 1));
      const small = [...view.querySelectorAll('*')].filter(e => e.offsetParent && !e.closest('svg') && [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim()) && parseFloat(getComputedStyle(e).fontSize) < 12).map(e => e.tagName + ':' + e.textContent.trim().slice(0, 20));
      const targets = [...view.querySelectorAll('a[href], button, summary')].filter(e => e.offsetParent).map(e => ({ t: e.textContent.trim().slice(0, 24), h: R(e).height }));
      return { pageX: document.documentElement.scrollWidth - document.documentElement.clientWidth, b: { l: b.left, r: b.right },
        tiles, tilesOverlap: overlap(tiles), cards, cardsOverlap: overlap(cards.map(c => ({ left: c.l, right: c.r, top: c.t, bottom: c.b }))),
        cols: getComputedStyle(document.getElementById('retention-grid')).gridTemplateColumns.split(' ').length,
        ai: R(document.querySelector('.eng-ai')), ft: R(document.querySelector('.eng-ft')), daily: R(document.getElementById('daily')), small, targets };
    });
    const tag = w + 'px';
    assert.ok(m.pageX <= 0, tag + ': no horizontal page overflow (' + m.pageX + ')');
    assert.equal(m.tilesOverlap, false, tag + ': tiles do not overlap');
    for (const x of m.tiles) {
      assert.ok(x.left >= m.b.l - 1 && x.right <= m.b.r + 1, tag + ': tile inside the bento ' + x.id);
      assert.ok(x.sw <= x.cw + 1, tag + ': tile content not wider than the tile ' + x.id);
    }
    assert.equal(m.cardsOverlap, false, tag + ': KPI tiles do not overlap');
    for (const c of m.cards) assert.ok(c.clipX <= 1 && c.clipY <= 1, tag + ': KPI tile not clipped ' + c.id);
    assert.deepEqual(m.small, [], tag + ': no text under 12px outside charts');
    if (w === 1440) {
      assert.equal(m.cols, 4, tag + ': four KPI tiles in one row');
      const ret = m.cards.find(c => c.id === 'return-card'), wau = m.cards.find(c => c.id === 'wau-card');
      assert.ok(ret.w > wau.w * 1.6, tag + ': return tile has the wide column');
      assert.ok(Math.abs(m.ai.top - m.ft.top) < 1 && m.ft.left > m.ai.right, tag + ': AI and other features side by side');
      assert.ok(Math.abs(m.daily.width - (m.b.r - m.b.l)) < 2, tag + ': daily table spans the full width');
    } else {
      assert.equal(m.cols, 1, tag + ': KPI tiles stack');
      assert.ok(m.ft.top >= m.ai.bottom, tag + ': feature tiles stack');
      for (const x of m.targets) assert.ok(x.h >= 40, tag + ': touch target >= 40px: ' + JSON.stringify(x));
    }
    assert.deepEqual(errors, []);
    await page.close();
  }
});

test('daily table: sortable by keyboard and pointer, header sticks under the nav, fits without sideways scroll at 1440 and 390', { skip }, async (t) => {
  for (const w of [1440, 390]) {
    const { page, errors } = await openAdmin(t, engSeed(), { viewport: { width: w, height: 900 } });
    const col = (i) => page.$$eval('#daily-tbody tr', (trs, i) => trs.map(tr => tr.cells[i].textContent.trim()), i);
    const sortOf = () => page.$$eval('#daily-table thead th', ths => ths.map(th => th.getAttribute('aria-sort')));
    const days0 = await col(0);
    const expected = await page.evaluate(() => LAST_ANALYTICS.dailyBreakdown.slice(-30).map(r => r.day.slice(5)).reverse());
    assert.equal(days0.length, 30, w + ': 30 rows for the 30-day period');
    assert.deepEqual(days0, expected, w + ': newest first by default');
    assert.equal((await sortOf())[0], 'descending');
    // Pointer: New users, descending then ascending.
    await page.click('#daily-table thead th:nth-child(2) .sort-btn');
    let s = (await col(1)).map(Number);
    assert.deepEqual(s, [...s].sort((a, b) => b - a), w + ': new users descending');
    assert.deepEqual(await sortOf(), [null, 'descending', null, null, null]);
    await page.click('#daily-table thead th:nth-child(2) .sort-btn');
    s = (await col(1)).map(Number);
    assert.deepEqual(s, [...s].sort((a, b) => a - b), w + ': new users ascending');
    assert.equal((await sortOf())[1], 'ascending');
    // Keyboard: Visitors via Enter.
    await page.focus('#daily-table thead th:nth-child(3) .sort-btn');
    await page.keyboard.press('Enter');
    s = (await col(2)).map(x => Number(x.replace(/,/g, '')));
    assert.deepEqual(s, [...s].sort((a, b) => b - a), w + ': visitors descending by keyboard');
    assert.notEqual(await page.$eval('#daily-table thead th:nth-child(3) .sort-btn', b => getComputedStyle(b).outlineStyle), 'none', w + ': visible focus');
    // Back to date order.
    await page.click('#daily-table thead th:nth-child(1) .sort-btn');
    assert.deepEqual(await col(0), days0);
    // Sticky header and fit.
    const m = await page.evaluate(() => {
      const box = document.getElementById('daily-table').closest('.table-scroll');
      const navH = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--nav-h')) || 0;
      const out = { navH, xOverflow: box.hasAttribute('data-x-overflow'), nested: box.scrollHeight > box.clientHeight + 1, pageX: document.documentElement.scrollWidth - innerWidth };
      window.scrollTo(0, scrollY + box.getBoundingClientRect().top + 300);
      const th = document.querySelector('#daily-table thead th').getBoundingClientRect();
      const hit = document.elementFromPoint(th.left + 8, th.top + th.height / 2);
      out.thTop = th.top; out.thVisible = !!hit && !!hit.closest('#daily-table thead');
      out.noteOutside = !box.contains(document.getElementById('daily-note'));
      out.period = document.querySelector('#daily a[href="#period"]') && document.querySelector('#daily a[href="#period"]').textContent;
      return out;
    });
    const tag = w + 'px';
    assert.ok(m.pageX <= 0, tag + ' no page overflow');
    assert.equal(m.xOverflow, false, tag + ' daily table fits its width');
    assert.equal(m.nested, false, tag + ' no nested vertical scroll');
    assert.ok(Math.abs(m.thTop - m.navH) <= 2, tag + ' header sticks under the nav: ' + m.thTop + ' vs ' + m.navH);
    assert.equal(m.thVisible, true, tag + ' header not covered');
    assert.equal(m.noteOutside, true, tag + ' caveat outside the scroll region');
    assert.equal(m.period, 'Change period', tag + ' period control link kept');
    assert.deepEqual(errors, []);
    await page.close();
  }
});

test('old section links #daily and #content open the Engagement view at their tile', { skip }, async (t) => {
  for (const hash of ['daily', 'content']) {
    const { page, errors } = await openAdmin(t, engSeed(), { hash });
    // The router re-applies a deep link while content loads in; wait for it to settle.
    await page.waitForFunction((id) => { const r = document.getElementById(id).getBoundingClientRect(); return r.top >= -1 && r.top < innerHeight; }, hash, { timeout: 8000 }).catch(() => {});
    const r = await page.evaluate((id) => ({ hidden: document.getElementById('engagement').hidden, active: document.querySelector('#admin-nav a.active').hash,
      top: document.getElementById(id).getBoundingClientRect().top, vh: innerHeight }), hash);
    assert.equal(r.hidden, false, hash);
    assert.equal(r.active, '#engagement', hash);
    assert.ok(r.top >= -1 && r.top < r.vh, hash + ': tile in view (' + r.top + ')');
    assert.deepEqual(errors, []);
    await page.close();
  }
});

test('exports, feature bars and template picks: absent, invalid, legacy and missing denominators never render as zero', { skip }, async (t) => {
  const { page, errors } = await openAdmin(t, engSeed());
  // Real worker data: verified totals, a proportion bar and a user share.
  let ex = await page.$eval('#exports-grid', e => e.innerText.replace(/\s+/g, ' ').trim());
  assert.match(ex, /^470 export events \d+(\.\d)?% of accounts exported \(\d+ of 41, user records\)/);
  assert.match(ex, /PDF downloads 85% 400 events Google Docs 6% 30 events Print 9% 40 events/);
  assert.ok(await page.$('#exports-grid .exp-seg'));
  const run = (d) => page.evaluate((d) => {
    renderExports(d);
    const box = document.getElementById('exports-grid');
    return { text: box.innerText.replace(/\s+/g, ' ').trim(), seg: !!box.querySelector('.exp-seg'), pct: box.querySelectorAll('.exp-pct').length };
  }, d);
  const meta = (features) => ({ aiTotal: 'valid', aiActions: {}, features });
  // Every type absent: not recorded, no share of a missing denominator.
  let r = await run({ counterMeta: meta({}), featureUsage: {}, total: 0, exportedUsers: 0 });
  assert.match(r.text, /^not recorded 0 accounts exported; no account total, so no share is shown\./);
  assert.match(r.text, /PDF downloads not recorded Google Docs not recorded Print not recorded/);
  assert.doesNotMatch(r.text, /\b0%|0 events/);
  assert.equal(r.seg, false);
  // One invalid type: the sum is a lower bound and no proportions are drawn.
  r = await run({ counterMeta: meta({ download_pdf: 'valid', export_gdoc: 'invalid', export_print: 'valid' }), featureUsage: { download_pdf: 10, export_gdoc: -2, export_print: 3 }, total: 20, exportedUsers: 5 });
  assert.match(r.text, /^at least 13 export events 25% of accounts exported \(5 of 20, user records\)/);
  assert.match(r.text, /Google Docs invalid value/);
  assert.equal(r.seg, false); assert.equal(r.pct, 0);
  // Older worker (no counterMeta): positive values are unverified, zero is unknown; missing exportedUsers is unknown.
  r = await run({ featureUsage: { download_pdf: 7 }, total: 9 });
  assert.match(r.text, /^at least 7 export events, unverified Accounts that exported: unknown in this response\./);
  assert.match(r.text, /PDF downloads 7 events, unverified Google Docs unknown Print unknown/);
  assert.equal(r.seg, false);
  // Contradictory account counts.
  r = await run({ counterMeta: meta({ download_pdf: 'valid' }), featureUsage: { download_pdf: 2 }, total: 3, exportedUsers: 5 });
  assert.match(r.text, /inconsistent fields in the response/);
  assert.doesNotMatch(r.text, /\d+% of accounts/);

  // Feature bars: verified values get a scaled bar; invalid, absent and unverified get the dashed "no value" track; users always get a bar.
  const bars = await page.evaluate(() => {
    renderFeatureBars({ download_pdf: 8, export_gdoc: -1 }, { download_pdf: 4, export_gdoc: 2, export_print: 1 }, {},
      { counterMeta: { features: { download_pdf: 'valid', export_gdoc: 'invalid', export_print: 'absent' }, last7Features: [] }, featureUsage: { download_pdf: 8, export_gdoc: -1 } });
    const rows = [...document.querySelectorAll('#feature-bars .use-row')].map(r => ({ name: r.querySelector('.use-name').textContent, none: r.querySelector('.ub-a').classList.contains('ub-none'),
      a: r.querySelector('.ub-a i').style.width, u: r.querySelector('.ub-u i').style.width, val: r.querySelector('.use-val').textContent }));
    renderFeatureBars({ download_pdf: 5 }, { download_pdf: 1 }, {}, { featureUsage: { download_pdf: 5 } });
    const legacy = document.querySelector('#feature-bars .ub-a').classList.contains('ub-none');
    return { rows, legacy, legend: document.querySelector('#feature-bars .use-legend').getAttribute('aria-hidden') };
  });
  assert.deepEqual(bars.rows, [
    { name: 'PDF Download', none: false, a: '100%', u: '100%', val: '8events' },
    { name: 'Google Docs Export', none: true, a: '0%', u: '50%', val: 'invalid value' },
    { name: 'Print', none: true, a: '0%', u: '25%', val: 'not recorded' },
  ]);
  assert.equal(bars.legacy, true, 'unverified legacy value draws no proportion bar');
  assert.equal(bars.legend, 'true', 'legend describes decorative bars only');

  // Template picks: top 8 visible, the rest behind a keyboard-operable disclosure; empty stays distinct.
  const tp = await page.evaluate(() => {
    const many = {}; for (let i = 0; i < 11; i++) many['tpl' + i] = 50 - i;
    renderTemplateBars(many);
    const box = document.getElementById('template-bars');
    const out = { visible: box.querySelectorAll(':scope > .tpl-list > .tpl-row').length, more: box.querySelector('details.hbars-more > summary').textContent, hero: box.querySelector('.tpl-hero').textContent };
    renderTemplateBars({});
    out.empty = document.getElementById('template-empty').textContent;
    return out;
  });
  assert.equal(tp.visible, 8);
  assert.equal(tp.more, 'Show all 11 (3 more)');
  assert.match(tp.hero, /^495template picks \(selection events, not users\), all time, across 11 templates$/);
  assert.match(tp.empty, /either none happened or nothing was recording/);
  assert.deepEqual(errors, []);
});

test('reduced motion: tick gauges render settled, with no entrance animation', { skip }, async (t) => {
  const { page, errors } = await openAdmin(t, engSeed(), { motion: 'reduce' });
  const g = await page.$$eval('#retention-grid .tick-gauge line', ls => ls.map(l => [getComputedStyle(l).opacity, getComputedStyle(l).animationName]));
  assert.ok(g.length >= 28, 'gauges drawn');
  assert.ok(g.every(([o, a]) => o === '1' && a === 'none'), 'lines are visible immediately');
  assert.deepEqual(errors, []);
});
