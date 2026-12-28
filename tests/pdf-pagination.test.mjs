// Real-PDF regression test for resume pagination. Prints resume-pdf.html (the
// server PDF page) and tests/fx-print.html (mirror of the browser-print path)
// with synthetic resumes through a local Chromium, then reads text positions out
// of the PDF content streams.
// Run: node --test tests/pdf-pagination.test.mjs
// Needs a local Chromium: PDF_CHROMIUM=/path/to/chrome-headless-shell, or a
// Playwright headless shell under ~/Library/Caches/ms-playwright. Skips (never
// passes silently) when none is available.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function findChromium() {
  if (process.env.PDF_CHROMIUM && existsSync(process.env.PDF_CHROMIUM)) return process.env.PDF_CHROMIUM;
  const base = join(homedir(), 'Library/Caches/ms-playwright');
  if (!existsSync(base)) return null;
  for (const d of readdirSync(base).filter(n => n.startsWith('chromium_headless_shell-')).sort().reverse()) {
    for (const sub of ['chrome-headless-shell-mac-arm64', 'chrome-headless-shell-mac-x64']) {
      const p = join(base, d, sub, 'chrome-headless-shell');
      if (existsSync(p)) return p;
    }
  }
  return null;
}

// --- minimal PDF reader: per page, distance (pt) from the top edge of each text show
function mul(a, b) { return [a[0]*b[0]+a[1]*b[2], a[0]*b[1]+a[1]*b[3], a[2]*b[0]+a[3]*b[2], a[2]*b[1]+a[3]*b[3], a[4]*b[0]+a[5]*b[2]+b[4], a[4]*b[1]+a[5]*b[3]+b[5]]; }
function textTops(txt, h) {
  const out = []; let ctm = [1,0,0,1,0,0]; const stack = []; let tm = null, tlm = null, nums = [], lead = 0;
  const toks = txt.replace(/\((?:\\.|[^\\)])*\)/g, ' S ').replace(/<[0-9a-fA-F\s]*>/g, ' S ').replace(/\[[^\]]*\]/g, ' S ').split(/\s+/);
  for (const t of toks) {
    if (!t) continue;
    if (/^[-+]?\d*\.?\d+$/.test(t)) { nums.push(+t); continue; }
    if (t === 'q') stack.push(ctm);
    else if (t === 'Q') ctm = stack.pop() || [1,0,0,1,0,0];
    else if (t === 'cm' && nums.length >= 6) ctm = mul(nums.slice(-6), ctm);
    else if (t === 'BT') { tm = [1,0,0,1,0,0]; tlm = tm; }
    else if (t === 'Tm' && nums.length >= 6) { tm = nums.slice(-6); tlm = tm; }
    else if (t === 'TL') lead = nums[nums.length - 1] || 0;
    else if ((t === 'Td' || t === 'TD') && tlm && nums.length >= 2) { tlm = mul([1,0,0,1,nums[nums.length-2],nums[nums.length-1]], tlm); tm = tlm; }
    else if (t === 'T*' && tlm) { tlm = mul([1,0,0,1,0,-lead], tlm); tm = tlm; }
    else if ((t === 'Tj' || t === 'TJ') && tm) out.push(h - mul(tm, ctm)[5]);
    if (t !== 'S') nums = [];
  }
  return out;
}
function pdfPages(buf) {
  const s = buf.toString('latin1');
  const objs = new Map();
  for (const m of s.matchAll(/(\d+) 0 obj([\s\S]*?)endobj/g)) objs.set(+m[1], m[2]);
  const pages = [];
  for (const [, body] of objs) {
    if (!/\/Type\s*\/Page[^s]/.test(body)) continue;
    const mb = body.match(/\/MediaBox\s*\[([^\]]+)\]/);
    const h = mb ? +mb[1].trim().split(/\s+/)[3] : 792;
    const c = body.match(/\/Contents\s*(\[[^\]]*\]|\d+ 0 R)/);
    const ys = [];
    for (const r of c ? c[1].matchAll(/(\d+) 0 R/g) : []) {
      const o = objs.get(+r[1]); if (!o) continue;
      const raw = Buffer.from(o.slice(o.indexOf('stream') + 6, o.lastIndexOf('endstream')).replace(/^\r?\n/, ''), 'latin1');
      let txt; try { txt = inflateSync(raw).toString('latin1'); } catch { txt = raw.toString('latin1'); }
      ys.push(...textTops(txt, h));
    }
    pages.push({ top: ys.length ? Math.min(...ys) : null, lines: ys.length });
  }
  return pages;
}

