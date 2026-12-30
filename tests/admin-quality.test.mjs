// Data quality view (bento) in a real Chromium: API calls are routed into the real worker
// (Node, synthetic in-memory KV); every other request is answered locally. Nothing leaves
// the machine. Run: node --test tests/admin-quality.test.mjs (needs a local Chromium).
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
const ny = (s) => Date.parse(s + '-05:00');
const U = (email, o) => ({ ['user:' + email + '@example.test']: { email: email + '@example.test', ...o } });

// Mature, pending and pre-boundary weeks; lower-bound coverage; outcome answers; consent.
function seed() {
  const base = ny('2027-01-05T10:00:00');
  return {
    ...U('admin', { createdAt: ny('2026-09-18T09:00:00'), firstTouch: { ch: 'search' } }),
    ...U('boundary', { createdAt: ny('2027-01-02T09:00:00'), features: { export_print: 1 }, firstExportAt: ny('2027-01-02T10:00:00') }),
    ...U('a_day3', { createdAt: base, aiUsed: true, firstAiAt: base + 3 * 86400000, firstTouch: { ch: 'social' }, attribution: 'friend' }),
    ...U('c_flag', { createdAt: base, aiUsed: true, features: { download_pdf: 1 }, interviewWins: [{ outcome: 'offer' }] }),
    ...U('e_nothing', { createdAt: base }),
    ...U('m_mature', { createdAt: ny('2027-01-12T09:00:00'), firstTouch: { ch: 'direct' } }),
    ...U('p_young', { createdAt: ny('2027-01-19T09:00:00') }),
    'onboarding:a_day3@example.test': { stage: 'Actively applying' },
    'consent:c_flag@example.test': { email: 'c_flag@example.test', marketing: { status: true, ts: base } },
  };
}

async function openQuality(t, viewport, opts = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'applio-adminquality-'));
  writeFileSync(join(dir, 'w.mjs'), readFileSync(join(ROOT, 'worker', 'worker.js'), 'utf8'));
  const worker = (await import(pathToFileURL(join(dir, 'w.mjs')).href)).default;
  Date.now = () => FAKE_NOW; t.after(() => { Date.now = realNow; });
  const env = { JWT_SECRET: SECRET, ALLOWED_ORIGIN: '*', HIREFLOW_KV: memKV(opts.seed || seed()) };
  const token = await sign({ email: 'admin@example.test', role: 'admin', exp: Math.floor(FAKE_NOW / 1000) + 3600 });
  const { chromium } = await import(pathToFileURL(join(ROOT, 'node_modules/playwright/index.mjs')).href);
  const browser = await chromium.launch({ executablePath: exe });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport, timezoneId: opts.timezoneId || 'America/New_York', reducedMotion: 'reduce' });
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
  await page.goto(pathToFileURL(join(ROOT, 'admin.html')).href + '#quality');
  await page.waitForFunction(() => !document.getElementById('quality').hidden && document.querySelectorAll('#q-coverage tbody tr th').length >= 5
    && document.querySelectorAll('#q-defs .q-fact').length >= 4 && /Cohort size/.test(document.getElementById('q-out').textContent), null, { timeout: 15000 });
  return { page, errors };
}

