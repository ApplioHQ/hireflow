// Users view: summary tiles, directory filters, account detail drawer and delete-from-drawer,
// in a real Chromium. API calls go to the real worker code in Node (synthetic KV) unless a
// test stubs one endpoint with a contract-shaped response. Nothing leaves the machine.
// Run: node --test tests/admin-users.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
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
const WORKER_SRC = readFileSync(join(ROOT, 'worker', 'worker.js'), 'utf8');
const HAS_DETAIL = WORKER_SRC.includes('"/admin/users/detail"');
const digest = (k) => createHash('sha256').update('delete-ref:' + k).digest('hex').slice(0, 16);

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
const U = (name, o) => ({ ['user:' + name + '@example.test']: { email: name + '@example.test', ...o } });

// ctl[path] may hold, fail, or respond (a function returning { status, body }).
async function openUsers(t, seed, ctl = {}, opts = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'applio-adminusers-'));
  writeFileSync(join(dir, 'w.mjs'), WORKER_SRC);
  const worker = (await import(pathToFileURL(join(dir, 'w.mjs')).href)).default;
  Date.now = () => FAKE_NOW; t.after(() => { Date.now = realNow; });
  const env = { JWT_SECRET: SECRET, ALLOWED_ORIGIN: '*', HIREFLOW_KV: memKV(seed) };
  const token = await sign({ email: 'admin@example.test', role: 'admin', exp: Math.floor(FAKE_NOW / 1000) + 3600 });
  const { chromium } = await import(pathToFileURL(join(ROOT, 'node_modules/playwright/index.mjs')).href);
  const browser = await chromium.launch({ executablePath: exe });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: opts.viewport || { width: 1280, height: 900 }, timezoneId: 'America/New_York', reducedMotion: 'reduce' });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  const calls = [];
  await page.route('**/*', async (route) => {
    const req = route.request(), url = req.url();
    if (url.startsWith(API)) {
      const u = new URL(url);
      const body = (() => { try { return JSON.parse(req.postData() || 'null'); } catch { return null; } })();
      calls.push({ method: req.method(), path: u.pathname, query: Object.fromEntries(u.searchParams), body });
      const c = ctl[u.pathname];
      if (c && c.hold) await c.hold;
      const json = (status, body) => route.fulfill({ status, headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' }, body: typeof body === 'string' ? body : JSON.stringify(body) });
      if (c && c.respond) { const o = c.respond(u, body); return json(o.status, o.body); }
      if (c && c.fail) return json(500, { error: 'synthetic failure' });
      const res = await worker.fetch(new Request(url, { method: req.method(), headers: req.headers(), body: ['GET', 'HEAD'].includes(req.method()) ? undefined : req.postData() }), env);
      return json(res.status, await res.text());
    }
    if (url.startsWith('file:')) return route.continue();
    return route.fulfill({ status: 204, body: '' });
  });
  await page.addInitScript(tk => { localStorage.setItem('hf_token', tk); }, token);
  if (opts.initScript) await page.addInitScript(opts.initScript);
  await page.clock.install({ time: FAKE_NOW });
  await page.goto(pathToFileURL(join(ROOT, 'admin.html')).href + '#users');
  return { page, errors, calls, env };
}
const detailCalls = (calls) => calls.filter(c => c.path === '/admin/users/detail');
const drawerOpen = (page) => page.evaluate(() => document.getElementById('user-detail').open);
const drawerText = (page) => page.evaluate(() => document.getElementById('user-detail').innerText.replace(/\s+/g, ' '));
const waitDrawerSettled = (page) => page.waitForFunction(() => { const b = document.getElementById('usr-d-body'); return b && !b.hasAttribute('aria-busy') && b.children.length; }, null, { timeout: 15000 });

// A full contract-shaped record (Backend contract item 1).
const fullUser = (email) => ({ email, name: 'Rae Full', createdAt: FAKE_NOW - 40 * DAY, lastSeen: FAKE_NOW - 2 * DAY, country: 'CA', signIn: 'google',
  category: 'nurse', attribution: 'friend', firstTouchChannel: 'social:tiktok', activeDayCount: 5,
  days: ['2027-01-02', '2027-01-09', '2027-01-15', '2027-01-18', '2027-01-20'], aiUseCount: 7, aiFeatures: { tailor: 4, ats: 3 },
  features: { download_pdf: 2 }, downloadsUsed: 2, firstAiAt: FAKE_NOW - 3 * DAY, firstExportAt: FAKE_NOW - 3 * DAY,
  outcomes: [{ outcome: 'interview', ts: Math.floor((FAKE_NOW - 5 * DAY) / 1000) }], referralCount: 1,
  onboarding: { stage: 'Actively applying', targetRole: 'Charge Nurse', seniority: 'Mid', challenge: 'ATS', heardFrom: 'friend', template: 'harvard' },
  consent: { marketing: true, research: false, testimonial_contact: false }, hasResume: true, hasPublishedSite: false, testimonialStatus: 'none' });
// Every field absent: the worker sends null.
const emptyUser = (email) => ({ email, name: null, createdAt: null, lastSeen: null, country: null, signIn: null, category: null, attribution: null,
  firstTouchChannel: null, activeDayCount: null, days: null, aiUseCount: null, aiFeatures: null, features: null, downloadsUsed: null, firstAiAt: null,
  firstExportAt: null, outcomes: null, referralCount: null, onboarding: null, consent: null, hasResume: false, hasPublishedSite: false, testimonialStatus: null });
const listOf = (...rows) => ({ users: rows, total: rows.length, unreadable: 0 });
const row = (name, extra = {}) => ({ email: name + '@example.test', name: name.toUpperCase(), createdAt: FAKE_NOW - DAY, lastSeen: null, category: null, oauth: null,
  geo: null, downloadsUsed: 0, attribution: null, deletable: true, deleteRef: digest('user:' + name + '@example.test'), ...extra });

test('summary tiles: recency is a labeled lower bound, sign-in split, top countries, unknowns named; country row filters the directory', { skip }, async (t) => {
  const seed = {
    ...U('a', { createdAt: FAKE_NOW - 50 * DAY, lastSeen: FAKE_NOW - 3600000, oauth: 'google', geo: { country: 'US', city: 'Austin' } }),
    ...U('b', { createdAt: FAKE_NOW - 40 * DAY, lastSeen: FAKE_NOW - 3 * DAY, geo: { country: 'US' } }),
    ...U('c', { createdAt: FAKE_NOW - 30 * DAY, lastSeen: FAKE_NOW - 20 * DAY, geo: { country: 'IN' } }),
    ...U('d', { createdAt: FAKE_NOW - 20 * DAY, lastSeen: FAKE_NOW - 100 * DAY }),
    ...U('e', { createdAt: FAKE_NOW - 2 * DAY }),
    ...U('f', { createdAt: 'yesterday', lastSeen: 'soon', oauth: 'google', geo: { country: 'IN' } }),
  };
  const { page, errors } = await openUsers(t, seed);
  await page.waitForFunction(() => /at least/.test(document.getElementById('usr-active-body').textContent), null, { timeout: 15000 });
  const act = (await page.innerText('#usr-active-body')).replace(/\s+/g, ' ');
  assert.match(act, /at least 2 active in the last 7 days at least 3 active in the last 30 days/i);
  assert.match(act, /Not recorded 2/, 'missing (e) and unusable (f) last-seen are their own bucket, never inactive');
  assert.match(act, /2 of 6 accounts have no usable last-seen time, so these are lower bounds/);
  await page.click('#usr-active-body details > summary');
  assert.match(await page.innerText('#usr-active-body'), /1 account has no last-seen time recorded[\s\S]*1 holds a value that is not a usable time[\s\S]*never counted as inactive/);
  const sig = (await page.innerText('#usr-signin-body')).replace(/\s+/g, ' ');
  assert.match(sig, /^2 33% Google 4 67% Email/);
  const geo = (await page.innerText('#usr-countries-body')).replace(/\s+/g, ' ');
  assert.match(geo, /India 2 50% United States 2 50%/);
  assert.match(geo, /4 accounts with a recorded country; 2 have none recorded/);
  assert.doesNotMatch(await page.innerText('#users'), /Austin/, 'city never shown');
  const hero = (await page.innerText('#user-summary')).replace(/\s+/g, ' ');
  assert.match(hero, /accounts listed/i);
  assert.match(hero, /1 account has no usable creation date and is not in these bars/);
  assert.match(await page.evaluate(() => document.querySelector('#user-summary .sr-only').textContent), /^6 $/, 'the dotted number has a text equivalent');
  // A country row filters the directory and moves focus to the country filter.
  await page.click('#usr-countries-body button[data-country="IN"]');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'user-f-country');
  assert.match(await page.textContent('#user-dir-count'), /^1–2 of 2 users/);
  assert.equal(await page.isVisible('#user-f-clear'), true);
  assert.deepEqual(errors, []);
});

