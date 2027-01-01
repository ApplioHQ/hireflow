// Job search filters, freshness and pay provenance. Driven through the real worker
// fetch() handler with an in-memory KV and a stubbed fetch; no request leaves the
// process and no real key is used.
// Run: node --test tests/worker-job-search-filters.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'applio-jobfilters-'));
const modPath = join(dir, 'worker.mjs');
writeFileSync(modPath, readFileSync(join(here, '..', 'worker', 'worker.js'), 'utf8'));
let isolates = 0;
const freshWorker = async () => (await import(pathToFileURL(modPath).href + '?isolate=' + (++isolates))).default;

function memKV(seed = {}) {
  const m = new Map(Object.entries(seed).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
  return {
    m,
    async get(k, type) { const v = m.has(k) ? m.get(k) : null; if (v == null) return null; return type === 'json' ? JSON.parse(v) : v; },
    async put(k, v) { m.set(k, typeof v === 'string' ? v : JSON.stringify(v)); },
    async delete(k) { m.delete(k); },
    async list({ prefix = '' } = {}) { return { keys: [...m.keys()].filter(k => k.startsWith(prefix)).sort().map(name => ({ name })), list_complete: true }; },
  };
}

const DAY = 86400000;
const iso = (daysAgo) => new Date(Date.now() - daysAgo * DAY).toISOString();

const ADZ = {
  count: 4,
  results: [
    { title: 'Fresh Analyst', company: { display_name: 'Example Ltd' }, location: { display_name: 'St. Louis, MO' }, description: 'Hybrid role.', redirect_url: 'https://adzuna.example.test/1', created: iso(2), salary_min: 60000, salary_max: 70000, salary_is_predicted: '0' },
    { title: 'Estimated Analyst', company: { display_name: 'Example Ltd' }, location: { display_name: 'St. Louis, MO' }, description: 'Remote friendly team.', redirect_url: 'https://adzuna.example.test/2', created: iso(5), salary_min: 55000, salary_max: 55000, salary_is_predicted: '1' },
    { title: 'Stale Analyst', company: { display_name: 'Old Co' }, location: { display_name: 'St. Louis, MO' }, description: 'On site.', redirect_url: 'https://adzuna.example.test/3', created: '2025-01-15T10:00:00Z' },
    { title: 'Undated Analyst', company: {}, location: { display_name: 'St. Louis, MO' }, description: 'No date given.', redirect_url: 'https://adzuna.example.test/4' },
  ],
};

const JS = { status: 'OK', data: { jobs: [
  { job_title: 'Remote Engineer', employer_name: 'A', job_is_remote: true, job_posted_at_datetime_utc: iso(1), job_min_salary: 50, job_max_salary: 60, job_salary_period: 'HOUR', job_apply_link: 'https://jobs.example.test/1', job_publisher: 'LinkedIn' },
  { job_title: 'Office Engineer', employer_name: 'B', job_is_remote: false, job_posted_at_datetime_utc: iso(10), job_min_salary: 90000, job_max_salary: 110000, job_salary_period: 'YEAR', job_apply_link: 'https://jobs.example.test/2' },
  { job_title: 'Unpaid Engineer', employer_name: 'C', job_is_remote: false, job_posted_at_datetime_utc: iso(20), job_apply_link: 'https://jobs.example.test/3' },
] } };

function stubFetch({ jsearch = () => ({ status: 200, body: JS }), adzuna = ADZ } = {}) {
  const real = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, opts = {}) => {
    const u = String(input && input.url ? input.url : input);
    calls.push({ url: u, opts });
    if (u.includes('jsearch.p.rapidapi.com')) { const r = jsearch(u); return new Response(JSON.stringify(r.body || {}), { status: r.status, headers: r.headers || {} }); }
    if (u.includes('api.adzuna.com') && u.includes('/search/')) return new Response(JSON.stringify(adzuna), { status: 200 });
    return new Response('{}', { status: 500 });
  };
  return {
    calls,
    js: () => calls.filter(c => c.url.includes('jsearch.p.rapidapi.com')),
    az: () => calls.filter(c => c.url.includes('api.adzuna.com')).map(c => new URL(c.url)),
    restore: () => { globalThis.fetch = real; },
  };
}

