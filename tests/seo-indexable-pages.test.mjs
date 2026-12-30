// Guards the indexable example/template sections against accidental noindex,
// wrong canonicals, robots.txt blocks, and sitemap drift.
// Run: node --test tests/seo-indexable-pages.test.mjs
// Optional read-only production spot check: SEO_LIVE=1 node --test tests/seo-indexable-pages.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ORIGIN = 'https://appliohq.com';
const SECTIONS = ['resume-examples', 'resume-templates', 'cover-letter-examples', 'cover-letter-templates'];
const SITEMAPS = ['sitemap-examples.xml', 'sitemap-templates.xml'];

// Documented intentional exceptions. Key: "<section>/<file>.html".
// Each entry needs a reason; a stale entry (file gone) fails the test.
// Currently none: every page in these sections is meant to be indexed.
const INTENTIONAL_NOINDEX = {};
const CANONICAL_EXCEPTIONS = {}; // value: { canonical: 'https://...', reason: '...' }

export function robotsDirectives(html) {
  const out = [];
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = m[0];
    const name = (tag.match(/\bname\s*=\s*["']?([^"'\s>]+)/i) || [])[1];
    if (!name || !/^(robots|googlebot|googlebot-news|bingbot)$/i.test(name)) continue;
    out.push({ name: name.toLowerCase(), content: ((tag.match(/\bcontent\s*=\s*["']([^"']*)["']/i) || [])[1] || '').toLowerCase() });
  }
  return out;
}
export function hasNoindex(html) {
  return robotsDirectives(html).some(d => /(^|[\s,])(noindex|none)([\s,]|$)/.test(d.content));
}
export function canonicals(html) {
  const out = [];
  for (const m of html.matchAll(/<link\b[^>]*>/gi)) {
    if (!/\brel\s*=\s*["']?canonical\b/i.test(m[0])) continue;
    out.push((m[0].match(/\bhref\s*=\s*["']([^"']*)["']/i) || [])[1] || '');
  }
  return out;
}
export function expectedUrl(section, file) {
  const slug = file.replace(/\.html$/, '');
  return slug === 'index' ? `${ORIGIN}/${section}/` : `${ORIGIN}/${section}/${slug}`;
}
// robots.txt Disallow matching with Google's * and $ semantics.
export function robotsBlocks(robotsTxt, path) {
  const groups = []; let cur = null, lastWasAgent = false;
  for (const raw of robotsTxt.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim(); if (!line) continue;
    const [k, ...rest] = line.split(':'); const key = k.trim().toLowerCase(); const val = rest.join(':').trim();
    if (key === 'user-agent') { if (!lastWasAgent) { cur = { agents: [], rules: [] }; groups.push(cur); } cur.agents.push(val.toLowerCase()); lastWasAgent = true; continue; }
    lastWasAgent = false;
    if (cur && (key === 'allow' || key === 'disallow')) cur.rules.push({ type: key, pat: val });
  }
  const pick = groups.find(g => g.agents.includes('googlebot')) || groups.find(g => g.agents.includes('*'));
  if (!pick) return false;
  const toRe = (p) => new RegExp('^' + p.replace(/[.+?^{}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$|\$$/, '$'));
  let best = null;
  for (const r of pick.rules) {
    if (!r.pat) continue;
    if (toRe(r.pat).test(path) && (!best || r.pat.length > best.pat.length || (r.pat.length === best.pat.length && r.type === 'allow'))) best = r;
  }
  return !!best && best.type === 'disallow';
}

function pages() {
  const list = [];
  for (const s of SECTIONS) {
    const dir = join(ROOT, s); if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir).filter(f => f.endsWith('.html'))) list.push({ section: s, file: f, key: `${s}/${f}`, html: readFileSync(join(dir, f), 'utf8') });
  }
  return list;
}

test('detector self-check: catches known-bad markup', () => {
  assert.equal(hasNoindex('<meta name="robots" content="noindex, follow">'), true);
  assert.equal(hasNoindex('<meta content="NOINDEX" name="robots">'), true, 'attribute order');
  assert.equal(hasNoindex('<meta name="googlebot" content="none">'), true, 'googlebot none');
  assert.equal(hasNoindex('<meta name="robots" content="index, follow, max-image-preview:large">'), false);
  assert.equal(hasNoindex('<meta name="description" content="how to noindex a page">'), false, 'description text ignored');
  assert.deepEqual(canonicals('<link href="https://x.test/a" rel="canonical">'), ['https://x.test/a']);
  assert.equal(robotsBlocks('User-agent: *\nDisallow: /cover-letter$', '/cover-letter-examples/nurse'), false, '$ anchors');
  assert.equal(robotsBlocks('User-agent: *\nDisallow: /cover-letter', '/cover-letter-examples/nurse'), true, 'bare prefix blocks');
  assert.equal(robotsBlocks('User-agent: *\nDisallow: /resume-\nAllow: /resume-examples/', '/resume-examples/nurse'), false, 'longer allow wins');
});

test('exception lists are documented and not stale', () => {
  const keys = new Set(pages().map(p => p.key));
  for (const [k, v] of Object.entries(INTENTIONAL_NOINDEX)) { assert.ok(keys.has(k), 'stale noindex exception ' + k); assert.ok(v && String(v).length > 10, 'reason required for ' + k); }
  for (const [k, v] of Object.entries(CANONICAL_EXCEPTIONS)) { assert.ok(keys.has(k), 'stale canonical exception ' + k); assert.ok(v && v.canonical && v.reason, 'canonical+reason required for ' + k); }
});

test('every example/template page is indexable: no noindex meta', () => {
  const all = pages();
  assert.ok(all.length >= 200, 'expected the full set of pages, found ' + all.length);
  const bad = all.filter(p => !INTENTIONAL_NOINDEX[p.key] && hasNoindex(p.html)).map(p => p.key);
  assert.deepEqual(bad, [], 'unexpected noindex on: ' + bad.join(', '));
});

test('every example/template page has exactly one correct self-referencing canonical', () => {
  const problems = [];
  for (const p of pages()) {
    const c = canonicals(p.html);
    const want = CANONICAL_EXCEPTIONS[p.key] ? CANONICAL_EXCEPTIONS[p.key].canonical : expectedUrl(p.section, p.file);
    if (c.length !== 1) problems.push(`${p.key}: ${c.length} canonical tags`);
    else if (c[0] !== want) problems.push(`${p.key}: canonical ${c[0]} != ${want}`);
  }
  assert.deepEqual(problems, []);
});

test('robots.txt does not block any example/template page', () => {
  const robots = readFileSync(join(ROOT, 'robots.txt'), 'utf8');
  const blocked = pages().map(p => new URL(expectedUrl(p.section, p.file)).pathname).filter(path => robotsBlocks(robots, path));
  assert.deepEqual(blocked, []);
});

test('sitemaps list exactly the indexable example/template pages', () => {
  const locs = new Set(SITEMAPS.flatMap(s => [...readFileSync(join(ROOT, s), 'utf8').matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1].trim())));
  const want = new Set(pages().filter(p => !INTENTIONAL_NOINDEX[p.key]).map(p => expectedUrl(p.section, p.file)));
  const missing = [...want].filter(u => !locs.has(u));
  const orphan = [...locs].filter(u => SECTIONS.some(s => u.startsWith(`${ORIGIN}/${s}/`)) && !want.has(u));
  assert.deepEqual(missing, [], 'pages missing from sitemap');
  assert.deepEqual(orphan, [], 'sitemap URLs with no indexable page');
});

test('live spot check (opt-in, read-only GET)', { skip: process.env.SEO_LIVE !== '1' }, async () => {
  const sample = ['/resume-examples/high-school-student', '/resume-examples/registered-nurse', '/resume-examples/police-officer', '/resume-templates/wharton'];
  for (const path of sample) {
    const res = await fetch(ORIGIN + path, { redirect: 'manual', headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)' } });
    assert.equal(res.status, 200, path + ' status');
    assert.ok(!/noindex|none/i.test(res.headers.get('x-robots-tag') || ''), path + ' X-Robots-Tag');
    const html = await res.text();
    assert.equal(hasNoindex(html), false, path + ' meta robots');
    assert.deepEqual(canonicals(html), [ORIGIN + path], path + ' canonical');
  }
});
