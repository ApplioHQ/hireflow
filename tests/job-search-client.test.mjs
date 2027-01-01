// Pure helpers of js/job-search.js (dates, pay provenance, signals, overlap, tracker record).
// Run: node --test tests/job-search-client.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ctx = { console };
ctx.globalThis = ctx;
vm.createContext(ctx);
for (const f of ['js/ats-engine.js', 'js/jd-redflags.js', 'js/job-search.js']) vm.runInContext(readFileSync(join(ROOT, f), 'utf8'), ctx, { filename: f });
const J = ctx.ApplioJobSearch;
// Values from the vm realm: compare as plain JSON.
const plain = (v) => JSON.parse(JSON.stringify(v));
const DAY = 86400000;
const NOW = Date.parse('2026-12-30T12:00:00Z');

test('ageInfo: relative age, exact date for old listings, honest unknown', () => {
  assert.equal(J.ageInfo(new Date(NOW - 2 * 3600e3).toISOString(), NOW).text, 'Posted today');
  assert.equal(J.ageInfo(new Date(NOW - 1 * DAY).toISOString(), NOW).text, 'Posted 1 day ago');
  assert.equal(J.ageInfo(new Date(NOW - 9 * DAY).toISOString(), NOW).text, 'Posted 9 days ago');
  const old = J.ageInfo('2025-01-15T10:00:00Z', NOW);
  assert.equal(old.days, 714);
  assert.equal(old.text, 'Posted Jan 15, 2025 (714 days ago)');
  for (const v of ['', null, undefined, 'not a date']) {
    const u = J.ageInfo(v, NOW);
    assert.equal(u.unknown, true); assert.equal(u.text, 'Date unknown');
  }
});

test('formatPay: range with a hyphen, period suffix, and estimated pay never shown as listed', () => {
  const listed = J.formatPay({ salary_min: 68000, salary_max: 82000, currency: 'USD', salary_source: 'listed', source: 'adzuna' });
  assert.equal(listed.text, '$68,000 - $82,000');
  assert.equal(listed.estimated, false);
  assert.equal(listed.label, 'Listed pay');
  const est = J.formatPay({ salary_min: 74500, salary_max: 74500, currency: 'GBP', salary_source: 'estimated', source: 'adzuna' });
  assert.equal(est.text, '£74,500');
  assert.equal(est.estimated, true);
  assert.equal(est.label, 'Estimated by Adzuna');
  assert.match(est.detail, /not from the job ad/);
  assert.equal(J.formatPay({ salary_min: 50, salary_max: 60, currency: 'USD', salary_period: 'HOUR', salary_source: 'listed', source: 'jsearch' }).text, '$50 - $60/hr');
  assert.equal(J.formatPay({ currency: 'USD' }), null);
});

test('signals come only from returned data', () => {
  const texts = (j, o) => plain(J.signals(j, { now: NOW, ...o }).map(s => s.text));
  assert.deepEqual(texts({ title: 'A', company: 'B', created: new Date(NOW - DAY).toISOString(), description: 'Build dashboards for the finance team.' }), []);
  const old = J.signals({ title: 'A', company: 'B', created: '2025-01-15T10:00:00Z' }, { now: NOW });
  assert.equal(old[0].level, 'warn'); assert.match(old[0].text, /714 days ago, it may already be filled/);
  assert.deepEqual(texts({ title: 'A', company: '', created: '' }), ['The source did not give a posting date', 'No company name listed']);
  assert.ok(texts({ title: 'A', company: 'B', created: new Date(NOW).toISOString(), salary_source: 'estimated' }).includes('Pay is an estimate, not from the ad'));
  assert.ok(texts({ title: 'A', company: 'B', created: new Date(NOW).toISOString() }, { duplicate: true }).includes('Repeats another listing on this page'));
  assert.ok(texts({ title: 'A', company: 'B', created: new Date(NOW).toISOString(), description: 'Urgently hiring an analyst. Competitive salary offered to the right person.' })
    .includes('Snippet mentions: Urgently hiring'));
});

test('duplicateIndexes flags repeats after the first occurrence', () => {
  const d = J.duplicateIndexes([
    { title: 'Data Analyst', company: 'X', location: 'St. Louis, MO' },
    { title: 'Data  analyst', company: 'x', location: 'St Louis MO' },
    { title: 'Data Analyst', company: 'Y', location: 'St. Louis, MO' },
  ]);
  assert.deepEqual(plain(Object.keys(d)), ['1']);
});

test('keywordOverlap is local, rough and absent without enough text', () => {
  const resume = J.resumeToText({ summary: 'Analyst using SQL and Tableau', experience: [{ title: 'Analyst', company: 'Co', description: 'Built Tableau dashboards with SQL and Python' }], skills: { categories: [{ items: ['SQL', 'Python'] }] } });
  const ov = J.keywordOverlap(resume, 'Join our analytics team to build dashboards in SQL and Tableau, and automate reporting with Python.');
  assert.ok(ov.total >= 3);
  assert.ok(ov.matched.includes('sql') && ov.matched.includes('tableau') && ov.matched.includes('python'));
  assert.equal(J.keywordOverlap(resume, 'short'), null);
  assert.equal(J.keywordOverlap('', 'Join our analytics team to build dashboards in SQL and Tableau.'), null);
});

test('filterNotes explain non-provider filters and hidden listings', () => {
  assert.deepEqual(plain(J.filterNotes({ filters: { days: 'provider', sort: 'provider' } })), []);
  const n = J.filterNotes({ filters: { days: 'unsupported', distance: 'unsupported', salary_min: 'local', remote: 'local', sort: 'local' }, filtered_out: 2 });
  assert.equal(n.length, 6);
  assert.match(n[0], /last 30 days/);
  assert.match(n[1], /Distance: JSearch does not support it/);
  assert.match(n[5], /2 listings on this page were hidden/);
  assert.match(J.filterNotes({ filters: { remote: 'keyword' } })[0], /matches the word "remote"/);
  assert.match(J.filterNotes({ filters: { salary_min: 'provider' } })[0], /may count its own pay estimates/);
});

test('trackerRecord matches the tracker shape and keeps link, posting date and source', () => {
  const j = { title: 'Data Analyst', company: '', location: 'St. Louis, MO', url: 'https://example.test/1', created: '2026-12-28T09:00:00Z', description: 'Snippet text', source: 'adzuna' };
  const r = J.trackerRecord(j, 42, NOW);
  assert.equal(r.id, 42); assert.equal(r.addedAt, NOW); assert.equal(r.statusAt, NOW);
  assert.equal(r.status, 'Saved');
  assert.equal(r.company, 'Company not listed');
  assert.equal(r.url, 'https://example.test/1');
  assert.equal(r.postedAt, '2026-12-28T09:00:00.000Z');
  assert.equal(r.source, 'adzuna');
  assert.equal(r.jd, 'Snippet text');
  assert.match(r.notes, /^Link: https:\/\/example\.test\/1\nPosted Dec 28, 2026 \(found via Adzuna\)/);
  const u = J.trackerRecord({ title: 'X', company: 'Y', source: 'jsearch' }, 1, NOW);
  assert.equal(u.postedAt, ''); assert.match(u.notes, /Posting date unknown \(found via JSearch\)/);
  assert.equal(J.isSaved([r], j), true);
  assert.equal(J.isSaved([r], { ...j, url: 'https://example.test/2', title: 'Other' }), false);
});
