// Resume examples + template browsing: template facets match TEMPLATE_DEFS, honest ATS and
// account copy, example previews/CTAs agree on one template, the new level-specific examples are
// wired in, and template choice survives the trip into the editor (guest and signed in).
// Browser cases serve the repo on 127.0.0.1, abort every other origin, and block service workers.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import vm from 'node:vm';
import { readFile, stat } from 'node:fs/promises';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, dirname, normalize, extname, sep } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = p => readFileSync(join(ROOT, p), 'utf8');

const tjs = read('js/templates.js');
const defsSrc = tjs.slice(tjs.indexOf('const TEMPLATE_DEFS'), tjs.indexOf('\n];', tjs.indexOf('const TEMPLATE_DEFS')) + 3);
const DEFS = JSON.parse(JSON.stringify(vm.runInNewContext(defsSrc + '\nTEMPLATE_DEFS;')));
const BY_ID = Object.fromEntries(DEFS.map(d => [d.id, d]));
const GUEST_OPEN = (read('js/editor.js').match(/const ANON_FREE_TEMPLATES = \[([^\]]*)\]/)[1].match(/'([a-z]+)'/g) || []).map(s => s.slice(1, -1));

const NEW_EXAMPLES = ['junior-software-engineer', 'senior-software-engineer', 'engineering-manager', 'entry-level-data-analyst', 'new-grad-nurse',
  'marketing-coordinator', 'sales-development-representative', 'retail-sales-associate', 'barista', 'restaurant-manager'];
const exampleFiles = readdirSync(join(ROOT, 'resume-examples')).filter(f => f.endsWith('.html') && f !== 'index.html');

test('TEMPLATE_DEFS: 31 templates, each with a valid layout and style facet', () => {
  assert.equal(DEFS.length, 31);
  for (const d of DEFS) {
    assert.ok(['one', 'two', 'sidebar'].includes(d.layout), d.id + ' layout');
    assert.ok(['traditional', 'modern', 'minimal', 'bold'].includes(d.style), d.id + ' style');
  }
  assert.deepEqual(GUEST_OPEN, ['harvard', 'modern']);
});

test('templates hub: every card carries facets that match TEMPLATE_DEFS', () => {
  const html = read('resume-templates/index.html');
  const cards = [...html.matchAll(/<a class="th-card" href="\/resume-templates\/([a-z]+)"([^>]*)>/g)];
  assert.equal(cards.length, 30);
  for (const [, id, attrs] of cards) {
    const d = BY_ID[id]; assert.ok(d, 'unknown template ' + id);
    assert.match(attrs, new RegExp(`data-layout="${d.layout}"`), id + ' layout');
    assert.match(attrs, new RegExp(`data-style="${d.style}"`), id + ' style');
    assert.equal(/data-simple="1"/.test(attrs), d.layout === 'one' && !d.graphics, id + ' simple flag');
    assert.equal(/data-graphics="1"/.test(attrs), !!d.graphics, id + ' graphics flag');
  }
  for (const facet of ['layout', 'style', 'cat']) assert.match(html, new RegExp(`data-facet="${facet}"`));
  assert.match(html, /not a guarantee/);
  assert.match(html, /What needs an account:/);
});

test('no unfounded ATS guarantees on template and example hubs', () => {
  const files = ['resume-templates/index.html', 'resume-examples/index.html', ...readdirSync(join(ROOT, 'resume-templates')).filter(f => f.endsWith('.html')).map(f => 'resume-templates/' + f)];
  for (const f of files) {
    const html = read(f);
    for (const bad of [/ATS-tested/i, /Guaranteed Parseable/i, /parse every line/i, /parses cleanly/i, /ATS-ready examples/i])
      assert.doesNotMatch(html, bad, `${f}: ${bad}`);
  }
});

test('template pages: CTAs and account disclosure match what guests can actually use', () => {
  for (const d of DEFS.filter(d => d.id !== 'plain')) {
    const html = read(`resume-templates/${d.id}.html`);
    if (GUEST_OPEN.includes(d.id)) {
      assert.match(html, new RegExp(`href="/editor\\?tpl=${d.id}"`), d.id);
      assert.doesNotMatch(html, /login\?mode=signup/, d.id);
      assert.match(html, /No account needed to start/, d.id);
    } else {
      assert.match(html, new RegExp(`href="/login\\?mode=signup&tpl=${d.id}"`), d.id);
      assert.match(html, /This template needs a free account/, d.id);
      assert.doesNotMatch(html, /no sign-up/i, d.id + ' must not promise no sign-up');
    }
  }
});

