// Behavior test for the worker's /ai/interview-kit path (company brief, STAR
// stories, drafted answers), driven through the real default fetch() handler
// with an in-memory KV and a stubbed Workers AI binding. No network, no real AI.
// Run: node --test tests/worker-interview-kit.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'applio-worker-kit-'));
const modPath = join(dir, 'worker.mjs');
writeFileSync(modPath, readFileSync(process.env.WORKER_PATH || join(here, '..', 'worker', 'worker.js'), 'utf8'));
const worker = (await import(pathToFileURL(modPath).href)).default;

const SECRET = 'test-secret-not-real';

function memKV(seed = {}) {
  const m = new Map(Object.entries(seed));
  return {
    m,
    async get(k, type) { const v = m.has(k) ? m.get(k) : null; if (v == null) return null; return type === 'json' ? JSON.parse(v) : v; },
    async put(k, v) { m.set(k, typeof v === 'string' ? v : JSON.stringify(v)); },
    async delete(k) { m.delete(k); },
    async list({ prefix = '' } = {}) { return { keys: [...m.keys()].filter(k => k.startsWith(prefix)).map(name => ({ name })), list_complete: true }; },
  };
}

async function sign(payload) {
  const enc = new TextEncoder();
  const b64 = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const body = b64(enc.encode(JSON.stringify(payload)));
  const key = await crypto.subtle.importKey('raw', enc.encode(SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return body + '.' + b64(await crypto.subtle.sign('HMAC', key, enc.encode(body)));
}

// The stubbed model "invents" numbers (40%, 12 engineers, $2M, founded 1998) that
// appear nowhere in the inputs, plus one number (250) that IS in the resume.
const MODEL_KIT = {
  brief: {
    summary: 'The team needs someone to own release quality. The company was founded in 1998 and has 5000 staff.',
    priorities: ['Own regression testing for 3 product lines', 'Write clear defect reports'],
    talkingPoints: ['Your QA Tester role maps to regression testing'],
    questionsToAsk: ['How do you measure release quality today?'],
  },
  stories: [{
    title: 'Catching regressions before release', sourceRole: 'QA Tester, Example Co',
    situation: 'Releases were shipping with regressions.', task: 'Test product workflows before each release.',
    action: 'I tested 250 workflows and coordinated with 12 engineers.', result: 'Defects dropped 40% and saved $2M.',
    usefulFor: 'Tell me about a time you improved quality',
  }],
  answers: [{ question: 'Tell me about a time you improved quality.', answer: 'At Example Co I tested 250 workflows, which cut escapes by 40%.' }],
};

function makeEnv() {
  const email = 'kit-fixture@example.test';
  const env = {
    JWT_SECRET: SECRET,
    ALLOWED_ORIGIN: '*',
    HIREFLOW_KV: memKV({ ['user:' + email]: JSON.stringify({ email, created: Date.now() }) }),
    aiCalls: 0,
    prompts: [],
    reply: MODEL_KIT,
    AI: { run: async (_m, opts) => {
      env.aiCalls++;
      env.prompts.push(opts.messages);
      return { response: typeof env.reply === 'string' ? env.reply : JSON.stringify(env.reply) };
    } },
  };
  return { env, email };
}

const RESUME = {
  personal: { fullName: 'Pat Doe', summary: 'QA tester.' },
  experience: [{ title: 'QA Tester', company: 'Example Co', description: 'Tested 250 product workflows and documented defects' }],
};

async function call(env, token, body, path = '/ai/interview-kit') {
  const headers = { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.9' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await worker.fetch(new Request('https://api.example.test' + path, { method: 'POST', headers, body: JSON.stringify(body) }), env);
  let json = null; try { json = await res.json(); } catch (_) {}
  return { status: res.status, body: json };
}

test('kit returns brief, stories and answers, and scrubs numbers not in the inputs', async () => {
  const { env, email } = makeEnv();
  const token = await sign({ email, exp: Math.floor(Date.now() / 1000) + 3600 });
  const r = await call(env, token, {
    role: 'QA Analyst', company: 'Example Co',
    jobDescription: 'We need a QA Analyst to own regression testing across 3 product lines and write clear defect reports.',
    resume: RESUME, questions: ['Tell me about a time you improved quality.'],
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const k = r.body;
  assert.deepEqual(k.sources, { jobDescription: true, companyNotes: false, resumeExperience: true });

  // Brief: "3 product lines" is in the JD and survives; invented company facts do not.
  assert.ok(k.brief, 'brief present when a JD is given');
  assert.match(k.brief.priorities[0], /3 product lines/);
  assert.doesNotMatch(k.brief.summary, /1998|5000/);
  assert.match(k.brief.summary, /\[metric\]/);

  // Stories: 250 is in the resume and survives; 12, 40% and $2M are invented.
  const s = k.stories[0];
  assert.match(s.action, /250 workflows/);
  assert.doesNotMatch(s.action, /12 engineers/);
  assert.doesNotMatch(s.result, /40%|\$2M/);
  assert.match(s.result, /\[metric\]/);
  assert.equal(s.sourceRole, 'QA Tester, Example Co');

  assert.equal(k.answers.length, 1);
  assert.match(k.answers[0].answer, /250 workflows/);
  assert.doesNotMatch(k.answers[0].answer, /40%/);

  // The prompt tells the model it has not researched the company.
  const sys = env.prompts[0][0].content;
  assert.match(sys, /You have not researched the company/);
  assert.match(sys, /\[metric\]/);
  assert.match(env.prompts[0][1].content, /Questions to draft answers for:\n1\. Tell me about a time you improved quality\./);
});

test('no job description or notes: brief is null even if the model returns one', async () => {
  const { env, email } = makeEnv();
  const token = await sign({ email, exp: Math.floor(Date.now() / 1000) + 3600 });
  const r = await call(env, token, { role: 'QA Analyst', resume: RESUME });
  assert.equal(r.status, 200);
  assert.equal(r.body.brief, null);
  assert.equal(r.body.sources.jobDescription, false);
  assert.match(env.prompts[0][0].content, /"brief": null/);
});

test('company notes alone enable the brief, and their numbers are allowed', async () => {
  const { env, email } = makeEnv();
  env.reply = { ...MODEL_KIT, brief: { ...MODEL_KIT.brief, summary: 'You noted the team has 5000 staff.' } };
  const token = await sign({ email, exp: Math.floor(Date.now() / 1000) + 3600 });
  const r = await call(env, token, { role: 'QA Analyst', companyNotes: 'Recruiter said the company has 5000 staff.', resume: RESUME });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.sources, { jobDescription: false, companyNotes: true, resumeExperience: true });
  assert.match(r.body.brief.summary, /5000 staff/);
});

test('resume with no experience or projects: stories are empty, never invented', async () => {
  const { env, email } = makeEnv();
  const token = await sign({ email, exp: Math.floor(Date.now() / 1000) + 3600 });
  const r = await call(env, token, { role: 'QA Analyst', jobDescription: 'Own testing.', resume: { personal: { fullName: 'Pat Doe' } } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.stories, []);
  assert.equal(r.body.sources.resumeExperience, false);
  assert.match(env.prompts[0][0].content, /return an empty array/);
});

test('unreadable model output is a 502, not a fabricated kit', async () => {
  const { env, email } = makeEnv();
  env.reply = 'Sorry, I cannot help with that.';
  const token = await sign({ email, exp: Math.floor(Date.now() / 1000) + 3600 });
  const r = await call(env, token, { role: 'QA Analyst', resume: RESUME });
  assert.equal(r.status, 502);
});

test('security: kit requires a valid account token and never calls the model without one', async () => {
  const { env } = makeEnv();
  const r = await call(env, null, { role: 'QA Analyst', resume: RESUME });
  assert.equal(r.status, 401);
  assert.equal(env.aiCalls, 0);
});

test('free and unlimited: 8 kits in a row succeed with no quota fields', async () => {
  const { env, email } = makeEnv();
  const token = await sign({ email, exp: Math.floor(Date.now() / 1000) + 3600 });
  for (let i = 0; i < 8; i++) {
    const r = await call(env, token, { role: 'QA Analyst ' + i, resume: RESUME });
    assert.equal(r.status, 200, 'call ' + (i + 1));
    assert.equal('_trial' in r.body, false);
    assert.equal('freeRemaining' in r.body, false);
  }
});

test('cover letter and letter prompts use the resume fullName for the sign-off', async () => {
  const { env, email } = makeEnv();
  env.reply = 'Dear Hiring Manager,\n\nI test product workflows and document defects so releases ship with fewer regressions, and I would bring that care to your team.\n\nSincerely,\nPat Doe';
  const token = await sign({ email, exp: Math.floor(Date.now() / 1000) + 3600 });
  const r1 = await call(env, token, { role: 'QA Analyst', company: 'Example Co', resume: RESUME }, '/ai/cover-letter');
  assert.equal(r1.status, 200);
  assert.match(env.prompts.at(-1)[0].content, /\(Pat Doe\)/);
  const r2 = await call(env, token, { letterType: 'thank-you', details: 'Thanks for the interview on Tuesday.', resume: RESUME }, '/ai/letter');
  assert.equal(r2.status, 200, JSON.stringify(r2.body));
  assert.match(env.prompts.at(-1)[0].content, /sender's name \(Pat Doe\)/);
});
