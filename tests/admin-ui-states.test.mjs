// Admin page loading / error / empty / stale states and the cohort table + CSV,
// in a real Chromium. API calls are routed into the real worker (Node, synthetic
// KV); individual endpoints can be held (slow) or failed on demand. Nothing
// leaves the machine. Run: node --test tests/admin-ui-states.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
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
const API = 'https://hireflow-api.pritamavuthu7.workers.dev';
const SECRET = 'test-secret-not-real';
// Worker clock (Node only): late enough that weeks after the first-use
// timestamp code existed are mature. The browser keeps its own clock.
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

function cohortSeed() {
  const base = ny('2027-01-05T10:00:00');
  return {
    ...U('admin', { createdAt: ny('2026-10-01T09:00:00') }),
    // Week of 2026-12-28: both mature, both created before the first observed timestamp.
    ...U('boundary', { createdAt: ny('2027-01-02T09:00:00'), features: { export_print: 1 }, firstExportAt: ny('2027-01-02T10:00:00') }),
    ...U('preboundary', { createdAt: ny('2026-12-30T09:00:00'), aiUsed: true }),
    // Week of 2027-01-04: mature and timed-eligible.
    ...U('a_day3', { createdAt: base, aiUsed: true, firstAiAt: base + 3 * 86400000 }),
    ...U('c_flag_no_ts', { createdAt: base, aiUsed: true }),
    ...U('e_nothing', { createdAt: base }),
    ...U('h_corrupt', { createdAt: base, aiUsed: true, firstAiAt: 'abc' }),
    // Week of 2027-01-11: one mature (Jan 12), one still pending (Jan 13).
    ...U('m_mature', { createdAt: ny('2027-01-12T09:00:00') }),
    ...U('n_young', { createdAt: ny('2027-01-13T09:00:00') }),
    // Week of 2027-01-18: all pending.
    ...U('p_young', { createdAt: ny('2027-01-19T09:00:00') }),
    'profile:boundary@example.test': { company: 'Acme' },
    'sentry:latest': { overallStatus: 'ok', checkedAt: FAKE_NOW - 3600000, selfLatencyMs: 5, checks: [{ name: 'bls', status: 'ok', latencyMs: 40, message: 'API reachable', checkedAt: FAKE_NOW - 3600000 }] },
    [`sentry:incident:${FAKE_NOW - 2 * 3600000}:bls`]: { service: 'bls', status: 'fail', message: 'HTTP 503', detectedAt: FAKE_NOW - 2 * 3600000, lastSeenAt: FAKE_NOW - 2 * 3600000, resolvedAt: null },
  };
}

// cohortSeed plus known coverage data (10 users):
//  admin created 2026-09-18 (after firstTouch code date 09-15, before a 09-20 deploy)
//  firstTouch: admin, a_day3, m_mature   features: boundary, c_flag_no_ts   onboarding: a_day3
// Expected:  firstTouch unverified 3/10 = 30%; verified (09-20, cohort 09-21) 2/9 = 22.2%
//            feature events unverified 2/10 = 20%; onboarding answers verified (08-27) 1/10 = 10%
function rolloutSeed() {
  const s = cohortSeed();
  const set = (e, o) => { s['user:' + e + '@example.test'] = { ...s['user:' + e + '@example.test'], ...o }; };
  set('admin', { createdAt: ny('2026-09-18T09:00:00'), firstTouch: { ch: 'search' } });
  set('a_day3', { firstTouch: { ch: 'social' } });
  set('m_mature', { firstTouch: { ch: 'direct' } });
  set('c_flag_no_ts', { features: { ai_tailor: 1 } });
  s['onboarding:a_day3@example.test'] = { stage: 'Actively applying' };
  return s;
}
const covCells = (page) => page.$$eval('#q-coverage tbody tr', trs => Object.fromEntries(trs.map(tr => [tr.querySelector('th').textContent,
  [...tr.querySelectorAll('td')].slice(1, 4).map(td => td.textContent.trim())])));

async function openAdmin(t, seed, ctl, opts = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'applio-adminstates-'));
  let src = opts.workerSrc || readFileSync(join(ROOT, 'worker', 'worker.js'), 'utf8');
  if (opts.verified) {
    const marker = 'const ANALYTICS_DEPLOY_VERIFIED = {};';
    assert.ok(src.includes(marker));
    src = src.replace(marker, 'const ANALYTICS_DEPLOY_VERIFIED = ' + JSON.stringify(opts.verified) + ';');
  }
  writeFileSync(join(dir, 'w.mjs'), src);
  const worker = (await import(pathToFileURL(join(dir, 'w.mjs')).href)).default;
  Date.now = () => FAKE_NOW; t.after(() => { Date.now = realNow; });
  const env = { JWT_SECRET: SECRET, ALLOWED_ORIGIN: '*', HIREFLOW_KV: memKV(seed) };
  const token = await sign({ email: 'admin@example.test', role: 'admin', exp: Math.floor(FAKE_NOW / 1000) + 3600 });   // the worker checks expiry on its own (frozen) clock
  const { chromium } = await import(pathToFileURL(join(ROOT, 'node_modules/playwright/index.mjs')).href);
  const browser = await chromium.launch({ executablePath: exe });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: opts.viewport || { width: 1280, height: 900 }, acceptDownloads: true, timezoneId: opts.timezoneId || 'America/New_York', ...(process.env.ADMIN_SHOTS && !opts.normalMotion ? { reducedMotion: 'reduce' } : {}) });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  const calls = [];
  await page.route('**/*', async (route) => {
    const req = route.request(), url = req.url();
    if (url.startsWith(API)) {
      const path = new URL(url).pathname;
      calls.push(req.method() + ' ' + path);
      const c = ctl[path];
      if (c && c.hold) await c.hold;
      if (c && c.respond) { const o = c.respond(); return route.fulfill({ status: o.status, headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' }, body: typeof o.body === 'string' ? o.body : JSON.stringify(o.body) }); }
      if (c && c.fail) return route.fulfill({ status: 500, headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' }, body: JSON.stringify({ error: 'synthetic failure' }) });
      const res = await worker.fetch(new Request(url, { method: req.method(), headers: req.headers(), body: ['GET', 'HEAD'].includes(req.method()) ? undefined : req.postData() }), env);
      return route.fulfill({ status: res.status, headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' }, body: await res.text() });
    }
    if (url.startsWith('file:')) return route.continue();
    return route.fulfill({ status: 204, body: '' });
  });
  await page.addInitScript(tk => { localStorage.setItem('hf_token', tk); }, token);
  if (opts.initScript) await page.addInitScript(opts.initScript);
  if (opts.clock) await page.clock.install({ time: FAKE_NOW });   // browser clock in step with the worker's
  await page.goto(pathToFileURL(join(ROOT, 'admin.html')).href + (opts.view ? '#' + opts.view : ''));
  return { page, errors, calls, env };
}
// The console shows one view at a time. Open one the way a user does (its sidebar link) and wait until it is displayed.
async function showView(page, id) {
  await page.evaluate(v => { const a = document.querySelector('#admin-nav a[href="#' + v + '"]'); if (a) a.click(); else location.hash = '#' + v; }, id);
  await page.waitForFunction(v => { const el = document.getElementById(v); return !!el && !el.hidden && !!el.closest('[data-view]') && !el.closest('[data-view]').hidden; }, id);
}
const skip = exe ? false : 'no local Chromium; set PDF_CHROMIUM';
// Optional screenshots for a visual check: ADMIN_SHOTS=<dir>.
const shot = async (page, sel, name) => {
  if (!process.env.ADMIN_SHOTS) return;
  const el = page.locator(sel).first();
  await el.evaluate(e => e.scrollIntoView({ block: 'start' }));
  await page.waitForTimeout(900);   // let scroll-reveal transitions finish
  await page.screenshot({ path: join(process.env.ADMIN_SHOTS, name + '.png') });
};

test('slow and failing sections: placeholders, never zeros; errors name the section; retry recovers; stale data is labeled', { skip }, async (t) => {
  let release; const hold = new Promise(r => { release = r; });
  const ctl = { '/admin/analytics': { hold }, '/admin/testimonials': { fail: true } };
  const { page, errors, calls } = await openAdmin(t, cohortSeed(), ctl);
  await page.waitForFunction(() => /waiting on/.test(document.getElementById('asof').textContent), null, { timeout: 15000 });
  assert.match(await page.textContent('#asof'), /waiting on Overview, growth, profile and data quality/);
  await shot(page, '#admin-title', 'loading-title'); await shot(page, '#pob-has-company >> xpath=ancestor::section[1]', 'loading-profile');
  assert.equal(await page.textContent('#pob-has-company'), '-', 'loading is not shown as 0');
  assert.equal(await page.textContent('#tst-count'), 'Unavailable', 'failed testimonials are not "none"');
  assert.match(await page.textContent('#testimonials-body'), /Could not load testimonials/);
  assert.equal(/No testimonial/.test(await page.textContent('#testimonials-body')), false);

  release();
  await page.waitForFunction(() => document.getElementById('pob-has-company').textContent !== '-', null, { timeout: 15000 });
  assert.equal(await page.textContent('#pob-has-company'), '1', 'real value after load');
  await page.waitForFunction(() => /Refresh incomplete/.test(document.getElementById('asof').textContent));
  const err1 = await page.textContent('#refresh-error');
  assert.match(err1, /Testimonials: synthetic failure \(no data loaded\)/);

  // Analytics now fails after a good load: values stay, labeled with their time.
  ctl['/admin/analytics'] = { fail: true };
  ctl['/admin/testimonials'] = {};
  await page.click('#refresh-error button');
  await page.waitForFunction(() => /Overview, growth, profile and data quality: synthetic failure \(showing data from/.test(document.getElementById('refresh-error').textContent), null, { timeout: 15000 });
  assert.equal(await page.textContent('#pob-has-company'), '1', 'previous data kept, not zeroed');
  assert.match(await page.textContent('#testimonials-body'), /No testimonial records\./, 'a successful empty result is labeled as such');
  assert.ok(calls.filter(c => c === 'GET /admin/analytics').length >= 2, 'retry issued a new request');
  assert.deepEqual(errors, []);
});

test('analytics failing on first load: profile says unavailable, not 0', { skip }, async (t) => {
  const { page, errors } = await openAdmin(t, cohortSeed(), { '/admin/analytics': { fail: true } });
  await page.waitForFunction(() => /Refresh incomplete/.test(document.getElementById('asof').textContent), null, { timeout: 15000 });
  assert.equal(await page.textContent('#pob-has-company'), 'unavailable');
  assert.match(await page.textContent('#refresh-error'), /\(no data loaded\)/);
  assert.deepEqual(errors, []);
});

test('stale monitoring report: status unknown, open record not "ongoing" or "healthy"', { skip }, async (t) => {
  const { page } = await openAdmin(t, cohortSeed(), {});
  await page.waitForFunction(() => document.querySelectorAll('#sentry-incidents .sg-row').length > 0, null, { timeout: 15000 });
  assert.equal(await page.textContent('#sentry-overall-pill'), 'STATUS UNKNOWN');
  assert.match(await page.textContent('#sentry-last-check'), /too old to show current status/);
  const inc = await page.textContent('#sentry-incidents');
  assert.match(inc, /Open record; current status unknown/);
  assert.match(await page.textContent('#sentry-incident-count'), /current status is unknown/);
  const card = await page.textContent('#sentry-grid .sentry-card');
  assert.match(card, /Last reported: Healthy/, 'a stale card is not presented as healthy now');
  assert.equal(await page.$eval('#sentry-grid .sc-dot', d => getComputedStyle(d).backgroundColor), 'rgb(100, 116, 139)', 'gray, not green');
  assert.match(await page.textContent('#sentry-last-check'), /; 1h ago, too old/, 'age from the server report, not the browser clock');
  await shot(page, '#sentry-overall-pill >> xpath=ancestor::section[1]', 'sentry-stale');
});

test('cohort table and CSV: any-time vs recorded 7-day share, pending, before-boundary and unknown cases', { skip }, async (t) => {
  const { page, errors } = await openAdmin(t, cohortSeed(), {}, { view: 'quality' });
  await page.waitForFunction(() => document.querySelectorAll('#q-cohorts tbody tr').length >= 4, null, { timeout: 15000 });
  const rows = await page.$$eval('#q-cohorts tbody tr', trs => Object.fromEntries(trs.map(tr => [tr.querySelector('th').innerText, [...tr.querySelectorAll('td')].map(td => td.innerText.replace(/\s+/g, ' ').trim())])));
  const head = await page.$$eval('#q-cohorts thead th', ths => ths.map(th => th.textContent.trim()));
  assert.deepEqual(head, ['Week of', 'Signups', 'Used AI or exported, any time', 'Exported, any time', 'Recorded activation, days 0-7', 'Returned, days 1-7']);
  assert.match(rows['2027-01-04'][3], /^1 of 4 \(at least 25%\) 2 timing unknown, 1 no record$/);
  assert.match(rows['2027-01-04'][1], /^3 \(75%\)$/, 'any-time column is separate');
  assert.match(rows['2026-12-28'][3], /unknown no mature signups after the earliest first-use timestamp/);
  assert.doesNotMatch(rows['2026-12-28'][3], /no first-use timestamp observed yet/, 'timestamps exist: not the "none observed" case');
  assert.match(rows['2027-01-11'][3], /^0 of 1 \(at least 0%\) 1 no record 1 still pending$/);
  assert.match(rows['2027-01-18'][3], /^pending$/);
  assert.match(rows['2027-01-18'][4], /^pending$/);
  const note = await page.textContent('#q-cohort-note');
  assert.match(note, /only exist going forward/);
  assert.match(note, /not proof of no activity/);
  assert.match(note, /1 invalid timestamp\(s\) ignored/);
  assert.equal(/2026-12-28.*deploy|deployed/i.test(note), false, 'no rollout date claimed');

  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('button[data-csv="cohorts"]')]);
  const csv = readFileSync(await dl.path(), 'utf8').trim().split('\n');
  assert.equal(csv[0], 'week_start,signups,used_ai_or_exported_any_time,exported_any_time,mature,timed_eligible,recorded_activation_d7,activation_timing_unknown_d7,no_recorded_event_d7,recorded_activation_d7_share_lower_bound_pct,return_known,returned_d7,return_unknown,return_approximate');
  const byWeek = Object.fromEntries(csv.slice(1).map(l => [l.split(',')[0], l]));
  assert.equal(byWeek['2027-01-04'], '2027-01-04,4,3,0,4,4,1,2,1,25,4,0,0,4', 'no verified NY deploy: all 4 known returns approximate');
  assert.equal(byWeek['2026-12-28'], '2026-12-28,2,2,1,2,0,,,,,2,0,0,2', 'unknown is blank, not 0');
  assert.equal(byWeek['2027-01-18'], '2027-01-18,1,0,0,0,0,,,,,,,,', 'pending week has no day-based values');
  assert.equal(csv.some(l => l.includes('@')), false, 'aggregate only');
  assert.deepEqual(errors, []);
});

test('cohort table when no first-use timestamp exists yet', { skip }, async (t) => {
  const seed = { ...U('admin', { createdAt: ny('2026-10-01T09:00:00') }), ...U('x', { createdAt: ny('2027-01-05T10:00:00'), aiUsed: true }) };
  const { page } = await openAdmin(t, seed, {});
  await page.waitForFunction(() => document.querySelectorAll('#q-cohorts tbody tr').length >= 1 && !/Loading/.test(document.querySelector('#q-cohorts tbody').innerText), null, { timeout: 15000 });
  const txt = await page.textContent('#q-cohorts tbody');
  assert.match(txt, /no first-use timestamp observed yet/);
  assert.doesNotMatch(txt, /after the earliest first-use timestamp/, 'no timestamps at all: not the "none after the earliest" case');
  assert.match(await page.textContent('#q-cohort-note'), /none has been observed yet/);
});

// Minimal RFC 4180 parser for the exported files (quoted fields may hold commas).
function parseCsv(text) {
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += ch; }
    else if (ch === '"') q = true;
    else if (ch === ',') { row.push(f); f = ''; }
    else if (ch === '\n') { row.push(f); rows.push(row); row = []; f = ''; }
    else f += ch;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  const [head, ...rest] = rows;
  return { head, rows: rest.map(r => Object.fromEntries(head.map((h, i) => [h, r[i]]))) };
}
const COVERAGE_HEAD = ['field', 'cohort_start', 'writer_code_date', 'deploy_date_verified', 'deploy_date_invalid', 'eligible_users', 'with_data', 'coverage_pct', 'coverage_is_lower_bound', 'rollout_lower_bound', 'write_loss_possible', 'note'];

// A body that never finishes, like a real fetch body stream: aborting the
// request's signal errors the stream with an AbortError. Off until the test
// sets window.__stallOn (after shortening the timeout), so the first load is normal.
// Also counts the page's timeout timers (delay === API_TIMEOUT_MS) still pending.
function stallBody(spec) {
  const real = window.fetch;
  window.__stalled = {}; window.__pendingTimers = new Set();
  const st = window.setTimeout, ct = window.clearTimeout;
  window.setTimeout = function (fn, ms, ...rest) {
    if (typeof API_TIMEOUT_MS === 'undefined' || ms !== API_TIMEOUT_MS) return st.call(window, fn, ms, ...rest);
    const rec = { at: performance.now(), cleared: null, fired: null };
    const id = st.call(window, function () { window.__pendingTimers.delete(id); rec.fired = performance.now(); return fn.apply(this, arguments); }, ms, ...rest);
    rec.id = id; (window.__timerLog = window.__timerLog || []).push(rec);
    window.__pendingTimers.add(id); return id;
  };
  window.clearTimeout = function (id) {
    const rec = (window.__timerLog || []).find(r => r.id === id); if (rec && rec.cleared == null && rec.fired == null) rec.cleared = performance.now();
    window.__pendingTimers.delete(id); return ct.call(window, id);
  };
  window.fetch = function (url, init) {
    const hit = window.__stallOn && Object.keys(spec).find(p => new URL(String(url)).pathname === p);
    if (hit && spec[hit] === 'reject') {   // network failure before headers
      window.__stalled[hit] = (window.__stalled[hit] || 0) + 1;
      return Promise.reject(new TypeError('synthetic network failure'));
    }
    if (hit && spec[hit] === 'bodyerror') { // headers arrive, then the body fails at once
      window.__stalled[hit] = (window.__stalled[hit] || 0) + 1;
      const body = new ReadableStream({ start(x) { x.error(new TypeError('synthetic body failure')); } });
      return Promise.resolve(new Response(body, { status: 200, headers: { 'content-type': 'application/json' } }));
    }
    if (hit) {
      const signal = init && init.signal;
      let c;
      const body = new ReadableStream({ start(x) { c = x; x.enqueue(new TextEncoder().encode('{"partial":')); } });
      if (signal) signal.addEventListener('abort', () => c.error(new DOMException('The operation was aborted.', 'AbortError')));
      window.__stalled[hit] = (window.__stalled[hit] || 0) + 1;
      return Promise.resolve(new Response(body, { status: spec[hit], headers: { 'content-type': 'application/json' } }));
    }
    return real.apply(this, arguments);
  };
}

test('apiGet: stalled 200 and 503 bodies time out as errors; invalid JSON is an error; timers are cleaned up', { skip }, async (t) => {
  const ctl = { '/feedback/list': { respond: () => ({ status: 200, body: '<html>proxy error</html>' }) } };
  const { page, errors } = await openAdmin(t, cohortSeed(), ctl, { initScript: `(${stallBody})(${JSON.stringify({ '/admin/testimonials': 200, '/status': 503, '/admin/users': 'bodyerror', '/admin/sentry': 'reject' })});` });
  await page.waitForFunction(() => /Refresh incomplete|Updated/.test(document.getElementById('asof').textContent) && !/Refreshing/.test(document.getElementById('asof').textContent), null, { timeout: 30000 });
  assert.match(await page.textContent('#refresh-error'), /Feedback: invalid response \(not JSON\)/, 'a 200 with an HTML body is an error, not an empty list');
  assert.equal(await page.evaluate(() => window.__pendingTimers.size), 0, 'first load: every timeout timer cleared');
  await page.evaluate(() => { API_TIMEOUT_MS = 1500; window.__stallOn = true; window.__retryAt = performance.now(); });
  const started = Date.now();
  await page.click('#refresh-error button');
  await page.waitForFunction(() => /Testimonials: timed out after 2s/.test(document.getElementById('refresh-error').textContent), null, { timeout: 15000 });
  const err = await page.textContent('#refresh-error');
  assert.match(err, /Status: timed out after 2s/, 'a non-2xx response whose body stalls also times out');
  assert.match(err, /Feedback: invalid response \(not JSON\)/);
  assert.ok(Date.now() - started < 10000, 'ended by the timeout, not hung');
  assert.deepEqual(await page.evaluate(() => window.__stalled), { '/admin/testimonials': 1, '/status': 1, '/admin/users': 1, '/admin/sentry': 1 });
  // Early failures stay genuine failures with their own message, not timeouts.
  // Chromium surfaces any body-stream error as "Failed to fetch" (observed), so the
  // original message is not visible; what matters is that it is not a timeout.
  assert.match(err, /Users: Failed to fetch \(showing data from/);
  assert.match(err, /Monitoring: synthetic network failure/);
  assert.equal(/Users: timed out|Monitoring: timed out/.test(err), false);
  assert.equal(await page.textContent('#tst-count'), 'Unavailable');
  assert.notEqual(await page.textContent('#pob-has-company'), '-', 'normal JSON sections still loaded');
  assert.equal(/Refreshing/.test(await page.textContent('#asof')), false, 'not stuck refreshing');
  assert.equal(await page.evaluate(() => window.__pendingTimers.size), 0, 'timeout timers cleared after success, error and abort');
  // Exactly the two stalled requests fired their timers; every other timer was
  // cleared, so an early failure's timer cannot have fired and dropped itself.
  const log = await page.evaluate(() => window.__timerLog.filter(r => r.at >= window.__retryAt));
  assert.equal(log.filter(r => r.fired != null).length, 2, JSON.stringify(log));
  assert.equal(log.filter(r => r.cleared != null).length, log.length - 2);

  // Isolated: one early network failure and one early body failure, each timer
  // cleared well before its 1.5s deadline, error not reported as a timeout.
  for (const p of ['/admin/sentry', '/admin/users']) {
    const res = await page.evaluate(async (path) => {
      const before = window.__timerLog.length;
      let msg = null, timeout = null;
      try { await apiGet(path); } catch (e) { msg = e.message; timeout = !!e.timeout; }
      const rec = window.__timerLog[before];
      return { msg, timeout, made: window.__timerLog.length - before, clearedAfterMs: rec && rec.cleared != null ? rec.cleared - rec.at : null, fired: rec && rec.fired };
    }, p);
    assert.equal(res.made, 1, p);
    assert.equal(res.timeout, false, p + ' is not a timeout');
    assert.match(res.msg, p === '/admin/sentry' ? /^synthetic network failure$/ : /^Failed to fetch$/);
    assert.ok(res.clearedAfterMs != null && res.clearedAfterMs < 500, p + ' timer cleared before its deadline: ' + res.clearedAfterMs);
    assert.equal(res.fired, null);
  }
  assert.deepEqual(errors, []);
});
test('delete feedback: completed with lost audit, partial with lost audit, then a clean retry', { skip }, async (t) => {
  const queue = [
    { status: 200, body: { ok: true, email: 'x', deleted: ['resume', 'user'], steps: [], retained: ['profile'], auditKey: 'a', auditRecorded: false } },
    { status: 500, body: { error: 'Delete did not finish (resume: deleted, user: failed). Retry to complete it. The outcome audit entry was not saved either.', partial: true, steps: [], auditKey: 'a', auditRecorded: false } },
    { status: 200, body: { ok: true, email: 'x', deleted: ['user'], steps: [], retained: [], auditKey: 'a', auditRecorded: true } },
  ];
  const ctl = { '/admin/users/delete': { respond: () => queue.shift() } };
  const { page, errors, calls } = await openAdmin(t, cohortSeed(), ctl, { view: 'users' });
  await page.waitForSelector('#user-dir-body [data-delete-index]', { timeout: 15000 });
  const toasts = [];
  await page.exposeFunction('__toastSeen', (m) => toasts.push(m));
  await page.evaluate(() => { const o = window.toast; window.toast = function (m, opt) { window.__toastSeen((opt && opt.type) + ': ' + m); return o.apply(this, arguments); }; });
  const doDelete = async () => {
    await page.click('#user-dir-body [data-delete-index]');
    await page.waitForSelector('#delete-dialog[open]');
    await page.fill('#delete-confirm', await page.textContent('#delete-email'));
    await page.click('#delete-go');
    await page.waitForFunction((n) => true, null);
  };
  for (let i = 0; i < 3; i++) { await doDelete(); await page.waitForFunction((n) => document.querySelectorAll('.toast, [role=status]').length >= 0, i); await page.waitForTimeout(300); }
  assert.equal(calls.filter(c => c === 'POST /admin/users/delete').length, 3);
  assert.match(toasts[0], /^error: Deleted account and resume\. Kept: profile, but the outcome audit entry was not saved/);
  assert.match(toasts[1], /^error: Delete partly done: .*user: failed.*audit entry was not saved either\. Note this attempt manually\. Retry is safe/);
  assert.match(toasts[2], /^success: Deleted account and resume$/);
  assert.deepEqual(errors, []);
});

test('timezone and rollout copy: viewer in Tokyo sees the boundary in New York time; lagged verified deploys are explained', { skip }, async (t) => {
  const { page } = await openAdmin(t, rolloutSeed(), {}, { timezoneId: 'Asia/Tokyo', view: 'quality' });
  await page.waitForFunction(() => /earliest one observed/.test(document.getElementById('q-cohort-note').textContent), null, { timeout: 15000 });
  const note = await page.textContent('#q-cohort-note');
  // firstExportAt 2027-01-02 10:00 New York; must not be shown as Jan 3 (Tokyo).
  assert.match(note, /Jan 2, 2027, 10:00 AM EST \(America\/New_York\)/);
  assert.match(note, /observed boundary, not a deploy date/);
  assert.match(note, /deploy date is not verified, so every return shown is approximate/);
  const cov = await page.$$eval('#q-coverage tbody tr', trs => Object.fromEntries(trs.map(tr => [tr.querySelector('th').innerText, tr.innerText.replace(/\s+/g, ' ')])));
  assert.equal(await page.textContent('#q-coverage thead th:nth-child(2)'), 'Cohort start');
  assert.ok(Object.values(cov).every(r => /\bcode date\b/.test(r) && /at least \d.*\brollout\b/.test(r)), JSON.stringify(cov));
  assert.match(cov['First-touch channel'], /at least .*write loss/);
  assert.equal(/write loss/.test(cov['Onboarding answers saved']), false, 'separate key, no record rewrite race');
  assert.match(await page.textContent('#q-onb-cohort'), /event deploy not verified, so the event count is a lower bound/);
  // The tags are defined once, in the section Details, with each field's note.
  const det = await page.textContent('#cov-details');
  assert.match(det, /code date.*no verified deploy date.*git code date.*rollout.*created before the deploy.*write loss.*concurrent account write.*lower bound/s);
  assert.match(det, /First-touch channel\s*Captured at signup/);
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('button[data-csv="coverage"]')]);
  const { head, rows } = parseCsv(readFileSync(await dl.path(), 'utf8'));
  assert.deepEqual(head, COVERAGE_HEAD);
  const ft = rows.find(r => r.field === 'First-touch channel'), ob = rows.find(r => r.field === 'Onboarding answers saved');
  assert.deepEqual([ft.cohort_start, ft.writer_code_date, ft.deploy_date_verified, ft.deploy_date_invalid, ft.coverage_is_lower_bound, ft.rollout_lower_bound, ft.write_loss_possible],
    ['2026-09-15', '2026-09-15', '', '', 'yes', 'yes', 'yes']);
  assert.deepEqual([ob.rollout_lower_bound, ob.write_loss_possible, ob.coverage_is_lower_bound], ['yes', 'no', 'yes']);
  assert.match(ft.note, /concurrent account write/, 'note carried into the CSV, commas intact');
  const cells = await covCells(page);
  assert.deepEqual(cells['First-touch channel'].slice(0, 2), ['10', '3']);
  assert.match(cells['First-touch channel'][2], /^at least 30%/);
  assert.deepEqual(cells['Any tracked feature event'].slice(0, 2), ['10', '2']);
  assert.match(cells['Any tracked feature event'][2], /^at least 20%/);
  assert.deepEqual([ft.eligible_users, ft.with_data, ft.coverage_pct], ['10', '3', '30']);
  const fe = rows.find(r => r.field === 'Any tracked feature event');
  assert.deepEqual([fe.eligible_users, fe.with_data, fe.coverage_pct], ['10', '2', '20']);
});

test('verified deploy later than code date: cohort starts after it; write-loss caveat stays; mixed rows; earlier returns still approximate', { skip }, async (t) => {
  const { page } = await openAdmin(t, rolloutSeed(), {}, { verified: { firstTouch: '2026-09-20', onboardingAnswers: '2026-08-27', onboardingCompleteEvent: '2026-12-03', dayBucketsInNY: '2027-01-05', selfReportedSource: '2026-02-30' }, view: 'quality' });
  await page.waitForFunction(() => document.querySelectorAll('#q-cohorts tbody tr').length >= 4, null, { timeout: 15000 });
  const cov = await page.$$eval('#q-coverage tbody tr', trs => Object.fromEntries(trs.map(tr => [tr.querySelector('th').innerText, tr.innerText.replace(/\s+/g, ' ')])));
  assert.match(cov['First-touch channel'], /^First-touch channel 2026-09-21 verified deploy 2026-09-20 /);
  assert.match(cov['First-touch channel'], /at least .*write loss$/, 'verified rollout, but the field can still be lost to a race');
  assert.equal(/rollout|code date/.test(cov['First-touch channel']), false);
  assert.match(cov['Onboarding answers saved'], /2026-08-28 verified deploy 2026-08-27/);
  assert.doesNotMatch(cov['Onboarding answers saved'], /rollout|write loss|code date/, 'verified and race-free: no caveat tags');
  assert.equal(/at least/.test(cov['Onboarding answers saved']), false, 'verified and race-free: exact recorded-field coverage');
  assert.match(cov['Self-reported source'], /code date; set deploy date "2026-02-30" ignored \(invalid\)/);
  assert.match(cov['Any tracked feature event'], /\bcode date\b.*\brollout\b/, 'unverified row alongside verified ones');
  assert.match(await page.textContent('#q-onb-cohort'), /^Same cohort \(created since 2026-12-04, \d+ users\).*\(event deploy verified; cohort starts the day after it\)\./);
  const note = await page.textContent('#q-cohort-note');
  assert.match(note, /verified deployed on 2027-01-05; returns for signups on or before that day are approximate/);
  await shot(page, '#q-coverage >> xpath=ancestor::section[1]', 'coverage-verified'); await shot(page, '#q-cohorts >> xpath=ancestor::section[1]', 'cohorts-verified');
  const rows = await page.$$eval('#q-cohorts tbody tr', trs => Object.fromEntries(trs.map(tr => [tr.querySelector('th').innerText, tr.querySelectorAll('td')[4].innerText.replace(/\s+/g, ' ')])));
  assert.match(rows['2027-01-04'], /^about \d+ \(\d+(\.\d+)?%\) of \d+, approx\./, 'week includes signups on 2027-01-05: still marked approximate');
  assert.equal(/about|approximate/.test(rows['2027-01-11']), false, 'after the verified day: exact');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('button[data-csv="coverage"]')]);
  const { head, rows: csv } = parseCsv(readFileSync(await dl.path(), 'utf8'));
  assert.deepEqual(head, COVERAGE_HEAD);
  const by = Object.fromEntries(csv.map(r => [r.field, r]));
  const pick = (r) => [r.cohort_start, r.writer_code_date, r.deploy_date_verified, r.deploy_date_invalid, r.coverage_is_lower_bound, r.rollout_lower_bound, r.write_loss_possible];
  assert.deepEqual(pick(by['First-touch channel']), ['2026-09-21', '2026-09-15', '2026-09-20', '', 'yes', 'no', 'yes']);
  assert.deepEqual(pick(by['Onboarding answers saved']), ['2026-08-28', '2026-08-25', '2026-08-27', '', 'no', 'no', 'no']);
  assert.deepEqual(pick(by['Self-reported source']), ['2026-07-10', '2026-07-10', '', '2026-02-30', 'yes', 'yes', 'yes']);
  assert.deepEqual(pick(by['Any tracked feature event']), ['2026-09-03', '2026-09-03', '', '', 'yes', 'yes', 'yes']);
  const counts = (r) => [r.eligible_users, r.with_data, r.coverage_pct];
  assert.deepEqual(counts(by['First-touch channel']), ['9', '2', '22.2'], 'admin (created 09-18) leaves the verified cohort');
  assert.deepEqual(counts(by['Onboarding answers saved']), ['10', '1', '10']);
  assert.deepEqual(counts(by['Any tracked feature event']), ['10', '2', '20']);
  const cells = await covCells(page);
  assert.deepEqual(cells['First-touch channel'].slice(0, 2), ['9', '2']);
  assert.match(cells['First-touch channel'][2], /^at least 22\.2%/);
  assert.deepEqual(cells['Onboarding answers saved'].slice(0, 2), ['10', '1']);
  assert.match(cells['Onboarding answers saved'][2], /^10%$/, 'exact: no lower bound, no caveat tag');
  assert.deepEqual(cells['Any tracked feature event'].slice(0, 2), ['10', '2']);
});

test('visual: normal motion, navigate to Data quality, reveal settles fully opaque and readable; same-cohort note wraps', { skip }, async (t) => {
  const { page } = await openAdmin(t, rolloutSeed(), {}, { normalMotion: true });
  await page.waitForFunction(() => document.querySelectorAll('#q-coverage tbody tr').length >= 5, null, { timeout: 15000 });
  assert.equal(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches), false, 'normal motion');
  await page.click('text=Data quality');
  await page.waitForTimeout(1500);
  const st = await page.$eval('#q-coverage', el => {
    let op = 1, n = el; while (n && n !== document.documentElement) { op *= Number(getComputedStyle(n).opacity); n = n.parentElement; }
    const r = el.getBoundingClientRect();
    const cell = el.querySelector('tbody th'), cs = getComputedStyle(cell);
    const note = document.getElementById('q-onb-cohort');
    return { op, top: r.top, inView: r.top < innerHeight && r.bottom > 0, color: cs.color,
      noteFits: note.scrollWidth <= note.clientWidth + 1, noteLines: Math.round(note.getBoundingClientRect().height / parseFloat(getComputedStyle(note).lineHeight)) };
  });
  assert.ok(st.inView, 'coverage scrolled into view: top ' + st.top);
  assert.equal(st.op, 1, 'effective opacity after the reveal');
  assert.equal(st.color, 'rgb(255, 255, 255)', 'row label text color');
  assert.ok(st.noteFits && st.noteLines >= 2, 'note wraps instead of being clipped: ' + JSON.stringify(st));
  await shot(page, '#q-coverage', 'coverage-normal-motion');
});