test('layout at 320/390/1440: bento tiles fit, no page overflow, tables become row cards when narrow, text >= 12px, touch targets', { skip }, async (t) => {
  for (const width of [320, 390, 1440]) {
    const { page, errors } = await openQuality(t, { width, height: width > 800 ? 900 : 844 });
    const m = await page.evaluate(() => {
      const r = (el) => el.getBoundingClientRect();
      const tiles = [...document.querySelectorAll('#quality .section-card')].map(el => ({ id: el.id || el.className, left: r(el).left, right: r(el).right, w: r(el).width }));
      const cols = [...document.querySelectorAll('#quality .q-col')].map(c => ({ left: r(c).left, top: r(c).top, bottom: r(c).bottom, lastBottom: r(c.lastElementChild).bottom }));
      const small = [...document.querySelectorAll('#quality *')].filter(e => e.offsetParent && !e.closest('svg') && [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim()) && parseFloat(getComputedStyle(e).fontSize) < 12).map(e => e.tagName + ':' + e.textContent.trim().slice(0, 20));
      const rowDisplay = ['q-coverage', 'q-cohorts'].map(id => getComputedStyle(document.querySelector('#' + id + ' tbody tr')).display);
      const wrapOver = ['q-coverage', 'q-cohorts'].map(id => { const w = document.getElementById(id).closest('.table-scroll'); return w.scrollWidth - w.clientWidth; });
      const targets = [...document.querySelectorAll('#quality .q-csv, #quality details.cav > summary')].filter(e => e.offsetParent).map(e => ({ t: e.textContent.trim().slice(0, 24), h: r(e).height }));
      const clipped = [...document.querySelectorAll('#quality .q-fact-v, #quality .q-fact dt, #quality .q-dl dt, #quality .q-dl dd')].filter(e => e.scrollWidth > e.clientWidth + 1).map(e => e.textContent.slice(0, 30));
      return { pageX: document.documentElement.scrollWidth - innerWidth, vw: innerWidth, tiles, cols, small, rowDisplay, wrapOver, targets, clipped };
    });
    const tag = width + 'px';
    assert.ok(m.pageX <= 0, tag + ' no page horizontal overflow: ' + m.pageX);
    for (const tile of m.tiles) assert.ok(tile.left >= 0 && tile.right <= m.vw + 0.5, tag + ' tile inside the viewport: ' + JSON.stringify(tile));
    assert.deepEqual(m.small, [], tag + ' no text under 12px');
    assert.deepEqual(m.clipped, [], tag + ' no clipped labels or values');
    assert.ok(m.wrapOver.every(x => x <= 1), tag + ' wide tables need no sideways scroll: ' + m.wrapOver);
    if (width < 640) {
      assert.deepEqual(m.rowDisplay, ['block', 'block'], tag + ' coverage and cohort rows are labeled cards');
      for (const x of m.targets) assert.ok(x.h >= 40, tag + ' touch target ' + JSON.stringify(x));
      assert.equal(m.cols[0].left, m.cols[1].left, tag + ' compact tiles stack in one column');
    } else {
      assert.deepEqual(m.rowDisplay, ['table-row', 'table-row'], tag + ' real tables on desktop');
      const head = m.tiles.find(x => x.id === 'q-head'), cov = m.tiles.find(x => x.id === 'q-cov-tile'), acq = m.tiles.find(x => /q-acq-tile/.test(x.id));
      assert.ok(Math.abs(head.w - cov.w) < 1 && acq.w < cov.w * 0.6, tag + ' header and coverage are wide tiles; compact tiles share a row');
      assert.ok(m.cols[1].left > m.cols[0].left && Math.abs(m.cols[0].top - m.cols[1].top) < 1, tag + ' two compact columns side by side');
      assert.ok(Math.abs(m.cols[0].lastBottom - m.cols[1].lastBottom) <= 1, tag + ' both compact columns end on one line: ' + JSON.stringify(m.cols));
    }
    assert.deepEqual(errors, []);
  }
});

test('header tile: report window, report timezone, generation time in that zone, lower-bound and pending counts that match the tables', { skip }, async (t) => {
  const { page, errors } = await openQuality(t, { width: 1440, height: 900 }, { timezoneId: 'Asia/Tokyo' });
  const facts = await page.$$eval('#q-defs .q-fact', fs => Object.fromEntries(fs.map(f => [f.querySelector('dt').textContent, f.querySelector('dd').innerText.replace(/\s+/g, ' ').trim()])));
  assert.match(facts['Report window'], /^\d{4}-\d{2}-\d{2} to \d{4}-\d{2}-\d{2} Last 30 days, today partial$/);
  // A Tokyo viewer still reads the report zone, and the generation time is in that zone.
  assert.match(facts['Timezone'], /^America\/New_York Generated Jan 20, 2027, 3:00 PM EST$/);
  const lb = await page.$$eval('#q-coverage tbody tr', trs => [trs.length, trs.filter(tr => tr.querySelector('.q-lb')).length]);
  assert.equal(facts['Coverage at a lower bound'].split(' Marked')[0].replace(/ Every.*/, ''), `${lb[1]} of ${lb[0]} fields`);
  const weeks = await page.$$eval('#q-cohorts tbody tr', trs => [trs.length, trs.filter(tr => /still pending|pending/.test(tr.innerText)).length]);
  assert.match(facts['Signup weeks'], new RegExp('^' + weeks[0] + ' ' + (weeks[1] ? weeks[1] + ' still inside day 7' : 'All past day 7') + '$'));
  assert.match(facts['Undated records'], /^0 Excluded from every cohort$/, 'a known zero stays 0');
  // Legend names each mark once with the same pill classes the tables use.
  const legend = await page.$$eval('#quality .q-legend li > span', s => s.map(x => x.className + ':' + x.textContent));
  assert.deepEqual(legend, ['q-lb:at least', 'unk:unknown', 'unk q-pend:pending', 'q-lb:about']);

  // Missing generation time, timezone and undated count: unknown, never 0, "Invalid Date" or "undefined".
  const broken = await page.evaluate(() => {
    const q = JSON.parse(JSON.stringify(_Q)); delete q.generatedAt; delete q.timezone; delete q.usersMissingCreatedAt;
    renderQuality(q);
    return { text: document.getElementById('q-defs').innerText.replace(/\s+/g, ' '), undated: !!document.getElementById('q-defs').textContent.match(/Undated/), tzPill: [...document.querySelectorAll('#q-defs .q-fact')].find(f => /Timezone/.test(f.textContent)).querySelector('span.unk') !== null };
  });
  assert.match(broken.text, /Generation time unknown/);
  assert.equal(broken.tzPill, true, 'missing timezone shows the unknown pill');
  assert.equal(broken.undated, false, 'no undated count is invented');
  assert.doesNotMatch(broken.text, /Invalid Date|undefined|null|NaN/);
  assert.deepEqual(errors, []);
});