const env = async ({ jsearch = false, seed = {} } = {}) => ({
  __worker: await freshWorker(), JWT_SECRET: 'test-secret-not-real', ALLOWED_ORIGIN: '*', HIREFLOW_KV: memKV(seed),
  ADZUNA_APP_ID: 'test-id', ADZUNA_APP_KEY: 'test-key', ...(jsearch ? { JSEARCH_KEY: 'test-jsearch-key-not-real' } : {}),
});
async function search(e, qs) {
  const res = await e.__worker.fetch(new Request('https://api.example.test/job-search?' + qs), e);
  return { status: res.status, body: await res.json() };
}

test('Adzuna default: last 30 days via max_days_old, relevance sort, no distance', async (t) => {
  const f = stubFetch(); t.after(f.restore);
  const r = await search(await env(), 'q=analyst&location=St+Louis');
  assert.equal(r.status, 200);
  const u = f.az()[0];
  assert.equal(u.searchParams.get('max_days_old'), '30');
  assert.equal(u.searchParams.get('sort_by'), 'relevance');
  assert.equal(u.searchParams.get('distance'), null);
  assert.equal(u.searchParams.get('salary_min'), null);
  assert.equal(u.searchParams.get('content-type'), 'application/json', 'documented content-type param kept');
  assert.equal(r.body.filters.days, 'provider');
});

test('Adzuna: a year-old listing the provider still returns is dropped; undated listings stay', async (t) => {
  const f = stubFetch(); t.after(f.restore);
  const r = await search(await env(), 'q=analyst&location=St+Louis');
  const titles = r.body.results.map(j => j.title);
  assert.ok(!titles.includes('Stale Analyst'), 'Jan 2025 listing removed');
  assert.ok(titles.includes('Undated Analyst'));
  assert.equal(r.body.filtered_out, 1);
});

test('Adzuna "any time" sends no max_days_old and keeps old listings', async (t) => {
  const f = stubFetch(); t.after(f.restore);
  const r = await search(await env(), 'q=analyst&location=St+Louis&days=any');
  assert.equal(f.az()[0].searchParams.get('max_days_old'), null);
  assert.ok(r.body.results.some(j => j.title === 'Stale Analyst'));
});

test('Adzuna: days, distance, salary_min and sort go to the provider', async (t) => {
  const f = stubFetch(); t.after(f.restore);
  const r = await search(await env(), 'q=analyst&location=St+Louis&days=7&distance=40&salary_min=50000&sort=date');
  const u = f.az()[0];
  assert.equal(u.searchParams.get('max_days_old'), '7');
  assert.equal(u.searchParams.get('distance'), '40');
  assert.equal(u.searchParams.get('salary_min'), '50000');
  assert.equal(u.searchParams.get('sort_by'), 'date');
  assert.deepEqual(r.body.filters, { days: 'provider', distance: 'provider', salary_min: 'provider', sort: 'provider' });
});

test('Adzuna: distance needs a location; invalid days fall back to 30', async (t) => {
  const f = stubFetch(); t.after(f.restore);
  await search(await env(), 'q=analyst&distance=40&days=12');
  const u = f.az()[0];
  assert.equal(u.searchParams.get('distance'), null);
  assert.equal(u.searchParams.get('max_days_old'), '30');
});

test('Adzuna pay provenance: salary_is_predicted "1" is estimated, otherwise listed; no pay is null', async (t) => {
  const f = stubFetch(); t.after(f.restore);
  const r = await search(await env(), 'q=analyst&days=any');
  const by = Object.fromEntries(r.body.results.map(j => [j.title, j]));
  assert.equal(by['Fresh Analyst'].salary_source, 'listed');
  assert.equal(by['Estimated Analyst'].salary_source, 'estimated');
  assert.equal(by['Stale Analyst'].salary_source, null);
  assert.equal(by['Fresh Analyst'].source, 'adzuna');
  assert.equal(by['Fresh Analyst'].created, ADZ.results[0].created);
  assert.equal(by['Fresh Analyst'].remote, null, 'Adzuna has no structured remote signal');
});

