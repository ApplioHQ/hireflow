#!/usr/bin/env node
/*
 * Keeps sitemap lastmod values tied to each public HTML page's most recent Git
 * change. Covers sitemap.xml and, when it is a sitemap index, every child
 * sitemap it lists; each index entry gets the newest lastmod of its child.
 * Use after a content release, before submitting the sitemap to search
 * engines. It never invents a current date for an unchanged page.
 *
 *   node scripts/refresh-sitemap-lastmod.js                  dirty files count as changed today
 *   node scripts/refresh-sitemap-lastmod.js --committed-only last commit date only (run after committing)
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const COMMITTED_ONLY = process.argv.includes('--committed-only');

function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
}

function sourceFor(url) {
  const route = new URL(url).pathname.replace(/^\/+|\/+$/g, '');
  const candidates = route
    ? [route + '.html', path.join(route, 'index.html')]
    : ['index.html'];
  return candidates.find((file) => fs.existsSync(path.join(ROOT, file))) || null;
}

// One pass over history: newest commit date per path.
const committed = new Map();
{
  let date = '';
  for (const line of git(['log', '--format=%x00%cs', '--name-only']).split('\n')) {
    if (line.startsWith('\0')) { date = line.slice(1); continue; }
    if (line && !committed.has(line)) committed.set(line, date);
  }
}

// Files edited but not yet committed are still the page's most recent change,
// so by default fall back to today for them.
const dirty = COMMITTED_ONLY ? new Set() : new Set(
  git(['status', '--porcelain']).split('\n').map((line) => line.slice(3).trim()).filter(Boolean)
);
const today = (() => {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
})();

function modifiedDate(file) {
  if (dirty.has(file)) return today;
  return committed.get(file) || '';
}

function setLastmod(block, date, closeTag) {
  if (/<lastmod>[^<]*<\/lastmod>/.test(block)) {
    return block.replace(/<lastmod>[^<]*<\/lastmod>/, '<lastmod>' + date + '</lastmod>');
  }
  if (/<changefreq>/.test(block)) {
    return block.replace(/(\s*)<changefreq>/, '$1<lastmod>' + date + '</lastmod>$1<changefreq>');
  }
  return block.replace(closeTag, '    <lastmod>' + date + '</lastmod>\n  ' + closeTag);
}

// Returns the newest lastmod in the file after refreshing it.
function refreshUrlset(file) {
  const full = path.join(ROOT, file);
  const xml = fs.readFileSync(full, 'utf8');
  let changed = 0, unmapped = 0, total = 0, newest = '';
  const out = xml.replace(/<url>([\s\S]*?)<\/url>/g, (block) => {
    const match = block.match(/<loc>([^<]+)<\/loc>/);
    if (!match) return block;
    total++;
    const src = sourceFor(match[1]);
    const date = src ? modifiedDate(src) : '';
    let next = block;
    if (date) next = setLastmod(block, date, '</url>');
    else unmapped++;
    const kept = (next.match(/<lastmod>([^<]+)<\/lastmod>/) || [])[1] || '';
    if (kept > newest) newest = kept;
    if (next !== block) changed++;
    return next;
  });
  if (out !== xml) fs.writeFileSync(full, out);
  console.log(file + ': ' + total + ' URLs, ' + changed + ' lastmod updated, ' + unmapped + ' unmapped.');
  return newest;
}

const indexXml = fs.readFileSync(path.join(ROOT, 'sitemap.xml'), 'utf8');
if (/<sitemapindex/.test(indexXml)) {
  let changed = 0;
  const out = indexXml.replace(/<sitemap>([\s\S]*?)<\/sitemap>/g, (block) => {
    const match = block.match(/<loc>([^<]+)<\/loc>/);
    if (!match) return block;
    const child = new URL(match[1]).pathname.replace(/^\/+/, '');
    if (!fs.existsSync(path.join(ROOT, child))) { console.log(child + ': missing, skipped.'); return block; }
    const newest = refreshUrlset(child);
    if (!newest) return block;
    const next = setLastmod(block, newest, '</sitemap>');
    if (next !== block) changed++;
    return next;
  });
  if (out !== indexXml) fs.writeFileSync(path.join(ROOT, 'sitemap.xml'), out);
  console.log('sitemap.xml (index): ' + changed + ' child lastmod updated.');
} else {
  refreshUrlset('sitemap.xml');
}