// WCAG contrast of an element's text against what it is painted on, compositing
// translucent backgrounds and opacities up the tree over the page background.
const contrastOf = (page, sel) => page.$eval(sel, (el) => {
  const parse = (c) => { const m = c.match(/rgba?\(([^)]+)\)/); const v = m[1].split(',').map(Number); return [v[0], v[1], v[2], v[3] == null ? 1 : v[3]]; };
  const over = (top, bot) => [0, 1, 2].map(i => top[i] * top[3] + bot[i] * (1 - top[3])).concat(1);
  const chain = []; for (let n = el; n; n = n.parentElement) chain.push(n);
  let bg = [4, 6, 14, 1];   // body background #04060e
  for (const n of chain.reverse()) { const b = parse(getComputedStyle(n).backgroundColor); if (b[3] > 0) bg = over(b, bg); }
  let op = 1; for (let n = el; n; n = n.parentElement) op *= Number(getComputedStyle(n).opacity);
  const fg = parse(getComputedStyle(el).color); const text = over([fg[0], fg[1], fg[2], fg[3] * op], bg);
  const L = (c) => { const [r, g, b] = c.slice(0, 3).map(x => { x /= 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const a = L(text), b = L(bg); return Math.round(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)) * 100) / 100;
});

const revealed = async (page, sel) => {
  await page.$eval(sel, e => e.scrollIntoView({ block: 'center' }));
  await page.waitForFunction((q) => { let op = 1; for (let n = document.querySelector(q); n; n = n.parentElement) op *= Number(getComputedStyle(n).opacity); return op === 1; }, sel, { timeout: 5000 });
};
const pill = (page) => page.textContent('#sentry-overall-pill');
function freshSentrySeed(ageMs = 60000) {
  const seed = cohortSeed();
  seed['sentry:latest'] = { ...seed['sentry:latest'], checkedAt: FAKE_NOW - ageMs, checks: [{ name: 'bls', status: 'ok', latencyMs: 40, message: 'API reachable; quota resets at midnight UTC and this message is long enough to wrap on a narrow card', checkedAt: FAKE_NOW - ageMs }] };
  for (const k of Object.keys(seed)) if (k.startsWith('sentry:incident:')) delete seed[k];
  seed[`sentry:incident:${FAKE_NOW - 3 * 3600000}:bls`] = { service: 'bls', status: 'fail', message: 'HTTP 503', detectedAt: FAKE_NOW - 3 * 3600000, lastSeenAt: FAKE_NOW - 3 * 3600000, resolvedAt: null };
  return seed;
}

test('Sentry stale card: text contrast measured after reveal; full message visible without hover (mobile and keyboard)', { skip }, async (t) => {
  const { page } = await openAdmin(t, cohortSeed(), {}, { view: 'system' });
  await page.waitForSelector('#sentry-grid .sentry-card', { timeout: 15000 });
  await revealed(page, '#sentry-grid .sentry-card');
  for (const sel of ['#sentry-grid .sc-name', '#sentry-grid .sc-latency', '#sentry-grid .sc-msg', '#sentry-last-check']) {
    const c = await contrastOf(page, sel);
    assert.ok(c >= 4.5, sel + ' contrast ' + c);
  }
  assert.equal(await page.$eval('#sentry-grid .sentry-card', e => e.classList.contains('ok')), false, 'no health styling when stale');
  await shot(page, '#sentry-overall-pill', 'sentry-stale-contrast');
  await page.setViewportSize({ width: 375, height: 812 });
  const m = await page.$eval('#sentry-grid .sc-msg', e => ({ clipped: e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1, text: e.textContent }));
  assert.equal(m.clipped, false, 'message not clipped at 375px: ' + JSON.stringify(m));
  assert.match(m.text, /Last reported: Healthy -- API reachable/);
});

test('Sentry aging: fresh report goes stale as the tab ages and when refresh fails; clock jumps, throttled timers, newer reports and unknown ages', { skip }, async (t) => {
  const ctl = {};
  const { page, errors } = await openAdmin(t, freshSentrySeed(), ctl, { clock: true, view: 'system' });
  await page.waitForSelector('#sentry-grid .sentry-card', { timeout: 15000 });
  assert.equal(await pill(page), 'ALL SYSTEMS GO');
  assert.match(await page.textContent('#sentry-incidents'), /Open record; service healthy now/);

  // Backwards wall-clock jump of 2h: monotonic time still advances, report does not get younger.
  await page.clock.runFor(10 * 60000);                    // report now 11 min old
  await page.clock.setSystemTime(FAKE_NOW - 2 * 3600000);
  await page.clock.runFor(5 * 60000);                     // 16 min old by the monotonic clock
  assert.equal(await pill(page), 'STATUS UNKNOWN', 'backwards jump does not extend freshness');

  // A newer report replaces the old one (and its timer).
  await page.clock.setSystemTime(FAKE_NOW + 16 * 60000);
  await page.click('#refresh-btn');
  await page.waitForFunction(() => !/Refreshing/.test(document.getElementById('asof').textContent), null, { timeout: 15000 });
  // Server says the report (checked at FAKE_NOW - 1 min) is the worker's clock age; the worker clock is frozen, so 1 min.
  assert.equal(await pill(page), 'ALL SYSTEMS GO', 'newer report is current');
  await page.clock.runFor(13 * 60000);
  assert.equal(await pill(page), 'ALL SYSTEMS GO', 'old timer did not mark the newer report stale');

  // Refresh fails; the shown report keeps aging and goes stale.
  ctl['/admin/sentry'] = { fail: true };
  await page.click('#refresh-btn');
  await page.waitForFunction(() => /Monitoring: synthetic failure/.test(document.getElementById('refresh-error').textContent), null, { timeout: 15000 });
  await page.clock.runFor(2 * 60000);
  assert.equal(await pill(page), 'STATUS UNKNOWN');
  // True age is 16m; the shown age refreshes on a 30s heartbeat, so it may read 15m.
  assert.match(await page.textContent('#sentry-last-check'), /; 1[56]m ago, too old to show current status/);
  assert.match(await page.textContent('#sentry-grid'), /Last reported: Healthy/);
  const inc = await page.textContent('#sentry-incidents');
  assert.match(inc, /Open record; current status unknown/);
  assert.match(inc, /current: Unknown \(no fresh check\)/);
  assert.equal(/healthy now/.test(inc), false);
  assert.deepEqual(errors, []);
});

test('Sentry aging: suspended tab (timers did not run) is re-checked on resume; missing or non-finite age is never current', { skip }, async (t) => {
  const ctl = {};
  const { page } = await openAdmin(t, freshSentrySeed(), ctl, { clock: true, view: 'system' });
  await page.waitForSelector('#sentry-grid .sentry-card', { timeout: 15000 });
  assert.equal(await pill(page), 'ALL SYSTEMS GO');
  // Sleep: wall clock moves 40 min, no timers fire, monotonic clock did not advance.
  await page.clock.setSystemTime(FAKE_NOW + 40 * 60000);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  assert.equal(await pill(page), 'STATUS UNKNOWN', 'resume re-check uses the wall-clock elapsed time');
  // The wall clock is then corrected back; the same snapshot stays stale on focus and heartbeat.
  await page.clock.setSystemTime(FAKE_NOW + 60000);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  assert.equal(await pill(page), 'STATUS UNKNOWN', 'latched after a backwards correction');
  await page.clock.runFor(60000);
  assert.equal(await pill(page), 'STATUS UNKNOWN', 'still latched after a heartbeat');
  // Latched age is about 41m (first render happened just after install), shown floored as 40m; the
  // corrected clock would give about 2m.
  assert.match(await page.textContent('#sentry-last-check'), /; 40m ago, too old/, 'age is nondecreasing, not recomputed from the corrected clock');
  // A newer server result clears it.
  await page.click('#refresh-btn');
  await page.waitForFunction(() => document.getElementById('sentry-overall-pill').textContent === 'ALL SYSTEMS GO', null, { timeout: 15000 });

  // Freeze the browser clock (performance.now and Date) so elapsed time since a
  // render is exactly 0 and the boundary cases cannot flake on timing.
  await page.clock.pauseAt(await page.evaluate(() => Date.now()) + 1000);
  // Values are built in the page so NaN/Infinity/arrays survive (JSON would turn them into null).
  const render = (ageExpr, limitExpr) => page.evaluate(([a, l]) => {
    const age = eval(a), limit = eval(l);
    showSentry({ report: { overallStatus: 'ok', checkedAt: Date.now(), selfLatencyMs: 1, checks: [{ name: 'bls', status: 'ok', message: 'ok' }] },
      reportAgeMs: age, stale: false, staleAfterMs: limit, serviceGroups: [] });
    return [document.getElementById('sentry-overall-pill').textContent, document.getElementById('sentry-last-check').textContent];
  }, [ageExpr, limitExpr]);
  for (const bad of ['undefined', 'null', 'NaN', '-5', '"abc"', 'Infinity', '""', '"  "', '"0"', '"60000"', 'false', 'true', '[]', '[60000]', '({})']) {
    const r = await render(bad, '900000');
    assert.equal(r[0], 'STATUS UNKNOWN', 'age ' + bad);
    assert.match(r[1], /report age unknown, so current status is not shown/, 'age ' + bad);
  }
  // Legitimate ages, including zero, against the valid limit and its boundary (stale only when age > limit).
  assert.equal((await render('0', '900000'))[0], 'ALL SYSTEMS GO', 'age 0 is a real age');
  assert.equal((await render('899000', '900000'))[0], 'ALL SYSTEMS GO', 'below the limit');
  assert.equal((await render('900000', '900000'))[0], 'ALL SYSTEMS GO', 'exactly at the limit: current, like the worker (stale only when age > limit)');
  assert.equal((await render('900001', '900000'))[0], 'STATUS UNKNOWN', 'just over the limit');
  assert.equal(await page.evaluate(() => performance.now() - SENTRY_VIEW.perf), 0, 'no elapsed time leaked into the boundary check');
  // Malformed limits fall back to the 15 min default; none can widen freshness.
  for (const badLimit of ['"Infinity"', 'Infinity', '"900000"', '0', '-1', 'NaN', 'null', 'undefined', 'true', '[]', '""']) {
    assert.equal((await render('16 * 60000', badLimit))[0], 'STATUS UNKNOWN', 'limit ' + badLimit + ': 16 min is stale under the default');
    assert.equal((await render('14 * 60000', badLimit))[0], 'ALL SYSTEMS GO', 'limit ' + badLimit + ': 14 min is current under the default');
  }
  // A valid smaller limit is honored.
  assert.equal((await render('6 * 60000', '5 * 60000'))[0], 'STATUS UNKNOWN', 'valid 5 min limit');
});

// ---------------------------------------------------------------- counters vs user records

test('AI and feature counters: absent, valid zero, invalid and legacy states render distinctly; per-user counts stay visible', { skip }, async (t) => {
  // End to end: user records but no counter keys at all (what the synthetic capture fixture had).
  const seed = { ...U('a', { createdAt: FAKE_NOW - 3 * 86400000, aiUsed: true, aiUseCount: 3, aiFeatures: { tailor: 3 }, features: { download_pdf: 2 } }) };
  const { page, errors } = await openAdmin(t, seed, {});
  await page.waitForFunction(() => document.querySelector('#ai-bars .use-row'));
  const text = (sel) => page.$eval(sel, el => el.textContent.replace(/\s+/g, ' ').trim());
  let ai = await text('#ai-bars');
  assert.match(ai, /Tailor to Job1 user\s*not recorded/, 'per-user count kept, event counter marked not recorded');
  assert.doesNotMatch(ai, /No AI usage yet/);
  assert.match(ai, /from code dated 2026-07-12, deploy not verified\).*Both are lower bounds\./);
  assert.match(await text('#feature-bars'), /PDF Download1 user\s*not recorded/);
  assert.match(await text('#pay'), /total not recorded.*The total counter is not recorded\. No per-action counters are recorded\. User records show 1 user who used AI/);
  assert.doesNotMatch(await text('#pay'), /No AI activity yet/);
  assert.match(await text('#ai-repeat-card'), /100%.*1 of 1 users with a recorded AI count had 2\+ AI actions/);

  // Direct renderer checks with crafted payloads (old, partial and new).
  const render = (d, undef = []) => page.evaluate(([d, undef]) => {
    for (const [map, key] of undef) { d[map] = d[map] || {}; d[map][key] = undefined; }
    renderAiBars(d.aiByAction || {}, d.usersByFeature || {}, d);
    renderFeatureBars(d.featureUsage || {}, d.usersByNonAiFeature || {}, d.featureLast7 || {}, d);
    renderTopAI(d);
    document.getElementById('retention-grid').innerHTML = _aiRepeatCard(d);
    const t = (id) => document.getElementById(id).textContent.replace(/\s+/g, ' ').trim();
    const rows = (id) => [...document.querySelectorAll('#' + id + ' .use-row')].map(r => r.querySelector('.use-name').textContent + ' | ' + r.querySelector('.use-sub').textContent + ' | ' + r.querySelector('.use-val').textContent.replace(/\s+/g, ' ').trim());
    return { ai: t('ai-bars'), ft: t('feature-bars'), pay: t('pay'), rep: t('ai-repeat-card'), aiRows: rows('ai-bars'), ftRows: rows('feature-bars'),
      aiSeg: !!document.querySelector('#ai-bars .seg-bar'), ftSeg: !!document.querySelector('#feature-bars .seg-bar') };
  }, [d, undef]);

  // Old worker, empty maps: unknown, never "No AI activity yet" or a zero.
  let r = await render({ aiUses: 0, aiByAction: {}, usersByFeature: {}, usedAi: 0, featureUsage: {}, usersByNonAiFeature: {}, aiRepeat: 0, aiRepeatRate: 0 });
  assert.match(r.ai, /status is unknown \(older or incomplete worker response\)/);
  assert.match(r.pay, /total unknown/);
  assert.doesNotMatch(r.pay, /No AI activity yet|0 actions/);
  assert.match(r.ft, /Feature counter status is unknown/);
  assert.match(r.rep, /unavailable.*does not report the counted-user cohort/);
  assert.doesNotMatch(r.rep, /0%/);

  // Old worker, per-user count but no event key; plus positive and malformed legacy values.
  r = await render({ aiUses: 9, usedAi: 4, aiByAction: { tailor: 7, analyze: -5, improve: 2.5 }, usersByFeature: { tailor: 2, ats: 3 },
    featureUsage: { download_pdf: 4 }, usersByNonAiFeature: { download_pdf: 3, export_gdoc: 1 }, featureLast7: { download_pdf: 2 }, aiRepeat: 6, aiRepeatRate: 150 });
  assert.deepEqual(r.aiRows, ['Tailor to Job | 2 users | 7actions, unverified', 'ATS Check | 3 users | unknown', 'Resume Analysis | 0 users | invalid value', 'AI Improve | 0 users | invalid value']);
  assert.deepEqual(r.ftRows, ['PDF Download | 3 users | 4events, unverified', 'Google Docs Export | 1 user | unknown']);
  assert.equal(r.aiSeg, false, 'no proportion bar from unverified values');
  assert.match(r.pay, /9 actions, unverified/);
  assert.match(r.rep, /unavailable/, 'legacy 150% mixed-field rate is not shown');
  assert.doesNotMatch(r.rep, /150/);

  // New meta: valid zero and invalid keys with no user rows still appear; mixed valid/invalid.
  const meta = { aiTotal: 'valid', aiActions: { ats: 'valid', analyze: 'invalid', letter: 'invalid', tailor: 'valid' }, features: { export_gdoc: 'valid', export_print: 'invalid' },
    aiCodeDate: '2026-07-12', featureCodeDate: '2026-09-03', last7Features: ['download_pdf', 'export_gdoc'] };
  r = await render({ counterMeta: meta, aiUses: 7, usedAi: 2, aiByAction: { tailor: 7, analyze: -5 }, usersByFeature: { tailor: 2, ats: 1 },
    featureUsage: {}, usersByNonAiFeature: {}, featureLast7: {}, aiCounted: 2, aiRepeat: 1, aiRepeatRate: 50, aiUsedNoCount: 1, aiCountNoFlag: 0 });
  assert.deepEqual(r.aiRows, ['Tailor to Job | 2 users | 7actions', 'ATS Check | 1 user | 0actions', 'Resume Analysis | 0 users | invalid value', 'Letter Writer | 0 users | invalid value']);
  assert.deepEqual(r.ftRows, ['Google Docs Export | 0 users · 0 events last 7 days | 0events', 'Print | 0 users | invalid value']);
  assert.equal(r.aiSeg, true);
  assert.equal(r.ftSeg, false, 'all-zero valid totals draw no bar');
  assert.match(r.pay, /7 actions counted/);
  assert.match(r.rep, /^Repeat AI use \(2\+ AI actions, all time\)50%.*1 of 2 users with a recorded AI count had 2\+ AI actions, all time; not a return-visit measure\. 1 users marked as AI users have no count and are excluded\..*Lower bound\./);

  // New meta, nothing at all: genuine empty states, and an aiCounted of 0 is unknown, not 0%.
  r = await render({ counterMeta: { aiTotal: 'absent', aiActions: {}, features: {} }, aiUses: 0, usedAi: 0, aiByAction: {}, usersByFeature: {}, featureUsage: {}, usersByNonAiFeature: {}, aiCounted: 0, aiRepeat: 0, aiRepeatRate: null });
  assert.match(r.ai, /No AI activity recorded; AI counters do not exist yet/);
  assert.match(r.ft, /No feature events recorded; feature counters do not exist yet/);
  assert.match(r.rep, /unknown.*No users have a recorded per-user AI count/);
  r = await render({ counterMeta: { aiTotal: 'valid', aiActions: {}, features: {} }, aiUses: 0, usedAi: 0, aiByAction: {}, usersByFeature: {}, featureUsage: {}, usersByNonAiFeature: {}, aiCounted: 3, aiRepeat: 0, aiRepeatRate: 0 });
  assert.match(r.pay, /0 actions counted.*No AI actions recorded by the site counters or user records/, 'valid zero: scoped, not "none occurred"');
  assert.doesNotMatch(r.pay + r.ai, /No AI activity yet/);
  assert.match(r.ai, /before the counters existed, or lost writes/);
  assert.match(r.rep, /0%.*0 of 3/);
  // Positive valid total but no per-action keys and no user flags: keep the total, never "none recorded".
  r = await render({ counterMeta: { aiTotal: 'valid', aiActions: {}, features: {} }, aiUses: 12, usedAi: 0, aiByAction: {}, usersByFeature: {}, featureUsage: {}, usersByNonAiFeature: {}, aiCounted: 0, aiRepeat: 0, aiRepeatRate: null });
  assert.match(r.pay, /12 actions counted.*The total counter shows 12 AI actions\. No per-action counters are recorded\./);
  assert.match(r.ai, /The total counter shows 12 AI actions\. No per-action counters are recorded\./);
  assert.doesNotMatch(r.pay + r.ai, /No AI actions recorded/);
  // Total and per-action data described separately in mixed states (overview and detail).
  const mixed = async (aiTotal, aiActions, aiByAction, aiUses) => render({ counterMeta: { aiTotal, aiActions, features: {} }, aiUses, usedAi: 0, aiByAction, usersByFeature: {}, featureUsage: {}, usersByNonAiFeature: {} });
  r = await mixed('absent', { tailor: 'invalid' }, { tailor: -3 }, 0);
  assert.match(r.pay, /total not recorded.*The total counter is not recorded\. 1 per-action counter is invalid or unknown, so per-action counts are incomplete\./);
  assert.deepEqual(r.aiRows, ['Tailor to Job | 0 users | invalid value']);
  assert.doesNotMatch(r.pay + r.ai, /do not exist yet|No AI actions recorded/);
  r = await mixed('absent', { ats: 'valid' }, {}, 0);
  assert.match(r.pay, /The total counter is not recorded\. Per-action counters exist but read 0\./);
  assert.deepEqual(r.aiRows, ['ATS Check | 0 users | 0actions']);
  r = await mixed('valid', { tailor: 'invalid', ats: 'valid' }, { tailor: 0 }, 0);
  assert.match(r.pay, /0 actions counted.*The total counter shows 0 AI actions\. 1 per-action counter is invalid or unknown/);
  assert.doesNotMatch(r.pay, /No AI actions recorded/);
  r = await mixed('valid', { tailor: 'valid', ats: 'valid' }, { tailor: 5, ats: 2 }, 9);
  assert.match(r.pay, /Per-action counters sum to 7 while the total counter shows 9\. They are written separately and either can miss increments, so neither is exact\./);
  assert.match(r.ai, /Per-action counters sum to 7 while the total counter shows 9/);
  r = await mixed('valid', { tailor: 'valid' }, { tailor: 9 }, 9);
  assert.doesNotMatch(r.pay + r.ai, /sum to/);
  r = await mixed('valid', { tailor: 'valid' }, { tailor: 2 }, 'x');
  assert.match(r.pay, /total invalid/);
  assert.doesNotMatch(r.pay, /sum to/, 'no drift claim against an invalid total');
  r = await mixed('absent', {}, {}, 0);
  assert.match(r.pay, /No AI activity recorded; AI counters do not exist yet/, 'truly all-absent');
  // Partial meta: total key absent from meta object entirely.
  r = await render({ counterMeta: { aiActions: {}, features: {} }, aiUses: 0, usedAi: 0, aiByAction: {}, usersByFeature: {}, featureUsage: {}, usersByNonAiFeature: {} });
  assert.match(r.pay, /total unknown/);
  assert.doesNotMatch(r.pay, /No AI actions recorded/);
  // Valid metadata but the scalar total or a whole value map is missing: unknown, not 0.
  const vmeta = { aiTotal: 'valid', aiActions: { tailor: 'valid', ats: 'valid' }, features: { download_pdf: 'valid' }, last7Features: [] };
  for (const aiUses of [undefined, null]) {
    r = await render({ counterMeta: vmeta, aiUses, usedAi: 0, aiByAction: null, usersByFeature: {}, usersByNonAiFeature: {} });
    assert.match(r.pay, /total unknown/, 'aiUses ' + aiUses);
    assert.deepEqual(r.aiRows, ['Tailor to Job | 0 users | unknown', 'ATS Check | 0 users | unknown'], 'null aiByAction is not a map of zeros');
    assert.deepEqual(r.ftRows, ['PDF Download | 0 users | unknown'], 'absent featureUsage is not a map of zeros');
    assert.doesNotMatch(r.ai + r.ft, /0actions|0events/);
  }
  // Present, empty maps with valid metadata: genuine recorded zeros.
  r = await render({ counterMeta: vmeta, aiUses: 0, usedAi: 0, aiByAction: {}, usersByFeature: {}, featureUsage: {}, usersByNonAiFeature: {} });
  assert.match(r.pay, /0 actions counted/);
  assert.deepEqual(r.aiRows, ['Tailor to Job | 0 users | 0actions', 'ATS Check | 0 users | 0actions']);
  assert.deepEqual(r.ftRows, ['PDF Download | 0 users | 0events']);
  // Own keys explicitly holding null or undefined are malformed, not omitted zeros (AI and feature maps).
  r = await render({ counterMeta: vmeta, aiUses: 3, usedAi: 0, aiByAction: { tailor: null }, usersByFeature: {}, featureUsage: { download_pdf: null }, usersByNonAiFeature: {} });
  assert.deepEqual(r.aiRows, ['Tailor to Job | 0 users | invalid value', 'ATS Check | 0 users | 0actions']);
  assert.deepEqual(r.ftRows, ['PDF Download | 0 users | invalid value']);
  r = await render({ counterMeta: vmeta, aiUses: 3, usedAi: 0, aiByAction: {}, usersByFeature: {}, featureUsage: {}, usersByNonAiFeature: {} }, [['aiByAction', 'ats'], ['featureUsage', 'download_pdf']]);
  assert.deepEqual(r.aiRows, ['ATS Check | 0 users | invalid value', 'Tailor to Job | 0 users | 0actions']);
  assert.deepEqual(r.ftRows, ['PDF Download | 0 users | invalid value']);
  r = await render({ counterMeta: vmeta, aiUses: 3, usedAi: 0, aiByAction: { tailor: '4', ats: [2] }, usersByFeature: {}, featureUsage: { download_pdf: { n: 1 } }, usersByNonAiFeature: {} });
  assert.deepEqual(r.aiRows.map(x => x.split(' | ')[2]), ['invalid value', 'invalid value']);
  assert.deepEqual(r.ftRows, ['PDF Download | 0 users | invalid value']);
  // Partial / inconsistent new payloads.
  r = await render({ counterMeta: { aiTotal: 'valid', aiActions: 'oops', features: null }, aiUses: 'x', aiByAction: { tailor: 3 }, usersByFeature: {}, usersByNonAiFeature: { resume_import: 2 }, aiCounted: 2, aiRepeat: 5, aiRepeatRate: 250 });
  assert.deepEqual(r.aiRows, ['Tailor to Job | 0 users | unknown']);
  assert.deepEqual(r.ftRows, ['Resume Imported | 2 users | unknown']);
  assert.match(r.pay, /total invalid/);
  assert.match(r.rep, /unavailable.*Inconsistent/);
  assert.deepEqual(errors, []);
});

// ---------------------------------------------------------------- geo without hover; narrow tables

