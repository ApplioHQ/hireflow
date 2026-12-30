// Overview view: mini map tile, system status tile, chart redraw across views, and the
// bento layout at 1440/390/320. Real Chromium; API calls go to the real worker in Node
// with a synthetic KV. Nothing leaves the machine. Run: node --test tests/admin-overview.test.mjs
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
const U = (email, o) => ({ ['user:' + email + '@example.test']: { email: email + '@example.test', ...o } });
const check = (name, status, extra = {}) => ({ name, status, latencyMs: 40, message: status === 'ok' ? 'reachable' : 'HTTP 503', checkedAt: FAKE_NOW - 60000, ...extra });
const sentry = (overallStatus, checks, ageMs = 60000) => ({ 'sentry:latest': { overallStatus, checkedAt: FAKE_NOW - ageMs, selfLatencyMs: 5, checks } });

// Users in three countries, one of them with a city that must never be shown.
function baseSeed() {
  return {
    ...U('admin', { createdAt: FAKE_NOW - 40 * 86400000, geo: { country: 'US', city: 'Springfieldia' } }),
    ...U('b', { createdAt: FAKE_NOW - 3 * 86400000, aiUsed: true, geo: { country: 'US', city: 'Springfieldia' } }),
    ...U('c', { createdAt: FAKE_NOW - 2 * 86400000, geo: { country: 'IN', city: 'Puneville' } }),
    ...U('d', { createdAt: FAKE_NOW - 86400000, geo: { country: 'GB', city: 'Leedston' } }),
    ...sentry('ok', [check('kv', 'ok'), check('resend', 'ok'), check('stripe', 'unconfigured', { message: 'not set' })]),
    ...daily(),
  };
}
// Daily visitor and AI counters for the last 30 report-zone days, so the traffic chart has lines.
function daily() {
  const s = {};
  for (let i = 0; i < 30; i++) {
    const k = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(FAKE_NOW - i * 86400000));
    s['stats:uv:' + k] = String(20 + (i * 7) % 13); s['stats:ai:' + k] = String(5 + (i * 3) % 7);
  }
  return s;
}

// Replaces the Growth view's renderMiniMap (a global function declaration, so it is reassigned after load) with a stand-in that records how it was called.
const MINI_MAP_STUB = () => { window.__miniCalls = []; window.renderMiniMap = function (el, raw, all) { window.__miniCalls.push(Object.keys(raw || {}).sort().join(',') + '|' + all); el.innerHTML = '<svg viewBox="0 0 900 440" role="img" aria-label="Map of users by country"><rect width="900" height="440" fill="#222"/></svg>'; }; };