test('users request fails on first load: tiles say the directory is unavailable, never loading or zero', { skip }, async (t) => {
  const { page, errors } = await openUsers(t, {}, { '/admin/users': { fail: true } });
  await page.waitForFunction(() => document.getElementById('user-summary').textContent === 'Directory unavailable', null, { timeout: 15000 });
  await page.waitForFunction(() => /Directory unavailable/.test(document.getElementById('usr-active-body').textContent));
  for (const id of ['usr-active-body', 'usr-signin-body', 'usr-countries-body']) {
    const tx = await page.textContent('#' + id);
    assert.match(tx, /Directory unavailable, so this tile has no data/, id);
    assert.doesNotMatch(tx, /Loading|\b0\b/, id);
  }
  assert.deepEqual(errors, []);
});

test('filters combine with search, sort and paging; clear restores; no-match copy names the filters', { skip }, async (t) => {
  const seed = {};
  for (let i = 0; i < 130; i++) {
    seed['user:f' + String(i).padStart(3, '0') + '@example.test'] = { email: 'f' + String(i).padStart(3, '0') + '@example.test', name: (i % 4 === 0 ? 'Kim ' : 'Lee ') + i,
      createdAt: FAKE_NOW - (i + 1) * DAY, oauth: i % 2 === 0 ? 'google' : undefined, geo: i % 3 === 0 ? { country: 'DE' } : i % 3 === 1 ? { country: 'FR' } : undefined,
      lastSeen: i % 5 === 0 ? undefined : FAKE_NOW - (i % 40) * DAY - 3600000 };
  }
  const { page, errors } = await openUsers(t, seed);
  await page.waitForFunction(() => /of 130 users/.test(document.getElementById('user-dir-count').textContent), null, { timeout: 15000 });
  const count = () => page.textContent('#user-dir-count');
  const expect = (pred) => Object.values(seed).filter(pred).length;
  const google = (u) => !!u.oauth, de = (u) => u.geo && u.geo.country === 'DE';
  const seen7 = (u) => typeof u.lastSeen === 'number' && FAKE_NOW - u.lastSeen < 7 * DAY;
  // Move to page 2 first: any filter change returns to page 1.
  await page.click('#user-more-btn');
  assert.equal(await page.textContent('#user-page'), 'Page 2 of 3');
  await page.check('input[name="user-f-signin"][value="google"]');
  let n = expect(google);
  assert.match(await count(), new RegExp('^1–50 of ' + n + ' users'));
  assert.equal(await page.textContent('#user-page'), 'Page 1 of 2');
  await page.selectOption('#user-f-country', 'DE');
  n = expect(u => google(u) && de(u));
  assert.match(await count(), new RegExp('^1–' + n + ' of ' + n + ' users'));
  await page.check('input[name="user-f-seen"][value="7d"]');
  n = expect(u => google(u) && de(u) && seen7(u));
  assert.ok(n > 0);
  assert.match(await count(), new RegExp('^1–' + n + ' of ' + n + ' users'));
  await page.fill('#user-search', 'kim');
  const n2 = expect(u => google(u) && de(u) && seen7(u) && /^Kim/.test(u.name));
  assert.match(await count(), new RegExp('^' + (n2 ? '1–' + n2 + ' of ' + n2 + ' users' : '0 users')));
  // Every visible row satisfies every filter (unmask to read the identity).
  await page.locator('#user-hide-emails').focus(); await page.keyboard.press('Space');
  const shown = await page.$$eval('#user-dir-body tr', trs => trs.map(tr => tr.cells[0].textContent));
  for (const e of shown) { const u = seed['user:' + e]; assert.ok(u && google(u) && de(u) && seen7(u) && /^Kim/.test(u.name), e); }
  // Not recorded: only rows with no usable last-seen time.
  await page.fill('#user-search', '');
  await page.check('input[name="user-f-seen"][value="none"]');
  n = expect(u => google(u) && de(u) && typeof u.lastSeen !== 'number');
  assert.match(await count(), new RegExp('^1–' + n + ' of ' + n + ' users'));
  assert.ok((await page.$$eval('#user-dir-body tr', trs => trs.map(tr => tr.cells[3].textContent))).every(x => x === 'Not recorded'));
  // Country "Not recorded".
  await page.check('input[name="user-f-seen"][value="all"]');
  await page.selectOption('#user-f-country', '--');
  n = expect(u => google(u) && !u.geo);
  assert.match(await count(), new RegExp('^1–' + n + ' of ' + n + ' users'));
  // Filters plus a search with no match.
  await page.fill('#user-search', 'no-such-user');
  assert.deepEqual(await page.$$eval('#user-dir-body tr', trs => trs.map(tr => tr.innerText.trim())), ['No matches. Try a different search or clear the filters.']);
  // Clear restores every filter (search is kept) and focuses the search box.
  await page.click('#user-f-clear');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'user-search');
  assert.equal(await page.isVisible('#user-f-clear'), false);
  await page.fill('#user-search', '');
  assert.match(await count(), /^1–50 of 130 users/);
  // Sort still applies within a filter.
  await page.check('input[name="user-f-signin"][value="email"]');
  await page.selectOption('#user-sort', 'oldest');
  const first = await page.$eval('#user-dir-body tr', tr => tr.cells[0].textContent);
  assert.equal(first, 'f129@example.test');
  assert.deepEqual(errors, []);
});

