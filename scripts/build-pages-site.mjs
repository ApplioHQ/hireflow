#!/usr/bin/env node
// Stages the GitHub Pages site: every git-tracked file, byte for byte, except
// dev dot-paths (.claude/, .agents/, .gitignore, nested .gitignore files...),
// dev folders (worker source, tests, scripts, tooling) and repo docs/config.
// .well-known/ is kept: browsers, crawlers and agents fetch it.
// Usage: node scripts/build-pages-site.mjs <empty-output-dir>
import { execFileSync } from 'node:child_process';
import { mkdirSync, copyFileSync, lstatSync, existsSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEV_DIRS = new Set(['worker', 'tests', 'scripts', 'brag-output', 'mcp', 'chrome-extension', 'mockups', '_archive-root-worker', 'graphify-out', 'node_modules']);
const DEV_ROOT_FILES = new Set(['package.json', 'package-lock.json', 'skills-lock.json', 'wrangler.jsonc']);

export function isPublished(path) {
  const segs = path.split('/');
  if (segs[0] === '.well-known') return segs.slice(1).every(s => !s.startsWith('.'));
  if (!segs.every(s => !s.startsWith('.'))) return false;
  if (segs.length > 1 && DEV_DIRS.has(segs[0])) return false;
  if (segs.length === 1 && DEV_ROOT_FILES.has(path)) return false;
  return !/\.md$/i.test(path);
}

export function buildSite(root, out) {
  if (existsSync(out) && readdirSync(out).length) throw new Error('output directory must be empty: ' + out);
  const files = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
  const included = [], excluded = [], skipped = [];
  for (const f of files) {
    if (!isPublished(f)) { excluded.push(f); continue; }
    const src = join(root, f);
    let st;
    try { st = lstatSync(src); } catch { skipped.push(f + ' (deleted in working tree)'); continue; }
    if (!st.isFile()) { skipped.push(f + ' (not a regular file)'); continue; }
    const dst = join(out, f);
    mkdirSync(dirname(dst), { recursive: true });
    copyFileSync(src, dst);
    included.push(f);
  }
  return { included, excluded, skipped };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = process.argv[2];
  if (!out) { console.error('usage: node scripts/build-pages-site.mjs <empty-output-dir>'); process.exit(2); }
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const { included, excluded, skipped } = buildSite(root, resolve(out));
  const byTop = {};
  for (const f of excluded) { const t = f.split('/')[0]; byTop[t] = (byTop[t] || 0) + 1; }
  console.log(`published ${included.length} files to ${out}`);
  console.log('excluded dev paths: ' + Object.entries(byTop).map(([k, v]) => `${k} (${v})`).join(', '));
  if (skipped.length) { console.error('skipped:\n  ' + skipped.join('\n  ')); process.exit(1); }
}
