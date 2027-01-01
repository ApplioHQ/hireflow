// Honest gates: the free ATS checker shows its score, missing keywords and fixes with no
// account and labels the score as a heuristic estimate; the cover letter landing page puts
// a working entry form at the top and discloses the account requirement before input; the
// maker itself discloses it before input and carries typed fields across sign-up.
// Isolation: served locally, the API answered with an empty synthetic response, every other
// non-127.0.0.1 request aborted, service workers blocked. All resume/job text is synthetic.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { join, dirname, normalize, extname, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const skip = !existsSync(join(ROOT, 'node_modules/playwright')) ? 'no local playwright' : false;
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon' };
const read = f => readFileSync(join(ROOT, f), 'utf8');

const RESUME = 'Sam Rivera (synthetic)\nsam@example.com | 555-010-0000\nSummary\nOperations analyst.\nExperience\n- Managed weekly reporting for the regional team\n- Helped with onboarding new hires\n- Built a dashboard in Excel used by 12 managers\nEducation\nB.S. Business, State University\nSkills\nExcel, SQL, communication';
const JD = 'We are hiring a Data Analyst with SQL, Python, Tableau and stakeholder management experience. You will build dashboards, run data analysis, and partner with product teams.';

// ---------- static copy checks (no browser) ----------

test('ats-checker: no blurred gate, score labeled as an estimate in meta, FAQ and result', () => {
  const s = read('ats-checker.html');
  assert.doesNotMatch(s, /ac-gate/, 'gate markup and styles removed');
  assert.doesNotMatch(s, /Unlock my fixes|Unlock them free/i);
  assert.match(s, /<meta name="description" content="[^"]*score estimate[^"]*no sign-up/);
  assert.match(s, /not a guaranteed ATS result/);
  assert.match(s, /no checker can guarantee a pass/i);
  assert.doesNotMatch(s, /a count of the specific fixes/, 'FAQ no longer implies fixes are withheld');
  assert.doesNotMatch(s, /gets you to 85\+/);
  assert.doesNotMatch(s, /costing you interviews|get past the filter/);
});

test('cover-letter-generator: no false no-sign-up claim, account need stated, maker at top', () => {
  const s = read('cover-letter-generator.html');
  assert.doesNotMatch(s, /no sign-?up/i);
  assert.match(s, /free Applio account/);
  const maker = s.indexOf('id="cover-letter-maker"');
  const answer = s.indexOf('class="gd-answer"');
  assert.ok(maker > 0 && maker < answer, 'maker section comes before the article body');
  const gate = s.indexOf('id="clm-gate"');
  const firstInput = s.indexOf('<input id="clm-company"');
  assert.ok(gate > 0 && gate < firstInput, 'account disclosure precedes the first input');
  assert.doesNotMatch(s, /Free to start/, 'no "free to start" upsell framing');
});

test('cover-letter: structured data no longer claims no account is required', () => {
  const s = read('cover-letter.html');
  assert.doesNotMatch(s, /no account required/i);
  assert.match(s, /id="cl-anon-note"[^>]*hidden/);
});

test('auth: after-signup destination honors cover-letter and export only', () => {
  const src = read('js/auth.js');
  const m = src.match(/function _afterAuthDest\(role, fallback\) \{[\s\S]*?\n\}/);
  assert.ok(m, 'found _afterAuthDest');
  const store = new Map();
  const localStorage = { getItem: k => store.has(k) ? store.get(k) : null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) };
  const fn = new Function('localStorage', m[0] + '; return _afterAuthDest;')(localStorage);
  store.set('hf_after_signup', 'cover-letter');
  assert.equal(fn('user', 'editor'), 'cover-letter');
  assert.equal(store.has('hf_after_signup'), false, 'consumed');
  store.set('hf_after_signup', 'export');
  assert.equal(fn('user', 'editor'), 'export');
  store.set('hf_after_signup', 'https://evil.example');
  assert.equal(fn('user', 'dashboard'), 'dashboard', 'unknown values ignored');
  store.set('hf_after_signup', 'cover-letter');
  assert.equal(fn('admin', 'editor'), 'admin', 'admins unaffected');
});

