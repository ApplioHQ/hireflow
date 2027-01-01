// Interview prep kit (company brief, STAR stories, drafted answers) and letter
// designs that match the resume template, exercised in a real browser.
// Isolation: served locally on 127.0.0.1, the API (workers.dev) answered with
// synthetic responses, every other non-local request aborted, service workers blocked.
// Run: node --test tests/interview-letters-ui.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, dirname, normalize, extname, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const skip = !existsSync(join(ROOT, 'node_modules/playwright')) ? 'no local playwright' : false;
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };

const QUESTIONS = '[Behavioral]\n1. Tell me about a time you improved quality.\n   Tip: Use your QA Tester role.\n\n[Role-Specific]\n2. How do you plan regression testing?\n   Tip: Mention workflows.';
const KIT = {
  brief: { summary: 'The team needs someone to own release quality.', priorities: ['Own regression testing'], talkingPoints: ['Your QA Tester role maps to regression testing'], questionsToAsk: ['How do you measure release quality today?'] },
  stories: [{ title: 'Catching regressions', sourceRole: 'QA Tester, Example Co', situation: 'Releases shipped with regressions.', task: 'Test workflows before release.', action: 'I tested product workflows and documented defects.', result: 'Escaped defects dropped by [metric].', usefulFor: 'quality questions' }],
  answers: [{ question: 'Tell me about a time you improved quality.', answer: 'At Example Co I tested workflows before each release, which cut escapes by [metric].' }],
  sources: { jobDescription: true, companyNotes: false, resumeExperience: true },
};
const LETTER = 'Dear Hiring Manager,\n\nI test product workflows and document defects so releases ship with fewer regressions.\n\nI would bring the same care to your team.\n\nSincerely,\nPat Doe';
const RESUME = (template) => JSON.stringify({ template, personal: { fullName: 'Pat Doe (synthetic)', email: 'pat@example.test', phone: '555-0100', location: 'Springfield' },
  experience: [{ title: 'QA Tester', company: 'Example Co', description: 'Tested product workflows and documented defects' }], customize: { accent: '#0f766e' } });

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

async function open(t, { viewport = { width: 1280, height: 900 }, storage = {}, kit = KIT } = {}) {
  const ctx = await browser.newContext({ viewport, serviceWorkers: 'block' });
  t.after(() => ctx.close());
  await ctx.addInitScript(s => { if (!sessionStorage.getItem('__seeded')) { for (const [k, v] of Object.entries(s)) localStorage.setItem(k, v); sessionStorage.setItem('__seeded', '1'); } }, storage);
  const calls = [];
  await ctx.route('**/*', r => {
    const u = new URL(r.request().url());
    if (u.hostname === '127.0.0.1') return r.continue();
    if (u.hostname.endsWith('workers.dev')) {
      calls.push({ path: u.pathname, body: r.request().postData() });
      const body = u.pathname === '/ai/interview' ? { text: QUESTIONS } : u.pathname === '/ai/interview-kit' ? kit
        : u.pathname === '/ai/cover-letter' || u.pathname === '/ai/letter' ? { text: LETTER } : {};
      return r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
    }
    return r.abort();
  });
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  t.after(() => assert.deepEqual(errors, [], 'no page errors'));
  return { page, calls };
}
const SIGNED_IN = (tpl = 'harvard') => ({ hf_token: 'synthetic.token', hf_resume: RESUME(tpl) });
const noHScroll = p => p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

