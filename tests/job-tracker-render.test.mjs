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

async function open(t, { viewport = DESKTOP, theme = 'dark', path = '/jobs.html', jobs = JOBS, storage = {} } = {}) {
  const ctx = await browser.newContext({ viewport, serviceWorkers: 'block' });
  await ctx.route('**/*', r => {
    const u = new URL(r.request().url());
    if (u.hostname === '127.0.0.1') return r.continue();
    if (u.hostname.endsWith('.workers.dev')) { apiCalls.push(r.request().method() + ' ' + u.pathname); return r.fulfill({ status: 200, contentType: 'application/json', body: u.pathname === '/jobs' && r.request().method() === 'GET' ? '{"jobs":[],"updatedAt":0}' : '{}' }); }
    blocked.add(u.origin); return r.abort();
  });
  const seeded = JSON.stringify(jobs);
  await ctx.addInitScript(([s, th, extra]) => {
    if (sessionStorage.getItem('__seeded')) return;
    Object.entries(extra).forEach(([k, v]) => localStorage.setItem(k, v));
    localStorage.setItem('hf_token', 'synthetic-test-token'); localStorage.setItem('hf_email', 'tester@example.test');
    localStorage.setItem('hf_theme', th); localStorage.setItem('hf_jobs', s); localStorage.setItem('hf_jobs_ts', String(Date.now()));
    localStorage.setItem('hf_whatsnew_seen', '2026-10c'); ['hf_welcome', 'hf_onboarded', 'hf_walkthrough_done'].forEach(k => localStorage.setItem(k, '1'));
    sessionStorage.setItem('__seeded', '1');
  }, [seeded, theme, Object.fromEntries(Object.entries(storage).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]))]);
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

// ---- Personal capture: posting link, follow-up date, resume sent, contacts ----
const isoDay = t => { const d = new Date(t); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
const RESUMES = [
  { id: 'r-design', customName: 'Design resume', updatedAt: NOW - 20 * DAY, resume: { personal: { fullName: 'Test Person' }, updatedAt: NOW - 20 * DAY } },
  { id: 'r-analyst', name: 'Analyst resume', updatedAt: NOW - 2 * DAY, resume: { personal: { fullName: 'Test Person' }, updatedAt: NOW - 2 * DAY } },
];
const stored = page => page.evaluate(() => JSON.parse(localStorage.getItem('hf_jobs')));

test('add from link fills only empty fields from the address, never fetches it, and stores the link', { skip }, async t => {
  const { page } = await open(t, { jobs: [] });
  const before = apiCalls.length;
  await page.click('#add-btn');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'j-url', 'link field is focused first');
  await page.fill('#j-title', 'Platform Engineer');
  await page.fill('#j-url', 'https://acme.wd5.myworkdayjobs.com/en-US/External/job/Austin-TX/Site-Reliability-Engineer_R-01');
  const r = await page.evaluate(() => ({ title: document.getElementById('j-title').value, company: document.getElementById('j-company').value, hint: document.getElementById('j-url-hint').textContent }));
  assert.equal(r.title, 'Platform Engineer', 'a title the user typed is kept');
  assert.equal(r.company, 'Acme');
  assert.match(r.hint, /Filled company from the Workday link\. Check before saving\./);
  // Changing the link refreshes only what we filled.
  await page.fill('#j-url', 'https://jobs.lever.co/example-labs/123');
  assert.equal(await page.inputValue('#j-company'), 'Example Labs');
  await page.click('#form-save-btn');
  const [job] = await stored(page);
  assert.equal(job.url, 'https://jobs.lever.co/example-labs/123');
  assert.equal(job.title, 'Platform Engineer'); assert.equal(job.company, 'Example Labs');
  for (const k of ['contacts', 'resumeSent', 'followUpAt']) assert.equal(k in job, false, `unset ${k} is not stored`);
  assert.ok(apiCalls.slice(before).every(c => !c.includes('lever') && !c.includes('workday')), 'the posting is never requested');
  const link = await page.evaluate(() => { const a = document.querySelector('.jt-links a'); return { href: a.href, rel: a.rel, target: a.target, text: a.textContent }; });
  assert.deepEqual(link, { href: 'https://jobs.lever.co/example-labs/123', rel: 'noopener noreferrer', target: '_blank', text: 'Open posting (jobs.lever.co)' });
});