async function openAdmin(t, seed, ctl = {}, opts = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'applio-adminoverview-'));
  writeFileSync(join(dir, 'w.mjs'), readFileSync(join(ROOT, 'worker', 'worker.js'), 'utf8'));
  const worker = (await import(pathToFileURL(join(dir, 'w.mjs')).href)).default;
  Date.now = () => FAKE_NOW; t.after(() => { Date.now = realNow; });
  const env = { JWT_SECRET: SECRET, ALLOWED_ORIGIN: '*', HIREFLOW_KV: memKV(seed) };
  const token = await sign({ email: 'admin@example.test', role: 'admin', exp: Math.floor(FAKE_NOW / 1000) + 3600 });
  const { chromium } = await import(pathToFileURL(join(ROOT, 'node_modules/playwright/index.mjs')).href);
  const browser = await chromium.launch({ executablePath: exe });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: opts.viewport || { width: 1440, height: 900 }, timezoneId: 'America/New_York', reducedMotion: 'reduce' });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.route('**/*', async (route) => {
    const req = route.request(), url = req.url();
    if (url.startsWith(API)) {
      const path = new URL(url).pathname, c = ctl[path];
      if (c && c.hold) await c.hold;
      if (c && c.respond) { const o = c.respond(); return route.fulfill({ status: o.status, headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' }, body: JSON.stringify(o.body) }); }
      if (c && c.fail) return route.fulfill({ status: 500, headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' }, body: JSON.stringify({ error: 'synthetic failure' }) });
      const res = await worker.fetch(new Request(url, { method: req.method(), headers: req.headers(), body: ['GET', 'HEAD'].includes(req.method()) ? undefined : req.postData() }), env);
      return route.fulfill({ status: res.status, headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' }, body: await res.text() });
    }
    if (url.startsWith('file:')) return route.continue();
    return route.fulfill({ status: 204, body: '' });
  });
  await page.addInitScript(tk => { localStorage.setItem('hf_token', tk); }, token);
  if (opts.initScript) await page.addInitScript(opts.initScript);
  await page.goto(pathToFileURL(join(ROOT, 'admin.html')).href + '#' + (opts.view || 'overview'));
  return { page, errors };
}
const settled = (page) => page.waitForFunction(() => window.LAST_ANALYTICS && !_refreshing, null, { timeout: 20000 });
const text = (page, sel) => page.$eval(sel, e => e.innerText.replace(/\s+/g, ' ').trim());
async function showView(page, id) {
  await page.evaluate(v => document.querySelector('#admin-nav a[href="#' + v + '"]').click(), id);
  await page.waitForFunction(v => !document.getElementById(v).hidden, id);
}

test('mini map tile: drawn by renderMiniMap with the raw country map; summary and top countries as text; never a city', { skip }, async (t) => {
  const { page, errors } = await openAdmin(t, baseSeed());
  await settled(page);
  await page.evaluate(MINI_MAP_STUB);
  await page.evaluate(() => renderOverviewMap(LAST_ANALYTICS));
  const s = await page.evaluate(() => ({ calls: window.__miniCalls, state: document.getElementById('ov-map-canvas').dataset.state, svg: !!document.querySelector('#ov-map-canvas svg'),
    top: [...document.querySelectorAll('#ov-map .ov-map-top li')].map(li => li.innerText.replace(/\s+/g, ' ').trim()) }));
  assert.equal(s.state, 'map'); assert.ok(s.svg);
  assert.equal(s.calls[s.calls.length - 1], 'GB,IN,US|4', 'called with the response country map and the user total');
  const tile = await text(page, '#ov-map');
  assert.match(tile, /^Users by country All time 3 countries, 4 located users/);
  assert.deepEqual(s.top, ['US United States 2 50%', 'GB United Kingdom 1 25%', 'IN India 1 25%']);
  assert.match(tile, /shares are of located users\.$/);
  assert.doesNotMatch(await page.textContent('#overview'), /Springfieldia|Puneville|Leedston/, 'cities never shown');
  // The corner link opens the Growth view.
  await page.click('#ov-map a.ov-go');
  await page.waitForFunction(() => !document.getElementById('growth').hidden && document.getElementById('overview').hidden);
  assert.equal(await page.evaluate(() => location.hash), '#growth');
  assert.deepEqual(errors, []);
});

test('mini map tile with the real Growth component: map drawn, its repeated summary, list and link hidden, one visible link to Growth', { skip }, async (t) => {
  const { page, errors } = await openAdmin(t, baseSeed());
  await settled(page);
  const s = await page.evaluate(() => {
    const vis = el => !!el && el.getBoundingClientRect().height > 0 && getComputedStyle(el).display !== 'none';
    const svg = document.getElementById('ov-map-canvas-svg');
    const r = svg && svg.getBoundingClientRect();
    return { state: document.getElementById('ov-map-canvas').dataset.state, svg: !!svg, w: r ? r.width : 0, h: r ? r.height : 0,
      lit: document.querySelectorAll('#ov-map-canvas-svg path.lit').length,
      dup: ['.geo-mini-hd', '.geo-mini-top', '.geo-mini-link'].filter(sel => vis(document.querySelector('#ov-map-canvas ' + sel))),
      links: [...document.querySelectorAll('#ov-map a[href="#growth"]')].filter(vis).length };
  });
  assert.equal(s.state, 'map'); assert.ok(s.svg, 'the component svg is drawn');
  assert.ok(s.w > 200 && s.h > 80, 'map has a usable size: ' + s.w + 'x' + s.h);
  assert.equal(s.lit, 3, 'three countries lit');
  assert.deepEqual(s.dup, [], 'repeated parts of the component are hidden');
  assert.equal(s.links, 1, 'one visible link to Growth');
  assert.match(await text(page, '#ov-map'), /^Users by country All time 3 countries, 4 located users/);
  assert.deepEqual(errors, []);
});

test('mini map tile states: function missing, draw failure, data missing, empty, all malformed, partly malformed', { skip }, async (t) => {
  const { page, errors } = await openAdmin(t, baseSeed(), {});
  await settled(page);
  // No renderMiniMap in this build: summary and list stay, the map area says why.
  assert.equal(await page.evaluate(() => { window.renderMiniMap = undefined; renderOverviewMap(LAST_ANALYTICS); return document.getElementById('ov-map-state').dataset.state; }), 'no-map');
  assert.match(await text(page, '#ov-map'), /3 countries, 4 located users The map is not available in this build; the top countries are listed below\. US United States 2/);
  const R = (geo, throws) => page.evaluate(([geo, throws]) => {
    if (throws) window.renderMiniMap = () => { throw new Error('x'); }; else window.renderMiniMap = undefined;
    renderOverviewMap({ geoCountry: geo });
    const st = document.getElementById('ov-map-state');
    return { state: st && st.dataset.state, text: document.getElementById('ov-map').innerText.replace(/\s+/g, ' ').trim(), link: !!document.querySelector('#ov-map a.ov-go[href="#growth"]') };
  }, [geo, throws]);
  let r = await R({ US: 3 }, true);
  assert.equal(r.state, 'no-map'); assert.match(r.text, /The map could not be drawn; the top countries are listed below\. US United States 3 100%/);
  for (const geo of [undefined, null, [], 'US']) {
    r = await R(geo);
    assert.equal(r.state, 'no-data', JSON.stringify(geo));
    assert.equal(r.text, 'Users by country All time Country data is not in this response, so the map is not shown.');
    assert.ok(r.link);
  }
  r = await R({});
  assert.equal(r.state, 'empty'); assert.match(r.text, /No users have a recorded country yet, so the map is empty\./);
  assert.doesNotMatch(r.text, /\b0 countries/);
  r = await R({ us: 3, XX1: 2, FR: -1 });
  assert.equal(r.state, 'empty'); assert.match(r.text, /All 3 country entries are malformed, so no countries are shown\./);
  r = await R({ FR: 2, de: 4, ES: '3', IT: 0 });
  assert.match(r.text, /^Users by country All time 1 country, 2 located users/);
  assert.match(r.text, /3 malformed country entries were left out\./);
  assert.doesNotMatch(r.text, /Germany|Spain|Italy/, 'malformed entries are not listed as countries');
  assert.deepEqual(errors, []);
});

test('system status tile: fresh ok, degraded with named issues, stale, no report, unrecognized status, failed and loading', { skip }, async (t) => {
  const sysText = (page) => page.evaluate(() => { renderOverviewSystem(); const e = document.getElementById('ov-sys');
    return { state: e.querySelector('.ov-sys-state').dataset.state, text: e.innerText.replace(/\s+/g, ' ').trim(), link: !!e.querySelector('a.ov-go[href="#system"]') }; });
  const run = async (seed, ctl) => { const o = await openAdmin(t, { ...baseSeed(), ...seed }, ctl); await settled(o.page); return o; };

  let { page, errors } = await run({});
  let r = await sysText(page);
  assert.equal(r.state, 'ok');
  assert.match(r.text, /^System status All systems go 3 services: 2 healthy, 1 not configured Last check (1 min|2 min) ago; checks run every 5 min\.$/);
  assert.ok(r.link);
  await page.click('#ov-sys a.ov-go');
  await page.waitForFunction(() => !document.getElementById('system').hidden);
  assert.deepEqual(errors, []);

  ({ page, errors } = await run(sentry('degraded', [check('kv', 'ok'), check('bls', 'fail'), check('resend', 'warn'), check('x_new', 'mystery')])));
  r = await sysText(page);
  assert.equal(r.state, 'warn');
  assert.match(r.text, /Degraded 4 services: 1 healthy, 1 degraded, 1 down, 1 unknown BLS \(Labor Stats\) down Resend Email degraded Last check/);
  assert.deepEqual(errors, []);

  // An hour-old report is too old to show current status, whatever it says.
  ({ page, errors } = await run(sentry('ok', [check('kv', 'ok')], 3600000)));
  r = await sysText(page);
  assert.equal(r.state, 'unknown');
  assert.match(r.text, /Status unknown The last report is (1 h|60 min) old, too old to show current status/);
  assert.doesNotMatch(r.text, /All systems go|healthy/);
  assert.deepEqual(errors, []);

  // A report missing its age is stale too (same rule as the System view).
  r = await page.evaluate(() => { showSentry({ report: { overallStatus: 'ok', checks: [] } }); renderOverviewSystem(); return document.getElementById('ov-sys').innerText.replace(/\s+/g, ' '); });
  assert.match(r, /Status unknown Report age unknown, so current status is not shown/);

  ({ page, errors } = await run({ 'sentry:latest': null }));
  await page.evaluate(() => showSentry({ report: null, reportAgeMs: null, stale: true }));
  r = await sysText(page);
  assert.equal(r.state, 'none'); assert.match(r.text, /No health check yet No health check has been recorded yet\./);

  r = await page.evaluate(() => { showSentry({ report: { overallStatus: 'sideways', checks: [] }, reportAgeMs: 1000, staleAfterMs: 900000 }); renderOverviewSystem(); return document.getElementById('ov-sys').innerText.replace(/\s+/g, ' '); });
  assert.match(r, /Status not recognized No service checks in this report/);
  assert.doesNotMatch(r, /All systems go|Outage/);
  assert.deepEqual(errors, []);

  // Monitoring request fails: unavailable, not healthy and not blank.
  ({ page, errors } = await run({}, { '/admin/sentry': { fail: true } }));
  r = await sysText(page);
  assert.equal(r.state, 'unavailable'); assert.match(r.text, /Monitoring unavailable The latest health report could not be loaded\. Open System to retry\./);
  assert.deepEqual(errors, []);

  // Still loading: says so while the request is held.
  let release; const hold = new Promise(r => { release = r; });
  ({ page, errors } = await openAdmin(t, baseSeed(), { '/admin/sentry': { hold } }));
  await page.waitForFunction(() => window.LAST_ANALYTICS, null, { timeout: 20000 });
  r = await sysText(page);
  assert.equal(r.state, 'loading'); assert.match(r.text, /Checking monitoring\.\.\./);
  release();
  await settled(page);
  await page.waitForFunction(() => document.querySelector('#ov-sys .ov-sys-state').dataset.state === 'ok', null, { timeout: 8000 });   // the heartbeat picks it up without a call
  assert.deepEqual(errors, []);
});

test('charts redraw when Overview is shown: first opened from another view, and after a refresh that landed while hidden', { skip }, async (t) => {
  const { page, errors } = await openAdmin(t, baseSeed(), {}, { view: 'growth' });
  await settled(page);
  assert.equal(await page.evaluate(() => document.getElementById('nw').clientWidth), 0, 'Overview hidden at start');
  const charts = () => page.evaluate(() => { const nw = document.getElementById('nw'), fl = document.getElementById('flow'), svg = fl.querySelector('svg.fls');
    return { lines: nw.querySelectorAll('.g-line,.g-dot').length, digits: nw.querySelectorAll('#digits circle').length, chartW: nw.querySelector('#chart').getBoundingClientRect().width,
      flsW: svg ? +svg.getAttribute('width') : 0, flowW: fl.clientWidth, flowPaths: fl.querySelectorAll('.line-v').length, label: nw.querySelector('#label').textContent }; });
  await showView(page, 'overview');
  // The traffic chart sizes itself in the next animation frame.
  const flowSized = () => page.waitForFunction(() => { const f = document.getElementById('flow'), s = f.querySelector('svg.fls'); return s && f.clientWidth > 0 && +s.getAttribute('width') === f.clientWidth; }, null, { timeout: 5000 });
  await flowSized();
  let c = await charts();
  assert.ok(c.lines > 0 && c.digits > 0, 'growth chart and big number drawn: ' + JSON.stringify(c));
  assert.ok(c.chartW > 300);
  assert.equal(c.flsW, c.flowW, 'traffic chart spans its card');
  // Leave, refresh while hidden (data changes), come back: redrawn from the new data, not left blank or stale.
  await showView(page, 'growth');
  await page.evaluate(async () => { await refresh(); });
  await page.evaluate(() => { const d = structuredClone(LAST_ANALYTICS); d.total = 777; LAST_ANALYTICS = d; renderBento(d); });
  await showView(page, 'overview');
  await page.waitForFunction(() => document.getElementById('label').textContent === 'Total users' && document.querySelectorAll('#digits circle').length > 0, null, { timeout: 5000 });
  await flowSized();
  c = await charts();
  assert.equal(c.flsW, c.flowW);
  assert.ok(c.flowPaths > 0 && c.lines > 0);
  assert.equal(await page.evaluate(() => document.getElementById('chart').getAttribute('aria-label').split('.')[0]), '777 Total users', 'drawn from the data that arrived while hidden');
  // The growth heading no longer shares the #growth view id.
  assert.equal(await page.evaluate(() => document.getElementById('growth').hasAttribute('data-view')), true);
  assert.equal(await page.evaluate(() => document.querySelectorAll('[id="growth"]').length), 1);
  assert.deepEqual(errors, []);
});

test('layout at 1440, 390 and 320: bento areas, no overlap, no clipping, no horizontal overflow, 40px corner links on narrow screens', { skip }, async (t) => {
  for (const [w, h] of [[1440, 900], [390, 844], [320, 700]]) {
    const { page, errors } = await openAdmin(t, baseSeed(), {}, { viewport: { width: w, height: h } });
    await settled(page);
    await page.waitForFunction(() => document.querySelector('#ov-sys .ov-sys-state').dataset.state === 'ok', null, { timeout: 8000 });
    const g = await page.evaluate(() => {
      const R = (e) => e.getBoundingClientRect();
      const grid = R(document.getElementById('bento-grid'));
      const tiles = [...document.querySelectorAll('#bento-grid > section')].map(s => { const r = R(s); return { id: s.id, l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, clipX: s.scrollWidth - s.clientWidth }; });
      const overlap = tiles.flatMap((a, i) => tiles.filter((b, j) => i < j && a.l < b.r - 1 && b.l < a.r - 1 && a.t < b.b - 1 && b.t < a.b - 1).map(b => a.id + '/' + b.id));
      const kpis = [...document.querySelectorAll('#kpi-list .kpi')].map(k => ({ clip: k.scrollWidth - k.clientWidth, w: R(k).width }));
      const go = [...document.querySelectorAll('#overview a.ov-go')].map(a => [a.closest('section').id, Math.round(R(a).width), Math.round(R(a).height), a.getAttribute('aria-label')]);
      // A header's text never runs under its corner link.
      const under = [...document.querySelectorAll('#overview a.ov-go')].flatMap(a => { const lr = R(a), sec = a.closest('section');
        // Text extent (a Range), not the block box: a full-width heading may pass under the link's column.
        const box = (e) => { const rg = document.createRange(); rg.selectNodeContents(e); return rg.getBoundingClientRect(); };
        return [...sec.querySelectorAll('h2,h3,small,.chip,.switch,.legend')].filter(e => { const r = box(e); return r.width && r.right > lr.left + 1 && r.left < lr.right - 1 && r.bottom > lr.top + 1 && r.top < lr.bottom - 1; }).map(e => sec.id + ':' + (e.id || e.className || e.tagName)); });
      const small = [...document.querySelectorAll('#overview *')].filter(e => e.closest('svg') == null && e.childNodes.length && [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim()) && R(e).width > 0 && parseFloat(getComputedStyle(e).fontSize) < 12).map(e => e.className || e.tagName).slice(0, 5);
      return { grid: { l: grid.left, r: grid.right }, tiles, overlap, kpis, go, under, small, hOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth };
    });
    const tag = w + 'px';
    assert.equal(g.hOverflow <= 0, true, tag + ' horizontal overflow ' + g.hOverflow);
    assert.deepEqual(g.overlap, [], tag + ' tiles overlap');
    for (const s of g.tiles) {
      assert.ok(s.l >= g.grid.l - 1 && s.r <= g.grid.r + 1, `${tag} ${s.id} inside grid`);
      assert.ok(s.clipX <= 1, `${tag} ${s.id} clipped sideways (${s.clipX})`);
    }
    assert.ok(g.kpis.every(k => k.clip <= 1), tag + ' KPI tile clipped');
    assert.deepEqual(g.under, [], tag + ' header text under a corner link');
    assert.deepEqual(g.small, [], tag + ' text under 12px outside charts');
    assert.equal(g.go.length, 9, tag + ' every tile has a corner link');
    assert.ok(g.go.every(([, , , label]) => /^Open /.test(label)));
    if (w < 700) assert.ok(g.go.every(([id, gw, gh]) => gw >= 40 && gh >= 40), tag + ' touch targets ' + JSON.stringify(g.go));
    const T = Object.fromEntries(g.tiles.map(s => [s.id, s]));
    if (w === 1440) {
      // Hero row, then three small tiles, then traffic beside the map, then the 7-day pair.
      assert.ok(Math.abs(T.nw.t - T.alloc.t) < 1 && T.nw.w > T.alloc.w * 1.8, 'hero beside activation');
      assert.ok(Math.abs(T.ret.t - T.pay.t) < 1 && Math.abs(T.pay.t - T['ov-sys'].t) < 1 && T.ret.t > T.nw.b, 'signups, AI and system share a row');
      assert.ok(Math.abs(T.flow.t - T['ov-map'].t) < 1 && T.flow.w > T['ov-map'].w, 'traffic beside the map');
      assert.ok(Math.abs(T.crypto.t - T.stocks.t) < 1 && T.crypto.t > T.flow.b, '7-day pair last');
    } else {
      const order = Object.values(T).sort((a, b) => a.t - b.t).map(s => s.id);
      assert.deepEqual(order, ['nw', 'alloc', 'ret', 'pay', 'ov-map', 'ov-sys', 'flow', 'crypto', 'stocks'], tag + ' single column order');
      assert.ok(g.tiles.every(s => Math.abs(s.w - (g.grid.r - g.grid.l)) < 1), tag + ' tiles full width');
    }
    assert.deepEqual(errors, []);
    await page.close();
  }
});