test('marks: every unknown, pending, lower bound and approximate value uses one pill style per meaning; monospace is used only for numbers', { skip }, async (t) => {
  const { page, errors } = await openQuality(t, { width: 1440, height: 900 });
  const m = await page.evaluate(() => {
    const q = document.getElementById('quality');
    const words = (re) => [...q.querySelectorAll('span')].filter(s => s.children.length === 0 && re.test(s.textContent.trim()) && !s.closest('.q-legend'));
    const style = (s) => { const c = getComputedStyle(s); return [c.borderRadius, c.fontSize, c.fontFamily.includes('Mono'), c.paddingLeft].join('|'); };
    const pend = words(/^pending$/), unk = words(/^unknown$/), lb = words(/^(at least|about)$/);
    // Every text node rendered in a monospace face must be a number (optionally a percent).
    const mono = [];
    const walk = document.createTreeWalker(q, NodeFilter.SHOW_TEXT);
    for (let n; (n = walk.nextNode());) {
      const el = n.parentElement, s = n.textContent.trim();
      if (!s || !el.offsetParent) continue;
      if (getComputedStyle(el).fontFamily.includes('Mono')) mono.push(s);
    }
    return {
      pend: pend.map(s => s.className), unk: unk.map(s => s.className), lb: lb.map(s => s.className),
      pendStyles: [...new Set(pend.map(style))], unkStyles: [...new Set(unk.map(style))], lbStyles: [...new Set(lb.map(style))],
      shapes: [...new Set([...pend, ...unk, ...lb].map(s => getComputedStyle(s).borderRadius + '|' + getComputedStyle(s).fontSize))],
      pendBorder: pend[0] && getComputedStyle(pend[0]).borderStyle, unkBorder: unk[0] && getComputedStyle(unk[0]).borderStyle,
      mono, monoCount: mono.length,
      headMono: [...q.querySelectorAll('h2, th, dt, .q-fact-sub, .q-sub, .q-tag')].filter(e => getComputedStyle(e).fontFamily.includes('Mono')).map(e => e.textContent.slice(0, 20)),
    };
  });
  assert.ok(m.pend.length >= 2 && m.pend.every(c => c === 'unk q-pend'), 'pending pills: ' + m.pend);
  assert.ok(m.unk.length >= 1 && m.unk.every(c => c === 'unk'), 'unknown pills: ' + m.unk);
  assert.ok(m.lb.length >= 1 && m.lb.every(c => c === 'q-lb'), 'at least / about pills: ' + m.lb);
  assert.equal(m.pendStyles.length, 1); assert.equal(m.unkStyles.length, 1); assert.equal(m.lbStyles.length, 1);
  assert.equal(m.shapes.length, 1, 'one pill shape for every mark: ' + m.shapes);
  assert.equal(m.unkBorder, 'dashed'); assert.equal(m.pendBorder, 'solid', 'pending is told apart from unknown');
  assert.ok(m.monoCount > 20, 'numbers are monospace');
  assert.deepEqual(m.mono.filter(s => !/^\d[\d,]*(\.\d+)?%?$/.test(s)), [], 'only numbers are monospace');
  assert.deepEqual(m.headMono, [], 'headings, labels and notes are not monospace');
  assert.deepEqual(errors, []);
});