test('sidebar, two-column and graphic templates do not claim single-flow parsing', () => {
  for (const d of DEFS.filter(d => d.layout !== 'one' || d.graphics)) {
    const html = read(`resume-templates/${d.id}.html`);
    const visible = html.match(/ATS-friendly\?<\/summary><p>([^<]*)/)[1];
    const ld = html.match(/ATS-friendly\?",\s*"acceptedAnswer":\s*\{\s*"@type":\s*"Answer",\s*"text":\s*"([^"]*)"/)[1];
    for (const t of [visible, ld]) {
      assert.doesNotMatch(t, /^Yes\./, d.id);
      assert.match(t, /out of order/, d.id);
      assert.match(t, /not a guarantee/, d.id);
    }
  }
});

test('example pages: preview, recommended template, and CTA agree on one template', () => {
  const HUBS = ['business-finance.html', 'healthcare.html', 'sales-marketing.html', 'technology.html'];
  for (const f of exampleFiles) {
    const html = read('resume-examples/' + f);
    if (HUBS.includes(f)) { assert.doesNotMatch(html, /rp-frame-outer/, f + ' hub'); continue; }
    const tpl = (html.match(/class="rp-frame-outer" id="rp-outer-[a-z-]+" data-tpl="([a-z]+)"/) || [])[1];
    assert.ok(tpl && BY_ID[tpl], f + ' preview template');
    assert.match(html, new RegExp(`<div class="rp-cta-row">\\s*<a class="btn btn-primary" href="/editor\\?tpl=${tpl}"`), f + ' CTA');
    const rec = html.match(/We recommend the <a href="\/resume-templates\/([a-z]*)">([^<]*)<\/a>/);
    if (rec) {
      assert.equal(rec[1], tpl, f + ' recommended link');
      assert.equal(rec[2].replace(/&#x27;|&#39;/g, "'").replace(/ template$/, ''), BY_ID[tpl].name, f + ' recommended name');
    }
    assert.ok(html.includes(`renderTemplate(RX.tpl, RX.data`) || html.includes(`renderTemplate('${tpl}', SAMPLE_RESUME`), f + ' render call');
    assert.doesNotMatch(html, /Export PDF instantly/, f);
  }
});

test('enhancer copy: no "no sign-up" claim next to PDF export, sample is labeled', () => {
  const js = read('js/resume-example-enhance.js');
  assert.doesNotMatch(js, /Free, no sign-up/);
  assert.doesNotMatch(js, /'Live preview'/);
  assert.match(js, /Free account to save &amp; download PDF/);
  assert.match(js, /Illustrative sample/);
});

test('new level-specific examples: listed, dated today, labeled, internally linked', () => {
  const idx = read('resume-examples/index.html');
  const cards = (idx.match(/<a href="\/resume-examples\/[a-z-]+" [^>]*data-k=/g) || []).length;
  assert.equal(cards, exampleFiles.length - 4, 'index lists every role page (4 category hubs excluded)');
  assert.match(idx, new RegExp(`id="ex-count">${cards} examples<`));
  assert.match(idx, new RegExp(`<title>${cards} Resume Examples`));
  for (const slug of NEW_EXAMPLES) {
    const html = read(`resume-examples/${slug}.html`);
    assert.match(idx, new RegExp(`href="/resume-examples/${slug}"`), slug + ' in index');
    assert.match(html, /<span class="rx-level">(Entry level|Senior)<\/span> Updated 2026-12-31/, slug + ' level + date');
    assert.match(html, /"dateModified": "2026-12-31"/, slug);
    assert.match(html, /illustrative sample: the person, companies, and figures are fictional/, slug);
    assert.match(html, /<!-- site-header:start -->/, slug + ' shared header');
    assert.doesNotMatch(html, /[\u2013\u2014\u2018\u2019\u201c\u201d]/, slug + ' plain punctuation');
    for (const [, l] of html.matchAll(/href="\/resume-examples\/([a-z-]+)"/g)) assert.ok(existsSync(join(ROOT, 'resume-examples', l + '.html')), `${slug} -> ${l}`);
    for (const [, g] of html.matchAll(/href="\/guides\/([a-z-]+)"/g)) assert.ok(existsSync(join(ROOT, 'guides', g + '.html')), `${slug} -> guide ${g}`);
  }
});

// ---------- browser ----------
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
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.ico': 'image/x-icon' };
let server, BASE, browser;
const blocked = new Set();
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
  assert.ok([...blocked].every(o => !o.startsWith('http://127.0.0.1')), 'only non-local origins are blocked');
});
const ME = { email: 'free@example.test', plan: 'free', isPaid: true, role: null, downloadsUsed: 0, downloadLimit: 999999, currentPeriodEnd: null, hasStripeCustomer: false, aiTrials: {} };
async function open(t, { viewport = { width: 1280, height: 900 }, init } = {}) {
  const c = await browser.newContext({ viewport, serviceWorkers: 'block', ...(viewport.width < 600 ? { isMobile: true, hasTouch: true } : {}) });
  t.after(() => c.close());
  if (init) await c.addInitScript(init);
  await c.route('**/*', r => {
    const u = new URL(r.request().url());
    if (u.hostname === '127.0.0.1') return r.continue();
    if (u.hostname.endsWith('workers.dev')) return r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(u.pathname === '/me' ? ME : {}) });
    blocked.add(u.origin); return r.abort();
  });
  const page = await c.newPage();
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  t.after(() => assert.deepEqual(errors, [], 'no page errors'));
  return page;
}