test('add from link: unknown boards ask for details, bad links are refused, duplicates are flagged', { skip }, async t => {
  const { page } = await open(t, { jobs: [{ ...JOBS[0], url: 'https://boards.greenhouse.io/examplelabs/jobs/1' }] });
  await page.click('#add-btn');
  await page.fill('#j-url', 'https://www.indeed.com/viewjob?jk=abc');
  assert.match(await page.textContent('#j-url-hint'), /does not show the title or company/);
  assert.equal(await page.inputValue('#j-company'), '');
  await page.fill('#j-url', 'https://boards.greenhouse.io/examplelabs/jobs/1');
  assert.match(await page.textContent('#j-url-hint'), /Already in your tracker: Frontend Engineer at Example Labs/);
  await page.fill('#j-url', 'javascript:alert(1)');
  await page.fill('#j-title', 'X'); await page.fill('#j-company', 'Y');
  await page.click('#form-save-btn');
  assert.equal((await stored(page)).length, 1, 'an unsafe link blocks the save');
});

test('pasted posting text fills an empty title without overwriting typed fields', { skip }, async t => {
  const { page } = await open(t, { jobs: [] });
  await page.click('#add-btn');
  await page.fill('#j-company', 'My Typed Co');
  await page.fill('#j-jd', 'Senior Data Analyst at Sample Health\nWe are hiring an analyst to own reporting.');
  assert.equal(await page.inputValue('#j-title'), 'Senior Data Analyst');
  assert.equal(await page.inputValue('#j-company'), 'My Typed Co');
});

test('legacy records (no new fields) survive an edit unchanged apart from what was edited', { skip }, async t => {
  const legacy = { id: 777, addedAt: NOW - 9 * DAY, statusAt: NOW - 9 * DAY, title: 'Legacy Role', company: 'Old Co', location: 'Remote', status: 'Applied', notes: 'https://careers.example.test/job/9', jd: 'JD text', tailored: true };
  const { page } = await open(t, { jobs: [legacy] });
  // A notes field that is only a link shows as the posting link, not duplicated as notes.
  assert.equal(await page.evaluate(() => document.querySelector('.jt-links a').href), 'https://careers.example.test/job/9');
  assert.equal(await page.evaluate(() => document.querySelectorAll('.jt-notes').length), 0);
  await page.evaluate(() => editJob(777));
  assert.equal(await page.inputValue('#j-url'), '', 'legacy notes are not migrated into the url field');
  await page.fill('#j-location', 'Austin, TX');
  await page.click('#form-save-btn');
  const [j] = await stored(page);
  assert.deepEqual(j, { ...legacy, location: 'Austin, TX' });
});

test('follow-up date: due list, banner, snooze and calendar download', { skip }, async t => {
  const jobs = [
    { ...JOBS[0], id: 201, status: 'Saved', followUpAt: isoDay(NOW - 2 * DAY), title: 'Due Role', company: 'Due Co' },
    { ...JOBS[1], id: 202, status: 'Applied', statusAt: NOW - 30 * DAY, followUpAt: isoDay(NOW + 3 * DAY), title: 'Later Role', company: 'Later Co' },
    { ...JOBS[4], id: 203, status: 'Rejected', followUpAt: isoDay(NOW - 5 * DAY) },
    { ...JOBS[2], id: 204 },
  ];
  const { page } = await open(t, { jobs });
  const cards = () => page.evaluate(() => [...document.querySelectorAll('.jt-card')].map(c => ({ t: c.querySelector('.jt-title').textContent, fu: c.querySelector('.jt-followup span')?.textContent || '', meta: c.querySelector('.jt-meta').textContent })));
  let c = await cards();
  assert.match(c[0].fu, /Follow-up was due .+ \(2 days ago\)/);
  assert.equal(c[1].fu, '', 'a future date suppresses the 7-quiet-days nudge');
  assert.match(c[1].meta, /follow up /);
  assert.equal(c[2].fu, '', 'never due when rejected');
  assert.equal(await page.textContent('.jt-due-btn'), '⏰ 1 to follow up');
  await page.click('.jt-due-btn');
  assert.equal(await page.getAttribute('.jt-due-btn', 'aria-pressed'), 'true');
  c = await cards();
  assert.deepEqual(c.map(x => x.t), ['Due Role at Due Co']);
  assert.match(await page.textContent('.jt-due-banner'), /Showing 1 follow-up due/);
  // Calendar file for the due job.
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('.jt-ics')]);
  assert.equal(dl.suggestedFilename(), 'follow-up-due-co.ics');
  const ics = await (await import('node:fs/promises')).readFile(await dl.path(), 'utf8');
  assert.match(ics, /BEGIN:VEVENT[\s\S]*DTSTART;VALUE=DATE:\d{8}[\s\S]*SUMMARY:Follow up: Due Role at Due Co/);
  // Snooze moves it a week out and the due list empties back to all jobs.
  await page.click('.jt-followup-alt');
  const j = (await stored(page)).find(x => x.id === 201);
  assert.equal(j.followUpAt, isoDay(NOW + 7 * DAY));
  assert.equal(await page.evaluate(() => document.querySelectorAll('.jt-card').length), 4);
  assert.equal(await page.evaluate(() => !!document.querySelector('.jt-due-btn')), false);
});