test('Users by country: hover-free table, scope and coverage; unavailable, empty, malformed, mixed-case and inconsistent data', { skip }, async (t) => {
  const seed = { ...U('a', { createdAt: FAKE_NOW - 86400000, geo: { country: 'US' } }), ...U('b', { createdAt: FAKE_NOW - 86400000, geo: { country: 'GB' } }), ...U('c', { createdAt: FAKE_NOW - 86400000 }) };
  const { page, errors } = await openAdmin(t, seed, {}, { view: 'growth' });
  await page.waitForSelector('#geo-table');
  const norm = (x) => x.replace(/\s+/g, ' ').trim();
  // Real worker path: 2 of 3 users located.
  assert.match(norm(await page.textContent('#geo-sub')), /^All time, each user's most recent country\. Full list in the table below\.$/);
  assert.match(norm(await page.textContent('#geo-cover')), /^2 of 3 users have a recorded country; the other 1 is not on the map\. Shares are of located users\.$/);
  assert.deepEqual(await page.$$eval('#geo-table tbody tr', trs => trs.map(tr => [...tr.cells].map(c => c.textContent))), [['United States', '1', '50%'], ['United Kingdom', '1', '50%']]);
  assert.equal(await page.getAttribute('#geo-map-svg', 'role'), 'img');
  assert.match(await page.getAttribute('#geo-map-svg', 'aria-label'), /same data is in the table below/);
  assert.equal(await page.$eval('.geo-all', d => d.open), true, 'few countries: table open by default');
  const snap = await page.locator('#geo-table').ariaSnapshot();
  assert.match(snap, /columnheader "Share of located users"/);
  assert.match(snap, /rowheader "United States"/);

  const geo = (raw, all) => page.evaluate(([raw, all]) => { renderGeoMap(raw, all); const w = document.getElementById('geo-map-wrap');
    return { text: w.textContent.replace(/\s+/g, ' ').trim(), rows: [...w.querySelectorAll('#geo-table tbody tr')].map(tr => [...tr.cells].map(c => c.textContent)), svg: !!w.querySelector('svg') }; }, [raw, all]);
  for (const raw of [null, undefined, [], 'x', 5]) {
    const r = await geo(raw, 10);
    assert.match(r.text, /Country data is unavailable in this response/, JSON.stringify(raw));
    assert.equal(r.svg, false);
  }
  let r = await geo({}, 10);
  assert.match(r.text, /No users have a recorded country yet/);
  assert.match(r.text, /0 of 10 users have a recorded country; the other 10 are not on the map/);
  r = await geo({ us: 3, US: -1, GB: '2', FR: 1.5 }, 10);
  assert.match(r.text, /All 4 country entries are malformed, so no countries are shown/);
  assert.doesNotMatch(r.text, /No users have a recorded country/);
  // Mixed case: lowercase is outside the uppercase ISO contract, so it is ignored, not merged or double counted.
  r = await geo({ US: 5, us: 2, GB: 3 }, 20);
  assert.deepEqual(r.rows, [['United States', '5', '62.5%'], ['United Kingdom', '3', '37.5%']]);
  assert.match(r.text, /8 users in the valid country entries shown; how many users lack a country is unknown\. 1 malformed country entry was ignored, so the totals may be incomplete\./);
  assert.doesNotMatch(r.text, /of 20 users|not on the map/);
  // Inconsistent alone, and inconsistent plus incomplete.
  r = await geo({ US: 8, GB: 4 }, 10);
  assert.match(r.text, /12 users counted by country, more than the 10 total users, so the counts are inconsistent/);
  r = await geo({ US: 20, zz: 1 }, 10);
  assert.match(r.text, /20 users in the valid country entries shown; how many users lack a country is unknown\. These alone exceed the 10 total users, so the counts are also inconsistent\. 1 malformed/);
  r = await geo({ US: 3 }, undefined);
  assert.match(r.text, /3 users have a recorded country \(total user count unavailable\)/);
  assert.deepEqual(errors, []);
});

test('narrow layout: coverage, cohort and directory tables become labeled row cards; ARIA associations, keyboard sort, focus and delete safeguards', { skip }, async (t) => {
  const seed = { ...rolloutSeed(), ...U('zed', { createdAt: FAKE_NOW - 5 * 86400000, name: 'Zed' }), ...U('amy', { createdAt: FAKE_NOW - 2 * 86400000, name: 'Amy' }) };
  const { page, errors, calls } = await openAdmin(t, seed, {}, { viewport: { width: 390, height: 844 }, view: 'users' });
  await page.waitForSelector('#user-dir-body tr td button[data-delete-index]');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);
  await showView(page, 'quality');
  await page.waitForSelector('#q-coverage tbody tr th');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);

  for (const id of ['q-coverage', 'q-cohorts', 'user-dir-table']) {
    await showView(page, id === 'user-dir-table' ? 'users' : 'quality');   // one view is displayed at a time
    const info = await page.$eval('#' + id, (tb) => {
      const heads = [...tb.tHead.rows[0].cells].map(c => c.textContent.replace(/[\u2195\u2191\u2193]/g, '').trim());
      const row = tb.tBodies[0].rows[0];
      const cells = [...row.cells].map((c, i) => { const r = c.getBoundingClientRect(); return { label: c.getAttribute('data-label'), head: heads[i], left: r.left, right: r.right, h: r.height, vis: r.width > 0 && r.height > 0 }; });
      const wrap = tb.closest('.table-scroll');
      return { display: getComputedStyle(row).display, cells, wrapOverflow: wrap.scrollWidth - wrap.clientWidth, rowH: row.getBoundingClientRect().height };
    });
    // Coverage/cohort cards stack label-above blocks; the directory card is a deliberate
    // 2-column grid (email and actions span both). Both are card layouts.
    assert.equal(info.display, id === 'user-dir-table' ? 'grid' : 'block', id + ' rows are cards');
    assert.equal(info.wrapOverflow <= 1, true, id + ' needs no sideways scroll');
    for (const c of info.cells) {
      assert.equal(c.label, c.head, id + ': each cell carries its column name');
      assert.ok(c.vis && c.left >= 0 && c.right <= 390, id + ' cell ' + c.head + ' inside the viewport: ' + JSON.stringify(c));
    }
  }
  // Coverage: every column (value plus caveat) visible in the first card; no tall blank row.
  await showView(page, 'quality');
  const cov = await page.$eval('#q-coverage tbody tr', tr => ({ text: tr.innerText.replace(/\s+/g, ' '), h: tr.getBoundingClientRect().height }));
  assert.match(cov.text, /2026-09-15 code date 12 3 at least 25% rollout, write loss/);
  assert.ok(cov.h < 520, 'card height ' + cov.h);

  // Accessibility tree (Chromium): table semantics survive display:block.
  const covSnap = await page.locator('#q-coverage').ariaSnapshot();
  for (const h of ['Field', 'Cohort start', 'Eligible users', 'With data', 'Coverage']) assert.match(covSnap, new RegExp('columnheader "' + h + '"'));
  assert.doesNotMatch(covSnap, /columnheader "Notes"/, 'per-field notes moved to the section Details');
  // The moved notes are reachable: keyboard-open the section Details, then read them as visible text and in the AX tree.
  assert.equal(await page.$eval('#cov-details', d => d.open), false, 'collapsed by default');
  await page.focus('#cov-details > summary');
  await page.keyboard.press('Enter');
  assert.equal(await page.$eval('#cov-details', d => d.open), true, 'Enter opens the coverage Details');
  const notesVis = (await page.innerText('#cov-notes')).replace(/\s+/g, ' ');
  assert.match(notesVis, /First-touch channel Captured at signup/);
  assert.match(notesVis, /Self-reported source Optional question; unanswered is unknown, not zero/);
  const notesAx = await page.locator('#cov-notes').ariaSnapshot();
  assert.match(notesAx, /term: First-touch channel/);
  assert.match(notesAx, /definition: Captured at signup/);
  await page.keyboard.press('Enter');
  assert.equal(await page.$eval('#cov-details', d => d.open), false, 'Enter closes it again');
  assert.match(covSnap, /rowheader "First-touch channel"/, 'visual data-label is not part of the accessible name');
  assert.match(covSnap, /- cell "12"/);
  assert.doesNotMatch(covSnap, /cell "Eligible users 12"/);
  assert.match(covSnap, /- cell "/);
  await showView(page, 'users');
  const dirSnap = await page.locator('#user-dir-table').ariaSnapshot();
  for (const h of ['Email', 'Name', 'Joined', 'Actions']) assert.match(dirSnap, new RegExp('columnheader "' + h + '[^"]*"'), 'directory header ' + h);
  assert.match(dirSnap, /row "a\*\*\*@example\.test Amy [^"]*Delete account for a\*\*\*@example\.test"/, 'row and its action share one row (emails masked by default)');
  assert.match(dirSnap, /columnheader "Joined":\n\s+- button "Joined"/, 'sort glyphs are not in the accessible name');
  assert.doesNotMatch(dirSnap, /Sort by/);
  // Chromium's computed AX tree (CDP). It exposes no explicit cell->header relation,
  // so this checks the positional model assistive tech uses for simple tables: every
  // data row exposes, in order, as many cell/rowheader nodes as there are column
  // headers, and the header row exposes every header (sortable or not).
  const cdp = await page.context().newCDPSession(page);
  for (const [name, expectHeads] of [['Coverage of each tracked field', ['Field', 'Cohort start', 'Eligible users', 'With data', 'Coverage']], ['User directory', null]]) {
    // Hidden views are not in the AX tree: display the table's view, then read the tree.
    await showView(page, expectHeads ? 'quality' : 'users');
    const { nodes } = await cdp.send('Accessibility.getFullAXTree');
    const byId = new Map(nodes.map(n => [n.nodeId, n]));
    const role = (n) => n && n.role && n.role.value;
    const kids = (n) => (n.childIds || []).map(id => byId.get(id)).filter(Boolean).flatMap(c => c.ignored || role(c) === 'generic' || role(c) === 'none' ? kids(c) : [c]);
    const axTable = (name) => nodes.find(n => role(n) === 'table' && n.name && n.name.value === name);
    const tbl = axTable(name) || nodes.find(n => role(n) === 'table' && kids(n).some(g => kids(g).some(r => kids(r).some(c => c.name && /^Email/.test(c.name.value)))));
    assert.ok(tbl, 'AX table ' + name);
    const rows = kids(tbl).flatMap(g => role(g) === 'rowgroup' ? kids(g) : [g]).filter(r => role(r) === 'row');
    const headCells = kids(rows[0]).filter(c => role(c) === 'columnheader');
    const heads = headCells.map(c => c.name.value.replace(/[\u2195\u2191\u2193]/g, '').trim());
    // CDP names reflect CSS text-transform (uppercase headers); compare case-insensitively.
    if (expectHeads) assert.deepEqual(heads.map(h => h.toLowerCase()), expectHeads.map(h => h.toLowerCase()), name + ' headers in order');
    // Exact count where the columns are listed (Coverage: 5 since the Notes column moved to Details); a floor for the directory.
    if (expectHeads) assert.equal(heads.length, expectHeads.length, name + ' header count ' + heads.length);
    else assert.ok(heads.length >= 6, name + ' header count ' + heads.length);
    for (const r of rows.slice(1)) {
      const cells = kids(r).filter(c => ['cell', 'rowheader', 'gridcell'].includes(role(c)));
      assert.equal(cells.length, heads.length, name + ': row cells align with headers');
    }
  }

  // Real Tab traversal: from the directory sort control to the first row's Delete button.
  const sortBtn = page.locator('#user-dir-table thead .sort-btn').first();
  assert.ok(await sortBtn.isVisible(), 'sort controls visible on narrow screens');
  await page.locator('#user-search').click();
  let reachedSort = false, reachedDelete = false;
  for (let i = 0; i < 40 && !reachedDelete; i++) {
    await page.keyboard.press('Tab');
    const f = await page.evaluate(() => { const a = document.activeElement; const r = a.getBoundingClientRect(); const cs = getComputedStyle(a);
      return { sort: a.classList.contains('sort-btn') && !!a.closest('#user-dir-table'), del: a.hasAttribute('data-delete-index'), visible: r.width > 0 && r.height > 0, ring: cs.outlineStyle + ' ' + cs.outlineWidth, tag: a.tagName }; });
    assert.ok(f.visible, 'focused element is visible: ' + JSON.stringify(f));
    if (f.sort && !reachedSort) {
      reachedSort = true;
      assert.match(f.ring, /^solid [1-9]/, 'visible focus ring on sort: ' + f.ring);
      await page.keyboard.press('Enter');
      assert.ok(await page.$eval('#user-dir-table thead', th => !!th.querySelector('[aria-sort]')), 'keyboard sort exposes state');
    }
    if (f.del) { reachedDelete = true; assert.match(f.ring, /^solid [1-9]/, 'visible focus ring on Delete'); }
  }
  assert.ok(reachedSort && reachedDelete, 'Tab reaches sort control then a row action');

  // Row/action association and delete safeguards (synthetic; never confirmed).
  const del = page.locator(':focus');
  const label = await del.getAttribute('aria-label');
  const rowText = await del.evaluate(b => b.closest('tr').querySelector('td').textContent);
  assert.equal(label, 'Delete account for ' + rowText);
  const box = await del.boundingBox();
  const layoutH = await del.evaluate(b => b.offsetHeight);
  assert.ok(box.x >= 0 && box.x + box.width <= 390 && layoutH >= 44, 'action reachable and tappable: ' + JSON.stringify({ ...box, layoutH }));
  const idx = await del.getAttribute('data-delete-index');
  await page.keyboard.press('Enter');
  await page.waitForSelector('#delete-dialog[open]');
  assert.equal(await page.isDisabled('#delete-go'), true);
  await page.fill('#delete-confirm', 'not-the-email@example.test');
  assert.equal(await page.isDisabled('#delete-go'), true, 'wrong email keeps delete disabled');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.getElementById('delete-dialog').open);
  assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.getAttribute('data-delete-index')), idx, 'focus returns to the same Delete button after cancel');
  assert.equal(calls.filter(c => /delete/.test(c)).length, 0, 'no delete request sent');
  assert.deepEqual(errors, []);
});

// ---------------------------------------------------------------- rates, incidents, tall-card reveal

test('activation, return and WAU/MAU rates: valid, empty, contradictory, missing and inconsistent payloads render truthfully', { skip }, async (t) => {
  const { page, errors } = await openAdmin(t, { ...U('a', { createdAt: FAKE_NOW - 86400000 }) }, {}, { view: 'engagement' });
  await page.waitForSelector('#return-card');
  const render = (d) => page.evaluate((d) => {
    d = Object.assign({ dailyBreakdown: [], reportTimezone: 'America/New_York', activityCodeDate: '2026-07-12' }, d);
    renderActivation(d); renderRetention(d);
    const t = (sel) => document.querySelector(sel).textContent.replace(/\s+/g, ' ').trim();
    return { act: t('#alloc .center'), ret: t('#return-card'), stick: t('#stick-card'), wcard: t('#wau-card'),
      // The duplicate WAU card and the uncalibrated-target card were removed from the Overview.
      removed: ['#cash', '#goals'].filter(q => document.querySelector(q)), target: /dashboard target|uncalibrated/.test(document.body.textContent) };
  }, d);
  // Valid.
  let r = await render({ total: 141, activated: 109, activationRate: 77.3, returning: 110, returnObserved: 141, returnEligible: 141, returnUntracked: 0, returnLegacy: 0, returnRate: 78, wau: 55, mau: 91, stickiness: 60.4, activeToday: 12, usedAi: 80, exportedUsers: 75, dormant: 25 });
  // No activationSignals in this payload: the legacy source, labeled as such.
  assert.match(r.act, /^77\.3%109 of 141 with recorded AI or export \(legacy count\)$/);
  assert.deepEqual(r.removed, []);
  assert.equal(r.target, false, 'no uncalibrated activation target anywhere on the page');
  assert.match(r.ret, /^Recorded return rate78%.*110 of 141 tracked users have 2\+ recorded active days, all time \(lower bound\)\..*Tracking may have started after signup and writes can be lost, so users below 2 days are not proven non-returners.*users created since 2026-07-12, the git date the day tracker was added \(not a verified deploy date\)/);
  assert.doesNotMatch(r.ret, /Excluded/);
  assert.match(r.stick, /60\.4%.*55 weekly of 91 monthly active users \(last 7 and 30 America\/New_York days, today partial\)\./);
  assert.match(r.wcard, /55.*last 7 America\/New_York days \(today partial\)\. 12 active today/);
  // (0,0): empty cohort, unknown not 0%.
  r = await render({ total: 0, activated: 0, activationRate: null, returning: 0, returnObserved: 0, returnRate: null, wau: 0, mau: 0, stickiness: null, activeToday: 0 });
  assert.match(r.act, /unknown.*no users yet/);
  assert.match(r.ret, /unknown.*Unknown: no tracked users/);
  assert.match(r.stick, /unknown.*no monthly active users/);
  assert.doesNotMatch(r.act + r.ret + r.stick, /\b0%/);
  // (1,0): contradictory.
  r = await render({ total: 0, activated: 1, activationRate: 0, returning: 1, returnObserved: 0, returnRate: 0, wau: 1, mau: 0, stickiness: 0 });
  for (const k of ['act', 'ret', 'stick']) assert.match(r[k], /inconsistent fields in the response/, k);
  assert.doesNotMatch(r.ret + r.stick, /0%/);
  // Valid zero over a positive denominator stays 0%.
  r = await render({ total: 5, activated: 0, activationRate: 0, returning: 0, returnObserved: 5, returnRate: 0, wau: 0, mau: 4, stickiness: 0, activeToday: 0 });
  assert.match(r.act, /^0%0 of 5 with recorded AI or export \(legacy count\)$/);
  assert.match(r.ret, /^Recorded return rate0%.*0 of 5 tracked users/);
  assert.match(r.stick, /0%.*0 weekly of 4 monthly/);
  // Missing / invalid / partial (old worker without numerators).
  for (const bad of [{}, { returnObserved: '141', returning: 110, returnRate: 78 }, { total: 141, returning: 110, returnRate: 78 }, { returnObserved: 141, returning: 110 }, { returnObserved: 141, returning: -1, returnRate: 0 }, { returnObserved: 141, returning: 1.5, returnRate: 1 }]) {
    r = await render({ wau: undefined, mau: undefined, ...bad });
    assert.match(r.ret, /unknown.*missing or invalid fields/, JSON.stringify(bad));
    assert.match(r.stick, /unknown.*missing or invalid fields/);
    assert.match(r.wcard, /^Weekly active usersunknown/);
  }
  // Rate that contradicts its own numerator/denominator.
  r = await render({ total: 100, returning: 10, returnObserved: 100, returnRate: 50, wau: 10, mau: 20, stickiness: 50, activated: 10, activationRate: 10 });
  assert.match(r.ret, /inconsistent fields/);
  assert.match(r.stick, /^Stickiness \(WAU\/MAU\)50%/);
  assert.match(r.act, /^10%/);
  // Partial tracking: excluded groups named, never counted as non-returners; cohort fields must add up.
  r = await render({ total: 22, returning: 3, returnObserved: 10, returnEligible: 14, returnUntracked: 4, returnLegacy: 6, returnUnknownCreated: 2, createdClasses: { malformed: 1, future: 0, out_of_range: 1 }, returnRate: 30 });
  assert.match(r.ret, /30%.*3 of 10 tracked users.*Excluded, not counted as non-returners: 4 in the cohort have no valid day count; 6 created earlier; 2 with a missing, malformed or future creation time \(including 1 dated before 2020: out of range and unverified, not proven invalid\)\./);
  r = await render({ total: 21, returning: 3, returnObserved: 10, returnEligible: 14, returnUntracked: 4, returnLegacy: 6, returnUnknownCreated: 1, createdClasses: { malformed: 1, future: 0, out_of_range: 0 }, returnRate: 30 });
  assert.doesNotMatch(r.ret, /before 2020/, 'seconds-scale value is malformed, not described as pre-2020');
  // Late start / partial history: a 1-day user is described as not proven a non-returner.
  r = await render({ total: 2, returning: 0, returnObserved: 2, returnEligible: 2, returnUntracked: 0, returnLegacy: 0, returnRate: 0 });
  assert.match(r.ret, /0%.*users below 2 days are not proven non-returners/);
  r = await render({ total: 20, returning: 3, returnObserved: 10, returnEligible: 15, returnUntracked: 4, returnLegacy: 5, returnRate: 30 });
  assert.match(r.ret, /inconsistent fields/);
  assert.deepEqual(errors, []);
});

test('incident history vs current state: history never implies current health; missing, malformed, contradictory and mixed groups', { skip }, async (t) => {
  const { page, errors } = await openAdmin(t, {}, {});
  await page.waitForFunction(() => typeof renderSentryIncidents === 'function' && document.getElementById('sentry-incidents'));
  const render = (data) => page.evaluate((data) => { renderSentryIncidents(data);
    const t = (id) => document.getElementById(id).textContent.replace(/\s+/g, ' ').trim();
    return { sum: t('sentry-incident-count'), rows: t('sentry-incidents') }; }, data);
  const g = (service, state, currentStatus, extra) => ({ service, state, currentStatus, incidents: 1, occurrences: 6, firstDetectedAt: FAKE_NOW - 5 * 86400000, lastSeenAt: FAKE_NOW - 5 * 86400000, lastResolvedAt: state === 'resolved' ? FAKE_NOW - 4 * 86400000 : null, lastMessage: 'HTTP 503', ...extra });
  const base = { incidentTotal: 1, retentionDays: 30, stale: false };
  // The synthetic-capture case: resolved history, no fresh check now.
  let r = await render({ ...base, serviceGroups: [g('jsearch', 'resolved', 'unknown')] });
  assert.match(r.sum, /No known active failure, but not confirmed healthy: 1 with unknown current status \(no fresh check\)\./);
  assert.doesNotMatch(r.sum, /None failing now|healthy on the latest/);
  assert.match(r.rows, /Resolved.*last recovery recorded.*current: Unknown \(no fresh check\)/);
  // Confirmed healthy now.
  r = await render({ ...base, serviceGroups: [g('kv', 'resolved', 'ok')] });
  assert.match(r.sum, /1 healthy on the latest check\./);
  assert.doesNotMatch(r.sum, /not confirmed/);
  // Active failure.
  r = await render({ ...base, serviceGroups: [g('bls', 'ongoing', 'fail', { lastResolvedAt: null })] });
  assert.match(r.sum, /1 failing on the latest check\./);
  // Mixed.
  r = await render({ ...base, incidentTotal: 5, serviceGroups: [g('a', 'ongoing', 'fail'), g('b', 'open_record_now_degraded', 'warn'), g('c', 'resolved', 'ok'), g('d', 'open_record_status_unknown', 'unconfigured'), g('e', 'resolved', 'unknown')] });
  assert.match(r.sum, /1 failing on the latest check, 1 degraded on the latest check, 1 healthy on the latest check, 1 not configured, so not checked, 1 with unknown current status \(no fresh check\)\./);
  assert.match(r.rows, /Open record; service degraded now/);
  // Stale report.
  r = await render({ ...base, stale: true, serviceGroups: [g('kv', 'open_record_status_unknown', 'unknown')] });
  assert.match(r.sum, /No fresh check, so current status is unknown for all of these services/);
  // Contradictory legacy/partial states: never "failing now" from the record alone.
  for (const [state, cur] of [['ongoing', 'unknown'], ['ongoing', undefined], ['ongoing', 'ok'], ['ongoing', 'warn'], ['unresolved_record_now_healthy', 'warn'], ['weird_state', 'ok']]) {
    r = await render({ ...base, serviceGroups: [g('x', state, cur)] });
    assert.doesNotMatch(r.sum, /failing on the latest/, state + '/' + cur);
    assert.match(r.sum, /1 service record has a state that contradicts its current check\./, state + '/' + cur);
    assert.match(r.rows, /recorded state contradicts the current check, treat as unverified/);
  }
  // Missing, null and malformed groups vs a valid empty history.
  for (const groups of [undefined, null, 'x', {}]) {
    r = await render({ ...base, serviceGroups: groups });
    assert.match(r.rows, /Incident history is unavailable in this response/, JSON.stringify(groups));
    assert.doesNotMatch(r.rows + r.sum, /No incidents|No disruptions/);
  }
  r = await render({ ...base, serviceGroups: [null, 3, { state: 'ongoing' }] });
  assert.match(r.rows, /All 3 incident groups are malformed, so incident history is unknown/);
  r = await render({ ...base, incidentTotal: undefined, serviceGroups: [g('kv', 'resolved', 'ok'), null, { service: '' }] });
  assert.match(r.sum, /^An unknown number of incident record\(s\) across 1 service\(s\).*2 malformed groups were skipped, so this list may be incomplete/);
  r = await render({ ...base, incidentTotal: 0, truncated: false, serviceGroups: [] });
  assert.match(r.rows, /No incidents in the last 30 days/, 'consistent empty history');
  r = await render({ ...base, incidentTotal: 1, serviceGroups: [] });
  assert.match(r.rows, /No incident groups in this response, but 1 incident record exists, so the history shown is incomplete\./, 'contradictory total is not hidden');
  assert.doesNotMatch(r.rows + r.sum, /No incidents|No disruptions/);
  r = await render({ ...base, serviceGroups: [g('kv', 'resolved', 'ok', { incidents: 'x', occurrences: null })] });
  assert.match(r.rows, /\? incident\(s\), \? failing check\(s\)/);
  assert.deepEqual(errors, []);
});

for (const motion of ['normal', 'reduce']) {
  test(`tall cards reveal (${motion} motion): a directory taller than 12.5 viewports renders visibly and is keyboard usable; a normal card too`, { skip }, async (t) => {
    const seed = {};
    for (let i = 0; i < 60; i++) Object.assign(seed, U('user' + String(i).padStart(2, '0'), { createdAt: FAKE_NOW - (i + 1) * 3600000, name: 'User ' + i, geo: { country: 'US', city: 'Austin' } }));
    const { page, errors } = await openAdmin(t, seed, {}, { viewport: { width: 390, height: 600 }, normalMotion: motion === 'normal', view: 'users' });
    if (motion === 'reduce') await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.waitForSelector('#user-dir-body tr td button[data-delete-index]');
    const card = page.locator('.section-card', { has: page.locator('#user-dir-table') });
    const h = await card.evaluate(el => el.getBoundingClientRect().height);
    assert.ok(h > 12.5 * 600, 'directory card is taller than 12.5 viewports: ' + h);
    await page.click('#admin-nav a[href="#users"]');
    // The nav link scrolls smoothly under normal motion; wait until scrolling settles
    // (an earlier version hit-tested while the page was still moving, at y = -8418).
    const settle = () => page.waitForFunction(() => new Promise(res => { const y = scrollY; setTimeout(() => res(scrollY === y), 150); }), null, { timeout: 10000 });
    await settle();
    assert.ok(await page.evaluate(() => { const r = document.getElementById('users').getBoundingClientRect(); return r.top < innerHeight && r.bottom > 0; }), 'Users section in view after nav');
    await page.locator('#user-dir-body tr').nth(3).evaluate(r => r.scrollIntoView({ block: 'center' }));
    await settle();
    await page.waitForTimeout(motion === 'normal' ? 1200 : 50);   // reveal transition is .7-.9s
    const st = await card.evaluate(el => ({ vis: el.classList.contains('vis'), opacity: getComputedStyle(el).opacity }));
    assert.deepEqual(st, { vis: true, opacity: '1' });
    // Pointer: the button's own center hit-tests to the button (nothing overlaps it), and a real click opens the dialog.
    const del = page.locator('#user-dir-body tr').nth(3).locator('button[data-delete-index]');
    const box = await del.boundingBox();
    assert.ok(box.y > 61 && box.y + box.height < 600, 'button inside the viewport, below the sticky nav: ' + JSON.stringify(box));
    const hit = await page.evaluate(([x, y]) => { const h = document.elementFromPoint(x, y); return h && h.hasAttribute('data-delete-index') ? h.getAttribute('aria-label') : (h && (h.id || h.className || h.tagName)); }, [box.x + box.width / 2, box.y + box.height / 2]);
    assert.equal(hit, await del.getAttribute('aria-label'), 'hit test at the button center');
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await page.waitForSelector('#delete-dialog[open]');
    assert.equal(await page.isDisabled('#delete-go'), true);
    await page.click('#delete-dialog button[value="cancel"]');
    await page.waitForFunction(() => !document.getElementById('delete-dialog').open);
    // Keyboard: Shift+Tab / Tab around the row action, with a visible ring.
    await del.focus(); await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.hasAttribute('data-delete-index')), true, 'Tab lands back on the row action');
    assert.match(await del.evaluate(b => getComputedStyle(b).outlineStyle), /solid/);
    // A normal-size card further down also reveals.
    await showView(page, 'outcomes');
    const fb = page.locator('.section-card', { has: page.locator('#fb-body') });
    await fb.scrollIntoViewIfNeeded(); await page.waitForTimeout(motion === 'normal' ? 1200 : 100);
    assert.equal(await fb.evaluate(el => el.classList.contains('vis') && getComputedStyle(el).opacity), '1');
    assert.deepEqual(errors, []);
  });
}

test('Sentry fetch-to-stale path: missing, non-array, mixed null/valid and empty-but-contradictory incident groups never read as a clean history', { skip }, async (t) => {
  let body = null;
  const ctl = { '/admin/sentry': { respond: () => ({ status: 200, body }) } };
  const fresh = { overallStatus: 'ok', checkedAt: FAKE_NOW - 60000, checks: [{ name: 'kv', status: 'ok', latencyMs: 10, message: 'ok' }] };
  const resp = (extra) => ({ report: fresh, reportAgeMs: 60000, stale: false, staleAfterMs: 900000, incidentTotal: 0, incidentsRead: 0, truncated: false, retentionDays: 30, ...extra });
  body = resp({ serviceGroups: [] });
  const { page, errors } = await openAdmin(t, {}, ctl, { clock: true, view: 'system' });
  await page.waitForSelector('#sentry-grid .sentry-card');
  const text = () => page.evaluate(() => ['sentry-incident-count', 'sentry-incidents'].map(id => document.getElementById(id).textContent.replace(/\s+/g, ' ').trim()).join(' | '));
  const kvRow = { service: 'kv', state: 'resolved', currentStatus: 'ok', incidents: 1, occurrences: 2, firstDetectedAt: FAKE_NOW - 86400000, lastSeenAt: FAKE_NOW - 86400000, lastResolvedAt: FAKE_NOW - 86000000, lastMessage: 'x' };
  const openRow = { ...kvRow, service: 'bls', state: 'unresolved_record_now_healthy', lastResolvedAt: null };
  const cases = [
    [resp({ serviceGroups: [] }), /No disruptions recorded.*No incidents in the last 30 days/, /No disruptions recorded/],
    [resp({ serviceGroups: undefined }), /Incident history unavailable/, /Incident history unavailable/],
    [resp({ serviceGroups: 'x' }), /Incident history unavailable/, /Incident history unavailable/],
    [resp({ serviceGroups: { kv: kvRow } }), /Incident history unavailable/, /Incident history unavailable/],
    [resp({ incidentTotal: 2, serviceGroups: [null, kvRow, 7] }), /2 incident record\(s\) across 1 service\(s\).*1 healthy on the latest check.*2 malformed groups were skipped/, /No fresh check, so current status is unknown.*2 malformed groups were skipped/],
    [resp({ incidentTotal: 2, serviceGroups: [openRow, null] }), /1 healthy on the latest check/, /No fresh check.*Open record; current status unknown/],
    [resp({ incidentTotal: 3, serviceGroups: [] }), /No incident groups in this response, but 3 incident records exist, so the history shown is incomplete/, /history shown is incomplete/],
    [resp({ incidentTotal: 0, truncated: true, serviceGroups: [] }), /and the read was truncated, so the history shown is incomplete/, /incomplete/],
    [resp({ incidentTotal: undefined, serviceGroups: [] }), /the record count is unknown/, /the record count is unknown/],
  ];
  for (const [b, freshRe, staleRe] of cases) {
    body = b;
    await page.evaluate(() => loadSentry());
    assert.match(await text(), freshRe, 'fresh: ' + JSON.stringify(b.serviceGroups) + ' total ' + b.incidentTotal);
    await page.clock.runFor(16 * 60000);   // report ages past 15 min in the open tab
    assert.match(await page.textContent('#sentry-overall-pill'), /STATUS UNKNOWN/);
    assert.match(await text(), staleRe, 'stale: ' + JSON.stringify(b.serviceGroups));
    assert.doesNotMatch(await text(), staleRe.source.includes('No disruptions') ? /^$/ : /No disruptions recorded/);
  }
  assert.deepEqual(errors, [], 'no renderer exceptions on malformed groups');
});

