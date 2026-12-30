// Admin Growth view in a real Chromium: map, channels, sources, onboarding, profile
// aggregates, and the Overview mini map. API calls go into the real worker (Node,
// synthetic KV); nothing leaves the machine. Run: node --test tests/admin-growth.test.mjs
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
const DAY = 86400000;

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
const U = (name, o) => ({ ['user:' + name + '@example.test']: { email: name + '@example.test', ...o } });

// 9 users. 6 located (US 3, GB 2, IN 1). First touch on 4 (one created 2 days ago).
// Profiles: acme x3 opted in (shown), globex x2 opted in (hidden, < 3), initech x1 not opted in.
function growthSeed() {
  const s = {};
  const old = FAKE_NOW - 40 * DAY, recent = FAKE_NOW - 2 * DAY;
  const geo = ['US', 'US', 'US', 'GB', 'GB', 'IN'];
  for (let i = 0; i < 9; i++) {
    const o = { createdAt: i === 0 ? recent : old };
    if (geo[i]) o.geo = { country: geo[i], city: 'Hidden City ' + i };
    if (i < 4) o.firstTouch = { ch: i < 2 ? 'search:google' : 'direct' };
    if (i < 5) o.attribution = i < 3 ? 'friend' : 'tiktok';
    Object.assign(s, U('u' + i, o));
  }
  s['onboarding:u0@example.test'] = { stage: 'Actively applying', heardFrom: 'podcast', location: 'Springfield, IL' };
  s['onboarding:u1@example.test'] = { stage: 'Actively applying', heardFrom: 'podcast', location: 'Springfield, IL' };
  s['onboarding:u2@example.test'] = { stage: 'Just exploring', location: 'Springfield, IL' };
  s['onboarding:u3@example.test'] = { stage: 'Just exploring', location: 'Shelbyville' };
  const prof = (i, company, optIn, role) => { s['profile:u' + i + '@example.test'] = { company, companyAggregateOptIn: optIn, targetRole: role }; };
  prof(0, 'Acme', true, 'Nurse'); prof(1, 'Acme', true, 'Nurse'); prof(2, 'acme', true, 'Nurse');
  prof(3, 'Globex', true, 'Pilot'); prof(4, 'Globex', true, 'Nurse'); prof(5, 'Initech', false, 'Chef');
  return s;
}