test('resume sent links to the editor, flags later edits and missing resumes', { skip }, async t => {
  const { page } = await open(t, { jobs: [{ ...JOBS[1], id: 301 }], storage: { hf_resumes: RESUMES } });
  await page.evaluate(() => editJob(301));
  const opts = await page.evaluate(() => [...document.querySelectorAll('#j-resume option')].map(o => o.textContent));
  assert.deepEqual(opts, ['Not recorded', 'Design resume', 'Analyst resume']);
  await page.selectOption('#j-resume', 'r-design');
  await page.click('#form-save-btn');
  const j = (await stored(page))[0];
  assert.equal(j.resumeSent.id, 'r-design'); assert.equal(j.resumeSent.name, 'Design resume');
  assert.equal(j.resumeSent.updatedAt, NOW - 20 * DAY);
  assert.ok(Math.abs(j.resumeSent.linkedAt - Date.now()) < 60e3);
  let line = await page.evaluate(() => { const a = document.querySelector('.jt-links a[href^="editor"]'); return { href: a.getAttribute('href'), text: a.parentElement.textContent }; });
  assert.equal(line.href, 'editor?resume=r-design');
  assert.doesNotMatch(line.text, /edited since/);
  // Re-saving with the same choice keeps the original snapshot date.
  await page.evaluate(() => editJob(301)); await page.click('#form-save-btn');
  assert.deepEqual((await stored(page))[0].resumeSent, j.resumeSent);
  // The resume is edited after it was sent.
  await page.evaluate(() => { const l = JSON.parse(localStorage.getItem('hf_resumes')); l[0].updatedAt = Date.now(); localStorage.setItem('hf_resumes', JSON.stringify(l)); render(); });
  line = await page.evaluate(() => document.querySelector('.jt-links a[href^="editor"]').parentElement.textContent);
  assert.match(line, /edited since/);
  // On a device without that resume, the name is kept and nothing links to a dead id.
  await page.evaluate(() => { localStorage.setItem('hf_resumes', '[]'); render(); editJob(301); });
  assert.match(await page.textContent('.jt-links'), /Resume sent: Design resume.*not in this device's saved resumes/);
  assert.equal(await page.inputValue('#j-resume'), 'r-design', 'editing elsewhere does not drop the link');
  assert.match(await page.evaluate(() => document.querySelector('#j-resume option:checked').textContent), /not on this device/);
});

test('contacts are stored with the job, rendered as text, and prefill the follow-up email', { skip }, async t => {
  const { page } = await open(t, { jobs: [{ ...JOBS[1], id: 401 }] });
  await page.evaluate(() => editJob(401));
  await page.click('#j-add-contact');
  await page.fill('#jc-name-1', 'Jordan <b>Sample</b>'); await page.fill('#jc-role-1', 'Recruiter');
  await page.fill('#jc-reach-1', 'jordan@example.test'); await page.fill('#jc-notes-1', 'Met at meetup');
  await page.click('#j-add-contact');
  await page.fill('#jc-name-2', 'Riley Test'); await page.fill('#jc-reach-2', 'linkedin.com/in/riley-test');
  await page.click('#j-add-contact');
  await page.fill('#jc-name-3', 'Bad Link'); await page.fill('#jc-reach-3', 'javascript:alert(1)');
  await page.click('#j-add-contact');   // an empty row is dropped
  await page.click('#form-save-btn');
  const j = (await stored(page))[0];
  assert.deepEqual(j.contacts, [
    { name: 'Jordan <b>Sample</b>', role: 'Recruiter', email: 'jordan@example.test', linkedin: '', notes: 'Met at meetup' },
    { name: 'Riley Test', role: '', email: '', linkedin: 'https://linkedin.com/in/riley-test', notes: '' },
    { name: 'Bad Link', role: '', email: '', linkedin: '', notes: '' },
  ]);
  const r = await page.evaluate(() => { const ul = document.querySelector('.jt-contacts'); return { text: ul.textContent, b: ul.querySelectorAll('b').length, links: [...ul.querySelectorAll('a')].map(a => a.getAttribute('href') + '|' + (a.rel || '')) }; });
  assert.equal(r.b, 0);
  assert.match(r.text, /Jordan <b>Sample<\/b>, Recruiter · jordan@example.test · Met at meetup/);
  assert.deepEqual(r.links, ['mailto:jordan@example.test|', 'https://linkedin.com/in/riley-test|noopener noreferrer']);
  await page.fill('#jt-search', 'riley');
  assert.equal(await page.evaluate(() => document.querySelectorAll('.jt-card').length), 1, 'search covers contact names');
  await page.fill('#jt-search', '');
  await page.click('.jt-followup-btn');
  const mail = await page.evaluate(() => ({ to: document.getElementById('md-to').value, body: document.getElementById('md-body').value, toLabel: document.querySelector('label[for="md-to"]').textContent }));
  assert.equal(mail.to, 'jordan@example.test'); assert.match(mail.body, /^Hi Jordan,/); assert.equal(mail.toLabel, 'To');
});

for (const theme of ['dark', 'light']) for (const [vn, viewport] of [['desktop', DESKTOP], ['mobile', { width: 375, height: 812 }]]) {
  test(`new tracker fields are labelled, legible and fit (${theme}, ${vn})`, { skip }, async t => {
    const job = { ...JOBS[1], id: 501, url: 'https://boards.greenhouse.io/acmetestco/jobs/123', followUpAt: isoDay(NOW - DAY),
      contacts: [{ name: 'Jordan Sample', role: 'Recruiter', email: 'jordan@example.test', linkedin: 'https://www.linkedin.com/in/jordan-sample-synthetic', notes: '' }],
      resumeSent: { id: 'r-design', name: 'Design resume', updatedAt: NOW - 20 * DAY, linkedAt: NOW - 12 * DAY } };
    const { page } = await open(t, { theme, viewport, jobs: [job, JOBS[0]], storage: { hf_resumes: RESUMES } });
    await page.evaluate(READ);
    const cardR = await page.evaluate(() => ({
      links: [...document.querySelectorAll('.jt-links a, .jt-contacts a, .jt-ics, .jt-due-btn')].map(e => ({ t: e.textContent, ...__readable(e) })),
      alt: __readable(document.querySelector('.jt-followup-alt')),
      sub: [...document.querySelectorAll('.jt-sub')].map(__readable),
      overflowX: document.documentElement.scrollWidth - innerWidth,
    }));
    assert.ok(cardR.links.length >= 5);
    cardR.links.forEach(l => { assert.ok(l.contrast >= 4.5, `"${l.t}" contrast ${l.contrast}`); assert.ok(l.fontSize >= 12); });
    assert.ok(cardR.alt.contrast >= 4.5 && cardR.alt.height >= 32, `snooze button ${cardR.alt.contrast} ${cardR.alt.height}px`);
    cardR.sub.forEach((s, i) => assert.ok(s.contrast >= 4.5, `secondary text ${i} contrast ${s.contrast}`));
    assert.equal(cardR.overflowX, 0, 'cards: no horizontal scroll');
    await page.evaluate(() => editJob(501));
    const f = await page.evaluate(() => ({
      unlabeled: [...document.querySelectorAll('#add-form input, #add-form select, #add-form textarea')].filter(el => !(el.id && document.querySelector(`label[for="${el.id}"]`)) && !el.getAttribute('aria-label')).map(el => el.id || el.outerHTML.slice(0, 60)),
      hints: [...document.querySelectorAll('#add-form .jt-hint')].map(__readable),
      remove: [...document.querySelectorAll('.jt-contact-x')].map(b => ({ ...__readable(b), name: b.getAttribute('aria-label') })),
      overflowX: document.documentElement.scrollWidth - innerWidth,
      rowsInside: [...document.querySelectorAll('.jt-contact-row')].every(r => r.getBoundingClientRect().right <= document.querySelector('.jt-contacts-fs').getBoundingClientRect().right + 0.5),
    }));
    assert.deepEqual(f.unlabeled, [], 'every form control has a label');
    f.hints.forEach((h, i) => assert.ok(h.contrast >= 4.5 && h.fontSize >= 12, `hint ${i} ${h.contrast} ${h.fontSize}px`));
    f.remove.forEach(b => { assert.ok(b.height >= 44, `remove contact target ${b.height}px`); assert.match(b.name, /^Remove contact \d+$/); });
    assert.equal(f.overflowX, 0, 'form: no horizontal scroll');
    assert.ok(f.rowsInside, 'contact rows stay inside the fieldset');
  });
}

test('a posting link repeated inside notes (extension/MCP saves) is shown once, stored notes untouched', { skip }, async t => {
  const url = 'https://jobs.lever.co/example-labs/abc';
  const mcp = { ...JOBS[0], id: 601, url, source: 'mcp', notes: 'Saved from chat\n' + url };
  const ext = { ...JOBS[0], id: 602, url, notes: url };
  const { page, seeded } = await open(t, { jobs: [mcp, ext] });
  const r = await page.evaluate(() => [...document.querySelectorAll('.jt-card')].map(c => ({ notes: c.querySelector('.jt-notes')?.textContent ?? null, links: c.querySelectorAll('.jt-links a[target="_blank"]').length })));
  assert.deepEqual(r, [{ notes: 'Saved from chat', links: 1 }, { notes: null, links: 1 }]);
  assert.equal(await page.evaluate(() => localStorage.getItem('hf_jobs')), seeded);
});