test('overview KPI strip and 7-day feature/export cards: valid, absent, invalid, legacy and missing payloads never show missing as zero', { skip }, async (t) => {
  const { page, errors } = await openAdmin(t, { ...U('a', { createdAt: FAKE_NOW - 86400000 }) }, {});
  await page.waitForSelector('#kpi-list .kpi');
  const render = (d) => page.evaluate((d) => {
    // reportDay models the current worker (rows end on it); omitted-anchor cases are tested separately.
    d = Object.assign({ dailyBreakdown: [], reportTimezone: 'America/New_York', reportDay: '2027-01-20' }, d);
    renderKpiStrip(d); renderFeatureAdoption(d); renderExportBars(d);
    // The always-on capture caveat (.l7-cav) is asserted separately as cav.
    const t = (sel) => { const el = document.querySelector(sel), cv = [...el.querySelectorAll('.l7-cav')]; cv.forEach(e => e.hidden = true);
      const x = el.innerText.replace(/\s+/g, ' ').trim(); cv.forEach(e => e.hidden = false); return x; };
    return { cav: [...document.querySelectorAll('#crypto .l7-cav, #stocks .l7-cav')].map(e => e.textContent), kpi: [...document.querySelectorAll('#kpi-list .kpi')].map(k => [...k.children].map(c => c.textContent.replace(/\s+/g, ' ').trim()).join(' | ')), feat: t('#crypto'), exp: t('#stocks') };
  }, d);
  const VP = { pdf: 'valid', gdoc: 'valid', print: 'absent' };
  const days = (exp, parts = VP) => exp.map((e, i) => {
    const p = typeof parts === 'function' ? parts(i) : parts;
    return Object.assign({ day: '2027-01-' + String(14 + i).padStart(2, '0'), exports: e }, p ? { status: { exportParts: p } } : {}); });
  const absent7 = { download_pdf: 'absent', export_gdoc: 'absent', template_select: 'absent', cover_letter_open: 'absent', interview_prep_open: 'absent', export_print: 'absent' };
  // Valid, populated.
  let r = await render({ total: 141, undatedAccounts: 0, userRecordsUnreadable: 0, last7Signups: 26, prev7Signups: 14, wau: 55, mau: 91, stickiness: 60.4, activated: 109, activationRate: 77.3,
    returning: 110, returnObserved: 140, returnEligible: 140, returnUntracked: 0, returnRate: 78.6,
    featureLast7: { download_pdf: 4, export_gdoc: 1, template_select: 3 }, dailyBreakdown: days([0, 1, 0, 2, 1, 1, 1]),
    counterMeta: { last7: { ...absent7, download_pdf: 'valid', export_gdoc: 'valid', template_select: 'valid' } } });
  assert.deepEqual(r.kpi.map(k => k.split(' | ')[0]), ['Total users', 'New signups, 7 days', 'Weekly active', 'Activation rate', 'Recorded return rate']);
  assert.match(r.kpi[0], /^Total users \| 141 \| Current account records, all time Details$/);
  assert.match(r.kpi[1], /\| 26\+12 vs prior 7 \|/);
  assert.match(r.kpi[2], /\| 5560\.4% of monthly \|/);
  assert.match(r.kpi[3], /\| 77\.3% \|/);
  assert.match(r.kpi[4], /\| 78\.6% \| 2\+ recorded active days, tracked users; not complete retention/);
  assert.match(r.feat, /^Feature usage Last 7 days 8 events recorded by daily counters/);
  assert.match(r.feat, /- Letter - Prep$/, 'absent windows show a dash, not 0');
  assert.equal(r.cav.length, 2, 'caveat rendered on both cards');
  for (const c of r.cav) assert.match(c, /a day with no counter adds nothing \(no recorded writes, not a proven zero\), concurrent writes can be lost.*lower bounds even when every day has a counter/);
  assert.match(r.exp, /^Exports 6 exports recorded Last 7 days PDF 4 Google Docs 1$/);
  assert.doesNotMatch(r.exp, /Print/, 'no print counter in the window');
  // All absent: no big zero.
  r = await render({ total: 3, featureLast7: {}, dailyBreakdown: days([0, 0, 0, 0, 0, 0, 0], { pdf: 'absent', gdoc: 'absent', print: 'absent' }), counterMeta: { last7: absent7 } });
  assert.match(r.feat, /^Feature usage Last 7 days No feature events recorded in the last 7 days: either none happened or nothing was recording\./);
  assert.match(r.exp, /^Exports No exports recorded in the last 7 days: either none happened or nothing was recording\. PDF none recorded Google Docs none recorded$/);
  // Valid zero (counter exists with "0").
  r = await render({ total: 3, featureLast7: {}, dailyBreakdown: days([0, 0, 0, 0, 0, 0, 0], { pdf: 'valid', gdoc: 'absent', print: 'absent' }), counterMeta: { last7: { ...absent7, download_pdf: 'valid' } } });
  assert.match(r.exp, /^Exports 0 exports recorded Last 7 days PDF 0 Google Docs none recorded$/);
  // Invalid.
  r = await render({ total: 3, featureLast7: { download_pdf: 2 }, dailyBreakdown: days([2, 0, 0, 0, 0, 0, 0], i => i === 0 ? { pdf: 'valid', gdoc: 'invalid', print: 'absent' } : { pdf: 'valid', gdoc: 'absent', print: 'absent' }), counterMeta: { last7: { ...absent7, download_pdf: 'valid', export_gdoc: 'invalid' } } });
  assert.match(r.feat, /1 counter has invalid values and is left out/);
  assert.match(r.exp, /^Exports 0 exports recorded Last 7 days; excludes 1 day with invalid, inconsistent, unknown or too-large counts.*Google Docs invalid$/);
  // Legacy response (no counterMeta): positive unverified, zero unknown.
  r = await render({ total: 3, featureLast7: { download_pdf: 2 }, dailyBreakdown: days([2, 0, 0, 0, 0, 0, 0], null) });
  assert.match(r.feat, /4 are unknown \(status not reported or malformed in this response\); values are unverified \(no counter status reported\)/);
  assert.match(r.exp, /^Exports 2 exports recorded Last 7 days; excludes 6 days with invalid, inconsistent, unknown or too-large counts.*PDF 2 unverified Google Docs unknown$/);
  // KPI strip: missing and inconsistent fields read as unknown with a reason, never 0.
  r = await render({ featureLast7: {}, counterMeta: { last7: absent7 } });
  assert.match(r.kpi[0], /^Total users \| unknownnot in this response \| Current account records, all time; unreadable records unknown/);
  assert.match(r.kpi[1], /undated accounts unknown/);
  assert.match(r.kpi[1], /unknownnot in this response/);
  assert.match(r.kpi[3], /unknown/);
  assert.match(r.kpi[4], /unknown/);
  assert.ok(r.kpi.every(k => !/\b0%/.test(k)));
  r = await render({ total: 5, activated: 7, activationRate: 140, wau: 9, mau: 4, stickiness: 225, last7Signups: 1, featureLast7: {}, counterMeta: { last7: absent7 } });
  assert.match(r.kpi[3], /unknown.*inconsistent/);
  assert.match(r.kpi[2], /^Weekly active \| 9 \| Recorded/, 'no WAU/MAU share when it is inconsistent');
  assert.match(r.kpi[1], /^New signups, 7 days \| 1 \| Dated current accounts/, 'no delta without a prior count');
  // Daily traffic: only valid days are plotted; absent, invalid and unknown days are gaps and named.
  const axis = (rows) => page.evaluate(async (rows) => { renderTraffic({ dailyBreakdown: rows }); await new Promise(r => requestAnimationFrame(() => r())); const f = document.getElementById('flow');
    // The full note sits in the disclosure body; the visible summary carries the window counts.
    const n = f.querySelector('#flow-note .cav-body'), ns = f.querySelector('#flow-note .cav-sum');
    return { ticks: [...f.querySelectorAll('svg text')].map(x => x.textContent).filter(x => /^\d+$/.test(x)).slice(0, 5), note: n && n.textContent, noteSum: ns && ns.textContent,
      vDots: f.querySelectorAll('.dot-v').length, aDots: f.querySelectorAll('.dot-a').length, vLines: f.querySelectorAll('.line-v').length }; }, rows);
  const day = (i) => '2026-12-' + String(i + 1).padStart(2, '0');
  const row = (i, v, vs, a, as) => ({ day: day(i), visitors: v, aiUses: a, status: { visitors: vs, aiUses: as } });
  // Explicit zeros, all valid: plotted at 0, said to be recorded 0.
  let ax = await axis(Array.from({ length: 30 }, (_, i) => row(i, 0, 'valid', 0, 'valid')));
  assert.deepEqual(ax.ticks, ['4', '3', '2', '1', '0']);
  assert.equal(ax.vDots, 30); assert.equal(ax.vLines, 1);
  assert.match(ax.note, /^Every day has a recorded count of 0\. Counts are what the daily counters stored: a valid value has the right format, but writes can be lost and counting only began once the counter code was deployed\.$/);
  assert.equal(ax.noteSum, 'Valid counters: visitors 30 of 30 days, AI uses 30 of 30. Counts are lower bounds.');
  // All absent: nothing plotted, no claim of zero.
  ax = await axis(Array.from({ length: 30 }, (_, i) => row(i, 0, 'absent', 0, 'absent')));
  assert.equal(ax.vDots + ax.aDots, 0);
  assert.match(ax.note, /^No valid daily counts in this window, so nothing is plotted\. Visitors: 0 of 30 days have a valid stored counter, 30 no counter \(none recorded: no use or not recording\)\./);
  assert.doesNotMatch(ax.note, /count of 0/);
  // All valid, nonzero: no gaps, but the capture caveat still shows (valid = format, not completeness).
  ax = await axis(Array.from({ length: 30 }, (_, i) => row(i, i + 1, 'valid', 1, 'valid')));
  assert.equal(ax.vDots, 30);
  assert.match(ax.note, /^Counts are what the daily counters stored: a valid value has the right format, but writes can be lost/);
  assert.doesNotMatch(ax.note, /verified/);
  // Mixed: valid, explicit zero, absent, malformed (worker parsed a prefix), status missing.
  const mixed = Array.from({ length: 30 }, (_, i) => row(i, i % 5 === 0 ? 0 : 3, 'valid', 2, 'valid'));
  mixed[3] = row(3, 0, 'absent', 2, 'valid'); mixed[4] = row(4, 12, 'invalid', 2, 'valid'); mixed[10] = { day: day(10), visitors: 0, aiUses: 1, status: {} };
  ax = await axis(mixed);
  assert.equal(ax.vDots, 27, 'three visitor days are gaps');
  assert.equal(ax.aDots, 29, 'one AI day is a gap (status missing)');
  assert.equal(ax.vLines, 3, 'gaps split the visitor line into runs');
  assert.deepEqual(ax.ticks, ['4', '3', '2', '1', '0'], 'the invalid 12 does not set the scale');
  assert.match(ax.note, /^Visitors: 27 of 30 days have a valid stored counter, 1 no counter \(none recorded: no use or not recording\), 1 invalid, 1 unknown \(missing or malformed in this response\)\. AI uses: 29 of 30 days have a valid stored counter, 1 unknown \(missing or malformed in this response\)\. Gaps in the lines are days without a plotted value\. Counts are what the daily counters stored: a valid value has the right format, but writes can be lost and counting only began once the counter code was deployed\.$/);
  // Legacy rows (no status): positive values unverified, zero unknown.
  ax = await axis(Array.from({ length: 30 }, (_, i) => ({ day: day(i), visitors: i === 3 ? 5 : 0, aiUses: null })));
  assert.equal(ax.vDots, 1); assert.equal(ax.aDots, 0);
  assert.deepEqual(ax.ticks, ['8', '6', '4', '2', '0']);
  assert.match(ax.note, /^Visitors: 0 of 30 days have a valid stored counter, 29 unknown \(no day status reported: 0 or missing cannot be told apart from no counter\), 1 have an unverified value \(no day status reported; may come from a malformed counter\)\. AI uses: 0 of 30 days have a valid stored counter, 30 unknown \(no day status reported/);
  // Mixed verified + legacy rows: verified and unverified are counted separately.
  ax = await axis(Array.from({ length: 30 }, (_, i) => i < 10 ? row(i, 4, 'valid', 1, 'valid') : { day: day(i), visitors: 6, aiUses: 1 }));
  assert.equal(ax.vDots, 30, 'unverified positive values are drawn');
  assert.match(ax.note, /^Visitors: 10 of 30 days have a valid stored counter, 20 have an unverified value/);
  // Daily table uses the same classification.
  const cells = await page.evaluate((rows) => { LAST_ANALYTICS = Object.assign({}, LAST_ANALYTICS, { dailyBreakdown: rows }); renderDailyBreakdown(rows);
    return [...document.querySelectorAll('#daily-tbody tr')].map(tr => [tr.cells[0].textContent, tr.cells[2].textContent.trim(), tr.cells[3].textContent.trim()]); }, mixed);
  const byDay = Object.fromEntries(cells.map(c => [c[0], c.slice(1)]));
  assert.deepEqual(byDay['12-04'], ['no counter', '2']);
  assert.deepEqual(byDay['12-05'], ['invalid', '2']);
  assert.deepEqual(byDay['12-11'], ['unknown', 'unknown']);
  assert.deepEqual(byDay['12-01'], ['0', '2']);
  // Exports column: all absent, explicit zero, mixed valid+absent, malformed part, legacy.
  const exRows = [
    { day: day(0), exports: 0, status: { visitors: 'valid', aiUses: 'valid', exportParts: { pdf: 'absent', gdoc: 'absent', print: 'absent' } }, visitors: 1, aiUses: 0 },
    { day: day(1), exports: 0, status: { visitors: 'valid', aiUses: 'valid', exportParts: { pdf: 'valid', gdoc: 'valid', print: 'valid' } }, visitors: 1, aiUses: 0 },
    { day: day(2), exports: 3, status: { visitors: 'valid', aiUses: 'valid', exportParts: { pdf: 'valid', gdoc: 'absent', print: 'absent' } }, visitors: 1, aiUses: 0 },
    { day: day(3), exports: 14, status: { visitors: 'valid', aiUses: 'valid', exportParts: { pdf: 'valid', gdoc: 'invalid', print: 'absent' } }, visitors: 1, aiUses: 0 },
    { day: day(4), exports: 2, visitors: 1, aiUses: 0 },
    { day: day(5), exports: 0, visitors: 1, aiUses: 0 },
    { day: day(6), exports: 1, status: { visitors: 'valid', aiUses: 'valid' }, visitors: 1, aiUses: 0 },
  ];
  const ex = await page.evaluate((rows) => { renderDailyBreakdown(rows);
    return { cells: Object.fromEntries([...document.querySelectorAll('#daily-tbody tr')].map(tr => [tr.cells[0].textContent, tr.cells[4].textContent.trim()])), note: document.getElementById('daily-note').textContent }; }, exRows);
  assert.deepEqual(ex.cells, { '12-01': 'no counter', '12-02': '0', '12-03': '3 (partial)', '12-04': 'invalid', '12-05': '2 (unverified)', '12-06': 'unknown', '12-07': 'unknown' });
  assert.match(ex.note, /Exports: 1 of 7 days have a valid stored counter, 1 no counter \(none recorded: no use or not recording\), 1 invalid, 1 unknown \(missing or malformed in this response\), 1 unknown \(no day status reported: 0 or missing cannot be told apart from no counter\), 1 partial \(some export types had no counter\), 1 have an unverified value/);
  // Malformed or contradictory metadata from a status-writing worker is never verified (positive and zero values).
  const V = { visitors: 'valid', aiUses: 'valid' };
  const meta = [
    ['status null', { status: null }, 'unknown', 'unknown'],
    ['status string', { status: 'ok' }, 'unknown', 'unknown'],
    ['status array', { status: ['valid'] }, 'unknown', 'unknown'],
    ['status object, no exportParts', { status: V }, 'unknown', 'unknown'],
    ['exportParts null', { status: { ...V, exportParts: null } }, 'unknown', 'unknown'],
    ['exportParts string', { status: { ...V, exportParts: 'valid' } }, 'unknown', 'unknown'],
    ['exportParts array', { status: { ...V, exportParts: ['valid', 'valid', 'valid'] } }, 'unknown', 'unknown'],
    ['exportParts missing key', { status: { ...V, exportParts: { pdf: 'valid', gdoc: 'valid' } } }, 'unknown', 'unknown'],
    ['exportParts bad string', { status: { ...V, exportParts: { pdf: 'ok', gdoc: 'valid', print: 'valid' } } }, 'unknown', 'unknown'],
    ['all absent but positive', { status: { ...V, exportParts: { pdf: 'absent', gdoc: 'absent', print: 'absent' } } }, 'inconsistent', 'no counter'],
    ['all valid, value not a count', { status: { ...V, exportParts: { pdf: 'valid', gdoc: 'valid', print: 'valid' } }, exports: '3' }, 'inconsistent', 'inconsistent'],
  ];
  for (const [label, extra, posText, zeroText] of meta) {
    for (const [val, want] of [[4, posText], [0, zeroText]]) {
      const rowX = Object.assign({ day: day(0), visitors: 1, aiUses: 0, exports: val }, extra);
      const got = await page.evaluate((rows) => { renderDailyBreakdown(rows); renderExportBars({ dailyBreakdown: rows, featureLast7: {} });
        return { cell: document.querySelector('#daily-tbody tr').cells[4].textContent.trim(), card: document.getElementById('stocks').innerText.replace(/\s+/g, ' ').trim() }; }, [rowX]);
      assert.equal(got.cell, want, label + ' exports=' + val);
      assert.doesNotMatch(got.cell, /^\d/, label + ': never shown as a verified number');
    }
  }
  // Visitors with malformed status, positive and zero: never plotted.
  for (const st of [null, 'ok', ['valid'], {}, { visitors: 'yes' }, { visitors: 'absent' }]) {
    ax = await axis(Array.from({ length: 30 }, (_, i) => ({ day: day(i), visitors: i % 2 ? 5 : 0, aiUses: 0, status: st })));
    assert.equal(ax.vDots, 0, JSON.stringify(st));
  }
  assert.doesNotMatch(ex.note, /verified count/);
  assert.match(ex.note, /Counts are what the daily counters stored/);
  assert.match(ex.note, /"partial" = some export types had no counter that day, so the sum covers only the recorded types\./);
  // Momentum card: percent change only against a nonzero baseline; dated signups among current accounts.
  const mom = (d) => page.evaluate((d) => { renderMomentum(Object.assign({ dailyBreakdown: [] }, d)); return document.getElementById('ret').innerText.replace(/\s+/g, ' ').trim(); }, d);
  const W = 'Last 7 calendar days, today partial';
  const C = 'Dated signups among current accounts; deleted accounts are not counted';
  assert.equal(await mom({ last7Signups: 26, prev7Signups: 14, undatedAccounts: 0, userRecordsUnreadable: 0 }), `New signups ↗ 85.7% 26 +12 ${W} · 14 in the 7 days before ${C}.`);
  assert.equal(await mom({ last7Signups: 3, prev7Signups: 0, undatedAccounts: 0, userRecordsUnreadable: 0 }), `New signups no dated signups before 3 +3 ${W} · 0 in the 7 days before ${C}.`);
  assert.equal(await mom({ last7Signups: 0, prev7Signups: 0, undatedAccounts: 0, userRecordsUnreadable: 0 }), `New signups no dated signups either week 0 0 ${W} · 0 in the 7 days before ${C}.`);
  assert.equal(await mom({ last7Signups: 0, prev7Signups: 0, undatedAccounts: 2, userRecordsUnreadable: 1 }), `New signups no dated signups either week 0 0 ${W} · 0 in the 7 days before ${C}. 2 accounts have no usable creation date and are in no day; 1 user record was unreadable.`);
  assert.equal(await mom({ last7Signups: 5, prev7Signups: 0, undatedAccounts: 1, userRecordsUnreadable: 0 }), `New signups no dated signups before 5 +5 ${W} · 0 in the 7 days before ${C}. 1 account has no usable creation date and is in no day.`);
  assert.equal(await mom({ last7Signups: 1, prev7Signups: 4, undatedAccounts: 0, userRecordsUnreadable: 0 }), `New signups ↘ 75% 1 -3 ${W} · 4 in the 7 days before ${C}.`);
  // Older response: no undated count, and the deprecated sentinel signupTrend is ignored.
  assert.equal(await mom({ last7Signups: 3, prev7Signups: 0, signupTrend: 100 }), `New signups no dated signups before 3 +3 ${W} · 0 in the 7 days before ${C}. Undated accounts unknown (not reported in this response); unreadable records unknown (not reported in this response).`);
  assert.equal(await mom({ last7Signups: 0, prev7Signups: 0, signupTrend: 0, signupTrendPct: null, signupTrendBasis: 'both_zero', undatedAccounts: 0, userRecordsUnreadable: 0 }), `New signups no dated signups either week 0 0 ${W} · 0 in the 7 days before ${C}.`);
  assert.equal(await mom({ last7Signups: 2 }), `New signups change unknown 2 ${W} · unknown in the 7 days before ${C}. Undated accounts unknown (not reported in this response); unreadable records unknown (not reported in this response).`);
  assert.equal(await mom({ prev7Signups: '4', last7Signups: null }), `New signups change unknown unknown ${W} · unknown in the 7 days before ${C}. Undated accounts unknown (not reported in this response); unreadable records unknown (not reported in this response).`);
  for (const d of [{ last7Signups: 3, prev7Signups: 0, signupTrend: 100 }, { last7Signups: 0, prev7Signups: 0, signupTrend: 0 }, { last7Signups: 2 }]) assert.doesNotMatch(await mom(d), /\d%/, JSON.stringify(d));
  // Details links are keyboard-reachable and point at sections that exist.
  const hrefs = await page.$$eval('#kpi-list a.kpi-link', as => as.map(a => [a.getAttribute('href'), !!document.querySelector(a.getAttribute('href')), a.getAttribute('aria-label')]));
  assert.equal(hrefs.length, 5);
  assert.ok(hrefs.every(([, exists, label]) => exists && /: details$/.test(label)), JSON.stringify(hrefs));
  // Assistive-technology reading: Chromium's accessibility tree (names and order), not visual text.
  await render({ total: 141, last7Signups: 26, prev7Signups: 14, wau: 55, mau: 91, stickiness: 60.4, activated: 109, activationRate: 77.3,
    returning: 110, returnObserved: 140, returnEligible: 140, returnUntracked: 0, returnRate: 78.6,
    featureLast7: { download_pdf: 4, export_gdoc: 1, template_select: 3 }, dailyBreakdown: days([0, 1, 0, 2, 1, 1, 1]),
    counterMeta: { last7: { ...absent7, download_pdf: 'valid', export_gdoc: 'valid', template_select: 'valid' } } });
  const kpiAx = await page.locator('#kpi-strip').ariaSnapshot();
  for (const line of ['- heading "Key figures" [level=3]', '- term: Total users', '- definition: "141"', '- term: New signups, 7 days', '- definition: 26 +12 vs prior 7',
    '- definition: 55 60.4% of monthly', '- definition: 77.3%', '- definition: 78.6%', 'link "Recorded return rate: details"'])
    assert.ok(kpiAx.includes(line), 'KPI AX missing ' + JSON.stringify(line) + '\n' + kpiAx);
  const order = ['Total users', 'New signups, 7 days', 'Weekly active', 'Activation rate', 'Recorded return rate'].map(x => kpiAx.indexOf('term: ' + x));
  assert.deepEqual([...order].sort((a, b) => a - b), order, 'terms read in visual order');
  const featAx = await page.locator('#crypto').ariaSnapshot();
  assert.match(featAx, /- heading "Feature usage" \[level=2\]\n  - text: Last 7 days\n  - paragraph: 8 events recorded by daily counters\n/);
  assert.doesNotMatch(featAx, /8events/);
  const cdp = await page.context().newCDPSession(page);
  const { nodes } = await cdp.send('Accessibility.getFullAXTree');
  const names = nodes.filter(x => !x.ignored && x.name && x.name.value).map(x => x.name.value);
  assert.ok(!names.some(n => /\d(events|vs prior|of monthly)/.test(n)), 'no run-together numbers in AX names');
  const expAx = await page.locator('#stocks').ariaSnapshot();
  assert.match(expAx, /- heading "Exports" \[level=2\]\n  - paragraph: 6 exports recorded\n  - paragraph: Last 7 days\n[\s\S]*PDF[\s\S]*4[\s\S]*Google Docs[\s\S]*1/);
  assert.deepEqual(errors, []);
});

test('signup scope and growth chart: dated current accounts only, undated/unreadable named, daily counter gaps never plotted as 0', { skip }, async (t) => {
  const usersBody = { users: [{ email: 'a@example.test', createdAt: FAKE_NOW - 86400000 }], total: 1, unreadable: 2 };
  const { page, errors } = await openAdmin(t, { ...U('a', { createdAt: FAKE_NOW - 86400000 }) }, { '/admin/users': { respond: () => ({ status: 200, body: usersBody }) } });
  await showView(page, 'users');
  await page.waitForSelector('#user-dir-body tr');
  assert.match(await page.textContent('#user-dir-count'), /^1–1 of 1 users · 2 unreadable records not listed$/);
  await showView(page, 'overview');   // the growth chart measures its card, so Overview must be displayed
  const day = (i) => '2026-12-' + String(i + 1).padStart(2, '0');
  const rows = Array.from({ length: 30 }, (_, i) => ({ day: day(i), signups: i % 3 === 0 ? 1 : 0, visitors: i === 5 ? 0 : 2, aiUses: 1, status: { visitors: i === 5 ? 'absent' : 'valid', aiUses: i < 2 ? 'invalid' : 'valid' } }));
  const g = (d, metric) => page.evaluate(async ([d, metric]) => {
    growthMetric = metric; renderUserGrowth(d); await new Promise(r => requestAnimationFrame(() => r()));
    const h = document.getElementById('nw'), q = (s) => h.querySelector(s);
    return { label: q('#label').textContent, summary: q('#summary').textContent, note: q('#growth-note').textContent, lines: h.querySelectorAll('.g-line').length,
      dots: h.querySelectorAll('.g-dot').length, aria: q('#chart').getAttribute('aria-label') };
  }, [d, metric]);
  const base = { dailyBreakdown: rows, total: 141, aiUses: 900, undatedAccounts: 3, userRecordsUnreadable: 1, counterMeta: { aiTotal: 'valid' } };
  let r = await g(base, 0);
  assert.equal(r.label, 'Total users');
  assert.equal(r.summary, '10 dated signups in 30 days');
  assert.equal(r.note, 'Dated signups among current accounts; deleted accounts are not counted. 3 accounts have no usable creation date and are in no day; 1 user record was unreadable.');
  assert.equal(r.lines, 1);
  r = await g({ ...base, dailyBreakdown: rows.map((x, i) => i === 3 ? { ...x, signups: '1' } : i === 4 ? { day: x.day } : x) }, 0);
  assert.equal(r.summary, '9 dated signups in 30 days; 2 days with a missing or malformed signup count (gaps)');
  assert.doesNotMatch(r.summary, /stored counter/);
  assert.equal(r.lines, 2);
  r = await g({ ...base, undatedAccounts: 0, userRecordsUnreadable: 0, dailyBreakdown: rows.map(x => ({ ...x, signups: 0 })) }, 0);
  assert.equal(r.summary, '0 dated signups in 30 days');
  assert.equal(r.note, 'Dated signups among current accounts; deleted accounts are not counted.');
  r = await g({ ...base, undatedAccounts: undefined, userRecordsUnreadable: undefined, total: undefined }, 0);
  assert.equal(r.label, 'Total users: unknown');
  assert.match(r.note, /Undated accounts unknown \(not reported in this response\); unreadable records unknown \(not reported in this response\)\.$/);
  r = await g({ ...base, undatedAccounts: '3', userRecordsUnreadable: -1 }, 0);
  assert.match(r.note, /Undated accounts unknown \(malformed in this response\); unreadable records unknown \(malformed in this response\)\.$/);
  r = await g({ ...base, undatedAccounts: 0, userRecordsUnreadable: null }, 0);
  assert.equal(r.note, 'Dated signups among current accounts; deleted accounts are not counted. Unreadable records unknown (malformed in this response).');
  // Visitors: day 6 absent is a gap that splits the line.
  r = await g(base, 2);
  assert.equal(r.summary, 'Daily peak · 2; 1 day without a valid stored counter (gaps)');
  r.inc = (await g({ ...base, dailyBreakdown: rows.map((x, i) => i === 5 ? { ...x, visitors: 2 } : x) }, 2)).aria;
  assert.match(r.inc, /Dec 6 inconsistent/, 'absent status with a positive value is inconsistent, not plotted');
  assert.equal(r.lines, 2);
  assert.match(r.note, /^Counts are what the daily counters stored/);
  assert.match(r.aria, /Dec 6 no counter/);
  // AI uses: first two days invalid; total counter invalid means the headline is unknown.
  r = await g({ ...base, counterMeta: { aiTotal: 'invalid' } }, 1);
  assert.equal(r.label, 'Total AI uses: unknown');
  assert.equal(r.summary, '28 AI uses recorded in 30 days; 2 days without a valid stored counter (gaps)');
  assert.match(r.aria, /Dec 1 invalid, Dec 2 invalid, Dec 3 1/);
  // Legacy rows (no status): zero days are unknown gaps, positive unverified.
  r = await g({ ...base, dailyBreakdown: rows.map((x, i) => ({ day: x.day, signups: 0, visitors: i === 4 ? 3 : 0, aiUses: 0 })) }, 2);
  assert.equal(r.summary, 'Daily peak · 3; 29 days without a valid stored counter (gaps)');
  assert.equal(r.lines + r.dots, 1);
  r = await g({ ...base, dailyBreakdown: rows.map(x => ({ day: x.day, signups: 0, visitors: 0, aiUses: 0, status: { visitors: 'absent', aiUses: 'absent' } })) }, 2);
  assert.equal(r.summary, 'No valid daily counts; 30 days without a valid stored counter (gaps)');
  assert.equal(r.lines + r.dots, 0);
  // KPI strip and daily table carry the same scope.
  const k = await page.evaluate((d) => { renderKpiStrip(d); LAST_ANALYTICS = d; renderDailyBreakdown(d.dailyBreakdown);
    return { kpi: [...document.querySelectorAll('#kpi-list .kpi')].slice(0, 2).map(x => x.innerText.replace(/\s+/g, ' ')), sub: document.getElementById('daily-sub').textContent, note: document.getElementById('daily-note').textContent }; },
    { ...base, last7Signups: 2, prev7Signups: 1 });
  assert.match(k.kpi[0], /Current account records, all time; 1 unreadable not included/);
  assert.match(k.kpi[1], /Dated current accounts created in the last 7 report-zone days, today partial; 3 undated not included/);
  assert.match(k.sub, /^10 dated signups in 30 days/);
  assert.match(k.note, /New users: Dated signups among current accounts; deleted accounts are not counted\. 3 accounts have no usable creation date/);
  await showView(page, 'users');
  const us = await page.evaluate((d) => { LAST_ANALYTICS = d; renderUsers(); return document.getElementById('user-stats-row').innerText.replace(/\s+/g, ' ').trim(); },
    { ...base, signupsToday: 0, last7Signups: 2, last30Signups: undefined, activated: 1, activationRate: 100, total: 1, reportTimezone: 'America/New_York' });
  assert.match(us, /^Signups today 0 Signups, 30 days unknown Calendar days in America\/New_York, today partial\. Dated signups among current accounts; deleted accounts are not counted\. 3 accounts have no usable creation date and are in no day; 1 user record was unreadable\.$/i);
  assert.deepEqual(errors, []);
});

test('directory load states: empty vs populated, older/malformed unreadable count, malformed users, failure then retry, filter vs global skipped count', { skip }, async (t) => {
  let resp = { status: 200, body: { users: [], total: 0, unreadable: 0 } };
  const ctl = { '/admin/users': { respond: () => resp } };
  const { page, errors } = await openAdmin(t, {}, ctl, { view: 'users' });
  const users = [{ email: 'ann@example.test', createdAt: FAKE_NOW - 86400000 }, { email: 'bob@example.test', createdAt: FAKE_NOW - 2 * 86400000 }];
  const load = async (r) => { resp = r; await page.evaluate(() => refresh()); await page.waitForFunction(() => !/Refreshing/.test(document.getElementById('asof').textContent)); };
  const count = () => page.textContent('#user-dir-count');
  await load({ status: 200, body: { users: [], total: 0, unreadable: 0 } });
  assert.equal(await count(), '0 users', 'valid empty response with a known zero');
  await load({ status: 200, body: { users, total: 2, unreadable: 0 } });
  assert.equal(await count(), '1–2 of 2 users');
  await load({ status: 200, body: { users, total: 2 } });
  assert.equal(await count(), '1–2 of 2 users · unreadable records not reported in this response');
  await load({ status: 200, body: { users, total: 2, unreadable: '3' } });
  assert.equal(await count(), '1–2 of 2 users · unreadable record count invalid');
  await load({ status: 200, body: { users, total: 2, unreadable: 3 } });
  assert.equal(await count(), '1–2 of 2 users · 3 unreadable records not listed');
  // Filter: the skipped count is global, labeled as such.
  await page.fill('#user-search', 'ann');
  await page.waitForFunction(() => /of 1 users/.test(document.getElementById('user-dir-count').textContent));
  assert.equal(await count(), '1–1 of 1 users · 3 unreadable records not listed (across all users)');
  await page.fill('#user-search', '');
  // Malformed users field: a failed refresh, previous rows kept and labeled stale, never an empty directory.
  await load({ status: 200, body: { users: { a: 1 }, total: 0, unreadable: 0 } });
  assert.equal(await count(), 'Could not refresh users');
  assert.match(await page.textContent('#refresh-error'), /malformed response \(showing data from/);
  assert.equal(await page.locator('#user-dir-body tr').count(), 2);
  // Request failure, then a successful retry.
  await load({ status: 500, body: { error: 'boom' } });
  assert.equal(await count(), 'Could not refresh users');
  await load({ status: 200, body: { users: users.slice(0, 1), total: 1, unreadable: 0 } });
  assert.equal(await count(), '1–1 of 1 users');
  assert.doesNotMatch(await page.textContent('#refresh-error'), /Users/);
  assert.deepEqual(errors.filter(e => !/500/.test(e)), []);
});

test('geometry (1x viewports 320/390/640/1099/1100/1440, plus text-spacing override; no zoom): Daily traffic caveat never overlaps the chart; retention grid and KPI strip contained', { skip }, async (t) => {
  // Real viewports at 1x, plus a separate WCAG 1.4.12 text-spacing override pass.
  // CSS zoom was tried and dropped: it does not change the width media queries see, so
  // it is not browser zoom (640px@2x kept the 3-column KPI layout at 320 CSS px), and
  // 320/390px @2x (160-195 CSS px) still overflow by 4px. Real browser zoom is not
  // tested here; it narrows the CSS viewport, which the 320/390 runs approximate.
  for (const [w, h] of [[320, 700], [390, 844], [640, 900], [1099, 900], [1100, 900], [1440, 900]]) {
    const { page, errors } = await openAdmin(t, { ...U('a', { createdAt: FAKE_NOW - 86400000 }) }, {}, { viewport: { width: w, height: h } });
    await showView(page, 'engagement');
    await page.waitForSelector('#return-card');
    await showView(page, 'overview');
    await page.evaluate(() => { window.__spacing = (m) => { let st = document.getElementById('__ts'); if (!st) { st = document.createElement('style'); st.id = '__ts'; document.head.appendChild(st); }
      st.textContent = m === 'spacing' ? '*{line-height:1.5!important;letter-spacing:.12em!important;word-spacing:.16em!important}p{margin-bottom:2em!important}' : ''; }; });
    for (const zoom of ['none', 'spacing']) {
      const day = (i) => '2026-12-' + String(i + 1).padStart(2, '0');
      const variants = {
        normal: Array.from({ length: 30 }, (_, i) => ({ day: day(i), visitors: i, aiUses: 1, status: { visitors: 'valid', aiUses: 'valid' } })),
        long: Array.from({ length: 30 }, (_, i) => i % 4 === 0 ? { day: day(i), visitors: 3, aiUses: 0 } : { day: day(i), visitors: 0, aiUses: 9, status: { visitors: i % 3 ? 'absent' : 'invalid', aiUses: i % 5 ? 'absent' : 'valid' } }),
        none: Array.from({ length: 30 }, (_, i) => ({ day: day(i), visitors: 0, aiUses: 0, status: { visitors: 'absent', aiUses: 'absent' } })),
      };
      for (const [name, rows] of Object.entries(variants)) {
        const g = await page.evaluate(async ([rows, zoom]) => {
          window.__spacing(zoom);
          renderTraffic({ dailyBreakdown: rows });
          await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
          const card = document.getElementById('flow'), svg = card.querySelector('svg.fls'), note = card.querySelector('#flow-note'), head = card.querySelector('.row');
          const R = (e) => e.getBoundingClientRect();
          const c = R(card), s = R(svg), hd = R(head);
          const ticks = [...svg.querySelectorAll('text')].map(R);
          return { cardTop: c.top, cardBottom: c.bottom, cardLeft: c.left, cardRight: c.right, svgTop: s.top, svgBottom: s.bottom, svgH: s.height, headBottom: hd.bottom,
            noteBottom: note ? R(note).bottom : null, noteText: note ? note.textContent : '', ticksIn: ticks.every(r => r.top >= s.top - 1 && r.bottom <= s.bottom + 1),
            hOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            wide: (() => { const vw = document.documentElement.clientWidth; const clipped = (e) => { for (let a = e.parentElement; a && a !== document.body; a = a.parentElement) if (/auto|scroll|hidden|clip/.test(getComputedStyle(a).overflowX)) return true; return false; };
              return [...document.querySelectorAll('body *')].filter(e => { const r = e.getBoundingClientRect(); return r.right > vw + 1 && r.width > 0 && !clipped(e) && getComputedStyle(e).position !== 'fixed'; })
              .filter(e => !e.parentElement || e.parentElement.getBoundingClientRect().right <= vw + 1).slice(0, 6).map(e => (e.id || String(e.className) || e.tagName) + '<' + (e.parentElement.id || String(e.parentElement.className) || e.parentElement.tagName) + '>:' + Math.round(e.getBoundingClientRect().width) + ' ' + (e.textContent || '').trim().slice(0, 24)); })() };
        }, [rows, zoom]);
        const tag = `${w}px ${zoom} ${name}`;
        assert.ok(g.headBottom <= g.svgTop + 0.5, `${tag}: header/caveat ends above the chart (${g.headBottom} vs ${g.svgTop})`);
        if (g.noteBottom != null) assert.ok(g.noteBottom <= g.svgTop + 0.5, `${tag}: caveat above chart`);
        assert.ok(g.svgTop >= g.cardTop && g.svgBottom <= g.cardBottom + 0.5, `${tag}: chart inside card`);
        assert.ok(g.svgH > 200, `${tag}: chart keeps its height (${g.svgH})`);
        assert.ok(g.ticksIn, `${tag}: axis labels inside the chart`);
        if (g.hOverflow > 0) console.log('PROBE', tag, JSON.stringify(await page.evaluate(() => { const vw = document.documentElement.clientWidth;
          return [...document.querySelectorAll('body, body *')].filter(e => e.scrollWidth > e.clientWidth + 1 && !/auto|scroll|hidden|clip/.test(getComputedStyle(e).overflowX) && getComputedStyle(e).display !== 'inline')
            .slice(-6).map(e => (e.id || String(e.className).slice(0, 30) || e.tagName) + ' sw' + e.scrollWidth + ' cw' + e.clientWidth + ' r' + Math.round(e.getBoundingClientRect().right) + ' vw' + vw); })));
        assert.equal(g.hOverflow <= 0, true, `${tag}: no horizontal page overflow (${g.hOverflow}) ${JSON.stringify(g.wide)}`);
        if (name !== 'normal') assert.ok(g.noteText.length > 80, `${tag}: caveat rendered`);
      }
      // Retention grid with long caveats and unknown states (Engagement view).
      await showView(page, 'engagement');
      const rg = await page.evaluate(async (zoom) => {
        window.__spacing(zoom);
        renderRetention({ total: 22, wau: 55, mau: 91, stickiness: 60.4, activeToday: 12, returning: 3, returnObserved: 10, returnEligible: 14, returnUntracked: 4, returnLegacy: 6, returnUnknownCreated: 2,
          createdClasses: { malformed: 1, future: 0, out_of_range: 1 }, returnRate: 30, reportTimezone: 'America/New_York', activityCodeDate: '2026-07-12', aiCounted: 0, aiRepeat: 0 });
        await new Promise(r => requestAnimationFrame(r));
        const cards = [...document.querySelectorAll('#retention-grid .mini-stat')];
        const R = (e) => e.getBoundingClientRect();
        const rects = cards.map(c => ({ id: c.id, w: R(c).width, l: R(c).left, r: R(c).right, t: R(c).top, b: R(c).bottom, clip: c.scrollHeight - c.clientHeight, clipX: c.scrollWidth - c.clientWidth }));
        const grid = R(document.getElementById('retention-grid'));
        const overlap = rects.some((a, i) => rects.some((b, j) => i < j && a.l < b.r - 1 && b.l < a.r - 1 && a.t < b.b - 1 && b.t < a.b - 1));
        return { rects, overlap, gridL: grid.left, gridR: grid.right, text: document.getElementById('return-card').textContent, cols: getComputedStyle(document.getElementById('retention-grid')).gridTemplateColumns.split(' ').length };
      }, zoom);
      const tag = `${w}px ${zoom} retention`;
      assert.equal(rg.overlap, false, tag + ' cards overlap');
      for (const r of rg.rects) {
        assert.ok(r.clip <= 1 && r.clipX <= 1, `${tag}: ${r.id || 'card'} clipped (${r.clip}/${r.clipX})`);
        assert.ok(r.l >= rg.gridL - 1 && r.r <= rg.gridR + 1, `${tag}: ${r.id || 'card'} inside grid`);
      }
      assert.match(rg.text, /3 of 10 tracked users.*Excluded, not counted as non-returners: 4 in the cohort have no valid day count; 6 created earlier; 2 with a missing, malformed or future creation time/);
      const ret = rg.rects.find(r => r.id === 'return-card'), wau = rg.rects.find(r => r.id === 'wau-card');
      if (w >= 1100) { assert.equal(rg.cols, 4, tag); assert.ok(ret.w > wau.w * 1.6, tag + ': return card has the wide column'); }
      else assert.ok(ret.w >= wau.w - 1, tag + ': return card never narrower than its neighbours');
      // KPI strip: contained, and a Details link takes visible focus.
      await showView(page, 'overview');
      const k = await page.evaluate(async (zoom) => { window.__spacing(zoom); await new Promise(r => requestAnimationFrame(r));
        const s = document.getElementById('kpi-strip').getBoundingClientRect(); const items = [...document.querySelectorAll('#kpi-list .kpi')];
        return { ok: items.every(i => { const r = i.getBoundingClientRect(); return r.left >= s.left - 1 && r.right <= s.right + 1 && i.scrollWidth <= i.clientWidth + 1; }) }; }, zoom);
      assert.ok(k.ok, `${w}px ${zoom}: KPI cells contained`);
    }
    await page.evaluate(() => window.__spacing('none'));
    await page.locator('#kpi-list a.kpi-link').first().focus();
    await page.keyboard.press('Tab');
    const f = await page.evaluate(() => { const a = document.activeElement; return { link: a.classList.contains('kpi-link'), outline: getComputedStyle(a).outlineStyle, label: a.getAttribute('aria-label') }; });
    assert.deepEqual(f, { link: true, outline: 'solid', label: 'New signups, 7 days: details' }, w + 'px focus');
    assert.deepEqual(errors, []);
    await page.close();
  }
});


test('narrow controls usable at 320/390 (and with text spacing): directory search filters, ctrl-row fields named, visible, unclipped and keyboard-reachable', { skip }, async (t) => {
  const seed = { ...U('ann', { createdAt: FAKE_NOW - 86400000 }), ...U('bob', { createdAt: FAKE_NOW - 2 * 86400000 }) };
  // System controls render only for the super role: /me is mocked to say so (layout
  // only; no control action is clicked, and the worker still holds an admin token).
  const me = { '/me': { respond: () => ({ status: 200, body: { email: 'admin@example.test', role: 'super' } }) } };
  for (const [w, motion] of [[320, 'normal'], [390, 'normal'], [320, 'reduce']]) {
    const { page, errors } = await openAdmin(t, seed, me, { viewport: { width: w, height: 800 }, view: 'users' });
    if (motion === 'reduce') await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.waitForSelector('#user-dir-body tr');
    await page.waitForFunction(() => document.getElementById('super-controls').style.display === '');
    // Rendered hit target, after the reveal transition settles: transformed box and hit test.
    const hit = (sel) => page.evaluate(async (sel) => { const e = document.querySelector(sel); e.scrollIntoView({ block: 'center' });
      const card = e.closest('.section-card,.ctrl-card,.band'); await new Promise(r => setTimeout(r, 1300));
      const r = e.getBoundingClientRect(), h = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return { w: r.width, h: r.height, hits: h === e || e.contains(h), op: getComputedStyle(card).opacity, tf: getComputedStyle(card).transform }; }, sel);
    for (const sel of ['#user-search', '#ai-mins', '#testnudge-email', '#testnudge-email + button']) {
      await showView(page, sel === '#user-search' ? 'users' : 'system');
      const b = await hit(sel);
      assert.ok(b.h >= 40 && b.w >= 80 && b.hits && b.op === '1', `${w}px ${motion} ${sel}: settled rendered target ${JSON.stringify(b)}`);
    }
    for (const mode of ['none', 'spacing']) {
      await page.evaluate((m) => { let st = document.getElementById('__ts'); if (!st) { st = document.createElement('style'); st.id = '__ts'; document.head.appendChild(st); }
        st.textContent = m === 'spacing' ? '*{line-height:1.5!important;letter-spacing:.12em!important;word-spacing:.16em!important}' : ''; }, mode);
      const tag = `${w}px ${motion} ${mode}`;
      await showView(page, 'users');
      const box = (sel) => page.$eval(sel, (e) => { const r = e.getBoundingClientRect(), p = e.parentElement.getBoundingClientRect(); return { w: r.width, h: e.offsetHeight, l: r.left, r: r.right, pl: p.left, pr: p.right, vw: document.documentElement.clientWidth }; });
      const sb = await box('#user-search');
      assert.ok(sb.w >= 120 && sb.h >= 40, `${tag}: search is a usable size ${JSON.stringify(sb)}`);
      assert.ok(sb.l >= 0 && sb.r <= sb.vw && sb.l >= sb.pl - 1 && sb.r <= sb.pr + 1, `${tag}: search unclipped ${JSON.stringify(sb)}`);
      await page.locator('#user-search').scrollIntoViewIfNeeded();
      await page.locator('#user-search').focus();
      assert.equal(await page.$eval('#user-search', e => getComputedStyle(e).outlineStyle), 'solid', tag + ': visible focus');
      await page.keyboard.type('ann');
      await page.waitForFunction(() => /of 1 users/.test(document.getElementById('user-dir-count').textContent));
      assert.equal(await page.inputValue('#user-search'), 'ann');
      assert.equal(await page.locator('#user-dir-body tr').count(), 1, tag + ': typing filters');
      await page.keyboard.press('Tab');
      assert.ok(await page.evaluate(() => document.activeElement && document.activeElement.closest('.directory-tools') !== null), tag + ': Tab moves to the next directory control');
      await page.fill('#user-search', '');
      await page.waitForFunction(() => /of 2 users/.test(document.getElementById('user-dir-count').textContent));
      await showView(page, 'system');
      // ctrl-row fields: accessible names, visible size, inside their card and viewport; buttons reachable by Tab.
      for (const id of ['ai-mins', 'maint-mins', 'testnudge-email']) {
        const b = await page.$eval('#' + id, (e) => { const r = e.getBoundingClientRect(), c = e.closest('.ctrl-card').getBoundingClientRect(); return { w: r.width, l: r.left, r: r.right, cl: c.left, cr: c.right, vw: document.documentElement.clientWidth }; });
        assert.ok(b.w >= 80 && b.l >= b.cl - 1 && b.r <= b.cr + 1 && b.r <= b.vw, `${tag}: #${id} visible and inside its card ${JSON.stringify(b)}`);
        // Computed accessible name comes from a visible <label>, not the placeholder.
        const nm = await page.evaluate(async (id) => { const e = document.getElementById(id), l = document.querySelector('label[for="' + id + '"]'), r = l.getBoundingClientRect(); return { label: l.textContent, vis: r.width > 0 && r.height > 0 && getComputedStyle(l).visibility !== 'hidden', ph: e.placeholder }; }, id);
        const want = { 'ai-mins': 'AI disable duration (minutes)', 'maint-mins': 'Offline duration (minutes)', 'testnudge-email': 'Test email recipient' }[id];
        assert.equal(nm.label, want); assert.ok(nm.vis, tag + ' label visible');
        const cdp = await page.context().newCDPSession(page);
        const { root } = await cdp.send('DOM.getDocument'); const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#' + id });
        const { nodes } = await cdp.send('Accessibility.getPartialAXTree', { nodeId, fetchRelatives: false });
        assert.equal(nodes[0].name.value, want, `${tag}: computed name of #${id}`);
        assert.ok(!nodes[0].name.sources || nodes[0].name.sources.find(x => x.value && x.value.value === want).type !== 'placeholder', 'name not from placeholder');
        await cdp.detach();
        await page.locator('#' + id).focus();
        await page.keyboard.type(id === 'testnudge-email' ? 'qa@example.test' : '15');
        assert.equal(await page.inputValue('#' + id), id === 'testnudge-email' ? 'qa@example.test' : '15', `${tag}: #${id} accepts input`);
        await page.keyboard.press('Tab');
        const btn = await page.evaluate(() => { const a = document.activeElement, r = a.getBoundingClientRect(), c = a.closest('.ctrl-card').getBoundingClientRect();
          return { tag: a.tagName, text: a.textContent.trim(), inCard: r.left >= c.left - 1 && r.right <= c.right + 1, h: a.offsetHeight, vis: r.width > 0 }; });
        assert.equal(btn.tag, 'BUTTON', `${tag}: Tab from #${id} reaches its button`);
        assert.ok(btn.inCard && btn.vis, `${tag}: ${btn.text} button visible inside its card`);
        await page.fill('#' + id, '');
      }
      assert.match(await page.locator('#excluded-ips').ariaSnapshot(), /textbox "IP addresses to exclude \(comma separated\)"/);
    }
    assert.deepEqual(errors, []);
    await page.close();
  }
});

// Minimal PNG decoder (8-bit RGB/RGBA, non-interlaced: what Chromium screenshots emit).
async function decodePng(buf) {
  const { inflateSync } = await import('node:zlib');
  let i = 8, w = 0, h = 0, ct = 0; const idat = [];
  while (i < buf.length) { const len = buf.readUInt32BE(i), type = buf.toString('ascii', i + 4, i + 8), data = buf.subarray(i + 8, i + 8 + len);
    if (type === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); ct = data[9]; if (data[8] !== 8 || data[12] !== 0) throw new Error('unsupported PNG'); }
    else if (type === 'IDAT') idat.push(data); else if (type === 'IEND') break; i += 12 + len; }
  const bpp = ct === 6 ? 4 : ct === 2 ? 3 : (() => { throw new Error('color type ' + ct); })(), raw = inflateSync(Buffer.concat(idat)), stride = w * bpp, px = Buffer.alloc(h * stride);
  for (let y = 0; y < h; y++) { const f = raw[y * (stride + 1)], src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) { const a = x >= bpp ? px[y * stride + x - bpp] : 0, b = y ? px[(y - 1) * stride + x] : 0, c = x >= bpp && y ? px[(y - 1) * stride + x - bpp] : 0;
      const p = a + b - c, pr = Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c) ? a : Math.abs(p - b) <= Math.abs(p - c) ? b : c;
      px[y * stride + x] = (src[x] + [0, a, b, (a + b) >> 1, pr][f]) & 255; } }
  return { w, h, at: (x, y) => { const o = y * stride + x * bpp; return [px[o], px[o + 1], px[o + 2]]; } };
}
const lum = ([r, g, b]) => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