test('drawer through the real worker: click opens it, the request carries the row\'s exact ref, fields render, absent ones read "not recorded"', { skip: skip || (HAS_DETAIL ? false : 'worker has no /admin/users/detail in this tree') }, async (t) => {
  const seed = {
    ...U('rich', { name: 'Rich Row', createdAt: FAKE_NOW - 10 * DAY, lastSeen: FAKE_NOW - DAY, oauth: 'google', hash: 'x', salt: 'y', driveRefreshToken: 'tok-secret',
      geo: { country: 'GB', city: 'Leeds', region: 'R' }, category: 'nurse', attribution: 'reddit', firstTouch: { ch: 'search:google' }, days: ['2027-01-18', '2027-01-19'], activeDayCount: 9,
      aiUseCount: 3, aiFeatures: { tailor: 2, ats: 1 }, features: { download_pdf: 5, export_print: 1, export_template: 6 }, downloadsUsed: 0, firstAiAt: FAKE_NOW - 5 * DAY, firstExportAt: Date.parse('2026-11-01T12:00:00Z'),
      interviewWins: [{ outcome: 'offer', ts: Math.floor((FAKE_NOW - 2 * DAY) / 1000) }], referralCount: 2, referralCode: 'REFCODE1' }),
    ...U('bare', { createdAt: FAKE_NOW - 3 * DAY, hash: 'x' }),
    'onboarding:rich@example.test': { stage: 'Got an interview', targetRole: 'Nurse', company: 'SecretCo', location: 'Leeds' },
    'consent:rich@example.test': { marketing: { status: true, ts: 1 }, research: { status: false, ts: 1 } },
  };
  const { page, errors, calls } = await openUsers(t, seed);
  await page.waitForSelector('#user-dir-body .usr-open', { timeout: 15000 });
  // Unmasked, to read identity text.
  await page.locator('#user-hide-emails').focus(); await page.keyboard.press('Space');
  await page.fill('#user-search', 'rich');
  assert.equal(await page.innerText('#user-dir-body .usr-num'), '6');
  await page.click('#user-dir-body td:text-is("Rich Row")');   // a click on the row (not a control) opens it too
  await waitDrawerSettled(page);
  assert.equal(await drawerOpen(page), true);
  const dc = detailCalls(calls);
  assert.equal(dc.length, 1);
  assert.equal(dc[0].method, 'POST');
  assert.deepEqual(dc[0].query, {}, 'nothing about the account in the URL');
  assert.deepEqual(dc[0].body, { email: 'rich@example.test', ref: await page.evaluate(() => ALL_USERS.find(u => u.email === 'rich@example.test').deleteRef) });
  assert.equal(dc[0].body.ref, digest('user:rich@example.test'));
  const tx = await drawerText(page);
  assert.match(tx, /rich@example\.test/);
  assert.match(tx, /Country United Kingdom/);
  assert.match(tx, /Sign-in Google/);
  assert.match(tx, /Self-reported source reddit First-touch channel search:google/);
  assert.match(tx, /AI uses 3/);
  assert.match(tx, /Tailor to Job 2/);
  assert.match(tx, /Exports 6 First export/);
  assert.doesNotMatch(tx, /export template/i);
  assert.match(tx, /First export Nov 1, 2026[^]*unreliable: recorded before this timestamp existed/, 'pre-boundary first-use time is flagged');
  assert.match(tx, /First AI use Jan 15, 2027/);
  assert.doesNotMatch(tx, /First AI use [^]{0,40}unreliable/, 'a valid first AI use is not flagged');
  assert.match(tx, /Offer/);
  assert.match(tx, /Referrals 2/);
  assert.match(tx, /Stage Got an interview Target role Nurse Seniority not recorded/);
  assert.match(tx, /Marketing email Yes Research No Testimonial contact No/);
  assert.match(tx, /Active days, all time 9/);
  assert.match(tx, /Testimonial None submitted/);
  for (const secret of ['Leeds', 'SecretCo', 'tok-secret', 'REFCODE1']) assert.doesNotMatch(tx, new RegExp(secret), secret + ' never shown');
  // A bare record: absent fields are "not recorded", never 0.
  await page.keyboard.press('Escape');
  await page.fill('#user-search', 'bare');
  await page.click('#user-dir-body .usr-open');
  await waitDrawerSettled(page);
  const bare = await drawerText(page);
  for (const label of ['Last seen', 'Country', 'Category', 'Self-reported source', 'First-touch channel', 'AI uses', 'First AI use', 'Exports', 'First export', 'Referrals', 'Active days, all time'])
    assert.match(bare, new RegExp(label + ' not recorded'), label);
  assert.match(bare, /Sign-in Email and password/);
  assert.match(bare, /Onboarding answers not recorded/i);
  assert.match(bare, /Marketing email not recorded/);
  assert.doesNotMatch(bare, /AI uses 0|Exports 0|Referrals 0/);
  assert.deepEqual(errors, []);
});