for (const [vn, viewport] of [['desktop', { width: 1280, height: 900 }], ['mobile', { width: 375, height: 812 }]]) {
  test(`${vn}: signed-in user builds a prep kit with honest labels and placeholders`, { skip }, async t => {
    const { page, calls } = await open(t, { viewport, storage: SIGNED_IN() });
    await page.goto(BASE + '/interview'); await page.waitForTimeout(800);
    assert.equal(await page.isHidden('#ip-anon-note'), true, 'no signup note for a signed-in user');
    await page.fill('#role', 'QA Analyst');
    await page.click('#jd-toggle');
    assert.equal(await page.getAttribute('#jd-toggle', 'aria-expanded'), 'true');
    await page.fill('#jd', 'Own regression testing.');
    await page.fill('#ip-company', 'Example Co');
    await page.click('#gen-btn');
    await page.waitForSelector('#_pkit');
    await page.click('#_pkit');
    await page.waitForSelector('#ip-kit');
    const req = JSON.parse(calls.find(c => c.path === '/ai/interview-kit').body);
    assert.equal(req.jobDescription, 'Own regression testing.');
    assert.equal(req.company, 'Example Co');
    assert.deepEqual(req.questions, ['Tell me about a time you improved quality.', 'How do you plan regression testing?']);
    const text = await page.textContent('#ip-kit');
    assert.match(text, /AI-generated from the job description only\. Applio did not research the company\. Verify before you rely on it\./);
    assert.match(text, /Drafted only from your resume/);
    assert.match(text, /not scripts to read/);
    assert.equal(await page.locator('#ip-kit mark.ip-kit-ph').count(), 2, 'both [metric] placeholders highlighted');
    assert.equal(await page.locator('#ip-kit h2').count(), 1);
    assert.equal(await page.locator('#ip-kit h3').count(), 3);
    assert.ok(await noHScroll(page), 'no horizontal scroll');
    if (process.env.SHOT_DIR) await page.screenshot({ path: join(process.env.SHOT_DIR, `interview-kit-after-${vn}.png`), fullPage: true });
    // Persisted with the practice session and reopened without another AI call.
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('hf_interview_session')).kit);
    assert.equal(saved.stories.length, 1);
    await page.click('#_kback');
    assert.match(await page.textContent('#_pkit'), /Open prep kit/);
    await page.click('#_pkit');
    assert.equal(calls.filter(c => c.path === '/ai/interview-kit').length, 1);
    // "Practice this question" jumps to the matching question.
    await page.click('text=Practice this question');
    assert.match(await page.textContent('.ip-question-text'), /improved quality/);
  });
}

test('no JD or notes: brief section explains how to get one and shows no AI label', { skip }, async t => {
  const { page } = await open(t, { storage: SIGNED_IN(), kit: { ...KIT, brief: null, sources: { jobDescription: false, companyNotes: false, resumeExperience: true } } });
  await page.goto(BASE + '/interview'); await page.waitForTimeout(600);
  await page.fill('#role', 'QA Analyst');
  await page.click('#gen-btn');
  await page.click('#_pkit'); await page.waitForSelector('#ip-kit');
  const brief = await page.textContent('section[aria-labelledby="kit-brief-h"]');
  assert.match(brief, /No brief yet/);
  assert.match(brief, /Applio only summarizes what you provide/);
  assert.doesNotMatch(brief, /AI-generated from/);
});

test('anonymous: account requirement is disclosed before input and no AI call is made', { skip }, async t => {
  const { page, calls } = await open(t, { storage: {} });
  await page.goto(BASE + '/interview'); await page.waitForTimeout(600);
  assert.equal(await page.isVisible('#ip-anon-note'), true);
  assert.match(await page.textContent('#ip-anon-note'), /Free and unlimited\. Generating questions needs a free Applio account/);
  await page.fill('#role', 'QA Analyst');
  await page.click('#gen-btn'); await page.waitForTimeout(300);
  assert.equal(calls.filter(c => c.path.startsWith('/ai/')).length, 0);
});

for (const [pagePath, genSel, fill] of [
  ['/cover-letter', '#cl-gen', async p => { await p.fill('#cl-company', 'Example Co'); await p.fill('#cl-role', 'QA Analyst'); }],
  ['/letters', '#cl-gen', async p => { await p.fill('#cl-details', 'Thank them for the interview on Tuesday.'); }],
]) {
  for (const [tpl, design, hint] of [['harvard', 'harvard', /Matches your resume template/], ['faang', 'jake', /Closest letter design/]]) {
    test(`${pagePath}: resume template ${tpl} -> letter design ${design}, previewed in the same look`, { skip }, async t => {
      const { page } = await open(t, { storage: SIGNED_IN(tpl) });
      await page.goto(BASE + pagePath); await page.waitForTimeout(800);
      await fill(page);
      await page.click(genSel);
      await page.waitForSelector('#cl-paper');
      assert.equal(await page.inputValue('.lt-design-select'), design);
      assert.match(await page.textContent('.lt-design-hint'), hint);
      assert.match(await page.textContent('#cl-download'), /Download \.txt/);
      await page.click('.lt-preview-btn');
      await page.waitForSelector('#lt-preview-dialog[open]');
      const frame = page.frameLocator('#lt-preview-dialog iframe');
      await frame.locator('.lt-name').waitFor();
      assert.equal(await frame.locator('body').getAttribute('data-letter-design'), design);
      assert.equal((await frame.locator('.lt-name').textContent()).trim(), 'Pat Doe (synthetic)');
      assert.match(await frame.locator('.lt-body').textContent(), /Dear Hiring Manager/);
      if (pagePath === '/cover-letter' && process.env.SHOT_DIR) await page.screenshot({ path: join(process.env.SHOT_DIR, `letter-preview-${design}-desktop.png`) });
      await page.click('.lt-dlg-close');
      // Edits in the paper flow into the designed letter.
      await page.click('#cl-paper'); await page.keyboard.press('End'); await page.keyboard.type(' EDITED');
      await page.click('.lt-preview-btn');
      await frame.locator('.lt-body').waitFor();
      assert.match(await frame.locator('.lt-body').textContent(), /EDITED/);
    });
  }
}

