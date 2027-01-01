// Job Tracker helpers: link parsing (js/job-capture.js), .ics reminders, and the shared
// follow-up rule (HFJobsSync.followUp in js/jobsync.js). Pure functions loaded in a vm
// sandbox; no network, no browser. Run: node --test tests/job-capture.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const store = new Map();
const ctx = vm.createContext({
  URL, TextEncoder, Date, Math, JSON, console,
  fetch: () => { throw new Error('no network in tests'); },
  localStorage: { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) },
});
ctx.window = ctx;
vm.runInContext(readFileSync(join(ROOT, 'js/job-capture.js'), 'utf8'), ctx);
vm.runInContext(readFileSync(join(ROOT, 'js/jobsync.js'), 'utf8'), ctx);
const { parseJobUrl, cleanUrl, guessFromText, buildIcs } = ctx.HFJobCapture;
const followUp = ctx.HFJobsSync.followUp;
const plain = o => JSON.parse(JSON.stringify(o));

test('cleanUrl keeps http(s) only, strips credentials, rejects junk', () => {
  assert.equal(cleanUrl('https://jobs.lever.co/acme/123'), 'https://jobs.lever.co/acme/123');
  assert.equal(cleanUrl('  http://example.test/x  '), 'http://example.test/x');
  assert.equal(cleanUrl('https://user:pw@example.test/job'), 'https://example.test/job');
  for (const bad of ['javascript:alert(1)', 'data:text/html,<b>x</b>', 'file:///etc/passwd', 'ftp://example.test', 'not a url', '', null, undefined, 'https://x.test/' + 'a'.repeat(2001)])
    assert.equal(cleanUrl(bad), '', String(bad).slice(0, 40));
});

test('parseJobUrl reads company/title only from known address patterns', () => {
  const cases = [
    ['https://boards.greenhouse.io/acmerobotics/jobs/4012345', 'Acmerobotics', '', 'Greenhouse'],
    ['https://job-boards.greenhouse.io/example-labs/jobs/77', 'Example Labs', '', 'Greenhouse'],
    ['https://jobs.lever.co/sample-health/0f1e2d3c-aaaa-bbbb', 'Sample Health', '', 'Lever'],
    ['https://jobs.ashbyhq.com/fixture/abc-123', 'Fixture', '', 'Ashby'],
    ['https://apply.workable.com/test-co/j/ABC123/', 'Test Co', '', 'Workable'],
    ['https://jobs.smartrecruiters.com/ExampleCorp/743999-senior-data-analyst', 'ExampleCorp', 'Senior Data Analyst', 'SmartRecruiters'],
    ['https://acme.wd5.myworkdayjobs.com/en-US/External/job/Austin-TX/Product-Designer_R-01234', 'Acme', 'Product Designer', 'Workday'],
    ['https://example.recruitee.com/o/frontend-engineer', 'Example', 'Frontend Engineer', 'Recruitee'],
    ['https://jobs.lever.co/acme/1?lever-source=x', 'Acme', '', 'Lever'],
    ['https://example.breezy.hr/p/a1b2c3d4-ux-researcher', 'Example', 'UX Researcher', 'Breezy'],
    ['https://www.linkedin.com/jobs/view/qa-engineer-at-example-labs-3900000001', 'Example Labs', 'QA Engineer', 'LinkedIn'],
    ['https://careers.example.com/jobs/123', 'Example', '', 'website'],
    ['https://example.co.uk/careers/role', 'Example', '', 'website'],
  ];
  for (const [url, company, title, source] of cases) {
    const p = plain(parseJobUrl(url));
    assert.deepEqual({ company: p.company, title: p.title, source: p.source }, { company, title, source }, url);
    assert.equal(p.url, cleanUrl(url));
  }
});

test('parseJobUrl never guesses from job boards that host many employers', () => {
  for (const url of ['https://www.indeed.com/viewjob?jk=abc', 'https://www.linkedin.com/jobs/view/3900000001', 'https://www.glassdoor.com/job-listing/x', 'https://www.ziprecruiter.com/c/x', 'https://myjobs.indeed.com/x', 'https://acme.icims.com/jobs/1/job'])
    assert.deepEqual(plain(parseJobUrl(url)), { url: cleanUrl(url), title: '', company: '', source: '' }, url);
  assert.deepEqual(plain(parseJobUrl('javascript:alert(1)')), { url: '', title: '', company: '', source: '' });
});