test('drawer keyboard: Enter opens, focus moves in and is trapped, Esc closes and focus returns to the row; masked identity when Hide emails is on', { skip }, async (t) => {
  const body = listOf(row('kay', { name: 'Kay' }), row('lou', { name: 'Lou' }));
  const { page, errors } = await openUsers(t, {}, {
    '/admin/users': { respond: () => ({ status: 200, body }) },
    '/admin/users/detail': { respond: (u, b) => ({ status: 200, body: { user: fullUser(b && b.email) } }) } });
  await page.waitForSelector('#user-dir-body .usr-open', { timeout: 15000 });
  assert.equal(await page.isChecked('#user-hide-emails'), true, 'masked by default');
  const btn = page.locator('#user-dir-body tr:has(td:text-is("Lou")) .usr-open');
  await btn.focus(); await page.keyboard.press('Enter');
  await waitDrawerSettled(page);
  assert.equal(await drawerOpen(page), true);
  assert.equal(await page.evaluate(() => document.getElementById('user-detail').contains(document.activeElement)), true, 'focus moved into the drawer');
  // Masked: the full address appears nowhere in the drawer DOM.
  assert.equal(await page.textContent('#usr-d-title'), 'l***@example.test');
  assert.equal(await page.evaluate(() => document.getElementById('user-detail').outerHTML.includes('lou@example.test')), false);
  // Trap: 30 Tabs and 10 Shift+Tabs never leave the modal drawer.
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press(i < 30 ? 'Tab' : 'Shift+Tab');
    const inside = await page.evaluate(() => { const a = document.activeElement; return a === document.body || document.getElementById('user-detail').contains(a); });
    assert.equal(inside, true, 'focus stays in the drawer at step ' + i);
  }
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.getElementById('user-detail').open);
  assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.textContent), 'l***@example.test', 'focus returns to the opener');
  // Unmasked: the drawer shows the real identity.
  await page.locator('#user-hide-emails').focus(); await page.keyboard.press('Space');
  await page.locator('#user-dir-body tr:has(td:text-is("Kay")) .usr-open').click();
  await waitDrawerSettled(page);
  assert.equal(await page.textContent('#usr-d-title'), 'kay@example.test');
  // The close button closes too and restores focus.
  await page.click('#usr-d-close');
  await page.waitForFunction(() => !document.getElementById('user-detail').open);
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'kay@example.test');
  assert.deepEqual(errors, []);
});