test('mobile: letter design controls and preview fit a 375px screen', { skip }, async t => {
  const { page } = await open(t, { viewport: { width: 375, height: 812 }, storage: SIGNED_IN('modern') });
  await page.goto(BASE + '/cover-letter'); await page.waitForTimeout(800);
  await page.fill('#cl-company', 'Example Co');
  await page.click('#cl-gen'); await page.waitForSelector('#cl-paper');
  assert.equal(await page.inputValue('.lt-design-select'), 'modern');
  assert.ok(await noHScroll(page), 'no horizontal scroll with design controls');
  await page.click('.lt-preview-btn'); await page.waitForSelector('#lt-preview-dialog[open]');
  const box = await page.locator('#lt-preview-dialog').boundingBox();
  assert.ok(box.width <= 375, 'dialog fits the viewport: ' + box.width);
  if (process.env.SHOT_DIR) await page.screenshot({ path: join(process.env.SHOT_DIR, 'letter-preview-modern-mobile.png') });
});

test('every letter design prints to exactly one Letter page with a real top margin', { skip }, async t => {
  const { page } = await open(t, { storage: {} });
  await page.goto(BASE + '/cover-letter'); await page.waitForTimeout(500);
  const ids = await page.evaluate(() => Object.keys(LetterDesigns.DESIGNS));
  assert.equal(ids.length, 10);
  const longLetter = LETTER.replace('I would bring', 'I test product workflows and document defects. '.repeat(30) + '\n\nI would bring');
  for (const id of ids) {
    const html = await page.evaluate(([d, txt, r]) => LetterDesigns.renderLetterDoc(d, JSON.parse(r), txt, '#0f766e', { date: 'December 31, 2026' }), [id, longLetter, RESUME(id)]);
    const p2 = await page.context().newPage();
    await p2.setContent(html);
    const m = await p2.evaluate(() => ({ h: document.body.scrollHeight, top: document.querySelector('.lt-name').getBoundingClientRect().top, name: document.querySelector('.lt-name').textContent }));
    assert.ok(m.h <= 1056, `${id}: fits one Letter page (${m.h}px)`);
    assert.equal(m.name, 'Pat Doe (synthetic)');
    if (id !== 'modern' && id !== 'creative') assert.ok(m.top >= 40, `${id}: name starts ${m.top}px from the top edge`);
    const pdf = await p2.pdf({ format: 'Letter', printBackground: true, margin: { top: '0', right: '0', bottom: '0', left: '0' } });
    const pages = (pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
    assert.equal(pages, 1, `${id}: ${pages} PDF pages`);
    if (process.env.SHOT_DIR) { await p2.setViewportSize({ width: 816, height: 1056 }); await p2.screenshot({ path: join(process.env.SHOT_DIR, `letter-design-${id}.png`) }); }
    await p2.close();
  }
});

test('letter designs reuse the resume font stacks and map every resume template', () => {
  const tplCtx = vm.createContext({ window: {} });
  vm.runInContext(readFileSync(join(ROOT, 'js/templates.js'), 'utf8') + '\n;this.__F = FONT_STACKS; this.__IDS = TEMPLATE_DEFS.map(t => t.id);', tplCtx);
  const ltCtx = vm.createContext({});
  vm.runInContext(readFileSync(join(ROOT, 'js/letter-designs.js'), 'utf8'), ltCtx);
  const L = ltCtx.LetterDesigns;
  assert.deepEqual({ ...L.FONT_STACKS }, { ...tplCtx.__F }, 'FONT_STACKS in sync with js/templates.js');
  for (const id of tplCtx.__IDS) {
    const m = L.designFor(id);
    assert.ok(L.DESIGNS[m.id], id + ' maps to a real letter design');
    assert.equal(m.exact, id in L.DESIGNS, id + ' exact flag');
  }
  // A user-chosen font from Customize carries into the letter.
  const html = L.renderLetterDoc('harvard', { personal: { fullName: 'A <b>' }, customize: { font: 'Garamond' } }, 'Hi <script>', null, {});
  assert.match(html, /font-family:'EB Garamond', Garamond/);
  assert.match(html, /A &lt;b&gt;/);
  assert.match(html, /Hi &lt;script&gt;/);
  assert.doesNotMatch(html, /<script>/);
});