test('numbers share a right edge in each desktop column and in the compact lists', { skip }, async (t) => {
  const { page } = await openQuality(t, { width: 1440, height: 900 });
  const edges = await page.evaluate(() => {
    const col = (id, i) => [...document.querySelectorAll('#' + id + ' tbody tr')].map(tr => tr.cells[i].querySelector('.q-n').getBoundingClientRect().right);
    const dl = (id) => [...document.querySelectorAll('#' + id + ' > dd .q-n:last-child')].map(n => Math.round(n.closest('dd').getBoundingClientRect().right));
    return { eligible: col('q-coverage', 2), withData: col('q-coverage', 3), signups: col('q-cohorts', 1), acq: col('q-acq', 1), exp: dl('q-exp'), tax: dl('q-tax') };
  });
  for (const [k, v] of Object.entries(edges)) {
    assert.ok(v.length >= 2, k + ' has values');
    assert.ok(Math.max(...v) - Math.min(...v) <= 1, k + ' right edges align: ' + v);
  }
});

test('caveats: one visible line per caveat; every full definition opens from the keyboard', { skip }, async (t) => {
  for (const width of [390, 1440]) {
    const { page } = await openQuality(t, { width, height: 844 });
    for (const host of ['#cov-sub', '#q-cohort-note', '#q-out-note']) {
      assert.ok((await page.$eval(host + ' .cav-sum', e => e.innerText.trim())).length > 20, host + ' summary visible');
      const sum = host + ' details.cav > summary';
      assert.equal(await page.$eval(host + ' details.cav', d => d.open), false);
      await page.focus(sum);
      assert.equal(await page.evaluate(s => document.activeElement === document.querySelector(s), sum), true, host + ' summary is focusable');
      await page.keyboard.press('Enter');
      assert.equal(await page.$eval(host + ' details.cav', d => d.open), true, host + ' opens with Enter at ' + width);
      assert.ok((await page.$eval(host + ' .cav-body', e => e.innerText.trim())).length > 40, host + ' definition readable once open');
    }
  }
});

test('missing counts render as unknown, never 0 or "undefined"; the acquisition split is drawn only from valid counts', { skip }, async (t) => {
  const { page, errors } = await openQuality(t, { width: 1440, height: 900 });
  const ok = await page.evaluate(() => ({ bar: !document.getElementById('q-acq-bar').hidden, segs: document.querySelectorAll('#q-acq-bar i').length }));
  assert.equal(ok.bar, true, 'valid counts: split drawn');
  assert.ok(ok.segs >= 1);
  const r = await page.evaluate(() => {
    const q = JSON.parse(JSON.stringify(_Q));
    q.consent = { docs: 2 };                       // other consent counters absent
    q.acquisition = { ...q.acquisition, neither: null, last30: {} };
    q.coverage[0].eligible = undefined;
    renderQuality(q);
    const t = (id) => document.getElementById(id).innerText.replace(/\s+/g, ' ');
    return { exp: t('q-exp'), acq: t('q-acq'), cov: document.querySelector('#q-coverage tbody tr').innerText.replace(/\s+/g, ' '), bar: document.getElementById('q-acq-bar').hidden, html: document.getElementById('quality').innerText };
  });
  assert.match(r.exp, /Users with a consent record 2 /);
  assert.match(r.exp, /Research: yes unknown/);
  assert.match(r.exp, /\.\.\.without a consent record unknown/);
  assert.match(r.acq, /Neither \(unknown\) unknown unknown/);
  assert.match(r.cov, /code date unknown \d/, 'missing eligible count is unknown');
  assert.equal(r.bar, true, 'split hidden when any part is not a valid count');
  assert.doesNotMatch(r.html, /undefined|\bnull\b|NaN|\[object/);
  assert.deepEqual(errors, []);
});

test('CSV buttons name their table for assistive tech while keeping the visible label', { skip }, async (t) => {
  const { page } = await openQuality(t, { width: 1440, height: 900 });
  // Visible label = the button's own text; the table name is visually hidden (1px, clipped) but part of the accessible name.
  const names = await page.$$eval('#quality .q-csv', bs => bs.map(b => { const h = b.querySelector('.sr-only'); return [b.dataset.csv, b.firstChild.textContent, !!h && h.getBoundingClientRect().width <= 1]; }));
  assert.deepEqual(names, [['coverage', 'Download CSV', true], ['cohorts', 'Download CSV', true]]);
  assert.equal(await page.getByRole('button', { name: 'Download CSV of coverage', exact: true }).count(), 1);
  assert.equal(await page.getByRole('button', { name: 'Download CSV of weekly cohorts', exact: true }).count(), 1);
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('button[data-csv="coverage"]')]);
  assert.match(dl.suggestedFilename(), /^applio-coverage-\d{4}-\d{2}-\d{2}\.csv$/);
});