test('ats-engine: missing keywords and fixes are computed client-side', async () => {
  await import(pathToFileURL(join(ROOT, 'js/ats-engine.js')).href);
  const r = globalThis.AtsEngine.score(RESUME, JD);
  assert.equal(r.hasJD, true);
  assert.ok(r.missingKeywords.includes('python') && r.missingKeywords.includes('tableau'));
  assert.ok(r.issues.length > 0);
});

// ---------- browser flows ----------

let server, BASE, browser;
before(async () => {
  if (skip) return;
  server = http.createServer(async (req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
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
  browser = await pw.chromium.launch();
});
after(async () => { await browser?.close(); await new Promise(r => server ? server.close(r) : r()); });

async function open(t, { viewport = { width: 1280, height: 900 }, storage = null } = {}) {
  const ctx = await browser.newContext({ viewport, serviceWorkers: 'block' });
  t.after(() => ctx.close());
  if (storage) await ctx.addInitScript(s => { if (!sessionStorage.getItem('__seeded')) { for (const [k, v] of Object.entries(s)) localStorage.setItem(k, v); sessionStorage.setItem('__seeded', '1'); } }, storage);
  const aiCalls = [];
  await ctx.route('**/*', r => {
    const u = new URL(r.request().url());
    if (u.hostname === '127.0.0.1') return r.continue();
    if (u.hostname.endsWith('workers.dev')) {
      if (u.pathname.startsWith('/ai/')) aiCalls.push(u.pathname);
      return r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: '{}' });
    }
    return r.abort();
  });
  const page = await ctx.newPage();
  // Same filter as review-editor-login.test.mjs: Chromium aborts the cross-document view
  // transition when a test navigates away mid-transition; it is not a page bug.
  const errors = []; page.on('pageerror', e => { if (!/^Transition was aborted because of invalid state/.test(e.message)) errors.push(e.message); });
  t.after(() => assert.deepEqual(errors, [], 'no page errors'));
  page.aiCalls = aiCalls;
  return page;
}
const noOverflow = p => p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