async function openAdmin(t, seed, ctl, opts = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'applio-admingrowth-'));
  writeFileSync(join(dir, 'w.mjs'), readFileSync(join(ROOT, 'worker', 'worker.js'), 'utf8'));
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
  await page.route('**/*', async (route) => {
    const req = route.request(), url = req.url();
    if (url.startsWith(API)) {
      const path = new URL(url).pathname, c = ctl[path];
      if (c && c.fail) return route.fulfill({ status: 500, headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' }, body: JSON.stringify({ error: 'synthetic failure' }) });
      const res = await worker.fetch(new Request(url, { method: req.method(), headers: req.headers(), body: ['GET', 'HEAD'].includes(req.method()) ? undefined : req.postData() }), env);
      return route.fulfill({ status: res.status, headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' }, body: await res.text() });
    }
    if (url.startsWith('file:')) return route.continue();
    return route.fulfill({ status: 204, body: '' });
  });
  await page.addInitScript(tk => { localStorage.setItem('hf_token', tk); }, token);
  await page.goto(pathToFileURL(join(ROOT, 'admin.html')).href + (opts.view ? '#' + opts.view : ''));
  return { page, errors };
}
const norm = (x) => x.replace(/\s+/g, ' ').trim();
const loaded = (page) => page.waitForFunction(() => /Updated|Refresh incomplete/.test(document.getElementById('asof').textContent), null, { timeout: 20000 });

test('growth view on the real worker: one source of each kind, channel coverage and periods, map without city, k>=3 company and role notes', { skip }, async (t) => {
  const { page, errors } = await openAdmin(t, growthSeed(), {}, { view: 'growth' });
  await loaded(page);
  await page.waitForSelector('#geo-table');
  const txt = async (sel) => norm(await page.textContent(sel));
  // Duplicates removed: the signup-form source appears once; the onboarding question is its own tile.
  assert.equal(await page.$('#onb-source-bars'), null);
  assert.equal(await page.locator('#growth h4', { hasText: /^Signup sources$/ }).count(), 1);
  assert.equal(await page.locator('#growth h4', { hasText: /^Heard about Applio$/ }).count(), 1);
  assert.match(await txt('#attribution-bars'), /friend\s*60%\s*3.*tiktok\s*40%\s*2/);
  assert.match(await txt('#onb-heard-bars'), /podcast\s*100%\s*2/);
  assert.equal(await txt('#onb-heard-chip'), '2 answers');
  // Channels: chip and coverage from channelCoverage; unknown is not "direct".
  assert.equal(await txt('#acq-channel-chip'), '4 users');
  assert.match(await txt('#acq-channel-cover'), /^4 of 9 users \(44\.4%\) have a recorded first-touch channel; the rest are unknown, not "direct"\./);
  assert.match(await txt('#acq-source-cover'), /^5 of 9 users \(55\.6%\) answered the signup-form question/);
  // Period toggle: 7 days counts the one account created 2 days ago.
  await page.click('#growth [data-gr-period="channels"] button[data-p="7"]');
  assert.equal(await page.getAttribute('#growth [data-gr-period="channels"] button[data-p="7"]', 'aria-pressed'), 'true');
  assert.equal(await page.evaluate(() => document.activeElement.dataset.p), '7', 'focus stays on the pressed button');
  assert.equal(await txt('#acq-channel-chip'), '1 user');
  assert.match(await txt('#channel-bars'), /^search:google\s*100%\s*1$/);
  assert.match(await txt('#acq-channel-cover'), /last 7 report-zone days/);
  // Map: countries only, never a city.
  assert.deepEqual(await page.$$eval('#geo-table tbody tr', trs => trs.map(tr => [...tr.cells].map(c => c.textContent))),
    [['United States', '3', '50%'], ['United Kingdom', '2', '33.3%'], ['India', '1', '16.7%']]);
  assert.doesNotMatch(await page.textContent('#growth'), /Hidden City/);
  assert.match(await txt('#geo-cover'), /^6 of 9 users have a recorded country; the other 3 are not on the map\./);
  // Free-text location: values given by fewer than 3 users are hidden and counted.
  assert.match(await txt('#onb-location-bars'), /^Springfield, IL\s*75%\s*3\s*1 answer in 1 value given by fewer than 3 users is hidden\. Shares include them\.$/);
  assert.doesNotMatch(await txt('#onb-location-bars'), /Shelbyville/);
  // Companies: opted-in only, groups < 3 hidden, with the counts the worker reports.
  assert.match(await txt('#pob-companies-bars'), /^acme\s*100%\s*3$/);
  assert.equal(await txt('#pob-companies-note'), 'Counts only users who opted in to aggregate company counts. Companies with fewer than 3 opted-in users are hidden (2 profiles). 1 profile has a company but no opt-in and is not counted.');
  assert.match(await txt('#pob-roles-bars'), /^nurse\s*100%\s*4$/);
  assert.equal(await txt('#pob-roles-note'), 'Roles held by fewer than 3 users are hidden (2 profiles).');
  assert.deepEqual(errors, []);
});

test('profile aggregates: older worker shows its data with no suppression note; missing fields are unknown, never 0', { skip }, async (t) => {
  const { page, errors } = await openAdmin(t, growthSeed(), {}, { view: 'growth' });
  await loaded(page);
  const r = await page.evaluate(() => {
    const t = (id) => document.getElementById(id).textContent.replace(/\s+/g, ' ').trim();
    const out = {};
    // Older worker: no companiesMinGroup; every company counted, array form accepted.
    renderProfileOnboarding({ profile: { totalUsers: 10, hasCompany: 3, hasRole: 2, companyOptInCount: 1, emailConsentCount: 0, topCompanies: [['acme', 2], ['globex', 1]], topRoles: { nurse: 1 } } });
    out.oldCo = t('pob-companies-bars'); out.oldCoNote = t('pob-companies-note'); out.oldRoNote = t('pob-roles-note'); out.oldNum = t('pob-has-company');
    // Older worker, nothing recorded.
    renderProfileOnboarding({ profile: { totalUsers: 10, hasCompany: 0, hasRole: 0, companyOptInCount: 0, emailConsentCount: 0, topCompanies: {}, topRoles: {} } });
    out.oldEmpty = t('pob-companies-bars');
    // Newer worker, everything below the group size.
    renderProfileOnboarding({ profile: { totalUsers: 10, hasCompany: 4, hasRole: 4, companyOptInCount: 2, emailConsentCount: 0, topCompanies: {}, topRoles: {}, companiesMinGroup: 3, companiesSuppressed: 2, rolesSuppressed: 4, companiesNotOptedIn: 0 } });
    out.newEmpty = t('pob-companies-bars'); out.newNote = t('pob-companies-note'); out.newRoles = t('pob-roles-bars'); out.newRoNote = t('pob-roles-note');
    // Newer worker with an unreported suppressed count.
    renderProfileOnboarding({ profile: { totalUsers: 10, hasCompany: 4, topCompanies: { acme: 3 }, topRoles: {}, companiesMinGroup: 3 } });
    out.partNote = t('pob-companies-note'); out.partRole = t('pob-has-role'); out.partRolePct = t('pob-has-role-pct');
    // No profile block at all.
    renderProfileOnboarding({});
    out.noneNum = t('pob-has-company'); out.noneCo = t('pob-companies-bars');
    return out;
  });
  assert.match(r.oldCo, /^acme\s*67%\s*2\s*globex\s*33%\s*1$/);
  assert.equal(r.oldCoNote, '', 'older worker: no suppression note');
  assert.equal(r.oldRoNote, '');
  assert.equal(r.oldNum, '3');
  assert.equal(r.oldEmpty, 'No companies recorded yet.');
  assert.equal(r.newEmpty, 'No company has 3 or more opted-in users yet.');
  assert.equal(r.newNote, 'Counts only users who opted in to aggregate company counts. Companies with fewer than 3 opted-in users are hidden (2 profiles).');
  assert.equal(r.newRoles, 'No role is held by 3 or more users yet.');
  assert.equal(r.newRoNote, 'Roles held by fewer than 3 users are hidden (4 profiles).');
  assert.equal(r.partNote, 'Counts only users who opted in to aggregate company counts. Companies with fewer than 3 opted-in users are hidden; how many is not reported. Profiles with a company but no opt-in are not counted; how many is not reported.');
  assert.equal(r.partRole, 'unknown');
  assert.equal(r.partRolePct, 'not in this response');
  assert.equal(r.noneNum, 'unknown');
  assert.equal(r.noneCo, 'Profile data is not in this response.');
  assert.deepEqual(errors, []);
});

test('acquisition and onboarding: absent fields read as not in this response, malformed values are reported, never 0', { skip }, async (t) => {
  const { page, errors } = await openAdmin(t, growthSeed(), {}, { view: 'growth' });
  await loaded(page);
  const r = await page.evaluate(() => {
    const t = (id) => document.getElementById(id).textContent.replace(/\s+/g, ' ').trim();
    const out = {};
    renderAcquisition({});
    out.chMissing = t('channel-bars'); out.chChip = t('acq-channel-chip'); out.srcMissing = t('attribution-bars');
    out.segHidden = document.querySelector('#growth [data-gr-period="channels"]').hidden;
    renderAcquisition({ channels: {}, attribution: { friend: 2, bad: 'x' }, channelCoverage: { total: 3, withChannel: 0, withAttribution: 2 } });
    out.chEmpty = t('channel-bars'); out.chCover = t('acq-channel-cover'); out.src = t('attribution-bars'); out.srcChip = t('acq-source-chip');
    renderOnboarding(undefined);
    out.onbSub = t('onb-sub'); out.onbRate = t('onb-rate'); out.heard = t('onb-heard-bars'); out.heardChip = t('onb-heard-chip');
    renderOnboarding({ totalUsers: 5, answered: 2, stage: {}, heardFrom: { a: 'x', b: -1 } });
    out.stageEmpty = t('onb-stage-bars'); out.heardBad = t('onb-heard-bars'); out.cat = t('onb-category-bars');
    return out;
  });
  assert.equal(r.chMissing, 'First-touch channels are not in this response.');
  assert.equal(r.chChip, 'unknown');
  assert.equal(r.srcMissing, 'Signup sources are not in this response.');
  assert.equal(r.segHidden, true, 'no period toggle without windowed data');
  assert.equal(r.chEmpty, 'No first-touch channels recorded yet.');
  assert.match(r.chCover, /^0 of 3 users \(0%\) have a recorded first-touch channel/);
  assert.match(r.src, /^friend\s*100%\s*2\s*1 malformed entry was ignored, so these counts may be incomplete\.$/);
  assert.equal(r.srcChip, '2 answers');
  assert.match(r.onbSub, /^Onboarding answers are not in this response\./);
  assert.equal(r.onbRate, 'unknown');
  assert.equal(r.heard, 'Onboarding answers are not in this response.');
  assert.equal(r.heardChip, 'unknown');
  assert.equal(r.stageEmpty, 'No answers yet.');
  assert.equal(r.heardBad, 'All 2 entries are malformed, so nothing is shown.');
  assert.equal(r.cat, 'Not in this response.');
  assert.deepEqual(errors, []);
});

test('renderMiniMap: works without the Growth view rendering, own ids, top 3, honest states, link to Growth', { skip }, async (t) => {
  // Analytics fails, so renderGeoMap never runs: the mini map must stand alone.
  const { page, errors } = await openAdmin(t, growthSeed(), { '/admin/analytics': { fail: true } });
  await loaded(page);
  const r = await page.evaluate(() => {
    const host = document.createElement('div'); host.id = 'ov-geo'; document.getElementById('overview').prepend(host);
    const t = () => host.textContent.replace(/\s+/g, ' ').trim();
    const out = { growthSvgBefore: !!document.getElementById('geo-map-svg') };
    renderMiniMap(host, { US: 9, GB: 4, DE: 1, FR: 2 }, 20);
    out.text = t();
    out.svgId = host.querySelector('svg').id;
    out.svgRole = host.querySelector('svg').getAttribute('role');
    out.label = host.querySelector('svg').getAttribute('aria-label');
    out.top = [...host.querySelectorAll('.geo-mini-top li')].map(li => li.querySelector('.geo-mini-n').textContent);
    out.swatch = host.querySelector('.geo-mini-top i').style.background;
    const d = document.createElement('i'); d.style.background = _geoFill(9, 9); out.expected = d.style.background;
    out.lit = host.querySelectorAll('path.lit').length;
    out.link = host.querySelector('a').getAttribute('href');
    out.visible = host.getBoundingClientRect().width > 0 && host.querySelector('svg').getBoundingClientRect().height > 0;
    out.growthSvgAfter = !!document.getElementById('geo-map-svg');
    renderMiniMap('ov-geo', null); out.unavailable = t(); out.unavailSvg = !!host.querySelector('svg');
    renderMiniMap(host, {}); out.empty = t();
    renderMiniMap(host, { us: 2, GB: 'x' }); out.malformed = t();
    renderMiniMap(host, { US: 3, zz: 1 }, 2); out.partial = t();
    renderMiniMap(document.getElementById('nope'), {}); // missing container: no throw
    return out;
  });
  assert.equal(r.growthSvgBefore, false);
  assert.match(r.text, /^16\s*of 20 users located, in 4 countries/);
  assert.deepEqual(r.top, ['United States', 'United Kingdom', 'France']);
  assert.match(r.text, /United States\s*9\s*56\.3%/);
  assert.equal(r.svgId, 'ov-geo-svg');
  assert.equal(r.svgRole, 'img');
  assert.match(r.label, /Top: United States 9, United Kingdom 4, France 2\./);
  assert.equal(r.swatch, r.expected, 'same color scale as the full map');
  assert.equal(r.lit, 4);
  assert.equal(r.link, '#growth');
  assert.equal(r.visible, true);
  assert.equal(r.growthSvgAfter, false, 'never creates #geo-map-svg');
  assert.match(r.unavailable, /Country data is unavailable in this response/);
  assert.equal(r.unavailSvg, false);
  assert.match(r.empty, /No users have a recorded country yet\./);
  assert.match(r.malformed, /All 2 country entries are malformed, so no countries are shown\./);
  assert.match(r.partial, /^3\s*users located, in 1 country/, 'no "of N" when entries were malformed or totals disagree');
  assert.match(r.partial, /1 malformed country entry was ignored/);
  // The link opens Growth.
  await page.click('#ov-geo a');
  await page.waitForFunction(() => !document.getElementById('growth').hidden);
  assert.deepEqual(errors, []);
});

test('growth layout at 320 and 390: no horizontal overflow, touch targets >= 40px, text >= 12px', { skip }, async (t) => {
  for (const viewport of [{ width: 320, height: 720 }, { width: 390, height: 844 }, { width: 1440, height: 900 }]) {
    const { page, errors } = await openAdmin(t, growthSeed(), {}, { view: 'growth', viewport });
    await loaded(page);
    await page.waitForSelector('#geo-map-svg');
    await page.evaluate(() => document.querySelectorAll('#growth details').forEach(d => { d.open = true; }));
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0, 'no page overflow at ' + viewport.width);
    const wide = await page.evaluate(() => [...document.querySelectorAll('#growth .gr-tile')].filter(el => el.getBoundingClientRect().right > document.documentElement.clientWidth + 0.5).length);
    assert.equal(wide, 0, 'tiles fit at ' + viewport.width);
    if (viewport.width < 768) {
      const small = await page.evaluate(() => [...document.querySelectorAll('#growth .gr-seg button, #growth summary')]
        .filter(el => el.getClientRects().length).map(el => [el.textContent.trim().slice(0, 30), Math.round(el.getBoundingClientRect().height)]).filter(([, h]) => h < 40));
      assert.deepEqual(small, [], 'touch targets at ' + viewport.width);
    }
    const tiny = await page.evaluate(() => {
      const out = [];
      const walk = document.createTreeWalker(document.getElementById('growth'), NodeFilter.SHOW_TEXT);
      for (let n; (n = walk.nextNode());) {
        const el = n.parentElement; if (!n.textContent.trim() || el.closest('svg') || !el.getClientRects().length || el.closest('.sr-only')) continue;
        const fs = parseFloat(getComputedStyle(el).fontSize); if (fs < 12) out.push(n.textContent.trim().slice(0, 30) + ' ' + fs);
      }
      return out;
    });
    assert.deepEqual(tiny, [], 'text >= 12px at ' + viewport.width);
    assert.deepEqual(errors, []);
  }
});
