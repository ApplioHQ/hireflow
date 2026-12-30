// node --test tests/pages-artifact.test.mjs
// Builds the Pages artifact into a temp dir and checks that only dev
// dot-paths are dropped: everything else is present and byte-identical.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync, readdirSync, rmSync, lstatSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSite, isPublished } from '../scripts/build-pages-site.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = mkdtempSync(join(tmpdir(), 'applio-pages-'));
const result = buildSite(ROOT, OUT);
process.on('exit', () => rmSync(OUT, { recursive: true, force: true }));
const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter(Boolean);

test('isPublished: dev dot-paths out, .well-known in', () => {
  for (const p of ['.claude/launch.json', '.agents/x/SKILL.md', '.gitignore', '.nojekyll', 'mcp/.gitignore', 'a/.b/c.html', '.well-known/.hidden'])
    assert.equal(isPublished(p), false, p);
});

test('isPublished: worker source, tests, scripts, tooling and repo docs stay out', () => {
  for (const p of ['worker/worker.js', 'worker/wrangler.toml', 'tests/qa-regression.html', 'scripts/build-pages-site.mjs', 'brag-output/x.mp4', 'mcp/index.js', 'chrome-extension/manifest.json', 'mockups/admin.html', '_archive-root-worker/worker.js', 'CLAUDE.md', 'handoff.md', 'STRIPE_SETUP.md', 'README.md', 'package.json', 'package-lock.json', 'skills-lock.json', 'wrangler.jsonc', 'guides/notes.md'])
    assert.equal(isPublished(p), false, p);
  for (const p of ['robots.txt', 'llms.txt', 'manifest.json', 'sw.js', 'auth.js', 'admin.html', 'CNAME', 'js/worker-client.js', 'guides/scripts.html', 'salary/tests/index.html'])
    assert.equal(isPublished(p), true, p);
});

test('isPublished: pages and assets in', () => {
  for (const p of ['index.html', '.well-known/security.txt', 'guides/a.html', 'js/editor.js', 'a.b/c.html'])
    assert.equal(isPublished(p), true, p);
});

test('no .claude or .agents content in the artifact', () => {
  assert.ok(!existsSync(join(OUT, '.claude')) && !existsSync(join(OUT, '.agents')));
  assert.ok(result.excluded.some(f => f.startsWith('.claude/')), 'repo has tracked .claude files to exclude');
  assert.ok(result.excluded.some(f => f.startsWith('.agents/')), 'repo has tracked .agents files to exclude');
  const stray = result.included.filter(f => f.split('/').some((s, i) => s.startsWith('.') && !(i === 0 && s === '.well-known')));
  assert.deepEqual(stray, []);
});

test('.well-known is published intact', () => {
  const wk = tracked.filter(f => f.startsWith('.well-known/'));
  assert.ok(wk.length > 0);
  for (const f of wk) assert.ok(readFileSync(join(OUT, f)).equals(readFileSync(join(ROOT, f))), f);
});

test('every other tracked file is present and byte-identical', () => {
  assert.deepEqual(result.skipped, [], 'tracked files missing from the working tree');
  const expected = tracked.filter(isPublished);
  assert.equal(result.included.length, expected.length);
  for (const f of expected) {
    if (!lstatSync(join(ROOT, f)).isFile()) continue;
    assert.ok(readFileSync(join(OUT, f)).equals(readFileSync(join(ROOT, f))), f);
  }
  assert.equal(result.included.length + result.excluded.length, tracked.length);
});

test('every sitemap URL resolves to a file in the artifact', () => {
  const maps = readdirSync(ROOT).filter(f => /^sitemap.*\.xml$/.test(f));
  assert.ok(maps.length > 0);
  const missing = [];
  let n = 0;
  for (const m of maps) {
    for (const [, loc] of readFileSync(join(ROOT, m), 'utf8').matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)) {
      const p = decodeURIComponent(new URL(loc).pathname).replace(/^\//, '');
      if (/\.xml$/.test(p) && maps.includes(p)) continue;
      n++;
      const candidates = p === '' ? ['index.html'] : p.endsWith('/') ? [p + 'index.html'] : /\.[a-z0-9]+$/i.test(p) ? [p] : [p + '.html', p + '/index.html'];
      if (!candidates.some(c => existsSync(join(OUT, c)))) missing.push(loc);
    }
  }
  assert.ok(n > 50, 'parsed ' + n + ' URLs');
  assert.deepEqual(missing, []);
});

test('workflow publishes the filtered folder and keeps .well-known', () => {
  const wf = readFileSync(join(ROOT, '.github/workflows/pages.yml'), 'utf8');
  assert.match(wf, /node scripts\/build-pages-site\.mjs _site/);
  assert.match(wf, /actions\/upload-pages-artifact@v5/);
  assert.match(wf, /path:\s*_site/);
  // upload-pages-artifact v4+ excludes dotfiles unless this is set.
  assert.match(wf, /include-hidden-files:\s*true/);
});

test('build refuses a non-empty output directory', () => {
  assert.throws(() => buildSite(ROOT, OUT), /must be empty/);
});

test('worker source, dev notes and tests are not in the artifact', () => {
  for (const p of ['worker', 'tests', 'scripts', 'CLAUDE.md', 'handoff.md', 'STRIPE_SETUP.md', 'package.json'])
    assert.ok(!existsSync(join(OUT, p)), p);
});

test('every local script, stylesheet and image a published page loads is in the artifact', () => {
  const missing = new Set();
  for (const f of result.included.filter(f => f.endsWith('.html'))) {
    const html = readFileSync(join(OUT, f), 'utf8');
    for (const m of html.matchAll(/(?:src|href)="(\/[^"?#]+\.(?:js|css|png|jpe?g|svg|webp|ico|json|woff2?|mp4|webm))(?:[?#][^"]*)?"/gi))
      if (!existsSync(join(OUT, decodeURIComponent(m[1].slice(1))))) missing.add(f + ' -> ' + m[1]);
  }
  assert.deepEqual([...missing], []);
});