test('keyboard focus indicator on search and ctrl-row controls: rendered ring sampled at one midpoint per side contrasts >= 3:1 with the unfocused pixel there (320/390, reduced motion; sampled, not a full-ring check)', { skip }, async (t) => {
  const seed = { ...U('ann', { createdAt: FAKE_NOW - 86400000 }) };
  const me = { '/me': { respond: () => ({ status: 200, body: { email: 'admin@example.test', role: 'super' } }) } };
  for (const [w, motion] of [[320, 'normal'], [390, 'normal'], [320, 'reduce']]) {
    const { page, errors } = await openAdmin(t, seed, me, { viewport: { width: w, height: 800 }, view: 'users' });
    if (motion === 'reduce') await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.waitForSelector('#user-dir-body tr');
    await page.waitForFunction(() => document.getElementById('super-controls').style.display === '');
    for (const [sel, prev] of [['#user-search', null], ['#ai-mins', null], ['#maint-mins', null], ['#testnudge-email', null], ['#testnudge-email + button', '#testnudge-email']]) {
      const tag = `${w}px ${motion} ${sel}`;
      await showView(page, sel === '#user-search' ? 'users' : 'system');
      // Reach the control with a real Tab from the element before it.
      await page.evaluate((s) => { const e = document.querySelector(s); e.scrollIntoView({ block: 'center' }); }, sel);
      await page.waitForTimeout(1300);   // reveal transition settles
      const before = prev || await page.evaluate((s) => { const all = [...document.querySelectorAll('a[href],button,summary,input,select,textarea,[tabindex]:not([tabindex="-1"])')].filter(e => !e.disabled && e.offsetParent);
        const i = all.indexOf(document.querySelector(s)); all[i - 1].setAttribute('data-prev', '1'); return '[data-prev="1"]'; }, sel);
      await page.focus(before); await page.keyboard.press('Tab');
      assert.ok(await page.evaluate((s) => document.activeElement === document.querySelector(s) && document.activeElement.matches(':focus-visible'), sel), tag + ': Tab focus, focus-visible');
      const g = await page.evaluate((s) => { const r = document.querySelector(s).getBoundingClientRect(), cs = getComputedStyle(document.querySelector(s));
        return { x: r.left, y: r.top, w: r.width, h: r.height, ow: parseFloat(cs.outlineWidth), oo: parseFloat(cs.outlineOffset) }; }, sel);
      const pad = 8, clip = { x: Math.max(0, g.x - pad), y: Math.max(0, g.y - pad), width: g.w + 2 * pad, height: g.h + 2 * pad };
      const on = await decodePng(await page.screenshot({ clip }));
      await page.evaluate(() => document.activeElement.blur());
      const off = await decodePng(await page.screenshot({ clip }));
      await page.evaluate(() => { const p = document.querySelector('[data-prev]'); if (p) p.removeAttribute('data-prev'); });
      const d = g.oo + g.ow / 2;   // middle of the ring, outside the border box
      const ox = g.x - clip.x, oy = g.y - clip.y;
      const sides = { top: [ox + g.w / 2, oy - d], bottom: [ox + g.w / 2, oy + g.h + d], left: [ox - d, oy + g.h / 2], right: [ox + g.w + d, oy + g.h / 2] };
      for (const [side, [x, y]] of Object.entries(sides)) {
        const X = Math.round(x), Y = Math.round(y);
        assert.ok(X >= 0 && Y >= 0 && X < on.w && Y < on.h, `${tag}: ${side} ring inside the capture`);
        const ring = on.at(X, Y), bg = off.at(X, Y), cr = contrast(ring, bg);
        assert.ok(cr >= 3, `${tag}: ${side} ring ${ring} vs background ${bg} contrast ${cr.toFixed(2)} (clipped or too faint)`);
      }
    }
    assert.deepEqual(errors, []);
    await page.close();
  }
});


// ---- activation, KPI recovery, KPI values, 7-day pairing, narrow Engagement, sticky nav ----
const SIG0 = { recordedAi: 0, recordedExport: 0, recordedAny: 0, recordedBoth: 0, recordedWithMalformed: 0, signalMalformed: 0, noSignalOld: 0, noSignalRecent: 0, noSignalUndated: 0 };
const actRender = (page, d) => page.evaluate((d) => { renderActivation(d); renderKpiStrip(d);
  // The full breakdown sits in the "How this is counted" disclosure: open it as a user would, then read visible text.
  document.querySelectorAll('#act-rel details').forEach(x => { x.open = true; });
  const t = s => document.querySelector(s).innerText.replace(/\s+/g, ' ').trim();
  return { card: t('#alloc'), kpi: [...document.querySelectorAll('#kpi-list .kpi')][3].innerText.replace(/\s+/g, ' ').trim() }; }, d);