test('guessFromText uses a short first line and explicit company markers only', () => {
  assert.deepEqual(plain(guessFromText('Senior Product Designer\nAbout us: we build things.')), { title: 'Senior Product Designer', company: '' });
  assert.deepEqual(plain(guessFromText('Data Analyst at Sample Health\nResponsibilities...')), { title: 'Data Analyst', company: 'Sample Health' });
  assert.deepEqual(plain(guessFromText('Backend Engineer\nCompany: Example Labs\nWe are hiring.')), { title: 'Backend Engineer', company: 'Example Labs' });
  assert.deepEqual(plain(guessFromText('About the role\nYou will build accessible UI.')), { title: '', company: '' });
  assert.deepEqual(plain(guessFromText('We are a fast growing team looking for a person who loves shipping great software every day.')), { title: '', company: '' });
  assert.deepEqual(plain(guessFromText('')), { title: '', company: '' });
  assert.equal(guessFromText('Engineer - Platform').company, '', 'a dash is not read as "at Company"');
});

test('buildIcs makes a valid all-day reminder with escaping and folding', () => {
  const job = { id: 102, title: 'Product Designer, Senior; Remote', company: 'Acme\\Test', status: 'Applied', url: 'https://boards.greenhouse.io/acme/jobs/1',
    contacts: [{ name: 'Jordan Sample', role: 'Recruiter', email: 'jordan@example.test' }] };
  const ics = buildIcs(job, '2027-01-05', Date.UTC(2026, 11, 31, 12, 0, 0));
  assert.ok(ics.endsWith('\r\n'));
  assert.ok(!/[^\r]\n/.test(ics), 'every line ends with CRLF');
  const lines = ics.split('\r\n');
  lines.forEach(l => assert.ok(new TextEncoder().encode(l).length <= 75, 'folded to 75 octets: ' + l));
  const unfolded = ics.replace(/\r\n /g, '');
  for (const s of ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'DTSTART;VALUE=DATE:20270105', 'DTEND;VALUE=DATE:20270106', 'DTSTAMP:20261231T120000Z',
    'UID:applio-job-102-20270105@appliohq.com', 'SUMMARY:Follow up: Product Designer\\, Senior\\; Remote at Acme\\\\Test', 'URL:https://boards.greenhouse.io/acme/jobs/1',
    'Contact: Jordan Sample\\, Recruiter\\, jordan@example.test', 'BEGIN:VALARM', 'TRIGGER:PT9H', 'END:VEVENT', 'END:VCALENDAR'])
    assert.ok(unfolded.includes(s), 'contains ' + s);
  assert.equal((unfolded.match(/^DESCRIPTION:/gm) || []).length, 2);
  assert.ok(!unfolded.includes('\nDESCRIPTION:Follow up on your application for Product Designer, Senior'), 'commas are escaped');
});

test('buildIcs rolls month and year ends, rejects bad dates and unsafe links', () => {
  assert.match(buildIcs({ id: 1, title: 'T', company: 'C' }, '2026-12-31'), /DTEND;VALUE=DATE:20270101/);
  for (const bad of ['', '2026-02-30', '12/31/2026', 'tomorrow', null]) assert.equal(buildIcs({ id: 1 }, bad), '', String(bad));
  assert.ok(!buildIcs({ id: 1, title: 'T', url: 'javascript:alert(1)' }, '2027-01-02').includes('URL:'));
});

const DAY = 864e5;
const at = (y, m, d, h = 12) => new Date(y, m - 1, d, h).getTime();
test('followUp: records without followUpAt keep the original 7-quiet-days rule', () => {
  const now = at(2026, 12, 31);
  assert.deepEqual(plain(followUp({ status: 'Applied', statusAt: now - 12 * DAY }, now)), { kind: 'quiet', days: 12, due: true });
  assert.deepEqual(plain(followUp({ status: 'Interviewing', statusAt: now - 6 * DAY }, now)), { kind: 'quiet', days: 6, due: false });
  assert.deepEqual(plain(followUp({ status: 'Applied', addedAt: now - 8 * DAY }, now)), { kind: 'quiet', days: 8, due: true }, 'falls back to addedAt');
  for (const s of ['Saved', 'Offer', 'Rejected', undefined]) assert.equal(followUp({ status: s, statusAt: now - 30 * DAY }, now), null, String(s));
  assert.equal(followUp(null, now), null);
});