test('drawer states from a stub: loading, 404, 409, 500 then retry, mismatched identity, malformed body, and a full record', { skip }, async (t) => {
  const body = listOf(row('sam', { name: 'Sam' }));
  let release, queue = [];
  const { page, errors, calls } = await openUsers(t, {}, {
    '/admin/users': { respond: () => ({ status: 200, body }) },
    '/admin/users/detail': { respond: () => queue.shift() } });
  await page.waitForSelector('#user-dir-body .usr-open', { timeout: 15000 });
  const open = async () => { await page.click('#user-dir-body .usr-open'); await waitDrawerSettled(page); return (await page.innerText('#usr-d-body')).replace(/\s+/g, ' '); };
  const close = async () => { await page.keyboard.press('Escape'); await page.waitForFunction(() => !document.getElementById('user-detail').open); };
  queue = [{ status: 404, body: { error: 'No account with that email' } }];
  let tx = await open();
  assert.match(tx, /Account not found\. It may have been deleted/);
  assert.equal(await page.isVisible('#usr-d-body [data-usr-act="reload"]'), true);
  await close();
  queue = [{ status: 409, body: { error: 'This row does not match that account.' } }];
  tx = await open();
  assert.match(tx, /This row no longer matches its account\. Reload the directory/);
  // Reload closes the drawer and refreshes the directory.
  const before = calls.filter(c => c.path === '/admin/users').length;
  await page.click('#usr-d-body [data-usr-act="reload"]');
  await page.waitForFunction(() => !document.getElementById('user-detail').open);
  await page.waitForFunction((n) => true, before);
  await page.waitForTimeout(300);
  assert.ok(calls.filter(c => c.path === '/admin/users').length > before, 'directory reloaded');
  await page.waitForSelector('#user-dir-body .usr-open');
  // 500, then a retry that succeeds; focus lands on the result, inside the drawer.
  queue = [{ status: 500, body: { error: 'boom' } }, { status: 200, body: { user: fullUser('sam@example.test') } }];
  tx = await open();
  assert.match(tx, /Could not load account details\. boom\. Retry/);
  await page.click('#usr-d-body [data-usr-act="retry"]');
  await waitDrawerSettled(page);
  tx = (await page.innerText('#usr-d-body')).replace(/\s+/g, ' ');
  assert.match(tx, /Category nurse/);
  assert.equal(await page.evaluate(() => document.getElementById('user-detail').contains(document.activeElement)), true);
  // A full record: every section renders its values.
  for (const re of [/Joined .*2027/, /Country Canada/, /Sign-in Google/, /First-touch channel social:tiktok/, /AI uses 7/, /ATS Check 3/, /PDF Download 2/,
    /Interview/, /Referrals 1/, /Target role Charge Nurse/, /Marketing email Yes Research No/, /Saved resume Yes Published site No Testimonial None submitted/, /Active days shown 5 of 91/])
    assert.match(tx, re);
  assert.equal(await page.$$eval('#usr-d-body .usr-strip i.on', els => els.length), 5, 'five active cells');
  await close();
  // The server answered for a different email: treated as a mismatch, nothing shown.
  queue = [{ status: 200, body: { user: fullUser('other@example.test') } }];
  tx = await open();
  assert.match(tx, /This row no longer matches its account/);
  assert.doesNotMatch(tx, /Charge Nurse/);
  await close();
  queue = [{ status: 200, body: { users: [] } }];
  tx = await open();
  assert.match(tx, /Could not load account details\. malformed response\./);
  await close();
  // Absent everything (nulls): "not recorded" throughout, never 0.
  queue = [{ status: 200, body: { user: emptyUser('sam@example.test') } }];
  tx = await open();
  assert.doesNotMatch(tx, /\b0\b/, 'no zero for absent data: ' + tx);
  assert.ok((tx.match(/not recorded/g) || []).length >= 20, tx);
  assert.match(tx, /Testimonial not recorded/, 'unreadable testimonial (null) is not "none"');
  await close();
  // Loading state is labeled while the request is pending.
  let hold; queue = [];
  const held = new Promise(r => { hold = r; });
  const ctlHold = { status: 200, body: { user: fullUser('sam@example.test') } };
  await page.route(API + '/admin/users/detail**', async (route) => { await held; return route.fulfill({ status: 200, headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' }, body: JSON.stringify(ctlHold.body) }); });
  await page.click('#user-dir-body .usr-open');
  await page.waitForFunction(() => /Loading details/.test(document.getElementById('usr-d-body').textContent));
  assert.equal(await page.getAttribute('#usr-d-body', 'aria-busy'), 'true');
  hold();
  await waitDrawerSettled(page);
  assert.match(await page.innerText('#usr-d-body'), /Charge Nurse/);
  assert.deepEqual(errors, []);
});

test('rows without a valid ref get no detail button; the injected-button path does not open the drawer', { skip }, async (t) => {
  const body = listOf(row('ok', { name: 'Ok' }), row('bad', { name: 'Bad', deleteRef: 'abc' }), row('nul', { name: 'Nul', deletable: false, deleteRef: null }),
    { name: 'NoEmail', createdAt: FAKE_NOW - DAY, deletable: false, deleteRef: null });
  const { page, errors, calls } = await openUsers(t, {}, { '/admin/users': { respond: () => ({ status: 200, body }) } });
  await page.waitForSelector('#user-dir-body .usr-open', { timeout: 15000 });
  const rows = await page.$$eval('#user-dir-body tr', trs => trs.map(tr => [tr.cells[1].textContent, !!tr.querySelector('.usr-open'), tr.classList.contains('usr-openable')]));
  assert.deepEqual(rows.sort(), [['Bad', false, false], ['Nul', false, false], ['NoEmail', false, false], ['Ok', true, true]].sort());
  await page.click('#user-dir-body td:text-is("Bad")');
  assert.equal(await drawerOpen(page), false);
  await page.evaluate(() => { const tr = [...document.querySelectorAll('#user-dir-body tr')].find(r => r.cells[1].textContent === 'Bad'); const b = document.createElement('button'); b.dataset.detailIndex = String([...tr.parentNode.children].indexOf(tr)); b.id = 'inj'; b.textContent = 'inj'; tr.cells[0].appendChild(b); });
  await page.click('#inj');
  assert.equal(await drawerOpen(page), false, 'handler re-checks the ref');
  assert.equal(detailCalls(calls).length, 0);
  assert.deepEqual(errors, []);
});

test('delete from the drawer: typed confirmation, cancel returns to the drawer, confirm closes it and sends the row ref', { skip }, async (t) => {
  const sentinel = 'feedfacecafebeef';
  const body = listOf(row('del', { name: 'Del', deleteRef: sentinel }), row('keep', { name: 'Keep' }), row('nodel', { name: 'NoDel', deletable: false }));
  const sent = [];
  const { page, errors } = await openUsers(t, {}, {
    '/admin/users': { respond: () => ({ status: 200, body }) },
    '/admin/users/detail': { respond: (u, b) => ({ status: 200, body: { user: fullUser(b && b.email) } }) },
    '/admin/users/delete': { respond: () => ({ status: 200, body: { ok: true, deleted: ['user'], retained: [], auditRecorded: true } }) } });
  page.on('request', r => { if (r.url().endsWith('/admin/users/delete')) sent.push(JSON.parse(r.postData())); });
  await page.waitForSelector('#user-dir-body .usr-open', { timeout: 15000 });
  // A row whose delete check failed still opens, without a delete action.
  await page.click('#user-dir-body tr:has(td:text-is("NoDel")) .usr-open');
  await waitDrawerSettled(page);
  assert.equal(await page.locator('#usr-d-ft [data-usr-act="delete"]').count(), 0);
  assert.match(await page.textContent('#usr-d-ft'), /Delete is unavailable for this row/);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.getElementById('user-detail').open);
  await page.click('#user-dir-body tr:has(td:text-is("Del")) .usr-open');
  await waitDrawerSettled(page);
  await page.click('#usr-d-ft [data-usr-act="delete"]');
  await page.waitForSelector('#delete-dialog[open]');
  assert.equal(await page.textContent('#delete-email'), 'del@example.test');
  assert.equal(await page.isDisabled('#delete-go'), true);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.getElementById('delete-dialog').open);
  assert.equal(await drawerOpen(page), true, 'cancel keeps the drawer open');
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('data-usr-act')), 'delete', 'focus back on the drawer action');
  assert.equal(sent.length, 0);
  await page.click('#usr-d-ft [data-usr-act="delete"]');
  await page.fill('#delete-confirm', 'del@example.test');
  const done = page.waitForResponse(r => r.url().endsWith('/admin/users/delete'));
  await page.click('#delete-go');
  await done;
  await page.waitForFunction(() => !document.getElementById('user-detail').open);
  assert.deepEqual(sent, [{ email: 'del@example.test', confirm: 'del@example.test', ref: sentinel }]);
  assert.deepEqual(errors, []);
});