for (const [vn, viewport] of [['desktop', { width: 1280, height: 900 }], ['mobile', { width: 375, height: 812 }]]) {
  test(`${vn}: anonymous ATS check shows missing keywords and fixes unblurred, with the estimate label`, { skip }, async t => {
    const p = await open(t, { viewport });
    await p.goto(BASE + '/ats-checker');
    await p.fill('#ac-resume', RESUME); await p.fill('#ac-jd', JD);
    await p.click('#ac-run');
    await p.waitForSelector('#ac-fixes');
    const st = await p.evaluate(() => {
      const fx = document.getElementById('ac-fixes');
      let blurred = false;
      for (let el = fx; el; el = el.parentElement) if ((getComputedStyle(el).filter || 'none') !== 'none') blurred = true;
      return {
        blurred,
        missing: [...fx.querySelectorAll('.ac-chip-miss')].map(e => e.textContent),
        fixes: fx.querySelectorAll('.ac-fix').length,
        heuristic: document.getElementById('ac-heuristic')?.textContent || '',
        lockText: /unlock/i.test(document.getElementById('ac-results').textContent),
        offer: document.querySelector('.ac-offer')?.textContent || '',
      };
    });
    assert.equal(st.blurred, false, 'no blur filter on fixes or ancestors');
    assert.ok(st.missing.includes('python') && st.missing.includes('tableau'), 'missing keywords readable');
    assert.ok(st.fixes > 0, 'fix rows rendered');
    assert.match(st.heuristic, /heuristic estimate/);
    assert.match(st.heuristic, /not a guaranteed ATS result/);
    assert.equal(st.lockText, false, 'no unlock wording in results');
    assert.match(st.offer, /free account/i, 'optional builder offer discloses the account need');
    assert.ok(await p.isVisible('#ac-fixes'));
    assert.ok(await noOverflow(p), 'no horizontal overflow');
    assert.deepEqual(p.aiCalls, [], 'the checker makes no AI calls');
  });

  test(`${vn}: cover letter landing has a working top form that discloses the account need and hands off`, { skip }, async t => {
    const p = await open(t, { viewport });
    await p.goto(BASE + '/cover-letter-generator');
    const top = await p.evaluate(() => {
      const r = document.getElementById('cover-letter-maker').getBoundingClientRect();
      const ins = [...document.querySelectorAll('#clm-form input, #clm-form textarea')];
      return { y: r.top, labeled: ins.every(i => i.labels && i.labels.length > 0) };
    });
    assert.ok(top.y < viewport.height, 'maker starts above the fold');
    assert.equal(top.labeled, true, 'every field has a label');
    assert.match(await p.textContent('#clm-gate'), /free Applio account/);
    assert.ok(await noOverflow(p), 'no horizontal overflow');
    await p.click('#clm-go');
    assert.equal(await p.isVisible('#clm-err'), true, 'empty submit shows the inline error');
    assert.equal(await p.getAttribute('#clm-err', 'role'), 'alert');
    await p.fill('#clm-company', 'Example Co'); await p.fill('#clm-role', 'Data Analyst'); await p.fill('#clm-jd', JD);
    await Promise.all([p.waitForURL(/\/login\?mode=signup$/), p.click('#clm-go')]);
    const ls = await p.evaluate(() => ({ after: localStorage.getItem('hf_after_signup'), draft: JSON.parse(localStorage.getItem('hf_cl_draft') || 'null') }));
    assert.equal(ls.after, 'cover-letter');
    assert.equal(ls.draft.company, 'Example Co');
    assert.equal(ls.draft.role, 'Data Analyst');
  });

  test(`${vn}: signed-out maker discloses the account need before input and keeps the draft through sign-up`, { skip }, async t => {
    const p = await open(t, { viewport });
    await p.goto(BASE + '/cover-letter');
    await p.waitForSelector('#cl-anon-note:not([hidden])');
    const order = await p.evaluate(() => {
      const note = document.getElementById('cl-anon-note');
      const first = document.getElementById('cl-company');
      return !!(note.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING);
    });
    assert.equal(order, true, 'note precedes the first field');
    assert.match(await p.textContent('#cl-anon-note'), /free Applio account/);
    assert.match(await p.textContent('#cl-gen'), /free account/i, 'button says it needs an account');
    await p.fill('#cl-company', 'Example Co'); await p.fill('#cl-role', 'Data Analyst');
    await p.click('#cl-gen');
    await p.waitForSelector('#signup-prompt-bd');
    assert.deepEqual(p.aiCalls, [], 'no AI request while signed out');
    await Promise.all([p.waitForURL(/\/login\?mode=signup$/), p.click('#signup-prompt-bd a.btn-primary')]);
    const ls = await p.evaluate(() => ({ after: localStorage.getItem('hf_after_signup'), draft: JSON.parse(localStorage.getItem('hf_cl_draft') || 'null') }));
    assert.equal(ls.after, 'cover-letter');
    assert.equal(ls.draft.company, 'Example Co');
  });
}

test('signed-in maker restores a recent landing-page draft once into empty fields', { skip }, async t => {
  const draft = JSON.stringify({ company: 'Example Co', role: 'Data Analyst', jd: JD, ts: Date.now() });
  const p = await open(t, { storage: { hf_token: 'synthetic.token.value', hf_cl_draft: draft } });
  await p.goto(BASE + '/cover-letter');
  await p.waitForFunction(() => document.getElementById('cl-company').value === 'Example Co');
  assert.equal(await p.inputValue('#cl-role'), 'Data Analyst');
  assert.equal(await p.inputValue('#cl-jd'), JD);
  assert.equal(await p.isHidden('#cl-anon-note'), true, 'no signed-out note for a signed-in user');
  assert.equal(await p.evaluate(() => localStorage.getItem('hf_cl_draft')), null, 'draft consumed');
});

test('signed-in maker ignores a stale draft', { skip }, async t => {
  const draft = JSON.stringify({ company: 'Old Co', role: 'Old Role', ts: Date.now() - 2 * 60 * 60 * 1000 });
  const p = await open(t, { storage: { hf_token: 'synthetic.token.value', hf_cl_draft: draft } });
  await p.goto(BASE + '/cover-letter');
  await p.waitForFunction(() => document.getElementById('cl-gen').textContent.trim().length > 0);
  assert.equal(await p.inputValue('#cl-company'), '');
  assert.equal(await p.evaluate(() => localStorage.getItem('hf_cl_draft')), null, 'stale draft removed');
});
