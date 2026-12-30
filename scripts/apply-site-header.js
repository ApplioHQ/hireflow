#!/usr/bin/env node
/* Puts the shared public header (scripts/lib/site-header.js) on every public page:
   replaces the old marketing topbar or an existing site-header marker block, links
   css/site-nav.css and js/site-nav.js, gives <main> the skip-link target and points
   in-body sign-up CTAs at the guest editor. Idempotent.
   Run from repo root: node scripts/apply-site-header.js [--check] [files...] */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { siteHeader, activeFor, headAssets, bodyAssets, rewriteSignupLinks } = require('./lib/site-header.js');

const ROOT = process.cwd();
// Their in-body CTAs hand pasted content to onboarding, which only the signup flow runs.
const KEEP_SIGNUP_LINKS = new Set(['ats-checker.html', 'linkedin-to-resume.html']);

const MARKED = /<!-- site-header:start -->[\s\S]*?<!-- site-header:end -->/;
const TOPBAR = /<header class="app-topbar">(?:(?!<\/header>)[\s\S])*?class="topbar-nav"[\s\S]*?<\/header>/;

function transform(rel, html) {
  const block = siteHeader({ active: activeFor(rel), rel });
  let out;
  if (MARKED.test(html)) out = html.replace(MARKED, block);
  else if (TOPBAR.test(html)) out = html.replace(TOPBAR, block);
  else return null;
  if (!out.includes('/css/site-nav.css')) {
    out = out.replace(/(<link rel="stylesheet" href="\/?css\/styles\.css[^"]*">)/, `$1\n${headAssets()}`);
  } else out = out.replace(/<link rel="stylesheet" href="\/css\/site-nav\.css[^"]*">/, headAssets());
  if (!out.includes('/js/site-nav.js')) out = out.replace(/<\/body>/, `${bodyAssets()}\n</body>`);
  else out = out.replace(/<script src="\/js\/site-nav\.js[^"]*" defer><\/script>/, bodyAssets());
  if (!/<main\b[^>]*\bid=/.test(out)) out = out.replace(/<main\b/, '<main id="main-content"');
  if (!KEEP_SIGNUP_LINKS.has(rel)) out = rewriteSignupLinks(out);
  return out;
}

function listHtml() {
  const out = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '*.html'], { cwd: ROOT, encoding: 'utf8' });
  return out.split('\n').filter(f => f && !/^(node_modules|tests|graphify-out|_archive)/.test(f));
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const check = args.includes('--check');
  const files = args.filter(a => !a.startsWith('--'));
  let changed = 0, matched = 0;
  for (const rel of files.length ? files : listHtml()) {
    const fp = path.join(ROOT, rel);
    const html = fs.readFileSync(fp, 'utf8');
    const out = transform(rel, html);
    if (out === null) continue;
    matched++;
    if (out !== html) { changed++; if (!check) fs.writeFileSync(fp, out); else console.log('would change', rel); }
  }
  console.log(`${matched} public pages with the site header, ${changed} ${check ? 'out of date' : 'updated'}.`);
  if (check && changed) process.exit(1);
}

module.exports = { transform };