test('Adzuna remote filter is a keyword match and is labeled as such', async (t) => {
  const f = stubFetch(); t.after(f.restore);
  const r = await search(await env(), 'q=analyst&remote=1');
  assert.equal(r.body.filters.remote, 'keyword');
  assert.deepEqual(r.body.results.map(j => j.title), ['Estimated Analyst']);
});

test('JSearch: every filter combination reuses the one cacheable JSearch URL', async (t) => {
  const f = stubFetch(); t.after(f.restore);
  const e = await env({ jsearch: true });
  for (const qs of ['', '&days=1', '&days=7', '&days=any', '&distance=40', '&salary_min=100000', '&remote=1', '&sort=date']) {
    const r = await search(e, 'q=engineer&location=Austin' + qs);
    assert.equal(r.body.source, 'jsearch', qs);
  }
  const urls = new Set(f.js().map(c => c.url));
  assert.equal(urls.size, 1, 'filters never change the JSearch request: ' + [...urls].join(' | '));
  const u = new URL([...urls][0]);
  assert.equal(u.searchParams.get('num_pages'), '1');
  assert.equal(u.searchParams.get('date_posted'), 'month');
  assert.ok(f.js()[0].opts.cf && f.js()[0].opts.cf.cacheEverything, 'JSearch response stays edge-cached');
  assert.equal(f.az().length, 0);
});

test('JSearch local filters: days, remote, annualized pay; distance and "any time" reported unsupported', async (t) => {
  const f = stubFetch(); t.after(f.restore);
  const e = await env({ jsearch: true });
  let r = await search(e, 'q=engineer&days=7');
  assert.deepEqual(r.body.results.map(j => j.title), ['Remote Engineer']);
  assert.equal(r.body.filters.days, 'local');

  r = await search(e, 'q=engineer&remote=1');
  assert.deepEqual(r.body.results.map(j => j.title), ['Remote Engineer']);
  assert.equal(r.body.filters.remote, 'local');

  r = await search(e, 'q=engineer&salary_min=100000');
  assert.deepEqual(r.body.results.map(j => j.title), ['Remote Engineer', 'Office Engineer'], '$60/hr counts as $124,800/yr; no-pay listing hidden');
  assert.equal(r.body.filters.salary_min, 'local');

  r = await search(e, 'q=engineer&location=Austin&distance=40&days=any');
  assert.equal(r.body.filters.distance, 'unsupported');
  assert.equal(r.body.filters.days, 'unsupported');
  assert.equal(r.body.results.length, 3);

  r = await search(e, 'q=engineer');
  assert.equal(r.body.filters.days, 'provider');
  const j = r.body.results[0];
  assert.equal(j.salary_period, 'HOUR');
  assert.equal(j.salary_source, 'listed');
  assert.equal(j.remote, true);
  assert.equal(j.source, 'jsearch');
  assert.equal(j.publisher, 'LinkedIn');
  assert.equal(r.body.results[2].salary_source, null);
});

test('JSearch "newest first" sorts the fetched page locally', async (t) => {
  const f = stubFetch({ jsearch: () => ({ status: 200, body: { data: { jobs: [...JS.data.jobs].reverse() } } }) }); t.after(f.restore);
  const r = await search(await env({ jsearch: true }), 'q=engineer&sort=date');
  assert.equal(r.body.filters.sort, 'local');
  assert.deepEqual(r.body.results.map(j => j.title), ['Remote Engineer', 'Office Engineer', 'Unpaid Engineer']);
});

test('JSearch in cooldown: filters go to the Adzuna fallback with no JSearch call', async (t) => {
  const f = stubFetch(); t.after(f.restore);
  const cd = { kind: 'quota', at: Date.now(), until: Date.now() + 86400000, status: 429 };
  const e = await env({ jsearch: true, seed: { 'jsearch:cooldown': cd } });
  const r = await search(e, 'q=analyst&location=St+Louis&days=3&distance=16');
  assert.equal(r.body.source, 'adzuna');
  assert.equal(f.js().length, 0);
  assert.equal(f.az()[0].searchParams.get('max_days_old'), '3');
  assert.equal(f.az()[0].searchParams.get('distance'), '16');
});