test('followUp: a user-set date wins, is due from that local day, never for Rejected', () => {
  const now = at(2026, 12, 31, 0);
  assert.deepEqual(plain(followUp({ status: 'Applied', statusAt: now - 30 * DAY, followUpAt: '2027-01-03' }, now)), { kind: 'date', date: '2027-01-03', days: -3, due: false }, 'future date suppresses the quiet nudge');
  assert.deepEqual(plain(followUp({ status: 'Saved', followUpAt: '2026-12-31' }, at(2026, 12, 31, 23))), { kind: 'date', date: '2026-12-31', days: 0, due: true });
  assert.deepEqual(plain(followUp({ status: 'Offer', followUpAt: '2026-12-29' }, now)), { kind: 'date', date: '2026-12-29', days: 2, due: true });
  assert.equal(followUp({ status: 'Rejected', followUpAt: '2026-12-29' }, now).due, false);
  assert.equal(followUp({ status: 'Applied', statusAt: now, followUpAt: 'garbage' }, now).kind, 'quiet', 'malformed date ignored');
});

// ---- HFJobsSync.pull: jobs saved without a hf_jobs_ts stamp must never be lost ----
function syncEnv(local, ts, cloud, { ok = true } = {}) {
  const st = new Map([['hf_token', 'synthetic'], ['hf_jobs', JSON.stringify(local)]]);
  if (ts) st.set('hf_jobs_ts', String(ts));
  const posts = [];
  const c = vm.createContext({ URL, Date, Math, JSON, console, Promise,
    localStorage: { getItem: k => (st.has(k) ? st.get(k) : null), setItem: (k, v) => st.set(k, String(v)), removeItem: k => st.delete(k) },
    fetch: async (url, opts = {}) => {
      if (opts.method === 'POST') { posts.push(JSON.parse(opts.body)); return { ok: true, json: async () => ({ ok: true }) }; }
      return { ok, json: async () => cloud };
    } });
  c.window = c; c.HIREFLOW_CONFIG = { API_URL: 'https://api.example.test' };
  vm.runInContext(readFileSync(join(ROOT, 'js/jobsync.js'), 'utf8'), c);
  const pull = () => new Promise(r => c.HFJobsSync.pull(r));
  return { pull, posts, jobs: () => JSON.parse(st.get('hf_jobs')), ts: () => st.get('hf_jobs_ts') };
}
const L1 = { id: 11, title: 'Local only' }, C1 = { id: 21, title: 'Cloud' };

test('pull: unstamped local jobs upload when the cloud is empty', async () => {
  const e = syncEnv([L1], 0, { jobs: null, updatedAt: 0 });
  assert.equal(await e.pull(), false);
  await new Promise(r => setTimeout(r, 0));
  assert.equal(e.posts.length, 1); assert.deepEqual(e.posts[0].jobs, [L1]);
});

test('pull: unstamped local jobs merge into an adopted cloud list by id', async () => {
  const e = syncEnv([L1, { ...C1, title: 'stale local copy' }], 0, { jobs: [C1], updatedAt: 500 });
  assert.equal(await e.pull(), true);
  assert.deepEqual(plain(e.jobs()), [L1, C1], 'cloud copy wins for shared ids, local-only jobs kept');
  assert.equal(e.ts() !== undefined, true);
  await new Promise(r => setTimeout(r, 0));
  assert.equal(e.posts.length, 1); assert.deepEqual(e.posts[0].jobs, [L1, C1]);
});

test('pull: unchanged behaviour for stamped data and failed requests', async () => {
  let e = syncEnv([L1], 100, { jobs: [C1], updatedAt: 500 });
  assert.equal(await e.pull(), true);
  assert.deepEqual(plain(e.jobs()), [C1], 'stamped older local list is replaced by the newer cloud list, as before');
  assert.equal(e.posts.length, 0);
  e = syncEnv([L1], 0, null, { ok: false });
  assert.equal(await e.pull(), false);
  assert.equal(e.posts.length, 0, 'a failed GET never triggers an upload of unstamped data');
  e = syncEnv([], 0, { jobs: null, updatedAt: 0 });
  await e.pull(); assert.equal(e.posts.length, 0, 'nothing to upload');
});