for (const vp of [{ width: 1280, height: 900 }, { width: 375, height: 812 }]) {
  test(`example page renders a role-specific labeled sample with an honest CTA (${vp.width}px)`, { skip }, async t => {
    const page = await open(t, { viewport: vp });
    await page.goto(BASE + '/resume-examples/data-analyst', { waitUntil: 'load' });
    await page.waitForTimeout(400);
    const info = await page.evaluate(() => {
      const f = document.querySelector('.rp-frame-inner');
      return { text: f.contentDocument.body.innerText, label: document.querySelector('.rx-live')?.textContent, title: f.title,
        cta: document.querySelector('.rx-hero-cta .btn-primary')?.getAttribute('href'), acct: document.querySelector('.rx-acct')?.textContent,
        overflow: document.documentElement.scrollWidth - innerWidth, toc: [...document.querySelectorAll('.rx-toc a')].map(a => a.textContent) };
    });
    assert.match(info.text, /Built and automated dashboards in Tableau/, 'preview uses this page\'s bullets');
    assert.doesNotMatch(info.text, /Led key initiatives that improved team output/, 'generic filler gone');
    assert.equal(info.label, 'Illustrative sample');
    assert.match(info.title, /fictional/);
    assert.equal(info.cta, '/editor?tpl=modern');
    assert.match(info.acct, /No account needed to start/);
    assert.ok(!info.toc.includes('Data Analyst'), 'TOC has no link to the moved preview section');
    assert.ok(info.overflow <= 0, 'no horizontal overflow: ' + info.overflow);
  });
}

test('pages with a role-specific sample keep it (cashier)', { skip }, async t => {
  const page = await open(t);
  await page.goto(BASE + '/resume-examples/cashier', { waitUntil: 'load' });
  await page.waitForTimeout(400);
  const text = await page.evaluate(() => document.querySelector('.rp-frame-inner').contentDocument.body.innerText);
  assert.match(text, /Sample Neighborhood Market/);
  assert.doesNotMatch(text, /Northwind/);
});

test('new example page renders its own written sample and level tag', { skip }, async t => {
  const page = await open(t, { viewport: { width: 375, height: 812 } });
  await page.goto(BASE + '/resume-examples/senior-software-engineer', { waitUntil: 'load' });
  await page.waitForTimeout(400);
  const r = await page.evaluate(() => ({ text: document.querySelector('.rp-frame-inner').contentDocument.body.innerText,
    level: document.querySelector('.rx-level')?.textContent, acct: document.querySelector('.rx-acct')?.textContent, overflow: document.documentElement.scrollWidth - innerWidth }));
  assert.match(r.text, /Harborview Payments/);
  assert.equal(r.level, 'Senior');
  assert.match(r.acct, /needs a free account/);
  assert.ok(r.overflow <= 0, 'no horizontal overflow: ' + r.overflow);
});

for (const vp of [{ width: 1280, height: 900 }, { width: 375, height: 812 }]) {
  test(`templates hub facets filter cards and report counts (${vp.width}px)`, { skip }, async t => {
    const page = await open(t, { viewport: vp });
    await page.goto(BASE + '/resume-templates/', { waitUntil: 'load' });
    const visible = () => page.$$eval('.th-card[data-layout]', cs => cs.filter(c => c.offsetParent !== null).map(c => c.getAttribute('href').split('/').pop()));
    assert.equal((await visible()).length, 30);
    await page.click('[data-facet="layout"] button[data-val="sidebar"]');
    assert.deepEqual((await visible()).sort(), DEFS.filter(d => d.layout === 'sidebar').map(d => d.id).sort());
    assert.equal(await page.getAttribute('[data-facet="layout"] button[data-val="sidebar"]', 'aria-pressed'), 'true');
    assert.match(await page.textContent('#th-count'), /^4 of 30 templates$/);
    await page.click('#th-simple');
    assert.equal((await visible()).length, 0);
    assert.equal(await page.isVisible('#th-empty'), true);
    await page.click('#th-reset');
    await page.click('#th-simple');
    const simple = DEFS.filter(d => d.id !== 'plain' && d.layout === 'one' && !d.graphics).map(d => d.id).sort();
    assert.deepEqual((await visible()).sort(), simple);
    await page.click('[data-facet="cat"] button[data-val="students"]');
    assert.ok((await visible()).every(id => ['harvard', 'stanford', 'modern', 'minimal'].includes(id)));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 0, 'no horizontal overflow');
  });
}