test('activation card + KPI rate: strict source, omitted (legacy) vs null vs malformed vs inconsistent signals, zero users', { skip }, async (t) => {
  const { page, errors } = await openAdmin(t, cohortSeed(), {});
  await page.waitForSelector('#kpi-list .kpi');
  const legacy = { total: 10, activated: 6, activationRate: 60, usedAi: 5, exportedUsers: 3, dormant: 2 };
  // Strict: counts and rate come from activationSignals, not the coercive legacy fields.
  const S = { ...SIG0, recordedAi: 3, recordedExport: 2, recordedAny: 4, recordedBoth: 1, recordedWithMalformed: 1, signalMalformed: 2, noSignalOld: 2, noSignalRecent: 1, noSignalUndated: 1 };
  let r = await actRender(page, { ...legacy, activationSignals: S });
  assert.match(r.card, /40% ?4 of 10 with recorded AI or export/);
  assert.match(r.card, /Used AI \(recorded\) 30% 3 Exported \(recorded\) 20% 2 No recorded AI or export 40% 4 Signal unknown \(malformed\) 20% 2/);
  assert.match(r.card, /1 have both, so the two rows overlap/);
  assert.match(r.card, /2 accounts over 7 days old \(dormant\), 1 newer, 1 without a usable creation date/);
  assert.match(r.card, /1 activated users also have a malformed field beside a valid positive one/);
  assert.match(r.card, /"no recorded" is not proof of no use/);
  assert.doesNotMatch(r.card, /\b6\b of 10|60%/, 'legacy counts not mixed in');
  assert.match(r.kpi, /^Activation rate 40% Recorded AI or export, all users/);
  // Omitted: legacy fallback, labeled.
  r = await actRender(page, legacy);
  assert.match(r.card, /60% ?6 of 10 with recorded AI or export \(legacy count\)/);
  assert.match(r.card, /Used AI \(legacy count\) 50% 5 Exported \(legacy count\) 30% 3 Dormant \(legacy/);
  assert.match(r.card, /Strict signal breakdown not reported in this response/);
  assert.match(r.kpi, /^Activation rate 60% Used AI or exported \(legacy count\)/);
  // Present null, array, missing key, string count: malformed -> unknown, legacy NOT used.
  for (const bad of [null, [], { ...S, recordedAny: undefined }, { ...S, noSignalOld: '2' }]) {
    r = await actRender(page, { ...legacy, activationSignals: bad });
    assert.match(r.card, /unknown/); assert.match(r.card, /Signal breakdown malformed in this response/, JSON.stringify(bad));
    assert.doesNotMatch(r.card, /60%|legacy count/);
    assert.match(r.kpi, /^Activation rate unknown/, 'KPI rate unknown too: ' + JSON.stringify(bad));
  }
  // Inconsistent: equations pass but the intersection is unbounded (both > AI, export > total).
  const cx = { ...SIG0, recordedAi: 0, recordedExport: 5, recordedBoth: 1, recordedAny: 4 };
  assert.equal(cx.recordedAi + cx.recordedExport - cx.recordedBoth, cx.recordedAny, 'counterexample passes inclusion-exclusion');
  for (const bad of [{ total: 4, activationSignals: cx }, { total: 10, activationSignals: { ...S, noSignalOld: 3 } }, { total: 10, activationSignals: { ...S, recordedWithMalformed: 5 } }]) {
    r = await actRender(page, bad);
    assert.match(r.card, /does not add up to the user total in this response, so activation is unknown/, JSON.stringify(bad));
    assert.match(r.kpi, /^Activation rate unknown/);
  }
  // Zero users: strict all-zero is "no users yet", not 0%.
  r = await actRender(page, { total: 0, activated: 0, activationRate: null, activationSignals: SIG0 });
  assert.match(r.card, /unknown/); assert.doesNotMatch(r.card, /0%/);
  // Real zero with users stays 0%.
  r = await actRender(page, { total: 3, activationSignals: { ...SIG0, noSignalRecent: 3 } });
  assert.match(r.card, /0% ?0 of 3 with recorded AI or export/);
  assert.deepEqual(errors, []);
});

test('activation worker -> renderer: mixed recorded, malformed, legacy-truthy and undated records render the strict split', { skip }, async (t) => {
  const old = FAKE_NOW - 30 * 86400000;
  const seed = { ...U('a', { aiUsed: true, createdAt: old }), ...U('b', { aiUsed: true, features: { download_pdf: 1 }, createdAt: old }),
    ...U('c', { aiUsed: 'false', createdAt: old }), ...U('d', { downloadsUsed: 2, features: { export_gdoc: 'x' }, createdAt: old }),
    ...U('e', { createdAt: old }), ...U('f', {}) };
  const { page, errors } = await openAdmin(t, seed, {});
  await page.waitForFunction(() => /with recorded AI or export/.test(document.getElementById('alloc').textContent), null, { timeout: 15000 });
  assert.match((await page.innerText('#alloc')).replace(/\s+/g, ' '), /1 have both, so the two rows overlap\. 1 unknown \(malformed signal\)\./, 'overlap and unknown stay visible while collapsed');
  await page.click('#act-rel details > summary');   // open the definitions by click, as a user would
  const card = (await page.innerText('#alloc')).replace(/\s+/g, ' ');
  assert.match(card, /50% ?3 of 6 with recorded AI or export/, 'a, b, d; c ("false" string) is malformed, not activated');
  assert.match(card, /Used AI \(recorded\) 33\.3% 2 Exported \(recorded\) 33\.3% 2 No recorded AI or export 33\.3% 2 Signal unknown \(malformed\) 16\.7% 1/);
  assert.match(card, /1 have both/); assert.match(card, /1 activated users also have a malformed field/);
  assert.match(card, /1 accounts over 7 days old \(dormant\), 0 newer, 1 without a usable creation date/);
  assert.deepEqual(errors, []);
});

test('KPI strip recovery: first analytics failure then retry shows both overview regions with real values; a later failed refresh keeps them, labeled', { skip }, async (t) => {
  const ctl = { '/admin/analytics': { fail: true } };
  const { page, errors } = await openAdmin(t, cohortSeed(), ctl);
  await page.waitForFunction(() => /Refresh incomplete/.test(document.getElementById('asof').textContent), null, { timeout: 15000 });
  assert.deepEqual(await page.evaluate(() => [document.getElementById('kpi-strip').hidden, document.getElementById('bento-grid').hidden]), [true, true], 'nothing shown as zero on failure');
  ctl['/admin/analytics'] = {};
  await page.click('#refresh-error button');
  await page.waitForFunction(() => !document.getElementById('kpi-strip').hidden, null, { timeout: 15000 });
  const vis = await page.evaluate(() => ['kpi-strip', 'bento-grid'].map(id => { const e = document.getElementById(id), r = e.getBoundingClientRect(); return [e.hidden, r.height > 0]; }));
  assert.deepEqual(vis, [[false, true], [false, true]], 'both regions visible after a successful retry');
  const total = await page.evaluate(() => LAST_ANALYTICS.total);
  const kpi0 = (await page.innerText('#kpi-list .kpi:first-child')).replace(/\s+/g, ' ');
  assert.match(kpi0, new RegExp('^Total users ' + total + ' '), 'real value from the retried response');
  ctl['/admin/analytics'] = { fail: true };
  await page.click('#refresh-btn');
  await page.waitForFunction(() => /showing data from/.test(document.getElementById('refresh-error').textContent), null, { timeout: 15000 });
  assert.equal(await page.evaluate(() => document.getElementById('kpi-strip').hidden), false, 'previous data kept on a failed refresh');
  assert.equal((await page.innerText('#kpi-list .kpi:first-child')).replace(/\s+/g, ' '), kpi0, 'not zeroed or blanked');
  assert.deepEqual(errors, []);
});

test('KPI strip values: negative, fractional, string, object, null, NaN and missing are unknown, never "null"; known 0 stays 0', { skip }, async (t) => {
  const { page, errors } = await openAdmin(t, cohortSeed(), {});
  await page.waitForSelector('#kpi-list .kpi');
  for (const v of [-1, 1.5, '3', { n: 1 }, null, NaN, undefined]) {
    const r = await page.evaluate((v) => { const d = { total: v, last7Signups: v, prev7Signups: 2, wau: v, mau: 5, userRecordsUnreadable: 0, undatedAccounts: 0 };
      if (v === '__nan') d.total = d.wau = d.last7Signups = NaN; renderKpiStrip(d);
      return [...document.querySelectorAll('#kpi-list .kpi .kpi-num')].slice(0, 3).map(e => e.textContent.trim()); }, v === undefined || Number.isNaN(v) ? (Number.isNaN(v) ? '__nan' : undefined) : v);
    for (const c of r) { assert.match(c, /^unknown/, JSON.stringify(v) + ' -> ' + c); assert.doesNotMatch(c, /null|undefined|NaN|object/); }
  }
  const z = await page.evaluate(() => { renderKpiStrip({ total: 0, last7Signups: 0, prev7Signups: 0, wau: 0, mau: 0, userRecordsUnreadable: 0, undatedAccounts: 0 });
    return [...document.querySelectorAll('#kpi-list .kpi .kpi-num')].slice(0, 3).map(e => e.textContent.trim()); });
  assert.deepEqual(z, ['0', '00 vs prior 7', '0'], 'zero delta has no sign');
  assert.deepEqual(errors, []);
});

test('7-day pairing: featureLast7 {}, null, omitted, array, explicit bad values; malformed counterMeta/last7; omitted legacy; partial days', { skip }, async (t) => {
  const { page, errors } = await openAdmin(t, cohortSeed(), {});
  await page.waitForSelector('#kpi-list .kpi');
  const R = (d) => page.evaluate((d) => { d = Object.assign({ reportTimezone: 'America/New_York' }, d); renderFeatureAdoption(d); renderExportBars(d);
    const pdfBar = document.querySelector('#crypto .bars > div');
    const items = Object.fromEntries([...document.querySelectorAll('#stocks .item')].map(e => [e.firstChild.textContent.trim(), e.querySelector('.value').textContent]));
    return { pdf: pdfBar.querySelector('span').textContent, pdfLabel: pdfBar.getAttribute('aria-label') || '', items, feat: document.getElementById('crypto').innerText.replace(/\s+/g, ' '), exp: document.getElementById('stocks').innerText.replace(/\s+/g, ' ') }; }, d);
  const A = { download_pdf: 'absent', export_gdoc: 'absent', template_select: 'absent', cover_letter_open: 'absent', interview_prep_open: 'absent', export_print: 'absent' };
  const V = { ...A, download_pdf: 'valid' };
  const cm = (last7, extra = {}) => ({ counterMeta: { featureCodeDate: '2026-09-03', last7, ...extra } });
  // valid + omitted key (sparse contract: sum 0) = recorded 0; valid + explicit 0 = 0.
  let r = await R({ featureLast7: {}, ...cm(V) }); assert.equal(r.pdf, '0'); assert.equal(r.items.PDF, '0');
  r = await R({ featureLast7: { download_pdf: 0 }, ...cm(V) }); assert.equal(r.pdf, '0');
  r = await R({ featureLast7: { download_pdf: 4 }, ...cm(V) }); assert.equal(r.pdf, '4'); assert.equal(r.items.PDF, '4');
  // valid + explicit malformed value: contradicts status -> unknown, never a verified zero.
  for (const bad of ['3', -1, 1.5, { n: 1 }, null]) {
    r = await R({ featureLast7: { download_pdf: bad }, ...cm(V) });
    assert.equal(r.pdf, '?', JSON.stringify(bad)); assert.equal(r.items.PDF, 'unknown (value contradicts its status)');
    assert.match(r.feat, /1 value contradicts its counter status and is unknown/);
  }
  // container present but malformed, or omitted while metadata is present.
  for (const [lbl, F] of [['null', null], ['array', [4]], ['string', '4']]) {
    r = await R({ featureLast7: F, ...cm(V) }); assert.equal(r.pdf, '?', lbl); assert.equal(r.items.PDF, 'unknown (value contradicts its status)', lbl);
  }
  r = await R({ ...cm(V) }); assert.equal(r.pdf, '?', 'omitted container with metadata'); assert.equal(r.items.PDF, 'unknown');
  // absent + positive value contradicts; invalid is invalid.
  r = await R({ featureLast7: { download_pdf: 2 }, ...cm(A) }); assert.equal(r.items.PDF, 'unknown (value contradicts its status)');
  r = await R({ featureLast7: { download_pdf: 2 }, ...cm({ ...A, download_pdf: 'invalid' }) }); assert.equal(r.items.PDF, 'invalid');
  // Truly old response (no counterMeta at all): positive is unverified, zero unknown.
  r = await R({ featureLast7: { download_pdf: 2 } }); assert.equal(r.items.PDF, '2 unverified');
  r = await R({ featureLast7: {} }); assert.equal(r.items.PDF, 'unknown');
  r = await R({ featureLast7: { download_pdf: 2 }, counterMeta: { featureCodeDate: '2026-09-03' } }); assert.equal(r.items.PDF, '2 unverified', 'counterMeta without last7 key = older');
  // Present but malformed counterMeta/last7: a positive value is NOT listed as legacy.
  for (const [lbl, meta] of [['cm null', { counterMeta: null }], ['cm array', { counterMeta: [] }], ['cm scalar', { counterMeta: 1 }], ['last7 null', cm(null)], ['last7 array', cm([])], ['last7 scalar', cm('valid')]]) {
    r = await R({ featureLast7: { download_pdf: 2 }, ...meta });
    assert.equal(r.items.PDF, 'unknown', lbl); assert.doesNotMatch(r.exp + r.feat, /unverified/, lbl);
  }
  // Partial days (from last7Days) and the always-on caveat with the code date.
  r = await R({ featureLast7: { download_pdf: 4 }, ...cm(V, { last7Days: { download_pdf: { valid: 3, absent: 4, invalid: 0 } } }) });
  assert.match(r.feat, /PDF: 3 of 7 days have a counter/);
  assert.match(r.feat, /code dated 2026-09-03; the deploy date is not verified/);
  r = await R({ featureLast7: { download_pdf: 4 }, ...cm(V, { last7Days: { download_pdf: { valid: 3, absent: 3, invalid: 0 } } }) });
  assert.doesNotMatch(r.feat, /of 7 days/, 'day counts that do not sum to 7 are ignored');
  assert.deepEqual(errors, []);
});

test('Exports window and Print: anchored vs unverified dated window, stale/duplicate/out-of-order/impossible dates, direct Print counter vs metadata', { skip }, async (t) => {
  const { page, errors } = await openAdmin(t, cohortSeed(), {});
  await page.waitForSelector('#kpi-list .kpi');
  const R = (d) => page.evaluate((d) => { d = Object.assign({ reportTimezone: 'America/New_York' }, d); renderExportBars(d);
    return { exp: document.getElementById('stocks').innerText.replace(/\s+/g, ' '),
      items: Object.fromEntries([...document.querySelectorAll('#stocks .item')].map(e => [e.firstChild.textContent.trim(), e.querySelector('.value').textContent])) }; }, d);
  const day = (i, base = '2027-01-14') => new Date(Date.parse(base + 'T12:00:00Z') + i * 864e5).toISOString().slice(0, 10);
  const row = (dy, c, st = { pdf: 'valid', gdoc: 'valid', print: 'valid' }) => ({ day: dy, exports: c.pdf + c.gdoc + c.print, exportCounts: c, status: { exportParts: st } });
  const good = Array.from({ length: 7 }, (_, i) => row(day(i), { pdf: 1, gdoc: 0, print: i === 6 ? 2 : 0 }));
  const L7 = (print) => ({ counterMeta: { last7: { download_pdf: 'valid', export_gdoc: 'absent', export_print: print } } });
  const F = { featureLast7: { download_pdf: 7 } };
  let r = await R({ ...F, ...L7('valid'), dailyBreakdown: good, reportDay: '2027-01-20' });
  assert.match(r.exp, /^Exports 9 exports recorded Last 7 days/); assert.equal(r.items.Print, '2');
  // Omitted anchor: dated window, explicitly not verified as current; Print unverified.
  r = await R({ ...F, ...L7('valid'), dailyBreakdown: good });
  assert.match(r.exp, /Rows dated 2027-01-14 to 2027-01-20 \(report day not reported in this response, so not verified as the current 7 days\)/);
  assert.doesNotMatch(r.exp, /Last 7 days/); assert.equal(r.items.Print, '2 unverified');
  // Present-but-bad or mismatched anchor; stale rows; impossible/duplicate/out-of-order dates -> unknown total, no zero.
  const cases = {
    'null anchor': { dailyBreakdown: good, reportDay: null },
    'mismatched anchor (stale rows)': { dailyBreakdown: good, reportDay: '2027-01-27' },
    'impossible date in anchor': { dailyBreakdown: good.map((x, i) => ({ ...x, day: day(i, '2027-02-24') })), reportDay: '2027-02-30' },
    'impossible row date': { dailyBreakdown: good.map((x, i) => ({ ...x, day: i === 6 ? '2027-02-30' : day(i, '2027-02-23') })), reportDay: '2027-02-30' },
    'duplicate date': { dailyBreakdown: good.map((x, i) => ({ ...x, day: day(Math.min(i, 5)) })), reportDay: '2027-01-19' },
    'out of order': { dailyBreakdown: [good[1], good[0], ...good.slice(2)], reportDay: '2027-01-20' },
    'missing day': { dailyBreakdown: good.slice(1), reportDay: '2027-01-20' },
  };
  for (const [lbl, c] of Object.entries(cases)) {
    r = await R({ ...F, ...L7('valid'), ...c });
    assert.match(r.exp, /Export total unknown: the daily rows in this response are not 7 consecutive days ending on the report day/, lbl);
    assert.doesNotMatch(r.exp, /\b0 exports recorded|9 exports recorded/, lbl);
    assert.equal(r.items.Print, 'unknown', lbl);
  }
  // Leap day is a real date.
  const leap = Array.from({ length: 7 }, (_, i) => row(day(i, '2028-02-24'), { pdf: 1, gdoc: 0, print: 0 }));
  r = await R({ ...F, ...L7('absent'), dailyBreakdown: leap.map(x => ({ ...x, status: { exportParts: { pdf: 'valid', gdoc: 'valid', print: 'absent' } } })), reportDay: '2028-03-01' });
  assert.match(r.exp, /^Exports 7 exports recorded Last 7 days/, 'Feb 29 2028 accepted');
  // Print vs metadata with good per-day counts.
  r = await R({ ...F, ...L7('invalid'), dailyBreakdown: good, reportDay: '2027-01-20' }); assert.equal(r.items.Print, 'invalid');
  r = await R({ ...F, ...L7('bogus'), dailyBreakdown: good, reportDay: '2027-01-20' }); assert.equal(r.items.Print, 'unknown');
  r = await R({ ...F, ...L7('absent'), dailyBreakdown: good, reportDay: '2027-01-20' }); assert.equal(r.items.Print, 'unknown (value contradicts its status)', 'metadata absent, days have Print');
  r = await R({ ...F, counterMeta: { last7: null }, dailyBreakdown: good, reportDay: '2027-01-20' }); assert.equal(r.items.Print, 'unknown', 'malformed last7');
  r = await R({ ...F, dailyBreakdown: good, reportDay: '2027-01-20' }); assert.equal(r.items.Print, '2 unverified', 'omitted metadata');
  // Synthetic interleaving: exports aggregate disagrees with its components. Print comes from its own counter, not the remainder.
  r = await R({ ...F, ...L7('valid'), dailyBreakdown: good.map((x, i) => i === 3 ? { ...x, exports: x.exports + 5 } : x), reportDay: '2027-01-20' });
  assert.equal(r.items.Print, '2', 'a positive remainder (5 extra) is not reported as Print');
  // Partial print days: absent days with a nonzero count are inconsistent.
  const part = good.map((x, i) => i < 6 ? { ...x, status: { exportParts: { pdf: 'valid', gdoc: 'valid', print: 'absent' } } } : x);
  r = await R({ ...F, ...L7('valid'), dailyBreakdown: part, reportDay: '2027-01-20' }); assert.equal(r.items.Print, '2', 'partial days: valid days summed');
  r = await R({ ...F, ...L7('valid'), dailyBreakdown: part.map((x, i) => i === 0 ? { ...x, exportCounts: { ...x.exportCounts, print: 1 } } : x), reportDay: '2027-01-20' });
  assert.equal(r.items.Print, 'unknown (value contradicts its status)');
  // Older rows without exportCounts and metadata absent: Print row hidden, as before.
  r = await R({ ...F, ...L7('absent'), dailyBreakdown: good.map(({ exportCounts, ...x }) => x), reportDay: '2027-01-20' }); assert.equal('Print' in r.items, false);
  assert.deepEqual(errors, []);
});

test('7-day worker -> renderer: explicit "0", partial days, invalid day and real Print counter through the real worker', { skip }, async (t) => {
  const nyDay = (i) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(FAKE_NOW - i * 86400000));
  const seed = { ...cohortSeed(),
    ['stats:feature:download_pdf:' + nyDay(0)]: '3', ['stats:feature:download_pdf:' + nyDay(2)]: '1',   // partial: 2 of 7 days
    ['stats:feature:export_gdoc:' + nyDay(1)]: '0',                                                     // explicit zero (valid)
    ['stats:feature:template_select:' + nyDay(1)]: 'x1',                                                // invalid
    ['stats:feature:export_print:' + nyDay(3)]: '2' };
  const { page, errors } = await openAdmin(t, seed, {});
  await page.waitForFunction(() => /exports recorded/.test(document.getElementById('stocks').textContent), null, { timeout: 15000 });
  const d = await page.evaluate(() => ({ L: LAST_ANALYTICS.counterMeta.last7, D: LAST_ANALYTICS.counterMeta.last7Days, F: LAST_ANALYTICS.featureLast7, rd: LAST_ANALYTICS.reportDay, last: LAST_ANALYTICS.dailyBreakdown.slice(-1)[0].day }));
  assert.equal(d.rd, d.last, 'worker anchors the rows');
  assert.deepEqual([d.L.download_pdf, d.L.export_gdoc, d.L.template_select, d.L.export_print], ['valid', 'valid', 'invalid', 'valid']);
  assert.deepEqual(d.D.download_pdf, { valid: 2, absent: 5, invalid: 0 });
  assert.equal(d.F.export_gdoc, undefined, 'sparse contract: valid 0 is omitted');
  const exp = (await page.innerText('#stocks')).replace(/\s+/g, ' '), feat = (await page.innerText('#crypto')).replace(/\s+/g, ' ');
  assert.match(exp, /^Exports 6 exports recorded Last 7 days/);
  assert.match(exp, /PDF 4 Google Docs 0 Print 2$/);
  assert.match(exp, /PDF: 2 of 7 days have a counter/);
  assert.match(feat, /1 counter has invalid values and is left out/);
  assert.match(exp + feat, /not a proven zero/);
  assert.deepEqual(errors, []);
});

test('Engagement at 320/390 (normal and reduced motion): text-heavy cards stack, unclipped, readable width; Details links keyboard-reachable', { skip }, async (t) => {
  for (const [w, motion] of [[320, 'normal'], [390, 'normal'], [390, 'reduce'], [1280, 'normal']]) {
    const { page, errors } = await openAdmin(t, cohortSeed(), {}, { viewport: { width: w, height: 800 }, view: 'engagement' });
    if (motion === 'reduce') await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.waitForFunction(() => document.querySelectorAll('#retention-grid > *').length > 1, null, { timeout: 15000 });
    await page.evaluate(() => document.getElementById('retention-grid').scrollIntoView({ block: 'start' }));
    await page.waitForTimeout(1300);
    const g = await page.evaluate(() => { const grid = document.getElementById('retention-grid'), gr = grid.getBoundingClientRect();
      return { cols: getComputedStyle(grid).gridTemplateColumns.split(' ').length, cards: [...grid.children].map(c => { const r = c.getBoundingClientRect();
        return { w: r.width, l: r.left, r: r.right, sw: c.scrollWidth, cw: c.clientWidth, sh: c.scrollHeight, ch: c.clientHeight, op: getComputedStyle(c.closest('.section-card') || c).opacity, txt: c.innerText.length }; }), gl: gr.left, gr: gr.right }; });
    const tag = `${w}px ${motion}`;
    if (w <= 390) assert.equal(g.cols, 1, tag + ': one column');
    for (const c of g.cards) {
      assert.ok(c.l >= g.gl - 1 && c.r <= g.gr + 1, tag + ': card inside grid');
      assert.ok(c.sw <= c.cw + 1 && c.sh <= c.ch + 1, tag + ': no clipped/overflowing text ' + JSON.stringify(c));
      if (w <= 390 && c.txt > 120) assert.ok(c.w >= 240, tag + ': text-heavy card has a readable width ' + c.w);
      assert.equal(c.op, '1', tag + ': settled');
    }
    // overlap check between stacked cards
    const ov = await page.evaluate(() => { const rs = [...document.getElementById('retention-grid').children].map(c => c.getBoundingClientRect());
      for (let i = 0; i < rs.length; i++) for (let j = i + 1; j < rs.length; j++) { const a = rs[i], b = rs[j]; if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) return [i, j]; } return null; });
    assert.equal(ov, null, tag + ': no overlapping cards');
    assert.match(await page.innerText('#retention-grid'), /not counted as non-returners/, tag + ': uncertainty language kept');
    assert.deepEqual(errors, []);
    await page.close();
  }
});

test('the sticky view bar never covers the target heading or a focused control (nav links, KPI Details, Tab) at 1280, 390 and 320', { skip }, async (t) => {
  for (const w of [1280, 390, 320]) {
    const { page, errors } = await openAdmin(t, cohortSeed(), {}, { viewport: { width: w, height: 800 } });
    await page.emulateMedia({ reducedMotion: 'reduce' });   // instant scroll; smooth scroll lands at the same offset
    await page.waitForSelector('#kpi-list .kpi');
    // What can cover content: the view bar when it sticks across the top (narrow screens). Beside the desktop sidebar nothing does.
    const coverBottom = () => { const b = document.getElementById('adm-side'), r = b.getBoundingClientRect(); return r.width >= innerWidth - 1 && getComputedStyle(b).position === 'sticky' ? r.bottom : 0; };
    const navBottom = () => page.evaluate(coverBottom);
    for (const id of ['quality', 'engagement', 'users', 'system']) {
      await page.focus(`#admin-nav a[href="#${id}"]`); await page.keyboard.press('Enter'); await page.waitForTimeout(400);
      const top = await page.evaluate((id) => document.querySelector('#' + id + ' h2').getBoundingClientRect().top, id);
      const nb = await navBottom();
      assert.ok(top >= nb - 1, `${w}px nav -> #${id}: heading top ${top} below nav bottom ${nb}`);
    }
    // Engagement by pointer and by keyboard: heading and first metric visible, unobscured, in the real viewport.
    for (const how of ['pointer', 'keyboard']) {
      await page.evaluate(() => window.scrollTo(0, 0)); await page.waitForTimeout(100);
      if (how === 'pointer') await page.click('#admin-nav a[href="#engagement"]');
      else { await page.focus('#admin-nav a[href="#engagement"]'); await page.keyboard.press('Enter'); }
      await page.waitForTimeout(400);
      await page.waitForFunction(() => document.querySelector('#retention-grid > *'));
      const g = await page.evaluate((nb) => { const vh = innerHeight;
        const vis = (e) => { const r = e.getBoundingClientRect(), h = document.elementFromPoint(r.left + Math.min(20, r.width / 2), r.top + Math.min(12, r.height / 2));
          return { top: r.top, bottom: r.bottom, hit: !!h && (e === h || e.contains(h)), inNav: !!h && !!h.closest('#adm-side') }; };
        return { nb, vh, h2: vis(document.querySelector('#engagement h2')), m1: vis(document.querySelector('#retention-grid > *')), hash: location.hash }; }, await navBottom());
      const tag = `${w}px ${how} -> #engagement`;
      assert.equal(g.hash, '#engagement', tag);
      assert.ok(g.h2.top >= g.nb - 1 && g.h2.hit && !g.h2.inNav, tag + ': heading visible below the nav ' + JSON.stringify(g));
      assert.ok(g.m1.top >= g.nb - 1 && g.m1.top < g.vh && g.m1.hit && !g.m1.inNav, tag + ': first metric visible, not under the nav ' + JSON.stringify(g));
      if (process.env.NAV_SHOTS) await page.screenshot({ path: join(process.env.NAV_SHOTS, `nav-engagement-${w}-${how}.png`) });
    }
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.focus('#kpi-list .kpi:nth-child(5) .kpi-link'); await page.keyboard.press('Enter'); await page.waitForTimeout(400);
    assert.ok(await page.evaluate(() => document.querySelector('#engagement h2').getBoundingClientRect().top) >= await navBottom() - 1, w + 'px KPI Details -> engagement heading not covered');
    // Tab through controls further down: each newly focused element stays below the nav.
    await showView(page, 'users');
    await page.evaluate(() => window.scrollTo(0, document.getElementById('user-search').getBoundingClientRect().top + scrollY - 300)); await page.waitForTimeout(200);
    await page.focus('#user-search');
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press('Shift+Tab'); await page.waitForTimeout(150);
      const f = await page.evaluate(() => { const e = document.activeElement, r = e.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, inNav: !!e.closest('#adm-side'), tag: e.tagName + (e.id ? '#' + e.id : '') }; });
      if (f.inNav) break;
      assert.ok(f.top >= await navBottom() - 1, `${w}px Shift+Tab focus ${f.tag} top ${f.top} not under the sticky nav`);
    }
    assert.deepEqual(errors, []);
    await page.close();
  }
});


test('safe-integer range: 7-day sums at 2^53-1 render exactly; overflowing sums of valid counters are marked, never rounded (worker -> UI)', { skip }, async (t) => {
  const nyDay = (i) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(FAKE_NOW - i * 86400000));
  const M = Number.MAX_SAFE_INTEGER;   // 9007199254740991
  const run = async (pdfDays, printDays) => {
    const seed = { ...cohortSeed() };
    pdfDays.forEach((v, i) => { seed['stats:feature:download_pdf:' + nyDay(i)] = String(v); });
    printDays.forEach((v, i) => { seed['stats:feature:export_print:' + nyDay(i)] = String(v); });
    const { page, errors } = await openAdmin(t, seed, {});
    await page.waitForFunction(() => /Exports/.test(document.getElementById('stocks').textContent) && LAST_ANALYTICS, null, { timeout: 15000 });
    const out = { exp: (await page.innerText('#stocks')).replace(/\s+/g, ' '), feat: (await page.innerText('#crypto')).replace(/\s+/g, ' '),
      st: await page.evaluate(() => LAST_ANALYTICS.counterMeta.last7.download_pdf),
      res: await page.evaluate(() => ({ unsafe: LAST_ANALYTICS.counterMeta.last7Unsafe, f: LAST_ANALYTICS.featureLast7.download_pdf,
        days: LAST_ANALYTICS.dailyBreakdown.slice(-7).map(r => [r.exportsSafe, r.exports, r.exportCounts.pdf, r.exportCounts.print]) })) };
    assert.deepEqual(errors, []); await page.close(); return out;
  };
  // Boundary: the sum is exactly 2^53 - 1 (each counter valid).
  let r = await run([M - 1, 1], []);
  assert.equal(r.st, 'valid');
  assert.match(r.exp, /^Exports 9,007,199,254,740,991 exports recorded/); assert.match(r.exp, /PDF 9,007,199,254,740,991/);
  assert.deepEqual(r.res.unsafe, [], 'response: boundary sum is exact'); assert.equal(r.res.f, M);
  assert.ok(r.res.days.every(x => x[0] === true));
  // Overflow: every daily counter and every day's exports is safe; only the 7-day sums are not.
  r = await run([M - 1, 5], [0, 0, M - 1, 5]);
  assert.equal(r.st, 'valid', 'each daily counter is valid');
  assert.match(r.exp, /Export total too large to show exactly/); assert.doesNotMatch(r.exp, /9,007,199,254,740,99[2-9]|exports recorded/);
  assert.match(r.exp, /PDF too large to show exactly/); assert.match(r.exp, /Print too large to show exactly/);
  assert.match(r.feat, /total exceeds the exactly representable range/);
  assert.doesNotMatch(r.feat, /contradicts/, 'an overflow is not reported as a contract contradiction');
  // Response: the legacy sum is unchanged (outside the safe range, possibly inexact, still called valid); the additive flag marks it.
  assert.ok(r.res.f > M && !Number.isSafeInteger(r.res.f), 'legacy featureLast7 sum is outside the safe range, as before');
  assert.deepEqual(r.res.unsafe, ['download_pdf']);
  assert.ok(r.res.days.every(x => x[0] === true), 'each day is still exact');
  // One day whose own parts overflow: exportsSafe false, the day is excluded, not summed.
  r = await run([M], [5]);
  assert.equal(r.res.days[6][0], false, 'response: exportsSafe false for that day');
  assert.match(r.exp, /excludes 1 day with invalid, inconsistent, unknown or too-large counts/);
  assert.doesNotMatch(r.exp, /9,007,199,254,740,99[2-9]/);
});