function synth(template, { jobs = 7, bullets = 5, customize = {} } = {}) {
  return {
    template,
    personal: { fullName: 'Pat Fixture', email: 'pat@example.test', phone: '555-0100', location: 'Springfield', summary: 'Synthetic summary for layout testing only. '.repeat(3) },
    experience: Array.from({ length: jobs }, (_, i) => ({
      title: 'Synthetic Role ' + (i + 1), company: 'Example Co ' + (i + 1), location: 'Remote', startDate: '2018-01', endDate: '2019-12',
      description: Array.from({ length: bullets }, (_, j) => 'Synthetic accomplishment ' + (j + 1) + ' for role ' + (i + 1) + ' describing measurable work across teams and quarters with enough words to wrap a line.').join('\n'),
    })),
    education: [{ school: 'Example University', degree: 'BS', field: 'Testing', startDate: '2012', endDate: '2016' }],
    skills: { categories: [{ name: 'Skills', items: ['Testing', 'Automation', 'Analysis', 'Writing', 'Planning'] }] },
    projects: [], customize,
  };
}

const exe = findChromium();
const TEMPLATES = ['modern', 'professional', 'creative', 'harvard', 'sidebar', 'twocolumn'];
const SERVER = join(ROOT, 'resume-pdf.html'), MIRROR = join(ROOT, 'tests', 'fx-print.html');

test('PDF pagination (real Chromium PDFs)', { skip: exe ? false : 'no local Chromium; set PDF_CHROMIUM' }, async (t) => {
  const { chromium } = await import(pathToFileURL(join(ROOT, 'node_modules/playwright/index.mjs')).href);
  const browser = await chromium.launch({ executablePath: exe });
  async function print(file, resume) {
    const page = await browser.newPage();
    await page.addInitScript(r => { window.__APPLIO_RENDER_SOURCE__ = { resume: r }; }, resume);
    await page.goto(pathToFileURL(file).href);
    await page.waitForFunction(() => document.body.dataset.renderReady === '1', null, { timeout: 5000 });
    const buf = await page.pdf({ format: 'Letter', printBackground: true, margin: { top: '0', right: '0', bottom: '0', left: '0' } });
    await page.close();
    return pdfPages(buf);
  }
  try {
    for (const tpl of TEMPLATES) {
      await t.test(tpl + ': continuation pages keep a top margin (not flush to the edge)', async () => {
        const pages = await print(SERVER, synth(tpl));
        assert.ok(pages.length >= 2, 'expected a multi-page resume, got ' + pages.length);
        for (let i = 1; i < pages.length; i++) assert.ok(pages[i].top >= 24, `page ${i + 1} text starts ${pages[i].top?.toFixed(1)}pt from the top`);
      });
      await t.test(tpl + ': "Fit to one page" is honored by the server PDF', async () => {
        const pages = await print(SERVER, synth(tpl, { jobs: 3, bullets: 3, customize: { fitOnePage: true } }));
        assert.equal(pages.length, 1);
      });
      await t.test(tpl + ': fit that still overflows does not print page 2 flush', async () => {
        const pages = await print(SERVER, synth(tpl, { customize: { fitOnePage: true } }));
        for (let i = 1; i < pages.length; i++) assert.ok(pages[i].top >= 24, `page ${i + 1} at ${pages[i].top?.toFixed(1)}pt`);
      });
      await t.test(tpl + ': server PDF paginates like the browser-print path', async () => {
        for (const r of [synth(tpl), synth(tpl, { customize: { fitOnePage: true } }), synth(tpl, { customize: { margins: 'Narrow' } })]) {
          const a = await print(SERVER, r), b = await print(MIRROR, r);
          assert.equal(a.length, b.length, 'page count');
          a.forEach((p, i) => assert.ok(Math.abs(p.top - b[i].top) < 1 && p.lines === b[i].lines, `page ${i + 1}: server ${p.top}/${p.lines} vs print ${b[i].top}/${b[i].lines}`));
        }
      });
    }
    await t.test('saved margins reach the server PDF', async () => {
      const narrow = await print(SERVER, synth('harvard', { customize: { margins: 'Narrow' } }));
      const wide = await print(SERVER, synth('harvard', { customize: { margins: 'Wide' } }));
      assert.ok(wide[0].top > narrow[0].top + 5, `narrow ${narrow[0].top} vs wide ${wide[0].top}`);
    });
  } finally { await browser.close(); }
});