const GUEST_INIT = () => { localStorage.setItem('hf_whatsnew_seen', '2026-10c'); localStorage.setItem('hf_walkthrough_done', '1'); localStorage.setItem('hf_onboarded', '1'); };
const stored = page => page.evaluate(() => ({ tpl: (JSON.parse(localStorage.getItem('hf_resume') || '{}') || {}).template, pending: localStorage.getItem('hf_signup_tpl'), url: location.pathname + location.search }));

test('guest: editor?tpl=modern applies the template, skips the picker, and survives reload', { skip }, async t => {
  const page = await open(t, { init: GUEST_INIT });
  await page.goto(BASE + '/editor?tpl=modern', { waitUntil: 'load' });
  await page.waitForTimeout(1500);
  assert.equal(await page.isVisible('#tplp-overlay'), false, 'picker skipped');
  let s = await stored(page);
  assert.equal(s.tpl, 'modern'); assert.equal(s.pending, null); assert.equal(s.url, '/editor');
  await page.reload({ waitUntil: 'load' });
  await page.waitForTimeout(1200);
  s = await stored(page);
  assert.equal(s.tpl, 'modern', 'still selected after reload');
});

test('guest: a locked template stays pending (disclosed) and applies after sign-in', { skip }, async t => {
  let signIn = false;
  const page = await open(t, { init: GUEST_INIT });
  await page.goto(BASE + '/editor?tpl=executive', { waitUntil: 'load' });
  await page.waitForTimeout(1500);
  let s = await stored(page);
  assert.notEqual(s.tpl, 'executive'); assert.equal(s.pending, 'executive');
  assert.match(await page.textContent('body'), /Executive needs a free account/);
  await page.reload({ waitUntil: 'load' }); await page.waitForTimeout(1200);
  assert.equal((await stored(page)).pending, 'executive', 'pending choice kept across guest reloads');
  // Template section states the guest limits up front.
  await page.evaluate(() => goSection('template'));
  assert.match(await page.textContent('.tpl-anon-note'), /Without an account you can use Harvard and Modern/);
  // Sign in (synthetic token, mocked API) and reload: the pending choice is applied once.
  await page.evaluate(() => { localStorage.setItem('hf_token', 'synthetic.test.token'); localStorage.setItem('hf_email', 'free@example.test'); });
  await page.reload({ waitUntil: 'load' }); await page.waitForTimeout(1500);
  s = await stored(page);
  assert.equal(s.tpl, 'executive'); assert.equal(s.pending, null);
  await page.reload({ waitUntil: 'load' }); await page.waitForTimeout(1200);
  assert.equal((await stored(page)).tpl, 'executive', 'signed-in choice persists across reload');
});

test('guest picker labels which templates need an account and keeps a locked pick for after signup', { skip }, async t => {
  const page = await open(t, { init: () => { localStorage.setItem('hf_whatsnew_seen', '2026-10c'); localStorage.setItem('hf_walkthrough_done', '1'); } });
  await page.goto(BASE + '/editor.html', { waitUntil: 'load' });
  await page.locator('#tplp-overlay').waitFor({ state: 'visible', timeout: 8000 });
  assert.match(await page.textContent('.tplp-sub'), /Harvard and Modern work right away/);
  assert.equal(await page.textContent('.tplp-card[data-tpl="modern"] .tplp-tag'), 'No account needed');
  assert.equal(await page.textContent('.tplp-card[data-tpl="executive"] .tplp-tag'), 'Free account');
  await page.focus('.tplp-card[data-tpl="executive"]'); await page.keyboard.press('Enter');
  assert.match(await page.textContent('#tplp-go'), /Sign up free to use it/);
  await page.click('#tplp-go');
  await page.locator('#signup-prompt-bd').waitFor({ state: 'visible', timeout: 4000 });
  assert.equal((await stored(page)).pending, 'executive');
});