test('freshness: the 7-day range is explicit; an older anchored response and a tab crossing report-zone midnight with a failed refresh are labeled, not implied current', { skip }, async (t) => {
  const { page, errors } = await openAdmin(t, cohortSeed(), {}, { clock: true });
  await page.waitForFunction(() => window.LAST_ANALYTICS && /Window:/.test(document.getElementById('stocks').textContent), null, { timeout: 15000 });
  const txt = async () => [(await page.innerText('#crypto')).replace(/\s+/g, ' '), (await page.innerText('#stocks')).replace(/\s+/g, ' ')];
  for (const c of await txt()) { assert.match(c, /Window: 2027-01-14 to 2027-01-20 \(America\/New_York days\)\./); assert.doesNotMatch(c, /earlier report day/); }
  // Synthetic older anchored response rendered "today": range shown, flagged older.
  await page.evaluate(() => { const d = structuredClone(LAST_ANALYTICS); d.reportDay = '2027-01-18'; d.dailyBreakdown = d.dailyBreakdown.slice(0, -2);
    renderFeatureAdoption(d); renderExportBars(d); });
  for (const c of await txt()) assert.match(c, /Window: 2027-01-12 to 2027-01-18 .*earlier report day than today \(2027-01-20\); refresh for the current window/);
  await page.evaluate(() => { renderFeatureAdoption(LAST_ANALYTICS); renderExportBars(LAST_ANALYTICS); });
  // Open tab crosses New York midnight (FAKE_NOW is 15:00 NY) with NO rerender: the tick updates the warning.
  const before = await page.evaluate(() => document.getElementById('crypto').innerHTML);
  await page.clock.fastForward(8 * 3600 * 1000 + 59 * 60000);   // 23:59 NY: still the same day
  for (const c of await txt()) assert.doesNotMatch(c, /earlier report day/);
  await page.clock.fastForward(2 * 60000);                      // 00:01 NY, next day
  for (const c of await txt()) assert.match(c, /earlier report day than today \(2027-01-21\)/, 'open tab marked at rollover');
  assert.equal((await page.evaluate(() => document.getElementById('crypto').innerHTML)).replace(/<span class="l7-range"[^>]*>[^<]*<\/span>/, ''), before.replace(/<span class="l7-range"[^>]*>[^<]*<\/span>/, ''), 'only the range note changed; no rerender');
  // Then a failed refresh keeps the old data: dated, and the range still names its days.
  await page.route('**/admin/analytics', r => r.fulfill({ status: 500, headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' }, body: '{"error":"synthetic failure"}' }));
  await page.click('#refresh-btn');
  await page.waitForFunction(() => /showing data from/.test(document.getElementById('refresh-error').textContent), null, { timeout: 15000 });
  assert.match(await page.textContent('#refresh-error'), /showing data from Jan 20, \d/, 'stale label carries its date');
  for (const c of await txt()) assert.match(c, /Window: 2027-01-14 to 2027-01-20.*earlier report day/, 'retained cards still name their real range and age');
  // Omitted or invalid zone: no report-zone "today" is claimed (the browser zone is never substituted).
  for (const tz of [undefined, 'Not/AZone', 42]) {
    const c = await page.evaluate((tz) => { const d = structuredClone(LAST_ANALYTICS); if (tz === undefined) delete d.reportTimezone; else d.reportTimezone = tz;
      renderFeatureAdoption(d); return document.getElementById('crypto').innerText.replace(/\s+/g, ' '); }, tz);
    assert.match(c, /Window: 2027-01-14 to 2027-01-20 \(report time zone not reported or invalid\)\./, String(tz));
    assert.doesNotMatch(c, /earlier report day|today \(/, String(tz));
  }
  assert.deepEqual(errors, []);
});

test('freshness: browser zone differs from the report zone; the warning follows the report zone, not the browser', { skip }, async (t) => {
  // Browser in Tokyo (already Jan 21 at FAKE_NOW); report zone New York (still Jan 20).
  const { page, errors } = await openAdmin(t, cohortSeed(), {}, { clock: true, timezoneId: 'Asia/Tokyo' });
  await page.waitForFunction(() => window.LAST_ANALYTICS && /Window:/.test(document.getElementById('crypto').textContent), null, { timeout: 15000 });
  assert.equal(await page.evaluate(() => new Date().getDate()), 21, 'browser-local day is the 21st');
  const c = (await page.innerText('#crypto')).replace(/\s+/g, ' ');
  assert.match(c, /Window: 2027-01-14 to 2027-01-20 \(America\/New_York days\)\./);
  assert.doesNotMatch(c, /earlier report day/, 'not flagged just because the browser zone is ahead');
  assert.deepEqual(errors, []);
});


test('System Health grid: balanced rows for 1-9 services at 1440/1280/1100/900/390/320; >= 210px cards, no clipped text, status semantics unchanged', { skip }, async (t) => {
  const { page, errors } = await openAdmin(t, cohortSeed(), {}, { viewport: { width: 1440, height: 900 }, view: 'system' });
  await page.waitForFunction(() => document.querySelectorAll('#sentry-grid .sentry-card').length > 0, null, { timeout: 15000 });
  const statuses = ['ok', 'degraded', 'down', 'unconfigured', 'ok', 'ok', 'warn', 'ok', 'ok'];
  for (const w of [1440, 1280, 1100, 900, 390, 320]) {
    await page.setViewportSize({ width: w, height: 900 });
    for (let n = 1; n <= 9; n++) {
      const g = await page.evaluate(async ({ n, statuses }) => {
        const checks = Array.from({ length: n }, (_, i) => ({ name: 'svc' + i, status: statuses[i], latencyMs: 100 + i, message: 'a fairly long synthetic status message ' + i }));
        renderSentryGrid({ checks, checkedAt: Date.now() }, false);
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        const grid = document.getElementById('sentry-grid'), cards = [...grid.querySelectorAll('.sentry-card')], gr = grid.getBoundingClientRect();
        const rows = {}; cards.forEach(c => { const y = Math.round(c.getBoundingClientRect().top); rows[y] = (rows[y] || 0) + 1; });
        return { rows: Object.values(rows), minW: Math.min(...cards.map(c => c.getBoundingClientRect().width)), inside: cards.every(c => { const r = c.getBoundingClientRect(); return r.left >= gr.left - 1 && r.right <= gr.right + 1; }),
          clipped: cards.filter(c => c.scrollWidth > c.clientWidth + 1).length, classes: cards.map(c => c.className), gw: gr.width };
      }, { n, statuses });
      const tag = `${w}px n=${n} rows=${JSON.stringify(g.rows)}`;
      // Uniform grid: fewest rows for the columns that fit, then the fewest columns for those rows.
      // (A remainder can be unavoidable: 7 cards with 3 fitting is 3+3+1.)
      const fit = Math.max(1, Math.floor((g.gw + 12) / 222)), rows = Math.ceil(n / fit), cols = Math.ceil(n / rows);
      assert.deepEqual(g.rows, Array.from({ length: rows }, (_, i) => i < rows - 1 ? cols : n - cols * (rows - 1)), tag + ` (fit ${fit})`);
      if (n % fit !== 1 || fit === 1) assert.ok(g.rows.length === 1 || g.rows[g.rows.length - 1] > 1 || n === 1 || cols === 1 || n - cols * (rows - 1) === 1, tag);
      assert.ok(g.minW >= 210 - 1 || g.rows.every(r => r === 1), tag + ': cards keep >= 210px (or a single column) ' + g.minW);
      assert.ok(g.inside && g.clipped === 0, tag + ': inside grid, no clipped text');
      assert.deepEqual(g.classes, statuses.slice(0, n).map(s => 'sentry-card ' + s), tag + ': status classes unchanged');
      if (w <= 390) assert.ok(g.rows.every(r => r === 1), tag + ': one column on mobile');
    }
  }
  // The real six-service report at 1440: 3 + 3, not 5 + 1.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate(() => renderSentryView());
  await page.waitForTimeout(100);
  const real = await page.evaluate(() => { const g = document.getElementById('sentry-grid'), rows = {}; g.querySelectorAll('.sentry-card').forEach(c => { const y = Math.round(c.getBoundingClientRect().top); rows[y] = (rows[y] || 0) + 1; });
    return { rows: Object.values(rows), n: g.querySelectorAll('.sentry-card').length, fit: Math.max(1, Math.floor((g.clientWidth + 12) / 222)) }; });
  if (real.n) { const rows = Math.ceil(real.n / real.fit), cols = Math.ceil(real.n / rows); assert.equal(real.rows[0], cols, 'real report: ' + JSON.stringify(real)); }
  assert.deepEqual(errors, []);
});


test('System Health grid lifecycle: count changes, empty and stale states, repeated renders, threshold widths, one observer, no loop; window-resize fallback without ResizeObserver', { skip }, async (t) => {
  const rowsOf = (page) => page.evaluate(async () => { await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const rows = {}; document.querySelectorAll('#sentry-grid .sentry-card').forEach(c => { const y = Math.round(c.getBoundingClientRect().top); rows[y] = (rows[y] || 0) + 1; });
    return Object.values(rows); });
  const R = (page, n, stale = false) => page.evaluate(({ n, stale }) => renderSentryGrid(n == null ? null : { checks: Array.from({ length: n }, (_, i) => ({ name: 's' + i, status: 'ok', latencyMs: 1 })), checkedAt: Date.now() }, stale), { n, stale });
  for (const mode of ['observer', 'no-observer']) {
    const init = mode === 'observer'
      ? () => { const RO = window.ResizeObserver; window.__ro = { made: 0, cb: 0 };
          window.ResizeObserver = class extends RO { constructor(f) { let mine = false; super((...a) => { if (mine) window.__ro.cb++; f(...a); }); this.__mark = () => { mine = true; }; }
            observe(el, o) { if (el && el.id === 'sentry-grid') { window.__ro.obs = (window.__ro.obs || 0) + 1; window.__ro.live = (window.__ro.live || 0) + 1; window.__obsEl = el; this.__mark(); } return super.observe(el, o); }
            unobserve(el) { if (el && el.id === 'sentry-grid') window.__ro.live--; return super.unobserve(el); } };
          const C = window.ResizeObserver; window.ResizeObserver = new Proxy(C, { construct(T, a) { window.__ro.made++; return new T(...a); } }); }
      : () => { delete window.ResizeObserver; const add = window.addEventListener; window.__rl = 0;
          window.addEventListener = function (type, ...a) { if (type === 'resize') window.__rl++; return add.call(this, type, ...a); }; };
    const { page, errors } = await openAdmin(t, cohortSeed(), {}, { viewport: { width: 1440, height: 900 }, initScript: init, view: 'system' });
    await page.waitForFunction(() => document.querySelectorAll('#sentry-grid .sentry-card').length > 0, null, { timeout: 15000 });
    const tag = mode;
    // Count changes and empty/stale states.
    await R(page, 6); assert.deepEqual(await rowsOf(page), [3, 3], tag);
    await R(page, 2); assert.deepEqual(await rowsOf(page), [2], tag + ': fewer services');
    await R(page, null);
    assert.equal(await page.evaluate(() => document.getElementById('sentry-grid').style.gridTemplateColumns), '', tag + ': empty state resets columns');
    assert.match(await page.textContent('#sentry-grid'), /No health check has been recorded yet/);
    await R(page, 7, true);
    assert.deepEqual(await rowsOf(page), [4, 3], tag + ': stale report balanced too');
    assert.ok(await page.evaluate(() => document.getElementById('sentry-grid').classList.contains('is-stale') && [...document.querySelectorAll('#sentry-grid .sentry-card')].every(c => c.classList.contains('stale'))), tag + ': stale semantics kept');
    // Repeated renders do not add observers.
    for (let i = 0; i < 5; i++) await R(page, 6);
    // Rebuild the section card the way startup does (innerHTML), several times: the live node is watched, nothing accumulates.
    const base = await page.evaluate(() => window.__rl || 0);
    for (let i = 0; i < 3; i++) {
      await page.evaluate(() => { const card = document.getElementById('sentry-grid').closest('.section-card'); card.innerHTML = card.innerHTML; });
      await R(page, 6);
    }
    if (mode === 'observer') {
      const ro = await page.evaluate(() => ({ live: window.__ro.live, same: window.__obsEl === document.getElementById('sentry-grid'), connected: window.__obsEl.isConnected }));
      assert.deepEqual(ro, { live: 1, same: true, connected: true }, 'exactly one observed grid, the live one');
    } else assert.equal(await page.evaluate(() => window.__rl), base, 'no extra resize listeners after rebuilds');
    // Widths straddling the 5- and 4-column thresholds (fit = floor((w + 12) / 222)) - re-balanced with no re-render.
    const seen = [];
    for (const w of [1440, 1250, 1200, 1150, 1100, 1000, 900, 700, 390, 1440]) {
      await page.setViewportSize({ width: w, height: 900 }); await page.waitForTimeout(150);
      const [cols, fit, cw] = await page.evaluate(() => { const g = document.getElementById('sentry-grid');
        return [g.style.gridTemplateColumns, Math.max(1, Math.floor((g.clientWidth + 12) / 222)), Math.min(...[...g.children].map(c => c.getBoundingClientRect().width))]; });
      const rows = await rowsOf(page), expRows = Math.ceil(6 / fit);
      seen.push(w + ':' + rows.join('+'));
      assert.equal(rows.length, expRows, `${tag} ${w}px: ${rows} (fit ${fit}, ${cols})`);
      assert.ok(Math.max(...rows) - Math.min(...rows) <= Math.ceil(6 / expRows) - 1, `${tag} ${w}px: rows ${rows}`);
      assert.ok(rows.length === 1 || rows[rows.length - 1] >= 2 || fit === 1, `${tag} ${w}px: no single orphan card for 6 services`);
      assert.ok(cw >= 209 || rows.every(r => r === 1), `${tag} ${w}px: card width ${cw}`);
    }
    if (mode === 'observer') {
      const before = await page.evaluate(() => window.__ro.cb); await page.waitForTimeout(500);
      assert.equal(await page.evaluate(() => window.__ro.cb), before, 'no resize loop: observer is quiet when nothing changes');
    }
    assert.deepEqual(errors, []);
    await page.close();
  }
});

test('System Health grid with the native ResizeObserver (no wrapper, real timers, section in view): resizing re-balances without a re-render', { skip }, async (t) => {
  const { page, errors } = await openAdmin(t, cohortSeed(), {}, { viewport: { width: 1440, height: 900 }, view: 'system' });
  await page.waitForFunction(() => document.querySelectorAll('#sentry-grid .sentry-card').length > 0, null, { timeout: 15000 });
  await page.evaluate(() => renderSentryGrid({ checks: Array.from({ length: 6 }, (_, i) => ({ name: 's' + i, status: 'ok', latencyMs: 1 })), checkedAt: Date.now() }, false));
  const read = () => page.evaluate(async () => { const g = document.getElementById('sentry-grid'); g.scrollIntoView({ block: 'center' });
    await new Promise(r => setTimeout(r, 300));
    const rows = {}; g.querySelectorAll('.sentry-card').forEach(c => { const y = Math.round(c.getBoundingClientRect().top); rows[y] = (rows[y] || 0) + 1; });
    const r = g.getBoundingClientRect(); return { cols: g.style.gridTemplateColumns, rows: Object.values(rows), inView: r.top < innerHeight && r.bottom > 0, w: g.clientWidth }; });
  let g = await read(); assert.ok(g.inView); assert.deepEqual(g.rows, [3, 3], JSON.stringify(g));
  await page.setViewportSize({ width: 700, height: 900 });
  g = await read(); assert.ok(g.inView); assert.deepEqual(g.rows, [2, 2, 2], '700px, no re-render: ' + JSON.stringify(g));
  await page.setViewportSize({ width: 1440, height: 900 });
  g = await read(); assert.deepEqual(g.rows, [3, 3], 'back to 1440: ' + JSON.stringify(g));
  // After another card rebuild + render, native resize still re-balances the new node.
  await page.evaluate(() => { const card = document.getElementById('sentry-grid').closest('.section-card'); card.innerHTML = card.innerHTML;
    renderSentryGrid({ checks: Array.from({ length: 6 }, (_, i) => ({ name: 's' + i, status: 'ok', latencyMs: 1 })), checkedAt: Date.now() }, false); });
  await page.setViewportSize({ width: 700, height: 900 });
  g = await read(); assert.deepEqual(g.rows, [2, 2, 2], 'after rebuild, 700px: ' + JSON.stringify(g));
  assert.deepEqual(errors, []);
});

test('user directory controls at 1280 and 390: search (incl. no results), sort direction and ties, paging, filter change from a later page, email masking, keyboard', { skip }, async (t) => {
  const D = 86400000, seed = {};
  for (let i = 0; i < 120; i++) {
    const id = 'u' + String(i).padStart(3, '0');
    seed['user:' + id + '@example.test'] = { email: id + '@example.test', name: i % 10 === 0 ? 'Zed ' + id : 'User ' + id,
      createdAt: FAKE_NOW - (i < 10 ? 50 : i) * D,   // u000-u009 tie on createdAt
      lastSeen: i % 7 === 0 ? undefined : FAKE_NOW - i * 3600000, downloadsUsed: i % 5 };
  }
  // Not produced by any writer (they store email + numeric times); corrupt/legacy KV shapes only.
  seed['user:noemail-key'] = { name: 'No Email', createdAt: FAKE_NOW - 3 * D };                   // record without an email field
  seed['user:badts@example.test'] = { email: 'badts@example.test', name: 'Bad Ts', createdAt: 'yesterday' };   // malformed createdAt
  seed['user:farts@example.test'] = { email: 'farts@example.test', name: 'Far Ts', createdAt: 9e15, lastSeen: 9e15 };   // finite, outside the JS Date range
  seed['user:zerols@example.test'] = { email: 'zerols@example.test', name: 'Zero Ls', createdAt: FAKE_NOW - 4 * 86400000, lastSeen: 0 };   // API maps 0 -> null
  seed['user:nullls@example.test'] = { email: 'nullls@example.test', name: 'Null Ls', createdAt: FAKE_NOW - 5 * 86400000, lastSeen: null };
  seed['user:isots@example.test'] = { email: 'isots@example.test', name: 'Iso Ts', createdAt: '2027-01-10T00:00:00Z', lastSeen: '2027-01-19T00:00:00Z' };   // ISO strings: unknown, like any non-number
  for (const w of [1280, 390]) {
    const { page, errors, calls } = await openAdmin(t, seed, {}, { viewport: { width: w, height: 900 }, clock: true, view: 'users' });
    await page.waitForFunction(() => /of 126 users/.test(document.getElementById('user-dir-count').textContent), null, { timeout: 15000 });
    const st = () => page.evaluate(() => ({ count: document.getElementById('user-dir-count').textContent, pageTxt: document.getElementById('user-page').textContent,
      rows: [...document.querySelectorAll('#user-dir-body tr')].map(r => r.cells[0].textContent), more: document.getElementById('user-more-btn').disabled, less: document.getElementById('user-less-btn').disabled,
      pager: getComputedStyle(document.getElementById('user-dir-more')).display }));
    const tag = w + 'px';
    let s = await st();
    assert.match(s.count, /^1–50 of 126 users/, tag); assert.equal(s.rows.length, 50); assert.equal(s.pageTxt, 'Page 1 of 3'); assert.equal(s.less, true); assert.equal(s.more, false);
    // Keyboard paging.
    await page.locator('#user-more-btn').focus(); await page.keyboard.press('Enter');
    s = await st(); assert.match(s.count, /^51–100 of 126/, tag); assert.equal(s.pageTxt, 'Page 2 of 3'); assert.equal(s.rows.length, 50);
    await page.locator('#user-more-btn').focus(); await page.keyboard.press('Space');
    s = await st(); assert.match(s.count, /^101–126 of 126/, tag); assert.equal(s.rows.length, 26); assert.equal(s.more, true);
    // Masking toggles on a later page keep the page and rows. Masking is visual: the rendered table
    // (text, title, aria-label) drops full addresses, but the API response still carries them.
    const masked = async () => page.evaluate(() => document.getElementById('user-hide-emails').checked);
    for (const want of [!(await masked()), !(!(await masked()))]) {
      await page.locator('#user-hide-emails').focus(); await page.keyboard.press('Space');
      assert.equal(await masked(), want);
      s = await st(); assert.equal(s.pageTxt, 'Page 3 of 3', tag + ': mask keeps page'); assert.equal(s.rows.length, 26);
      const html = await page.evaluate(() => document.getElementById('user-dir-table').outerHTML);
      if (want) {
        assert.ok(s.rows.every(e => /^.\*\*\*@|^\(no email\)$/.test(e)), tag + ': all masked ' + s.rows.slice(0, 3));
        assert.equal(/u1\d\d@example\.test/.test(html), false, tag + ': no full address anywhere in the table DOM');
      } else assert.ok(s.rows.some(e => /^u1\d\d@example\.test$/.test(e)), tag + ': unmasked shows addresses');
    }
    assert.ok(await page.evaluate(() => ALL_USERS.some(u => u.email === 'u119@example.test')), 'the response still holds full addresses (masking is visual only)');
    if (await masked()) { await page.locator('#user-hide-emails').focus(); await page.keyboard.press('Space'); }   // unmasked for the order checks
    // Filter change from page 3 returns to page 1 with a consistent range.
    await page.fill('#user-search', 'zed');
    s = await st(); assert.match(s.count, /^1–12 of 12 users/, tag); assert.equal(s.rows.length, 12); assert.equal(s.pager, 'none');
    await page.fill('#user-search', 'no-such-user');
    s = await st(); assert.match(s.count, /^0 users/, tag); assert.deepEqual(s.rows, ['No matches. Try a different search.']); assert.equal(s.pager, 'none');
    await page.fill('#user-search', '');
    // Sort direction and ties: oldest vs newest are reverses except within ties, which keep a stable order.
    const order = async (v) => { await page.selectOption('#user-sort', v); await page.waitForTimeout(50);
      const all = []; for (;;) { all.push(...(await st()).rows); if (await page.evaluate(() => document.getElementById('user-more-btn').disabled)) break; await page.click('#user-more-btn'); } return all; };
    const newest = await order('newest'), oldest = await order('oldest');
    assert.equal(newest.length, 126); assert.equal(new Set(newest).size, 126, tag + ': every record once across pages');
    // Non-number createdAt (malformed, ISO, missing email record has a number) sorts as missing in both directions,
    // and displays as "-", so placement and display agree.
    for (const [nm, list] of [['newest', newest], ['oldest', oldest]]) {
      const pos = (e) => list.indexOf(e), unk = ['badts@example.test', 'isots@example.test', 'farts@example.test'].map(pos);
      assert.ok(unk.every(p => p >= 0), nm + ' ' + unk);
      if (nm === 'newest') assert.ok(unk.every(p => p >= list.length - 3), nm + ': unknown dates last when newest-first ' + unk);
      else assert.ok(unk.every(p => p <= 2), nm + ': unknown dates first when oldest-first ' + unk);
    }
    const ties = newest.filter(e => /^u00\d@|^u\*\*\*@/.test(e) && false).concat(newest.filter(e => /^u00\d@/.test(e)));
    assert.deepEqual(oldest.filter(e => /^u00\d@/.test(e)), ties, tag + ': ties keep one stable order in both directions');
    const known = (l) => l.filter(e => /^u\d{3}@/.test(e) && !/^u00\d@/.test(e));
    assert.deepEqual(known(oldest), known(newest).reverse(), tag + ': oldest reverses newest for distinct numeric dates');
    // Corrupt-record rows: no-email row has no delete control and shows a placeholder; bad date shows "-".
    await page.fill('#user-search', 'no email');
    s = await st(); assert.equal(s.rows[0], '(no email)', tag);
    assert.equal(await page.locator('#user-dir-body button[data-delete-index]').count(), 0, tag + ': no destructive action for an absent identity');
    assert.match(await page.innerText('#user-dir-body'), /No email on record; delete unavailable/);
    for (const [q, joined, seen] of [['bad ts', '-', 'Not recorded'], ['iso ts', '-', '-'], ['far ts', '-', '-'], ['zero ls', /2027/, 'Not recorded'], ['null ls', /2027/, 'Not recorded'], ['u007', /2026|2027/, 'Not recorded'], ['u001', /2026|2027/, /^1h ago$/]]) {
      await page.fill('#user-search', q);
      const cells = await page.evaluate(() => [...document.querySelector('#user-dir-body tr').cells].slice(2, 4).map(c => c.textContent));
      const m = (v, e) => e instanceof RegExp ? assert.match(v, e, tag + ' ' + q) : assert.equal(v, e, tag + ' ' + q);
      m(cells[0], joined); m(cells[1], seen);
      assert.notEqual(cells[1], 'Never', tag + ': a missing lastSeen is not proof of "Never"');
    }
    // Direct renderer input (bypassing the worker's 0 -> null): a raw 0 is "Not recorded", never timeAgo's "Never".
    assert.equal(await page.evaluate(() => { const keep = ALL_USERS; ALL_USERS = [{ email: 'raw0@example.test', createdAt: 0, lastSeen: 0 }];
      document.getElementById('user-search').value = ''; filterUsers(); const c = [...document.querySelector('#user-dir-body tr').cells].slice(2, 4).map(x => x.textContent);
      ALL_USERS = keep; filterUsers(); return c.join('|'); }), '-|Not recorded', tag + ': raw 0 timestamps');
    // Recently active / least recently active: out-of-range and non-number lastSeen sort with missing ones.
    const recent = await order('recent'), inactive = await order('inactive');
    for (const e of ['farts@example.test', 'isots@example.test', 'zerols@example.test']) {
      assert.ok(recent.indexOf(e) > recent.indexOf('u001@example.test'), tag + ' recent: ' + e + ' after a real lastSeen');
      assert.ok(inactive.indexOf(e) < inactive.indexOf('u001@example.test'), tag + ' inactive: ' + e + ' before a real lastSeen');
    }
    // A normal row still offers delete; clicking it only opens the typed-confirmation prompt (cancelled, nothing sent).
    await page.fill('#user-search', 'u005');
    const calls0 = calls.filter(c => /delete/i.test(c)).length;
    await page.click('#user-dir-body button[data-delete-index]');
    assert.equal(await page.evaluate(() => document.getElementById('delete-dialog').open), true, tag + ': typed-confirmation dialog opens');
    assert.match(await page.textContent('#delete-email'), /^u005@example\.test$/, tag + ': dialog names the row\'s real identity');
    assert.equal(await page.evaluate(() => document.getElementById('delete-go').disabled), true, tag + ': confirm disabled until the address is typed');
    await page.keyboard.press('Escape'); await page.waitForTimeout(100);
    assert.equal(await page.evaluate(() => document.getElementById('delete-dialog').open), false);
    assert.equal(calls.filter(c => /delete/i.test(c)).length, calls0, tag + ': no delete request sent');
    await page.fill('#user-search', '');
    // Keyboard: (1) Tab reaches the sort select; (2) type-ahead on the focused, closed select changes the
    // selection (the native popup's open/arrow/Enter sequence does not commit in this headless build);
    // (3) the rows re-sort accordingly.
    await page.selectOption('#user-sort', 'newest');
    await page.focus('#user-search'); await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'user-sort', tag + ': Tab reaches the sort control');
    await page.keyboard.press('m'); await page.waitForTimeout(100);
    assert.equal(await page.inputValue('#user-sort'), 'downloads', tag + ': keyboard type-ahead selects "Most downloads"');
    const top = (await st()).rows[0];
    assert.equal(await page.evaluate((e) => ALL_USERS.find(u => u.email === e).downloadsUsed, top), 4, tag + ': most downloads first after the keyboard change');
    assert.deepEqual(errors, [], tag + ': no page errors');
    await page.close();
  }
});


test('directory identity collision in the UI: corrupt row A (showing the email of B) has no Delete; consistent B has its real server ref and its dialog names B; nothing sent', { skip }, async (t) => {
  const { createHash } = await import('node:crypto');
  const digest = (k) => createHash('sha256').update('delete-ref:' + k).digest('hex').slice(0, 16);
  const seed = { 'user:coll-a@example.test': { email: 'coll-b@example.test', name: 'Source A', createdAt: FAKE_NOW - 2 * 86400000 },
    'user:coll-b@example.test': { email: 'coll-b@example.test', name: 'Target B', createdAt: FAKE_NOW - 86400000 } };
  const { page, errors, calls } = await openAdmin(t, seed, {}, { view: 'users' });
  await page.waitForFunction(() => document.querySelectorAll('#user-dir-body tr').length === 2, null, { timeout: 15000 });
  const rows = await page.evaluate(() => [...document.querySelectorAll('#user-dir-body tr')].map(r => ({ name: r.cells[1].textContent, del: !!r.querySelector('button[data-delete-index]'), note: r.cells[8].textContent })));
  const A = rows.find(r => r.name === 'Source A'), B = rows.find(r => r.name === 'Target B');
  assert.equal(A.del, false, 'corrupt A: no Delete'); assert.match(A.note, /Record does not match its storage key; delete unavailable/);
  assert.equal(B.del, true, 'consistent B: Delete offered');
  const refs = await page.evaluate(() => ALL_USERS.map(u => [u.name, u.deletable, u.deleteRef]).sort());
  assert.deepEqual(refs, [['Source A', false, null], ['Target B', true, digest('user:coll-b@example.test')]], 'refs as the real worker sent them');
  await page.click('#user-dir-body tr:has(td:text-is("Target B")) button[data-delete-index]');
  assert.equal(await page.evaluate(() => document.getElementById('delete-dialog').open), true);
  assert.equal(await page.textContent('#delete-email'), 'coll-b@example.test');
  await page.keyboard.press('Escape');
  assert.equal(calls.filter(c => /delete/i.test(c)).length, 0, 'nothing sent');
  assert.deepEqual(errors, []);
});

// Each response shape is served as JSON through the intercepted list endpoint (not mutated in the page).
const shapeUser = (extra) => ({ email: 'one@example.test', name: 'One', createdAt: FAKE_NOW - 86400000, ...extra });
for (const [lbl, extra, note] of [
  ['old backend: deletable and deleteRef both absent', {}, /Delete check not reported in this response; delete unavailable/],
  ['mixed: deletable true, deleteRef absent on the wire', { deletable: true }, /Delete check malformed in this response; delete unavailable/],
  ['malformed: empty ref', { deletable: true, deleteRef: '' }, /Delete check malformed in this response; delete unavailable/],
  ['malformed: null ref with deletable true', { deletable: true, deleteRef: null }, /Delete check malformed in this response; delete unavailable/],
  ['malformed: short ref', { deletable: true, deleteRef: 'abc' }, /Delete check malformed in this response; delete unavailable/],
  ['malformed: ref present, deletable absent', { deleteRef: 'a'.repeat(16) }, /Delete check malformed in this response; delete unavailable/],
]) {
  test('delete gate from a JSON list response, ' + lbl, { skip }, async (t) => {
    const body = { users: [shapeUser(extra)], total: 1, unreadable: 0 };
    const wire = JSON.parse(JSON.stringify(body)).users[0];
    assert.equal('deleteRef' in wire, 'deleteRef' in extra, 'deleteRef presence survives JSON'); assert.equal('deletable' in wire, 'deletable' in extra, 'deletable presence survives JSON');
    const { page, errors, calls } = await openAdmin(t, {}, { '/admin/users': { respond: () => ({ status: 200, body }) } }, { view: 'users' });
    await page.waitForSelector('#user-dir-body tr');
    assert.deepEqual(await page.evaluate(() => ['deleteRef' in ALL_USERS[0], 'deletable' in ALL_USERS[0]]), ['deleteRef' in extra, 'deletable' in extra], 'the page received the shape as sent');
    assert.equal(await page.locator('#user-dir-body button[data-delete-index]').count(), 0, 'no Delete rendered');
    assert.match(await page.innerText('#user-dir-body'), note);
    // Separate check of the click handler: an injected (visible) button for this row must not open the dialog.
    await page.evaluate(() => { const b = document.createElement('button'); b.dataset.deleteIndex = '0'; b.id = 'inj'; b.textContent = 'inj'; document.querySelector('#user-dir-body td').appendChild(b); });
    await page.click('#inj');
    assert.equal(await page.evaluate(() => document.getElementById('delete-dialog').open), false, 'click handler refuses too');
    assert.equal(calls.filter(c => /delete/i.test(c)).length, 0);
    assert.deepEqual(errors, []);
  });
}

test('delete dialog forwards the exact ref the list response gave for the clicked row (sentinel, not a recomputed digest)', { skip }, async (t) => {
  const sentinel = 'feedfacecafebeef';
  const body = { users: [shapeUser({ deletable: true, deleteRef: sentinel }), { email: 'two@example.test', name: 'Two', createdAt: FAKE_NOW - 2 * 86400000, deletable: true, deleteRef: '0123456789abcdef' }], total: 2, unreadable: 0 };
  const sent = [];
  const { page, errors } = await openAdmin(t, {}, { '/admin/users': { respond: () => ({ status: 200, body }) },
    '/admin/users/delete': { respond: () => ({ status: 409, body: { error: 'This row does not match that account. Reload the directory and try again.' } }) } }, { view: 'users' });
  page.on('request', r => { if (r.url().endsWith('/admin/users/delete')) sent.push(JSON.parse(r.postData())); });
  await page.waitForFunction(() => document.querySelectorAll('#user-dir-body button[data-delete-index]').length === 2, null, { timeout: 15000 });
  await page.click('#user-dir-body tr:has(td:text-is("One")) button[data-delete-index]');
  await page.fill('#delete-confirm', 'one@example.test');
  await page.click('#delete-go');
  await page.waitForFunction(() => /does not match/.test(document.body.innerText), null, { timeout: 15000 });
  assert.deepEqual(sent, [{ email: 'one@example.test', confirm: 'one@example.test', ref: sentinel }], 'the clicked row ref, verbatim');
  assert.deepEqual(errors, []);
});

test('delete dialog against the real worker: the clicked row ref succeeds and deletes only that synthetic record', { skip }, async (t) => {
  const { createHash } = await import('node:crypto');
  const digest = (k) => createHash('sha256').update('delete-ref:' + k).digest('hex').slice(0, 16);
  const seed = { ...U('one', { createdAt: FAKE_NOW - 86400000, name: 'One' }), ...U('two', { createdAt: FAKE_NOW - 2 * 86400000, name: 'Two' }) };
  const { page, errors, env } = await openAdmin(t, seed, {}, { view: 'users' });
  await page.waitForFunction(() => document.querySelectorAll('#user-dir-body button[data-delete-index]').length === 2, null, { timeout: 15000 });
  const sent = [];
  page.on('request', r => { if (r.url().endsWith('/admin/users/delete')) sent.push(JSON.parse(r.postData())); });
  await page.click('#user-dir-body tr:has(td:text-is("Two")) button[data-delete-index]');
  await page.fill('#delete-confirm', 'two@example.test');
  // The POST is sent from the dialog's close handler, after it closes: wait for the response itself.
  const done = page.waitForResponse(r => r.url().endsWith('/admin/users/delete'), { timeout: 15000 });
  await page.click('#delete-go');
  assert.equal((await done).status(), 200);
  assert.deepEqual(sent, [{ email: 'two@example.test', confirm: 'two@example.test', ref: digest('user:two@example.test') }]);
  assert.equal(await env.HIREFLOW_KV.get('user:two@example.test'), null);
  assert.notEqual(await env.HIREFLOW_KV.get('user:one@example.test'), null, 'the other row untouched');
  assert.deepEqual(errors, []);
});

// ---- Caveat disclosures, outcomes semantics, display buckets, responsive tables ----
test('outcomes: missing fields, no responses, a genuine zero and real answers render distinctly; never 0% without respondents', { skip }, async (t) => {
  const { page, errors } = await openAdmin(t, { ...U('a', { createdAt: FAKE_NOW - 86400000 }) }, {}, { view: 'outcomes' });
  await page.waitForSelector('#outcomes-grid .mini-stat');
  const r = (o, q) => page.evaluate(([o, q]) => {
    renderOutcomes({ outcomes: o, quality: q === undefined ? undefined : { outcomes: q } });
    _dl('q-out', _outcomeRows(q || {}));
    const t = (sel) => document.querySelector(sel).textContent.replace(/\s+/g, ' ').trim();
    return { win: t('#win-share'), grid: t('#outcomes-grid'), rows: t('#q-out') };
  }, [o, q]);
  const full = { interviewEvents: 0, offerEvents: 0, winsTotal: 0, winsLast30: 0 };
  // Missing quality.outcomes entirely: unknown, not "no responses", not 0%.
  let x = await r({}, undefined);
  assert.match(x.win, /unknown/);
  assert.doesNotMatch(x.win, /0%|no responses/);
  assert.match(x.grid, /Interview reports\s*unknown/, 'a missing event count is unknown, not 0');
  assert.match(x.rows, /Cohort size: accounts created on or after an unknown date that have ever exported\s*unknown in this response/);
  assert.match(x.rows, /Reported an interview or offer\s*unknown in this response/);
  // No respondents yet (exporters exist): a real 0 of N coverage, and no win share at all.
  x = await r(full, { since: '2026-08-29', exportersSince: 75, respondentsAmongExporters: 0, responseRateProxy: 0, respondents: 0, respondentsWithWin: 0, winShareOfRespondents: null, responses: 0, interview: 0, offer: 0, no: 0 });
  assert.match(x.win, /no responses.*Not evidence of zero wins/);
  assert.doesNotMatch(x.win, /\d%/);
  assert.match(x.rows, /Cohort coverage: of those, answered\s*0 of 75 \(0%\)/);
  assert.match(x.rows, /Reported an interview or offer\s*no responses yet/);
  assert.match(x.grid, /Interview reports\s*0\s*answers logged; none yet/);
  // Genuine zero wins among respondents: 0% is now true and shown.
  x = await r(full, { since: '2026-08-29', exportersSince: 10, respondentsAmongExporters: 4, responseRateProxy: 40, respondents: 4, respondentsWithWin: 0, winShareOfRespondents: 0, responses: 4, interview: 0, offer: 0, no: 4 });
  assert.match(x.win, /^Wins among respondents\s*0%\s*of 4 respondents, all time.*Cohort coverage: 4 of 10 answered \(signed up from 2026-08-29, ever exported\)\.$/);
  assert.match(x.rows, /0 of 4 \(0%\)/);
  // Real answers, and an impossible win count (more wins than respondents) is unknown.
  x = await r({ ...full, interviewEvents: 3, offerEvents: 1, winsTotal: 4 }, { since: '2026-08-29', exportersSince: 10, respondentsAmongExporters: 5, responseRateProxy: 50, respondents: 6, respondentsWithWin: 3, winShareOfRespondents: 50, responses: 7, interview: 3, offer: 1, no: 3 });
  assert.match(x.win, /50%\s*of 6 respondents, all time/);
  assert.match(x.rows, /Answers logged, all time \(7\)/);
  x = await r(full, { since: '2026-08-29', exportersSince: 2, respondentsAmongExporters: 3, respondents: 2, respondentsWithWin: 5 });
  assert.match(x.win, /unknown.*missing or inconsistent/);
  assert.match(x.rows, /Cohort coverage: of those, answered\s*unknown in this response/, 'coverage over 100% is not shown');
  assert.deepEqual(errors, []);
});

test('caveats: concise summary stays visible; full definitions sit in keyboard-operable disclosures', { skip }, async (t) => {
  const { page, errors } = await openAdmin(t, { ...U('a', { createdAt: FAKE_NOW - 86400000, aiUsed: true }), ...U('b', { createdAt: FAKE_NOW - 2 * 86400000 }) }, {});
  await page.waitForSelector('#act-rel details.cav');
  await showView(page, 'engagement');
  await page.waitForSelector('#daily-note details.cav');
  const vis = (sel) => page.$eval(sel, e => e.innerText.replace(/\s+/g, ' ').trim());
  // Collapsed: windows, denominators and lower-bound warnings are in the visible summary.
  await showView(page, 'overview');
  assert.match(await vis('#act-rel'), /Of all 2 current accounts, all time; recorded signals only \(lower bound\)\./);
  await showView(page, 'engagement');
  assert.match(await vis('#daily-note'), /Valid daily counters: visitors \d+, AI uses \d+, exports \d+ of 30 days; "no counter" is not a zero\./);
  await showView(page, 'system');
  assert.match(await vis('#sentry-rules'), /^Status rules and freshness$/, 'collapsed: only the summary line');
  // Every disclosure summary is focusable and toggles with the keyboard.
  const sums = await page.$$eval('details.cav > summary', s => s.map(x => x.textContent.trim()));
  assert.ok(sums.length >= 8, 'disclosures present: ' + sums.length);
  assert.ok(sums.every(s => s.length > 0));
  await showView(page, 'engagement');
  await page.focus('#daily-note details.cav > summary');
  await page.keyboard.press('Enter');
  assert.equal(await page.$eval('#daily-note details.cav', d => d.open), true);
  assert.match(await vis('#daily-note'), /New users: /, 'full text revealed');
  await page.keyboard.press('Space');
  assert.equal(await page.$eval('#daily-note details.cav', d => d.open), false);
  // Focus ring is visible on a summary.
  await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Tab');
  assert.notEqual(await page.$eval('#daily-note details.cav > summary', s => getComputedStyle(s).outlineStyle), 'none');
  // Sentry thresholds match the worker constants.
  assert.match(await page.textContent('#sentry-rules'), /2,000 ms.*KV, Resend, Google OAuth, Workers AI, static site.*older than 15 minutes \(3 missed runs\) is shown as Status unknown/s);
  // Removed duplicates stay removed; no paid-plan labels in the admin page.
  assert.equal(await page.$('#cash, #goals'), null);
  assert.doesNotMatch(await page.textContent('body'), /\b(premium|lifetime|free plan|paid plan|upgrade)\b/i);
  assert.deepEqual(errors, []);
});

test('display buckets: stage merge note, category labels, top-10 bars with an accessible "show all", template empty state, map colors from one scale, country-only directory', { skip }, async (t) => {
  const seed = { ...U('a', { createdAt: FAKE_NOW - 86400000, geo: { country: 'US', city: 'Springfield' } }), ...U('b', { createdAt: FAKE_NOW - 86400000, geo: { country: 'GB' } }) };
  const { page, errors } = await openAdmin(t, seed, {}, { view: 'users' });
  await page.waitForSelector('#user-dir-body tr');
  assert.match(await page.textContent('#user-dir-body'), /United States/);
  assert.doesNotMatch(await page.textContent('#user-dir-body'), /Springfield/, 'no city in the directory');
  const r = await page.evaluate(() => {
    const t = (sel) => document.querySelector(sel).textContent.replace(/\s+/g, ' ').trim();
    renderOnboarding({ totalUsers: 4, answered: 3, hasRole: 0, category: { other_or_default: 1, not_asked: 2, other: 1 },
      stage: { 'Actively applying now': 1, 'Actively applying': 1 }, stageNormalized: { 'Actively applying': 2 }, stageAliasesMerged: { 'Actively applying now': 1 } });
    const out = { stage: t('#onb-stage-bars'), cat: t('#onb-category-bars'), sub: t('#onb-sub') };
    renderOnboarding({ totalUsers: 0, answered: 0 });
    out.emptySub = t('#onb-sub');
    const many = {}; for (let i = 0; i < 13; i++) many['k' + i] = 20 - i;
    _renderHBars('onb-heard-bars', many, '#fff');
    const box = document.getElementById('onb-heard-bars'), more = box.querySelector('details.hbars-more');
    out.visibleRows = [...box.children].filter(e => e.matches('.row')).length;
    out.moreSummary = more && more.querySelector('summary').textContent;
    out.moreOpen = more && more.open;
    renderTemplateBars({});
    out.tplEmpty = !!document.getElementById('template-empty');
    out.tplEmptyText = t('#template-empty');
    renderGeoMap({ US: 9, GB: 4, DE: 1 }, 20);
    const max = 9;
    out.swatches = [...document.querySelectorAll('.geo-top i')].map(i => i.style.background);
    out.expected = [9, 4, 1].map(c => { const d = document.createElement('i'); d.style.background = _geoFill(c, max); return d.style.background; });
    const g = document.querySelector('.geo-legend div').style.background;
    out.legendOk = [.02, 1].every(f => { const d = document.createElement('i'); d.style.background = _geoFill(f * max, max); return g.includes(d.style.background); });
    return out;
  });
  assert.match(r.stage, /Actively applying\s*100%\s*2/);
  assert.match(r.stage, /Older wording merged for display \(stored answers unchanged\): "Actively applying now" \(1\)/);
  assert.match(r.cat, /Other \(older response, unsplit\)/, 'unsplit legacy "other" is not called a choice');
  assert.match(r.sub, /3 of 4 current accounts saved onboarding answers \(75%, all time\)\. 0 of those 3 gave a target role/);
  assert.match(r.emptySub, /0 of 0 current accounts saved onboarding answers \(no accounts, all time\)\. No onboarding answers yet\./);
  assert.equal(r.visibleRows, 10);
  assert.match(r.moreSummary, /^Show all 13 \(3 more\)$/);
  assert.equal(r.moreOpen, false);
  assert.equal(r.tplEmpty, true);
  assert.match(r.tplEmptyText, /either none happened or nothing was recording/);
  assert.deepEqual(r.swatches, r.expected, 'top-country swatches use the map scale');
  assert.equal(r.legendOk, true, 'legend gradient spans the same scale');
  assert.deepEqual(errors, []);
});

test('tables at 1280 and 390: no nested vertical scroll for tables that fit; header sticks under the nav; daily fits a phone; text >= 12px outside charts', { skip }, async (t) => {
  for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
    const days = {}; for (let i = 0; i < 30; i++) Object.assign(days, U('u' + i, { createdAt: FAKE_NOW - i * 86400000 }));
    const { page, errors } = await openAdmin(t, days, {}, { viewport, view: 'quality' });
    await page.waitForSelector('#q-cohorts tbody tr th');
    await showView(page, 'daily');
    await page.waitForSelector('#daily-tbody tr:nth-child(20)');
    // Reveal transitions translate cards for 0.9s; measure the settled layout.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const m = await page.evaluate(() => {
      // The view nav is a side column on wide screens (it covers no table header) and a full-width sticky bar on narrow ones.
      const side = document.getElementById('adm-side').getBoundingClientRect(), nav = side.width < innerWidth / 2 ? 0 : side.height;
      const box = document.getElementById('daily-table').closest('.table-scroll');
      const out = { navH: nav, xOverflow: box.hasAttribute('data-x-overflow'), nested: box.scrollHeight > box.clientHeight + 1, pageX: document.documentElement.scrollWidth - innerWidth };
      // Scroll the page so the table's top is above the viewport: the header must sit just under the nav, uncovered.
      window.scrollTo(0, scrollY + box.getBoundingClientRect().top + 300);
      const th = document.querySelector('#daily-table thead th').getBoundingClientRect();
      out.thTop = th.top;
      const hit = document.elementFromPoint(th.left + 8, th.top + th.height / 2);
      out.thVisible = !!hit && !!hit.closest('#daily-table thead');
      out.noteOutside = !box.contains(document.getElementById('daily-note'));
      out.small = [...document.querySelectorAll('.ab *')].filter(e => e.offsetParent && !e.closest('svg') && [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim()) && parseFloat(getComputedStyle(e).fontSize) < 12).map(e => e.tagName + ':' + e.textContent.trim().slice(0, 20));
      return out;
    });
    const tag = viewport.width + 'px';
    assert.equal(m.pageX <= 0, true, tag + ' no page horizontal overflow');
    assert.equal(m.xOverflow, false, tag + ' daily table fits its width');
    assert.equal(m.nested, false, tag + ' no nested vertical scroll in the daily table');
    assert.ok(Math.abs(m.thTop - m.navH) <= 2, tag + ' header sticks under the nav: ' + m.thTop + ' vs ' + m.navH);
    assert.equal(m.thVisible, true, tag + ' header not covered');
    assert.equal(m.noteOutside, true, tag + ' caveat is outside the scroll region');
    assert.deepEqual(m.small, [], tag + ' no text under 12px outside charts');
    // The region is still reachable and scrollable by keyboard when needed.
    assert.equal(await page.getAttribute('#daily-table >> xpath=..', 'tabindex'), '0');
    assert.deepEqual(errors, []);
  }
});