test('drawer closes when another view is opened (no inert page left behind); narrow drawer fits 390px with 40px targets', { skip }, async (t) => {
  const body = listOf(row('nia', { name: 'Nia' }));
  const { page, errors } = await openUsers(t, {}, {
    '/admin/users': { respond: () => ({ status: 200, body }) },
    '/admin/users/detail': { respond: (u, b) => ({ status: 200, body: { user: fullUser(b && b.email) } }) } }, { viewport: { width: 390, height: 844 } });
  await page.waitForSelector('#user-dir-body .usr-open', { timeout: 15000 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0, 'no page overflow');
  assert.ok(await page.$eval('#user-dir-body .usr-open', b => b.getBoundingClientRect().height) >= 40, 'row button is a 40px target');
  await page.click('#user-dir-body .usr-open');
  await waitDrawerSettled(page);
  const g = await page.evaluate(() => { const d = document.getElementById('user-detail').getBoundingClientRect(), c = document.getElementById('usr-d-close').getBoundingClientRect(), b = document.getElementById('usr-d-body');
    return { left: d.left, right: d.right, close: c.height, bodyOverflowX: b.scrollWidth - b.clientWidth }; });
  assert.ok(g.left >= 0 && g.right <= 390 && g.close >= 40 && g.bodyOverflowX <= 1, JSON.stringify(g));
  await page.evaluate(() => { location.hash = '#overview'; });
  await page.waitForFunction(() => !document.getElementById('user-detail').open);
  assert.equal(await page.evaluate(() => document.getElementById('users').hidden), true);
  assert.deepEqual(errors, []);
});