// ---- Outcome cohort wording (signup cohort, not an export-date window) and narrow tiles ----
test('outcome cohort through the real worker: older signup who exported is outside the cohort but counted among all respondents; copy says "accounts created", never "exporters since"', { skip }, async (t) => {
  const exp = { features: { download_pdf: 1 } };
  const seed = {
    // In the cohort (created on/after 2026-08-29 New York): one answered, one did not.
    ...U('in1', { createdAt: ny('2026-12-01T10:00'), ...exp, interviewWins: [{ outcome: 'offer' }] }),
    ...U('in2', { createdAt: ny('2026-12-02T10:00'), ...exp }),
    // Boundary in New York daylight time (UTC-4 in August): 00:30 on the start day is in; 23:30 the day before is out.
    ...U('edge-in', { createdAt: Date.parse('2026-08-29T00:30:00-04:00'), ...exp }),
    ...U('edge-out', { createdAt: Date.parse('2026-08-28T23:30:00-04:00'), ...exp, interviewWins: [{ outcome: 'no' }] }),
    // Older account that exported (export dates are not stored) and answered: respondent, not cohort.
    ...U('old', { createdAt: ny('2026-07-01T10:00'), ...exp, interviewWins: [{ outcome: 'interview' }] }),
    // In the cohort by signup but never exported: not in the denominator.
    ...U('noexp', { createdAt: ny('2026-12-03T10:00') }),
  };
  const { page, errors } = await openAdmin(t, seed, {});
  await page.waitForFunction(() => /Cohort size/.test(document.getElementById('q-out').textContent), null, { timeout: 15000 });
  const t2 = (sel) => page.$eval(sel, e => e.textContent.replace(/\s+/g, ' ').trim());
  const rows = await t2('#q-out'), win = await t2('#win-share'), note = await page.$eval('#q-out-note .cav-sum', e => e.innerText.replace(/\s+/g, ' '));
  assert.match(rows, /Cohort size: accounts created on or after 2026-08-29 that have ever exported\s*3(?!\d)/, 'in1, in2, edge-in: ' + rows);
  assert.match(rows, /Cohort coverage: of those, answered\s*1 of 3 \(33\.3%\)/);
  assert.match(rows, /All respondents, any signup date\s*Users who answered, all time\s*3(?!\d)/, 'in1, edge-out, old');
  assert.match(rows, /Reported an interview or offer\s*2 of 3 \(66\.7%\)/);
  assert.match(win, /^Wins among respondents\s*66\.7%\s*of 3 respondents, all time.*Cohort coverage: 1 of 3 answered \(signed up from 2026-08-29, ever exported\)\.$/);
  assert.match(note, /^Coverage: signup cohort \(accounts created on or after 2026-08-29 that have ever exported, New York date\)\. Respondents: all time\./);
  assert.match(await t2('#q-out-note .cav-body'), /not export date: export dates are not stored per user/);
  const all = await page.textContent('body');
  assert.doesNotMatch(all, /exporters since/i, 'no export-date-window wording anywhere');
  assert.deepEqual(errors, []);
});

test('outcome cohort: empty cohort, missing fields and no responses keep unknown / none / no-response meanings', { skip }, async (t) => {
  const { page, errors } = await openAdmin(t, { ...U('a', { createdAt: FAKE_NOW - 86400000 }) }, {}, { view: 'outcomes' });
  await page.waitForSelector('#win-share');
  const r = (q) => page.evaluate((q) => { renderOutcomes({ outcomes: { interviewEvents: 0, offerEvents: 0, winsTotal: 0, winsLast30: 0 }, quality: { outcomes: q } }); _dl('q-out', _outcomeRows(q));
    const t = (s) => document.querySelector(s).textContent.replace(/\s+/g, ' ').trim(); return { win: t('#win-share'), rows: t('#q-out') }; }, q);
  // Older respondents exist but the cohort is empty: coverage "none yet", win share still from respondents.
  let x = await r({ since: '2026-08-29', exportersSince: 0, respondentsAmongExporters: 0, respondents: 2, respondentsWithWin: 1, responses: 2, interview: 1, offer: 0, no: 1 });
  assert.match(x.rows, /Cohort size: accounts created on or after 2026-08-29 that have ever exported\s*0\s*Cohort coverage: of those, answered\s*none in the cohort yet/);
  assert.match(x.win, /50%\s*of 2 respondents, all time.*Cohort coverage: none yet \(signed up from 2026-08-29, ever exported\)\.$/);
  assert.doesNotMatch(x.rows + x.win, /0 of 0|\b0%/);
  // Cohort size missing: unknown, not 0 and not "none yet".
  x = await r({ since: '2026-08-29', respondents: 2, respondentsWithWin: 1, responses: 2 });
  assert.match(x.rows, /Cohort size: [^]*?\s*unknown in this response\s*Cohort coverage: of those, answered\s*unknown in this response/);
  assert.match(x.win, /Cohort coverage unknown\.$/);
  // Coverage rate is derived only from two valid counts with a positive denominator.
  const cov = (q) => page.evaluate((q) => { _dl('q-out', _outcomeRows(q)); const m = document.getElementById('q-out').textContent.match(/of those, answered(.*?)All respondents/); return m && m[1]; }, q);
  assert.equal(await cov({ since: 'd', exportersSince: 8, respondentsAmongExporters: 2 }), '2 of 8 (25%)', 'derived when the worker rate is absent');
  assert.equal(await cov({ since: 'd', exportersSince: 8, respondentsAmongExporters: 2, responseRateProxy: 25 }), '2 of 8 (25%)', 'worker rate used when present');
  for (const [lbl, q] of [
    ['denominator missing', { since: 'd', respondentsAmongExporters: 2 }],
    ['denominator null', { since: 'd', exportersSince: null, respondentsAmongExporters: 0 }],
    ['denominator string', { since: 'd', exportersSince: '8', respondentsAmongExporters: 2 }],
    ['denominator negative', { since: 'd', exportersSince: -3, respondentsAmongExporters: 0 }],
    ['denominator NaN', { since: 'd', exportersSince: NaN, respondentsAmongExporters: 0 }],
    ['numerator missing', { since: 'd', exportersSince: 8 }],
    ['numerator null', { since: 'd', exportersSince: 8, respondentsAmongExporters: null }],
    ['numerator string', { since: 'd', exportersSince: 8, respondentsAmongExporters: '2' }],
    ['numerator fractional', { since: 'd', exportersSince: 8, respondentsAmongExporters: 1.5 }],
    ['numerator over denominator', { since: 'd', exportersSince: 8, respondentsAmongExporters: 9 }],
  ]) assert.equal(await cov(q), 'unknown in this response', lbl + ': no rate, not 0%');
  assert.equal(await cov({ since: 'd', exportersSince: 0, respondentsAmongExporters: 0 }), 'none in the cohort yet', 'zero denominator: no rate');
  assert.equal(await cov({ since: 'd', exportersSince: 0 }), 'none in the cohort yet', 'zero denominator, numerator absent: still no rate');
  // Cohort present, nobody answered: a real 0 of N, and no win share.
  x = await r({ since: '2026-08-29', exportersSince: 5, respondentsAmongExporters: 0, respondents: 0, respondentsWithWin: 0, responses: 0 });
  assert.match(x.rows, /0 of 5 \(0%\)/);
  assert.match(x.win, /no responses/);
  assert.doesNotMatch(x.win, /\d%/);
  assert.deepEqual(errors, []);
});

test('Wins among respondents and Adoption tiles: caption wraps, never clipped, at 320/375/390/1280 (populated and empty)', { skip }, async (t) => {
  for (const viewport of [{ width: 320, height: 800 }, { width: 375, height: 812 }, { width: 390, height: 844 }, { width: 1280, height: 900 }]) {
    const { page, errors } = await openAdmin(t, { ...U('a', { createdAt: FAKE_NOW - 86400000 }) }, {}, { viewport, view: 'outcomes' });
    await page.waitForSelector('#win-share');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    for (const [label, q, total] of [
      ['populated', { since: '2026-08-29', exportersSince: 1234, respondentsAmongExporters: 456, respondents: 98765, respondentsWithWin: 54321, responses: 99999 }, 100000],
      ['empty', { since: '2026-08-29', exportersSince: 0, respondentsAmongExporters: 0, respondents: 0, respondentsWithWin: 0, responses: 0 }, 0],
    ]) {
      const m = await page.evaluate(([q, total]) => {
        renderOutcomes({ total, outcomes: { interviewEvents: 1, offerEvents: 1, winsTotal: 2, winsLast30: 0, jobTrackerUsers: total ? 33333 : 0, jobTrackerJobsTotal: 0 }, quality: { outcomes: q } });
        document.getElementById('outcomes').scrollIntoView({ block: 'start' });
        const bad = [];
        document.querySelectorAll('#outcomes-grid .mini-stat, #jobtracker-grid .mini-stat').forEach(card => {
          const c = card.getBoundingClientRect();
          card.querySelectorAll('*').forEach(e => {
            if (!e.childNodes.length || ![...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) return;
            const r = document.createRange(); r.selectNodeContents(e);
            for (const b of r.getClientRects()) if (b.width && (b.left < c.left - 0.5 || b.right > c.right + 0.5)) bad.push(e.textContent.trim().slice(0, 30));
            if (e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflow !== 'visible') bad.push('scroll:' + e.textContent.trim().slice(0, 30));
          });
        });
        const cap = document.querySelector('#win-share .ms-row .muted');
        return { bad, cap: cap && cap.textContent, pageX: document.documentElement.scrollWidth - innerWidth };
      }, [q, total]);
      const tag = viewport.width + 'px ' + label;
      assert.deepEqual(m.bad, [], tag + ': text stays inside its card');
      assert.ok(m.pageX <= 0, tag + ': no page overflow');
      if (label === 'populated') assert.equal(m.cap, 'of 98,765 respondents, all time', tag);
      else assert.equal(m.cap, null, tag + ': no share caption without respondents');
    }
    assert.deepEqual(errors, []);
  }
});

// Deployed-baseline compatibility: the static admin page ships before (or without) a worker
// deploy, so it must render the deployed worker's response safely. The baseline worker
// (d97fa87c, deployed as ae44db9f) comes from ADMIN_BASELINE_WORKER or git history.
function baselineWorkerSrc() {
  if (process.env.ADMIN_BASELINE_WORKER) return readFileSync(process.env.ADMIN_BASELINE_WORKER, 'utf8');
  try { return execFileSync('git', ['-C', ROOT, 'show', 'd97fa87c:worker/worker.js'], { encoding: 'utf8', maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return null; }
}
const BASELINE_SRC = baselineWorkerSrc();
test('deployed-baseline worker (d97fa87c): Coverage renders the compact table; outcome fields it lacks show unknown, never 0; no errors', { skip: skip || (!BASELINE_SRC && 'no baseline worker source: set ADMIN_BASELINE_WORKER') }, async (t) => {
  assert.equal(/respondentsAmongExporters|stageNormalized/.test(BASELINE_SRC), false, 'baseline predates the newer outcome/stage fields');
  const exp = { features: { download_pdf: 1 } };
  const seed = { ...rolloutSeed(),
    ...U('in1', { createdAt: ny('2026-12-01T10:00'), ...exp, interviewWins: [{ outcome: 'offer' }] }),
    ...U('in2', { createdAt: ny('2026-12-02T10:00'), ...exp }),
    ...U('old', { createdAt: ny('2026-07-01T10:00'), ...exp, interviewWins: [{ outcome: 'interview' }] }) };
  const { page, errors } = await openAdmin(t, seed, {}, { workerSrc: BASELINE_SRC, view: 'quality' });
  await page.waitForFunction(() => document.querySelectorAll('#q-coverage tbody tr th').length >= 5 && /Cohort size/.test(document.getElementById('q-out').textContent)
    && document.querySelector('#onb-stage-bars') && document.querySelector('#onb-stage-bars').textContent.trim().length > 0, null, { timeout: 20000 });
  const txt = s => page.$eval(s, e => e.innerText.replace(/\s+/g, ' ').trim());
  // Coverage: compact 5-column table, short tags, notes in Details.
  assert.deepEqual(await page.$$eval('#q-coverage thead th', ths => ths.map(th => th.textContent.trim())), ['Field', 'Cohort start', 'Eligible users', 'With data', 'Coverage']);
  const cov = await txt('#q-coverage');
  assert.match(cov, /First-touch channel 2026-09-15 code date 12 3 at least 25% rollout, write loss/);
  assert.match(cov, /Onboarding answers saved 2026-08-25 code date 12 1 at least 8\.3% rollout(?!, write loss)/);
  assert.equal(await page.$$eval('#q-coverage tbody tr', trs => trs.every(tr => tr.cells.length === 5)), true);
  assert.ok(await page.$$eval('#cov-notes dt', d => d.length) >= 1, 'per-field notes listed in Details');
  // Outcomes: the deployed worker has no respondentsAmongExporters, so coverage is unknown (not 0 or 0%).
  const out = await txt('#q-out');
  assert.match(out, /Cohort size: accounts created on or after 2026-08-29 that have ever exported 3(?!\d)/);
  assert.match(out, /Cohort coverage: of those, answered unknown in this response/);
  assert.match(out, /Users who answered, all time 2(?!\d)/);
  await showView(page, 'win-share');
  assert.match(await txt('#win-share'), /^Wins among respondents 100% of 2 respondents, all time.*Cohort coverage unknown\.$/i);
  assert.match(await txt('#onb-stage-bars'), /Actively applying/, 'stage bars fall back to the raw stage counts');
  const body = await page.evaluate(() => document.body.innerText);
  assert.deepEqual(body.match(/.{0,30}(NaN|undefined|\bnull\b|\[object).{0,30}/g) || [], [], 'no broken values in visible text');
  assert.deepEqual(errors, []);
});

test('quality tables: empty-state "No data" spans each table\'s real column count (Coverage 5, cohorts 6, acquisition 3) at desktop and narrow widths', { skip }, async (t) => {
  for (const viewport of [{ width: 1280, height: 900 }, { width: 375, height: 812 }]) {
    // Only the admin account: no first-touch data.
    const { page, errors } = await openAdmin(t, { ...U('admin', { createdAt: ny('2026-10-01T09:00:00') }) }, {}, { viewport, view: 'quality' });
    await page.waitForFunction(() => document.querySelectorAll('#q-coverage tbody tr th').length >= 5, null, { timeout: 15000 });
    const heads = await page.evaluate(() => Object.fromEntries(['q-coverage', 'q-cohorts', 'q-acq'].map(id => [id, document.querySelectorAll('#' + id + ' thead th').length])));
    assert.deepEqual(heads, { 'q-coverage': 5, 'q-cohorts': 6, 'q-acq': 3 }, 'actual header counts');
    const cell = id => page.evaluate(id => {
      const rows = document.querySelectorAll('#' + id + ' tbody tr'), td = rows[0] && rows[0].querySelector('td');
      const r = td && td.getBoundingClientRect();
      return { rows: rows.length, cells: rows[0] ? rows[0].cells.length : 0, colspan: td ? td.colSpan : 0, text: td ? td.textContent.trim() : '', visible: !!r && r.width > 0 && r.height > 0 };
    }, id);
    // Acquisition is never naturally empty: with no first-touch data it lists its channels with
    // real zero counts (three cells each), so its fallback is exercised directly below.
    const acqRows = await page.$$eval('#q-acq tbody tr', trs => trs.map(tr => tr.cells.length));
    assert.ok(acqRows.length > 0 && acqRows.every(n => n === 3), 'acquisition rows have 3 cells: ' + acqRows);
    // The shared fallback exercised directly with an empty array, for every table.
    for (const [id, n] of [['q-coverage', 5], ['q-cohorts', 6], ['q-acq', 3]]) {
      await page.evaluate(id => _qRows(id, []), id);
      assert.deepEqual(await cell(id), { rows: 1, cells: 1, colspan: n, text: 'No data', visible: true }, `${id} empty fallback spans ${n} columns at ${viewport.width}px`);
    }
    assert.deepEqual(errors, []);
  }
});
