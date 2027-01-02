// ===== HireFlow Cloudflare Worker =====
// Auth + AI. Applio is free and unlimited: there is no billing or plan gating.
//
// Endpoints:
//   Auth:    POST /auth/signup, POST /auth/login
//   User:    GET  /me                                  → { email, plan, downloadsUsed, downloadLimit }
//   Resume:  GET  /resume,  POST /resume
//   AI:      POST /ai/{improve,skills,tailor,ats,analyze,parse,interview,interview-kit}  (free for everyone)
//   Legacy:  POST /stripe/checkout, /stripe/portal -> 410 (nothing to buy)
//            POST /stripe/webhook -> signature-checked acknowledgement, never changes accounts
//   Usage:   POST /downloads/increment                                  -> { ok, downloadsUsed, allowed }

// Smaller, faster: free-form writing tasks.
// NOTE: the old "@cf/meta/llama-3.1-8b-instruct" was DEPRECATED by Cloudflare on
// 2026-05-30 (error 5028), which broke every AI call. Use the current model ids.
const FAST_MODEL = "@cf/meta/llama-3.1-8b-instruct-fast";
// Larger, better at structured output + reasoning: parse, analyze, tailor, ats.
const SMART_MODEL = "@cf/meta/llama-4-scout-17b-16e-instruct";

// Shared anti-hallucination directive, prepended to every generative AI prompt so the
// model can never fabricate facts the candidate didn't actually provide. This is the
// single most important guardrail for output quality/trust.
const GROUNDING = `GROUNDING, the most important rule, overrides everything else if in conflict:
Use ONLY facts explicitly present in the candidate's input. Never invent, assume, infer, extrapolate, or embellish. Do NOT add numbers, percentages, dollar amounts, metrics, dates, job titles, company names, team sizes, technologies, tools, degrees, certifications, or achievements that are not clearly stated in the input. A number or quantitative claim may appear only when that exact detail appears in the input. Never convert a qualitative statement into a numeric claim, use a typical industry metric, or fill in a missing detail. If a specific detail is missing, keep the statement qualitative. When unsure whether something is supported, leave it out. Accurate and modest always beats impressive and false.
Never use em dashes; use commas, periods, or parentheses instead.`;

// AI endpoints that require Premium/Lifetime
// Note: "parse" (resume import) is intentionally NOT here, importing is free for everyone.
const PRO_AI = new Set(["tailor", "ats", "analyze", "interview", "interview-kit", "skills", "improve", "assistant", "autopilot", "letter", "modernize", "salary", "linkedin"]);
// Free users get a few real tries of each PRO AI feature before the paywall, so they
// actually experience the AI (the biggest driver of activation + paid conversion).
// Tracked per feature on the user record; the daily cap still applies on top.
// Per-feature overrides (0 = fully Premium, no free try). MUST mirror the client's
// FEATURE_TRIAL_LIMITS in js/plan.js so the UI and backend agree.
const FREE_AI_TRIALS = 2;
const FREE_TRIAL_LIMITS = { assistant: 0, autopilot: 0, skills: 1 };
// Per-account AI burst limit: transient abuse protection only, never a daily
// allowance. Fixed one-minute window in HIREFLOW_KV (the namespace production
// binds); resets within 60s. Fail-open on KV errors. Admins bypass.
const AI_BURST_PER_MIN = 30;

async function aiBurstCheck(env, email) {
  const now = Date.now();
  const bucket = Math.floor(now / 60000);
  const key = `aiburst:${String(email || "").toLowerCase()}:${bucket}`;
  const used = parseInt(await env.HIREFLOW_KV.get(key).catch(() => "0") || "0", 10) || 0;
  if (used >= AI_BURST_PER_MIN) {
    const retryAfter = Math.max(1, Math.ceil(((bucket + 1) * 60000 - now) / 1000));
    const e = err(429, `You're sending AI requests faster than we can handle. Please wait ${retryAfter} seconds and try again.`);
    e.retryAfter = retryAfter;
    throw e;
  }
  await env.HIREFLOW_KV.put(key, String(used + 1), { expirationTtl: 120 }).catch(() => {});
}

// ===== IP-based rate limiting (abuse protection only) =====
// Workers Rate Limiting bindings declared in wrangler.toml, all per IP per 60s:
//   RL_GLOBAL 120 (every route, /mcp included), RL_AUTH 10 (/auth/*),
//   RL_AI 20 (/ai/*), RL_JOBS 10 (/job-search and MCP search_jobs: each can
//   spend the shared JSearch quota). Counters live in Cloudflare's rate-limit
//   service, not KV, so limiting costs no KV writes. Limits are approximate and
//   per location. Fail-open when a binding is missing or errors.
const RATE_LIMIT_PERIOD_S = 60;
const MCP_MAX_BATCH = 20;

async function checkRateLimit(limiter, ip) {
  if (!limiter) return false;
  try { return !(await limiter.limit({ key: ip })).success; } catch { return false; }
}

function rateLimited(cors) {
  return new Response(JSON.stringify({ error: "Too many requests. Please wait a minute and try again.", retryAfter: RATE_LIMIT_PERIOD_S }), {
    status: 429,
    headers: { ...cors, "Content-Type": "application/json", "Retry-After": String(RATE_LIMIT_PERIOD_S) },
  });
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const path = url.pathname;
    const cors = corsHeaders(env, req);

    // Remote MCP server (Streamable HTTP). Public API for Claude/ChatGPT connectors:
    // does its own permissive CORS + optional bearer auth, so it sits ahead of the
    // generic OPTIONS/rate-limit/auth handling below. It applies the global limit itself.
    if (path === "/mcp") return handleMcp(req, env);

    if (req.method === "OPTIONS") return new Response(null, { headers: cors });

    // --- Rate limiting ---
    const ip = _clientIp(req) || "unknown";
    if (await checkRateLimit(env.RL_GLOBAL, ip)) return rateLimited(cors);
    if (path.startsWith("/auth/") && await checkRateLimit(env.RL_AUTH, ip)) return rateLimited(cors);
    if (path.startsWith("/ai/") && await checkRateLimit(env.RL_AI, ip)) return rateLimited(cors);
    if (path === "/job-search" && await checkRateLimit(env.RL_JOBS, ip)) return rateLimited(cors);

    // Stripe webhook gets raw body, handle before JSON parsing
    if (path === "/stripe/webhook") {
      return handleWebhook(req, env).then(r => withCors(r, cors)).catch(e => withCors(json({ error: e.message }, e.status || 500), cors));
    }

    // One-click email unsubscribe (public, HTML response, token-verified, no login).
    if (path === "/unsubscribe") {
      return handleUnsubscribe(url, env).catch(() => new Response("Something went wrong.", { status: 500, headers: { "Content-Type": "text/html" } }));
    }

    // Google Drive OAuth callback: exchanges code for tokens, stores refresh_token, closes popup.
    if (path === "/auth/gdrive/callback") {
      return gdriveCallback(req, url, env).catch(e => new Response(`<html><body><script>window.opener&&window.opener.postMessage({type:'gdrive_error',error:${JSON.stringify(e.message)}},'*');window.close();</script><p>Error: ${e.message}</p></body></html>`, { status: 500, headers: { "Content-Type": "text/html" } }));
    }

    // The PDF renderer loads this one-time, opaque source document from the static
    // renderer page. It is deliberately outside the normal auth flow because the
    // headless browser has no user session; the 256-bit render token is the access
    // control and expires from KV within minutes.
    if (path === "/resume/render-source" && req.method === "GET") {
      return getResumeRenderSource(url, env).then(source => {
        if (url.searchParams.get("format") === "script") {
          const body = "window.__APPLIO_RENDER_SOURCE__=" + JSON.stringify(source).replace(/</g, "\\u003c") + ";";
          return withCors(new Response(body, {
            headers: { ...SECURITY_HEADERS, "Content-Type": "application/javascript; charset=utf-8" },
          }), cors);
        }
        return json(source, 200, cors);
      }).catch(e => json({ error: e.message || "Render source unavailable" }, e.status || 500, cors));
    }

    // Use Cloudflare Browser Rendering as the authoritative PDF engine. It returns
    // an actual PDF response rather than JSON, so keep it outside the generic route
    // wrapper below.
    if (path === "/resume/pdf" && req.method === "POST") {
      return renderResumePdf(req, env)
        .then(response => withCors(response, cors))
        .catch(e => json({ error: e.message || "PDF export failed" }, e.status || 500, cors));
    }

    // Public personal website: /p/:slug renders a portfolio page from a user's
    // opted-in resume data. No auth, HTML response. Only fields the user chose
    // to publish are included; contact details are hidden unless opted in.
    if (path.startsWith("/p/")) {
      return renderPublicSite(path.slice(3), env).catch(() =>
        new Response("<!doctype html><meta charset=utf-8><title>Not found</title><body style=\"font-family:system-ui;text-align:center;padding:80px\"><h1>Page not found</h1><p>This personal site doesn't exist or was unpublished.</p></body>",
          { status: 404, headers: { "Content-Type": "text/html; charset=utf-8" } }));
    }

    try {
      if (path === "/auth/signup")             return json(await signup(req, env), 200, cors);
      if (path === "/auth/login")              return json(await login(req, env), 200, cors);
      if (path === "/auth/google")             return json(await googleAuth(req, env), 200, cors);
      if (path === "/auth/reset-request")      return json(await resetPasswordRequest(req, env), 200, cors);
      if (path === "/auth/reset-confirm")      return json(await resetPasswordConfirm(req, env), 200, cors);
      if (path === "/auth/linkedin/callback")  return linkedinCallback(req, env);
      if (path === "/me")                      return json(await me(req, env), 200, cors);
      if (path === "/me/sync")                 return json(await syncWithStripe(req, env), 200, cors);
      if (path === "/status")                  return json(await getStatus(req, env), 200, cors);
      if (path === "/promo/earlybird")         return json(await getEarlyBirdStatus(req, env), 200, cors);
      if (path === "/pageview")                return json(await trackPageview(req, env), 200, cors);
      if (path === "/track" && req.method === "POST") return json(await trackFeature(req, env), 200, cors);
      if (path === "/demo/session" && req.method === "POST") return json(await demoSession(req, env), 200, cors);
      if (path === "/resume" && req.method === "GET")  return json(await getResume(req, env), 200, cors);
      if (path === "/resume" && req.method === "POST") return json(await saveResume(req, env), 200, cors);
      if (path === "/profile" && req.method === "GET")  return json(await getProfile(req, env), 200, cors);
      if (path === "/profile" && req.method === "POST") return json(await saveProfile(req, env), 200, cors);
      if (path === "/attribution" && req.method === "POST") return json(await saveAttribution(req, env), 200, cors);
      if (path === "/onboarding-answers" && req.method === "POST") return json(await saveOnboardingAnswers(req, env), 200, cors);
      if (path === "/consent/config")                  return json(await getConsentConfig(), 200, cors);
      if (path === "/consent" && req.method === "GET")  return json(await getConsent(req, env), 200, cors);
      if (path === "/consent" && req.method === "POST") return json(await setConsent(req, env), 200, cors);
      if (path === "/testimonial" && req.method === "GET")  return json(await getTestimonial(req, env), 200, cors);
      if (path === "/testimonial" && req.method === "POST") return json(await setTestimonial(req, env), 200, cors);
      if (path === "/testimonials/public" && req.method === "GET") return json(await getPublicTestimonials(env), 200, cors);
      if (path === "/admin/testimonials")              return json(await adminListTestimonials(req, env), 200, cors);
      if (path === "/jobs" && req.method === "GET")  return json(await getJobs(req, env), 200, cors);
      if (path === "/jobs" && req.method === "POST") return json(await saveJobs(req, env), 200, cors);
      if (path === "/mcp/token" && req.method === "GET")  return json(await mcpTokenStatus(req, env), 200, cors);
      if (path === "/mcp/token" && req.method === "POST") return json(await mcpTokenCreate(req, env), 200, cors);
      if (path === "/mcp/token/revoke" && req.method === "POST") return json(await mcpTokenRevoke(req, env), 200, cors);
      if (path === "/downloads/increment")    return json(await incrementDownload(req, env), 200, cors);
      if (path === "/stripe/checkout")         return json(await createCheckout(req, env), 200, cors);
      if (path === "/stripe/portal")           return json(await createPortal(req, env), 200, cors);
      if (path === "/feedback" && req.method === "POST")     return json(await saveFeedback(req, env), 200, cors);
      if (path === "/feedback/list" && req.method === "GET") return json(await listFeedback(req, env), 200, cors);
      if (path === "/admin/analytics")         return json(await adminAnalytics(req, env), 200, cors);
      if (path === "/admin/users")             return json(await adminListUsers(req, env), 200, cors);
      if (path === "/admin/users/detail" && req.method === "POST") return json(await adminUserDetail(req, env), 200, cors);
      if (path === "/admin/users/delete" && req.method === "POST") return json(await adminDeleteUser(req, env), 200, cors);
      if (path === "/admin/ai-disable")        return json(await adminSetAIDisabled(req, env), 200, cors);
      if (path === "/admin/maintenance")       return json(await adminSetMaintenance(req, env), 200, cors);
      if (path === "/admin/admin-access")      return json(await adminSetAdminAccess(req, env), 200, cors);
      if (path === "/admin/test-win-nudge")    return json(await adminTestWinNudge(req, env), 200, cors);
      if (path === "/admin/excluded-ips")      return json(await adminExcludedIps(req, env), 200, cors);
      if (path === "/admin/sentry" && req.method === "GET")  return json(await adminGetSentry(req, env), 200, cors);
      if (path === "/admin/sentry/run" && req.method === "POST") return json(await adminRunSentry(req, env), 200, cors);
      if (path === "/referral/code" && req.method === "POST") return json(await referralGetCode(req, env), 200, cors);
      if (path === "/referral/stats")            return json(await referralStats(req, env), 200, cors);
      if (path === "/interview-win" && req.method === "POST") return json(await recordInterviewWin(req, env), 200, cors);
      if (path === "/interview-wins")          return json(await getInterviewWins(req, env), 200, cors);
      if (path === "/auth/gdrive/start")       return json(await gdriveStart(req, env), 200, cors);
      if (path === "/export-gdoc" && req.method === "POST") return json(await exportToGdoc(req, env), 200, cors);
      if (path === "/job-search" && req.method === "GET") return json(await jobSearch(req, env), 200, cors);
      if (path === "/student/claim" && req.method === "POST") return json(await claimStudent(req, env), 200, cors);
      if (path === "/site/config" && req.method === "GET")   return json(await getSiteConfig(req, env), 200, cors);
      if (path === "/site/publish" && req.method === "POST")  return json(await publishSite(req, env), 200, cors);
      if (path === "/site/unpublish" && req.method === "POST") return json(await unpublishSite(req, env), 200, cors);
      if (path.startsWith("/ai/stream/"))      return aiStream(req, env, path.slice(11), cors);
      if (path.startsWith("/ai/"))             return json(await ai(req, env, path.slice(4)), 200, cors);
      return json({ error: "Not found" }, 404, cors);
    } catch (e) {
      if (e.retryAfter) return json({ error: e.message, retryAfter: e.retryAfter }, e.status || 429, { ...cors, "Retry-After": String(e.retryAfter) });
      return json({ error: e.message || "Error", ...(e.details || {}) }, e.status || 500, cors);
    }
  },

  // Each cron gets its own job. Keeping them separate prevents a Friday event from
  // sending every campaign at once; outreach routines remain idempotent via KV.
  // All inert until env.RESEND_API_KEY is configured.
  async scheduled(event, env, ctx) {
    if (event.cron === "0 16 * * 5") ctx.waitUntil(runWeeklyWinNudge(env).catch(() => {}));
    if (event.cron === "0 14 * * *") ctx.waitUntil(runPostDownloadReviewNudge(env).catch(() => {}));
    if (event.cron === "0 9 * * *") ctx.waitUntil(runTestimonialFollowup(env).catch(() => {}));
    if (event.cron === "*/5 * * * *") ctx.waitUntil(runSentryChecks(env).catch(() => {}));
    if (event.cron === "0 14 * * *") ctx.waitUntil(runReEngagementDrip(env).catch(() => {}));
  },
};

// ============ Helpers ============
function corsHeaders(env, req) {
  const allowed = (env.ALLOWED_ORIGIN || "*").split(",").map(s => s.trim());
  const reqOrigin = req && req.headers.get("Origin");
  let origin = "*";
  if (allowed.includes("*")) origin = "*";
  else if (reqOrigin && allowed.includes(reqOrigin)) origin = reqOrigin;
  else origin = allowed[0];
  return {
    "Access-Control-Allow-Origin": origin,
    "Vary": "Origin",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Max-Age": "86400",
  };
}
// Baseline security headers for every API response. This is a JSON auth API:
// responses must never be sniffed, framed, cached by intermediaries, or leak a referrer.
const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
};
function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status, headers: { "Content-Type": "application/json", ...SECURITY_HEADERS, ...headers },
  });
}
function withCors(res, cors) {
  const h = new Headers(res.headers);
  for (const [k, v] of Object.entries(cors)) h.set(k, v);
  return new Response(res.body, { status: res.status, headers: h });
}
function err(status, message) { const e = new Error(message); e.status = status; return e; }

// ============ Crypto (PBKDF2 + signed token) ============
async function hashPassword(password, saltHex) {
  const salt = saltHex ? hexToBuf(saltHex) : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password),
    { name: "PBKDF2" }, false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: 100000, hash: "SHA-256" }, key, 256);
  return { salt: bufToHex(saltHex ? hexToBuf(saltHex) : salt), hash: bufToHex(new Uint8Array(bits)) };
}
async function verifyPassword(password, saltHex, hashHex) {
  const { hash } = await hashPassword(password, saltHex);
  return timingEqual(hash, hashHex);
}
function timingEqual(a, b) {
  if (a.length !== b.length) return false;
  let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
function bufToHex(buf) { return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join(""); }
function hexToBuf(hex) { const a = new Uint8Array(hex.length/2); for (let i=0;i<a.length;i++) a[i]=parseInt(hex.substr(i*2,2),16); return a; }
function b64url(buf) { return btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,''); }
function b64urlDecode(s) { s = s.replace(/-/g,'+').replace(/_/g,'/'); while (s.length%4) s+='='; return Uint8Array.from(atob(s), c=>c.charCodeAt(0)); }

async function hmac(secret, data) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data)));
}
async function hmacB64Url(secret, data) { return b64url(await hmac(secret, data)); }
async function hmacHex(secret, data) { return bufToHex(await hmac(secret, data)); }

async function signToken(payload, secret) {
  const body = b64url(new TextEncoder().encode(JSON.stringify(payload)));
  return `${body}.${await hmacB64Url(secret, body)}`;
}
async function verifyToken(token, secret) {
  if (!token || !token.includes(".")) throw err(401, "Invalid token");
  const [body, sig] = token.split(".");
  if (sig !== await hmacB64Url(secret, body)) throw err(401, "Invalid token");
  const payload = JSON.parse(new TextDecoder().decode(b64urlDecode(body)));
  if (payload.exp && payload.exp < Date.now()/1000) throw err(401, "Token expired");
  return payload;
}

async function authenticate(req, env) {
  const h = req.headers.get("Authorization") || "";
  const token = h.replace(/^Bearer\s+/i, "");
  const payload = await verifyToken(token, env.JWT_SECRET);
  // Purpose tokens (MCP connector, password reset) are never a session.
  if (payload.purpose) throw err(401, "Invalid token");
  // Immediately revoke admin sessions if super disabled the ADMIN tier
  if (payload.role === "admin") {
    const adminDisabled = await env.HIREFLOW_KV.get("system:admin_disabled");
    if (adminDisabled === "1") throw err(401, "Invalid token");
  }
  return payload;
}

// ============ User helpers ============
async function getUser(env, email) {
  const raw = await env.HIREFLOW_KV.get(`user:${email.toLowerCase()}`);
  return raw ? JSON.parse(raw) : null;
}
async function putUser(env, user) {
  await env.HIREFLOW_KV.put(`user:${user.email.toLowerCase()}`, JSON.stringify(user));
}

// ---- Retention / activity tracking ----
// Records that a user was active. This is what powers the returning-user, WAU, and MAU
// metrics the admin needs (repeat usage, not just signups). `days` is a bounded list of
// distinct active UTC days (kept for the 7/30-day windows); `activeDayCount` is the total
// distinct days ever active (>= 2 means they came back at least once); `lastSeen` is recency.
// All analytics day-bucketing uses the founder's local timezone (not UTC) so the
// admin dashboard dates line up with the wall clock. Without this, after ~8pm US
// Eastern the UTC date rolls to "tomorrow" and charts show a date that hasn't
// happened yet. Change ANALYTICS_TZ here if you relocate.
const ANALYTICS_TZ = "America/New_York";
let _tzDayFmt;
function tzDay(ms) {
  const d = new Date(ms == null ? Date.now() : ms);
  try {
    if (!_tzDayFmt) _tzDayFmt = new Intl.DateTimeFormat("en-CA", { timeZone: ANALYTICS_TZ, year: "numeric", month: "2-digit", day: "2-digit" });
    return _tzDayFmt.format(d);   // en-CA -> "YYYY-MM-DD"
  } catch { return d.toISOString().slice(0, 10); }
}

// Pure mutation, no KV write, so callers that already persist the user fold it into their
// existing write. Returns true when this is the user's first activity of the day.
function _touchActivity(user) {
  const now = Date.now();
  const today = tzDay(now);
  user.days = Array.isArray(user.days) ? user.days : [];
  const newDay = user.days[user.days.length - 1] !== today && !user.days.includes(today);
  if (newDay) {
    user.days.push(today);
    if (user.days.length > 60) user.days = user.days.slice(-60);
    user.activeDayCount = (Number(user.activeDayCount) || 0) + 1;
  }
  user.lastSeen = now;
  return newDay;
}

// Same, but persists when worthwhile: a new active day, or when lastSeen has gone stale
// (> 1h). Used on endpoints like /me and /auth/login that don't otherwise write the user,
// so activity is captured while keeping KV writes to ~once/hour/user.
async function touchActivity(env, user, req) {
  if (!user) return;
  if (req && req.cf) {
    const cf = req.cf;
    user.geo = {
      country: cf.country || null,
      city: cf.city || null,
      region: cf.region || null,
      timezone: cf.timezone || null,
      continent: cf.continent || null,
    };
  }
  const wasStale = !user.lastSeen || (Date.now() - Number(user.lastSeen)) > 3600000;
  const newDay = _touchActivity(user);
  if (newDay || wasStale) await putUser(env, user);
}
function isPaidPlan(user) {
  // Applio is completely free: every feature is unlocked for every user.
  // This single gate short-circuits all downstream paywall checks (downloads,
  // PRO_AI features). Billing is retired; existing plan fields on user records are
  // kept as data only and gate nothing.
  return true;
}

// ============ Early-bird promo (retired) ============
// Applio is free, so there is nothing to comp. The public endpoint stays for cached
// clients and always reports the promo as closed. Existing promoEarlyBird fields on
// user records and the promo:earlybird KV key are left untouched.
async function getEarlyBirdStatus() {
  return { active: false, limit: 0, claimed: 0, remaining: 0, endsAt: 0, grantDays: 0 };
}

// ============ Signup email validation ============
// Block junk, disposable, and unreachable emails at account creation. Google signups
// skip all of this (Google has already verified the address). Everything fails OPEN on
// an infrastructure hiccup so a DNS blip never blocks a legitimate user.
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
// Known disposable / throwaway / placeholder domains. A static list of the common ones
// catches the large majority of burner signups (and the @test.com junk) at zero cost.
const DISPOSABLE_DOMAINS = new Set([
  "test.com", "example.com", "example.org", "example.net", "hireflow.test", "test.test",
  "mailinator.com", "guerrillamail.com", "guerrillamailblock.com", "sharklasers.com",
  "10minutemail.com", "tempmail.com", "temp-mail.org", "tempmail.net", "throwawaymail.com",
  "yopmail.com", "getnada.com", "nada.email", "trashmail.com", "trashmail.de", "maildrop.cc",
  "dispostable.com", "fakeinbox.com", "mailnesia.com", "mintemail.com", "mohmal.com",
  "spamgourmet.com", "emailondeck.com", "mytemp.email", "tempinbox.com", "33mail.com",
  "getairmail.com", "tempr.email", "moakt.com", "inboxbear.com", "email-temp.com",
  "tmailor.com", "burnermail.io", "harakirimail.com", "discard.email", "spam4.me",
  "grr.la", "pokemail.net", "byom.de", "mailcatch.com", "tempmailo.com", "1secmail.com",
  "neowd.com", "emlhub.com", "emlpro.com",
]);
// DNS-over-HTTPS check (Cloudflare 1.1.1.1): does the domain actually accept mail?
// True if it has MX records, or A/AAAA as a lenient fallback (some small domains accept
// mail on the A record). Only returns false when DoH answers cleanly with nothing usable.
async function _domainAcceptsMail(domain) {
  try {
    const q = (type) => fetch(
      "https://cloudflare-dns.com/dns-query?name=" + encodeURIComponent(domain) + "&type=" + type,
      { headers: { accept: "application/dns-json" } }
    ).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    const mx = await q("MX");
    if (mx && Array.isArray(mx.Answer) && mx.Answer.some((a) => a.type === 15)) return true;
    const a = await q("A");
    if (a && Array.isArray(a.Answer) && a.Answer.length) return true;
    // Both queries came back cleanly with nothing usable. Reject only when the answer is
    // definitive: Status 0 (domain exists, no mail records) or Status 3 (NXDOMAIN, no such
    // domain). Anything else (null fetch, SERVFAIL, etc.) fails OPEN so a blip never blocks.
    if (mx && a && (mx.Status === 0 || mx.Status === 3)) return false;
    return true;
  } catch (_) { return true; }
}
// Common typosquats of major email providers. These domains often have MX records
// (they're real domains that catch mistyped emails) so DNS validation passes them.
const TYPOSQUAT_MAP = {
  "gmail.com": ["gail.com","gmal.com","gmial.com","gmaill.com","gamil.com","gnail.com","gmali.com","gimail.com","gmsil.com","gmil.com","gmaul.com","gmakl.com","gmai.com","gmailcom","g]mail.com"],
  "yahoo.com": ["yaho.com","yahooo.com","yhaoo.com","yahooc.om","yhoo.com","yaho0.com"],
  "outlook.com": ["outllook.com","outlok.com","outloo.com","outlookcom","oultook.com"],
  "hotmail.com": ["hotmal.com","homail.com","hotmai.com","hotmial.com","hotmailcom","hotamil.com"],
};
const TYPOSQUAT_DOMAINS = new Map();
for (const [correct, typos] of Object.entries(TYPOSQUAT_MAP)) {
  for (const t of typos) TYPOSQUAT_DOMAINS.set(t, correct);
}

// Validate + normalize (trim/lowercase) an email for signup, or throw a friendly 400.
async function _validateSignupEmail(email) {
  const norm = String(email || "").trim().toLowerCase();
  if (!EMAIL_RE.test(norm) || norm.length > 254) throw err(400, "Please enter a valid email address.");
  const domain = norm.slice(norm.lastIndexOf("@") + 1);
  if (DISPOSABLE_DOMAINS.has(domain)) throw err(400, "Please use a permanent email address. Disposable inboxes aren't allowed.");
  const correction = TYPOSQUAT_DOMAINS.get(domain);
  if (correction) throw err(400, `Did you mean @${correction}? "${domain}" looks like a typo.`);
  if (!(await _domainAcceptsMail(domain))) throw err(400, "That email domain doesn't seem to accept mail. Please check for a typo.");
  return norm;
}

// ============ Anti-abuse: one account per IP ============
// Cloudflare sets CF-Connecting-IP to the real client IP at the edge.
function _clientIp(req) {
  return (req.headers.get("CF-Connecting-IP") || req.headers.get("x-real-ip") || "").trim();
}
// IPs are PII, so we never store them raw: the KV key is an HMAC of the IP keyed
// with JWT_SECRET (not reversible, not enumerable without the secret).
async function _ipAccountKey(env, ip) {
  return "ipacct:" + (await hmacHex(env.JWT_SECRET, "ip" + ip));
}
// Enforced UNLESS explicitly disabled (set the ONE_ACCOUNT_PER_IP var to "off" to
// flip this off instantly without a redeploy, e.g. if it starts blocking real
// users behind shared office/school/mobile IPs). Fails OPEN on any error or when
// the edge gives us no IP, so a glitch never blocks a legitimate signup.
async function _assertIpMayCreateAccount(req, env) {
  if (env.ONE_ACCOUNT_PER_IP === "off") return;
  const ip = _clientIp(req);
  if (!ip) return;
  try {
    const existing = await env.HIREFLOW_KV.get(await _ipAccountKey(env, ip));
    if (existing) throw err(429, "An account has already been created from this network. If you think this is a mistake, contact support@appliohq.com.");
  } catch (e) {
    if (e && e.status === 429) throw e;   // real block, re-throw
    // KV/DNS/etc. failure: fail open.
  }
}
async function _recordIpAccount(req, env, email) {
  if (env.ONE_ACCOUNT_PER_IP === "off") return;
  const ip = _clientIp(req);
  if (!ip) return;
  try { await env.HIREFLOW_KV.put(await _ipAccountKey(env, ip), email); } catch (_) {}
}

// ============ Referral program ============
// Referrals are tracked (count, referredBy) but grant nothing: Applio is free.
const REFERRAL_REWARD_DAYS = 0;

function _genRefCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  const arr = crypto.getRandomValues(new Uint8Array(6));
  for (let i = 0; i < 6; i++) code += chars[arr[i] % chars.length];
  return code;
}

async function referralGetCode(req, env) {
  const payload = await authenticate(req, env);
  const email = (payload.email || "").toLowerCase();
  if (!email) throw err(400, "No account email");
  // Prefer the code on the user record, but fall back to a per-email key so accounts
  // WITHOUT a KV user record (e.g. the super admin, who authenticates via env secrets)
  // still get a stable, working referral link instead of a 404.
  const user = await getUser(env, email).catch(() => null);
  if (user && user.referralCode) return { code: user.referralCode };
  const existing = await env.HIREFLOW_KV.get("refcode:" + email);
  if (existing) return { code: existing };
  const code = _genRefCode();
  if (user) { user.referralCode = code; await putUser(env, user); }
  await env.HIREFLOW_KV.put("refcode:" + email, code);
  await env.HIREFLOW_KV.put("ref:" + code, email);
  return { code };
}

async function referralStats(req, env) {
  const payload = await authenticate(req, env);
  const email = (payload.email || "").toLowerCase();
  // Resilient for accounts without a KV user record (super admin): fall back to the
  // per-email code key and report zero referrals rather than 404-ing.
  const user = await getUser(env, email).catch(() => null);
  return {
    code: (user && user.referralCode) || (await env.HIREFLOW_KV.get("refcode:" + email)) || null,
    count: (user && user.referralCount) || 0,
    rewardDays: REFERRAL_REWARD_DAYS,
  };
}

async function _applyReferral(env, newUser, refCode) {
  if (!refCode) return;
  const code = String(refCode).trim().toUpperCase();
  if (code.length !== 6) return;
  const referrerEmail = await env.HIREFLOW_KV.get("ref:" + code);
  if (!referrerEmail) return;
  if (referrerEmail === newUser.email) return;
  newUser.referredBy = code;
  const referrer = await getUser(env, referrerEmail);
  if (!referrer) return;
  referrer.referralCount = (referrer.referralCount || 0) + 1;
  await putUser(env, referrer);
}

// ── Interview success tracker ───────────────────────────────────────
async function recordInterviewWin(req, env) {
  const user = await authUser(req, env);
  const { outcome } = await req.json();
  if (!["interview", "offer", "no"].includes(outcome)) throw Object.assign(new Error("Invalid outcome"), { status: 400 });
  if (!user.interviewWins) user.interviewWins = [];
  user.interviewWins.push({ outcome, ts: Math.floor(Date.now() / 1000) });
  if (user.interviewWins.length > 50) user.interviewWins = user.interviewWins.slice(-50);
  await putUser(env, user);
  // Aggregate global counter (best-effort)
  if (outcome === "interview" || outcome === "offer") {
    const key = "stats:interview_wins";
    const cur = parseInt(await env.HIREFLOW_KV.get(key) || "0", 10);
    await env.HIREFLOW_KV.put(key, String(cur + 1));
    // Best possible moment to ask for a review: right after a real win.
    _sendWinReviewEmail(env, user.email).catch(() => {});
  }
  return { ok: true };
}

async function getInterviewWins(req, env) {
  const user = await authUser(req, env);
  const globalCount = parseInt(await env.HIREFLOW_KV.get("stats:interview_wins") || "0", 10);
  return {
    personal: user.interviewWins || [],
    globalCount,
  };
}

// Send a Trustpilot review invite after a positive win is logged.
// Fire-and-forget: called inside recordInterviewWin, errors are swallowed.
async function _sendWinReviewEmail(env, email) {
  if (!env.RESEND_API_KEY) return;
  // Only send once per user ever (this is a high-intent moment, not a repeat nudge).
  const key = `review_win_sent:${email}`;
  if (await env.HIREFLOW_KV.get(key)) return;
  await env.HIREFLOW_KV.put(key, "1");
  await sendReviewEmail(env, email, "win");
}


// ============ Auth ============
async function signup(req, env) {
  const { email, password, category, consent, referralCode, firstTouch: rawFt } = await req.json();
  if (!email || !password) throw err(400, "Email and password required");
  if (password.length < 8) throw err(400, "Password must be at least 8 characters");
  const cleanEmail = await _validateSignupEmail(email);   // blocks junk/disposable/unreachable
  const ALLOWED_CATEGORIES = ["student","internship","no-experience","software-engineer","finance","project-manager","nurse","teacher","career-changer","other"];
  // Store only an explicit, valid answer. The signup form no longer asks, so a
  // missing value is "not asked", not "other" (older records defaulted to "other").
  const safeCategory = (category && ALLOWED_CATEGORIES.includes(category)) ? category : null;
  if (await getUser(env, cleanEmail)) throw err(409, "Account already exists");
  await _assertIpMayCreateAccount(req, env);   // one account per IP (unless disabled)
  const { salt, hash } = await hashPassword(password);
  const user = { email: cleanEmail, salt, hash, createdAt: Date.now(), plan: "free", downloadsUsed: 0 };
  if (safeCategory) user.category = safeCategory;
  if (req.cf) user.geo = { country: req.cf.country||null, city: req.cf.city||null, region: req.cf.region||null, timezone: req.cf.timezone||null, continent: req.cf.continent||null };
  if (rawFt && typeof rawFt === "object") {
    user.firstTouch = {
      ch: String(rawFt.ch || "").slice(0, 80),
      ref: String(rawFt.ref || "").slice(0, 500),
      lp: String(rawFt.lp || "").slice(0, 200),
      utm: rawFt.utm && typeof rawFt.utm === "object" ? rawFt.utm : undefined,
      cid: rawFt.cid && typeof rawFt.cid === "object" ? rawFt.cid : undefined,
      t: typeof rawFt.t === "number" ? rawFt.t : Date.now()
    };
  }
  try { await _applyReferral(env, user, referralCode); } catch (_) {}
  await putUser(env, user);
  await _recordIpAccount(req, env, cleanEmail);
  try { await applySignupConsent(env, cleanEmail, consent); } catch (_) {}
  sendWelcomeEmail(env, cleanEmail).catch(() => {});
  const token = await signToken({ email: cleanEmail, exp: Math.floor(Date.now()/1000)+86400*30 }, env.JWT_SECRET);
  return { token, email: cleanEmail, promoEarlyBird: false, isNew: true };
}
// Google Sign-In: the browser sends the Google ID token (JWT). We verify it with
// Google (signature + expiry), confirm it was issued for OUR client id, then
// find-or-create the user and mint the SAME session token the rest of the app uses,
// so an OAuth user is indistinguishable from an email/password user downstream.
async function googleAuth(req, env) {
  const { credential, referralCode, firstTouch: rawFt } = await req.json();
  if (!credential) throw err(400, "Missing Google credential");
  const clientId = env.GOOGLE_CLIENT_ID;
  if (!clientId) throw err(500, "Google sign-in is not configured");
  const resp = await fetch("https://oauth2.googleapis.com/tokeninfo?id_token=" + encodeURIComponent(credential));
  if (!resp.ok) throw err(401, "Google sign-in failed");
  const p = await resp.json();
  if (p.aud !== clientId) throw err(401, "Google sign-in failed");
  if (p.iss !== "accounts.google.com" && p.iss !== "https://accounts.google.com") throw err(401, "Google sign-in failed");
  if (p.email_verified !== "true" && p.email_verified !== true) throw err(401, "Google email not verified");
  const email = (p.email || "").toLowerCase();
  if (!email) throw err(401, "Google sign-in failed");
  let user = await getUser(env, email);
  const isNew = !user;
  if (!user) {
    await _assertIpMayCreateAccount(req, env);   // one account per IP (unless disabled)
    user = { email, oauth: "google", name: p.name || "", createdAt: Date.now(), plan: "free", downloadsUsed: 0 };
    if (req.cf) user.geo = { country: req.cf.country||null, city: req.cf.city||null, region: req.cf.region||null, timezone: req.cf.timezone||null, continent: req.cf.continent||null };
    if (rawFt && typeof rawFt === "object") {
      user.firstTouch = {
        ch: String(rawFt.ch || "").slice(0, 80),
        ref: String(rawFt.ref || "").slice(0, 500),
        lp: String(rawFt.lp || "").slice(0, 200),
        utm: rawFt.utm && typeof rawFt.utm === "object" ? rawFt.utm : undefined,
        cid: rawFt.cid && typeof rawFt.cid === "object" ? rawFt.cid : undefined,
        t: typeof rawFt.t === "number" ? rawFt.t : Date.now()
      };
    }
    try { await _applyReferral(env, user, referralCode); } catch (_) {}
    await putUser(env, user);
    await _recordIpAccount(req, env, email);
    sendWelcomeEmail(env, email).catch(() => {});
  }
  await touchActivity(env, user, req);
  const token = await signToken({ email, exp: Math.floor(Date.now()/1000) + 86400*30 }, env.JWT_SECRET);
  return { token, email, promoEarlyBird: false, isNew };
}

// ============ LinkedIn OAuth Callback ============
// Exchanges authorization code for access token, fetches profile, returns profile text for import
async function linkedinCallback(req, env) {
  const url = new URL(req.url);
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  const error = url.searchParams.get('error');
  const errorDesc = url.searchParams.get('error_description');

  const clientId = env.LINKEDIN_CLIENT_ID;
  const clientSecret = env.LINKEDIN_CLIENT_SECRET;
  const redirectUri = `https://hireflow-api.pritamavuthu7.workers.dev/auth/linkedin/callback`;

  // HTML response that posts message back to opener
  function respondHtml(message, profileText = null) {
    const html = `<!doctype html><html><head><meta charset="utf-8"></head><body>
<script>
  (function() {
    const data = ${JSON.stringify({ type: 'linkedin-import', error: message, profileText: profileText })};
    if (window.opener) window.opener.postMessage(data, '${env.SITE_URL}');
    window.close();
  })();
</script>
</body></html>`;
    return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  }

  if (error) return respondHtml(errorDesc || error || 'LinkedIn authorization denied');

  if (!code) return respondHtml('Missing authorization code');
  if (!clientId || !clientSecret) return respondHtml('LinkedIn import not configured on server');

  try {
    // Exchange code for access token
    const tokenResp = await fetch('https://www.linkedin.com/oauth/v2/accessToken', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
        client_id: clientId,
        client_secret: clientSecret,
      }).toString(),
    });
    const tokenData = await tokenResp.json();
    if (!tokenResp.ok || !tokenData.access_token) {
      return respondHtml('Failed to exchange code for token: ' + (tokenData.error_description || 'unknown'));
    }
    const accessToken = tokenData.access_token;

    // Fetch profile (lite profile + email)
    const profileResp = await fetch('https://api.linkedin.com/v2/userinfo', {
      headers: { 'Authorization': `Bearer ${accessToken}` },
    });
    const profile = await profileResp.json();
    if (!profileResp.ok) {
      return respondHtml('Failed to fetch LinkedIn profile: ' + (profile.message || 'unknown'));
    }

    // Fetch email (may be in userinfo or separate endpoint)
    const email = profile.email || '';
    const firstName = profile.given_name || profile.firstName?.localized?.en_US || '';
    const lastName = profile.family_name || profile.lastName?.localized?.en_US || '';
    const headline = profile.headline || '';

    // Build resume text from LinkedIn profile
    const profileText = [
      profile.name || [firstName, lastName].filter(Boolean).join(' '),
      email ? `Email: ${email}` : '',
      headline ? `Headline: ${headline}` : '',
      '---',
      'LinkedIn Profile imported. Add your experience, education, and skills below.'
    ].filter(Boolean).join('\n');

    return respondHtml(null, profileText);
  } catch (e) {
    return respondHtml('LinkedIn import failed: ' + e.message);
  }
}

async function login(req, env) {
  const { email, password } = await req.json();
  if (!email || !password) throw err(400, "Email and password required");

  // SUPER admin: both email and password are secret env vars
  if (env.SUPERADMIN_EMAIL && env.SUPERADMIN_PASSWORD
      && email === env.SUPERADMIN_EMAIL
      && timingEqual(password, env.SUPERADMIN_PASSWORD)) {
    const token = await signToken({
      email: env.SUPERADMIN_EMAIL,
      role: "super",
      exp: Math.floor(Date.now()/1000) + 3600 * 24 * 7   // 7 days (super has no kill switch, keep tighter)
    }, env.JWT_SECRET);
    return { token, email: env.SUPERADMIN_EMAIL, role: "super" };
  }

  // Regular ADMIN: literal "ADMIN" username + secret password
  // Blocked if super-admin has disabled the ADMIN tier.
  if (email === "ADMIN" && env.ADMIN_PASSWORD
      && timingEqual(password, env.ADMIN_PASSWORD)) {
    const adminDisabled = await env.HIREFLOW_KV.get("system:admin_disabled");
    if (adminDisabled === "1") throw err(401, "Invalid email or password");
    const token = await signToken({
      email: "ADMIN",
      role: "admin",
      exp: Math.floor(Date.now()/1000) + 3600 * 24 * 30   // 30 days (revocable anytime via the ADMIN-tier kill switch)
    }, env.JWT_SECRET);
    return { token, email: "ADMIN", role: "admin" };
  }

  // Normal user lookup
  const user = await getUser(env, email);
  if (!user) throw err(401, "Invalid email or password");
  if (!await verifyPassword(password, user.salt, user.hash)) throw err(401, "Invalid email or password");
  await touchActivity(env, user, req);
  const token = await signToken({ email, exp: Math.floor(Date.now()/1000)+86400*30 }, env.JWT_SECRET);
  return { token, email };
}

// ============ Password Reset ============
async function resetPasswordRequest(req, env) {
  const { email } = await req.json();
  if (!email) throw err(400, "Email is required");
  const cleanEmail = email.trim().toLowerCase();
  const user = await getUser(env, cleanEmail);
  // Always return success to avoid email enumeration
  if (!user || user.oauth) return { ok: true };
  // Rate limit: one reset email per 5 minutes per address
  const rlKey = `pwreset_rl:${cleanEmail}`;
  if (await env.HIREFLOW_KV.get(rlKey)) return { ok: true };
  await env.HIREFLOW_KV.put(rlKey, "1", { expirationTtl: 300 });
  // Generate a short-lived token (1 hour)
  const token = await signToken(
    { email: cleanEmail, purpose: "pwreset", exp: Math.floor(Date.now() / 1000) + 3600 },
    env.JWT_SECRET
  );
  // Store token in KV so it can only be used once
  const kvKey = `pwreset:${cleanEmail}`;
  await env.HIREFLOW_KV.put(kvKey, token, { expirationTtl: 3600 });
  // Send email
  if (env.RESEND_API_KEY) {
    const from = env.MAIL_FROM || "Applio <noreply@appliohq.com>";
    const resetUrl = `https://appliohq.com/login?mode=reset-confirm&token=${encodeURIComponent(token)}&email=${encodeURIComponent(cleanEmail)}`;
    const html = `<!doctype html><html><body style="margin:0;padding:0;background:#f4f5f8;">
      <div style="font:16px/1.65 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;max-width:520px;margin:0 auto;padding:36px 26px;color:#20242e;background:#fff;">
        <div style="font-weight:800;font-size:20px;color:#4f46e5;letter-spacing:-.3px;margin-bottom:26px;">Applio</div>
        <p>Hi there,</p>
        <p>We received a request to reset the password for your Applio account. Click the button below to choose a new password:</p>
        <p style="margin:24px 0;"><a href="${resetUrl}" style="display:inline-block;background:#4f46e5;color:#fff;text-decoration:none;font-weight:600;font-size:15px;padding:13px 24px;border-radius:8px;">Reset my password</a></p>
        <p>This link expires in 1 hour. If you didn't request this, you can safely ignore this email.</p>
        <p style="margin:24px 0 0;color:#3a4150;">-- The Applio team</p>
      </div></body></html>`;
    await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { "Authorization": `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from, to: [cleanEmail], subject: "Reset your Applio password", html }),
    }).catch(() => {});
  }
  return { ok: true };
}

async function resetPasswordConfirm(req, env) {
  const { email, token, password } = await req.json();
  if (!email || !token || !password) throw err(400, "Email, token, and new password are required");
  if (password.length < 8) throw err(400, "Password must be at least 8 characters");
  const cleanEmail = email.trim().toLowerCase();
  // Verify the token
  let payload;
  try { payload = await verifyToken(token, env.JWT_SECRET); } catch (_) { throw err(400, "This reset link has expired. Please request a new one."); }
  if (payload.email !== cleanEmail || payload.purpose !== "pwreset") throw err(400, "Invalid reset link");
  // Check KV (single-use)
  const kvKey = `pwreset:${cleanEmail}`;
  const stored = await env.HIREFLOW_KV.get(kvKey);
  if (!stored || stored !== token) throw err(400, "This reset link has already been used or has expired. Please request a new one.");
  // Consume token
  await env.HIREFLOW_KV.delete(kvKey);
  // Update password
  const user = await getUser(env, cleanEmail);
  if (!user) throw err(404, "Account not found");
  const { salt, hash } = await hashPassword(password);
  user.salt = salt;
  user.hash = hash;
  await putUser(env, user);
  // Return a fresh session token
  const sessionToken = await signToken({ email: cleanEmail, exp: Math.floor(Date.now() / 1000) + 86400 * 30 }, env.JWT_SECRET);
  return { ok: true, token: sessionToken, email: cleanEmail };
}

// ============ Welcome Email ============
async function sendWelcomeEmail(env, email) {
  if (!env.RESEND_API_KEY) return;
  const from = env.MAIL_FROM || "Applio <noreply@appliohq.com>";
  const editor = "https://appliohq.com/editor";
  const html = `<!doctype html><html><body style="margin:0;padding:0;background:#f4f5f8;">
    <div style="font:16px/1.65 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;max-width:520px;margin:0 auto;padding:36px 26px;color:#20242e;background:#fff;">
      <div style="font-weight:800;font-size:20px;color:#4f46e5;letter-spacing:-.3px;margin-bottom:26px;">Applio</div>
      <p>Welcome to Applio!</p>
      <p>Your account is ready. Here's how to get the most out of it:</p>
      <ul style="padding-left:20px;margin:16px 0;">
        <li style="margin-bottom:8px;"><strong>Build your resume</strong> with 31 professional templates, all free</li>
        <li style="margin-bottom:8px;"><strong>Tailor it to any job</strong> with AI that matches keywords and skills</li>
        <li style="margin-bottom:8px;"><strong>Check your ATS score</strong> before you apply, so you know you'll pass</li>
      </ul>
      <p style="margin:24px 0;"><a href="${editor}" style="display:inline-block;background:#4f46e5;color:#fff;text-decoration:none;font-weight:600;font-size:15px;padding:13px 24px;border-radius:8px;">Start building &rarr;</a></p>
      <p>Everything is free, no catch. If you need help, reply to this email or reach us at <a href="mailto:support@appliohq.com" style="color:#4f46e5;">support@appliohq.com</a>.</p>
      <p style="margin:24px 0 0;color:#3a4150;">Happy job hunting,<br>The Applio team</p>
    </div></body></html>`;
  await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { "Authorization": `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from, to: [email], subject: "Welcome to Applio -- your resume copilot", html }),
  }).catch(() => {});
}


// ============ Me ============
async function me(req, env) {
  const payload = await authenticate(req, env);

  // Admin tokens don't have a real user record
  if (payload.role === "admin" || payload.role === "super") {
    return {
      email: payload.email,
      plan: "free",
      isPaid: true,
      role: payload.role,
      downloadsUsed: 0,
      downloadLimit: 999999,
      currentPeriodEnd: null,
      hasStripeCustomer: false,
    };
  }

  const user = await getUser(env, payload.email);
  if (!user) throw err(404, "User not found");
  await touchActivity(env, user, req);   // returning-session signal (this endpoint runs on every app load)
  // Applio is completely free: everyone has unlimited access.
  return {
    email: user.email,
    plan: "free",
    isPaid: true,
    role: null,
    downloadsUsed: user.downloadsUsed || 0,
    downloadLimit: 999999,
    currentPeriodEnd: null,
    hasStripeCustomer: !!user.stripeCustomerId,
    aiTrials: user.aiTrials || {},
    freeAiTrials: FREE_AI_TRIALS,
    coverLettersUsed: user.coverLettersUsed || 0,
    referralCode: user.referralCode || null,
    referralCount: user.referralCount || 0,
    lastSeen: user.lastSeen || null,
    studentUntil: user.studentUntil || null,
  };
}

// ============ Demo magic-link (public, secret-keyed) ============
// A shareable link that logs a visitor into the pre-seeded demo account. Every
// feature is free, so the demo account needs no special plan.
// Gated by the exact demoKey stored on the demo user record, so only people with the
// link can enter. No password. To revoke: change/remove demoKey on user:demo@appliohq.com.
async function demoSession(req, env) {
  const body = await req.json().catch(() => ({}));
  const k = String(body.k || "").trim();
  const email = "demo@appliohq.com";
  const user = await getUser(env, email);
  if (!user || !user.demoKey) throw err(404, "Demo isn't set up.");
  if (!k || k !== user.demoKey) throw err(401, "This demo link isn't valid.");
  const token = await signToken({ email, exp: Math.floor(Date.now() / 1000) + 86400 * 30 }, env.JWT_SECRET);
  return { token, email };
}

// ============ System status (public, no auth needed) ============
async function getStatus(req, env) {
  const now = Math.floor(Date.now()/1000);
  const aiUntil = parseInt(await env.HIREFLOW_KV.get("system:ai_disabled_until") || "0", 10);
  const maintUntil = parseInt(await env.HIREFLOW_KV.get("system:maintenance_until") || "0", 10);
  const adminDisabled = (await env.HIREFLOW_KV.get("system:admin_disabled")) === "1";
  return {
    aiDisabled: aiUntil > now,
    aiDisabledUntil: aiUntil > now ? aiUntil : null,
    maintenance: maintUntil > now,
    maintenanceUntil: maintUntil > now ? maintUntil : null,
    adminEnabled: !adminDisabled,
    now,
  };
}

// ============ Admin endpoints ============
async function requireAdmin(req, env, requireSuper = false) {
  const payload = await authenticate(req, env);
  if (requireSuper && payload.role !== "super") throw err(403, "Super admin only");
  if (payload.role !== "admin" && payload.role !== "super") throw err(403, "Admin only");
  return payload;
}

// Read every user record from KV. Lists all keys (paginated), then fetches the
// values in PARALLEL batches, one sequential get() per user does not scale (a few
// hundred users would exceed the Worker's wall-time budget and the admin request
// would hang). Batching keeps it fast and bounded. One corrupt record is skipped.
// Bulk read: up to 100 keys per get() call. Each call is one operation against
// the 1,000 operations-per-invocation limit and is not throttled by the
// simultaneous-connection limit that single get()s queue behind. Returns raw
// strings (or null) in the order of `names`.
const KV_BULK_MAX = 100;          // documented max keys per bulk get
const KV_PARALLEL = 6;            // bulk-scan KV calls in flight at once per request, across splits and fallback
// After the first terminal failure, calls still queued are rejected with that
// error instead of being sent: the request is failing anyway, so they would only
// spend operations. `recoverable(e)` marks errors the caller handles (a bulk
// 413 is split and retried) so they never poison the request. Calls already in
// flight finish on their own.
const _kv413 = (e) => /413/.test(String(e && e.message));
function _limiter(n) {
  let active = 0, failed = null;
  const queue = [];
  const next = () => { if (active < n && queue.length) { active++; queue.shift()(); } };
  return (fn, recoverable) => new Promise((resolve, reject) => {
    queue.push(() => {
      if (failed) { active--; reject(failed); next(); return; }
      Promise.resolve().then(fn).then(resolve, (e) => { if (!(recoverable && recoverable(e))) failed = failed || e; reject(e); }).finally(() => { active--; next(); });
    });
    next();
  });
}
// The limiter wraps only leaf KV calls, never a caller waiting on other calls,
// so it cannot deadlock.
async function _kvGetChunk(env, chunk, limit) {
  let m;
  try { m = await limit(() => env.HIREFLOW_KV.get(chunk), (e) => chunk.length > 1 && _kv413(e)); }
  catch (e) {
    // A bulk response over the documented 25 MB limit fails with 413: split and
    // retry the halves. Any other error is a real failure and propagates.
    if (chunk.length > 1 && _kv413(e)) {
      const h = Math.ceil(chunk.length / 2);
      const [x, y] = await Promise.all([_kvGetChunk(env, chunk.slice(0, h), limit), _kvGetChunk(env, chunk.slice(h), limit)]);
      return new Map([...x, ...y]);
    }
    throw e;
  }
  if (m instanceof Map) return m;
  // Runtime without bulk reads (array coerced to one missing key): single gets,
  // same result, one operation per key.
  const vals = await Promise.all(chunk.map(n => limit(() => env.HIREFLOW_KV.get(n))));
  return new Map(chunk.map((n, i) => [n, vals[i]]));
}
// `limit` is created per request and shared by that request's scans; never
// module-level, so separate requests (same isolate, same binding) don't queue
// behind each other.
async function _kvGetMany(env, names, limit = _limiter(KV_PARALLEL)) {
  const chunks = [];
  for (let i = 0; i < names.length; i += KV_BULK_MAX) chunks.push(names.slice(i, i + KV_BULK_MAX));
  const maps = await Promise.all(chunks.map(c => _kvGetChunk(env, c, limit)));
  const out = [];
  maps.forEach((m, i) => { for (const n of chunks[i]) { const v = m.get(n); out.push(v == null ? null : v); } });
  return out;
}
async function _listKeys(env, prefix) {
  const keys = [];
  let cursor;
  do {
    const page = await env.HIREFLOW_KV.list({ prefix, cursor });
    for (const k of page.keys) keys.push(k.name);
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return keys;
}

// Record object -> the exact KV key it was read from. A WeakMap, so a record's own
// fields (whatever they are named) are never overwritten and nothing is serialized.
const _recordKey = new WeakMap();
async function _readAllUserRecords(env, limit) {
  const keys = await _listKeys(env, "user:");
  const users = [];
  let unreadable = 0;   // listed but gone (deleted mid-read) or not JSON: counted, not silently dropped
  const raws = await _kvGetMany(env, keys, limit);   // same order as keys
  raws.forEach((raw, i) => {
    if (!raw) { unreadable++; return; }
    let u; try { u = JSON.parse(raw); } catch { unreadable++; return; }
    // A user record is a JSON object (written at signup); arrays, scalars and null are not.
    if (!u || typeof u !== "object" || Array.isArray(u)) { unreadable++; return; }
    _recordKey.set(u, keys[i]);   // exact storage key, kept beside the record (never on it)
    users.push(u);
  });
  users.unreadable = unreadable;
  return users;
}

async function _readAllProfileRecords(env, limit) {
  const keys = await _listKeys(env, "profile:");
  const profiles = [];
  const BATCH = KV_BULK_MAX * 10;
  for (let i = 0; i < keys.length; i += BATCH) {
    const batch = keys.slice(i, i + BATCH);
    const raws = await _kvGetMany(env, batch, limit);
    raws.forEach((raw, j) => {
      if (!raw) return;
      let profile; try { profile = JSON.parse(raw); } catch { return; }
      if (profile && typeof profile === "object" && !Array.isArray(profile)) {
        profile._email = batch[j].slice("profile:".length);   // for joins in admin aggregation only
        profiles.push(profile);
      }
    });
  }
  return profiles;
}

async function adminListUsers(req, env) {
  await requireAdmin(req, env);
  const records = await _readAllUserRecords(env);
  // Only what the directory shows or filters on. Referral codes, provider data,
  // plan/student fields, city and full geo objects stay server-side.
  const users = records.map(u => ({
    email: u.email,
    createdAt: u.createdAt || null,
    lastSeen: u.lastSeen || null,
    category: u.category || null,
    oauth: u.oauth ? "google" : null,
    name: u.name || null,
    geo: u.geo ? { country: u.geo.country || null } : null,   // country only; city stays server-side
    downloadsUsed: _adminExportCount(u),
    attribution: u.attribution || null,
    // Additive: true only when the key the delete endpoint builds from this email
    // (trim + lowercase) is exactly this record's storage key.
    deletable: _deleteKeyFor(u.email) === _recordKey.get(u),
    deleteRef: null,   // filled below for deletable rows
  }));
  // Additive: binds a delete request to this row's key (a digest, never the raw key).
  // Batched so tens of thousands of digests are not pending at once (peak memory).
  for (let s = 0; s < users.length; s += 500) {
    await Promise.all(users.slice(s, s + 500).map(async (u, j) => {
      if (u.deletable) u.deleteRef = await _deleteRef(_recordKey.get(records[s + j]));
    }));
  }
  users.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  return { users, total: users.length, unreadable: records.unreadable || 0 };
}

// One directory row in detail. Bound to the row by the same deleteRef the directory
// returned. Whitelist only: a field absent or malformed on the record is null, never
// 0 or "". City/region/timezone, IP, password material, tokens, referral codes,
// billing fields, resume/profile/job content and feedback text are never read out.
async function adminUserDetail(req, env) {
  await requireAdmin(req, env);
  // POST body, not a query string, so the address never lands in request logs.
  const body = await req.json().catch(() => ({}));
  const key = String((body && body.email) || "").trim().toLowerCase();
  const ref = body && typeof body.ref === "string" ? body.ref : "";
  if (!key || !ref) throw err(400, "Email and ref required");
  if (ref !== await _deleteRef(`user:${key}`)) throw err(409, "This row does not match that account. Reload the directory and try again.");
  const [rawUser, rawOnb, rawConsent, rawTesti, rawResume, rawSite] = await Promise.all(
    ["user", "onboarding", "consent", "testimonial", "resume", "sitecfg"].map(p => env.HIREFLOW_KV.get(`${p}:${key}`)));
  if (!rawUser) throw err(404, "No account with that email");
  const parse = (raw) => { try { const v = JSON.parse(raw); return v && typeof v === "object" && !Array.isArray(v) ? v : null; } catch { return null; } };
  const u = parse(rawUser);
  if (!u || _deleteKeyFor(u.email) !== `user:${key}`) throw err(409, "This account record does not match its email");
  const str = (v) => typeof v === "string" && v.trim() ? v : null;
  const num = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;
  const counts = (o) => {
    if (!o || typeof o !== "object" || Array.isArray(o)) return null;
    const out = {};
    for (const k in o) if (num(o[k]) != null) out[k] = o[k];
    return out;
  };
  const onb = rawOnb ? parse(rawOnb) : null;
  const consent = rawConsent ? parse(rawConsent) : null;
  const testi = rawTesti ? parse(rawTesti) : null;
  const site = rawSite ? parse(rawSite) : null;
  const features = counts(u.features);
  if (features) delete features.export_template; // older records also stored this aggregate event
  return { user: {
    email: u.email,
    name: str(u.name),
    createdAt: num(u.createdAt),
    lastSeen: num(u.lastSeen),
    country: u.geo && typeof u.geo === "object" ? str(u.geo.country) : null,
    signIn: u.oauth ? "google" : (u.hash ? "email" : null),
    category: str(u.category),
    attribution: str(u.attribution),
    firstTouchChannel: u.firstTouch && typeof u.firstTouch === "object" ? str(u.firstTouch.ch) : null,
    activeDayCount: num(u.activeDayCount),
    days: Array.isArray(u.days) ? u.days.filter(d => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d)).slice(-60) : null,
    aiUseCount: num(u.aiUseCount),
    aiFeatures: counts(u.aiFeatures),
    features,
    downloadsUsed: _adminExportCount(u),
    firstAiAt: num(u.firstAiAt),
    firstExportAt: num(u.firstExportAt),
    outcomes: Array.isArray(u.interviewWins)
      ? u.interviewWins.filter(w => w && typeof w === "object").map(w => ({ outcome: str(w.outcome), ts: num(w.ts) }))
      : null,
    referralCount: num(u.referralCount),
    onboarding: onb ? { stage: str(onb.stage), targetRole: str(onb.targetRole), seniority: str(onb.seniority),
      challenge: str(onb.challenge), heardFrom: str(onb.heardFrom), template: str(onb.template) } : null,
    consent: consent ? Object.fromEntries(CONSENT_CATEGORIES.map(c => [c, !!(consent[c] && consent[c].status === true)])) : null,
    hasResume: !!rawResume,
    hasPublishedSite: !!(site && site.published === true),
    // No testimonial record is the known state "none"; a record without a readable status is null.
    testimonialStatus: rawTesti ? (testi ? str(testi.status) : null) : "none",
  } };
}

// Aggregate user stats for the admin dashboard. Available to admin + super.
// Anonymous website traffic counter. No PII, no cookies, no auth. The front-end
// (js/theme.js) beacons this on every page load with two hint flags:
//   nv=1  -> this browser has never been seen before (unique visitor, all-time)
//   nd=1  -> first view from this browser today (unique visitor, today)
// KV has no atomic increment, so this is read-modify-write: fine for an approximate
// traffic metric at this scale (occasional same-second collisions may undercount).
let _excludedIpsCache = { val: null, at: 0 };
async function trackPageview(req, env) {
  const ip = req.headers.get("CF-Connecting-IP") || "";
  if (ip) {
    if (Date.now() - _excludedIpsCache.at > 300_000) {
      _excludedIpsCache = { val: (await env.HIREFLOW_KV.get("config:excluded_ips")) || "", at: Date.now() };
    }
    if (_excludedIpsCache.val.split(",").map(s => s.trim()).filter(Boolean).includes(ip)) {
      return { ok: true, excluded: true };
    }
  }
  const u = new URL(req.url);
  const today = tzDay();
  const bump = async (key) => {
    const cur = parseInt(await env.HIREFLOW_KV.get(key) || "0", 10) || 0;
    await env.HIREFLOW_KV.put(key, String(cur + 1));
  };
  await bump("stats:pv:total");
  await bump(`stats:pv:${today}`);
  if (u.searchParams.get("nv") === "1") await bump("stats:uv:total");
  if (u.searchParams.get("nd") === "1") await bump(`stats:uv:${today}`);
  const cf = req.cf || {};
  if (cf.country) {
    await bump(`stats:pv:geo:country:${cf.country}`);
    await bump(`stats:pv:geo:country:${cf.country}:${today}`);
    if (cf.city) {
      const ck = `${cf.city}, ${cf.country}`;
      await bump(`stats:pv:geo:city:${ck}`);
      await bump(`stats:pv:geo:city:${ck}:${today}`);
    }
  }
  return { ok: true };
}

// ============ Admin analytics: definitions, coverage, cohorts ============
// Dates each field or event was first recorded, from git history (the commit
// that added the writer). Records created earlier cannot carry the field, so
// coverage uses the eligible cohort, not all users. Production deploys may land
// later than the commit, so early-cohort coverage is a lower bound.
const ANALYTICS_SINCE = {
  selfReportedSource: "2026-07-10",   // user.attribution ("where did you hear about us")
  activityDays: "2026-07-12",         // user.days / activeDayCount / aiUseCount
  onboardingAnswers: "2026-08-25",    // onboarding:<email>
  outcomes: "2026-08-29",             // user.interviewWins (interview / offer / no)
  featureEvents: "2026-09-03",        // /track and per-user features{}
  exportVariants: "2026-12-28",       // download_pdf:server|print_fallback, export_template:<id> (local, not yet deployed)
  firstTouch: "2026-09-15",           // user.firstTouch channel capture
  firstUseTimestamps: "2026-12-28",   // firstAiAt / firstExportAt code written (NOT a deploy date); earlier values are invalid
  dayBucketsInNY: "2026-10-12",       // activity days switched from UTC to ANALYTICS_TZ
  profileOptIn: "2026-11-02",         // profile.companyAggregateOptIn / testimonialFollowupEmail
  onboardingCompleteEvent: "2026-12-01", // client started sending onboarding_complete
  signupCategoryHidden: "2026-12-06", // signup form stopped asking; category is now unset unless chosen
};
// Verified production deploy dates (ANALYTICS_TZ day) for the keys above. Empty
// until someone checks the deploy history; until then every date above is only
// the earliest day the writer could have run, and the cohort just after it may
// include users the deployed worker did not yet record. With a verified date the
// cohort starts the day after it (the deploy time within that day is unknown).
// Basis: the code dates above are the author's local commit day (git shows US
// Central, -0500/-0600), while verified dates are ANALYTICS_TZ days. Central is
// behind New York, so a later deploy cannot fall on an earlier NY day, but a code
// date taken from a UTC timestamp could read one day late. So a verified date may
// be as early as one day before the code date. A malformed or impossible date, or
// one earlier than that, or a day after today, is reported as invalid and ignored.
// A same-day deploy is valid.
const ANALYTICS_DEPLOY_VERIFIED = {};
function _deployStatus(key, now) {
  const v = ANALYTICS_DEPLOY_VERIFIED[key];
  if (v == null) return { verified: null, invalid: null };
  // Round-trip check: rejects impossible civil dates (2026-02-30) that Date.parse may normalize.
  const real = typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && (() => {
    const t = Date.parse(v + "T12:00:00Z"); return !isNaN(t) && new Date(t).toISOString().slice(0, 10) === v; })();
  // A day after today (ANALYTICS_TZ) cannot have been verified as deployed yet.
  const ok = real && v >= _dayOffset(ANALYTICS_SINCE[key], -1) && v <= tzDay(now);
  return ok ? { verified: v, invalid: null } : { verified: null, invalid: String(v) };
}
function _cohortStart(key, now) {
  const v = _deployStatus(key, now).verified;
  return v ? _dayOffset(v, 1) : ANALYTICS_SINCE[key];
}
// Onboarding stage labels changed over time. Map retired wording to the current
// option for reporting only; stored answers are never rewritten.
const STAGE_ALIASES = { "Actively applying now": "Actively applying" };
const STAGE_RETIRED = new Set(["Starting to look", "Preparing for future opportunities"]);
// Variant counters (name:variant) are aggregate-only: they never carry a user.
const AGGREGATE_ONLY_EVENT_PREFIXES = ["template_select:", "section_visit:", "download_pdf:", "export_print:", "export_template:"];

function _dayOffset(day, n) {
  const t = Date.parse(day + "T12:00:00Z") + n * 86400000;
  return new Date(t).toISOString().slice(0, 10);
}
// Calendar-day windows in ANALYTICS_TZ, today included. One definition for every
// "last N days" figure so the cards, tables and charts agree.
function _dayWindow(now, n, skip = 0) {
  const today = tzDay(now), set = new Set();
  for (let i = skip; i < skip + n; i++) set.add(_dayOffset(today, -i));
  return set;
}
function _rate(n, d) { return d ? Math.round((n / d) * 1000) / 10 : null; }   // null = no denominator
function _weekStart(day) {
  const dow = new Date(day + "T12:00:00Z").getUTCDay();   // 0 Sun..6 Sat
  return _dayOffset(day, -((dow + 6) % 7));               // Monday
}
const EXPORT_EVENTS = new Set(["download_pdf", "export_gdoc", "export_print"]);
// Admin keeps the old API field names for cached clients. The old quota counter
// and format events overlapped, so only the excess can contribute to the baseline.
function _recordedExports(u) {
  const f = u.features ?? {};
  if (typeof f !== "object" || Array.isArray(f)) return null;
  let total = 0, recorded = false;
  for (const name of EXPORT_EVENTS) {
    const n = f[name];
    if (n == null) continue;
    if (!Number.isSafeInteger(n) || n < 0) return null;
    recorded = true;
    total += n;
  }
  return Number.isSafeInteger(total) ? (recorded ? total : undefined) : null;
}
function _adminExportCount(u) {
  const tracked = _recordedExports(u);
  const legacy = Number.isSafeInteger(u.downloadsUsed) && u.downloadsUsed >= 0 ? u.downloadsUsed : null;
  if (tracked === undefined) return legacy;
  if (tracked === null) return null;
  const offset = u.legacyExportOffset ?? 0;
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(tracked + offset)) return null;
  return Math.max(legacy ?? 0, tracked + offset);
}
function _hasExported(u) {
  const f = u.features || {};
  return (Number(u.downloadsUsed) || 0) > 0 || Number(f.download_pdf) > 0 || Number(f.export_gdoc) > 0 || Number(f.export_print) > 0;
}
// createdAt contract: epoch milliseconds from Date.now() at signup, written by this
// worker (signup and OAuth paths). Classification (only "ok" enters any cohort or day):
// - "missing": absent or null (JSON in KV turns Infinity/NaN into null);
// - "malformed": not a finite number, or below 1e11 (seconds-scale or not a timestamp);
// - "future": later than the report's now (the writer cannot produce it; clock skew
//   between isolates is not given the benefit of the doubt, even by 1 ms);
// - "out_of_range": a millisecond value before 2020-01-01. Not proven invalid: the repo
//   history (from 2026-06) does not prove there were no earlier deployments or imported
//   records. Kept out of cohorts as unverified and counted separately.
const CREATED_MIN_MS = Date.UTC(2020, 0, 1);
function _createdClass(u, now = Date.now()) {
  const t = u ? u.createdAt : undefined;
  if (t == null) return "missing";
  if (typeof t !== "number" || !Number.isFinite(t) || t < 1e11) return "malformed";
  if (t > now) return "future";
  if (t < CREATED_MIN_MS) return "out_of_range";
  return "ok";
}
// Per-user activation signals as the writers store them: "yes" | "no" (absent, false,
// or a zero counter) | "bad" (present but not the stored shape). exp is "yes" when any
// export counter is a valid positive; anyBad still reports a malformed component
// (AI flag or any export counter) beside it.
function _activationSignals(u) {
  const a = u.aiUsed, ai = a === true ? "yes" : (a == null || a === false) ? "no" : "bad";
  const cnt = (v) => v == null ? "no" : (Number.isSafeInteger(v) && v >= 0) ? (v > 0 ? "yes" : "no") : "bad";
  const f = u.features, fobj = f == null ? {} : (typeof f === "object" && !Array.isArray(f)) ? f : null;
  const parts = [cnt(u.downloadsUsed)].concat(fobj ? [cnt(fobj.download_pdf), cnt(fobj.export_gdoc), cnt(fobj.export_print)] : ["bad"]);
  const exp = parts.includes("yes") ? "yes" : parts.includes("bad") ? "bad" : "no";
  return { ai, exp, anyBad: ai === "bad" || parts.includes("bad") };
}
function _createdMs(u, now = Date.now()) { return _createdClass(u, now) === "ok" ? u.createdAt : 0; }
// Signup category as a fact about collection, not a guess: after the signup form
// stopped asking (it sends a hidden "other"), "other" means "not asked".
function _categoryBucket(u) {
  const c = u.category || null;
  const created = _createdMs(u);
  if (!c) return "not_provided";
  if (c === "other") {
    if (created && tzDay(created) >= ANALYTICS_SINCE.signupCategoryHidden) return "not_asked";
    return "other_or_default";   // chosen "Other", or defaulted by the server: indistinguishable
  }
  return c;
}

// Pure aggregation over already-read records (tested directly through the
// /admin/analytics endpoint with synthetic KV data).
function _analyticsQuality({ records, profiles, onboardingRecs, consentDocs, now }) {
  const today = tzDay(now);
  const D7 = _dayWindow(now, 7), D30 = _dayWindow(now, 30);
  const cday = (u) => { const t = _createdMs(u, now); return t ? tzDay(t) : null; };
  const since = (u, key) => { const d = cday(u); return !!d && d >= _cohortStart(key, now); };
  const coverage = [];
  // writeLoss: the field is written onto the user record after signup by a
  // read-modify-write, and a concurrent whole-record rewrite (for example an AI
  // request) can drop it, so even a verified cohort's coverage is a lower bound.
  const cov = (metric, key, eligibleList, hasFn, note, writeLoss) => {
    const withData = eligibleList.filter(hasFn).length;
    const ds = _deployStatus(key, now), deployVerified = ds.verified, cohortStart = _cohortStart(key, now);
    // Without a verified deploy the cohort starts at the code date and may include
    // users the deployed worker could not record, so coverage is a lower bound.
    coverage.push({ metric, key, since: cohortStart, codeDate: ANALYTICS_SINCE[key], deployVerified, cohortStart,
      deployDateInvalid: ds.invalid, eligible: eligibleList.length, withData, rate: _rate(withData, eligibleList.length),
      rolloutLowerBound: !deployVerified, writeLossPossible: !!writeLoss, lowerBound: !deployVerified || !!writeLoss, note });
  };
  const noCreated = records.filter(u => !_createdMs(u, now)).length;

  const obByEmail = new Map(onboardingRecs.map(r => [String(r.email || "").toLowerCase(), r]));
  const eligFT = records.filter(u => since(u, "firstTouch"));
  cov("First-touch channel", "firstTouch", eligFT, u => !!(u.firstTouch && u.firstTouch.ch), "Captured at signup from the landing page; blocked storage or direct app entry leaves it empty. A later fallback save can be lost to a concurrent account write.", true);
  const eligSR = records.filter(u => since(u, "selfReportedSource"));
  cov("Self-reported source", "selfReportedSource", eligSR, u => !!u.attribution, "Optional question; unanswered is unknown, not zero. The answer is saved after signup and can be lost to a concurrent account write.", true);
  const eligOB = records.filter(u => since(u, "onboardingAnswers"));
  cov("Onboarding answers saved", "onboardingAnswers", eligOB, u => obByEmail.has(String(u.email || "").toLowerCase()), "Saved when the first-run flow is finished.");
  const eligOC = records.filter(u => since(u, "onboardingCompleteEvent"));
  cov("Onboarding Done event", "onboardingCompleteEvent", eligOC, u => Number((u.features || {}).onboarding_complete) > 0, "Sent by the same finish step as the answers; a gap versus answers in this cohort points at event loss (the per-user write can race other account writes).", true);
  // Same cohort, same step: answers vs event (apples to apples).
  const ocAnswered = eligOC.filter(u => obByEmail.has(String(u.email || "").toLowerCase())).length;
  const ocEvent = eligOC.filter(u => Number((u.features || {}).onboarding_complete) > 0).length;
  const eligFE = records.filter(u => since(u, "featureEvents"));
  cov("Any tracked feature event", "featureEvents", eligFE, u => u.features && Object.keys(u.features).length > 0, "Per-user counts are a lower bound: the per-user write can race other account writes.", true);

  // ---- Acquisition: both sources side by side, with unknowns ----
  const acq = { since: _cohortStart("firstTouch", now), eligible: eligFT.length, both: 0, firstTouchOnly: 0, selfReportOnly: 0, neither: 0,
    last30: { eligible: 0, both: 0, firstTouchOnly: 0, selfReportOnly: 0, neither: 0 } };
  for (const u of eligFT) {
    const ft = !!(u.firstTouch && u.firstTouch.ch), sr = !!u.attribution;
    const k = ft && sr ? "both" : ft ? "firstTouchOnly" : sr ? "selfReportOnly" : "neither";
    acq[k]++;
    if (D30.has(cday(u))) { acq.last30.eligible++; acq.last30[k]++; }
  }
  // Top first-touch channel vs self-report pairs (who said what, where both exist).
  const pairs = {};
  for (const u of eligFT) if (u.firstTouch && u.firstTouch.ch && u.attribution) {
    const key = u.firstTouch.ch + " -> " + u.attribution; pairs[key] = (pairs[key] || 0) + 1;
  }
  acq.pairs = pairs;

  // ---- Taxonomy (normalized for reporting; raw values kept) ----
  const categories = {};
  for (const u of records) { const b = _categoryBucket(u); categories[b] = (categories[b] || 0) + 1; }
  const stagesRaw = {}, stages = {};
  for (const r of onboardingRecs) {
    if (!r.stage) continue;
    stagesRaw[r.stage] = (stagesRaw[r.stage] || 0) + 1;
    const label = STAGE_ALIASES[r.stage] || r.stage;
    const key = STAGE_RETIRED.has(label) ? label + " (retired option)" : label;
    stages[key] = (stages[key] || 0) + 1;
  }

  // ---- Weekly signup cohorts (last 8 weeks, ANALYTICS_TZ calendar) ----
  // Day 0 = signup day. A user is "mature" once day 8 has started (days 0-7 are
  // complete). "Ever" columns have no window.
  // Within-7-day activation uses first-use timestamps (firstAiAt, firstExportAt),
  // written only going forward. A timestamp is valid only if it is not before the
  // code that writes it existed, not before the user's signup (60 s clock skew),
  // and not in the future. The comparison cohort is users created after the
  // earliest valid timestamp observed: that bounds when the writers were live,
  // but it does not prove every event was written: a race or a lost beacon can
  // drop both the flag and the timestamp. So per user: a valid timestamp in days
  // 0-7 = activation recorded; a flag (aiUsed / exported) with no valid timestamp
  // = timing unknown; otherwise = no recorded event (NOT a proven non-event).
  // The only rate reported is recorded/eligible, a lower bound.
  const tsOk = (t, u) => Number.isFinite(t) && t > 0 && t <= now
    && tzDay(t) >= ANALYTICS_SINCE.firstUseTimestamps && t >= _createdMs(u, now) - 60000;
  let instrumentedSince = Infinity, invalidTimestamps = 0;
  for (const u of records) for (const f of ["firstAiAt", "firstExportAt"]) {
    if (u[f] == null) continue;
    const t = Number(u[f]);
    if (tsOk(t, u)) instrumentedSince = Math.min(instrumentedSince, t); else invalidTimestamps++;
  }
  const firstWeek = _weekStart(_dayOffset(today, -7 * 7));
  const cohorts = {};
  for (const u of records) {
    const d = cday(u); if (!d) continue;
    const wk = _weekStart(d); if (wk < firstWeek) continue;
    const c = cohorts[wk] || (cohorts[wk] = { week: wk, signups: 0, activated: 0, usedAi: 0, exported: 0,
      mature: 0, returnedD7: 0, returnUnknown: 0, returnApproximate: 0, d7TimedEligible: 0, activatedD7: 0, noRecordedEventD7: 0, activationUnknownD7: 0 });
    c.signups++;
    const exp = _hasExported(u);
    if (u.aiUsed) c.usedAi++;
    if (exp) c.exported++;
    if (u.aiUsed || exp) c.activated++;
    if (_dayOffset(d, 8) > today) continue;   // young: days 1-7 not complete yet
    c.mature++;
    const end = _dayOffset(d, 7);
    const days = Array.isArray(u.days) ? u.days : [];
    // days[] keeps the newest 60 active days and switched from UTC to NY on
    // dayBucketsInNY; when either could hide the window, the answer is unknown.
    const truncated = days.length >= 60 && days[0] > d;
    if (truncated || d < ANALYTICS_SINCE.dayBucketsInNY || d < ANALYTICS_SINCE.activityDays) c.returnUnknown++;
    else {
      if (days.some(x => x > d && x <= end)) c.returnedD7++;
      // Before a verified NY-bucket deploy, the days may still be UTC: activity
      // within a few hours of midnight can land one day off.
      const nyVerified = _deployStatus("dayBucketsInNY", now).verified;
      if (!nyVerified || d <= nyVerified) c.returnApproximate++;
    }
    if (_createdMs(u, now) > instrumentedSince) {
      c.d7TimedEligible++;
      const ai = Number(u.firstAiAt), ex = Number(u.firstExportAt);
      const aiOk = u.firstAiAt != null && tsOk(ai, u), exOk = u.firstExportAt != null && tsOk(ex, u);
      const inWin = (t) => tzDay(t) <= end;
      if ((aiOk && inWin(ai)) || (exOk && inWin(ex))) c.activatedD7++;
      else if ((u.aiUsed && !aiOk) || (exp && !exOk)) c.activationUnknownD7++;
      else c.noRecordedEventD7++;
    }
  }
  const cohortList = Object.values(cohorts).sort((a, b) => a.week.localeCompare(b.week)).map(c => {
    const retKnown = c.mature - c.returnUnknown;
    return {
      ...c,
      d7Eligible: retKnown,
      activationRate: _rate(c.activated, c.signups), exportRate: _rate(c.exported, c.signups),
      returnD7Rate: retKnown ? _rate(c.returnedD7, retKnown) : null,
      recordedActivationD7Share: c.d7TimedEligible ? _rate(c.activatedD7, c.d7TimedEligible) : null,   // lower bound
    };
  });
  const cohortMeta = {
    firstObservedTimestamp: instrumentedSince === Infinity ? null : instrumentedSince,
    invalidTimestamps,
    dayBucketsInNY: { codeDate: ANALYTICS_SINCE.dayBucketsInNY, deployVerified: _deployStatus("dayBucketsInNY", now).verified, deployDateInvalid: _deployStatus("dayBucketsInNY", now).invalid },
    definition: "Day 0 is the signup day in " + ANALYTICS_TZ + ". Mature = day 8 has started. Returned = an active day on days 1-7. Recorded activation in 7 days = a first AI use or export timestamp on days 0-7, for users created after the first observed first-use timestamp. The share is recorded / all such users, a lower bound: timing-unknown and no-record users may have activated.",
  };

  // ---- Outcomes: responses, not just wins ----
  const out = { since: _cohortStart("outcomes", now), respondents: 0, responses: 0, interview: 0, offer: 0, no: 0,
    exportersSince: 0, respondentsAmongExporters: 0, respondentsWithWin: 0 };
  for (const u of records) {
    const inDenominator = since(u, "outcomes") && _hasExported(u);
    if (inDenominator) out.exportersSince++;
    const w = Array.isArray(u.interviewWins) ? u.interviewWins : [];
    if (!w.length) continue;
    out.respondents++; out.responses += w.length;
    if (inDenominator) out.respondentsAmongExporters++;
    let win = false;
    for (const x of w) { if (x && ["interview", "offer", "no"].includes(x.outcome)) out[x.outcome]++; if (x && (x.outcome === "interview" || x.outcome === "offer")) win = true; }
    if (win) out.respondentsWithWin++;
  }
  // Numerator and denominator are the same population, so the rate cannot pass 100%.
  out.responseRateProxy = _rate(out.respondentsAmongExporters, out.exportersSince);
  // Win share among people who answered; null (not 0%) when nobody has answered.
  out.winShareOfRespondents = _rate(out.respondentsWithWin, out.respondents);
  out.note = "Asked after an export. Times the question was shown are not recorded, so exporters are the denominator proxy. No response is unknown, not a loss.";

  // ---- Consent (authoritative consent:<email> docs) vs profile mirrors ----
  const consent = { docs: consentDocs.length, marketing: 0, research: 0, testimonial_contact: 0, profileFollowupFlag: 0, flagWithoutConsent: 0 };
  const consentByEmail = new Map(consentDocs.map(c => [String(c.email || "").toLowerCase(), c]));
  for (const c of consentDocs) for (const k of CONSENT_CATEGORIES) if (c[k] && c[k].status === true) consent[k]++;
  for (const p of profiles) {
    if (p.testimonialFollowupEmail !== true) continue;
    consent.profileFollowupFlag++;
    const c = consentByEmail.get(String(p._email || "").toLowerCase());
    if (!c || !c.testimonial_contact || c.testimonial_contact.status !== true) consent.flagWithoutConsent++;
  }

  return {
    timezone: ANALYTICS_TZ, generatedAt: now,
    windows: {
      last7: [_dayOffset(today, -6), today], last30: [_dayOffset(today, -29), today],
      definition: "Calendar days in " + ANALYTICS_TZ + ", today included (today is partial).",
    },
    usersMissingCreatedAt: noCreated,
    coverage, onboardingSameCohort: { since: _cohortStart("onboardingCompleteEvent", now), lowerBound: !_deployStatus("onboardingCompleteEvent", now).verified, eligible: eligOC.length, answered: ocAnswered, eventRecorded: ocEvent },
    acquisition: acq, categories, stages, stagesRaw, cohorts: cohortList, cohortMeta, outcomes: out, consent,
    aggregateOnlyEvents: AGGREGATE_ONLY_EVENT_PREFIXES,
    since: ANALYTICS_SINCE,
  };
}

async function _readPrefixJSON(env, prefix, keepKey, keyList, limit) {
  const keys = keyList || await _listKeys(env, prefix);
  const out = [];
  const raws = await _kvGetMany(env, keys, limit);
  raws.forEach((raw, j) => {
    if (!raw) return;
    try { const v = JSON.parse(raw); if (v && typeof v === "object" && !Array.isArray(v)) { if (keepKey) v._key = keys[j]; out.push(v); } } catch {}
  });
  return out;
}

const ANALYTICS_AI_ACTIONS = ["tailor", "ats", "analyze", "improve", "cover-letter", "letter", "interview",
  "interview-feedback", "interview-kit", "assistant", "autopilot", "skills", "skill-gap", "salary", "win", "parse",
  "linkedin", "modernize"];
const ANALYTICS_FEATURE_NAMES = [
  "template_select", "section_visit", "version_restore", "version_save",
  "download_pdf", "export_gdoc", "export_print",
  "job_tracker_open", "job_tracker_save", "cover_letter_open",
  "interview_prep_open", "salary_open", "skill_gap_open",
  "resume_import", "referral_open", "feedback_open",
  "onboarding_complete",
];

async function adminAnalytics(req, env) {
  await requireAdmin(req, env);
  const now = Date.now();
  const DAY = 86400000;

  let total = 0, totalDownloads = 0;
  let signupsToday = 0, last7Signups = 0, last30Signups = 0, prev7Signups = 0;
  let everDownloaded = 0, exportedUsers = 0, dormant = 0, recordedAi = 0, recordedExport = 0, recordedAny = 0, recordedWithMalformed = 0, recordedBoth = 0, signalMalformed = 0, noSignalOld = 0, noSignalRecent = 0, noSignalUndated = 0;
  let usedAi = 0, activated = 0;   // activation = has used AI or exported at least once
  // Self-reported outcomes (logged at export): interviews and offers.
  let interviewUsers = 0, interviewEvents = 0, offerEvents = 0, winsLast30 = 0;
  // Retention / repeat usage (the metrics investors flagged as missing).
  let activeToday = 0, wau = 0, mau = 0, returning = 0, aiRepeat = 0, totalAiUses = 0;
  let aiCounted = 0, aiUsedNoCount = 0, aiCountNoFlag = 0;
  let returnEligible = 0, returnObserved = 0, returnUntracked = 0, returnLegacy = 0, returnUnknownCreated = 0, createdInvalid = 0;
  const createdClasses = { malformed: 0, future: 0, out_of_range: 0 };
  // Read-only legacy billing evidence (billing is retired; nothing is gated or charged).
  // Lets an admin see whether any pre-free accounts still carry Stripe or paid-plan data.
  const legacyBilling = { stripeLinked: 0, withSubscriptionId: 0, lifetimePlan: 0, premiumPeriodActive: 0 };
  const todayStr = tzDay(now);
  const W7 = _dayWindow(now, 7), W30 = _dayWindow(now, 30), WPREV7 = _dayWindow(now, 7, 7);

  // Pre-seed the last 30 report-zone calendar days to 0 so the sparkline is continuous
  // (calendar arithmetic: fixed 24h steps skip or repeat a date across DST changes).
  const signupsByDay = {};
  for (let i = 29; i >= 0; i--) {
    signupsByDay[_dayOffset(tzDay(now), -i)] = 0;
  }

  // Read all user records in parallel batches (fast + bounded), then aggregate.
  const attribution = {};
  const onbCategory = {};   // signup "What best describes you?" selection
  const channels = {};
  const channelsLast7 = {}, channelsLast30 = {};
  const attributionLast7 = {}, attributionLast30 = {};
  let usersWithChannel = 0, usersWithAttribution = 0;
  const geoCountry = {}, geoCity = {};
  const usersByFeature = {};   // distinct users who have used each AI feature at least once
  // Independent scans run concurrently, values in bulk reads (one operation per
  // 100 keys), so the request stays well under the per-invocation operation limit.
  const breakdownDays = [];
  for (let i = 29; i >= 0; i--) breakdownDays.push(_dayOffset(tzDay(now), -i));
  const counterKeys = new Set(["stats:pv:total", "stats:uv:total", "stats:ai:total", "stats:interview_wins"]);
  for (const day of breakdownDays) {
    for (const p of ["stats:uv:", "stats:pv:", "stats:ai:", "stats:feature:download_pdf:", "stats:feature:export_gdoc:", "stats:feature:export_print:",
      "stats:feature:template_select:", "stats:feature:cover_letter_open:", "stats:feature:interview_prep_open:"]) counterKeys.add(p + day);
  }
  for (const a of ANALYTICS_AI_ACTIONS) counterKeys.add(`stats:ai:action:${a}`);
  for (const f of ANALYTICS_FEATURE_NAMES) counterKeys.add(`stats:feature:${f}`);
  const counterList = [...counterKeys];
  const limit = _limiter(KV_PARALLEL);   // shared by this request's scans only
  const pCounters = _kvGetMany(env, counterList, limit).then(vals => new Map(counterList.map((k, i) => [k, vals[i]])));
  const pProfiles = _readAllProfileRecords(env, limit);
  const pOnboarding = _readPrefixJSON(env, "onboarding:", true, null, limit);
  const pJobs = _readPrefixJSON(env, "jobs:", false, null, limit);
  const pConsent = _readPrefixJSON(env, "consent:", false, null, limit);
  // Each is awaited below; this only stops a rejection from going unhandled when
  // an earlier await throws first (the request still fails with that error).
  for (const p of [pCounters, pProfiles, pOnboarding, pJobs, pConsent]) p.catch(() => {});
  const records = await _readAllUserRecords(env, limit);
  for (const u of records) {
    total++;
    const created = _createdMs(u, now);
    const cClass = _createdClass(u, now);
    if (cClass !== "ok" && cClass !== "missing") createdClasses[cClass]++;
    if (cClass === "malformed" || cClass === "future") createdInvalid++;
    const createdDay = created ? tzDay(created) : null;
    const in7 = W7.has(createdDay), in30 = W30.has(createdDay);
    if (u.attribution) {
      attribution[u.attribution] = (attribution[u.attribution] || 0) + 1;
      usersWithAttribution++;
      if (in7) attributionLast7[u.attribution] = (attributionLast7[u.attribution] || 0) + 1;
      if (in30) attributionLast30[u.attribution] = (attributionLast30[u.attribution] || 0) + 1;
    }
    // "other" splits into chosen-or-defaulted vs a hidden form default (not asked);
    // the stored value is unchanged.
    if (u.category) { const b = u.category === "other" ? _categoryBucket(u) : u.category; onbCategory[b] = (onbCategory[b] || 0) + 1; }
    if (u.firstTouch && u.firstTouch.ch) {
      channels[u.firstTouch.ch] = (channels[u.firstTouch.ch] || 0) + 1;
      usersWithChannel++;
      if (in7) channelsLast7[u.firstTouch.ch] = (channelsLast7[u.firstTouch.ch] || 0) + 1;
      if (in30) channelsLast30[u.firstTouch.ch] = (channelsLast30[u.firstTouch.ch] || 0) + 1;
    }
    if (u.geo && u.geo.country) {
      geoCountry[u.geo.country] = (geoCountry[u.geo.country] || 0) + 1;
      if (u.geo.city) {
        const key = u.geo.city + ", " + u.geo.country;
        geoCity[key] = (geoCity[key] || 0) + 1;
      }
    }
    if (u.aiFeatures) {
      for (const k in u.aiFeatures) {
        if ((Number(u.aiFeatures[k]) || 0) > 0) usersByFeature[k] = (usersByFeature[k] || 0) + 1;
      }
    }
    const dl = _adminExportCount(u) ?? 0;
    totalDownloads += dl;
    if (dl > 0) everDownloaded++;
    const hasExported = _hasExported(u);
    if (hasExported) exportedUsers++;
    if (u.aiUsed) usedAi++;
    if (u.aiUsed || hasExported) activated++;
    if (u.stripeCustomerId) legacyBilling.stripeLinked++;
    if (u.stripeSubscriptionId) legacyBilling.withSubscriptionId++;
    if (u.plan === "lifetime") legacyBilling.lifetimePlan++;
    if (u.plan === "premium" && (Number(u.currentPeriodEnd) || 0) * 1000 > now) legacyBilling.premiumPeriodActive++;

    // ---- Retention / repeat usage ----
    // `lastSeen`/`days`/`activeDayCount` come from touchActivity on /me, login, and AI use.
    const lastSeen = Number(u.lastSeen) || 0;
    const days = Array.isArray(u.days) ? u.days : [];
    // Active in window = an active calendar day (or lastSeen day) inside it.
    const lastSeenDay = lastSeen ? tzDay(lastSeen) : null;
    const seenInWindow = (set) => set.has(lastSeenDay) || days.some(d => set.has(d));
    if (days.includes(todayStr) || lastSeenDay === todayStr) activeToday++;
    if (seenInWindow(W7)) wau++;
    if (seenInWindow(W30)) mau++;
    // Recorded return rate: users created on/after the activity writer's code date whose
    // record holds a valid activeDayCount >= 1. The code date is not a deploy date and
    // writes can be lost, so tracking may have started after signup or missed days:
    // "returning" = 2+ recorded active days, and users below 2 are not proven
    // non-returners. Missing or invalid counts are untracked, not 0.
    const adc = u.activeDayCount;
    if (!created) returnUnknownCreated++;          // missing, malformed, future or unverified out-of-range: not legacy, not eligible
    else if (tzDay(created) < ANALYTICS_SINCE.activityDays) returnLegacy++;
    else {
      returnEligible++;
      if (typeof adc === "number" && Number.isSafeInteger(adc) && adc >= 1) { returnObserved++; if (adc >= 2) returning++; }
      else returnUntracked++;
    }
    // Repeat AI use is measured only over users whose record carries a valid
    // aiUseCount >= 1 (the observed cohort), so numerator and denominator come
    // from the same field. aiUsed without a count (legacy records, or a lost
    // write) is reported separately, never assumed to be 0 or 1 uses.
    const rawCount = u.aiUseCount;
    const aiCount = typeof rawCount === "number" && Number.isSafeInteger(rawCount) && rawCount > 0 ? rawCount : 0;
    if (aiCount) {
      aiCounted++; totalAiUses += aiCount;
      if (aiCount >= 2) aiRepeat++;   // used AI more than once = repeat value, not one-and-done
      if (!u.aiUsed) aiCountNoFlag++;
    } else if (u.aiUsed) aiUsedNoCount++;
    if (created) {
      if (createdDay === todayStr) signupsToday++;
      if (in7) last7Signups++;
      else if (WPREV7.has(createdDay)) prev7Signups++;
      if (in30) last30Signups++;
      const day = tzDay(created);
      if (day in signupsByDay) signupsByDay[day]++;
    }
    // Dormant: joined more than 7 days ago and has neither used AI nor exported.
    // Legacy dormant (unchanged): truthy-signal test, account > 7 x 24 h old.
    if (created && now - created > 7 * DAY && !u.aiUsed && !hasExported) dormant++;
    // Strict recorded-signal split. Writers only ever store aiUsed === true and numeric
    // counters, so absence means "no recorded signal" (uses before the writers existed,
    // admin/test calls and lost writes are not recorded), never proof of no action.
    const sig = _activationSignals(u);
    if (sig.ai === "yes") recordedAi++;
    if (sig.exp === "yes") recordedExport++;
    if (sig.ai === "yes" && sig.exp === "yes") recordedBoth++;
    if (sig.ai === "yes" || sig.exp === "yes") { recordedAny++; if (sig.anyBad) recordedWithMalformed++; }
    else if (sig.ai === "bad" || sig.exp === "bad") signalMalformed++;
    else {
      const cls = _createdClass(u, now);
      if (cls !== "ok") noSignalUndated++;
      else if (now - u.createdAt > 7 * DAY) noSignalOld++;
      else noSignalRecent++;
    }

    // Interview / offer outcomes the user self-reported at export. `interviewWins`
    // is [{outcome:'interview'|'offer'|'no', ts}]; count real wins only.
    if (Array.isArray(u.interviewWins) && u.interviewWins.length) {
      let hasWin = false;
      for (const w of u.interviewWins) {
        if (w.outcome === "interview") { interviewEvents++; hasWin = true; }
        else if (w.outcome === "offer") { offerEvents++; hasWin = true; }
        else continue;
        if (w.ts && (now / 1000 - Number(w.ts)) <= 30 * 86400) winsLast30++;
      }
      if (hasWin) interviewUsers++;
    }
  }

  const avgDownloads = total ? Math.round((totalDownloads / total) * 10) / 10 : 0;
  // Retention rates. returnRate = share of all users who came back on a 2nd day.
  // No users / no monthly actives: the rate is undefined (null), not 0%.
  const returnRate = returnObserved ? Math.round((returning / returnObserved) * 1000) / 10 : null;
  const aiRepeatRate = aiCounted ? Math.round((aiRepeat / aiCounted) * 1000) / 10 : null;
  const stickiness = mau ? Math.round((wau / mau) * 1000) / 10 : null;   // WAU/MAU
  const avgAiPerUser = aiCounted ? Math.round((totalAiUses / aiCounted) * 10) / 10 : null;
  // Activation = signed-up users who actually reached a value moment (used any AI
  // feature OR exported a resume). The number to watch to know onboarding is working.
  const activationRate = total ? Math.round((activated / total) * 1000) / 10 : null;
  // Week-over-week signup momentum (last 7d vs the 7 days before that).
  // signupTrend keeps its original shape for any existing consumer (the endpoint has
  // no versioned schema): DEPRECATED, because at a zero prior window it is a sentinel
  // (100 or 0), not a percent change. Use signupTrendPct (null when undefined) with
  // signupTrendBasis instead. Both compare dated signups in calendar windows only.
  const signupTrend = prev7Signups ? Math.round(((last7Signups - prev7Signups) / prev7Signups) * 100) : (last7Signups ? 100 : 0);
  const signupTrendPct = prev7Signups ? Math.round(((last7Signups - prev7Signups) / prev7Signups) * 100) : null;
  const signupTrendBasis = prev7Signups ? "percent" : last7Signups ? "prior_zero" : "both_zero";

  // Anonymous website traffic (from the page-view beacon in js/theme.js).
  const counters = await pCounters;
  const num = async (key) => parseInt((counters.has(key) ? counters.get(key) : await env.HIREFLOW_KV.get(key)) || "0", 10) || 0;
  // num() reads a missing or malformed counter as 0 (or a parseInt prefix). For the
  // admin's presentation only, classify each counter against the writer contract
  // (bump() stores String(n + 1): plain non-negative decimal integers):
  // "absent" = no key, "valid" = contract value (0 allowed), "invalid" = anything else.
  const counterStatus = (key) => {
    const raw = counters.has(key) ? counters.get(key) : null;
    if (raw == null) return "absent";
    return typeof raw === "string" && /^(0|[1-9]\d{0,15})$/.test(raw) && Number.isSafeInteger(Number(raw)) ? "valid" : "invalid";
  };
  const statusMap = (keys) => { const out = {}; for (const [name, key] of keys) { const st = counterStatus(key); if (st !== "absent") out[name] = st; } return out; };
  const pageViews = await num("stats:pv:total");
  const visitors = await num("stats:uv:total");
  const pageViewsToday = await num(`stats:pv:${todayStr}`);
  const visitorsToday = await num(`stats:uv:${todayStr}`);
  let pageViewsLast7 = 0;
  const pvByDay = {};
  for (let i = 6; i >= 0; i--) {
    const day = _dayOffset(tzDay(now), -i);
    const v = await num(`stats:pv:${day}`);
    pvByDay[day] = v; pageViewsLast7 += v;
  }

  // AI feature usage (real successful uses, from _bumpAiUsage on the /ai/ endpoints).
  const aiUses = await num("stats:ai:total");
  const aiToday = await num(`stats:ai:${todayStr}`);
  let aiLast7 = 0;
  for (let i = 6; i >= 0; i--) {
    aiLast7 += await num(`stats:ai:${_dayOffset(tzDay(now), -i)}`);
  }
  const aiByAction = {};
  for (const a of ANALYTICS_AI_ACTIONS) {
    const v = await num(`stats:ai:action:${a}`);
    if (v) aiByAction[a] = v;
  }

  // Non-AI feature usage counters (from /track beacon).
  const featureUsage = {};
  for (const f of ANALYTICS_FEATURE_NAMES) {
    const v = await num(`stats:feature:${f}`);
    if (v) featureUsage[f] = v;
  }
  // Template variants share a prefix with daily template_select counters. Read the
  // actual variant keys so new templates appear automatically, while excluding the
  // YYYY-MM-DD daily counters.
  const templateKeys = [];
  let templateCursor;
  do {
    const page = await env.HIREFLOW_KV.list({ prefix: "stats:feature:template_select:", cursor: templateCursor });
    for (const key of page.keys) {
      const variant = key.name.slice("stats:feature:template_select:".length);
      // Skip daily totals (YYYY-MM-DD) and per-variant daily keys (harvard:YYYY-MM-DD).
      if (!/^\d{4}-\d{2}-\d{2}$/.test(variant) && !variant.includes(":")) templateKeys.push({ name: key.name, variant });
    }
    templateCursor = page.list_complete ? undefined : page.cursor;
  } while (templateCursor);
  // Aggregate-only variant counters (no per-user data): which path produced a
  // PDF, and which template a file was exported from. Started 2026-12-28.
  const variantCounts = async (event) => {
    const out = {};
    let cur;
    do {
      const page = await env.HIREFLOW_KV.list({ prefix: `stats:feature:${event}:`, cursor: cur });
      const keep = page.keys.map(k => k.name).filter(n => { const v = n.slice(`stats:feature:${event}:`.length); return !/^\d{4}-\d{2}-\d{2}$/.test(v) && !v.includes(":"); });
      const vals = (await _kvGetMany(env, keep, limit)).map(raw => parseInt(raw || "0", 10) || 0);
      keep.forEach((n, i) => { if (vals[i]) out[n.slice(`stats:feature:${event}:`.length)] = vals[i]; });
      cur = page.list_complete ? undefined : page.cursor;
    } while (cur);
    return out;
  };
  const [pdfPath, templateExports] = await Promise.all([variantCounts("download_pdf"), variantCounts("export_template")]);
  const templatePicks = {};
  (await _kvGetMany(env, templateKeys.map(t => t.name), limit)).forEach((raw, index) => {
    const value = parseInt(raw || "0", 10) || 0;
    if (value) templatePicks[templateKeys[index].variant] = value;
  });
  // 7-day feature activity for key actions.
  const featureLast7 = {};
  for (const f of ["download_pdf", "export_gdoc", "template_select", "cover_letter_open", "interview_prep_open"]) {
    let total7 = 0;
    for (let i = 6; i >= 0; i--) {
      const day = _dayOffset(tzDay(now), -i);
      total7 += await num(`stats:feature:${f}:${day}`);
    }
    if (total7) featureLast7[f] = total7;
  }
  // Status of a daily counter over the last 7 days: "invalid" if any day's value
  // breaks the writer contract, else "valid" if any day exists, else "absent"
  // (no event recorded: either no use or nothing recording).
  const window7Days = (prefix) => {
    const c = { valid: 0, absent: 0, invalid: 0 };
    for (let i = 6; i >= 0; i--) c[counterStatus(prefix + _dayOffset(tzDay(now), -i))]++;
    return c;
  };
  const window7Status = (prefix) => {
    let st = "absent";
    for (let i = 6; i >= 0; i--) {
      const s = counterStatus(prefix + _dayOffset(tzDay(now), -i));
      if (s === "invalid") return "invalid";
      if (s === "valid") st = "valid";
    }
    return st;
  };
  // Per-user feature breadth: count users who have used each non-AI feature.
  const usersByNonAiFeature = {};
  for (const u of records) {
    if (!u.features) continue;
    for (const k in u.features) {
      if (k === "export_template") continue;
      if ((Number(u.features[k]) || 0) > 0) usersByNonAiFeature[k] = (usersByNonAiFeature[k] || 0) + 1;
    }
  }

  // ---- Profile onboarding (company, role, aggregate opt-in, email consent) ----
  // These fields are stored under profile:<email>, rather than user:<email>.
  // Keys are user-typed text: null-prototype maps so "constructor" or "__proto__" count like any name.
  const profileCompanies = Object.create(null);
  const profileRoles = Object.create(null);
  let profileCompanyOptInCount = 0;
  let profileEmailConsentCount = 0;
  let profileHasCompany = 0;
  let profileHasRole = 0;
  let profileCompaniesNotOptedIn = 0;
  const PROFILE_MIN_GROUP = 3;   // groups smaller than this are dropped (k-anonymity)
  const profiles = await pProfiles;
  for (const profile of profiles) {
    const company = typeof profile.company === "string" ? profile.company.trim().toLowerCase() : "";
    // Role is entered in several places: Account (role), dashboard and Profile
    // (targetRole / currentRole). Read whichever is set; nothing is rewritten.
    const roleRaw = [profile.role, profile.targetRole, profile.currentRole].find(v => typeof v === "string" && v.trim());
    const role = roleRaw ? roleRaw.trim().toLowerCase() : "";
    if (company) {
      profileHasCompany++;
      // Company names are shown only for profiles that opted in to aggregate display.
      if (profile.companyAggregateOptIn === true) profileCompanies[company] = (profileCompanies[company] || 0) + 1;
      else profileCompaniesNotOptedIn++;
    }
    if (role) {
      profileHasRole++;
      profileRoles[role] = (profileRoles[role] || 0) + 1;
    }
    if (profile.companyAggregateOptIn === true) profileCompanyOptInCount++;
    if (profile.testimonialFollowupEmail === true) profileEmailConsentCount++;
  }
  const _minGroup = (counts) => {
    let suppressed = 0;
    const kept = Object.create(null);
    for (const k in counts) { if (counts[k] >= PROFILE_MIN_GROUP) kept[k] = counts[k]; else suppressed += counts[k]; }
    return [kept, suppressed];
  };
  const [profileCompaniesShown, profileCompaniesSuppressed] = _minGroup(profileCompanies);
  const [profileRolesShown, profileRolesSuppressed] = _minGroup(profileRoles);

  // ---- Onboarding selections ----------------------------------------------
  // What users pick during the first-run flow. `category` + `attribution` come
  // from the signup form (aggregated above); stage/challenge/heardFrom come from
  // the 3-question onboarding overlay, stored under onboarding:<email>.
  const onbStage = {}, onbChallenge = {}, onbHeardFrom = {};
  const onbSeniority = {}, onbLocation = {}, onbTemplate = {};
  let onbAnswered = 0, onbHasRole = 0;
  const onboardingRecs = [];
  for (const rec of await pOnboarding) {
    const { _key, ...r } = rec;
    onboardingRecs.push({ ...r, email: _key.slice("onboarding:".length) });
    onbAnswered++;
    if (r.stage)      onbStage[r.stage]           = (onbStage[r.stage] || 0) + 1;
    if (r.challenge)  onbChallenge[r.challenge]   = (onbChallenge[r.challenge] || 0) + 1;
    if (r.heardFrom)  onbHeardFrom[r.heardFrom]   = (onbHeardFrom[r.heardFrom] || 0) + 1;
    if (r.seniority)  onbSeniority[r.seniority]   = (onbSeniority[r.seniority] || 0) + 1;
    if (r.location)   onbLocation[r.location]     = (onbLocation[r.location] || 0) + 1;
    if (r.template)   onbTemplate[r.template]     = (onbTemplate[r.template] || 0) + 1;
    if (r.targetRole) onbHasRole++;
  }
  // ---- Job tracker usage --------------------------------------------------
  // Jobs live under their own KV key (jobs:<email>), not on the user record, so
  // count distinct users with at least one saved job plus the total jobs tracked.
  let jobTrackerUsers = 0, jobTrackerJobsTotal = 0;
  for (const d of await pJobs) {
    const arr = Array.isArray(d.jobs) ? d.jobs : [];
    if (arr.length) { jobTrackerUsers++; jobTrackerJobsTotal += arr.length; }
  }
  const outcomes = {
    interviewUsers, interviewEvents, offerEvents,
    winsTotal: interviewEvents + offerEvents, winsLast30,
    winGlobalCounter: await num("stats:interview_wins"),
    jobTrackerUsers, jobTrackerJobsTotal,
    jobTrackerOpens: featureUsage.job_tracker_open || 0,
    jobTrackerSaves: featureUsage.job_tracker_save || 0,
    interviewPrepUsers: usersByNonAiFeature.interview_prep_open || 0,
  };

  const onboarding = {
    totalUsers: total,
    answered: onbAnswered,
    category: onbCategory,
    attribution,
    stage: onbStage,
    challenge: onbChallenge,
    heardFrom: onbHeardFrom,
    seniority: onbSeniority,
    location: onbLocation,
    template: onbTemplate,
    hasRole: onbHasRole,
    // Display-only merge of renamed stage options; `stage` above stays raw.
    stageNormalized: Object.entries(onbStage).reduce((o, [k, v]) => {
      const label = STAGE_ALIASES[k] || k, key = STAGE_RETIRED.has(label) ? label + " (retired option)" : label;
      o[key] = (o[key] || 0) + v; return o; }, {}),
    stageAliasesMerged: Object.fromEntries(Object.entries(onbStage).filter(([k]) => STAGE_ALIASES[k])),
    // Profile onboarding (company, role, aggregate opt-in, email consent)
    profile: {
      totalUsers: total,
      hasCompany: profileHasCompany,
      hasRole: profileHasRole,
      companyOptInCount: profileCompanyOptInCount,
      emailConsentCount: profileEmailConsentCount,
      topCompanies: profileCompaniesShown,
      topRoles: profileRolesShown,
      companiesMinGroup: PROFILE_MIN_GROUP,
      companiesSuppressed: profileCompaniesSuppressed,
      rolesSuppressed: profileRolesSuppressed,
      companiesNotOptedIn: profileCompaniesNotOptedIn,
    },
  };

  // ---- Daily breakdown (last 30 days) --------------------------------------
  // One row per day: new signups, visitors, AI uses, and exports. Signups come
  // from the per-user createdAt map built above; the rest read their own per-day
  // KV counters (stats:uv/pv/ai/feature:<name>:<day>). Reads are batched so the
  // whole table is one fast parallel pass. Newest day last (chronological).
  const dailyBreakdown = await Promise.all(breakdownDays.map(async (day) => {
    const [visitors, pageviews, aiUses, pdf, gdoc, print] = await Promise.all([
      num(`stats:uv:${day}`),
      num(`stats:pv:${day}`),
      num(`stats:ai:${day}`),
      num(`stats:feature:download_pdf:${day}`),
      num(`stats:feature:export_gdoc:${day}`),
      num(`stats:feature:export_print:${day}`),
    ]);
    return {
      day,
      signups: signupsByDay[day] || 0,
      visitors, pageviews, aiUses,
      exports: pdf + gdoc + print,
      // Additive: the three components behind exports, from the same snapshot read.
      exportCounts: { pdf, gdoc, print },
      // Additive: exports (legacy, unchanged) can fall outside the safe-integer range, and so
      // may be inexact, even when every part is valid.
      exportsSafe: Number.isSafeInteger(pdf + gdoc + print),
      // num() reads absent and malformed counters as 0; status says which it was.
      // Writers only create a day key on its first event, so "absent" = no event
      // recorded that day (none happened, or nothing was recording).
      status: { visitors: counterStatus(`stats:uv:${day}`), aiUses: counterStatus(`stats:ai:${day}`),
        // exports = pdf + gdoc + print, each its own daily counter.
        exportParts: { pdf: counterStatus(`stats:feature:download_pdf:${day}`), gdoc: counterStatus(`stats:feature:export_gdoc:${day}`), print: counterStatus(`stats:feature:export_print:${day}`) } },
    };
  }));

  // ---- Visitor geo (anonymous pageview-level, from trackPageview) -----------
  // Read all-time country totals and last-7-day country totals. City totals are
  // all-time only (daily city keys would be too many). KV list is bounded by the
  // number of distinct countries/cities seen, which is small.
  const visitorGeoCountry = {};
  const visitorGeoCountryLast7 = {};
  const visitorGeoCity = {};
  {
    // Filter key names first: the prefixes also hold one key per country/city
    // per day, which must not be read just to be discarded.
    const last7Days = new Set(breakdownDays.slice(-7));
    const [ckeys, cykeys] = await Promise.all([_listKeys(env, "stats:pv:geo:country:"), _listKeys(env, "stats:pv:geo:city:")]);
    const cAll = [], c7 = [];
    for (const name of ckeys) {
      const suffix = name.slice("stats:pv:geo:country:".length);
      if (suffix.length === 2) cAll.push(name);
      else if (/^[A-Z0-9]{2}:\d{4}-\d{2}-\d{2}$/i.test(suffix) && last7Days.has(suffix.slice(3))) c7.push(name);
    }
    const cyAll = cykeys.filter(name => !/\d{4}-\d{2}-\d{2}$/.test(name));
    const [cAllV, c7V, cyAllV] = await Promise.all([_kvGetMany(env, cAll, limit), _kvGetMany(env, c7, limit), _kvGetMany(env, cyAll, limit)]);
    const n = (raw) => parseInt(raw || "0", 10) || 0;
    cAll.forEach((name, i) => { const v = n(cAllV[i]); if (v) visitorGeoCountry[name.slice("stats:pv:geo:country:".length)] = v; });
    c7.forEach((name, i) => {
      const v = n(c7V[i]); if (!v) return;
      const cc = name.slice("stats:pv:geo:country:".length, "stats:pv:geo:country:".length + 2);
      if (cc in visitorGeoCountry) visitorGeoCountryLast7[cc] = (visitorGeoCountryLast7[cc] || 0) + v;
    });
    cyAll.forEach((name, i) => { const v = n(cyAllV[i]); if (v) visitorGeoCity[name.slice("stats:pv:geo:city:".length)] = v; });
  }

  return {
    total, totalDownloads, avgDownloads,
    signupsToday, last7Signups, last30Signups, prev7Signups, signupTrend, signupTrendPct, signupTrendBasis,
    // Accounts whose createdAt is missing/malformed/future/out of range sit in no
    // window; unreadable = listed user keys with no parseable record.
    undatedAccounts: returnUnknownCreated, userRecordsUnreadable: records.unreadable || 0,
    everDownloaded, exportedUsers, activationRate, dormant,
    // Additive: strict recorded-signal breakdown (see _activationSignals).
    activationSignals: { recordedAi, recordedExport, recordedAny, recordedBoth, recordedWithMalformed, signalMalformed, noSignalOld, noSignalRecent, noSignalUndated },
    usedAi, activated,
    // Retention / repeat usage
    activeToday, wau, mau, returning, returnRate, stickiness,
    returnEligible, returnObserved, returnUntracked, returnLegacy, returnUnknownCreated, createdInvalid, createdClasses,
    // returnRate = returning / returnObserved (see the cohort above). WAU/MAU = users
    // with a recorded active day, or lastSeen, in the last 7 / 30 report-zone days.
    activityCodeDate: ANALYTICS_SINCE.activityDays, reportTimezone: ANALYTICS_TZ,
    reportDay: tzDay(now),   // additive: the report-zone day dailyBreakdown ends on
    aiRepeat, aiRepeatRate, avgAiPerUser, totalAiUses, aiCounted, aiUsedNoCount, aiCountNoFlag,
    // Read-only legacy billing evidence; billing itself is retired.
    legacyBilling,
    signupsByDay, dailyBreakdown, attribution, attributionLast7, attributionLast30, onboarding,
    channels, channelsLast7, channelsLast30,
    channelCoverage: { total, withChannel: usersWithChannel, withAttribution: usersWithAttribution,
      channelRate: total ? Math.round((usersWithChannel / total) * 1000) / 10 : 0,
      attributionRate: total ? Math.round((usersWithAttribution / total) * 1000) / 10 : 0 },
    geoCountry, geoCity,
    visitorGeo: { country: visitorGeoCountry, countryLast7: visitorGeoCountryLast7, city: visitorGeoCity },
    pageViews, visitors, pageViewsToday, visitorsToday, pageViewsLast7, pvByDay,
    aiUses, aiToday, aiLast7, aiByAction, usersByFeature,
    featureUsage, templatePicks, featureLast7, usersByNonAiFeature,
    pdfPath, templateExports,
    // Site-wide event counters (read-modify-write, so concurrent bumps can lose
    // increments) versus per-user records. Which counter keys exist at all:
    // Status per counter key ("valid" | "invalid"; absent keys are omitted).
    counterMeta: {
      aiTotal: counterStatus("stats:ai:total"),
      aiActions: statusMap(ANALYTICS_AI_ACTIONS.map(a => [a, `stats:ai:action:${a}`])),
      features: statusMap(ANALYTICS_FEATURE_NAMES.map(f => [f, `stats:feature:${f}`])),
      // Git commit days of the writers, not deploy dates: they do not prove when
      // production started counting or that history since then is complete.
      aiCodeDate: ANALYTICS_SINCE.activityDays,       // stats:ai:*, aiFeatures, aiUseCount
      featureCodeDate: ANALYTICS_SINCE.featureEvents, // stats:feature:* and user.features
      last7Features: ["download_pdf", "export_gdoc", "template_select", "cover_letter_open", "interview_prep_open"],
      last7: Object.fromEntries(["download_pdf", "export_gdoc", "template_select", "cover_letter_open", "interview_prep_open", "export_print"]
        .map(f => [f, window7Status(`stats:feature:${f}:`)])),
      // Additive: per-day status counts behind each window status (sum to 7).
      // Additive: featureLast7 sums are kept as before (legacy consumers); this lists the keys
      // whose 7-day sum is outside the safe-integer range (above 2^53 - 1) and so may be inexact.
      last7Unsafe: Object.keys(featureLast7).filter(f => !Number.isSafeInteger(featureLast7[f])),
      last7Days: Object.fromEntries(["download_pdf", "export_gdoc", "template_select", "cover_letter_open", "interview_prep_open", "export_print"]
        .map(f => [f, window7Days(`stats:feature:${f}:`)])),
    },
    outcomes,
    quality: _analyticsQuality({ records, profiles, onboardingRecs, consentDocs: await pConsent, now }),
  };
}

async function _sha256Hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("");
}

// Removes the account and resume (unchanged scope). Requires the admin to retype
// the exact email server-side, refuses unknown accounts, and writes an audit row
// (actor + hashed target, no raw email). Reports which related records remain.
// The storage key adminDeleteUser targets for an email (null if there is none).
function _deleteKeyFor(email) {
  const k = typeof email === "string" ? email.trim().toLowerCase() : "";
  return k ? `user:${k}` : null;
}
// deleteRef = digest of the exact storage key. It only lets the endpoint detect a request
// with no ref (an older admin page) or a ref for a different key than the one the typed
// email maps to (e.g. a corrupt row showing another account's email). It is unkeyed and
// derivable from the email, so it is not a version token, proof of origin, authorization
// or a secret, and it cannot detect an account deleted and recreated at the same key.
const _HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, "0"));
async function _deleteRef(storageKey) {   // first 8 bytes of SHA-256, hex (only those are encoded)
  const b = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode("delete-ref:" + storageKey)));
  let h = ""; for (let i = 0; i < 8; i++) h += _HEX[b[i]];
  return h;
}
async function adminDeleteUser(req, env) {
  const actor = await requireAdmin(req, env);   // any admin (not super-only) can delete users
  const body = await req.json().catch(() => ({}));
  const key = String(body.email || "").trim().toLowerCase();
  if (!key) throw err(400, "Email required");
  if (String(body.confirm || "").trim().toLowerCase() !== key) throw err(400, "Type the account email exactly to confirm");
  // Precondition, checked before any read, audit or delete (see _deleteRef for its limits).
  if (typeof body.ref !== "string" || !body.ref) throw err(428, "This admin page is out of date. Reload it, then delete again.");
  if (body.ref !== await _deleteRef(`user:${key}`)) throw err(409, "This row does not match that account. Reload the directory and try again.");
  // A leftover resume from an earlier partial delete is still deletable, so a
  // retry can finish the job.
  const [hasUser, hasResume] = await Promise.all([env.HIREFLOW_KV.get(`user:${key}`), env.HIREFLOW_KV.get(`resume:${key}`)]);
  if (!hasUser && !hasResume) throw err(404, "No account with that email");
  // Fail closed (before any audit or delete) if the record at this key names a
  // different identity, e.g. a corrupt or swapped record listed under another email.
  if (hasUser) {
    let rec = null; try { rec = JSON.parse(hasUser); } catch {}
    if (!rec || typeof rec !== "object" || Array.isArray(rec) || _deleteKeyFor(rec.email) !== `user:${key}`)
      throw err(409, "This account record does not match its email; not deleted");
  }
  const retained = [];
  for (const prefix of ["profile", "onboarding", "jobs", "consent"]) {
    if (await env.HIREFLOW_KV.get(`${prefix}:${key}`)) retained.push(prefix);
  }
  const now = Date.now();
  const targetHash = (await _sha256Hex(key)).slice(0, 16);
  // Audit first: if this write fails, nothing is deleted.
  const auditKey = `audit:admin:${now}:delete_user:${targetHash}`;
  const audit = { action: "delete_user", at: now, actor: actor.email || null, actorRole: actor.role || null,
    targetHash, scope: ["user", "resume"], retained, outcome: "started" };
  await env.HIREFLOW_KV.put(auditKey, JSON.stringify(audit));
  // Resume first, account last: if a step fails, the account still exists and
  // the same confirmed request can be retried.
  const steps = [];
  for (const [name, present] of [["resume", hasResume], ["user", hasUser]]) {
    if (!present) { steps.push({ name, result: "absent" }); continue; }
    try { await env.HIREFLOW_KV.delete(`${name}:${key}`); steps.push({ name, result: "deleted" }); }
    catch (e) { steps.push({ name, result: "failed" }); break; }
  }
  const failed = steps.some(x => x.result === "failed") || steps.length < 2;
  const outcome = failed ? "partial" : "completed";
  // Separate key: KV allows one write per key per second.
  let auditRecorded = true;
  try { await env.HIREFLOW_KV.put(`${auditKey}:${outcome}`, JSON.stringify({ ...audit, outcome, steps, finishedAt: Date.now() })); }
  catch { auditRecorded = false; }
  if (failed) {
    const e = err(500, "Delete did not finish (" + steps.map(x => x.name + ": " + x.result).join(", ") + "). Retry to complete it."
      + (auditRecorded ? "" : " The outcome audit entry was not saved either."));
    e.details = { partial: true, steps, auditKey, auditRecorded };
    throw e;
  }
  return { ok: true, email: key, deleted: steps.filter(x => x.result === "deleted").map(x => x.name), steps, retained, auditKey, auditRecorded };
}

async function adminSetAIDisabled(req, env) {
  await requireAdmin(req, env, true);
  const { minutes } = await req.json();
  const m = parseInt(minutes, 10);
  if (m && m > 0) {
    const until = Math.floor(Date.now()/1000) + (m * 60);
    await env.HIREFLOW_KV.put("system:ai_disabled_until", String(until));
    return { ok: true, aiDisabledUntil: until };
  }
  await env.HIREFLOW_KV.delete("system:ai_disabled_until");
  return { ok: true, aiDisabledUntil: null };
}

async function adminSetMaintenance(req, env) {
  await requireAdmin(req, env, true);
  const { minutes } = await req.json();
  const m = parseInt(minutes, 10);
  if (m && m > 0) {
    const until = Math.floor(Date.now()/1000) + (m * 60);
    await env.HIREFLOW_KV.put("system:maintenance_until", String(until));
    return { ok: true, maintenanceUntil: until };
  }
  await env.HIREFLOW_KV.delete("system:maintenance_until");
  return { ok: true, maintenanceUntil: null };
}

async function adminSetAdminAccess(req, env) {
  await requireAdmin(req, env, true);
  const { enabled } = await req.json();
  if (enabled === false) {
    await env.HIREFLOW_KV.put("system:admin_disabled", "1");
  } else {
    await env.HIREFLOW_KV.delete("system:admin_disabled");
  }
  return { ok: true, adminEnabled: enabled !== false };
}

async function adminExcludedIps(req, env) {
  await requireAdmin(req, env);
  const callerIp = req.headers.get("CF-Connecting-IP") || "";
  if (req.method === "POST") {
    const { ips } = await req.json();
    const cleaned = (ips || "").split(",").map(s => s.trim()).filter(Boolean).join(",");
    await env.HIREFLOW_KV.put("config:excluded_ips", cleaned);
    return { ok: true, ips: cleaned, yourIp: callerIp };
  }
  const raw = (await env.HIREFLOW_KV.get("config:excluded_ips")) || "";
  return { ips: raw, yourIp: callerIp };
}

// ============ Resume ============
async function saveResume(req, env) {
  const payload = await authenticate(req, env);
  const { resume } = await req.json();
  await env.HIREFLOW_KV.put(`resume:${payload.email.toLowerCase()}`, JSON.stringify(resume));
  return { ok: true };
}
async function getResume(req, env) {
  const payload = await authenticate(req, env);
  const raw = await env.HIREFLOW_KV.get(`resume:${payload.email.toLowerCase()}`);
  return { resume: raw ? JSON.parse(raw) : null };
}

// ============ Authoritative PDF rendering ================================
// The editor's HTML preview is intentionally fast and local. Final PDFs are
// rendered by Cloudflare's pinned Chromium build so every user receives the same
// page breaks, fonts, and paper geometry regardless of their own browser.
const PDF_RENDER_TTL = 180;
const PDF_RENDER_MAX_BYTES = 350000;

function resumeForPdf(resume) {
  const clean = structuredClone(resume);
  delete clean.versions;
  delete clean.tailor;
  return clean;
}

function newRenderToken() {
  return bufToHex(crypto.getRandomValues(new Uint8Array(32)));
}

function pdfFilename(resume) {
  const name = String(resume && resume.personal && resume.personal.fullName || "resume")
    .trim().replace(/\s+/g, "_").replace(/[^\w-]/g, "");
  return (name || "resume") + "_Resume.pdf";
}

async function getResumeRenderSource(url, env) {
  const token = String(url.searchParams.get("token") || "");
  if (!/^[a-f0-9]{64}$/i.test(token)) throw err(404, "Render source not found");
  const raw = await env.HIREFLOW_KV.get(`resume-render:${token}`);
  if (!raw) throw err(404, "Render source expired");
  let stored;
  try { stored = JSON.parse(raw); } catch { throw err(404, "Render source not found"); }
  if (!stored || !stored.resume || typeof stored.resume !== "object") throw err(404, "Render source not found");
  return { resume: stored.resume };
}

async function renderResumePdf(req, env) {
  const payload = await authenticate(req, env);
  const body = await req.json().catch(() => ({}));
  const resume = body && body.resume;
  if (!resume || typeof resume !== "object" || Array.isArray(resume)) {
    return json({ error: "A resume is required" }, 400);
  }
  const renderResume = resumeForPdf(resume);
  const encoded = JSON.stringify(renderResume);
  if (encoded.length > PDF_RENDER_MAX_BYTES) {
    return json({ error: "This resume has too much content to render as a PDF. Use Print to save it through your browser, or trim nonessential text and try again.", code: "resume_too_large" }, 413);
  }
  if (!env.CF_BROWSER_RENDERING_ACCOUNT_ID || !env.CF_BROWSER_RENDERING_TOKEN) {
    return json({ error: "The secure PDF renderer is not enabled", code: "renderer_unavailable" }, 503);
  }

  const token = newRenderToken();
  await env.HIREFLOW_KV.put(`resume-render:${token}`, JSON.stringify({
    resume: renderResume,
    email: payload.email,
    createdAt: Date.now(),
  }), { expirationTtl: PDF_RENDER_TTL });

  const site = String(env.SITE_URL || "https://appliohq.com").replace(/\/$/, "");
  const rendererUrl = `${site}/resume-pdf.html?token=${token}`;
  const paper = renderResume.customize && renderResume.customize.paperSize === "A4" ? "A4" : "Letter";
  let upstream;
  try {
    upstream = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(env.CF_BROWSER_RENDERING_ACCOUNT_ID)}/browser-rendering/pdf`,
      {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${env.CF_BROWSER_RENDERING_TOKEN}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          url: rendererUrl,
          pdfOptions: { format: paper, printBackground: true, margin: { top: "0", right: "0", bottom: "0", left: "0" } },
        }),
      }
    );
  } catch {
    return json({ error: "The PDF renderer is temporarily unavailable", code: "renderer_unavailable" }, 503);
  }
  if (!upstream.ok) {
    return json({ error: "The PDF renderer could not finish this document", code: "renderer_failed" }, 502);
  }
  return new Response(upstream.body, {
    status: 200,
    headers: {
      ...SECURITY_HEADERS,
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${pdfFilename(resume)}"`,
    },
  });
}

// ============ Career profile (dashboard: goals, target role, win journal) ============
// Small per-user document that makes the copilot "know you" across devices. Kept
// separate from the resume so the dashboard can sync it independently.
async function getProfile(req, env) {
  const payload = await authenticate(req, env);
  const raw = await env.HIREFLOW_KV.get(`profile:${payload.email.toLowerCase()}`);
  return { profile: raw ? JSON.parse(raw) : null };
}
async function saveProfile(req, env) {
  const payload = await authenticate(req, env);
  const body = await req.json().catch(() => ({}));
  const profile = body && typeof body.profile === "object" && body.profile ? body.profile : {};
  // Guard against runaway size (the win journal is capped client-side, but be safe).
  // Headroom allows a small base64 avatar (resized to ~256px client-side).
  const str = JSON.stringify(profile);
  if (str.length > 250000) throw err(413, "Profile too large");
  await env.HIREFLOW_KV.put(`profile:${payload.email.toLowerCase()}`, str);
  return { ok: true };
}

// ============ Signup attribution ("where did you hear about us?") ============
// Stored on the user record so the admin analytics can aggregate the breakdown.
async function saveAttribution(req, env) {
  const payload = await authenticate(req, env);
  const body = await req.json().catch(() => ({}));
  const source = String(body.source || "").trim().slice(0, 40);
  const ft = body.firstTouch && typeof body.firstTouch === "object" ? body.firstTouch : null;
  if (!source && !ft) return { ok: false };
  const user = await getUser(env, payload.email).catch(() => null);
  if (user) {
    if (source && !user.attribution) { user.attribution = source; user.attributionAt = Date.now(); }
    if (ft && !user.firstTouch) {
      user.firstTouch = {
        ch: String(ft.ch || "").slice(0, 80),
        ref: String(ft.ref || "").slice(0, 500),
        lp: String(ft.lp || "").slice(0, 200),
        utm: ft.utm && typeof ft.utm === "object" ? ft.utm : undefined,
        cid: ft.cid && typeof ft.cid === "object" ? ft.cid : undefined,
        t: typeof ft.t === "number" ? ft.t : Date.now()
      };
    }
    await putUser(env, user);
  }
  return { ok: true };
}

// ============ Onboarding answers ============
// The mandatory first-run questionnaire (job-search stage, biggest challenge, and how
// they heard about us). Stored under onboarding:<email> for product analytics. The
// client fires this and does not block on it, so keep it simple and forgiving.
async function saveOnboardingAnswers(req, env) {
  const payload = await authenticate(req, env);
  const body = await req.json().catch(() => ({}));
  const clean = (v) => String(v == null ? "" : v).slice(0, 80);
  const answers = (body && typeof body.answers === "object" && body.answers) ? body.answers : body;
  const record = {
    email: payload.email.toLowerCase(),
    stage: clean(answers.stage),
    targetRole: clean(answers.targetRole),
    company: clean(answers.company),
    currentRole: clean(answers.currentRole),
    seniority: clean(answers.seniority),
    location: clean(answers.location),
    importChoice: clean(answers.importChoice),
    challenge: clean(answers.challenge),
    heardFrom: clean(answers.heardFrom),
    template: clean(answers.template),
    ts: Date.now(),
  };
  await env.HIREFLOW_KV.put(`onboarding:${payload.email.toLowerCase()}`, JSON.stringify(record));
  return { ok: true };
}

// ============================================================================
// Email consent + testimonial permission
// ----------------------------------------------------------------------------
// FOUR distinct classes of email, kept separate on purpose:
//   1. ESSENTIAL (transactional): verification, password reset, security notices,
//      receipts, account-status, user-requested actions. Always operational, never
//      requires consent, and MUST NOT carry promotional content. Not a category
//      below (there is nothing to opt out of).
//   2. MARKETING: product updates, offers, newsletters, career tips, re-engagement.
//   3. RESEARCH: feedback/survey/user-interview/early-testing invitations.
//   4. TESTIMONIAL_CONTACT: permission to *contact* someone about sharing their
//      experience. This is ONLY permission to reach out, it is NOT permission to
//      publish anything (see the testimonial approval flow further down).
//
// Categories 2-4 are strictly OPT-IN (unchecked by default, never a condition of
// using the account). Every consent change is written to a fast current-state doc
// (consent:<email>) for enforcement AND appended to an immutable audit log
// (consentlog:<email>:<ts>:<category>) that is never overwritten.
// ============================================================================

// The exact wording shown to users, versioned. Store this verbatim with each
// consent event so we can always prove what a user agreed to and when. Bump
// CONSENT_VERSION whenever any wording changes (old records keep their old text).
const CONSENT_VERSION = "2026-08-01";
const CONSENT_COPY = {
  marketing:           "Send me Applio career tips, product updates, and offers by email.",
  research:            "Contact me about feedback, research, or early product testing.",
  testimonial_contact: "Contact me about sharing my Applio experience as a testimonial or case study.",
};
const CONSENT_CATEGORIES = ["marketing", "research", "testimonial_contact"];

// Record a single consent decision: update the current-state doc AND append an
// immutable audit-log entry. status=false records a withdrawal (with its timestamp).
async function _recordConsent(env, email, category, status, source) {
  email = String(email || "").toLowerCase();
  if (!email || !CONSENT_CATEGORIES.includes(category)) return;
  const now = Date.now();
  const wording = CONSENT_COPY[category];
  let doc;
  try { doc = JSON.parse(await env.HIREFLOW_KV.get(`consent:${email}`) || "null"); } catch { doc = null; }
  doc = doc || { email };
  const entry = { status: !!status, ts: now, version: CONSENT_VERSION, wording, source: String(source || "").slice(0, 40) };
  if (!status) entry.withdrawnAt = now;   // explicit withdrawal timestamp
  doc[category] = entry;
  doc.updatedAt = now;
  await env.HIREFLOW_KV.put(`consent:${email}`, JSON.stringify(doc));
  // Append-only audit trail, one row per decision, keyed by timestamp+category so
  // history is preserved rather than overwritten.
  await env.HIREFLOW_KV.put(
    `consentlog:${email}:${now}:${category}`,
    JSON.stringify({ email, category, status: !!status, ts: now, version: CONSENT_VERSION, wording, source: entry.source })
  );
}

// THE enforcement gate. Any non-essential email job MUST call this and skip users
// whose category status is not explicitly true. Absence of a record = no consent.
async function hasConsent(env, email, category) {
  try {
    const doc = JSON.parse(await env.HIREFLOW_KV.get(`consent:${String(email).toLowerCase()}`) || "null");
    return !!(doc && doc[category] && doc[category].status === true);
  } catch { return false; }
}

// Apply the three optional consents captured on the signup form. We record ALL three
// (true if the box was checked, false if shown-and-left-unchecked) so the signup-time
// choice is fully auditable. source = "signup".
async function applySignupConsent(env, email, consent) {
  if (!consent || typeof consent !== "object") consent = {};
  for (const cat of CONSENT_CATEGORIES) {
    await _recordConsent(env, email, cat, consent[cat] === true, "signup");
  }
}

// Public: the current wording + version, so the signup form renders the exact text
// we store (guarantees the displayed and recorded wording match).
async function getConsentConfig() {
  return { version: CONSENT_VERSION, copy: CONSENT_COPY, categories: CONSENT_CATEGORIES };
}

// Authenticated: read the current consent state for the preferences page.
async function getConsent(req, env) {
  const payload = await authenticate(req, env);
  const email = payload.email.toLowerCase();
  let doc = {};
  try { doc = JSON.parse(await env.HIREFLOW_KV.get(`consent:${email}`) || "{}") || {}; } catch { doc = {}; }
  const state = {};
  for (const c of CONSENT_CATEGORIES) state[c] = !!(doc[c] && doc[c].status);
  return {
    email,
    version: CONSENT_VERSION,
    copy: CONSENT_COPY,
    state,
    // Essential email is always on and cannot be disabled; surfaced for clarity only.
    essential: { alwaysOn: true, description: "Account-critical emails (verification, password reset, security, receipts). These are never promotional and cannot be turned off." },
  };
}

// Authenticated: update one or more categories from the preferences page. Each change
// is recorded + audit-logged. Unsubscribes take effect immediately.
async function setConsent(req, env) {
  const payload = await authenticate(req, env);
  const email = payload.email.toLowerCase();
  const body = await req.json().catch(() => ({}));
  const updates = (body && typeof body.updates === "object" && body.updates) ? body.updates : {};
  const source = String(body.source || "preferences").slice(0, 40);
  for (const cat of CONSENT_CATEGORIES) {
    if (cat in updates) await _recordConsent(env, email, cat, updates[cat] === true, source);
  }
  return await getConsent(req, env);
}

// ---- Category-aware one-click unsubscribe -----------------------------------
// Stable, unguessable per-(email,category) token derived from JWT_SECRET.
async function consentUnsubToken(env, email, category) {
  return (await hmacHex(env.JWT_SECRET || "x", `unsub:${category}:${String(email).toLowerCase()}`)).slice(0, 32);
}

// ---- Outreach rate-limiting / duplicate prevention --------------------------
// Before sending any outreach in a category, confirm we haven't recently emailed
// this person in it. Prevents repeated/duplicate outreach across job runs.
async function canSendOutreach(env, email, category) {
  return !(await env.HIREFLOW_KV.get(`outreach_last:${category}:${String(email).toLowerCase()}`));
}
async function markOutreachSent(env, email, category, minDays) {
  await env.HIREFLOW_KV.put(
    `outreach_last:${category}:${String(email).toLowerCase()}`,
    String(Date.now()),
    { expirationTtl: Math.max(3600, (minDays || 7) * 86400) }
  );
}

// Required footer for any NON-ESSENTIAL commercial email: sender identity, a valid
// postal address, and a working one-click unsubscribe for THIS category. Transactional
// emails must never include this (they carry no promotional content and no unsub).
async function commercialEmailFooter(env, email, category) {
  const addr = env.MAILING_ADDRESS || "Applio";
  const base = env.API_BASE_URL || "https://hireflow-api.pritamavuthu7.workers.dev";
  const unsub = `${base}/unsubscribe?e=${encodeURIComponent(email)}&t=${await consentUnsubToken(env, email, category)}&c=${category}`;
  return `<hr style="border:0;border-top:1px solid #e9ebf1;margin:30px 0 14px;">
    <p style="color:#9aa0ad;font-size:12px;line-height:1.6;margin:0;">
      You're receiving this because you opted in to ${category.replace("_", " ")} emails from Applio.
      <a href="${unsub}" style="color:#9aa0ad;">Unsubscribe</a>takes effect immediately.<br>${addr}
    </p>`;
}

// ============================================================================
// Testimonial / case-study PUBLICATION approval
// ----------------------------------------------------------------------------
// CRITICAL RULE: a user's quote, name, title, company, photo, or outcome claim is
// NEVER publishable based on an email reply, marketing consent, or "testimonial_contact"
// permission. Those only allow us to ASK. Publication requires an explicit, itemized
// approval recorded here, naming exactly what may be published and on which channels.
// canPublishTestimonial() is the single gate; nothing should publish without it.
// ============================================================================
const TESTIMONIAL_CHANNELS = ["website", "social", "sales", "ads"];

async function getTestimonial(req, env) {
  const payload = await authenticate(req, env);
  const email = payload.email.toLowerCase();
  let doc = null;
  try { doc = JSON.parse(await env.HIREFLOW_KV.get(`testimonial:${email}`) || "null"); } catch { doc = null; }
  return { email, testimonial: doc || { status: "none" }, channels: TESTIMONIAL_CHANNELS };
}

// User submits their testimonial approval decision. Actions:
//   approve  -> explicit permission to publish the itemized content on named channels
//   revise   -> save changes but keep it unpublished/pending
//   decline  -> user declines to provide a testimonial
//   withdraw -> user pulls a previously given (as-yet-unpublished) approval
// Every state change is appended to an immutable log (testimoniallog:<email>:<ts>).
async function setTestimonial(req, env) {
  const payload = await authenticate(req, env);
  const email = payload.email.toLowerCase();
  const body = await req.json().catch(() => ({}));
  const action = String(body.action || "").toLowerCase();
  const now = Date.now();
  let doc = null;
  try { doc = JSON.parse(await env.HIREFLOW_KV.get(`testimonial:${email}`) || "null"); } catch { doc = null; }
  doc = doc || { email, status: "none" };

  if (action === "decline") {
    doc.status = "declined"; doc.updatedAt = now;
  } else if (action === "withdraw") {
    // A user can withdraw approval for anything not yet published.
    doc.status = "withdrawn"; doc.withdrawnAt = now; doc.updatedAt = now;
  } else if (action === "approve" || action === "revise") {
    const clean = (s, n) => String(s == null ? "" : s).slice(0, n);
    doc.quote = clean(body.quote, 1000);
    doc.attribution = (body.attribution === "anonymous") ? "anonymous" : "name";
    doc.name = doc.attribution === "anonymous" ? "" : clean(body.name, 120);
    doc.title = clean(body.title, 120);
    doc.company = clean(body.company, 120);
    doc.photoConsent = body.photoConsent === true;
    doc.outcomeClaim = clean(body.outcomeClaim, 300);   // e.g. "Landed a role at X", only publishable if approved here
    doc.channels = Array.isArray(body.channels) ? body.channels.filter(c => TESTIMONIAL_CHANNELS.includes(c)) : [];
    if (action === "approve") {
      // Explicit publication permission requires an actual quote and at least one channel.
      if (!doc.quote.trim()) throw err(400, "Add the quote you're approving before publishing.");
      if (!doc.channels.length) throw err(400, "Pick at least one channel you're approving.");
      doc.status = "approved";
      doc.approvedAt = now;
      doc.version = CONSENT_VERSION;
    } else {
      doc.status = "submitted";   // saved but NOT approved for publication
    }
    doc.updatedAt = now;
  } else {
    throw err(400, "Unknown testimonial action.");
  }

  await env.HIREFLOW_KV.put(`testimonial:${email}`, JSON.stringify(doc));
  // Immutable record of exactly what was approved/changed and when.
  await env.HIREFLOW_KV.put(`testimoniallog:${email}:${now}`, JSON.stringify({ ...doc, loggedAt: now }));
  return { ok: true, testimonial: doc };
}

// THE publication gate. Returns true ONLY when there is an explicit, current approval
// with a real quote and named channels. Any code that would surface a testimonial
// publicly must pass through this. Never publish on any other signal.
function canPublishTestimonial(doc, channel) {
  if (!doc || doc.status !== "approved") return false;
  if (!doc.quote || !String(doc.quote).trim()) return false;
  if (!Array.isArray(doc.channels) || !doc.channels.length) return false;
  if (channel && !doc.channels.includes(channel)) return false;
  return true;
}

// Admin: list testimonials that are actually approved for publication, so the team can
// publish them MANUALLY on the approved channels. There is no auto-publish anywhere.
// Only what the admin view shows. The submitter's email and any other stored
// field stay in KV; anonymous submissions carry no name.
async function adminListTestimonials(req, env) {
  await requireAdmin(req, env);
  const out = (await _readPrefixJSON(env, "testimonial:")).filter(doc => doc && typeof doc === "object").map(doc => ({
    quote: doc.quote, attribution: doc.attribution, name: doc.attribution === "anonymous" ? "" : doc.name,
    title: doc.title, company: doc.company, outcomeClaim: doc.outcomeClaim, photoConsent: doc.photoConsent,
    channels: doc.channels, status: doc.status, version: doc.version,
    approvedAt: doc.approvedAt, updatedAt: doc.updatedAt,
    publishable: canPublishTestimonial(doc),
  }));
  out.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  return { testimonials: out };
}

// Public feed for Wall of Wins. It contains only the content a user explicitly
// approved for the website channel; email, consent logs, and unpublished drafts
// never leave KV through this endpoint.
async function getPublicTestimonials(env) {
  const out = [];
  let cursor;
  do {
    const list = await env.HIREFLOW_KV.list({ prefix: "testimonial:", cursor, limit: 1000 });
    cursor = list.list_complete ? null : list.cursor;
    for (const k of list.keys) {
      try {
        const doc = JSON.parse(await env.HIREFLOW_KV.get(k.name) || "null");
        if (!canPublishTestimonial(doc, "website")) continue;
        out.push({
          quote: String(doc.quote).trim(),
          attribution: doc.attribution === "anonymous" ? "anonymous" : "name",
          name: doc.attribution === "anonymous" ? "" : String(doc.name || "").slice(0, 120),
          title: String(doc.title || "").slice(0, 120),
          company: String(doc.company || "").slice(0, 120),
          outcomeClaim: String(doc.outcomeClaim || "").slice(0, 300),
          updatedAt: Number(doc.updatedAt || 0)
        });
      } catch { /* skip malformed KV documents */ }
    }
  } while (cursor && out.length < 100);
  out.sort((a, b) => b.updatedAt - a.updatedAt);
  return { testimonials: out.slice(0, 100), total: out.length };
}

// ============ Job tracker (cross-device sync of the application pipeline) ============
// Stored as { jobs:[...], updatedAt } so the client can do last-write-wins.
async function getJobs(req, env) {
  const payload = await authenticate(req, env);
  const raw = await env.HIREFLOW_KV.get(`jobs:${payload.email.toLowerCase()}`);
  return raw ? JSON.parse(raw) : { jobs: null, updatedAt: 0 };
}
async function saveJobs(req, env) {
  const payload = await authenticate(req, env);
  const body = await req.json().catch(() => ({}));
  const jobs = Array.isArray(body.jobs) ? body.jobs : [];
  const doc = { jobs, updatedAt: body.updatedAt || Date.now() };
  const str = JSON.stringify(doc);
  if (str.length > 200000) throw err(413, "Too many jobs to sync");
  await env.HIREFLOW_KV.put(`jobs:${payload.email.toLowerCase()}`, str);
  return { ok: true };
}

// ============ Downloads ============
async function incrementDownload(req, env) {
  const payload = await authenticate(req, env);
  const user = await getUser(env, payload.email);
  if (!user) throw err(404, "User not found");
  // Downloads are unlimited; this only counts them for activation metrics.
  const used = user.downloadsUsed || 0;
  if (!_hasExported(user) && !user.firstExportAt) user.firstExportAt = Date.now();
  user.downloadsUsed = used + 1;
  if (!user.firstDownloadAt) user.firstDownloadAt = Date.now();
  await putUser(env, user);
  return { ok: true, downloadsUsed: user.downloadsUsed, allowed: true };
}

// ============ Billing (retired) ============
// Applio is free and unlimited. These legacy routes stay registered so cached pages
// and any still-configured Stripe webhook get a clear, harmless answer. None of them
// calls Stripe or changes an account; existing billing fields on user records stay as
// they are.
async function createCheckout() {
  throw err(410, "Applio is free; there is nothing to buy.");
}

async function createPortal() {
  throw err(410, "Applio is free; there is nothing to buy.");
}

// Former "sync my payment" endpoint. Reports that everything is already unlocked.
async function syncWithStripe(req, env) {
  await authenticate(req, env);
  return { ok: true, linked: false, plan: "free", hasStripeCustomer: false, message: "Applio is free. Every feature is already unlocked." };
}

// A Stripe webhook endpoint may still be configured in the Stripe dashboard, and
// Stripe retries and alerts on non-2xx responses, so signed events are acknowledged.
// They never change an account. Only the last event's type, time and mode are kept
// (no customer data) so an admin can tell whether Stripe is still sending events.
async function handleWebhook(req, env) {
  const sig = req.headers.get("Stripe-Signature");
  const body = await req.text();
  if (!sig) throw err(400, "Missing signature");
  if (!env.STRIPE_WEBHOOK_KEY || !await verifyStripeSig(body, sig, env.STRIPE_WEBHOOK_KEY)) throw err(400, "Invalid signature");
  let event = {};
  try { event = JSON.parse(body); } catch (_) {}
  const last = { type: String(event.type || "unknown").slice(0, 80), livemode: event.livemode === true, at: Date.now() };
  await env.HIREFLOW_KV.put("system:stripe_webhook_last", JSON.stringify(last)).catch(() => {});
  return json({ received: true });
}

async function verifyStripeSig(body, sigHeader, secret) {
  // Stripe-Signature: t=TIMESTAMP,v1=SIG,v1=SIG,...
  const parts = sigHeader.split(",").reduce((m, p) => {
    const [k, v] = p.split("=");
    if (!m[k]) m[k] = [];
    m[k].push(v);
    return m;
  }, {});
  const t = parts.t?.[0];
  const sigs = parts.v1 || [];
  if (!t || !sigs.length) return false;
  // Reject events outside Stripe's recommended 5-minute tolerance so a captured,
  // validly-signed request body can't be replayed later. Stripe re-signs each
  // delivery attempt with a fresh timestamp, so legitimate retries are unaffected.
  const ts = Number(t);
  if (!Number.isFinite(ts) || Math.abs(Date.now() / 1000 - ts) > 300) return false;
  const expected = await hmacHex(secret, `${t}.${body}`);
  for (const s of sigs) if (timingEqual(s, expected)) return true;
  return false;
}

// ============ AI (gated by plan + global kill switch) ============
async function ai(req, env, action) {
  const payload = await authenticate(req, env);

  // Admin/super bypass plan and global-disable checks
  const isAdmin = payload.role === "admin" || payload.role === "super";

  // Global AI kill switch, return a generic error so users don't learn it was disabled on purpose.
  if (!isAdmin) {
    const aiUntil = parseInt(await env.HIREFLOW_KV.get("system:ai_disabled_until") || "0", 10);
    if (aiUntil > Math.floor(Date.now()/1000)) {
      throw err(503, "Service temporarily unavailable. Please try again later.");
    }
  }

  // Read the request body once (req.json() can only be consumed a single time).
  const body = await req.json();

  // Admin tokens have no user record, let them through
  if (isAdmin) {
    return await aiDispatch(env, action, body);
  }

  const user = await getUser(env, payload.email);
  if (!user) throw err(404, "User not found");
  const paid = isPaidPlan(user);

  // Applio is 100% free: every AI feature is unlocked for everyone, with no trials
  // and no paid gate (matches the pricing page + in-app copy). The trial gate below
  // is unreachable while freeForAll is true.
  const freeForAll = true;
  // The editor's automatic first ATS score after a build/import. Only marks
  // user.autoScoreUsed; it gates nothing, since every AI action is free and unlimited.
  const isFirstScore = action === "ats" && body && body.auto === true && !user.autoScoreUsed;
  // Dormant trial gate: unreachable while freeForAll is true (no trials, no 402s).
  // Only the per-minute abuse limits (checkRateLimit, aiBurstCheck) apply.
  let trialFeature = null, trialLimit = 0;
  if (PRO_AI.has(action) && !paid && !freeForAll && !isFirstScore) {
    trialLimit = (FREE_TRIAL_LIMITS[action] != null) ? FREE_TRIAL_LIMITS[action] : FREE_AI_TRIALS;
    const trialUsed = (user.aiTrials && user.aiTrials[action]) || 0;
    if (trialUsed >= trialLimit) {
      throw err(402, trialLimit > 0
        ? "This feature is temporarily unavailable."
        : "This feature is temporarily unavailable.");
    }
    trialFeature = action;
  }
  // On a SUCCESSFUL AI call: record the use (activation + firstAiAt metrics) in one
  // KV write. The trial branch is dormant (trialFeature stays null while freeForAll).
  // This writes the whole user record read at the start of the request, so a field
  // written by another request during the AI call (e.g. /track features) can be lost.
  const finishAiCall = async (result) => {
    _recordUserFeature(user, action);
    if (isFirstScore) user.autoScoreUsed = true;   // one-time free score consumed
    let _trial = null;
    if (trialFeature) {
      user.aiTrials = user.aiTrials || {};
      user.aiTrials[trialFeature] = (user.aiTrials[trialFeature] || 0) + 1;
      _trial = { feature: trialFeature, used: user.aiTrials[trialFeature], limit: trialLimit, remaining: Math.max(0, trialLimit - user.aiTrials[trialFeature]) };
    }
    await putUser(env, user);
    return _trial ? { ...result, _trial } : result;
  };

  await aiBurstCheck(env, payload.email);

  // Cover Letter Maker is free and unlimited for everyone (counted only for metrics).
  if (action === "cover-letter") {
    const used = user.coverLettersUsed || 0;
    const result = await aiDispatch(env, action, body);
    await _bumpAiUsage(env, action);
    user.coverLettersUsed = used + 1;
    _recordUserFeature(user, action);
    await putUser(env, user);
    return result;
  }

  const result = await aiDispatch(env, action, body);
  await _bumpAiUsage(env, action);
  return await finishAiCall(result);
}

// Count real, successful AI feature uses (per-action + total + per-day) so the admin
// can see how much the AI is actually used. Admin/test calls aren't counted (they
// return before reaching here). Fail-open: a KV hiccup never breaks the AI response.
// Record per-USER AI feature usage on the user record so the admin can see WHO uses
// WHICH feature (site-wide totals live in _bumpAiUsage). Mutates the user; the caller
// is responsible for the putUser write.
function _recordUserFeature(user, action) {
  // First-use time, only on the first recorded use; never backfilled for users
  // whose first use predates this field (they have aiUsed without firstAiAt).
  if (!user.aiUsed && !user.firstAiAt) user.firstAiAt = Date.now();
  user.aiUsed = true;
  user.aiFeatures = user.aiFeatures || {};
  user.aiFeatures[action] = (user.aiFeatures[action] || 0) + 1;
  user.aiLastFeature = action;
  user.aiLastAt = Date.now();
  user.aiUseCount = (Number(user.aiUseCount) || 0) + 1;   // total AI actions ever (repeat-usage signal)
  _touchActivity(user);   // AI use is real activity; caller already persists the user
}

async function _bumpAiUsage(env, action) {
  try {
    const bump = async (key) => {
      const cur = parseInt(await env.HIREFLOW_KV.get(key) || "0", 10) || 0;
      await env.HIREFLOW_KV.put(key, String(cur + 1));
    };
    await bump("stats:ai:total");
    await bump(`stats:ai:action:${action}`);
    await bump(`stats:ai:${tzDay()}`);
  } catch (_) {}
}

// Increment a named feature counter. Writes three keys: all-time total,
// today's total, and per-user (if email provided), so the admin can see
// both site-wide volume and per-user breadth for every tracked action.
async function _bumpFeature(env, name, email) {
  try {
    const day = tzDay();
    const bump = async (key) => {
      const cur = parseInt(await env.HIREFLOW_KV.get(key) || "0", 10) || 0;
      await env.HIREFLOW_KV.put(key, String(cur + 1));
    };
    await bump(`stats:feature:${name}`);
    await bump(`stats:feature:${name}:${day}`);
    if (email) {
      // Per-user feature breadth: track which non-AI features each user has touched.
      const raw = await env.HIREFLOW_KV.get(`user:${email.toLowerCase()}`);
      if (raw) {
        const u = JSON.parse(raw);
        if (EXPORT_EVENTS.has(name)) {
          if (!_hasExported(u) && !u.firstExportAt) u.firstExportAt = Date.now();
          // Freeze the historical gap before counting the next export, so each
          // new event advances the displayed count even on legacy accounts.
          if (Number.isSafeInteger(u.downloadsUsed) && u.downloadsUsed > 0 && u.legacyExportOffset == null) {
            const tracked = _recordedExports(u) ?? 0;
            if (u.downloadsUsed > tracked) u.legacyExportOffset = u.downloadsUsed - tracked;
          }
        }
        u.features = u.features || {};
        u.features[name] = (u.features[name] || 0) + 1;
        await env.HIREFLOW_KV.put(`user:${email.toLowerCase()}`, JSON.stringify(u));
      }
    }
  } catch (_) {}
}

// POST /track, lightweight feature-use beacon from the frontend.
// Authenticated (needs a valid session token) so we can tie events to a user
// and prevent spoofing. Fire-and-forget on the client: client never awaits the result.
const TRACK_ALLOWLIST = new Set([
  // Editor actions
  "template_select", "section_visit", "version_restore", "version_save",
  // Export
  "download_pdf", "export_gdoc", "export_print",
  // Tools
  "job_tracker_open", "job_tracker_save", "cover_letter_open",
  "interview_prep_open", "salary_open", "skill_gap_open",
  "referral_open", "feedback_open",
  // Onboarding
  "onboarding_complete", "resume_import",
  // Which template a file was exported from (variant = template id), so template
  // choice can be compared with exports. Aggregate counter only.
  "export_template",
]);
async function trackFeature(req, env) {
  let payload;
  try { payload = await authenticate(req, env); } catch { return { ok: false }; }
  const body = await req.json().catch(() => ({}));
  const name = String(body.name || "").toLowerCase().replace(/[^a-z0-9_]/g, "");
  const meta = body.meta || {};   // e.g. { template: "harvard" } for template_select
  if (!name || !TRACK_ALLOWLIST.has(name)) return { ok: false, reason: "unknown event" };

  // For events that carry a variant (template name, section name), track the variant
  // as its own counter so we can see e.g. template_select:harvard vs template_select:twocolumn.
  const variant = meta.variant ? String(meta.variant).toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 40) : null;
  const email = payload.email || null;

  // The export page sends both requests together. Only the format may write
  // the account, or the template write can overwrite the export.
  const tasks = [_bumpFeature(env, name, name === "export_template" ? null : email)];
  if (variant) tasks.push(_bumpFeature(env, `${name}:${variant}`, null));
  await Promise.all(tasks);
  return { ok: true };
}

// ============ Feedback ============
// Stored as feedback:<ts>:<email> so the admin inbox can list newest-first.
async function saveFeedback(req, env) {
  const payload = await authenticate(req, env);
  const body = await req.json().catch(() => ({}));
  const user = await getUser(env, payload.email).catch(() => null);
  const ts = Date.now();
  const email = (payload.email || "unknown").toLowerCase();
  const record = {
    ts,
    email,
    plan: (user && user.plan) || "free",
    rating: body.rating === "up" || body.rating === "down" ? body.rating : "none",
    message: String(body.message || "").slice(0, 4000),
    context: String(body.context || "").slice(0, 200),
    page: String(body.page || "").slice(0, 200),
  };
  await env.HIREFLOW_KV.put(`feedback:${ts}:${email}`, JSON.stringify(record));
  return { ok: true };
}

async function listFeedback(req, env) {
  await requireAdmin(req, env);
  const keys = [];
  let cursor;
  do {
    const page = await env.HIREFLOW_KV.list({ prefix: "feedback:", cursor, limit: 1000 });
    keys.push(...page.keys);
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  const feedback = [];
  for (let i = 0; i < keys.length; i += 60) {
    const raws = await Promise.all(keys.slice(i, i + 60).map(key => env.HIREFLOW_KV.get(key.name)));
    for (const raw of raws) {
      if (!raw) continue;
      let r; try { r = JSON.parse(raw); } catch { continue; }
      if (!r || typeof r !== "object" || Array.isArray(r)) continue;
      // The raw email never leaves the worker: `who` is masked like admin.html's
      // _maskEmail, `uid` groups one person's notes without naming them.
      const e = typeof r.email === "string" ? r.email : "";
      const at = e.indexOf("@");
      let who = "-----", uid = null;
      if (at >= 1) {
        const domain = e.slice(at + 1), dot = domain.lastIndexOf(".");
        const dn = dot > 0 ? domain.slice(0, dot) : domain, tld = dot > 0 ? domain.slice(dot) : "";
        who = e[0] + "---@" + (dn ? dn[0] : "") + "---" + tld;
        uid = (await _sha256Hex(e.trim().toLowerCase())).slice(0, 16);
      }
      feedback.push({ ts: r.ts, who, uid, plan: r.plan, rating: r.rating, message: r.message, context: r.context, page: r.page });
    }
  }
  feedback.sort((a, b) => (b.ts || 0) - (a.ts || 0));
  return { feedback };
}

// ============ Sentry: health monitoring ============
const SENTRY_TIMEOUT_MS = 5000;
const SENTRY_SLOW_MS = 2000;
const SENTRY_CRON_STALE_MULTIPLIER = 1.5;
const CRON_EXPECTED_MS = {
  weekly_win: 7 * 24 * 3600 * 1000,
  review_nudge: 24 * 3600 * 1000,
  testimonial_followup: 24 * 3600 * 1000,
};
// "unconfigured" = an optional integration whose fallback is in use;
// it is reported, but it is not a failure and does not degrade overall status.
const SENTRY_CRITICAL = new Set(["kv", "resend", "google_oauth", "workers_ai", "static_site"]);
// BLS v1 allows 25 requests/day without a key (500 with one). Probing every 5
// minutes (288/day) spends the quota by itself, so probe it at most every 6h and
// reuse the last real result in between.
const SENTRY_BLS_PROBE_TTL_S = 6 * 3600;

async function sentryProbe(name, fn) {
  const t0 = Date.now();
  try {
    const result = await fn();
    const latencyMs = Date.now() - t0;
    const status = result.status || (latencyMs > SENTRY_SLOW_MS ? "warn" : "ok");
    const out = { name, status, latencyMs, message: result.message || "Reachable", checkedAt: t0 };
    if ("fallback" in result) out.fallback = result.fallback;
    if (result.limited) out.limited = true;
    return out;
  } catch (e) {
    return { name, status: "fail", latencyMs: Date.now() - t0, message: e.message || "Unreachable", checkedAt: t0 };
  }
}

function sentryFetch(url, opts = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), SENTRY_TIMEOUT_MS);
  return fetch(url, { ...opts, signal: ctrl.signal }).finally(() => clearTimeout(timer));
}

function probeKV(env) {
  return sentryProbe("kv", async () => {
    await env.HIREFLOW_KV.get("system:maintenance_until");
    return { message: "KV read OK" };
  });
}

function probeResend(env) {
  return sentryProbe("resend", async () => {
    if (!env.RESEND_API_KEY) return { status: "warn", message: "Key not configured" };
    const r = await sentryFetch("https://api.resend.com/domains", {
      headers: { "Authorization": `Bearer ${env.RESEND_API_KEY}` },
    });
    if (!r.ok) return { status: "fail", message: `HTTP ${r.status}` };
    return { message: "Domains endpoint OK" };
  });
}

function probeGoogleOAuth() {
  return sentryProbe("google_oauth", async () => {
    const r = await sentryFetch("https://accounts.google.com/.well-known/openid-configuration");
    if (!r.ok) return { status: "fail", message: `HTTP ${r.status}` };
    return { message: "OpenID config OK" };
  });
}

function probeLinkedIn() {
  return sentryProbe("linkedin_oauth", async () => {
    const r = await sentryFetch("https://www.linkedin.com/oauth/.well-known/openid-configuration");
    if (!r.ok) return { status: "fail", message: `HTTP ${r.status}` };
    return { message: "OpenID config OK" };
  });
}

function probeAdzuna(env) {
  return sentryProbe("adzuna", async () => {
    if (!env.ADZUNA_APP_ID || !env.ADZUNA_APP_KEY) return { status: "warn", message: "Key not configured" };
    const r = await sentryFetch(`https://api.adzuna.com/v1/api/jobs/us/categories?app_id=${env.ADZUNA_APP_ID}&app_key=${env.ADZUNA_APP_KEY}`);
    if (!r.ok) return { status: "fail", message: `HTTP ${r.status}` };
    return { message: "Categories endpoint OK" };
  });
}

async function probeBLS(env) {
  try {
    const cached = JSON.parse(await env.HIREFLOW_KV.get("sentry:probe_cache:bls") || "null");
    if (cached && cached.checkedAt) return { ...cached, cached: true };
  } catch {}
  const res = await probeBLSLive(env);
  // Cache only answers that need no follow-up (ok / quota warn). A failure is
  // re-probed on the next run, so an outage is confirmed or cleared by fresh
  // evidence instead of being replayed from cache.
  if (res.status !== "fail") {
    try { await env.HIREFLOW_KV.put("sentry:probe_cache:bls", JSON.stringify(res), { expirationTtl: SENTRY_BLS_PROBE_TTL_S }); } catch {}
  }
  return res;
}

function probeBLSLive(env) {
  return sentryProbe("bls", async () => {
    const payload = { seriesid: [] };
    if (env.BLS_API_KEY) payload.registrationkey = env.BLS_API_KEY;
    const r = await sentryFetch("https://api.bls.gov/publicAPI/v1/timeseries/data/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    // Quota exhaustion, not an outage: salary data falls back to other sources.
    if (r.status === 429) return { status: "warn", message: "HTTP 429: daily quota used" + (env.BLS_API_KEY ? "" : " (no API key, 25/day limit)") + "; salary uses fallback" };
    if (r.status === 400 || r.ok) return { message: env.BLS_API_KEY ? "API reachable (v2 key)" : "API reachable (v1 no key, 25/day)" };
    return { status: "fail", message: `HTTP ${r.status}` };
  });
}

// JSearch (RapidAPI) has one shared quota for job search, salary and this probe.
// The plan in use is small (BASIC: 200 requests a month, hard limit), and a probe
// that searched every 5 minutes used it up within a day. So the probe spends no
// quota of its own while real calls give evidence: job search and salary record
// each JSearch outcome (with RapidAPI's quota headers) in KV, a 429 starts a
// cooldown every path honors, and a live probe runs only when there is no usable
// evidence.
const JSEARCH_STATE_KEY = "jsearch:last";
const JSEARCH_COOLDOWN_KEY = "jsearch:cooldown";
const ADZUNA_FALLBACK_KEY = "jsearch:fallback:adzuna";
const JSEARCH_RATE_COOLDOWN_S = 120;            // 429 with quota left: a short rate limit
const JSEARCH_QUOTA_COOLDOWN_S = 6 * 3600;      // 429 with no usable reset header: re-try in 6h
const JSEARCH_COOLDOWN_MAX_S = 31 * 86400;
const SENTRY_JSEARCH_LIVE_PROBE_S = 7 * 86400;
const SENTRY_JSEARCH_FAIL_RECHECK_S = 6 * 3600;
const ADZUNA_FALLBACK_EVIDENCE_S = 24 * 3600;
// In-isolate copies, so a KV outage (or a spent KV write quota) cannot turn every
// request and every cron run into a JSearch call.
let _jsMemCooldown = null;
let _jsMemWriteFailAt = 0;   // last failed write of JSearch state in this isolate

function _jsearchQuotaHeaders(r) {
  const h = (n) => { const v = r && r.headers && r.headers.get(n); const x = v == null || v === "" ? NaN : Number(v); return Number.isFinite(x) && x >= 0 ? x : null; };
  // Free-plan hard-limit headers first (hyphenated "x-rate-limit-"), then the plan headers.
  const limit = h("x-rate-limit-rapid-free-plans-hard-limit-limit") ?? h("x-ratelimit-requests-limit");
  const remaining = h("x-rate-limit-rapid-free-plans-hard-limit-remaining") ?? h("x-ratelimit-requests-remaining");
  // Reset headers are seconds until the quota resets.
  const resetS = h("x-rate-limit-rapid-free-plans-hard-limit-reset") ?? h("x-ratelimit-requests-reset");
  // Retry-After is delay-seconds or an HTTP-date.
  let retryAfterS = h("retry-after");
  if (retryAfterS == null && r && r.headers) {
    const d = Date.parse(r.headers.get("retry-after") || "");
    if (Number.isFinite(d)) retryAfterS = Math.max(0, (d - Date.now()) / 1000);
  }
  return { limit, remaining, resetS, retryAfterS };
}

// Record one real JSearch response. ok defaults to r.ok; callers that parse the
// body pass whether it held a jobs array, so a 200 with a bad body is a failure.
// A 429 starts the shared cooldown: until it ends, job search uses Adzuna, salary
// skips JSearch, and the probe reports the limit without spending a call.
async function jsearchRecord(env, r, source, ok = r.ok) {
  // An edge-cache hit spent no quota and carries the original call's headers.
  if (r.headers && r.headers.get("cf-cache-status") === "HIT") return null;
  const now = Date.now();
  const q = _jsearchQuotaHeaders(r);
  const state = { at: now, status: r.status, ok: !!ok, source, limit: q.limit, remaining: q.remaining, resetAt: q.resetS != null ? now + q.resetS * 1000 : null };
  try { await env.HIREFLOW_KV.put(JSEARCH_STATE_KEY, JSON.stringify(state)); } catch { _jsMemWriteFailAt = now; }
  if (r.status !== 429) return state;
  // Quota exhausted when the headers say none is left; otherwise a rate limit.
  const kind = q.remaining === 0 ? "quota" : (q.remaining != null ? "rate" : "unknown");
  let waitS;
  if (kind === "quota") waitS = Math.max(q.retryAfterS ?? 0, q.resetS ?? JSEARCH_QUOTA_COOLDOWN_S);  // a short Retry-After cannot shorten a spent quota
  else if (kind === "rate") waitS = q.retryAfterS ?? JSEARCH_RATE_COOLDOWN_S;
  else waitS = q.retryAfterS ?? q.resetS ?? JSEARCH_QUOTA_COOLDOWN_S;
  waitS = Math.max(60, Math.min(JSEARCH_COOLDOWN_MAX_S, Math.ceil(waitS)));
  const cd = { at: now, until: now + waitS * 1000, kind, limit: q.limit, remaining: q.remaining, source };
  _jsMemCooldown = cd;
  try { await env.HIREFLOW_KV.put(JSEARCH_COOLDOWN_KEY, JSON.stringify(cd), { expirationTtl: waitS }); } catch {}
  return state;
}

// The active cooldown, or null. kvError is set when KV could not be read.
async function _jsearchCooldownRead(env) {
  const now = Date.now();
  let cd = null, kvError = false;
  try { cd = JSON.parse(await env.HIREFLOW_KV.get(JSEARCH_COOLDOWN_KEY) || "null"); } catch { kvError = true; }
  if (!(cd && typeof cd.until === "number" && cd.until > now)) cd = null;
  if (!cd && _jsMemCooldown && _jsMemCooldown.until > now) cd = _jsMemCooldown;
  return { cd, kvError };
}
async function jsearchCooldown(env) { return (await _jsearchCooldownRead(env)).cd; }

// Evidence that the Adzuna fallback search itself works, from real fallback
// searches. Written at most every 10 minutes unless the outcome changes.
async function adzunaFallbackRecord(env, ok, status) {
  try {
    const prev = JSON.parse(await env.HIREFLOW_KV.get(ADZUNA_FALLBACK_KEY) || "null");
    if (prev && prev.ok === ok && Date.now() - prev.at < 600e3) return;
    await env.HIREFLOW_KV.put(ADZUNA_FALLBACK_KEY, JSON.stringify({ at: Date.now(), ok, status }), { expirationTtl: 7 * 86400 });
  } catch {}
}

const _utc = (t) => new Date(t).toISOString().slice(0, 16).replace("T", " ") + " UTC";

function _jsearchLimitText(cd) {
  const left = cd.limit != null && cd.remaining != null ? ` (${cd.remaining} of ${cd.limit} left)` : "";
  const what = cd.kind === "quota" ? "monthly quota used up" : cd.kind === "rate" ? "rate limited" : "limit reached";
  const mins = Math.max(1, Math.round((cd.until - Date.now()) / 60000));
  const wait = mins >= 2880 ? `${Math.round(mins / 1440)} days` : mins >= 120 ? `${Math.round(mins / 60)}h` : `${mins} min`;
  return `HTTP 429 since ${_utc(cd.at)}: ${what}${left}; JSearch skipped for ${wait}`;
}

// Limited results carry fallback ("adzuna" or null) and limited: true. They start as
// fail; runSentryChecks settles them against evidence for the Adzuna fallback.
async function probeJSearch(env) {
  const t0 = Date.now();
  // Job search reads env.JSEARCH_KEY (see jobSearch); the probe must check the same secret.
  if (!env.JSEARCH_KEY) {
    return sentryProbe("jsearch", async () => {
      if (env.ADZUNA_APP_ID && env.ADZUNA_APP_KEY) return { status: "unconfigured", message: "Not configured; job search uses Adzuna" };
      return { status: "warn", message: "Not configured, and no Adzuna fallback: job search unavailable" };
    });
  }
  const fallback = env.ADZUNA_APP_ID && env.ADZUNA_APP_KEY ? "adzuna" : null;
  const noFb = fallback ? "" : ". No Adzuna fallback configured: job search unavailable";
  // A cached failure is re-observed on every run (checkedAt = this run), so streaks,
  // alerts and incidents count it; evidenceAt keeps when it was seen.
  const { cd, kvError } = await _jsearchCooldownRead(env);
  if (cd) return { name: "jsearch", status: "fail", latencyMs: 0, checkedAt: t0, evidenceAt: cd.at, cached: true, limited: true, fallback, message: _jsearchLimitText(cd) + noFb };

  let last = null, stateError = false;
  try { last = JSON.parse(await env.HIREFLOW_KV.get(JSEARCH_STATE_KEY) || "null"); } catch { stateError = true; }
  const age = last && typeof last.at === "number" ? t0 - last.at : Infinity;
  if (last && last.ok && age < SENTRY_JSEARCH_LIVE_PROBE_S * 1000) {
    const left = last.limit != null && last.remaining != null ? `; ${last.remaining} of ${last.limit} requests left` : "";
    return { name: "jsearch", status: "ok", latencyMs: 0, checkedAt: last.at, cached: true, message: `Last real call OK (${_utc(last.at)})${left}` };
  }
  // A non-limit failure is replayed for up to 6h, then re-checked live. A 429 whose
  // cooldown has ended is not replayed: the limit may be over, so it needs a fresh check.
  if (last && !last.ok && last.status !== 429 && age < SENTRY_JSEARCH_FAIL_RECHECK_S * 1000) {
    return { name: "jsearch", status: "fail", latencyMs: 0, checkedAt: t0, evidenceAt: last.at, cached: true, message: `Last call failed: ${last.status === 0 ? "no response (network error or timeout)" : "HTTP " + last.status + (last.status === 200 ? " with an unexpected body" : "")} (${_utc(last.at)})` };
  }
  // Never spend quota blind: if monitoring state cannot be read, or this isolate could
  // not store it recently (KV writes failing), a live probe would repeat every run.
  if (kvError || stateError || t0 - _jsMemWriteFailAt < SENTRY_JSEARCH_FAIL_RECHECK_S * 1000) {
    return { name: "jsearch", status: "warn", latencyMs: 0, checkedAt: t0, message: "JSearch state unavailable (KV read or write failing); live probe skipped to protect the quota" };
  }
  return sentryProbe("jsearch", async () => {
    let r;
    try {
      r = await sentryFetch("https://jsearch.p.rapidapi.com/search-v2?query=test&num_pages=1", {
        headers: { "x-rapidapi-key": env.JSEARCH_KEY, "x-rapidapi-host": "jsearch.p.rapidapi.com" },
      });
    } catch (e) {
      // A timeout may still have spent a request: store it so the next live try waits 6h.
      try { await env.HIREFLOW_KV.put(JSEARCH_STATE_KEY, JSON.stringify({ at: Date.now(), status: 0, ok: false, source: "probe" })); } catch { _jsMemWriteFailAt = Date.now(); }
      throw e;
    }
    let jobsOk = false;
    if (r.ok) { const d = await r.json().catch(() => null); jobsOk = !!(d && d.data && (Array.isArray(d.data.jobs) || Array.isArray(d.data))); }
    await jsearchRecord(env, r, "probe", jobsOk);
    if (r.status === 429) {
      const now = await jsearchCooldown(env);
      return { status: "fail", limited: true, fallback, message: (now ? _jsearchLimitText(now) : "HTTP 429") + noFb };
    }
    if (!r.ok) return { status: "fail", message: `HTTP ${r.status}` };
    if (!jobsOk) return { status: "fail", message: "HTTP 200 with an unexpected body (no jobs list)" };
    return { message: "Search endpoint OK (live probe)" };
  });
}

// JSearch limited with Adzuna configured: degraded (warn) when real fallback searches
// worked; down (fail) when they failed. With no fallback search yet, the Adzuna API
// check (categories endpoint, not a search) is reported as what it is.
async function _settleJSearchFallback(env, results) {
  const js = results.find(c => c.name === "jsearch");
  if (!js || !js.limited || js.fallback !== "adzuna") { if (js) delete js.fallback; return; }
  delete js.fallback;
  let fb = null;
  try { fb = JSON.parse(await env.HIREFLOW_KV.get(ADZUNA_FALLBACK_KEY) || "null"); } catch {}
  if (fb && typeof fb.at === "number" && Date.now() - fb.at < ADZUNA_FALLBACK_EVIDENCE_S * 1000) {
    if (fb.ok) { js.status = "warn"; js.message += `. Job search falls back to Adzuna: last fallback search response OK, possibly cached (${_utc(fb.at)}); salary skips JSearch`; }
    else { js.status = "fail"; js.message += `. Adzuna fallback search failed: HTTP ${fb.status} (${_utc(fb.at)}): job search unavailable`; }
    return;
  }
  const az = results.find(c => c.name === "adzuna");
  if (az && (az.status === "ok" || az.status === "warn")) {
    js.status = "warn";
    js.message += `. Adzuna fallback configured; Adzuna API answered this run's categories check (${az.status}), but no fallback search has run yet, so fallback search is unverified`;
  } else {
    js.status = "fail";
    js.message += `. Adzuna fallback configured but its check ${az ? "reported " + az.status + " (" + az.message + ")" : "did not run"}: job search likely unavailable`;
  }
}

function probeBrowserRendering(env) {
  return sentryProbe("browser_rendering", async () => {
    if (!env.CF_BROWSER_RENDERING_ACCOUNT_ID || !env.CF_BROWSER_RENDERING_TOKEN)
      return { status: "unconfigured", message: "Not configured; PDF downloads open the browser print dialog" };
    const r = await sentryFetch(
      `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(env.CF_BROWSER_RENDERING_ACCOUNT_ID)}/browser-rendering`,
      { headers: { "Authorization": `Bearer ${env.CF_BROWSER_RENDERING_TOKEN}` } }
    );
    if (r.status === 404 || r.ok) return { message: "API reachable" };
    return { status: "fail", message: `HTTP ${r.status}` };
  });
}

function probeWorkersAI(env) {
  return sentryProbe("workers_ai", async () => {
    if (!env.AI) return { status: "fail", message: "AI binding missing" };
    await Promise.race([
      env.AI.run("@cf/meta/llama-3.1-8b-instruct-fast", { prompt: "ping", max_tokens: 1 }),
      new Promise((_, reject) => setTimeout(() => reject(new Error("AI timeout")), SENTRY_TIMEOUT_MS)),
    ]);
    return { message: "AI inference OK" };
  });
}

function probeStaticSite() {
  return sentryProbe("static_site", async () => {
    const r = await sentryFetch("https://appliohq.com", { method: "HEAD" });
    if (!r.ok) return { status: "fail", message: `HTTP ${r.status}` };
    return { message: "Site reachable" };
  });
}

async function probeSystemFlags(env) {
  const [aiRaw, maintRaw, adminRaw] = await Promise.all([
    env.HIREFLOW_KV.get("system:ai_disabled_until"),
    env.HIREFLOW_KV.get("system:maintenance_until"),
    env.HIREFLOW_KV.get("system:admin_disabled"),
  ]);
  const now = Date.now();
  const flags = [];
  if (aiRaw && Number(aiRaw) > now) flags.push("AI disabled");
  if (maintRaw && Number(maintRaw) > now) flags.push("Maintenance mode");
  if (adminRaw === "1") flags.push("Admin access disabled");
  return {
    name: "system_flags", checkedAt: now, latencyMs: 0,
    status: flags.length ? "warn" : "ok",
    message: flags.length ? flags.join(", ") : "No flags active",
  };
}

async function probeCronHealth(env) {
  const now = Date.now();
  const warnings = [];
  for (const [key, expectedMs] of Object.entries(CRON_EXPECTED_MS)) {
    const lastRun = await env.HIREFLOW_KV.get(`sentry:cron:${key}`);
    if (!lastRun) { warnings.push(`${key}: never ran`); continue; }
    const age = now - Number(lastRun);
    if (age > expectedMs * SENTRY_CRON_STALE_MULTIPLIER) warnings.push(`${key}: ${Math.round(age / 3600000)}h ago`);
  }
  return {
    name: "cron_health", checkedAt: now, latencyMs: 0,
    status: warnings.length ? "warn" : "ok",
    message: warnings.length ? warnings.join("; ") : "All crons on schedule",
  };
}

async function runSentryChecks(env) {
  const t0 = Date.now();
  const prevRaw = await env.HIREFLOW_KV.get("sentry:latest");
  const prev = prevRaw ? JSON.parse(prevRaw) : null;
  const prevMap = {};
  if (prev && prev.checks) prev.checks.forEach(c => { prevMap[c.name] = c; });

  // Name and probe side by side, so a rejected probe is always attributed to
  // its own service. Names match what each probe reports.
  const PROBES = [
    ["kv", () => probeKV(env)], ["resend", () => probeResend(env)],
    ["google_oauth", () => probeGoogleOAuth()], ["linkedin_oauth", () => probeLinkedIn()],
    ["adzuna", () => probeAdzuna(env)], ["bls", () => probeBLS(env)], ["jsearch", () => probeJSearch(env)],
    ["browser_rendering", () => probeBrowserRendering(env)], ["workers_ai", () => probeWorkersAI(env)],
    ["static_site", () => probeStaticSite()], ["system_flags", () => probeSystemFlags(env)],
    ["cron_health", () => probeCronHealth(env)],
  ];
  const checks = await Promise.allSettled(PROBES.map(([, run]) => Promise.resolve().then(run)));
  const results = checks.map((c, i) => c.status === "fulfilled" ? { ...c.value, name: PROBES[i][0] } : {
    name: PROBES[i][0], status: "fail", latencyMs: 0, message: c.reason?.message || "Check crashed", checkedAt: t0,
  });

  await _settleJSearchFallback(env, results);

  const overallStatus = _sentryOverall(results);

  const report = { overallStatus, checkedAt: t0, selfLatencyMs: Date.now() - t0, checks: results };
  await env.HIREFLOW_KV.put("sentry:latest", JSON.stringify(report));

  const newFailures = [];
  for (const c of results) {
    // One pointer per service to its open incident, so lookups never depend on
    // listing incident keys (a capped list() returns the oldest keys only).
    const openKey = `sentry:open:${c.name}`;
    if (c.status !== "fail") {
      // Degraded by a provider limit is not recovery: an open incident stays open
      // (shown as "open, now degraded") until a check passes.
      if (c.limited) continue;
      await env.HIREFLOW_KV.delete(`sentry:consecutive_fail:${c.name}`);
      const openInc = await env.HIREFLOW_KV.get(openKey);
      if (openInc) {
        try {
          const inc = JSON.parse(await env.HIREFLOW_KV.get(openInc) || "null");
          if (inc && !inc.resolvedAt) {
            // Evidence of recovery: the passing check that closed it.
            inc.resolvedAt = c.checkedAt || t0;
            inc.resolvedBy = { checkedAt: c.checkedAt || t0, status: c.status, message: c.message };
            await env.HIREFLOW_KV.put(openInc, JSON.stringify(inc), { expirationTtl: 2592000 });
          }
        } catch {}
        await env.HIREFLOW_KV.delete(openKey);
      }
      continue;
    }
    // {count, since}: since = first failing check of this streak. Older values
    // were a bare count string.
    const failKey = `sentry:consecutive_fail:${c.name}`;
    let streak = null;
    try { streak = JSON.parse(await env.HIREFLOW_KV.get(failKey) || "null"); } catch {}
    const checkAt = c.checkedAt || t0;
    if (typeof streak === "number") streak = { count: streak, since: checkAt, lastAt: 0 };
    if (!streak || typeof streak !== "object") streak = { count: 0, since: checkAt, lastAt: 0 };
    // A rerun carrying the same check time is the same evidence, not a new failure.
    const count = checkAt > (Number(streak.lastAt) || 0) ? (Number(streak.count) || 0) + 1 : (Number(streak.count) || 1);
    await env.HIREFLOW_KV.put(failKey, JSON.stringify({ count, since: streak.since, lastAt: Math.max(checkAt, Number(streak.lastAt) || 0) }), { expirationTtl: 900 });
    if (count >= 2) {
      const dedupKey = `sentry:alert_sent:${c.name}`;
      if (!(await env.HIREFLOW_KV.get(dedupKey))) {
        newFailures.push(c);
        await env.HIREFLOW_KV.put(dedupKey, "1", { expirationTtl: 900 });
      }
      const openInc = await env.HIREFLOW_KV.get(openKey);
      let inc = null;
      if (openInc) { try { inc = JSON.parse(await env.HIREFLOW_KV.get(openInc) || "null"); } catch {} }
      const seenAt = c.checkedAt || t0;
      if (inc && !inc.resolvedAt) {
        // Count a check once even if two runs (cron + "Run check now") report it.
        if (seenAt > (inc.lastSeenAt || 0)) { inc.lastSeenAt = seenAt; inc.occurrences = (inc.occurrences || 1) + 1; inc.message = c.message; }
        await env.HIREFLOW_KV.put(openInc, JSON.stringify(inc), { expirationTtl: 2592000 });
      } else {
        // Key derived from the streak start, so concurrent runs that both miss
        // the open pointer write the same incident instead of two.
        const key = `sentry:incident:${streak.since}:${c.name}`;
        let existing = null;
        try { existing = JSON.parse(await env.HIREFLOW_KV.get(key) || "null"); } catch {}
        await env.HIREFLOW_KV.put(key, JSON.stringify({
          service: c.name, status: c.status, message: c.message,
          detectedAt: streak.since, lastSeenAt: seenAt,
          occurrences: existing && !existing.resolvedAt ? Math.max(Number(existing.occurrences) || 1, count) : count,
          resolvedAt: null,
        }), { expirationTtl: 2592000 });
        await env.HIREFLOW_KV.put(openKey, key, { expirationTtl: 2592000 });
      }
    }
  }

  if (newFailures.length) await sendSentryAlert(env, newFailures);

  const prevOverall = prev ? prev.overallStatus : "ok";
  if (prevOverall !== "ok" && overallStatus === "ok") await sendSentryRecovery(env);

  return report;
}

async function sendSentryAlert(env, failedChecks) {
  if (!env.RESEND_API_KEY || !env.SUPERADMIN_EMAIL) return;
  const names = failedChecks.map(c => c.name).join(", ");
  const rows = failedChecks.map(c =>
    `<tr><td style="padding:6px 12px;border-bottom:1px solid #2a2f55;color:#fff;">${c.name}</td>`
    + `<td style="padding:6px 12px;border-bottom:1px solid #2a2f55;color:#ef4444;">${c.message}</td>`
    + `<td style="padding:6px 12px;border-bottom:1px solid #2a2f55;color:#9aa3c7;">${c.latencyMs}ms</td></tr>`
  ).join("");
  await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { "Authorization": `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: "Applio Sentry <sentry@appliohq.com>",
      to: [env.SUPERADMIN_EMAIL],
      subject: `[Applio Sentry] ${failedChecks.length} service${failedChecks.length > 1 ? "s" : ""} down: ${names}`,
      html: `<div style="font-family:-apple-system,sans-serif;background:#0b0b0c;color:#e6e9f5;padding:32px;border-radius:16px;">`
        + `<h2 style="color:#ef4444;margin:0 0 16px;">Service Alert</h2>`
        + `<table style="width:100%;border-collapse:collapse;font-size:14px;">`
        + `<tr><th style="text-align:left;padding:6px 12px;color:#9aa3c7;">Service</th>`
        + `<th style="text-align:left;padding:6px 12px;color:#9aa3c7;">Error</th>`
        + `<th style="text-align:left;padding:6px 12px;color:#9aa3c7;">Latency</th></tr>`
        + rows + `</table>`
        + `<p style="margin-top:20px;font-size:13px;color:#9aa3c7;">Check <a href="https://appliohq.com/admin#sentry" style="color:#6d4dfc;">Admin Sentry</a> for details.</p>`
        + `</div>`,
    }),
  }).catch(() => {});
}

async function sendSentryRecovery(env) {
  if (!env.RESEND_API_KEY || !env.SUPERADMIN_EMAIL) return;
  await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { "Authorization": `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: "Applio Sentry <sentry@appliohq.com>",
      to: [env.SUPERADMIN_EMAIL],
      subject: "[Applio Sentry] All clear -- services recovered",
      html: `<div style="font-family:-apple-system,sans-serif;background:#0b0b0c;color:#e6e9f5;padding:32px;border-radius:16px;">`
        + `<h2 style="color:#22c55e;margin:0 0 16px;">All Systems Go</h2>`
        + `<p style="color:#9aa3c7;">All monitored services are healthy again.</p>`
        + `<p style="margin-top:20px;font-size:13px;color:#9aa3c7;">Check <a href="https://appliohq.com/admin#sentry" style="color:#6d4dfc;">Admin Sentry</a> for details.</p>`
        + `</div>`,
    }),
  }).catch(() => {});
}

function _sentryOverall(results) {
  const failedCritical = results.some(c => c.status === "fail" && SENTRY_CRITICAL.has(c.name));
  const anyFail = results.some(c => c.status === "fail");
  const anyWarn = results.some(c => c.status === "warn");
  return failedCritical ? "down" : (anyFail || anyWarn) ? "degraded" : "ok";
}

// Current health and incident history, kept apart. Incidents are grouped per
// service. An incident written before open-pointers existed may never have been
// closed; when its service is healthy now it is shown as "unresolved record",
// not as recovered, because no recovery timestamp was recorded.
const SENTRY_STALE_MS = 15 * 60000;      // 3 missed 5-minute cron runs
const SENTRY_VIEW_MAX_INCIDENTS = 500;   // newest records read; older ones counted by key only
async function _sentryView(env, report) {
  // Keys are sentry:incident:<ms>:<service>; listing is cheap and paginated,
  // values are read (in bulk) only for the newest SENTRY_VIEW_MAX_INCIDENTS.
  const keys = (await _listKeys(env, "sentry:incident:")).sort((x, y) => {
    const tx = Number(x.split(":")[2]) || 0, ty = Number(y.split(":")[2]) || 0;
    return ty - tx;
  });
  const readKeys = keys.slice(0, SENTRY_VIEW_MAX_INCIDENTS);
  const incidents = (await _readPrefixJSON(env, "sentry:incident:", false, readKeys)).filter(i => i && i.service);
  incidents.sort((a, b) => (b.detectedAt || 0) - (a.detectedAt || 0));
  const now = Date.now();
  // A non-numeric or future checkedAt gives no usable age: unknown, so stale.
  const checkedAt = report && report.checkedAt;
  const ageMs = typeof checkedAt === "number" && Number.isFinite(checkedAt) && checkedAt > 0 && now - checkedAt >= 0 ? now - checkedAt : null;
  const stale = ageMs == null || ageMs > SENTRY_STALE_MS;
  const current = {};
  if (!stale) for (const c of (report && report.checks) || []) current[c.name] = c;
  const groups = {};
  for (const i of incidents) {
    const g = groups[i.service] || (groups[i.service] = { service: i.service, incidents: 0, occurrences: 0, open: 0,
      firstDetectedAt: i.detectedAt, lastSeenAt: 0, lastMessage: "", lastResolvedAt: null, unresolvedRecords: 0 });
    g.incidents++;
    g.occurrences += Number(i.occurrences) || 1;
    g.firstDetectedAt = Math.min(g.firstDetectedAt || Infinity, i.detectedAt || Infinity);
    const seen = i.lastSeenAt || i.detectedAt || 0;
    if (seen > g.lastSeenAt) { g.lastSeenAt = seen; g.lastMessage = i.message || ""; }
    if (i.resolvedAt) g.lastResolvedAt = Math.max(g.lastResolvedAt || 0, i.resolvedAt);
    else g.open++;
  }
  for (const g of Object.values(groups)) {
    const cur = current[g.service];
    g.currentStatus = cur ? cur.status : "unknown";
    g.currentCheckedAt = cur ? cur.checkedAt : null;
    // Without a fresh check there is no evidence either way.
    // Only a fresh "ok" is healthy; "warn" is degraded; anything else proves nothing.
    if (g.open && (!cur || !["ok", "warn", "fail"].includes(cur.status))) g.state = "open_record_status_unknown";
    else if (g.open && cur.status === "ok") { g.unresolvedRecords = g.open; g.state = "unresolved_record_now_healthy"; }
    else if (g.open && cur.status === "warn") { g.unresolvedRecords = g.open; g.state = "open_record_now_degraded"; }
    else if (g.open) g.state = "ongoing";
    else g.state = "resolved";
  }
  const serviceGroups = Object.values(groups).sort((a, b) => b.lastSeenAt - a.lastSeenAt);
  return {
    report, reportAgeMs: ageMs, stale, staleAfterMs: SENTRY_STALE_MS,
    serviceGroups,
    incidentTotal: keys.length,
    incidentsRead: incidents.length,
    truncated: keys.length > readKeys.length,
    incidents: incidents.slice(0, 50),
    retentionDays: 30,
  };
}

async function adminGetSentry(req, env) {
  await requireAdmin(req, env);
  const reportRaw = await env.HIREFLOW_KV.get("sentry:latest");
  return await _sentryView(env, reportRaw ? JSON.parse(reportRaw) : null);
}

async function adminRunSentry(req, env) {
  await requireAdmin(req, env);
  return await _sentryView(env, await runSentryChecks(env));
}

// ============ Weekly "log your win" email nudge (cron-driven) ============
// Retention loop: if someone who has used the Win Journal hasn't logged a win in a
// week, send ONE gentle prompt. Fully inert until env.RESEND_API_KEY is set.
// Respects unsubscribes and never emails the same person more than ~weekly.
const WIN_NUDGE_MAX_SENDS = 200;   // per run, bounds cost + protects sender reputation
const WIN_NUDGE_SCAN_CAP = 3000;   // profiles scanned per run

// Short, stable, unguessable per-email unsubscribe token derived from JWT_SECRET.
async function winUnsubToken(env, email) {
  return (await hmacHex(env.JWT_SECRET || "x", "winunsub:" + email.toLowerCase())).slice(0, 32);
}

function unsubPage(title, msg) {
  return new Response(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">`
    + `<title>${title}</title>`
    + `<div style="font:16px/1.6 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:520px;margin:12vh auto;padding:0 24px;color:#111;text-align:center;">`
    + `<div style="font-weight:800;font-size:20px;margin-bottom:8px;">${title}</div>`
    + `<p style="color:#555;">${msg}</p>`
    + `<p style="margin-top:24px;"><a href="https://appliohq.com/dashboard" style="color:#4f46e5;font-weight:600;">Back to Applio &rarr;</a></p></div>`,
    { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}

async function handleUnsubscribe(url, env) {
  const email = (url.searchParams.get("e") || "").toLowerCase().trim();
  const token = url.searchParams.get("t") || "";
  const category = (url.searchParams.get("c") || "").trim();
  if (!email || !token) return unsubPage("Invalid link", "This unsubscribe link is missing information.");

  // Category-aware unsubscribe (marketing / research / testimonial_contact). Takes effect
  // immediately: records a withdrawal in the consent system. Never touches essential email.
  if (CONSENT_CATEGORIES.includes(category)) {
    const good = await consentUnsubToken(env, email, category);
    if (token.length !== good.length || token !== good) return unsubPage("Invalid link", "This unsubscribe link isn't valid. If you keep getting emails, just reply and we'll remove you.");
    await _recordConsent(env, email, category, false, "unsubscribe-link");
    return unsubPage("You're unsubscribed", "You won't get " + category.replace("_", " ") + " emails anymore. This took effect immediately, and it doesn't affect essential account emails. You can change your choices anytime on your email preferences page.");
  }

  // Legacy path: the weekly Win-Journal reminder link (no category param).
  const good = await winUnsubToken(env, email);
  if (token.length !== good.length || token !== good) return unsubPage("Invalid link", "This unsubscribe link isn't valid. If you keep getting emails, just reply and we'll remove you.");
  await env.HIREFLOW_KV.put(`winmail_off:${email}`, "1");
  // Also clear the in-app opt-in so the dashboard toggle reflects the unsubscribe.
  try {
    const raw = await env.HIREFLOW_KV.get(`profile:${email}`);
    if (raw) { const p = JSON.parse(raw); if (p && p.emailWeeklyWin) { p.emailWeeklyWin = false; await env.HIREFLOW_KV.put(`profile:${email}`, JSON.stringify(p)); } }
  } catch { /* non-critical */ }
  return unsubPage("You're unsubscribed", "You won't get the weekly win reminder anymore. You can still turn them back on from your dashboard.");
}

// Admin-only: fire one nudge email on demand to confirm delivery works, without
// waiting for the weekly cron. Bypasses all eligibility rules (it's a raw send test).
async function adminTestWinNudge(req, env) {
  await requireAdmin(req, env);
  const body = await req.json().catch(() => ({}));
  const email = String(body.email || "").trim().toLowerCase();
  if (!email || !email.includes("@")) throw err(400, "Provide a valid email address");
  if (!env.RESEND_API_KEY) return { ok: false, error: "RESEND_API_KEY is not set on the worker." };
  const res = await sendWinNudgeEmail(env, email, 3);
  return res.ok
    ? { ok: true, email, from: env.MAIL_FROM || "Applio <noreply@appliohq.com>" }
    : { ok: false, error: "Resend rejected it: " + (res.error || ("HTTP " + res.status)) + " (from: " + (env.MAIL_FROM || "Applio <noreply@appliohq.com>") + ")" };
}

async function runWeeklyWinNudge(env) {
  await env.HIREFLOW_KV.put("sentry:cron:weekly_win", String(Date.now()));
  if (!env.RESEND_API_KEY) return { ok: false, reason: "email not configured" };
  const now = Date.now();
  const WEEK = 7 * 86400000;
  let cursor, scanned = 0, sent = 0;
  do {
    const list = await env.HIREFLOW_KV.list({ prefix: "profile:", cursor, limit: 1000 });
    cursor = list.list_complete ? null : list.cursor;
    for (const k of list.keys) {
      if (scanned >= WIN_NUDGE_SCAN_CAP || sent >= WIN_NUDGE_MAX_SENDS) { cursor = null; break; }
      scanned++;
      const email = k.name.slice("profile:".length);
      if (!email || !email.includes("@")) continue;
      if (await env.HIREFLOW_KV.get(`winmail_off:${email}`)) continue;   // hard opt-out (win-nudge unsubscribe link)
      // Consent-system enforcement: the win reminder is a re-engagement (marketing-class)
      // email, so an explicit marketing opt-out suppresses it globally. The per-email
      // emailWeeklyWin opt-in below is the specific consent; this is the category gate.
      try {
        const cdoc = JSON.parse(await env.HIREFLOW_KV.get(`consent:${email}`) || "null");
        if (cdoc && cdoc.marketing && cdoc.marketing.status === false) continue;
      } catch { /* fail open on parse error */ }
      if (await env.HIREFLOW_KV.get(`winmail_last:${email}`)) continue;  // emailed within the weekly window
      let profile;
      try { profile = JSON.parse(await env.HIREFLOW_KV.get(k.name) || "null"); } catch { continue; }
      if (!profile || profile.emailWeeklyWin !== true) continue;   // OPT-IN required, only email users who explicitly turned reminders on
      const wins = Array.isArray(profile.achievements) ? profile.achievements : [];
      if (!wins.length) continue;                          // (belt-and-suspenders: need a win to nudge about anyway)
      const lastWin = wins.reduce((m, w) => Math.max(m, (w && w.ts) || 0), 0);
      if (lastWin && now - lastWin < WEEK) continue;       // logged one recently, leave them be
      if ((await sendWinNudgeEmail(env, email, wins.length)).ok) {
        sent++;
        await env.HIREFLOW_KV.put(`winmail_last:${email}`, String(now), { expirationTtl: 561600 }); // ~6.5 days
      }
    }
  } while (cursor);
  return { ok: true, scanned, sent };
}

async function sendWinNudgeEmail(env, email, winCount) {
  const from = env.MAIL_FROM || "Applio <noreply@appliohq.com>";
  const unsub = `https://hireflow-api.pritamavuthu7.workers.dev/unsubscribe?e=${encodeURIComponent(email)}&t=${await winUnsubToken(env, email)}`;
  const addr = env.MAILING_ADDRESS || "";
  const dash = "https://appliohq.com/dashboard";
  const brag = "https://appliohq.com/brag-doc";

  // Rotate the subject line week to week so it stays fresh in a crowded inbox.
  const SUBJECTS = [
    "What did you get done this week?",
    "Don't let this week's wins slip away",
    "2 minutes now saves you hours at resume time",
    "Quick, what went well this week?",
  ];
  const subject = SUBJECTS[Math.floor(Date.now() / (7 * 86400000)) % SUBJECTS.length];

  const html = `<!doctype html><html><body style="margin:0;padding:0;background:#f4f5f8;">
  <div style="font:16px/1.65 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;max-width:520px;margin:0 auto;padding:36px 26px;color:#20242e;background:#ffffff;">
    <div style="font-weight:800;font-size:20px;color:#4f46e5;letter-spacing:-.3px;margin-bottom:26px;">Applio</div>

    <p style="font-size:21px;font-weight:700;color:#0f172a;line-height:1.35;margin:0 0 16px;">Before the week gets away from you&nbsp;, what went well?</p>

    <p style="margin:0 0 16px;color:#3a4150;">When it's finally time to update your resume or ask for a raise, hardly anyone can remember what they actually did months ago. The fix is almost embarrassingly simple: <strong>jot down one win a week, while it's fresh.</strong></p>

    <p style="margin:0 0 10px;color:#3a4150;">Think back on this week, did you&hellip;</p>
    <ul style="margin:0 0 22px;padding-left:22px;color:#3a4150;">
      <li style="margin-bottom:5px;">ship or wrap up something?</li>
      <li style="margin-bottom:5px;">hit a number, or nudge one in the right direction?</li>
      <li style="margin-bottom:5px;">unblock a teammate or fix something painful?</li>
      <li>pick up a new tool, or get handed something bigger?</li>
    </ul>
    <p style="margin:0 0 26px;color:#3a4150;">Any one of those counts. Logging it takes about 30 seconds.</p>

    <p style="margin:0 0 28px;"><a href="${dash}" style="display:inline-block;background:#4f46e5;color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:13px 24px;border-radius:8px;">Log this week's win &rarr;</a></p>

    <p style="margin:0 0 4px;color:#3a4150;">Here's the payoff: every win you log becomes a ready-to-use resume bullet and hard proof for your next review, promotion case, or raise, and it all compiles into a <a href="${brag}" style="color:#4f46e5;">one-page brag doc</a> the moment you need it. Miss the week and the memory's usually gone for good.</p>

    <p style="margin:24px 0 0;color:#3a4150;">See you next week,<br>The Applio team</p>

    <hr style="border:0;border-top:1px solid #e9ebf1;margin:30px 0 14px;">
    <p style="color:#9aa0ad;font-size:12px;line-height:1.6;margin:0;">You're getting this because you use Applio's Win Journal. It's one short email a week, and only when you haven't logged a win. <a href="${unsub}" style="color:#9aa0ad;">Unsubscribe anytime</a>.${addr ? "<br>" + addr : ""}</p>
  </div></body></html>`;
  try {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { "Authorization": `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from, to: [email], subject, html }),
    });
    if (r.ok) return { ok: true };
    let detail = "";
    try { const j = await r.json(); detail = j.message || j.error || JSON.stringify(j); }
    catch { detail = (await r.text().catch(() => "")) || `HTTP ${r.status}`; }
    return { ok: false, status: r.status, error: detail };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}

// ============ Re-engagement drip (daily cron) ============
// Sends a single contextual email to users who signed up but went inactive.
// Drip stages (by days since signup, only the first matching stage fires):
//   Day 3:  "Your resume is waiting", nudge to finish building
//   Day 7:  "Tailor to your dream job", introduce tailoring
//   Day 14: "Your resume is getting stale", come back and refresh
// Each stage fires at most once per user (tracked in KV). Requires marketing
// consent. Fully inert until RESEND_API_KEY is set.
const DRIP_SCAN_CAP = 5000;
const DRIP_MAX_SENDS = 50;

async function runReEngagementDrip(env) {
  if (!env.RESEND_API_KEY) return { ok: false, reason: "email not configured" };
  const now = Date.now();
  const DAY = 86400000;
  let cursor, scanned = 0, sent = 0;
  do {
    const list = await env.HIREFLOW_KV.list({ prefix: "user:", cursor, limit: 1000 });
    cursor = list.list_complete ? null : list.cursor;
    for (const k of list.keys) {
      if (scanned >= DRIP_SCAN_CAP || sent >= DRIP_MAX_SENDS) { cursor = null; break; }
      scanned++;
      const email = k.name.slice("user:".length);
      if (!email || !email.includes("@")) continue;
      let user;
      try { user = JSON.parse(await env.HIREFLOW_KV.get(k.name) || "null"); } catch { continue; }
      if (!user || !user.createdAt) continue;
      const age = now - user.createdAt;
      const inactive = now - (user.lastSeen || user.createdAt);
      if (inactive < 1 * DAY) continue;
      try {
        const cdoc = JSON.parse(await env.HIREFLOW_KV.get(`consent:${email}`) || "null");
        if (cdoc && cdoc.marketing && cdoc.marketing.status === false) continue;
      } catch {}
      let stage = null;
      if (age >= 14 * DAY && inactive >= 10 * DAY) stage = "drip_14";
      else if (age >= 7 * DAY && inactive >= 5 * DAY) stage = "drip_7";
      else if (age >= 3 * DAY && inactive >= 2 * DAY) stage = "drip_3";
      else if (age >= 1 * DAY && inactive >= 1 * DAY) stage = "drip_1";
      if (!stage) continue;
      if (await env.HIREFLOW_KV.get(`${stage}:${email}`)) continue;
      if (!(await canSendOutreach(env, email, "marketing"))) continue;
      const ok = await sendDripEmail(env, email, stage, user);
      if (ok) {
        sent++;
        await env.HIREFLOW_KV.put(`${stage}:${email}`, String(now));
        await markOutreachSent(env, email, "marketing", 5);
      }
    }
  } while (cursor);
  return { ok: true, scanned, sent };
}

async function sendDripEmail(env, email, stage, user) {
  const from = env.MAIL_FROM || "Applio <noreply@appliohq.com>";
  const editor = "https://appliohq.com/editor";
  const footer = await commercialEmailFooter(env, email, "marketing");
  const name = (user.name || "").split(/\s/)[0] || "there";

  const templates = {
    drip_1: {
      subject: "Your resume is 10 minutes away",
      body: `<p>Hey ${name},</p>
        <p>You created your Applio account yesterday -- nice first step! Most people who build their resume within 24 hours end up with a stronger result.</p>
        <p>Here's a quick path to a finished resume:</p>
        <ol style="padding-left:20px;margin:16px 0;">
          <li style="margin-bottom:6px;">Add your name and contact info (2 min)</li>
          <li style="margin-bottom:6px;">Drop in your last job title and a few bullets (5 min)</li>
          <li style="margin-bottom:6px;">Let AI polish your bullets with one click (1 min)</li>
        </ol>
        <p style="margin:24px 0;"><a href="${editor}" style="display:inline-block;background:#4f46e5;color:#fff;text-decoration:none;font-weight:600;font-size:15px;padding:13px 24px;border-radius:8px;">Build my resume &rarr;</a></p>
        <p>Your account is saved and waiting.</p>`,
    },
    drip_3: {
      subject: "Your resume is waiting for you",
      body: `<p>Hey ${name},</p>
        <p>You started building your resume on Applio a few days ago, nice! But it looks like there's more to do.</p>
        <p>Most people who finish their resume in the first week are <strong>3x more likely</strong> to land interviews. The hardest part is already done, you signed up.</p>
        <p style="margin:24px 0;"><a href="${editor}" style="display:inline-block;background:#4f46e5;color:#fff;text-decoration:none;font-weight:600;font-size:15px;padding:13px 24px;border-radius:8px;">Finish your resume &rarr;</a></p>
        <p>Takes about 10 minutes. Your progress is saved right where you left it.</p>`,
    },
    drip_7: {
      subject: "One resume won't cut it anymore",
      body: `<p>Hey ${name},</p>
        <p>Did you know recruiters spend an average of <strong>7 seconds</strong> scanning a resume? The ones that get interviews are tailored to each job description.</p>
        <p>Applio's AI Tailor rewrites your bullets to match the exact keywords and skills each employer is looking for, in about 30 seconds.</p>
        <p style="margin:24px 0;"><a href="${editor}#tailor" style="display:inline-block;background:#4f46e5;color:#fff;text-decoration:none;font-weight:600;font-size:15px;padding:13px 24px;border-radius:8px;">Try AI Tailor &rarr;</a></p>
        <p>Paste a job description, click Tailor, and see the difference.</p>`,
    },
    drip_14: {
      subject: "Your resume is getting stale",
      body: `<p>Hey ${name},</p>
        <p>It's been a couple of weeks since you last touched your resume. Job markets move fast, and a stale resume can cost you opportunities.</p>
        <p>Hop back in and let AI Improve polish your bullets with stronger action verbs and quantified results. It takes about 2 minutes.</p>
        <p style="margin:24px 0;"><a href="${editor}" style="display:inline-block;background:#4f46e5;color:#fff;text-decoration:none;font-weight:600;font-size:15px;padding:13px 24px;border-radius:8px;">Refresh your resume &rarr;</a></p>
        <p>Your resume is still saved. One click and you're back.</p>`,
    },
  };

  const t = templates[stage];
  if (!t) return false;
  const html = `<!doctype html><html><body style="margin:0;padding:0;background:#f4f5f8;">
    <div style="font:16px/1.65 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;max-width:520px;margin:0 auto;padding:36px 26px;color:#20242e;background:#fff;">
      <div style="font-weight:800;font-size:20px;color:#4f46e5;letter-spacing:-.3px;margin-bottom:26px;">Applio</div>
      ${t.body}
      <p style="margin:24px 0 0;color:#3a4150;">Happy job hunting,<br>The Applio team</p>
      ${footer}
    </div></body></html>`;

  try {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { "Authorization": `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from, to: [email], subject: t.subject, html }),
    });
    return r.ok;
  } catch { return false; }
}

async function aiDispatch(env, action, body) {
  switch (action) {
    case "improve":   return aiImprove(env, body);
    case "win":       return aiWin(env, body);
    case "skills":    return aiSkills(env, body);
    case "skill-gap": return aiSkillGap(env, body);
    case "linkedin":  return aiLinkedIn(env, body);
    case "salary":    return aiSalary(env, body);
    case "tailor":    return aiTailor(env, body);
    case "ats":       return aiATS(env, body);
    case "analyze":   return aiAnalyze(env, body);
    case "modernize": return aiModernize(env, body);
    case "parse":     return aiParse(env, body);
    case "interview": return aiInterview(env, body);
    case "interview-feedback": return aiInterviewFeedback(env, body);
    case "interview-kit": return aiInterviewKit(env, body);
    case "cover-letter": return aiCoverLetter(env, body);
    case "letter":       return aiLetter(env, body);
    case "assistant": return aiAssistant(env, body);
    case "autopilot": return aiAutopilot(env, body);
    default: throw err(404, "Unknown AI action");
  }
}

// Extract the generated text from a Workers AI response, robust to model shape.
// Older Llama models returned { response: "text" }; newer ones (e.g. Llama 4 Scout)
// can return response as an object/array or use OpenAI-style choices. Never assume
// it's a string, calling .trim() on a non-string was what broke every AI call.
function _aiText(res) {
  if (res == null) return "";
  if (typeof res === "string") return res;
  const asText = (v) => {
    if (typeof v === "string") return v;
    if (Array.isArray(v)) return v.map((p) => (typeof p === "string" ? p : (p && (p.text || p.content)) || "")).join("");
    if (v && typeof v === "object") return v.text || v.content || v.response || "";
    return "";
  };
  // Common Workers AI fields, then OpenAI-compatible shape.
  let t = asText(res.response) || asText(res.result && res.result.response) || asText(res.result) || asText(res.output_text);
  if (!t && Array.isArray(res.choices) && res.choices[0]) {
    const c = res.choices[0].message ? res.choices[0].message.content : res.choices[0].text;
    t = asText(c);
  }
  return typeof t === "string" ? t : "";
}

async function runAI(env, system, user, opts = {}) {
  // Try the requested (or default) model; if it errors, fall back to the fast model.
  const wanted = opts.model || FAST_MODEL;
  // Always try the other model as a fallback too, so a single deprecated/failing
  // model id can never take down every AI feature (as the 2026-05-30 deprecation did).
  const other = wanted === FAST_MODEL ? SMART_MODEL : FAST_MODEL;
  const chain = [wanted, other];
  const payload = {
    messages: [{ role: "system", content: system }, { role: "user", content: user }],
    max_tokens: opts.max_tokens || 800,
    temperature: opts.temperature ?? 0.3,
  };
  // Only route through AI Gateway when a REAL gateway id is configured. The
  // placeholder "default" usually does NOT correspond to an existing gateway, and
  // a missing/broken gateway makes EVERY AI call fail. Calling Workers AI directly
  // is strictly safer (you only lose gateway caching/analytics), so we skip it.
  const gwId = env.AI_GATEWAY_ID && env.AI_GATEWAY_ID !== "default" ? env.AI_GATEWAY_ID : null;
  let lastErr;
  for (const model of chain) {
    // If a gateway is configured, try via the gateway first, then retry the same
    // model DIRECTLY, so a gateway outage can never take down all AI.
    const attempts = gwId ? [{ gateway: { id: gwId } }, {}] : [{}];
    for (const runOpts of attempts) {
      try {
        const res = await env.AI.run(model, payload, runOpts);
        const out = _aiText(res).trim();
        if (out) return out;
        // Empty: log the shape once so an unexpected response format is diagnosable.
        try { console.error(`${model} empty/unknown response shape:`, JSON.stringify(res).slice(0, 300)); } catch (_) {}
        lastErr = new Error(`${model} returned empty response`);
      } catch (e) {
        lastErr = e;
        console.error(`AI model ${model} failed${runOpts.gateway ? " (via gateway)" : " (direct)"}:`, e.message || e);
      }
    }
  }
  // 429 / quota / neuron / limit → the account's Workers AI allowance is exhausted;
  // surface that distinctly so the UI can say "limit reached", not "busy, try again".
  const msg = (lastErr && (lastErr.message || String(lastErr))) || "unknown";
  if (/429|quota|neuron|limit|exceeded|too many/i.test(msg)) {
    throw err(429, `AI usage limit reached: ${msg}`);
  }
  throw err(502, `AI model error: ${msg}`);
}

// Streaming variant of runAI, returns a ReadableStream of SSE chunks.
// Each chunk is `data: <token>\n\n`; the stream ends with `data: [DONE]\n\n`.
// Tries FAST_MODEL first, then falls back to SMART_MODEL if streaming fails or
// yields nothing. If both streaming attempts fail, falls back to non-streaming
// runAI (which has its own model-fallback chain). This mirrors runAI's
// resilience so a single flaky model can't take down all streaming AI.
async function runAIStream(env, system, user, opts = {}, onSuccess, transformOutput) {
  const wanted = opts.model || FAST_MODEL;
  const other = wanted === FAST_MODEL ? SMART_MODEL : FAST_MODEL;
  const chain = [wanted, other];
  const payload = {
    messages: [{ role: "system", content: system }, { role: "user", content: user }],
    max_tokens: opts.max_tokens || 800,
    temperature: opts.temperature ?? 0.3,
    stream: true,
  };
  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter();
  const enc = new TextEncoder();
  const send = (chunk) => writer.write(enc.encode(`data: ${JSON.stringify(chunk)}\n\n`));
  const done = () => { writer.write(enc.encode("data: [DONE]\n\n")); writer.close(); };

  (async () => {
    let lastErr;
    // Try each model in the chain. Success = we emitted at least one token or
    // fell back inline to a full text response. Failure = throw or empty stream.
    for (const model of chain) {
      try {
        const res = await env.AI.run(model, payload);
        let emitted = false;
        let output = "";
        if (res && typeof res[Symbol.asyncIterator] === "function") {
          for await (const part of res) {
            const token = part && (part.response || (part.choices && part.choices[0] && part.choices[0].delta && part.choices[0].delta.content) || "");
            if (token) {
              if (transformOutput) output += token;
              else await send(token);
              emitted = true;
            }
          }
        } else {
          // Non-streaming response from this model: emit full text as one chunk.
          const text = _aiText(res).trim();
          if (text) {
            if (transformOutput) output = text;
            else await send(text);
            emitted = true;
          }
        }
        if (emitted) {
          if (transformOutput) await send(transformOutput(output));
          try { if (onSuccess) await onSuccess(); } catch (_) {}
          done();
          return;
        }
        // Empty response, try the next model.
        lastErr = new Error(`${model} returned empty stream`);
        console.error(`AI stream ${model} empty response, falling back`);
      } catch (e) {
        lastErr = e;
        console.error(`AI stream ${model} failed, falling back:`, e.message || e);
      }
    }
    // Both streaming models failed. Last-resort: try non-streaming runAI, which
    // has its own model-fallback chain and different gateway attempts.
    try {
      const text = await runAI(env, system, user, opts);
      if (text) {
        await send(transformOutput ? transformOutput(text) : text);
        try { if (onSuccess) await onSuccess(); } catch (_) {}
        done();
        return;
      }
    } catch (e) { lastErr = e; }

    // Everything failed. Emit an error the client can classify.
    const msg = (lastErr && (lastErr.message || String(lastErr))) || "AI error";
    await writer.write(enc.encode(`data: ${JSON.stringify({ error: msg })}\n\n`));
    writer.write(enc.encode("data: [DONE]\n\n"));
    writer.close();
  })();

  return readable;
}

// Handler for /ai/stream/{action}, same auth/gating as /ai/{action} but streams SSE.
async function aiStream(req, env, action, cors) {
  const sseHeaders = {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    ...cors,
  };
  const fail = (status, msg, retryAfter) => new Response(`data: ${JSON.stringify(retryAfter ? { error: msg, retryAfter } : { error: msg })}\n\ndata: [DONE]\n\n`, { status, headers: retryAfter ? { ...sseHeaders, "Retry-After": String(retryAfter) } : sseHeaders });

  let payload;
  try { payload = await authenticate(req, env); } catch (e) { return fail(401, e.message || "Unauthorized"); }

  const isAdmin = payload.role === "admin" || payload.role === "super";

  let body;
  try { body = await req.json(); } catch { return fail(400, "Invalid request body"); }

  let trackedUser = null;
  if (!isAdmin) {
    const [user, aiUntilRaw] = await Promise.all([
      getUser(env, payload.email).catch(() => null),
      env.HIREFLOW_KV.get("system:ai_disabled_until").catch(() => "0"),
    ]);
    const aiUntil = parseInt(aiUntilRaw || "0", 10);
    if (aiUntil > Math.floor(Date.now() / 1000)) return fail(503, "Service temporarily unavailable.");
    if (!user) return fail(404, "User not found");
    trackedUser = user;
    try { await aiBurstCheck(env, payload.email); }
    catch (e) { return fail(429, e.message, e.retryAfter); }
  }

  // Build the prompt, then stream it. Only "improve" is called from the frontend.
  let sysPrompt, userPrompt, aiOpts = {};
  if (action === "improve") {
    const { target, text, context } = body;
    if (!text || !String(text).trim()) return fail(400, "No text to improve");
    const ctx = context || {};
    const role = String(ctx.role || "").slice(0, 120);
    const company = String(ctx.company || "").slice(0, 120);
    const groundingInput = `${text}\n${role}\n${company}`;
    const roleLine = role ? `CONTEXT: This content is for the role "${role}"${company ? ` at ${company}` : ""}. Make every line clearly relevant to that role and the seniority it implies.\n` : "";
    const isSummary = target === "summary" || target === "personal";
    const mode = String(ctx.mode || "improve");
    const isSingleBullet = !!ctx.instruction;

    if (isSummary) {
      sysPrompt = GROUNDING + `\n\nYou are an elite executive resume writer. Rewrite the candidate's professional summary into a sharp, recruiter-facing pitch.\n${roleLine}\nWRITE IT SO IT:\n- Is 2-3 sentences, 40-60 words MAX, tight, zero filler.\n- Opens with a strong identity statement using only facts in the input.\n- Names 2-3 standout specific strengths, concrete nouns, not adjectives.\n- Active voice; third-person implied (no "I", no "you").\n- BANNED buzzwords: "results-driven", "dynamic", "passionate", "synergy", "self-starter", "team player", "detail-oriented", "spearheaded", "leveraged", "utilized", "orchestrated", "pioneered", "championed".\n- Plain text only, no markdown.\n\nOUTPUT: Only the rewritten summary. Nothing else.`;
      userPrompt = `Original:\n${text}\n\nRewrite it.`;
      aiOpts = { max_tokens: 200, temperature: 0.3 };
    } else if (isSingleBullet) {
      const modeInstr = {
        improve: "Make this bullet stronger and more specific.",
        quantify: "Rewrite this bullet using a metric only when the original bullet explicitly provides one. Otherwise, keep it qualitative.",
        shorten: "Make this bullet more concise without losing impact.",
        rewrite: "Rewrite this bullet more impactfully with a strong action verb."
      };
      sysPrompt = GROUNDING + `\nYou are an elite resume writer. ${modeInstr[mode] || modeInstr.improve}\n${roleLine}\nRULES:\n- Output EXACTLY one bullet, no bullet marker, no preamble.\n- One sentence, 12-20 words, starting with a strong past-tense verb.\n- BANNED verbs: Spearheaded, Leveraged, Utilized, Orchestrated, Pioneered, Championed, Facilitated.\n- Include a metric ONLY if present in the input. NEVER invent numbers.\n- Plain text only.\n\nOUTPUT: Only the single rewritten bullet. Nothing else.`;
      userPrompt = `Original bullet:\n${text}\n\nRewrite it.`;
      aiOpts = { max_tokens: 80, temperature: 0.25 };
    } else {
      sysPrompt = GROUNDING + `\n\nYou are an elite executive resume writer. Rewrite the ${target} content into tight, achievement-focused bullets.\n${roleLine}\nEvery bullet: [strong action verb] + [what you did] + [an outcome or scope stated in the input].\n\nHARD RULES:\n- Output 3-6 bullets, one per line, each starting with "• ".\n- Each bullet is ONE sentence, 12-20 words.\n- Begin each bullet with a DISTINCT strong past-tense verb. Never reuse a verb.\n- BANNED verbs: Spearheaded, Leveraged, Utilized, Orchestrated, Pioneered, Championed, Facilitated, Synergized, Endeavored.\n- Include a metric ONLY when it is explicitly stated in the input. Otherwise, keep the result qualitative.\n- Plain text only. No markdown, no headers.\n\nOUTPUT: Only the bullets. Nothing else.`;
      userPrompt = `Original content:\n${text}\n\nRewrite it.`;
      aiOpts = { max_tokens: 360, temperature: 0.25 };
    }
  } else {
    return fail(404, "Streaming not supported for this action");
  }

  const stream = await runAIStream(env, sysPrompt, userPrompt, aiOpts, async () => {
    if (!trackedUser) return;
    _recordUserFeature(trackedUser, action);
    await putUser(env, trackedUser);
    await _bumpAiUsage(env, action);
  }, output => _safeImproveText(output, text, groundingInput, isSummary));
  return new Response(stream, { headers: sseHeaders });
}

// Multi-turn variant of runAI: takes a full messages array (system + conversation).
async function runAIChat(env, messages, opts = {}) {
  const wanted = opts.model || FAST_MODEL;
  const other = wanted === FAST_MODEL ? SMART_MODEL : FAST_MODEL;
  const chain = [wanted, other];
  const payload = { messages, max_tokens: opts.max_tokens || 700, temperature: opts.temperature ?? 0.4 };
  const gwId = env.AI_GATEWAY_ID && env.AI_GATEWAY_ID !== "default" ? env.AI_GATEWAY_ID : null;
  let lastErr;
  for (const model of chain) {
    const attempts = gwId ? [{ gateway: { id: gwId } }, {}] : [{}];
    for (const runOpts of attempts) {
      try {
        const res = await env.AI.run(model, payload, runOpts);
        const out = _aiText(res).trim();
        if (out) return out;
        lastErr = new Error(`${model} returned empty response`);
      } catch (e) { lastErr = e; console.error(`AI chat ${model} failed:`, e.message || e); }
    }
  }
  const msg = (lastErr && (lastErr.message || String(lastErr))) || "unknown";
  if (/429|quota|neuron|limit|exceeded|too many/i.test(msg)) throw err(429, `AI usage limit reached: ${msg}`);
  throw err(502, `AI model error: ${msg}`);
}

// runAI + JSON parse, with ONE stricter retry if the first reply doesn't parse
// (covers prose wrappers, code fences, and truncation). Returns { obj, raw };
// obj is null only if both attempts fail, so callers keep their existing fallback.
async function runAIJSON(env, system, user, opts = {}) {
  const raw = await runAI(env, system, user, opts);
  let obj = safeJSON(raw);
  if (obj != null) return { obj, raw };
  const strictSys = system + `\n\nCRITICAL: Respond with ONLY the JSON value, no prose, no explanation, no markdown code fences. Start with { or [ and return complete, valid JSON. Do not stop early.`;
  const raw2 = await runAI(env, strictSys, user, {
    ...opts,
    max_tokens: Math.min(4096, Math.round((opts.max_tokens || 800) * 1.35)),
    temperature: Math.min(opts.temperature ?? 0.2, 0.1),
  });
  obj = safeJSON(raw2);
  return obj != null ? { obj, raw: raw2 } : { obj: null, raw };
}

// Response cache for deterministic, expensive AI calls (same input → same output).
// Keyed by SHA-256 of (namespace + input), stored in KV with a short TTL. Fail-open:
// any KV hiccup just falls through to a live AI call, never an error.
async function _aiCacheKey(ns, input) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ns + "\u0000" + input));
  return "aicache:" + ns + ":" + [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("").slice(0, 40);
}
async function aiCacheGet(env, ns, input) {
  try { const hit = await env.HIREFLOW_KV.get(await _aiCacheKey(ns, input)); return hit ? JSON.parse(hit) : null; }
  catch (_) { return null; }
}
async function aiCachePut(env, ns, input, out, ttl = 3600) {
  try { if (out != null) await env.HIREFLOW_KV.put(await _aiCacheKey(ns, input), JSON.stringify(out), { expirationTtl: ttl }); }
  catch (_) {}
}

// ============ Career assistant (conversational copilot) ============
async function aiAssistant(env, { messages, resume }) {
  const history = (Array.isArray(messages) ? messages : [])
    .filter(m => m && (m.role === "user" || m.role === "assistant") && m.content)
    .slice(-12)
    .map(m => ({ role: m.role, content: String(m.content).slice(0, 4000) }));
  if (!history.length || history[history.length - 1].role !== "user") {
    throw err(400, "Send a message to the assistant.");
  }
  const resumeCtx = resume && Object.keys(resume).length
    ? JSON.stringify(resume).slice(0, 5000)
    : "(the user hasn't built a resume yet, encourage them to start one in the Resume Builder)";
  const sys = `${GROUNDING}

You are Applio's AI career assistant, a sharp, encouraging career coach for job seekers.
You help with: resume feedback and rewrites, tailoring to a job, interview prep, job-search strategy, cover letters, LinkedIn, career direction, and salary/negotiation.

Style:
- Concise and direct. Short paragraphs and bullet points, never walls of text.
- Warm and motivating, but honest. No fluff, no restating the question.
- Never use overused AI-resume clichés: "spearheaded", "leveraged", "utilized", "orchestrated", "pioneered", "championed", "results-driven", "passionate". Write like a real career coach, plain and specific.
- Ground every answer in the user's actual resume below; reference their real roles/skills.
- If asked to write or rewrite something, output the finished text.
- If a question needs info you don't have, ask ONE focused follow-up.
- If a question is unrelated to careers/jobs, gently steer back.
- Point users to Applio's tools when relevant (Resume Builder, AI Tailor, ATS Check, Analysis, Interview Prep, Best Match, Job Tracker).

The user's current resume (JSON):
${resumeCtx}`;
  const reply = await runAIChat(env, [{ role: "system", content: sys }, ...history],
    { model: SMART_MODEL, max_tokens: 700, temperature: 0.35 });
  return { reply };
}

// ============ Improve writing ============
async function aiImprove(env, { target, text, context }) {
  if (!text || !text.trim()) {
    return { text: "Add some content first, then click AI Improve to refine it." };
  }
  const isSummary = target === "summary" || target === "personal";
  const ctx = context || {};
  // Role/company context makes bullets relevant to the actual position instead of generic.
  const role = String(ctx.role || "").slice(0, 120);
  const company = String(ctx.company || "").slice(0, 120);
  const roleLine = role
    ? `CONTEXT: This content is for the role "${role}"${company ? ` at ${company}` : ""}. Make every line clearly relevant to that role and the seniority it implies.`
    : "";

  const body = isSummary
    ? `You are an elite executive resume writer. Rewrite the candidate's professional summary into a sharp, recruiter-facing pitch.
${roleLine}

WRITE IT SO IT:
- Is 2-3 sentences, 40-60 words MAX, tight, zero filler.
- Opens with a strong identity statement: "[Title/role] with [X years / core domain]…" using only facts in the input.
- Names 2-3 standout, specific strengths (skills, domains, or scope), concrete nouns, not adjectives.
- Ends with the value the candidate brings to a hiring manager for this kind of role.
- Active voice; third-person implied (no "I", no "you").
- BANNED buzzwords: "results-driven", "dynamic", "passionate", "synergy", "self-starter", "team player", "detail-oriented", "hard-working", "go-getter", "spearheaded", "leveraged", "utilized", "orchestrated", "pioneered", "championed".
- Write like a hiring manager describing the candidate to their boss: plain, specific, no corporate theater.
- Preserves the candidate's real facts, never invent titles, numbers, employers, or achievements.
- Plain text only, no markdown, no headers, no quotation marks.

Before answering, silently check: under 60 words? no banned buzzword? no invented fact? Fix any that fail.

OUTPUT: Only the rewritten summary. Nothing else.`
    : `You are an elite executive resume writer. Rewrite the ${target} content into tight, achievement-focused bullets a top recruiter would love.
${roleLine}

Every bullet follows the impact formula: [strong action verb] + [what you did] + [an outcome or scope stated in the input].

HARD RULES, follow exactly:
- Output 3-6 bullets, one per line, each starting with "• ".
- Each bullet is ONE sentence, 12-20 words. Never a second sentence or trailing "which…" clause.
- Begin each bullet with a DISTINCT strong past-tense verb (Led, Built, Shipped, Reduced, Designed, Drove, Architected, Launched, Cut, Scaled, Automated, Negotiated). Never reuse a verb.
- Lead with impact. Include a metric (%, $, time, scale, users, headcount) ONLY if explicitly stated in the input. Otherwise, keep the result qualitative.
- Keep real facts; prefer concrete outcomes over stacked adjectives.
- BANNED openers/phrases (never use): "Responsible for", "Worked on", "Helped", "Assisted with", "Tasked with", "Duties included", "Successfully", "In order to", "Various".
- BANNED verbs (overused AI-resume clichés, never use): "Spearheaded", "Leveraged", "Utilized", "Orchestrated", "Pioneered", "Championed", "Facilitated", "Synergized", "Endeavored". Use plain, specific verbs instead (Led, Built, Cut, Shipped, Grew, Ran, Designed, Reduced, Automated, Launched, Negotiated, Delivered).
- Write like a hiring manager describing the candidate's work to their boss: plain, specific, no corporate theater.
- Plain text only. No markdown, no headers, no preamble, no closing remarks.

Before answering, silently self-check each bullet: unique strong verb? not a banned verb? one sentence, ≤20 words? no invented number? Fix any that fail.

EXAMPLES (weak input → strong bullet):
  "Responsible for the website and worked on making it faster."
    → "• Improved the marketing site experience by refining performance and usability."
  "Helped the sales team with reports and did some analysis to find trends."
    → "• Built sales reports and analyzed trends to support the sales team."
  "Managed engineers and shipped features."
    → "• Led engineers through delivery of core product features."

OUTPUT: Only the bullets, one per line, each starting with "• ". Nothing else.`;
  const sys = GROUNDING + "\n\n" + body;
  // Stronger model + low temperature + tight token budget so the AI stays accurate and
  // can't ramble into fabricated paragraphs.
  const opts = isSummary
    ? { model: SMART_MODEL, max_tokens: 240, temperature: 0.3 }
    : { model: SMART_MODEL, max_tokens: 360, temperature: 0.25 };
  const out = await runAI(env, sys, `Candidate content:\n${text}\n\nRewrite it.`, opts);
  let cleaned = out
    .replace(/^(here'?s?( is)?|sure[,!]?|certainly[,!]?|of course[,!]?)[^]*?:\s*/i, "")
    .replace(/^["']|["']$/g, "")
    .trim();
  // For bullets, enforce format + strip banned openers in CODE so a chatty model can
  // never slip fluff past us: one tight sentence per bullet, ≤20 words, distinct verbs.
  if (!isSummary) cleaned = _tightenBullets(cleaned);
  return { text: _safeImproveText(cleaned, text, `${text}\n${role}\n${company}`, isSummary) };
}

// ============ Polish one win-journal note into a resume-ready bullet ============
// Free for all (it drives the win-logging habit and shows AI value). Grounded so
// it never invents facts, it only rewrites what the user actually wrote.
async function aiWin(env, { text, context }) {
  if (!text || !text.trim()) return { text: "" };
  const role = String((context && context.role) || "").slice(0, 120);
  const roleLine = role ? `CONTEXT: this is for a "${role}" role, keep it relevant to that.\n` : "";
  const sys = GROUNDING + `

You are an elite resume writer. Turn the candidate's rough note about something they accomplished into ONE polished, achievement-focused resume bullet.
${roleLine}HARD RULES:
- Output EXACTLY one bullet, starting with "• ".
- One sentence, 12-20 words, leading with a strong past-tense verb (Led, Built, Shipped, Reduced, Designed, Drove, Launched, Cut, Scaled, Automated, Improved).
- Lead with impact. Keep any real metric from the note; NEVER invent numbers, tools, names, dates, or scope that aren't in the note.
- No buzzwords (results-driven, dynamic, passionate, team player, detail-oriented, hard-working, spearheaded, leveraged, utilized, orchestrated, pioneered, championed).
- Plain text only, output only the bullet, nothing else.`;
  const out = await runAI(env, sys, `Rough note:\n${text}\n\nPolish it into one bullet.`, { model: SMART_MODEL, max_tokens: 90, temperature: 0.25 });
  const bullet = (_tightenBullets(out).split("\n")[0] || "").replace(/^•\s*/, "").trim();
  return { text: bullet || text.trim() };
}

// Backstop that guarantees concise bullets regardless of model output: strips list
// markers/markdown, keeps only the first sentence of each bullet (trailing sentences
// are almost always padding), hard-caps ~20 words, and limits to 6 bullets.
// Weak/filler openers to strip so a bullet always leads with a strong verb.
const _WEAK_OPENERS = /^(responsible for|worked on|tasked with|assisted with|assisted in|helped to|helped with|helped|duties included|in charge of|was |were |involved in|participated in|successfully )/i;
const _BANNED_VERBS = /^(spearheaded|leveraged|utilized|orchestrated|pioneered|championed|facilitated|synergized|endeavored|effectuated)\b/i;
function _tightenBullets(out) {
  const lines = out.split("\n").map(l => l.trim()).filter(Boolean);
  const bullets = [];
  const usedVerbs = new Set();
  for (const line of lines) {
    let s = line.replace(/^\s*(?:[••*\-]+|\d+[.)])\s*/, "").replace(/\*\*/g, "").trim();
    if (!s) continue;
    // Strip weak/filler openers and overused AI-smell verbs so the bullet leads with a real action.
    let prev;
    do { prev = s; s = s.replace(_WEAK_OPENERS, "").trim(); } while (s !== prev && _WEAK_OPENERS.test(s));
    if (!s) continue;
    s = s.replace(_BANNED_VERBS, "").trim();
    if (!s) continue;
    const m = s.match(/^(.*?[.!?])(?:\s+\S[^]*)?$/);      // keep first sentence only
    if (m) s = m[1].trim();
    const words = s.split(/\s+/);
    if (words.length > 20) s = words.slice(0, 20).join(" ").replace(/[,;:]+$/, "") + ".";
    if (!/[.!?]$/.test(s)) s += ".";
    s = s.charAt(0).toUpperCase() + s.slice(1);
    // De-duplicate the leading verb so bullets don't all start with the same word.
    const verb = s.split(/\s+/)[0].toLowerCase().replace(/[^a-z]/g, "");
    if (verb && usedVerbs.has(verb) && bullets.length) continue;
    if (verb) usedVerbs.add(verb);
    bullets.push("• " + s);
    if (bullets.length >= 6) break;
  }
  return bullets.length ? bullets.join("\n") : out;
}

const _QUANTITATIVE_TOKEN_RE = /(?:[$€£]\s*)?\b\d[\d,]*(?:\.\d+)?(?:\s*%|\s*(?:k|m|b|hours?|days?|weeks?|months?|years?|people|employees|engineers|users|clients|customers|projects|features|reports))?\b|\b(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|dozen|hundred|thousand|million|billion|couple|several)\b/gi;

function _hasUnsupportedQuantity(output, input) {
  const source = String(input || "").toLowerCase().replace(/\s+/g, "");
  const tokens = String(output || "").match(_QUANTITATIVE_TOKEN_RE) || [];
  return tokens.some(token => !source.includes(token.toLowerCase().replace(/\s+/g, "")));
}

function _safeImproveText(output, original, groundingInput, isSummary) {
  if (!_hasUnsupportedQuantity(output, groundingInput)) return output;
  const source = String(original || "").trim();
  return isSummary ? source : _tightenBullets(source);
}

// ============ Generative-output safety net =====================================
// Defense in depth for the prose generators (cover letter, letter, summary). The
// GROUNDING prompt + self-checks steer the model; these catch the failures that slip
// through, so a real professional never sees a placeholder, a refusal, a JSON blob, or
// a "Here's your..." preamble in what they're about to send to an employer.

// Strip the artifacts a chatty/small model tends to leak around good output.
function _cleanProse(text) {
  let s = String(text == null ? "" : text);
  s = s.replace(/^```[a-z]*\s*|\s*```$/gi, "");                 // code fences
  // Leading preamble like "Sure! Here's your cover letter:" up to the first blank line.
  s = s.replace(/^\s*(sure|certainly|of course|absolutely|here(?:'s| is)|below is|i'?d be happy to)[^\n]*:\s*\n+/i, "");
  s = s.replace(/^\s*["'“”]+|["'“”]+\s*$/g, "");                // wrapping quotes
  return s.trim();
}

// Unfilled placeholders the model was told never to emit: [Company], {{name}}, <role>// XXXX, [Your achievement], etc. Presence means the output is not send-ready.
const _PLACEHOLDER_RE = /\[[^\]\n]{1,40}\]|\{\{[^}\n]{1,40}\}\}|<[A-Za-z][^>\n]{0,38}>|\bX{3,}\b|\b(?:your name here|insert [a-z ]+|company name|job title)\b/i;
// The model refused or broke character instead of producing content.
const _REFUSAL_RE = /\b(as an ai|i (?:can'?t|cannot|am unable|'m unable)|i do not have|i'm sorry,? but|language model)\b/i;

// Returns a reason string if the text is not safe to show, else "". Callers throw a
// friendly error on a non-empty reason rather than surfacing broken content.
function _brokenReason(text, { minLen = 40 } = {}) {
  const s = String(text || "").trim();
  if (s.replace(/\s+/g, "").length < minLen) return "too-short";
  if (_REFUSAL_RE.test(s)) return "refusal";
  if (_PLACEHOLDER_RE.test(s)) return "placeholder";
  if (/^\s*[{[][\s\S]*[}\]]\s*$/.test(s)) return "json-leak";   // raw JSON leaked into a prose field
  return "";
}

// ============ Suggest skills ============
async function aiSkills(env, { experience }) {
  const cacheKey = JSON.stringify(experience || {}).slice(0, 3000);
  const cached = await aiCacheGet(env, "skills", cacheKey);
  if (cached) return cached;
  const sys = GROUNDING + "\n\n" + `You extract resume-ready skills that are DEMONSTRATED in the candidate's work history.

Return a clean comma-separated list of 10-16 skills, each one directly evidenced by the described work, a tool they clearly used, a methodology they clearly applied, or a responsibility they clearly held.

Rules:
- Only include a skill if the experience gives real evidence for it. Do NOT list skills just because they are common for the job title. When in doubt, leave it out.
- Use the candidate's own tools/technologies verbatim; never swap in adjacent tools they didn't mention (e.g. don't add "Kubernetes" just because they mention Docker).
- Use industry-standard naming (e.g. "Project Management", not "managing projects").
- No duplicates. No generic filler like "Teamwork", "Hard worker", "Detail-oriented".
- No explanations, no numbering, no preamble.

OUTPUT: Just the comma-separated list. Nothing else.`;
  const raw = await runAI(env, sys,
    `Experience:\n${JSON.stringify(experience).slice(0, 3000)}`,
    { model: SMART_MODEL, max_tokens: 250, temperature: 0.15 });
  // Strip preambles and quotation marks
  const cleaned = raw
    .replace(/^[^a-z]*here[^:]*:\s*/i, "")
    .replace(/^["']|["']$/g, "")
    .split("\n")[0]
    .trim();
  const out = { skills: cleaned };
  await aiCachePut(env, "skills", cacheKey, cleaned ? out : null, 86400);
  return out;
}

// ============ Skill-gap coach ============
// Compares a target role against the skills already on the resume and surfaces the
// highest-impact missing skills. Free (drives the career-copilot loop). Grounded:
// "relevant" must be verbatim from the user's own list; it never invents skills the
// candidate has, and frames gaps as "verify you have it / learn it", not "claim it".
// ============ Salary insights ============
// Pay ranges for a role + location. PRIMARY source: Adzuna's live histogram
// (real listings). FALLBACK: the LLM's general knowledge, clearly disclaimed.
// The frontend renders the source so users can tell "live market data" from
// "AI estimate."
//
// Adzuna countries the API supports. Location strings we can't confidently map
// fall through to 'us' since that's the largest pool.
const ADZUNA_COUNTRIES = new Set(["at","au","be","br","ca","ch","de","es","fr","gb","in","it","mx","nl","nz","pl","sg","us","za"]);
function inferAdzunaCountry(loc) {
  const s = String(loc || "").toLowerCase();
  if (!s) return "us";
  // Explicit country codes / names
  if (/\b(united kingdom|uk|england|scotland|wales|london|manchester|birmingham|leeds|glasgow|edinburgh|bristol)\b/.test(s)) return "gb";
  if (/\b(canada|toronto|vancouver|montreal|ottawa|calgary|edmonton)\b/.test(s)) return "ca";
  if (/\b(australia|sydney|melbourne|brisbane|perth|adelaide)\b/.test(s)) return "au";
  if (/\b(germany|deutschland|berlin|munich|hamburg|frankfurt|cologne)\b/.test(s)) return "de";
  if (/\b(france|paris|lyon|marseille|toulouse|nice)\b/.test(s)) return "fr";
  if (/\b(india|bangalore|bengaluru|mumbai|delhi|hyderabad|pune|chennai|kolkata)\b/.test(s)) return "in";
  if (/\b(singapore)\b/.test(s)) return "sg";
  if (/\b(new zealand|auckland|wellington|christchurch)\b/.test(s)) return "nz";
  if (/\b(netherlands|amsterdam|rotterdam|the hague)\b/.test(s)) return "nl";
  if (/\b(spain|madrid|barcelona|valencia|seville)\b/.test(s)) return "es";
  if (/\b(italy|rome|milan|naples|turin)\b/.test(s)) return "it";
  if (/\b(brazil|sao paulo|são paulo|rio|brasilia)\b/.test(s)) return "br";
  if (/\b(mexico|cdmx|guadalajara|monterrey)\b/.test(s)) return "mx";
  return "us";
}

// Adzuna currency by country, histogram values come back in local currency
// without a currency tag, so we tag it ourselves.
const ADZUNA_CURRENCY = { us:"USD", gb:"GBP", ca:"CAD", au:"AUD", de:"EUR", fr:"EUR",
  in:"INR", sg:"SGD", nz:"NZD", nl:"EUR", es:"EUR", it:"EUR", br:"BRL", mx:"MXN",
  at:"EUR", be:"EUR", ch:"CHF", pl:"PLN", za:"ZAR" };

// Compute percentiles from Adzuna's histogram: `{ "10000": count, "20000": count, ... }`
// where each key is a lower salary bucket boundary. We expand into a weighted list
// then read p25/p50/p75; ignores obviously-empty buckets so noise doesn't skew the range.
function percentilesFromHistogram(histogram) {
  const buckets = Object.entries(histogram || {})
    .map(([k, v]) => [Number(k), Number(v) || 0])
    .filter(([k, v]) => k > 0 && v > 0)
    .sort((a, b) => a[0] - b[0]);
  const total = buckets.reduce((sum, [, v]) => sum + v, 0);
  if (total < 8) return null; // too little signal, fall back to AI
  const pAt = (p) => {
    const target = total * p;
    let cum = 0;
    for (const [k, v] of buckets) {
      cum += v;
      if (cum >= target) return k;
    }
    return buckets[buckets.length - 1][0];
  };
  return { p25: pAt(0.25), p50: pAt(0.50), p75: pAt(0.75), count: total };
}

async function adzunaSalary(env, { role, location }) {
  const appId = env.ADZUNA_APP_ID, appKey = env.ADZUNA_APP_KEY;
  if (!appId || !appKey) return null;
  const country = inferAdzunaCountry(location);
  if (!ADZUNA_COUNTRIES.has(country)) return null;
  const params = new URLSearchParams({
    app_id: appId, app_key: appKey,
    what: role, "content-type": "application/json"
  });
  if (location) params.set("where", location);
  const url = `https://api.adzuna.com/v1/api/jobs/${country}/histogram?${params.toString()}`;
  try {
    const r = await fetch(url, { cf: { cacheTtl: 86400, cacheEverything: true } });
    if (!r.ok) return null;
    const j = await r.json().catch(() => null);
    const p = percentilesFromHistogram(j && j.histogram);
    if (!p) return null;
    return {
      low: p.p25, median: p.p50, high: p.p75,
      currency: ADZUNA_CURRENCY[country] || "USD",
      country, sampleSize: p.count
    };
  } catch (_) { return null; }
}

// JSearch salary — aggregates from Google/LinkedIn/Indeed/Glassdoor listings
// Returns percentiles computed from job_min_salary / job_max_salary fields
async function jsearchSalary(env, { role, location }) {
  const key = env.JSEARCH_KEY;
  if (!key) return null;
  // During a JSearch limit, skip straight to the next salary source.
  if (await jsearchCooldown(env)) return null;
  const country = inferAdzunaCountry(location);
  const q = (location ? `${role} in ${location}` : role).slice(0, 200);
  const params = new URLSearchParams({
    query: q,
    page: "1",
    num_pages: "2",
    date_posted: "month"
  });
  if (country) params.set("country", country);
  const apiUrl = `https://jsearch.p.rapidapi.com/search-v2?${params.toString()}`;
  try {
    const r = await fetch(apiUrl, {
      headers: { "x-rapidapi-key": key, "x-rapidapi-host": "jsearch.p.rapidapi.com" },
      cf: { cacheEverything: true, cacheTtlByStatus: { "200-299": 86400, "300-599": 0 } }
    });
    if (!r.ok) { await jsearchRecord(env, r, "salary"); return null; }
    const data = await r.json().catch(() => null);
    const jobs = (data && data.data && Array.isArray(data.data.jobs)) ? data.data.jobs
      : (data && Array.isArray(data.data)) ? data.data : null;
    await jsearchRecord(env, r, "salary", !!jobs);
    if (!jobs || !jobs.length) return null;

    const salaries = [];
    for (const j of jobs) {
      const min = j.job_min_salary;
      const max = j.job_max_salary;
      const currency = j.job_salary_currency || "USD";
      if (min && max && min > 0 && max > 0) {
        salaries.push({ min: Number(min), max: Number(max), currency });
      }
    }
    if (!salaries.length) return null;

    const mids = salaries.map(s => (s.min + s.max) / 2).sort((a, b) => a - b);
    const n = mids.length;
    const pAt = (p) => mids[Math.min(n - 1, Math.max(0, Math.floor(p * (n - 1))))];
    const low = Math.round(pAt(0.25));
    const median = Math.round(pAt(0.50));
    const high = Math.round(pAt(0.75));
    const currency = salaries[0].currency;

    return { low, median, high, currency, country: (country || "us").toUpperCase(), sampleSize: n, source: "jsearch" };
  } catch (_) { return null; }
}

// BLS OES API — official US government wage data by SOC code and area
// Free, no key required (v1: 25 req/day), or free key for v2 (500 req/day)
// Returns percentiles: P10, P25, Median, P75, P90 (annual)
async function blsSalary(env, { role, location }) {
  // Map common job titles to SOC codes (Standard Occupational Classification)
  const SOC_MAP = {
    "software engineer": "151252", "software developer": "151252", "web developer": "151254",
    "frontend developer": "151254", "backend developer": "151252", "fullstack developer": "151252",
    "mobile developer": "151252", "devops engineer": "151244", "site reliability engineer": "151244",
    "data engineer": "151242", "data scientist": "152051", "ml engineer": "151242",
    "ai engineer": "151242", "security engineer": "151212", "cloud engineer": "151244",
    "platform engineer": "151244", "systems engineer": "151244", "network engineer": "151241",
    "qa engineer": "151253", "test engineer": "151253", "sdet": "151253",
    "engineering manager": "119041", "tech lead": "151252", "staff engineer": "151252",
    "principal engineer": "151252", "architect": "151244", "cto": "111011",
    "product manager": "113011", "project manager": "113011", "program manager": "113011",
    "designer": "271024", "ux designer": "271024", "ui designer": "271024",
    "product designer": "271024", "data analyst": "152051", "business analyst": "151121",
    "sales engineer": "151251", "solutions architect": "151244",
    "account executive": "113011", "sales rep": "413011", "customer success": "113011",
    "recruiter": "131071", "hr manager": "113121", "operations manager": "113011",
    "marketing manager": "112021", "content writer": "273043", "copywriter": "273043"
  };

  const targetLower = role.toLowerCase();
  let socCode = null;
  for (const [title, code] of Object.entries(SOC_MAP)) {
    if (targetLower.includes(title)) { socCode = code; break; }
  }
  if (!socCode) return null; // No SOC mapping

  // Map location to BLS area code
  // Format: OE + U + areatype(1) + area(7) + industry(6) + occupation(6) + datatype(2)
  // areatype: N=national, S=state, M=metro
  // area: 0000000=national, state FIPS, metro CBSA
  let prefix = "OEUN"; // national
  let area = "0000000";
  const locLower = location.toLowerCase();

  const METRO_MAP = {
    "san francisco": "0041860", "san jose": "0041940", "oakland": "0041884",
    "new york": "0035620", "nyc": "0035620", "manhattan": "0035620",
    "seattle": "0042660", "boston": "0014460", "austin": "0012420",
    "denver": "0019740", "chicago": "0016980", "atlanta": "0012060",
    "los angeles": "0031080", "la": "0031080", "san diego": "0041740",
    "washington": "0047900", "dc": "0047900", "dallas": "0019100",
    "houston": "0026420", "miami": "0033100", "philadelphia": "0037980",
    "phoenix": "0038060", "portland": "0038900", "minneapolis": "0033460"
  };

  const STATE_MAP = {
    "california": "0600000", "ca": "0600000", "new york": "3600000", "ny": "3600000",
    "texas": "4800000", "tx": "4800000", "washington": "5300000", "wa": "5300000",
    "massachusetts": "2500000", "ma": "2500000", "colorado": "0800000", "co": "0800000",
    "illinois": "1700000", "il": "1700000", "georgia": "1300000", "ga": "1300000",
    "florida": "1200000", "fl": "1200000", "virginia": "5100000", "va": "5100000",
    "north carolina": "3700000", "nc": "3700000", "oregon": "4100000", "or": "4100000"
  };

  if (METRO_MAP[locLower]) { prefix = "OEUM"; area = METRO_MAP[locLower]; }
  else if (STATE_MAP[locLower]) { prefix = "OEUS"; area = STATE_MAP[locLower]; }
  // else national (default)

  // Datatypes: 11=P10, 12=P25, 13=Median, 14=P75, 15=P90 (annual)
  const datatypes = ["11", "12", "13", "14", "15"];
  const seriesIds = datatypes.map(dt => `${prefix}${area}000000${socCode}${dt}`);

  const payload = { seriesid: seriesIds, startyear: "2024", endyear: "2024" };
  let apiUrl = "https://api.bls.gov/publicAPI/v1/timeseries/data/";
  if (env.BLS_API_KEY) {
    apiUrl = "https://api.bls.gov/publicAPI/v2/timeseries/data/";
    payload.registrationkey = env.BLS_API_KEY;
  }

  try {
    const r = await fetch(apiUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      cf: { cacheEverything: true, cacheTtlByStatus: { "200-299": 86400, "300-599": 0 } }
    });
    if (!r.ok) return null;
    const data = await r.json().catch(() => null);
    if (!data || data.status !== "REQUEST_SUCCEEDED") return null;

    const results = {};
    for (const s of data.Results.series) {
      if (s.data && s.data[0]) {
        const dt = s.seriesID.slice(-2);
        const val = s.data[0].value;
        const footnotes = s.data[0].footnotes || [];
        // BLS caps at $239,200 - value "-" with footnote code 5
        if (val !== "-" && val !== "") {
          results[dt] = parseInt(val, 10);
        }
      }
    }

    // Need at least median
    if (!results["13"]) return null;

    const low = results["12"] || Math.round(results["13"] * 0.7);
    const median = results["13"];
    const high = results["14"] || Math.round(results["13"] * 1.3);
    const p10 = results["11"] || Math.round(low * 0.8);
    const p90 = results["15"] || Math.round(high * 1.15);

    return {
      low, median, high,
      currency: "USD",
      country: "US",
      sampleSize: data.Results.series.length,
      source: "bls",
      bls: { socCode, area: prefix === "OEUN" ? "national" : (prefix === "OEUS" ? "state" : "metro"), p10, p25: low, p75: high, p90 }
    };
  } catch (_) { return null; }
}

// Job search. Prefers JSearch (RapidAPI, aggregates Google for Jobs -> LinkedIn /
// Indeed / Glassdoor / ZipRecruiter) when its key is set; falls back to Adzuna
// when JSearch is limited (429, shared cooldown) or unavailable, so a spent
// JSearch quota does not take job search down.
async function jobSearch(req, env) {
  const url = new URL(req.url);
  const query = (url.searchParams.get("q") || "").trim();
  const location = (url.searchParams.get("location") || "").trim();
  const page = Math.max(1, Math.min(10, parseInt(url.searchParams.get("page")) || 1));
  if (!query) throw err(400, "Search query is required.");
  const f = jobSearchFilters(url.searchParams);
  return applyJobFilters(await jobSearchRaw(env, { query, location, page, f }), f);
}

// Optional filters. days: posted within N days (default 30, "any" = no limit).
// distance: km from location. salary_min: annual pay floor. remote=1. sort=date.
function jobSearchFilters(sp) {
  const d = sp.get("days");
  const days = d === "any" ? 0 : ([1, 3, 7, 30].includes(Number(d)) ? Number(d) : 30);
  return {
    days,
    distance: Math.max(0, Math.min(200, parseInt(sp.get("distance")) || 0)),
    salaryMin: Math.max(0, Math.min(10000000, parseInt(sp.get("salary_min")) || 0)),
    remote: sp.get("remote") === "1",
    sort: sp.get("sort") === "date" ? "date" : "relevance",
  };
}

const _PAY_PER_YEAR = { YEAR: 1, MONTH: 12, WEEK: 52, DAY: 260, HOUR: 2080 };
const _REMOTE_RX = /\bremote\b|work from home|\bwfh\b/i;

// Adzuna applies days, distance, salary_min and sort itself (see jobSearchAdzuna).
// JSearch always runs one fixed, edge-cached query (last month) so a filter change
// never spends its small quota; its results are filtered here instead. filters
// reports how each active filter was applied: provider, local, keyword (text match
// only, no structured signal) or unsupported (not applied).
function applyJobFilters(res, f) {
  const az = res.source === "adzuna";
  const applied = {};
  let list = res.results;
  const before = list.length;
  if (f.days) {
    const cutoff = Date.now() - (f.days + 1) * 86400000;
    list = list.filter(j => { const t = Date.parse(j.created); return isNaN(t) || t >= cutoff; });
    applied.days = az || f.days === 30 ? "provider" : "local";
  } else {
    applied.days = az ? "provider" : "unsupported";
  }
  if (f.distance) applied.distance = az ? "provider" : "unsupported";
  if (f.salaryMin) {
    if (az) applied.salary_min = "provider";
    else {
      applied.salary_min = "local";
      list = list.filter(j => {
        const per = _PAY_PER_YEAR[String(j.salary_period || "YEAR").toUpperCase()] || 1;
        const top = Math.max(Number(j.salary_max) || 0, Number(j.salary_min) || 0);
        return top * per >= f.salaryMin;
      });
    }
  }
  if (f.remote) {
    if (az) { applied.remote = "keyword"; list = list.filter(j => _REMOTE_RX.test([j.title, j.location, j.description].join(" "))); }
    else { applied.remote = "local"; list = list.filter(j => j.remote === true); }
  }
  if (f.sort === "date") {
    applied.sort = az ? "provider" : "local";
    if (!az) list = list.slice().sort((a, b) => (Date.parse(b.created) || 0) - (Date.parse(a.created) || 0));
  }
  return { ...res, results: list, filtered_out: before - list.length, filters: applied };
}

async function jobSearchRaw(env, { query, location, page, f }) {
  const adzuna = !!(env.ADZUNA_APP_ID && env.ADZUNA_APP_KEY);
  if (env.JSEARCH_KEY) {
    const cd = await jsearchCooldown(env);
    if (!cd) {
      try { return await jobSearchJSearch(env, { query, location, page }); }
      catch (e) { if (!adzuna || !e.jsearchUnavailable) throw e; }
    } else if (!adzuna) {
      throw err(503, "Job search has reached its data provider's limit. Please try again later.");
    }
  }
  if (adzuna) {
    if (!env.JSEARCH_KEY) return await jobSearchAdzuna(env, { query, location, page, f });
    // Fallback: record whether the Adzuna search itself worked (monitoring evidence).
    try {
      const res = await jobSearchAdzuna(env, { query, location, page, f });
      await adzunaFallbackRecord(env, true, 200);
      return res;
    } catch (e) { await adzunaFallbackRecord(env, false, e.status || 0); throw e; }
  }
  throw err(503, "Job search is temporarily unavailable.");
}

// JSearch (RapidAPI). Location is folded into the query string; country is a
// 2-letter hint. No total-count field, so pagination grows one page at a time.
async function jobSearchJSearch(env, { query, location, page }) {
  const country = inferAdzunaCountry(location);
  const q = (location ? `${query} in ${location}` : query).slice(0, 200);
  const params = new URLSearchParams({ query: q, page: String(page), num_pages: "1", date_posted: "month" });
  if (country) params.set("country", country);
  // JSearch v5's search endpoint is /search-v2 (/search 404s).
  const apiUrl = `https://jsearch.p.rapidapi.com/search-v2?${params.toString()}`;
  // A thrown fetch or a provider error is marked jsearchUnavailable so jobSearch can use Adzuna.
  const unavailable = (status, message) => { const e = err(status, message); e.jsearchUnavailable = true; return e; };
  let r;
  try {
    r = await fetch(apiUrl, {
      headers: { "x-rapidapi-key": env.JSEARCH_KEY, "x-rapidapi-host": "jsearch.p.rapidapi.com" },
      cf: { cacheEverything: true, cacheTtlByStatus: { "200-299": 1800, "300-599": 0 } },
    });
  } catch { throw unavailable(502, "Job search failed. Try again."); }
  if (!r.ok) {
    await jsearchRecord(env, r, "job-search");
    const body = await r.text().catch(() => "");
    console.warn("JSearch job-search failed:", r.status, body.slice(0, 300));
    if (r.status === 401 || r.status === 403) throw unavailable(503, "Job search is temporarily unavailable.");
    if (r.status === 429) throw unavailable(503, "Job search has reached its data provider's limit. Please try again later.");
    throw unavailable(502, "Job search failed. Try again.");
  }
  const data = await r.json().catch(() => null);
  // v5 shape: { status, data: { jobs: [...] } }
  const jobs = (data && data.data && Array.isArray(data.data.jobs)) ? data.data.jobs
    : (data && Array.isArray(data.data)) ? data.data : null;
  await jsearchRecord(env, r, "job-search", !!jobs);
  if (!jobs) throw unavailable(502, "Invalid response from job search.");
  const results = jobs.map(j => ({
    title: j.job_title || "",
    company: j.employer_name || "",
    location: j.job_location || [j.job_city, j.job_state, j.job_country].filter(Boolean).join(", ") || (j.job_is_remote ? "Remote" : ""),
    description: (j.job_description || "").slice(0, 300),
    url: j.job_apply_link || (j.apply_options && j.apply_options[0] && j.apply_options[0].apply_link) || j.job_google_link || "",
    salary_min: j.job_min_salary || null,
    salary_max: j.job_max_salary || null,
    currency: j.job_salary_currency || "USD",
    salary_period: j.job_salary_period || null,
    salary_source: (j.job_min_salary || j.job_max_salary) ? "listed" : null,
    created: j.job_posted_at_datetime_utc || (j.job_posted_at_timestamp ? new Date(j.job_posted_at_timestamp * 1000).toISOString() : ""),
    category: j.job_is_remote ? "Remote" : "",
    contract_type: "",
    contract_time: j.job_employment_type || "",
    remote: typeof j.job_is_remote === "boolean" ? j.job_is_remote : null,
    publisher: j.job_publisher || "",
    source: "jsearch",
  }));
  return {
    results,
    total: results.length,
    page,
    pages: results.length >= 10 ? Math.min(10, page + 1) : page,   // JSearch gives no total; allow "next" while pages are full
    country: (country || "us").toUpperCase(),
    source: "jsearch",
  };
}

async function jobSearchAdzuna(env, { query, location, page, f = {} }) {
  const appId = env.ADZUNA_APP_ID, appKey = env.ADZUNA_APP_KEY;
  const country = inferAdzunaCountry(location);
  const params = new URLSearchParams({
    app_id: appId,
    app_key: appKey,
    results_per_page: "20",
    what: query.slice(0, 200),
    "content-type": "application/json",
    sort_by: f.sort === "date" ? "date" : "relevance",
  });
  if (location) params.set("where", location.slice(0, 200));
  // Without max_days_old Adzuna returns ads of any age; relevance sort can surface
  // year-old listings. Default is 30 days (see jobSearchFilters).
  if (f.days) params.set("max_days_old", String(f.days));
  if (f.distance && location) params.set("distance", String(f.distance));
  if (f.salaryMin) params.set("salary_min", String(f.salaryMin));

  const apiUrl = `https://api.adzuna.com/v1/api/jobs/${country}/search/${page}?${params.toString()}`;
  // Cache only successful responses so a credentials fix takes effect immediately.
  const r = await fetch(apiUrl, { cf: { cacheEverything: true, cacheTtlByStatus: { "200-299": 3600, "300-599": 0 } } });
  if (!r.ok) {
    const body = await r.text().catch(() => "");
    console.warn("Adzuna job-search failed:", r.status, body.slice(0, 300));
    if (r.status === 401 || r.status === 403) throw err(503, "Job search is temporarily unavailable.");
    if (r.status === 429) throw err(503, "Job search is busy right now. Please try again in a minute.");
    throw err(502, "Job search failed. Try again.");
  }
  const data = await r.json().catch(() => null);
  if (!data || !Array.isArray(data.results)) throw err(502, "Invalid response from job search.");

  const currency = ADZUNA_CURRENCY[country] || "USD";
  const results = (data.results || []).map(j => ({
    title: j.title || "",
    company: (j.company && j.company.display_name) || "",
    location: (j.location && j.location.display_name) || "",
    description: (j.description || "").slice(0, 300),
    url: j.redirect_url || "",
    salary_min: j.salary_min || null,
    salary_max: j.salary_max || null,
    currency,
    salary_period: null,
    // salary_is_predicted "1": Adzuna's own estimate, not pay from the ad.
    salary_source: (j.salary_min || j.salary_max) ? (String(j.salary_is_predicted) === "1" ? "estimated" : "listed") : null,
    created: j.created || "",
    category: (j.category && j.category.label) || "",
    contract_type: j.contract_type || "",
    contract_time: j.contract_time || "",
    remote: null,
    publisher: "",
    source: "adzuna",
  }));

  return {
    results,
    total: data.count || 0,
    page,
    pages: Math.min(10, Math.ceil((data.count || 0) / 20)),
    country: country.toUpperCase(),
    source: "adzuna",
  };
}

// ===== Student program (retired) =====
// Applio is free for everyone, so there is nothing to claim. The route stays for
// cached clients; existing studentUntil fields are left as they are.
async function claimStudent(req, env) {
  await authenticate(req, env);
  return { ok: true, free: true, message: "Applio is free for everyone, students included." };
}

// ===== Personal website (portfolio) from resume =====
// Opt-in only. The user picks a slug and chooses whether to show contact info.
// Public route /p/:slug renders their resume as a portfolio page.

function normalizeSlug(s) {
  return String(s || "").toLowerCase().trim().replace(/[^a-z0-9-]/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
}

async function getSiteConfig(req, env) {
  const payload = await authenticate(req, env);
  const email = payload.email.toLowerCase();
  const raw = await env.HIREFLOW_KV.get(`sitecfg:${email}`);
  const cfg = raw ? JSON.parse(raw) : null;
  return { config: cfg };
}

async function publishSite(req, env) {
  const payload = await authenticate(req, env);
  const email = payload.email.toLowerCase();
  const user = await getUser(env, email);
  const body = await req.json();
  const slug = normalizeSlug(body.slug);
  if (slug.length < 3) throw err(400, "Choose a slug with at least 3 letters or numbers.");

  // Slug must be free, or already owned by this user.
  const owner = await env.HIREFLOW_KV.get(`site:${slug}`);
  if (owner && owner.toLowerCase() !== email) throw err(409, "That link is already taken. Try another.");

  // A resume must exist to publish.
  const resumeRaw = await env.HIREFLOW_KV.get(`resume:${email}`);
  if (!resumeRaw) throw err(400, "Build and save your resume before publishing a site.");

  // Release any previous slug this user held.
  const prevRaw = await env.HIREFLOW_KV.get(`sitecfg:${email}`);
  if (prevRaw) {
    const prev = JSON.parse(prevRaw);
    if (prev.slug && prev.slug !== slug) {
      try { await env.HIREFLOW_KV.delete(`site:${prev.slug}`); } catch (_) {}
    }
  }

  const cfg = {
    slug,
    showEmail: !!body.showEmail,
    showPhone: !!body.showPhone,
    showLinkedin: body.showLinkedin !== false,
    theme: ["indigo", "slate", "emerald", "rose"].includes(body.theme) ? body.theme : "indigo",
    published: true,
    updatedAt: Date.now(),
  };
  await env.HIREFLOW_KV.put(`site:${slug}`, email);
  await env.HIREFLOW_KV.put(`sitecfg:${email}`, JSON.stringify(cfg));
  const base = env.SITE_URL || "https://appliohq.com";
  return { ok: true, url: `${base}/p/${slug}`, config: cfg };
}

async function unpublishSite(req, env) {
  const payload = await authenticate(req, env);
  const email = payload.email.toLowerCase();
  const raw = await env.HIREFLOW_KV.get(`sitecfg:${email}`);
  if (raw) {
    const cfg = JSON.parse(raw);
    if (cfg.slug) { try { await env.HIREFLOW_KV.delete(`site:${cfg.slug}`); } catch (_) {} }
    cfg.published = false;
    await env.HIREFLOW_KV.put(`sitecfg:${email}`, JSON.stringify(cfg));
  }
  return { ok: true };
}

function esc(s) {
  return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

async function renderPublicSite(slug, env) {
  slug = normalizeSlug(slug);
  const email = slug ? await env.HIREFLOW_KV.get(`site:${slug}`) : null;
  if (!email) throw err(404, "Not found");
  const cfgRaw = await env.HIREFLOW_KV.get(`sitecfg:${email.toLowerCase()}`);
  const cfg = cfgRaw ? JSON.parse(cfgRaw) : null;
  if (!cfg || !cfg.published) throw err(404, "Not found");
  const resumeRaw = await env.HIREFLOW_KV.get(`resume:${email.toLowerCase()}`);
  if (!resumeRaw) throw err(404, "Not found");
  const r = JSON.parse(resumeRaw);
  const html = buildPortfolioHtml(r, cfg, env);
  return new Response(html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Cache-Control": "public, max-age=300",
    },
  });
}

function buildPortfolioHtml(r, cfg, env) {
  const p = r.personal || {};
  const themes = {
    indigo: { accent: "#6366f1", bg: "#0f1120", soft: "#1a1d33" },
    slate:  { accent: "#0ea5e9", bg: "#0f172a", soft: "#1e293b" },
    emerald:{ accent: "#10b981", bg: "#0c1a14", soft: "#14261d" },
    rose:   { accent: "#f43f5e", bg: "#1a0f14", soft: "#2a1720" },
  };
  const t = themes[cfg.theme] || themes.indigo;
  const name = esc(p.fullName || "Your Name");
  const contacts = [];
  if (cfg.showEmail && p.email) contacts.push(`<a href="mailto:${esc(p.email)}">${esc(p.email)}</a>`);
  if (cfg.showPhone && p.phone) contacts.push(`<span>${esc(p.phone)}</span>`);
  if (p.location) contacts.push(`<span>${esc(p.location)}</span>`);
  if (cfg.showLinkedin && p.linkedin) {
    const li = String(p.linkedin).replace(/^https?:\/\//, "");
    contacts.push(`<a href="https://${esc(li)}" rel="noopener nofollow">${esc(li)}</a>`);
  }
  const expHtml = (r.experience || []).map(e => {
    const dates = [e.start, e.end].filter(Boolean).join(", ");
    const desc = String(e.description || "").split("\n").filter(Boolean)
      .map(l => `<li>${esc(l.replace(/^[•\-\*]\s*/, ""))}</li>`).join("");
    return `<div class="item">
      <div class="item-head"><h3>${esc(e.title || "")}</h3><span class="dates">${esc(dates)}</span></div>
      <div class="sub">${esc([e.company, e.location].filter(Boolean).join(" · "))}</div>
      ${desc ? `<ul>${desc}</ul>` : ""}
    </div>`;
  }).join("");
  const eduHtml = (r.education || []).map(e => {
    const dates = [e.start, e.end].filter(Boolean).join(", ");
    const deg = [e.degree, e.field].filter(Boolean).join(", ");
    return `<div class="item">
      <div class="item-head"><h3>${esc(e.school || "")}</h3><span class="dates">${esc(dates)}</span></div>
      <div class="sub">${esc(deg)}</div>
    </div>`;
  }).join("");
  let skills = [];
  if (r.skills && Array.isArray(r.skills.categories)) {
    for (const c of r.skills.categories) if (Array.isArray(c.items)) skills = skills.concat(c.items);
  }
  const skillsHtml = skills.length ? `<div class="chips">${skills.map(s => `<span class="chip">${esc(s)}</span>`).join("")}</div>` : "";
  const projHtml = (r.projects || []).map(pr => `<div class="item">
      <div class="item-head"><h3>${esc(pr.name || pr.title || "")}</h3></div>
      ${pr.description ? `<p>${esc(pr.description)}</p>` : ""}
    </div>`).join("");
  const base = env.SITE_URL || "https://appliohq.com";

  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${name}${p.title ? ", " + esc(p.title) : ""}</title>
<meta name="description" content="${name}'s professional profile.">
<meta property="og:title" content="${name}">
<meta property="og:type" content="profile">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap">
<style>
  :root { --accent:${t.accent}; --bg:${t.bg}; --soft:${t.soft}; --text:#e8eaf2; --muted:#9aa0b5; --border:rgba(255,255,255,.09); }
  * { box-sizing:border-box; }
  body { margin:0; font-family:'Inter',system-ui,sans-serif; background:var(--bg); color:var(--text); line-height:1.6; }
  .wrap { max-width:760px; margin:0 auto; padding:64px 24px 80px; }
  header { border-bottom:1px solid var(--border); padding-bottom:28px; margin-bottom:36px; }
  h1 { font-size:clamp(30px,6vw,44px); font-weight:800; letter-spacing:-1px; margin:0 0 6px; }
  .title { color:var(--accent); font-weight:600; font-size:17px; }
  .contacts { display:flex; flex-wrap:wrap; gap:14px; margin-top:16px; font-size:14px; color:var(--muted); }
  .contacts a { color:var(--muted); text-decoration:none; border-bottom:1px solid var(--border); }
  .contacts a:hover { color:var(--accent); }
  .summary { font-size:17px; margin:22px 0 0; color:var(--text); }
  section { margin-top:40px; }
  h2 { font-size:13px; text-transform:uppercase; letter-spacing:1.5px; color:var(--accent); font-weight:700; margin:0 0 18px; }
  .item { margin-bottom:24px; }
  .item-head { display:flex; justify-content:space-between; align-items:baseline; gap:12px; flex-wrap:wrap; }
  .item h3 { font-size:17px; font-weight:700; margin:0; }
  .dates { color:var(--muted); font-size:13px; white-space:nowrap; }
  .sub { color:var(--muted); font-size:14.5px; margin-top:2px; }
  .item ul { margin:10px 0 0; padding-left:18px; }
  .item li { margin-bottom:5px; font-size:14.5px; }
  .item p { font-size:14.5px; color:var(--text); margin:6px 0 0; }
  .chips { display:flex; flex-wrap:wrap; gap:8px; }
  .chip { background:var(--soft); border:1px solid var(--border); border-radius:999px; padding:6px 13px; font-size:13px; }
  footer { margin-top:56px; padding-top:24px; border-top:1px solid var(--border); text-align:center; font-size:13px; color:var(--muted); }
  footer a { color:var(--accent); text-decoration:none; }
</style>
</head><body>
<div class="wrap">
  <header>
    <h1>${name}</h1>
    ${p.title ? `<div class="title">${esc(p.title)}</div>` : ""}
    ${contacts.length ? `<div class="contacts">${contacts.join("")}</div>` : ""}
    ${p.summary ? `<p class="summary">${esc(p.summary)}</p>` : ""}
  </header>
  ${expHtml ? `<section><h2>Experience</h2>${expHtml}</section>` : ""}
  ${projHtml ? `<section><h2>Projects</h2>${projHtml}</section>` : ""}
  ${eduHtml ? `<section><h2>Education</h2>${eduHtml}</section>` : ""}
  ${skillsHtml ? `<section><h2>Skills</h2>${skillsHtml}</section>` : ""}
  <footer>Made with <a href="${esc(base)}" rel="noopener">Applio</a></footer>
</div>
</body></html>`;
}

async function aiSalary(env, { role, location, level, resume }) {
  const target = String(role || "").trim().slice(0, 120);
  if (!target) throw err(400, "Enter a job title to see salary ranges.");
  const loc = String(location || "").trim().slice(0, 120);
  const lvl = String(level || "").trim().slice(0, 40);
  // Light resume context (seniority signal only) improves the estimate without PII.
  let years = "";
  try {
    const exp = (resume && Array.isArray(resume.experience)) ? resume.experience : [];
    if (exp.length) years = `${exp.length} listed role(s)`;
  } catch (_) {}

  // "v3" namespace for enriched data
  const cacheKey = (target + "|" + loc + "|" + lvl).toLowerCase().slice(0, 300);
  const cached = await aiCacheGet(env, "salaryv3", cacheKey);
  if (cached) return cached;

  // --- 1) Try Adzuna's live histogram first (real market data) ---
  const az = await adzunaSalary(env, { role: target, location: loc });
  if (az && az.median > 0) {
    const median = az.median;
    const low = az.low;
    const high = az.high;
    const p10 = Math.round(low * 0.8);
    const p25 = low;
    const p75 = high;
    const p90 = Math.round(high * 1.15);

    // Estimate bonus/equity for tech roles
    const isTech = /engineer|developer|software|data|ml|ai|devops|cloud|backend|frontend|fullstack|mobile|web|security|platform|infrastructure|site reliability|sre|architect/i.test(target);
    const bonusPct = isTech ? 0.12 : 0.08;
    const equityPct = isTech ? 0.06 : 0.03;
    const base = median;
    const bonus = Math.round(base * bonusPct);
    const equity = Math.round(base * equityPct);

    // Experience level breakdown
    const levels = {
      "Entry": { low: Math.round(low * 0.7), median: Math.round(median * 0.75), high: Math.round(high * 0.8) },
      "Mid": { low: Math.round(low * 0.9), median: Math.round(median * 0.95), high: Math.round(high * 0.9) },
      "Senior": { low: low, median: median, high: high },
      "Lead / Staff": { low: Math.round(low * 1.2), median: Math.round(median * 1.3), high: Math.round(high * 1.25) }
    };

    // Location comparison (major tech hubs)
    const locationMult = { "san francisco": 1.45, "new york": 1.35, "seattle": 1.25, "boston": 1.2, "austin": 1.1, "denver": 1.05, "chicago": 1.0, "atlanta": 0.95, "remote": 1.0 };
    const locKey = loc.toLowerCase();
    const mult = locationMult[locKey] || 1.0;
    const locations = Object.entries(locationMult).map(([name, m]) => ({
      name: name.charAt(0).toUpperCase() + name.slice(1),
      low: Math.round(low * m),
      median: Math.round(median * m),
      high: Math.round(high * m)
    }));

    // Remote differential (tech roles often pay same or slightly less for remote)
    const remotePct = isTech ? -3 : 0;

    // Market trend (simplified)
    const trend = isTech ? "up" : "flat";
    const trendPct = isTech ? "8" : "2";

    const out = {
      role: target,
      location: loc || `Not specified (${az.country.toUpperCase()} national)`,
      currency: az.currency,
      period: "year",
      low, median, high,
      level: lvl || "",
      base, bonus, equity,
      factors: [
        "Sample: " + az.sampleSize.toLocaleString() + " live job postings",
        "Range is 25th, 75th percentile of advertised base pay",
        "Actual offers vary with company size, seniority, and negotiation",
        isTech ? "Tech roles typically include 10-15% bonus + equity" : "Bonus typically 5-10% of base"
      ],
      negotiation: "Anchor at the 75th percentile (" + Math.round(high).toLocaleString() +
        " " + az.currency + ") when you can point to comparable listings, recruiters expect a range, not a single number.",
      confidence: az.sampleSize >= 100 ? "high" : (az.sampleSize >= 30 ? "medium" : "low"),
      source: "adzuna",
      sampleSize: az.sampleSize,
      estimate: false,
      disclaimer: "Based on " + az.sampleSize.toLocaleString() + " live listings from Adzuna in the last 3 months. Advertised base pay only, excludes bonus/equity.",
      // Enhanced fields
      levels,
      locations,
      remotePct,
      trend,
      trendPct: trend === "up" ? "8" : "2"
    };
    await aiCachePut(env, "salaryv3", cacheKey, out, 86400);
    return out;
  }

  // --- 2) Try JSearch (RapidAPI) as second live source ---
  const js = await jsearchSalary(env, { role: target, location: loc });
  if (js && js.median > 0) {
    const median = js.median;
    const low = js.low;
    const high = js.high;
    const p10 = Math.round(low * 0.8);
    const p25 = low;
    const p75 = high;
    const p90 = Math.round(high * 1.15);

    const isTech = /engineer|developer|software|data|ml|ai|devops|cloud|backend|frontend|fullstack|mobile|web|security|platform|infrastructure|site reliability|sre|architect/i.test(target);
    const bonusPct = isTech ? 0.12 : 0.08;
    const equityPct = isTech ? 0.06 : 0.03;
    const base = median;
    const bonus = Math.round(base * bonusPct);
    const equity = Math.round(base * equityPct);

    const levels = {
      "Entry": { low: Math.round(low * 0.7), median: Math.round(median * 0.75), high: Math.round(high * 0.8) },
      "Mid": { low: Math.round(low * 0.9), median: Math.round(median * 0.95), high: Math.round(high * 0.9) },
      "Senior": { low: low, median: median, high: high },
      "Lead / Staff": { low: Math.round(low * 1.2), median: Math.round(median * 1.3), high: Math.round(high * 1.25) }
    };

    const locationMult = { "san francisco": 1.45, "new york": 1.35, "seattle": 1.25, "boston": 1.2, "austin": 1.1, "denver": 1.05, "chicago": 1.0, "atlanta": 0.95, "remote": 1.0 };
    const locKey = loc.toLowerCase();
    const mult = locationMult[locKey] || 1.0;
    const locations = Object.entries(locationMult).map(([name, m]) => ({
      name: name.charAt(0).toUpperCase() + name.slice(1),
      low: Math.round(low * m),
      median: Math.round(median * m),
      high: Math.round(high * m)
    }));

    const remotePct = isTech ? -3 : 0;
    const trend = isTech ? "up" : "flat";
    const trendPct = isTech ? "8" : "2";

    const out = {
      role: target,
      location: loc || `Not specified (${js.country.toUpperCase()} national)`,
      currency: js.currency,
      period: "year",
      low, median, high,
      level: lvl || "",
      base, bonus, equity,
      factors: [
        "Sample: " + js.sampleSize.toLocaleString() + " live job postings from JSearch",
        "Range is 25th, 75th percentile of advertised base pay",
        "Actual offers vary with company size, seniority, and negotiation",
        isTech ? "Tech roles typically include 10-15% bonus + equity" : "Bonus typically 5-10% of base"
      ],
      negotiation: "Anchor at the 75th percentile (" + Math.round(high).toLocaleString() +
        " " + js.currency + ") when you can point to comparable listings, recruiters expect a range, not a single number.",
      confidence: js.sampleSize >= 100 ? "high" : (js.sampleSize >= 30 ? "medium" : "low"),
      source: "jsearch",
      sampleSize: js.sampleSize,
      estimate: false,
      disclaimer: "Based on " + js.sampleSize.toLocaleString() + " live listings from JSearch (Google/LinkedIn/Indeed/Glassdoor) in the last month. Advertised base pay only, excludes bonus/equity.",
      levels,
      locations,
      remotePct,
      trend,
      trendPct: trend === "up" ? "8" : "2"
    };
    await aiCachePut(env, "salaryv3", cacheKey, out, 86400);
    return out;
  }

  // --- 3) Try BLS OES (official US gov data) as third live source ---
  const bls = await blsSalary(env, { role: target, location: loc });
  if (bls && bls.median > 0) {
    const median = bls.median;
    const low = bls.low;
    const high = bls.high;
    const p10 = bls.bls?.p10 || Math.round(low * 0.8);
    const p25 = low;
    const p75 = high;
    const p90 = bls.bls?.p90 || Math.round(high * 1.15);

    const isTech = /engineer|developer|software|data|ml|ai|devops|cloud|backend|frontend|fullstack|mobile|web|security|platform|infrastructure|site reliability|sre|architect/i.test(target);
    const bonusPct = isTech ? 0.12 : 0.08;
    const equityPct = isTech ? 0.06 : 0.03;
    const base = median;
    const bonus = Math.round(base * bonusPct);
    const equity = Math.round(base * equityPct);

    const levels = {
      "Entry": { low: Math.round(low * 0.7), median: Math.round(median * 0.75), high: Math.round(high * 0.8) },
      "Mid": { low: Math.round(low * 0.9), median: Math.round(median * 0.95), high: Math.round(high * 0.9) },
      "Senior": { low: low, median: median, high: high },
      "Lead / Staff": { low: Math.round(low * 1.2), median: Math.round(median * 1.3), high: Math.round(high * 1.25) }
    };

    const locationMult = { "san francisco": 1.45, "new york": 1.35, "seattle": 1.25, "boston": 1.2, "austin": 1.1, "denver": 1.05, "chicago": 1.0, "atlanta": 0.95, "remote": 1.0 };
    const locKey = loc.toLowerCase();
    const mult = locationMult[locKey] || 1.0;
    const locations = Object.entries(locationMult).map(([name, m]) => ({
      name: name.charAt(0).toUpperCase() + name.slice(1),
      low: Math.round(low * m),
      median: Math.round(median * m),
      high: Math.round(high * m)
    }));

    const remotePct = isTech ? -3 : 0;
    const trend = isTech ? "up" : "flat";
    const trendPct = isTech ? "8" : "2";

    const out = {
      role: target,
      location: loc || `Not specified (${bls.bls?.area || "national"})`,
      currency: bls.currency,
      period: "year",
      low, median, high,
      level: lvl || "",
      base, bonus, equity,
      factors: [
        "Source: BLS OEWS May 2024 (official US employer survey)",
        "Range is 25th, 75th percentile of annual base wages",
        "Covers ~830 occupations, national/state/metro areas",
        isTech ? "Tech roles typically include 10-15% bonus + equity" : "Bonus typically 5-10% of base",
        "Note: BLS caps wages at $239,200/yr; high percentiles may be capped"
      ],
      negotiation: "Anchor at the 75th percentile (" + Math.round(high).toLocaleString() +
        " " + bls.currency + ") — BLS data is employer-reported, used in federal wage determinations.",
      confidence: "high",
      source: "bls",
      sampleSize: bls.sampleSize,
      estimate: false,
      disclaimer: "Based on BLS Occupational Employment and Wage Statistics (OEWS), May 2024. Employer-reported base wages only. Top-coded at $239,200/yr.",
      levels,
      locations,
      remotePct,
      trend,
      trendPct: trend === "up" ? "8" : "2",
      bls: bls.bls
    };
    await aiCachePut(env, "salaryv3", cacheKey, out, 86400);
    return out;
  }

  // --- 4) Fall back to the LLM's general knowledge (clearly disclaimed) ---

  const sys = GROUNDING + "\n\n" + `You are a compensation analyst. Give a realistic ESTIMATED annual pay range for a role, based on your general knowledge of typical market compensation. You do not have live market data, so these are informed estimates, be honest about that.

Return STRICT JSON only, no markdown, in exactly this shape:
{
  "role": "<normalized role title>",
  "location": "<normalized location, or 'Not specified'>",
  "currency": "<ISO code appropriate to the location, e.g. USD, GBP, EUR, INR>",
  "period": "year",
  "low": <integer, ~10th-25th percentile base pay>,
  "median": <integer, typical base pay>,
  "high": <integer, ~75th-90th percentile base pay>,
  "level": "<seniority you assumed, e.g. Entry / Mid / Senior>",
  "factors": [ "<3-5 short bullets on what moves pay up or down for this role>" ],
  "negotiation": "<one concrete, specific negotiation tip for this role>",
  "confidence": "<low | medium | high, based on how standardized pay is for this role/market>",
  "base": <integer, median base salary>,
  "bonus": <integer, estimated annual bonus>,
  "equity": <integer, estimated annualized equity>,
  "levels": {
    "Entry": { "low": <int>, "median": <int>, "high": <int> },
    "Mid": { "low": <int>, "median": <int>, "high": <int> },
    "Senior": { "low": <int>, "median": <int>, "high": <int> },
    "Lead / Staff": { "low": <int>, "median": <int>, "high": <int> }
  },
  "locations": [
    { "name": "<city>", "low": <int>, "median": <int>, "high": <int> },
    ...
  ],
  "remotePct": <integer, percent difference remote vs on-site, negative if remote pays less>,
  "trend": "<up | down | flat>",
  "trendPct": "<string, e.g. '8'>"
}

Rules:
- Numbers are BASE salary (exclude bonus/equity) unless the role is normally quoted with tips/commission, then note that in factors.
- Keep low < median < high, all realistic and internally consistent for the stated location's cost of living and currency.
- If no location is given, estimate a national average for a major English-speaking market and set location to "Not specified (national average)".
- Never fabricate a false precision; round to sensible increments.
- factors are specific to THIS role, not generic ("years of experience" alone is too vague).
- bonus: typical annual cash bonus as integer
- equity: typical annualized equity grant as integer
- levels: provide Entry/Mid/Senior/Lead-Staff breakdowns
- locations: provide 5-7 major market comparisons
- remotePct: percent difference (negative = remote pays less)
- trend: market direction, trendPct: YoY change percentage`;

  const user = `ROLE: ${target}
LOCATION: ${loc || "(not specified)"}
SENIORITY HINT: ${lvl || years || "(infer from role title)"}

Return the JSON.`;

  const raw = await runAI(env, sys, user, { model: SMART_MODEL, max_tokens: 800, temperature: 0.2 });
  let data = null;
  try { data = JSON.parse(raw.replace(/^```(?:json)?\s*|```$/g, "").trim()); }
  catch { const m = raw.match(/\{[\s\S]*\}/); if (m) { try { data = JSON.parse(m[0]); } catch {} } }
  if (!data || typeof data.median !== "number") {
    throw err(502, "Couldn't estimate a range for that role, try a more common job title.");
  }
  const int = (v) => { const n = Math.round(Number(v) || 0); return n > 0 ? n : 0; };
  let low = int(data.low), median = int(data.median), high = int(data.high);
  // Guarantee low <= median <= high even if the model slips.
  const sorted = [low, median, high].filter(n => n > 0).sort((a, b) => a - b);
  if (sorted.length === 3) { low = sorted[0]; median = sorted[1]; high = sorted[2]; }
  // Plausibility guard: reject nonsensical figures rather than show a made-up number as
  // fact. Annual pay in any real market sits well inside these bounds; a spread wider
  // than 6x low..high signals the model guessed. Fail cleanly instead of misinforming.
  if (median < 5000 || median > 5000000 || (low && high && high > low * 6)) {
    throw err(502, "Couldn't estimate a reliable range for that. Try a more specific or common job title.");
  }

  // Ensure enhanced fields exist with sensible defaults
  const base = int(data.base) || median;
  const bonus = int(data.bonus) || Math.round(median * 0.1);
  const equity = int(data.equity) || Math.round(median * 0.05);
  const levels = data.levels || {
    "Entry": { low: Math.round(low * 0.7), median: Math.round(median * 0.75), high: Math.round(high * 0.8) },
    "Mid": { low: Math.round(low * 0.9), median: Math.round(median * 0.95), high: Math.round(high * 0.9) },
    "Senior": { low: low, median: median, high: high },
    "Lead / Staff": { low: Math.round(low * 1.2), median: Math.round(median * 1.3), high: Math.round(high * 1.25) }
  };
  const locations = Array.isArray(data.locations) && data.locations.length ? data.locations : [
    { name: "San Francisco", low: Math.round(low * 1.45), median: Math.round(median * 1.45), high: Math.round(high * 1.45) },
    { name: "New York", low: Math.round(low * 1.35), median: Math.round(median * 1.35), high: Math.round(high * 1.35) },
    { name: "Seattle", low: Math.round(low * 1.25), median: Math.round(median * 1.25), high: Math.round(high * 1.25) },
    { name: "Boston", low: Math.round(low * 1.2), median: Math.round(median * 1.2), high: Math.round(high * 1.2) },
    { name: "Austin", low: Math.round(low * 1.1), median: Math.round(median * 1.1), high: Math.round(high * 1.1) },
    { name: "Denver", low: Math.round(low * 1.05), median: Math.round(median * 1.05), high: Math.round(high * 1.05) },
    { name: "Remote (US)", low: low, median: median, high: high }
  ];
  const remotePct = data.remotePct !== undefined ? data.remotePct : -3;
  const trend = data.trend || "flat";
  const trendPct = data.trendPct || "2";

  const out = {
    role: String(data.role || target).slice(0, 120),
    location: String(data.location || (loc || "Not specified")).slice(0, 120),
    currency: String(data.currency || "USD").slice(0, 8).toUpperCase(),
    period: "year",
    low, median, high,
    level: String(data.level || lvl || "").slice(0, 40),
    base, bonus, equity,
    factors: Array.isArray(data.factors) ? data.factors.map(f => String(f).slice(0, 200)).filter(Boolean).slice(0, 5) : [],
    negotiation: String(data.negotiation || "").slice(0, 300),
    confidence: ["low", "medium", "high"].includes(String(data.confidence)) ? data.confidence : "medium",
    source: "ai-estimate",
    estimate: true,
    disclaimer: "AI estimate from general market knowledge, not live data. Verify against listings and sites like Levels.fyi, Glassdoor, or the BLS before deciding.",
    // Enhanced fields
    levels,
    locations,
    remotePct,
    trend,
    trendPct
  };
  await aiCachePut(env, "salaryv3", cacheKey, out, 86400);
  return out;
}

async function aiSkillGap(env, { role, skills, context, jobDescription }) {
  const target = String(role || "").trim().slice(0, 120);
  const jd = String(jobDescription || "").trim().slice(0, 6000);
  if (!target && !jd) return { missing: [], relevant: [], note: "no-input" };
  const have = Array.isArray(skills) ? skills.map(s => String(s || "").slice(0, 60)).filter(Boolean).slice(0, 80) : [];
  const ctx = String(context || "").slice(0, 1800);
  const cacheKey = ((jd ? "jd" : "role") + "|" + target + "|" + have.join(",") + "|" + (jd ? jd.slice(0, 1600) : ctx)).slice(0, 2400);
  const cached = await aiCacheGet(env, "skillgap", cacheKey);
  if (cached) return cached;

  const shape = `Return STRICT JSON only, no markdown, in exactly this shape:
{
  "missing": [ { "skill": "<short skill or tool name>", "why": "<one concise sentence on why it matters>" } ],
  "relevant": [ "<the candidate's CURRENT skills that fit, verbatim from their list>" ]
}`;
  let sys, user;
  if (jd) {
    // Posting-specific: draw requirements ONLY from the pasted job description (real
    // text the user provided), so nothing is invented about what the job wants.
    sys = GROUNDING + "\n\n" + `You are an expert recruiter and ATS analyst. Compare a candidate's current resume skills against a SPECIFIC job posting, and surface the most important skills/tools/qualifications the POSTING requires that are MISSING from the candidate's skills.

${shape}

Rules:
- Draw "missing" ONLY from skills/requirements that actually appear in the job posting text below AND are not already in the candidate's current skills. NEVER invent a requirement the posting doesn't state.
- Order by how central each is to the posting. 6-10 items.
- Each "skill" is a concrete tool, technology, methodology, or credential the posting names, never a vague trait.
- "why" is one short sentence on how the posting uses or requires it.
- "relevant" contains ONLY the candidate's CURRENT skills (verbatim) that the posting also asks for.`;
    user = `JOB POSTING:
${jd}

CANDIDATE'S CURRENT RESUME SKILLS: ${have.length ? have.join(", ") : "(none listed)"}

Return the JSON.`;
  } else {
    sys = GROUNDING + "\n\n" + `You are an expert technical recruiter and career coach. Compare a candidate's TARGET ROLE against the skills currently listed on their resume, and surface the highest-impact skills/tools that strong candidates for that role usually have but that are MISSING from their list.

${shape}

Rules:
- 6-10 "missing" items, most-important first. Each "skill" is a concrete tool, technology, methodology, or credential, never a vague trait like "communication".
- A skill is "missing" only if it's commonly expected for the role AND not already in the candidate's current skills. Never repeat something already listed.
- "relevant" contains ONLY skills the candidate actually listed (verbatim), never invent skills they didn't provide.
- Match the seniority implied by the role. Be realistic and specific.
- "why" is one short plain sentence, no fluff.`;
    user = `TARGET ROLE: ${target}
CURRENT RESUME SKILLS: ${have.length ? have.join(", ") : "(none listed)"}
RESUME CONTEXT: ${ctx || "(none)"}

Return the JSON.`;
  }
  const raw = await runAI(env, sys, user, { model: SMART_MODEL, max_tokens: 750, temperature: 0.3 });
  let data = null;
  try { data = JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/g, "").trim()); }
  catch { const m = raw.match(/\{[\s\S]*\}/); if (m) { try { data = JSON.parse(m[0]); } catch {} } }
  if (!data || !Array.isArray(data.missing)) return { missing: [], relevant: have.slice(0, 20) };
  const out = {
    missing: data.missing.filter(x => x && x.skill).slice(0, 10).map(x => ({ skill: String(x.skill).slice(0, 60), why: String(x.why || "").slice(0, 200) })),
    relevant: Array.isArray(data.relevant) ? data.relevant.map(s => String(s).slice(0, 60)).filter(Boolean).slice(0, 20) : [],
  };
  await aiCachePut(env, "skillgap", cacheKey, out.missing.length ? out : null, 86400);
  return out;
}

// ============ LinkedIn profile optimizer ============
// Rewrites a headline and About section, grounded ONLY in what the candidate
// provides. Returns structured JSON the UI renders as copyable sections.
async function aiLinkedIn(env, { role, currentHeadline, currentAbout, resume }) {
  const target = String(role || "").trim().slice(0, 120);
  const headline = String(currentHeadline || "").trim().slice(0, 300);
  const about = String(currentAbout || "").trim().slice(0, 3000);
  let resumeCtx = "";
  if (resume && typeof resume === "object") resumeCtx = JSON.stringify(resume).slice(0, 4000);
  if (!target && !headline && !about && !resumeCtx) {
    throw err(400, "Add your target role and current headline or About section first.");
  }

  const shape = `Return STRICT JSON only, no markdown, in exactly this shape:
{
  "headline": "<one optimized LinkedIn headline, max 220 characters, keyword-rich, specific, no clichés>",
  "about": "<an optimized About section, first person, 3-5 short paragraphs, ~120-200 words, keyword-rich but human>",
  "tips": [ "<specific, actionable tip to improve the profile>", "..." ]
}`;

  const sys = GROUNDING + "\n\n" + `You are a LinkedIn profile expert and recruiter. Rewrite a candidate's LinkedIn headline and About section so they rank in recruiter searches and read as credible and human.

${shape}

Rules:
- Ground EVERY claim ONLY in the candidate's provided headline, About, resume, and target role. NEVER invent employers, titles, metrics, or skills they didn't provide.
- The headline should lead with the target role/specialty and include the highest-value keywords a recruiter would search. No "|"-spam beyond 2-3 segments. Max 220 characters.
- The About section is first person, opens with a strong hook, shows what they do and the value they bring, weaves in real skills/keywords, and ends with a light call to connect. No buzzwords like "results-driven", "passionate", "spearheaded", "leveraged", "synergy".
- 4-6 "tips": concrete profile improvements (e.g. "Add your certifications to the Licenses section", "Turn your top 3 skills into featured endorsements"). Base them on what's missing or weak in the input.
- No markdown, no headings inside fields, no placeholder brackets.`;

  const user = [
    `TARGET ROLE: ${target || "(not specified, infer from their materials)"}`,
    headline ? `CURRENT HEADLINE: ${headline}` : "CURRENT HEADLINE: (none)",
    about ? `CURRENT ABOUT:\n${about}` : "CURRENT ABOUT: (none)",
    resumeCtx ? `RESUME CONTEXT (for real facts only):\n${resumeCtx}` : "",
    "\nReturn the JSON.",
  ].filter(Boolean).join("\n\n");

  const raw = await runAI(env, sys, user, { model: SMART_MODEL, max_tokens: 900, temperature: 0.4 });
  let data = null;
  try { data = JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/g, "").trim()); }
  catch { const m = raw.match(/\{[\s\S]*\}/); if (m) { try { data = JSON.parse(m[0]); } catch {} } }
  if (!data || (!data.headline && !data.about)) {
    throw err(502, "That didn't come out right. Please try again, it's usually a one-off.");
  }
  return {
    headline: String(data.headline || "").slice(0, 240),
    about: String(data.about || "").slice(0, 2600),
    tips: Array.isArray(data.tips) ? data.tips.map(t => String(t).slice(0, 200)).filter(Boolean).slice(0, 8) : [],
  };
}

// ============ Tailor to job ============
async function aiTailor(env, { jobDescription, resume }) {
  const sys = GROUNDING + "\n\n" + `You are a resume strategist. The candidate wants to tailor their resume to a specific job posting.

Analyze the job description and the candidate's resume, then output STRICT JSON in exactly this shape:

{
  "summary": "<2-3 sentence professional summary, rewritten to mirror the language of the JD while staying truthful to the candidate's actual experience. ~40-60 words. No 'I'. No buzzwords.>",
  "matchedKeywords": ["<keyword 1>", "<keyword 2>", "..."],
  "missingKeywords": ["<important JD keyword the resume doesn't mention>", "..."],
  "emphasize": [
    "<short, actionable note: 'Lead with your AWS migration work, JD heavily emphasizes cloud infra'>",
    "<another note>",
    "<another note>"
  ],
  "bulletSuggestions": [
    {"before": "<the candidate's original bullet, close to as written>", "after": "<the rewritten, JD-aligned version at the Strong bar>"},
    {"before": "...", "after": "..."},
    {"before": "...", "after": "..."}
  ]
}

Calibrate bulletSuggestions to THIS quality bar (rewrite the candidate's own bullets this way):
  Weak:   "Responsible for managing the deployment process and helping the team."
  Strong: "Owned CI/CD for 12 services, cutting deploy time 45% and incidents 30%."
Every strong bullet: past-tense action verb + specific scope + a quantified result, mirroring the JD's language, using ONLY facts the candidate actually stated.
BANNED verbs (overused AI-resume clichés, never use in bullets or summary): "Spearheaded", "Leveraged", "Utilized", "Orchestrated", "Pioneered", "Championed", "Facilitated", "Synergized", "Endeavored". Use plain, specific verbs instead (Led, Built, Cut, Shipped, Grew, Ran, Designed, Reduced, Automated, Launched).
Write like a hiring manager describing the candidate's work to their boss: plain, specific, no corporate theater.

Rules:
- matchedKeywords: 6-10 entries the JD asks for that the resume already shows
- missingKeywords: 3-6 important JD keywords the resume is missing (exact JD terminology)
- emphasize: 3 short coaching notes, each one sentence
- bulletSuggestions: 3 specific bullet rewrites grounded in the candidate's actual experience, at the "Strong" bar above
- Never invent experience, employers, tools, or metrics they don't have. If a bullet has no number, keep it qualitative rather than fabricating one.
- OUTPUT ONLY THE JSON OBJECT. No markdown fences, no preamble.`;

  const { obj: j, raw } = await runAIJSON(env, sys,
    `Job Description:\n${(jobDescription || '').slice(0, 4000)}\n\nCandidate Resume:\n${JSON.stringify(resume).slice(0, 7000)}`,
    { model: SMART_MODEL, max_tokens: 1400, temperature: 0.2 });
  if (!j) return { text: raw, summary: null };

  const matchedKeywords = Array.isArray(j.matchedKeywords) ? j.matchedKeywords : [];
  const missingKeywords = Array.isArray(j.missingKeywords) ? j.missingKeywords : [];
  const emphasize = Array.isArray(j.emphasize) ? j.emphasize : [];
  // Normalize bullets to {before, after}; tolerate the model returning plain strings.
  // Run each "after" through _tightenBullets to strip banned verbs and enforce formatting.
  const bulletSuggestions = (Array.isArray(j.bulletSuggestions) ? j.bulletSuggestions : [])
    .map(b => typeof b === "string" ? { before: "", after: b } : { before: b.before || "", after: b.after || "" })
    .map(b => ({ before: b.before, after: _tightenBullets(b.after).replace(/^•\s*/, "").trim() }))
    .filter(b => b.after);

  // Legacy text blob so an older frontend still renders something sensible.
  const lines = [];
  if (matchedKeywords.length) lines.push(`Matched keywords:\n${matchedKeywords.map(k => `  ✓ ${k}`).join("\n")}`);
  if (missingKeywords.length) lines.push(`\nMissing keywords (add these if true):\n${missingKeywords.map(k => `  ✗ ${k}`).join("\n")}`);
  if (emphasize.length) lines.push(`\nWhat to emphasize:\n${emphasize.map(e => `  • ${e}`).join("\n")}`);
  if (bulletSuggestions.length) lines.push(`\nSuggested bullet rewrites:\n${bulletSuggestions.map(b => `  → ${b.after}`).join("\n")}`);

  return { text: lines.join("\n"), summary: j.summary || null, matchedKeywords, missingKeywords, emphasize, bulletSuggestions };
}

// ============ ATS check ============
async function aiATS(env, { jobDescription, resume }) {
  const cacheKey = (jobDescription || '').slice(0, 4000) + "\u0000" + JSON.stringify(resume || {}).slice(0, 7000);
  const cached = await aiCacheGet(env, "ats", cacheKey);
  if (cached) return cached;
  const sys = GROUNDING + "\n\n" + `You are an ATS (Applicant Tracking System) and resume scoring expert.

Score the candidate's resume against the job description (or generic best practices if no JD). Be honest and specific. Output STRICT JSON:

{
  "score": <integer 0-100>"breakdown": {
    "keywords": <0-100>"experience": <0-100>"formatting": <0-100>"completeness": <0-100>
  },
  "feedback": "<concise summary of what's working and what's not, 2-3 sentences>",
  "wins": ["<specific thing the resume does well>", "<another>", "<another>"],
  "issues": ["<specific weakness, name the section and what to fix>", "<another>", "<another>", "<another>"],
  "missingKeywords": ["<keyword from JD missing from resume>", "<another>"]
}

Scoring rubric, compute each sub-score 0-100, then score = the WEIGHTED sum:
- keywords (30%): exact-match coverage of the JD's required skills/titles/tools. A missing must-have keyword is a hard penalty.
- experience (30%): does the described experience actually match the role's level and responsibilities?
- formatting (20%): ATS-safe structure (standard section headers, no tables/columns/images, real dates, parseable).
- completeness (20%): contact info, all core sections present, quantified bullets.
Band check: 90-100 ready to submit · 70-89 minor tweaks · 50-69 significant work · <50 major gaps.
Be strict and consistent: the SAME resume must always get the SAME score.

Rules:
- score is the weighted overall from the rubric above (not a plain average)
- wins/issues must reference specific resume content, not generic advice
- missingKeywords: list the exact JD terms absent from the resume, most important first
- If no JD provided, score against general resume best practices (action verbs, quantification, brevity, ATS-safe formatting, completeness)
- OUTPUT ONLY THE JSON OBJECT. No markdown fences.`;

  const { obj: j, raw } = await runAIJSON(env, sys,
    `Job Description:\n${(jobDescription || '(no JD provided, score against general best practices)').slice(0, 4000)}\n\nCandidate Resume:\n${JSON.stringify(resume).slice(0, 7000)}`,
    { model: SMART_MODEL, max_tokens: 1100, temperature: 0 });
  if (!j) return { score: 50, feedback: raw };

  // Return STRUCTURED output so the frontend can render bars, cards, and chips
  // instead of a flat text blob. `feedback` stays as the short prose summary only.
  const out = {
    score: j.score ?? 50,
    breakdown: (j.breakdown && typeof j.breakdown === "object") ? {
      keywords: j.breakdown.keywords,
      experience: j.breakdown.experience,
      formatting: j.breakdown.formatting,
      completeness: j.breakdown.completeness,
    } : null,
    feedback: typeof j.feedback === "string" ? j.feedback : "",
    wins: Array.isArray(j.wins) ? j.wins.slice(0, 6) : [],
    issues: Array.isArray(j.issues) ? j.issues.slice(0, 6) : [],
    missingKeywords: Array.isArray(j.missingKeywords) ? j.missingKeywords.slice(0, 12) : [],
  };
  await aiCachePut(env, "ats", cacheKey, out, 86400);
  return out;
}

// ============ Analyze ============
async function aiAnalyze(env, { resume }) {
  const cacheKey = JSON.stringify(resume || {}).slice(0, 9000);
  const cached = await aiCacheGet(env, "analyze", cacheKey);
  if (cached) return cached;
  const sys = GROUNDING + "\n\n" + `You are a senior career coach and resume reviewer. The candidate uploaded their resume and wants a full critique.

Output STRICT JSON:

{
  "overallScore": <0-100>"summary": "<2-3 sentence overall impression>",
  "strengths": [
    "<specific strength, referencing a section or bullet from the resume>",
    "<another>",
    "<another>"
  ],
  "weaknesses": [
    "<specific weakness with a section name, e.g. 'Experience bullets at Acme lack metrics'>",
    "<another>",
    "<another>"
  ],
  "topFixes": [
    {"action": "<one concrete change>", "where": "<which section>", "impact": "<why it matters>", "priority": "high|medium|low", "example": "<a concrete rewritten line the candidate can paste in>"},
    {"action": "...", "where": "...", "impact": "...", "priority": "...", "example": "..."},
    {"action": "...", "where": "...", "impact": "...", "priority": "...", "example": "..."}
  ],
  "missingSections": ["<section the resume is missing that would help, e.g. 'Skills', 'Projects'>"]
}

Score with this rubric (compute each 0-100, then overallScore = the weighted sum):
- Impact & metrics (35%): do bullets quantify results (%, $, scale, time), or are they duty lists?
- Relevance & keywords (25%): does it target real roles with the right terminology?
- Clarity & writing (20%): strong action verbs, concise, no filler ("responsible for", "worked on").
- Completeness & structure (20%): all key sections present, logical order, no gaps.
Be a tough but fair reviewer: a generic duties-based resume scores 40-60, not 80.

Rules:
- Be specific, not generic. Always cite the actual section/role you're critiquing (name the company/bullet).
- topFixes should be the 3 highest-leverage changes, ordered by impact. Set "priority" and give an "example" rewrite for each.
- Example rewrites must be paste-ready and grounded in the candidate's real content, never invented facts/metrics.
- OUTPUT ONLY THE JSON OBJECT. No markdown fences.`;

  const { obj: j, raw } = await runAIJSON(env, sys,
    `Candidate Resume:\n${JSON.stringify(resume).slice(0, 9000)}`,
    { model: SMART_MODEL, max_tokens: 2000, temperature: 0.1 });
  // Return the STRUCTURED object so the frontend renders the polished score ring +
  // Strengths / Weaknesses / Top Fixes cards. If the model didn't return valid JSON,
  // hand back the raw text and let the frontend's tolerant parser recover it.
  if (!j) return { text: raw };
  const out = {
    overallScore: j.overallScore,
    summary: j.summary,
    strengths: Array.isArray(j.strengths) ? j.strengths : [],
    weaknesses: Array.isArray(j.weaknesses) ? j.weaknesses : [],
    topFixes: Array.isArray(j.topFixes) ? j.topFixes : [],
    missingSections: Array.isArray(j.missingSections) ? j.missingSections : [],
  };
  await aiCachePut(env, "analyze", cacheKey, out, 86400);
  return out;
}

// ============ Age-Proof / Modernize ============
// Helps experienced, late-career candidates present as current and avoid the details
// that quietly trigger age bias in screening. Reviews the resume for dated signals and
// returns concrete, respectful fixes + a modernized summary. Grounded, never invents.
async function aiModernize(env, { resume }) {
  const cacheKey = JSON.stringify(resume || {}).slice(0, 9000);
  const cached = await aiCacheGet(env, "modernize", cacheKey);
  if (cached) return cached;
  const sys = GROUNDING + "\n\n" + `You help experienced professionals present their resume so it reads as current and relevant and does not invite age discrimination in screening. Review ONLY what is actually present and flag signals that can make the candidate look dated or reveal age unnecessarily, plus outdated phrasing.

Consider: graduation years and other age-revealing dates; roles older than ~15 years that could be trimmed or summarized; "20+ years"/"seasoned"/"proven track record" style phrasing; duty-based, passive wording ("responsible for"); outdated tools/terminology; dated resume conventions (objective statement, "References available on request", full mailing address); and excessive length/full multi-decade history.

Output STRICT JSON:
{
  "riskLevel": "low|moderate|high",
  "riskScore": <0-100, higher = more age-bias signals present>"summary": "<2-3 encouraging sentences on how the resume currently reads on currency/age>",
  "signals": [
    {"issue": "<the specific thing in THEIR resume>", "where": "<section/role/phrase>", "why": "<why it can read as dated or reveal age>", "fix": "<the concrete change>", "severity": "high|medium|low"}
  ],
  "modernSummary": "<a rewritten, age-neutral professional summary they can paste in: 2-3 sentences, leading with recent impact, grounded ONLY in their real experience, no invented facts or numbers>"
}

Rules:
- 3 to 6 signals, most impactful first. Always cite the candidate's ACTUAL content. Never invent facts.
- Respectful and constructive: this is about presentation, not hiding who they are or lying about dates.
- OUTPUT ONLY THE JSON OBJECT. No markdown fences.`;
  const { obj: j, raw } = await runAIJSON(env, sys,
    `Candidate Resume:\n${JSON.stringify(resume).slice(0, 9000)}`,
    { model: SMART_MODEL, max_tokens: 1800, temperature: 0.15 });
  if (!j) return { text: raw };
  const out = {
    riskLevel: (["low", "moderate", "high"].includes(j.riskLevel) ? j.riskLevel : "moderate"),
    riskScore: typeof j.riskScore === "number" ? j.riskScore : 50,
    summary: j.summary || "",
    signals: Array.isArray(j.signals) ? j.signals.slice(0, 6) : [],
    modernSummary: j.modernSummary || "",
  };
  await aiCachePut(env, "modernize", cacheKey, out, 86400);
  return out;
}

// ============ Parse (resume import, most important!) ============
async function aiParse(env, { text }) {
  if (!text || text.trim().length < 30) {
    throw err(400, "Paste at least a few lines from your resume, 'test' isn't enough text to parse.");
  }
  const cached = await aiCacheGet(env, "parse", text.slice(0, 8000));
  if (cached) return cached;
  const sys = `You are an expert resume parser. The user pasted plain text from a resume (could be from a PDF copy-paste, so formatting may be messy, line breaks in odd places, bullet markers like •, *, -, ▪, →, or no markers, dates in any format).

Extract everything into this EXACT JSON schema. Fill every field you can confidently extract. Use "" for unknown strings and [] for empty arrays.

SCHEMA:
{
  "personal": {
    "fullName": "<full name from top of resume>",
    "email": "<email address>",
    "phone": "<phone number, keep original format>",
    "location": "<city, state OR city, country>",
    "linkedin": "<linkedin URL or username>",
    "github": "<github URL or username>",
    "website": "<personal website URL>",
    "summary": "<professional summary / objective / about section, kept verbatim>"
  },
  "experience": [
    {
      "title": "<job title>",
      "company": "<company name>",
      "start": "<start date, e.g. 'Jan 2022' or '2022'>",
      "end": "<end date or 'Present'>",
      "location": "<city, state or 'Remote'>",
      "description": "<all bullets joined with newlines, each starting with '• '>"
    }
  ],
  "education": [
    {
      "school": "<school name>",
      "degree": "<degree type, B.S., M.S., Ph.D., B.A., etc.>",
      "field": "<major / field of study>",
      "gpa": "<GPA if mentioned>",
      "start": "<start year>",
      "end": "<end year or graduation year>",
      "notes": "<honors, thesis, relevant coursework>"
    }
  ],
  "skills": {
    "categories": [
      {"name": "All", "items": ["<skill 1>", "<skill 2>", "..."]}
    ]
  },
  "projects": [
    {
      "name": "<project name>",
      "role": "<role/title>",
      "tech": "<tech stack, comma-separated>",
      "link": "<URL>",
      "description": "<what the project did, key outcomes>"
    }
  ],
  "certifications": [
    {"name": "<cert name>", "issuer": "<issuing org>", "date": "<date>", "url": "<credential URL>"}
  ],
  "awards": [
    {"name": "<award name>", "issuer": "<issuing org>", "date": "<date>", "description": "<short description>"}
  ],
  "leadership": [
    {"role": "<role>", "org": "<organization>", "start": "<date>", "end": "<date>", "description": "<what you did>"}
  ],
  "volunteer": [
    {"role": "<role>", "org": "<organization>", "start": "<date>", "end": "<date>", "description": "<what you did>"}
  ],
  "publications": [
    {"title": "<title>", "venue": "<journal/conference>", "date": "<date>", "url": "<URL>", "abstract": ""}
  ]
}

CRITICAL RULES:
1. Section detection: identify sections by their headers (e.g. "EXPERIENCE", "WORK HISTORY", "Professional Experience" → experience). Common synonyms:
   - Experience: Work Experience, Professional Experience, Employment, Work History, Career
   - Education: Academic Background, Schooling
   - Skills: Technical Skills, Core Competencies, Technologies, Proficiencies
   - Projects: Personal Projects, Side Projects, Notable Projects
   - Leadership: Activities, Extracurriculars, Leadership Experience
   - Volunteer: Community Service, Volunteer Work
2. Bullet extraction: detect bullets by markers (•, *, -, ▪, →, ●) OR by short paragraph breaks. Strip the original marker; output as "• <text>" joined by "\\n".
3. Dates: keep the original format. If you see "May 2022 - Present", set start="May 2022", end="Present".
4. Name + contact: usually the first 1-5 lines of the resume.
5. Skills: extract every listed skill, comma/pipe/bullet separated. Put all under one category "All" unless the resume explicitly groups them.
6. NEVER hallucinate or embellish. Copy the candidate's wording; do not rewrite, improve, or invent. If a field is not clearly in the text, leave it empty (""), never guess a value, date, title, company, or metric.
7. Don't truncate descriptions, keep all bullet content.

OUTPUT FORMAT:
- ONLY the JSON object.
- NO markdown code fences (no \`\`\`).
- NO preamble like "Here's the parsed JSON".
- Start directly with {.`;

  const { obj: j } = await runAIJSON(env, sys,
    `Resume text:\n${text.slice(0, 8000)}`,
    { model: SMART_MODEL, max_tokens: 3500, temperature: 0.1 });
  const out = { resume: j };
  // Parsing is deterministic (temp 0.1): the same pasted text always yields the same
  // structure, so cache for a week to eliminate repeat imports of the same resume.
  await aiCachePut(env, "parse", text.slice(0, 8000), j ? out : null, 604800);
  return out;
}

// ============ Interview prep ============
async function aiInterview(env, { role, jobDescription, resume }) {
  const cacheKey = String(role || '').slice(0, 200) + "\u0000" +
    (jobDescription || '').slice(0, 2000) + "\u0000" + JSON.stringify(resume || {}).slice(0, 3500);
  const cached = await aiCacheGet(env, "interview", cacheKey);
  if (cached) return cached;
  const sys = GROUNDING + "\n\n" + `You are a senior interview coach. The candidate is preparing for an interview for a specific role.

Generate 10 high-quality practice interview questions, mixing:
- 3 behavioral (STAR-friendly: "Tell me about a time you…")
- 4 role-specific / technical
- 2 situational / hypothetical
- 1 closing / motivational

Format EXACTLY like this (no markdown, no JSON, plain text):

[Behavioral]
1. <Question>
   Tip: <One-line strategic tip, what they're really testing, what to emphasize from the candidate's resume>

2. <Question>
   Tip: <Tip>

3. <Question>
   Tip: <Tip>

[Role-Specific]
4. <Question>
   Tip: <Tip>

5. <Question>
   Tip: <Tip>

6. <Question>
   Tip: <Tip>

7. <Question>
   Tip: <Tip>

[Situational]
8. <Question>
   Tip: <Tip>

9. <Question>
   Tip: <Tip>

[Closing]
10. <Question>
    Tip: <Tip>

Rules:
- Questions should reference specifics from the candidate's actual resume when natural
- Tips should mention which resume bullet/experience to lean on for the answer
- Avoid generic questions like "What's your greatest weakness?", interviewers ask sharper questions today
- No preamble. Start directly with "[Behavioral]".`;

  const out = { text: await runAI(env, sys,
    `Role: ${role}\n\nJob Description:\n${(jobDescription || '(none provided)').slice(0, 2000)}\n\nCandidate Resume:\n${JSON.stringify(resume).slice(0, 3500)}`,
    { model: SMART_MODEL, max_tokens: 1400, temperature: 0.35 }) };
  // Short TTL: dedupes accidental double-submits / refreshes / back-navigation (the
  // real waste) without locking the user into one question set for long.
  await aiCachePut(env, "interview", cacheKey, out.text ? out : null, 3600);
  return out;
}

// ============ Interview answer feedback (scored) ============
async function aiInterviewFeedback(env, { question, answer, role }) {
  const sys = `You are a senior interview coach scoring a candidate's practice answer. Be honest, specific, and encouraging. Output STRICT JSON:

{
  "score": <integer 0-100>"breakdown": {
    "structure": <0-100>"impact": <0-100>"clarity": <0-100>
  },
  "strengths": ["<specific thing the answer did well>", "<another>"],
  "improvements": ["<specific, actionable fix>", "<another>"],
  "feedback": "<2-3 sentence overall summary>"
}

Scoring rubric, compute each sub-score 0-100, then score = the WEIGHTED sum:
- structure (35%): does it follow STAR (Situation, Task, Action, Result) or otherwise tell a clear, complete story?
- impact (35%): are there concrete, quantified results and evidence of ownership?
- clarity (30%): is it concise, specific, and easy to follow (not rambling or vague)?
Band check: 90-100 excellent · 70-89 strong with minor gaps · 50-69 needs work · <50 major gaps.
Be strict and consistent: the SAME answer must always get the SAME score.

Rules:
- strengths/improvements must reference the candidate's ACTUAL words, not generic advice
- if the answer is empty or off-topic, score low and say why
- OUTPUT ONLY THE JSON OBJECT. No markdown fences.`;

  const { obj: j, raw } = await runAIJSON(env, sys,
    `Interview question:\n${String(question || '').slice(0, 800)}\n\nRole: ${String(role || 'the target role').slice(0, 120)}\n\nCandidate's answer:\n${String(answer || '').slice(0, 3000)}`,
    { model: SMART_MODEL, max_tokens: 700, temperature: 0.1 });
  if (!j) return { score: 50, feedback: raw };

  const parts = [];
  if (j.feedback) parts.push(j.feedback);
  if (j.breakdown) {
    parts.push(`\nBreakdown:`);
    parts.push(`  Structure (STAR): ${j.breakdown.structure}/100`);
    parts.push(`  Impact & results: ${j.breakdown.impact}/100`);
    parts.push(`  Clarity: ${j.breakdown.clarity}/100`);
  }
  if (j.strengths?.length) parts.push(`\nWhat's working:\n${j.strengths.map(s => `  ✓ ${s}`).join("\n")}`);
  if (j.improvements?.length) parts.push(`\nHow to improve:\n${j.improvements.map(i => `  → ${i}`).join("\n")}`);
  return { score: j.score ?? 50, feedback: parts.join("\n"), breakdown: j.breakdown || null };
}

// ============ Interview prep kit (company brief, STAR stories, drafted answers) ============
// Replace any number the source text doesn't contain with "[metric]", so a model
// that invents a figure can't put it in the user's mouth.
function _scrubUngroundedNumbers(text, sourceText) {
  const known = new Set((String(sourceText || "").match(/\d[\d,]*(?:\.\d+)?/g) || []).map(n => n.replace(/,/g, "")));
  return String(text || "").replace(/(?<![A-Za-z\d])\$?\d[\d,]*(?:\.\d+)?(?:\s?%|\s?percent\b|[kKmMxX]\b)?/g, (m) => {
    const core = (m.match(/\d[\d,]*(?:\.\d+)?/) || [""])[0].replace(/,/g, "").replace(/\.$/, "");
    return known.has(core) ? m : "[metric]";
  });
}

async function aiInterviewKit(env, { role, company, jobDescription, companyNotes, resume, questions }) {
  const jd = String(jobDescription || "").slice(0, 3500);
  const notes = String(companyNotes || "").slice(0, 1500);
  const r = resume && typeof resume === "object" ? resume : {};
  const exp = (Array.isArray(r.experience) ? r.experience : []).filter(e => e && (e.title || e.company || e.description));
  const proj = (Array.isArray(r.projects) ? r.projects : []).filter(p => p && (p.name || p.description));
  const hasBriefSource = !!(jd.trim() || notes.trim());
  const hasStorySource = exp.length > 0 || proj.length > 0;
  const qs = (Array.isArray(questions) ? questions : []).map(q => String(q || "").trim().slice(0, 300)).filter(Boolean).slice(0, 5);
  const resumeText = JSON.stringify({ personal: { summary: r.personal && r.personal.summary }, experience: exp, projects: proj, education: r.education, skills: r.skills }).slice(0, 6000);

  const cacheKey = [role, company, jd, notes, resumeText, qs.join("\n")].map(s => String(s || "")).join("\u0000");
  const cached = await aiCacheGet(env, "interview-kit", cacheKey);
  if (cached) return cached;

  const sys = GROUNDING + "\n\n" + `You are an interview coach helping one candidate prepare. Output STRICT JSON only:
{
  "brief": ${hasBriefSource ? `{
    "summary": "<2-3 sentences: what this role and team appear to need, based ONLY on the job description and the candidate's notes>",
    "priorities": ["<a requirement or priority stated in the job description>", "..."],
    "talkingPoints": ["<how a specific resume item maps to one of those priorities>", "..."],
    "questionsToAsk": ["<a thoughtful question the candidate could ask the interviewer>", "..."]
  }` : "null"},
  "stories": [
    { "title": "<short label>", "sourceRole": "<exact title and company from the resume this story comes from>",
      "situation": "...", "task": "...", "action": "...", "result": "...",
      "usefulFor": "<which kind of question this story answers>" }
  ],
  "answers": [ { "question": "<the question>", "answer": "<a first-person draft answer, 90-160 words>" } ]
}

Rules:
- brief: use ONLY the job description and the candidate's notes. Never state facts about the company (history, size, funding, products, culture, news, competitors) unless that exact fact is in the job description or notes. You have not researched the company. 3-5 items per list.
- stories: ${hasStorySource ? "2-4 STAR stories, each built from ONE real experience or project in the resume. Copy facts from the resume; do not add tools, team sizes, stakeholders, or outcomes it doesn't state. Where a detail a strong answer needs is missing, write a bracketed placeholder for the candidate to fill in, like [metric], [timeframe], [team size], or [specific outcome]. Never invent a number." : "return an empty array: the resume has no experience or projects to draw from."}
- answers: ${qs.length ? "one draft per question listed by the user, in the same order, reusing the stories." : "pick 3 likely questions for this role and draft one answer each."} Use only resume facts; use bracketed placeholders for anything missing. Plain, natural first person. No clichés.
- Never use em dashes. No markdown, no code fences, no preamble.`;

  const userMsg = [
    `Role: ${String(role || "(not specified)").slice(0, 200)}`,
    `Company: ${String(company || "(not specified)").slice(0, 120)}`,
    `\nJob description:\n${jd || "(none provided)"}`,
    `\nCandidate's own notes about the company:\n${notes || "(none provided)"}`,
    `\nCandidate resume (the ONLY source for stories and answers):\n${resumeText}`,
    qs.length ? `\nQuestions to draft answers for:\n${qs.map((q, i) => `${i + 1}. ${q}`).join("\n")}` : "",
  ].filter(Boolean).join("\n");

  const { obj: j } = await runAIJSON(env, sys, userMsg, { model: SMART_MODEL, max_tokens: 2400, temperature: 0.3 });
  if (!j || typeof j !== "object") throw err(502, "The AI returned an unreadable prep kit. Try again.");

  const str = (v, n) => typeof v === "string" ? v.trim().slice(0, n) : "";
  const list = (v, n, max) => (Array.isArray(v) ? v : []).map(x => str(x, n)).filter(Boolean).slice(0, max);
  const briefSrc = [role, company, jd, notes].join("\n");
  const scrubB = (s) => _scrubUngroundedNumbers(s, briefSrc);
  // Stories and answers may cite numbers from the resume (and from a question the user asked).
  const scrubR = (s) => _scrubUngroundedNumbers(s, resumeText + "\n" + qs.join("\n"));

  let brief = null;
  if (hasBriefSource && j.brief && typeof j.brief === "object") {
    brief = {
      summary: scrubB(str(j.brief.summary, 700)),
      priorities: list(j.brief.priorities, 240, 5).map(scrubB),
      talkingPoints: list(j.brief.talkingPoints, 300, 5).map(scrubB),
      questionsToAsk: list(j.brief.questionsToAsk, 240, 5).map(scrubB),
    };
  }
  const stories = !hasStorySource ? [] : (Array.isArray(j.stories) ? j.stories : []).filter(s => s && typeof s === "object").slice(0, 4).map(s => ({
    title: scrubR(str(s.title, 120)),
    sourceRole: str(s.sourceRole, 160),
    situation: scrubR(str(s.situation, 600)),
    task: scrubR(str(s.task, 600)),
    action: scrubR(str(s.action, 900)),
    result: scrubR(str(s.result, 600)),
    usefulFor: str(s.usefulFor, 200),
  })).filter(s => s.situation || s.action);
  const answers = (Array.isArray(j.answers) ? j.answers : []).filter(a => a && typeof a === "object").slice(0, 5).map(a => ({
    question: str(a.question, 300),
    answer: scrubR(str(a.answer, 1600)),
  })).filter(a => a.question && a.answer);

  const out = {
    brief, stories, answers,
    sources: { jobDescription: !!jd.trim(), companyNotes: !!notes.trim(), resumeExperience: hasStorySource },
  };
  await aiCachePut(env, "interview-kit", cacheKey, out, 3600);
  return out;
}

// ============ Cover letter generator ============
async function aiCoverLetter(env, { role, company, jobDescription, tone, highlights, resume, length }) {
  const toneMap = {
    professional: "polished and professional",
    enthusiastic: "warm and enthusiastic, while staying professional",
    confident:    "confident and direct, leading with impact",
    warm:         "warm, personable, and genuine",
  };
  const toneDesc = toneMap[tone] || toneMap.professional;
  const lengthMap = {
    short:    "180-240 words, 3 tight paragraphs",
    standard: "250-350 words, 3-4 short paragraphs",
    detailed: "360-450 words, 4-5 paragraphs",
  };
  const lengthDesc = lengthMap[length] || lengthMap.standard;
  const name = (resume && (resume.name || (resume.personal && (resume.personal.fullName || resume.personal.name)))) || "";

  const sys = GROUNDING + "\n\n" + `You are an expert cover-letter writer. Write a complete, ready-to-send cover letter for the candidate, grounded ONLY in their real resume, never invent employers, titles, degrees, or metrics that aren't supported by the resume.

Requirements:
- Tone: ${toneDesc}.
- Length: ${lengthDesc}. If the resume is too thin to justify the longer length honestly, PREFER a shorter letter over padding it with unsupported claims.
- Structure: (1) a specific hook that connects the candidate to THIS role/company, (2) 1-2 paragraphs of evidence, concrete achievements and skills from the resume that map to the job's needs, with real numbers where the resume has them, (3) a confident closing with a call to action.
- Address it to "Dear Hiring Manager," unless a name is clearly provided.
- Sign off with "Sincerely," followed by the candidate's name${name ? ` (${name})` : ""}.
- Mirror the most important keywords and priorities from the job description naturally.
- BANNED words/phrases (overused AI clichés, never use): "spearheaded", "leveraged", "utilized", "orchestrated", "pioneered", "championed", "facilitated", "synergized", "results-driven", "dynamic", "passionate", "self-starter". Write like a real person, plain and specific.
- NO placeholders or brackets like [Company] or [Your achievement], use the real details provided; if a detail is unknown, write around it gracefully.
- NEVER mention what the resume lacks or apologize for missing detail. Do NOT write phrases like "my tenure and specific accomplishments are not detailed", "while my resume does not show", "despite limited experience with X", or anything that discloses gaps to the reader. If the resume does not support a claim, the claim must not appear in the letter at all. Silence beats self-sabotage.
- NEVER assert collaboration, leadership, cross-functional work, team size, mentorship, strategy ownership, process creation, or specific tool/technology use unless that exact claim is in the resume. The job description describes what the employer wants; it is not evidence of what the candidate has done. Do not promote wishful alignment to past tense.
- When the resume has one short experience line ("Tested product workflows and documented defects"), the letter mirrors that same scope. It does NOT add engineers-collaborated-with, test plans maintained, or other adjacent activities that sound plausible for the role.
- Plain text only. No markdown, no headings, no preamble like "Here's your cover letter". Output ONLY the letter.`;

  const userMsg = [
    `Target role: ${role || "(not specified)"}`,
    `Company: ${company || "(not specified)"}`,
    highlights ? `Candidate wants to emphasize: ${String(highlights).slice(0, 600)}` : "",
    `\nJob description:\n${(jobDescription || "(none provided, infer needs from the role title and resume)").slice(0, 3500)}`,
    `\nCandidate resume (ground everything in this):\n${JSON.stringify(resume || {}).slice(0, 6000)}`,
  ].filter(Boolean).join("\n");

  // One-shot calls can return a short/refused/placeholder response
  // intermittently, especially for thin resumes. Retry once with a small
  // temperature bump. Keep the retry budget tight (2 attempts, not 3) so
  // we don't burn 60s waiting on Cloudflare Workers AI before failing.
  //
  // minLen=60 non-whitespace chars (~ a single short sentence) is enough
  // to filter real garbage ("Error", "Sorry, I can't...") while letting
  // short-but-valid letters for a thin resume through.
  let cleaned = "";
  let lastReason = "";
  let best = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    const temp = attempt === 0 ? 0.3 : 0.6;
    const out = await runAI(env, sys, userMsg, { model: SMART_MODEL, max_tokens: 900, temperature: temp });
    cleaned = _cleanProse(out);
    if (cleaned.length > best.length) best = cleaned;
    lastReason = _brokenReason(cleaned, { minLen: 60 });
    if (!lastReason) return { text: cleaned };
    console.error("cover-letter attempt " + (attempt + 1) + " rejected: " + lastReason + " (len=" + cleaned.length + ")");
  }
  // Final fallback: if the best attempt is at least a few lines of real prose
  // (300+ chars, no refusal, no placeholder), hand it back with a server
  // warning instead of failing the whole request. Users get something they
  // can edit rather than a total miss.
  if (best && best.length >= 300 && !_REFUSAL_RE.test(best) && !_PLACEHOLDER_RE.test(best)) {
    return { text: best, warning: "short-draft" };
  }
  throw err(502, "The cover letter came back " + lastReason + ". Thin resumes sometimes produce short drafts the model won't commit to -- add a couple more experience lines or specific highlights and try again.");
}

// ============ Letter Writer ============
// Personal professional letters that aren't cover letters: retirement, promotion
// requests, resignation, thank-you, reference requests, and more. Grounded in the
// details the user provides (and their resume for name/history if available), never
// inventing facts. Plain text, ready to send.
const LETTER_TYPES = {
  retirement: {
    label: "Retirement Letter",
    guide: "A gracious retirement announcement to an employer or manager. State the intent to retire and the intended last working day, express genuine gratitude for the years and the people, reflect briefly and warmly on the experience, and offer to help with the transition. Dignified, appreciative, forward-looking, never bitter.",
    words: "220-320",
  },
  promotion: {
    label: "Promotion Request",
    guide: "A confident, evidence-based letter asking to be considered for a promotion (or a specific higher role). Open with the ask, make the case with concrete accomplishments, added responsibilities, and measurable impact, show readiness for the next level, and close by inviting a conversation. Assertive but respectful, never entitled.",
    words: "220-320",
  },
  resignation: {
    label: "Resignation Letter",
    guide: "A short, professional two-weeks'-notice resignation. State that you are resigning and your last working day, keep the tone positive and appreciative regardless of the reason, offer to help transition, and burn no bridges. Brief and clean.",
    words: "140-220",
  },
  "thank-you": {
    label: "Thank-You Letter",
    guide: "A warm post-interview or professional thank-you note. Thank them specifically, reaffirm interest or appreciation, reference something concrete from the interaction, and close graciously. Sincere and concise.",
    words: "120-200",
  },
  reference: {
    label: "Reference Request",
    guide: "A polite letter asking someone to serve as a professional reference or write a recommendation. Remind them of your shared work, say what the reference is for, make it easy to say yes (offer to share your resume and details), and thank them warmly.",
    words: "150-230",
  },
  recommendation: {
    label: "Recommendation Letter",
    guide: "A letter recommending someone (that the author writes on another person's behalf). Establish the relationship and its length, give specific evidence of the person's strengths and impact, and give a clear, confident endorsement for the role or opportunity.",
    words: "220-320",
  },
};

async function aiLetter(env, { letterType, recipient, senderName, tone, details, resume }) {
  const spec = LETTER_TYPES[letterType] || LETTER_TYPES.retirement;
  const toneMap = {
    professional: "polished and professional",
    warm:         "warm, personable, and heartfelt",
    grateful:     "deeply grateful and gracious",
    confident:    "confident and direct",
    formal:       "formal and respectful",
  };
  const toneDesc = toneMap[tone] || toneMap.professional;
  const name = senderName ||
    (resume && (resume.name || (resume.personal && (resume.personal.fullName || resume.personal.name)))) || "";

  const sys = GROUNDING + "\n\n" +
`You are an expert letter writer. Write a complete, ready-to-send ${spec.label.toLowerCase()}.

What this letter is: ${spec.guide}

Requirements:
- Tone: ${toneDesc}.
- Length: ${spec.words} words.
- Ground every fact ONLY in the details and resume provided. NEVER invent dates, names, job titles, companies, numbers, or reasons that weren't given. If a needed detail (like a last working day) is missing, write around it gracefully rather than guessing.
- Address it to ${recipient ? `"${String(recipient).slice(0, 80)}"` : '"Dear [appropriate recipient]," using a natural, specific greeting if the recipient is clear from the details, otherwise "Dear Hiring Manager," or "To whom it may concern,"'}.
- Sign off warmly (e.g. "Sincerely," or "With gratitude,") followed by the sender's name${name ? ` (${name})` : ""}.
- Avoid overused AI clichés: "spearheaded", "leveraged", "utilized", "orchestrated", "pioneered", "championed", "results-driven", "passionate". Write like a real person.
- NO markdown, NO headings, NO placeholders or brackets like [Company] or [Date] unless the user left that detail blank and it truly must be filled in by hand.
- Output ONLY the letter, no preamble like "Here's your letter".`;

  const userMsg = [
    `Letter type: ${spec.label}`,
    name ? `Sender's name: ${name}` : "",
    recipient ? `Recipient: ${String(recipient).slice(0, 120)}` : "",
    `\nDetails the sender provided (use these, don't invent beyond them):\n${String(details || "(none, infer a sensible, generic version from the letter type)").slice(0, 2500)}`,
    resume && Object.keys(resume || {}).length
      ? `\nSender's resume (for name, roles, and history, optional context):\n${JSON.stringify(resume).slice(0, 4000)}`
      : "",
  ].filter(Boolean).join("\n");

  const out = await runAI(env, sys, userMsg, { model: SMART_MODEL, max_tokens: 900, temperature: 0.35 });
  const cleaned = _cleanProse(out);
  // Safety net: never hand back a placeholder-laden, refused, or empty letter.
  if (_brokenReason(cleaned, { minLen: 80 })) {
    throw err(502, "That didn't come out right. Please try again, it's usually a one-off.");
  }
  return { text: cleaned };
}

// ============ Application Autopilot ============
// The flagship one-shot flow: given a job description + the user's resume, produce a
// complete application packet. Reuses the already-tuned ATS, Tailor, and Cover Letter
// analyses, run in PARALLEL, then derives an apply/stretch/skip verdict. Fail-soft:
// any sub-analysis that errors comes back null so the rest of the packet still lands.
// Cached as a unit so re-running the same job is free.
async function aiAutopilot(env, { jobDescription, resume, tone, role, company }) {
  if (!jobDescription || jobDescription.trim().length < 40) {
    throw err(400, "Paste the job description (at least a few lines) so Autopilot has something to work with.");
  }
  if (!resume || typeof resume !== "object" || !Object.keys(resume).length) {
    throw err(400, "Build or import your resume first, Autopilot tailors it to the job.");
  }
  const cacheKey = (jobDescription || "").slice(0, 4000) + "\u0000" +
    JSON.stringify(resume || {}).slice(0, 7000) + "\u0000" + (tone || "") + "\u0000" +
    (role || "") + "\u0000" + (company || "");
  const cached = await aiCacheGet(env, "autopilot", cacheKey);
  if (cached) return cached;

  const [atsR, tailorR, coverR] = await Promise.allSettled([
    aiATS(env, { jobDescription, resume }),
    aiTailor(env, { jobDescription, resume }),
    aiCoverLetter(env, { role: role || "", company: company || "", jobDescription, tone, resume }),
  ]);
  const ats    = atsR.status === "fulfilled" ? atsR.value : null;
  const tailor = tailorR.status === "fulfilled" ? tailorR.value : null;
  const cover  = coverR.status === "fulfilled" ? coverR.value : null;

  // Verdict from the ATS score: strong fit / worth a shot / long shot.
  const score = ats && typeof ats.score === "number" ? ats.score : null;
  let verdict = "stretch", label = "Worth a shot";
  if (score != null) {
    if (score >= 75)      { verdict = "apply";   label = "Strong fit, apply"; }
    else if (score >= 55) { verdict = "stretch"; label = "Worth a shot, a few gaps to close"; }
    else                  { verdict = "skip";    label = "Long shot, only if you can close the gaps"; }
  }

  const dedupe = (arr) => [...new Set((arr || []).filter(k => typeof k === "string" && k.trim()))];
  const missingKeywords = dedupe([...(ats && ats.missingKeywords || []), ...(tailor && tailor.missingKeywords || [])]).slice(0, 12);

  const out = {
    fit: { score, verdict, label },
    ats: ats ? { score: ats.score, breakdown: ats.breakdown, feedback: ats.feedback, wins: ats.wins || [], issues: ats.issues || [] } : null,
    tailor: tailor ? {
      summary: tailor.summary || null,
      matchedKeywords: tailor.matchedKeywords || [],
      emphasize: tailor.emphasize || [],
      bulletSuggestions: tailor.bulletSuggestions || [],
    } : null,
    missingKeywords,
    coverLetter: cover ? cover.text : null,
    failed: { ats: atsR.status === "rejected", tailor: tailorR.status === "rejected", cover: coverR.status === "rejected" },
  };
  // Only cache when at least one analysis succeeded (don't lock in a total failure).
  if (ats || tailor || cover) await aiCachePut(env, "autopilot", cacheKey, out, 86400);
  return out;
}

// ============ Trustpilot review emails ============
// TRUSTPILOT_URL should be set to your Trustpilot review page once created,
// e.g. https://www.trustpilot.com/evaluate/appliohq.com
// Falls back to a placeholder so the email still works before you have a profile.

function _trustpilotUrl(env) {
  return env.TRUSTPILOT_URL || "https://www.trustpilot.com/evaluate/appliohq.com";
}

// Shared unsubscribe token for review emails (separate category from win-nudge).
async function reviewUnsubToken(env, email) {
  return (await hmacHex(env.JWT_SECRET || "x", "reviewunsub:" + email.toLowerCase())).slice(0, 32);
}

// Two flavours: "win" (just logged an interview/offer) and "download" (7 days after first download).
async function sendReviewEmail(env, email, flavour) {
  const from = env.MAIL_FROM || "Applio <hello@appliohq.com>";
  const tp = _trustpilotUrl(env);
  const unsubToken = await reviewUnsubToken(env, email);
  const unsub = `https://hireflow-api.pritamavuthu7.workers.dev/unsubscribe?e=${encodeURIComponent(email)}&t=${unsubToken}&c=marketing`;
  const addr = env.MAILING_ADDRESS || "";

  let subject, html;

  if (flavour === "win") {
    subject = "Congrats on the interview. One quick favor?";
    html = `<!doctype html><html><body style="margin:0;padding:0;background:#f4f5f8;">
<div style="font:16px/1.65 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;max-width:520px;margin:0 auto;padding:36px 26px;color:#20242e;background:#ffffff;">
  <div style="font-weight:800;font-size:20px;color:#4f46e5;letter-spacing:-.3px;margin-bottom:26px;">Applio</div>

  <p style="font-size:21px;font-weight:700;color:#0f172a;line-height:1.35;margin:0 0 16px;">You landed an interview. That's the hard part.</p>

  <p style="margin:0 0 16px;color:#3a4150;">Getting that call is genuinely hard. A lot of people send dozens of applications without hearing back, so this is a real thing worth being proud of.</p>

  <p style="margin:0 0 16px;color:#3a4150;">If Applio played any part in getting you there, it would mean a lot if you left a quick review on Trustpilot. It takes about a minute, and it helps other job seekers find us.</p>

  <p style="margin:0 0 28px;"><a href="${tp}" style="display:inline-block;background:#4f46e5;color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:13px 24px;border-radius:8px;">Leave a review &rarr;</a></p>

  <p style="margin:0 0 16px;color:#3a4150;">And good luck with the next step. We're rooting for you.</p>

  <p style="margin:24px 0 0;color:#3a4150;">Pritam<br><span style="color:#9aa0ad;font-size:14px;">Founder, Applio</span></p>

  <hr style="border:0;border-top:1px solid #e9ebf1;margin:30px 0 14px;">
  <p style="color:#9aa0ad;font-size:12px;line-height:1.6;margin:0;">You're getting this because you logged an interview win on Applio. <a href="${unsub}" style="color:#9aa0ad;">Unsubscribe anytime</a>.${addr ? "<br>" + addr : ""}</p>
</div></body></html>`;

  } else {
    // "download" flavour: 7 days after first resume download
    subject = "How is the job search going?";
    html = `<!doctype html><html><body style="margin:0;padding:0;background:#f4f5f8;">
<div style="font:16px/1.65 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;max-width:520px;margin:0 auto;padding:36px 26px;color:#20242e;background:#ffffff;">
  <div style="font-weight:800;font-size:20px;color:#4f46e5;letter-spacing:-.3px;margin-bottom:26px;">Applio</div>

  <p style="font-size:21px;font-weight:700;color:#0f172a;line-height:1.35;margin:0 0 16px;">Your resume has been out there for a week.</p>

  <p style="margin:0 0 16px;color:#3a4150;">We hope it's doing its job. If you've sent it out and heard back (or even if you haven't yet), we'd love to know how it's going.</p>

  <p style="margin:0 0 16px;color:#3a4150;">If you have a spare minute, a Trustpilot review helps other job seekers find Applio. Honest ones are the best kind.</p>

  <p style="margin:0 0 28px;"><a href="${tp}" style="display:inline-block;background:#4f46e5;color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:13px 24px;border-radius:8px;">Share your experience &rarr;</a></p>

  <p style="margin:0 0 16px;color:#3a4150;">Either way, good luck out there. If you want to tweak anything on your resume before your next application, your draft is saved and ready.</p>

  <p style="margin:24px 0 0;color:#3a4150;">Pritam<br><span style="color:#9aa0ad;font-size:14px;">Founder, Applio</span></p>

  <hr style="border:0;border-top:1px solid #e9ebf1;margin:30px 0 14px;">
  <p style="color:#9aa0ad;font-size:12px;line-height:1.6;margin:0;">You're getting this because you downloaded a resume from Applio. <a href="${unsub}" style="color:#9aa0ad;">Unsubscribe anytime</a>.${addr ? "<br>" + addr : ""}</p>
</div></body></html>`;
  }

  try {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { "Authorization": `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from, to: [email], subject, html }),
    });
    if (r.ok) return { ok: true };
    let detail = "";
    try { const j = await r.json(); detail = j.message || j.error || JSON.stringify(j); } catch { detail = `HTTP ${r.status}`; }
    return { ok: false, error: detail };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}

// Cron-driven: scan users who downloaded 7 days ago and haven't been nudged yet.
const REVIEW_NUDGE_MAX_SENDS = 100;
const REVIEW_NUDGE_SCAN_CAP = 3000;
const REVIEW_NUDGE_DELAY_MS = 7 * 86400 * 1000;

// Testimonial outreach is strictly opt-in through testimonial_contact consent.
// The email only invites private feedback; publication still needs the separate,
// itemized approval enforced by canPublishTestimonial().
const TESTIMONIAL_FOLLOWUP_MAX_SENDS = 100;
const TESTIMONIAL_FOLLOWUP_SCAN_CAP = 3000;
const TESTIMONIAL_FOLLOWUP_DELAY_MS = 7 * 86400 * 1000;
const TESTIMONIAL_FOLLOWUP_WINDOW_MS = 48 * 3600 * 1000;

async function sendTestimonialFollowupEmail(env, email) {
  const site = (env.SITE_URL || "https://appliohq.com").replace(/\/$/, "");
  const footer = await commercialEmailFooter(env, email, "testimonial_contact");
  const html = `<!doctype html><html><body style="margin:0;padding:0;background:#f4f5f8;"><div style="font:16px/1.65 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;max-width:520px;margin:0 auto;padding:36px 26px;color:#20242e;background:#ffffff;">
    <div style="font-weight:800;font-size:20px;color:#4f46e5;letter-spacing:-.3px;margin-bottom:26px;">Applio</div>
    <p style="font-size:21px;font-weight:700;color:#0f172a;line-height:1.35;margin:0 0 16px;">How is the job search going?</p>
    <p style="margin:0 0 16px;color:#3a4150;">You asked us to check in after your first export. If Applio has been useful, we’d be grateful for a sentence about your experience.</p>
    <p style="margin:0 0 28px;"><a href="${site}/testimonial-email" style="display:inline-block;background:#4f46e5;color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:13px 24px;border-radius:8px;">Share private feedback &rarr;</a></p>
    <p style="margin:0;color:#3a4150;">Nothing you write is public unless you later review and explicitly approve exactly where it can be used.</p>
    ${footer}</div></body></html>`;
  try {
    const r = await fetch("https://api.resend.com/emails", { method: "POST", headers: { "Authorization": `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" }, body: JSON.stringify({ from: env.MAIL_FROM || "Applio <hello@appliohq.com>", to: [email], subject: "How is your job search going?", html }) });
    return r.ok ? { ok: true } : { ok: false, error: `HTTP ${r.status}` };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}

async function runTestimonialFollowup(env) {
  await env.HIREFLOW_KV.put("sentry:cron:testimonial_followup", String(Date.now()));
  if (!env.RESEND_API_KEY) return { ok: false, reason: "email not configured" };
  const now = Date.now(); let cursor, scanned = 0, sent = 0;
  do {
    const list = await env.HIREFLOW_KV.list({ prefix: "user:", cursor, limit: 1000 });
    cursor = list.list_complete ? null : list.cursor;
    for (const k of list.keys) {
      if (scanned >= TESTIMONIAL_FOLLOWUP_SCAN_CAP || sent >= TESTIMONIAL_FOLLOWUP_MAX_SENDS) { cursor = null; break; }
      scanned++;
      const email = k.name.slice("user:".length).toLowerCase();
      if (!email || !email.includes("@") || await env.HIREFLOW_KV.get(`testimonial_followup_sent:${email}`)) continue;
      let user, consent, profile;
      try { user = JSON.parse(await env.HIREFLOW_KV.get(k.name) || "null"); } catch { continue; }
      try { consent = JSON.parse(await env.HIREFLOW_KV.get(`consent:${email}`) || "null"); } catch { consent = null; }
      try { profile = JSON.parse(await env.HIREFLOW_KV.get(`profile:${email}`) || "null"); } catch { profile = null; }
      // A checked profile preference and an auditable affirmative consent are both
      // required. Missing/legacy consent means no email.
      if (!profile || profile.testimonialFollowupEmail !== true || !consent || !consent.testimonial_contact || consent.testimonial_contact.status !== true) continue;
      const firstExport = Number(user && user.firstDownloadAt || 0);
      const elapsed = now - firstExport;
      if (!firstExport || elapsed < TESTIMONIAL_FOLLOWUP_DELAY_MS || elapsed > TESTIMONIAL_FOLLOWUP_DELAY_MS + TESTIMONIAL_FOLLOWUP_WINDOW_MS) continue;
      if (!(await canSendOutreach(env, email, "testimonial_contact"))) continue;
      const res = await sendTestimonialFollowupEmail(env, email);
      if (res.ok) {
        sent++;
        await env.HIREFLOW_KV.put(`testimonial_followup_sent:${email}`, String(now));
        await markOutreachSent(env, email, "testimonial_contact", 3650);
      }
    }
  } while (cursor);
  return { ok: true, scanned, sent };
}

async function runPostDownloadReviewNudge(env) {
  await env.HIREFLOW_KV.put("sentry:cron:review_nudge", String(Date.now()));
  if (!env.RESEND_API_KEY) return { ok: false, reason: "email not configured" };
  const now = Date.now();
  let cursor, scanned = 0, sent = 0;
  do {
    const list = await env.HIREFLOW_KV.list({ prefix: "user:", cursor, limit: 1000 });
    cursor = list.list_complete ? null : list.cursor;
    for (const k of list.keys) {
      if (scanned >= REVIEW_NUDGE_SCAN_CAP || sent >= REVIEW_NUDGE_MAX_SENDS) { cursor = null; break; }
      scanned++;
      const email = k.name.slice("user:".length);
      if (!email || !email.includes("@")) continue;
      // Only once per user ever
      if (await env.HIREFLOW_KV.get(`review_dl_sent:${email}`)) continue;
      // Consent gate
      try {
        const cdoc = JSON.parse(await env.HIREFLOW_KV.get(`consent:${email}`) || "null");
        if (cdoc && cdoc.marketing && cdoc.marketing.status === false) continue;
      } catch {}
      let user;
      try { user = JSON.parse(await env.HIREFLOW_KV.get(k.name) || "null"); } catch { continue; }
      if (!user || !user.downloadsUsed || user.downloadsUsed < 1) continue;
      // firstDownloadAt not always set; fall back to createdAt as a loose proxy
      const firstDl = user.firstDownloadAt || null;
      if (!firstDl) continue;
      if (now - firstDl < REVIEW_NUDGE_DELAY_MS) continue;     // too soon
      if (now - firstDl > REVIEW_NUDGE_DELAY_MS * 6) continue; // too old, skip stale accounts
      const res = await sendReviewEmail(env, email, "download");
      if (res.ok) {
        sent++;
        await env.HIREFLOW_KV.put(`review_dl_sent:${email}`, "1");
      }
    }
  } while (cursor);
  return { ok: true, scanned, sent };
}

// ============ Google Drive / Docs export ============
// Three-step flow:
//   1. gdriveStart  → returns Google OAuth URL; frontend opens it in a popup
//   2. gdriveCallback → exchanges code for tokens, stores refresh_token on user, closes popup
//   3. exportToGdoc → uses stored refresh_token to create a formatted Google Doc

const GDRIVE_REDIRECT = "https://hireflow-api.pritamavuthu7.workers.dev/auth/gdrive/callback";
const GDRIVE_SCOPES   = "https://www.googleapis.com/auth/drive.file";

async function _gdriveAccessToken(env, user) {
  if (!user.driveRefreshToken) throw err(400, "Google Drive not connected. Please reconnect.");
  const resp = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id:     env.GOOGLE_DOCS_CLIENT_ID,
      client_secret: env.GOOGLE_DOCS_CLIENT_SECRET,
      refresh_token: user.driveRefreshToken,
      grant_type:    "refresh_token",
    }).toString(),
  });
  const data = await resp.json();
  if (!resp.ok || !data.access_token) throw err(502, "Failed to refresh Google token. Please reconnect.");
  return data.access_token;
}

async function gdriveStart(req, env) {
  const payload = await authenticate(req, env);
  // Encode the user's JWT as state so the callback can identify who is connecting.
  const state = btoa(JSON.stringify({ email: payload.email }));
  const params = new URLSearchParams({
    client_id:     env.GOOGLE_DOCS_CLIENT_ID,
    redirect_uri:  GDRIVE_REDIRECT,
    response_type: "code",
    scope:         GDRIVE_SCOPES,
    access_type:   "offline",
    prompt:        "consent",
    state,
  });
  return { authUrl: "https://accounts.google.com/o/oauth2/v2/auth?" + params.toString() };
}

async function gdriveCallback(req, url, env) {
  const code  = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const error = url.searchParams.get("error");

  const closePopup = (msg, isError) => new Response(
    `<html><head><title>Connecting…</title></head><body>
    <script>
      if(window.opener){window.opener.postMessage({type:${isError ? "'gdrive_error'" : "'gdrive_connected'"},${isError ? `error:${JSON.stringify(msg)}` : `msg:${JSON.stringify(msg)}`}},'*');setTimeout(()=>window.close(),500);}
      else{document.body.innerHTML='<p>${isError ? "Error: " + msg : msg}</p><p>You can close this tab.</p>';}
    </script>
    <p>${isError ? "Error: " + msg + ", you can close this tab." : msg}</p>
    </body></html>`,
    { status: 200, headers: { "Content-Type": "text/html" } }
  );

  if (error) return closePopup(error, true);
  if (!code || !state) return closePopup("Missing code or state", true);

  let email;
  try { email = JSON.parse(atob(state)).email; } catch { return closePopup("Invalid state", true); }
  if (!email) return closePopup("Invalid state", true);

  // Exchange authorization code for tokens
  const tokenResp = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id:     env.GOOGLE_DOCS_CLIENT_ID,
      client_secret: env.GOOGLE_DOCS_CLIENT_SECRET,
      redirect_uri:  GDRIVE_REDIRECT,
      grant_type:    "authorization_code",
    }).toString(),
  });
  const tokens = await tokenResp.json();
  if (!tokenResp.ok || !tokens.refresh_token) return closePopup("Token exchange failed: " + (tokens.error_description || tokens.error || "no refresh token"), true);

  const user = await getUser(env, email);
  if (!user) return closePopup("User not found", true);
  user.driveRefreshToken = tokens.refresh_token;
  await putUser(env, user);

  return closePopup("Google Drive connected!", false);
}

async function exportToGdoc(req, env) {
  const user = await authUser(req, env);
  const { resume } = await req.json();
  if (!resume) throw err(400, "Missing resume data");

  const accessToken = await _gdriveAccessToken(env, user);
  const p = resume.personal || {};
  const docTitle = (p.fullName ? p.fullName + ", Resume" : "Resume") + " (via Applio)";

  // Create an empty document
  const createResp = await fetch("https://docs.googleapis.com/v1/documents", {
    method: "POST",
    headers: { "Authorization": "Bearer " + accessToken, "Content-Type": "application/json" },
    body: JSON.stringify({ title: docTitle }),
  });
  if (!createResp.ok) throw err(502, "Failed to create Google Doc");
  const doc = await createResp.json();
  const docId = doc.documentId;

  // Build batchUpdate requests to populate the document
  const requests = _buildDocRequests(resume);

  if (requests.length > 0) {
    const updateResp = await fetch(`https://docs.googleapis.com/v1/documents/${docId}:batchUpdate`, {
      method: "POST",
      headers: { "Authorization": "Bearer " + accessToken, "Content-Type": "application/json" },
      body: JSON.stringify({ requests }),
    });
    if (!updateResp.ok) {
      const e2 = await updateResp.text();
      throw err(502, "Failed to populate Google Doc: " + e2.slice(0, 200));
    }
  }

  return { docUrl: `https://docs.google.com/document/d/${docId}/edit`, docId };
}

// Build Google Docs API batchUpdate requests from resume JSON.
// Inserts content then styles headings, index 1 is always the document start.
function _buildDocRequests(resume) {
  const p = resume.personal || {};
  const exp = Array.isArray(resume.experience) ? resume.experience : [];
  const edu = Array.isArray(resume.education)  ? resume.education  : [];
  const skills = resume.skills && Array.isArray(resume.skills.categories) ? resume.skills.categories : [];
  const proj = Array.isArray(resume.projects) ? resume.projects : [];

  // We build the text content as segments, then insert in reverse order
  // (Docs API inserts at index so we go end-to-start to avoid re-indexing).
  // Simpler: insert the whole block as one text, then apply styles.
  const lines = [];

  const add = (text) => lines.push(text);

  add((p.fullName || "Your Name") + "\n");
  const contact = [p.email, p.phone, p.location, p.linkedin].filter(Boolean).join(" | ");
  if (contact) add(contact + "\n");
  add("\n");

  if (p.summary) { add("SUMMARY\n"); add(p.summary + "\n"); add("\n"); }

  if (exp.length) {
    add("EXPERIENCE\n");
    for (const e of exp) {
      const header = [e.title, e.company, e.location, [e.start, e.end].filter(Boolean).join(", ")].filter(Boolean).join(" | ");
      add(header + "\n");
      if (e.description) add(e.description.replace(/^•\s*/gm, "• ") + "\n");
      add("\n");
    }
  }

  if (edu.length) {
    add("EDUCATION\n");
    for (const e of edu) {
      add([e.school, e.degree + (e.field ? " in " + e.field : ""), e.gpa ? "GPA " + e.gpa : "", [e.start, e.end].filter(Boolean).join(", ")].filter(Boolean).join(" | ") + "\n");
    }
    add("\n");
  }

  const allSkills = skills.flatMap(c => c.items || []).join(", ");
  if (allSkills) { add("SKILLS\n"); add(allSkills + "\n"); add("\n"); }

  if (proj.length) {
    add("PROJECTS\n");
    for (const pr of proj) {
      add((pr.name || "") + (pr.tech ? " (" + pr.tech + ")" : "") + "\n");
      if (pr.description) add(pr.description + "\n");
      add("\n");
    }
  }

  const fullText = lines.join("");

  const requests = [
    // Insert the full text at position 1 (after empty paragraph)
    { insertText: { location: { index: 1 }, text: fullText } },
  ];

  // Style the name (first line) as Heading 1
  const nameEnd = (p.fullName || "Your Name").length + 1;
  requests.push({
    updateParagraphStyle: {
      range: { startIndex: 1, endIndex: nameEnd },
      paragraphStyle: { namedStyleType: "HEADING_1" },
      fields: "namedStyleType",
    }
  });

  // Style section headings (SUMMARY, EXPERIENCE, etc.)
  const sectionHeadings = ["SUMMARY", "EXPERIENCE", "EDUCATION", "SKILLS", "PROJECTS"];
  let searchFrom = nameEnd;
  for (const heading of sectionHeadings) {
    const idx = fullText.indexOf(heading + "\n", searchFrom - 1);
    if (idx < 0) continue;
    const startIndex = idx + 1; // +1 because doc content starts at index 1
    const endIndex = startIndex + heading.length + 1;
    requests.push({
      updateParagraphStyle: {
        range: { startIndex, endIndex },
        paragraphStyle: { namedStyleType: "HEADING_2" },
        fields: "namedStyleType",
      }
    });
    searchFrom = endIndex;
  }

  return requests;
}

// Robustly pull a JSON value out of a model reply. Handles: clean JSON, ```json
// fences, prose wrappers, arrays as well as objects, and trailing-comma / truncation
// damage. Returns null only if nothing salvageable parses.
function safeJSON(s) {
  if (typeof s !== "string" || !s.trim()) return null;
  let t = s.trim();
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/i);   // strip a code fence if present
  if (fence) t = fence[1].trim();
  try { return JSON.parse(t); } catch {}
  // Locate the first JSON value (object or array) and depth-scan to its match.
  const oi = t.indexOf("{"), ai = t.indexOf("[");
  const start = oi < 0 ? ai : (ai < 0 ? oi : Math.min(oi, ai));
  if (start < 0) return null;
  const open = t[start], close = open === "{" ? "}" : "]";
  let depth = 0, inStr = false, esc = false, end = -1;
  for (let i = start; i < t.length; i++) {
    const c = t[i];
    if (inStr) { if (esc) esc = false; else if (c === "\\") esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === open) depth++;
    else if (c === close) { depth--; if (depth === 0) { end = i; break; } }
  }
  const cand = end > start ? t.slice(start, end + 1) : t.slice(start);   // truncated → keep the rest
  const tryParse = (x) => { try { return JSON.parse(x); } catch { return undefined; } };
  let v = tryParse(cand);
  if (v !== undefined) return v;
  v = tryParse(cand.replace(/,\s*([}\]])/g, "$1"));                       // repair trailing commas
  if (v !== undefined) return v;
  return null;
}
// ============================================================================
// Remote MCP server (Streamable HTTP, JSON-RPC 2.0)
// ----------------------------------------------------------------------------
// Lets anyone add Applio to Claude, ChatGPT, or any MCP client as a connector,
// just by pasting the URL (https://<worker>/mcp). Public tools (job search, ATS
// scoring, keyword extraction, templates) need no auth. The account tools (tailor,
// cover letter, interview prep, coach) activate when an Applio bearer token is
// supplied, via the Authorization header or ?token= on the connector URL.
//
// Tokens accepted on /mcp:
//   - Connector token (purpose "mcp"), made on /connect. Scopes: "ai" always, plus
//     "tracker:read" and "tracker:write" only if the user ticked them. One per user,
//     revocable (the KV record's jti must match), rejected by authenticate() so it
//     never works as a session on the rest of the API.
//   - Legacy sign-in token (older connector URLs): AI tools only, no tracker access.
// ============================================================================

const MCP_TOKEN_TTL_S = 86400 * 90;
const MCP_SCOPES = ["ai", "tracker:read", "tracker:write"];

async function mcpTokenStatus(req, env) {
  const payload = await authenticate(req, env);
  const rec = await env.HIREFLOW_KV.get(`mcptok:${payload.email.toLowerCase()}`, "json");
  if (!rec) return { active: false };
  return { active: true, scopes: rec.scopes, createdAt: rec.createdAt, expiresAt: rec.expiresAt };
}

// Makes a new connector token (replacing any earlier one). Tracker scopes are opt-in.
async function mcpTokenCreate(req, env) {
  const payload = await authenticate(req, env);
  if (payload.role === "admin" || payload.role === "super") throw err(403, "Connector tokens are for personal accounts.");
  const email = payload.email.toLowerCase();
  if (!await getUser(env, email)) throw err(404, "User not found");
  const body = await req.json().catch(() => ({}));
  const scopes = ["ai"];
  if (body.tracker_read === true || body.tracker_write === true) scopes.push("tracker:read");
  if (body.tracker_write === true) scopes.push("tracker:write");
  const now = Date.now();
  const exp = Math.floor(now / 1000) + MCP_TOKEN_TTL_S;
  const jti = crypto.randomUUID();
  const token = await signToken({ email, purpose: "mcp", jti, scope: scopes, exp }, env.JWT_SECRET);
  await env.HIREFLOW_KV.put(`mcptok:${email}`, JSON.stringify({ jti, scopes, createdAt: now, expiresAt: exp * 1000 }), { expirationTtl: MCP_TOKEN_TTL_S });
  return { token, scopes, createdAt: now, expiresAt: exp * 1000 };
}

async function mcpTokenRevoke(req, env) {
  const payload = await authenticate(req, env);
  await env.HIREFLOW_KV.delete(`mcptok:${payload.email.toLowerCase()}`);
  return { ok: true };
}

// Resolves the /mcp bearer to { kind, email, scopes } or { error }. null = no token.
async function _mcpAuth(authHeader, env) {
  const token = String(authHeader || "").replace(/^Bearer\s+/i, "");
  if (!token) return null;
  let p;
  try { p = await verifyToken(token, env.JWT_SECRET); } catch { return { error: "invalid" }; }
  if (p.purpose === "mcp") {
    const email = String(p.email || "").toLowerCase();
    const rec = email ? await env.HIREFLOW_KV.get(`mcptok:${email}`, "json") : null;
    if (!rec || rec.jti !== p.jti) return { error: "invalid" };
    if (!await getUser(env, email)) return { error: "invalid" };
    return { kind: "connector", email, scopes: (rec.scopes || []).filter(s => MCP_SCOPES.includes(s)) };
  }
  if (p.purpose) return { error: "invalid" };
  return { kind: "session", email: String(p.email || "").toLowerCase(), scopes: ["ai"] };
}

// ---- Tracker access for MCP: same KV doc as /jobs (jobs:<email>, { jobs, updatedAt }).
// Read-modify-write keeps every existing key on the doc and on each job record.
const MCP_JOB_STATUSES = ["Saved", "Applied", "Interviewing", "Offer", "Rejected"];
const MCP_NOTES_MAX = 4000;
const _MCP_TRACKER = "https://appliohq.com/jobs";

async function _mcpReadJobs(env, email) {
  const raw = await env.HIREFLOW_KV.get(`jobs:${email}`);
  if (!raw) return null;
  let doc; try { doc = JSON.parse(raw); } catch { return null; }
  if (!doc || !Array.isArray(doc.jobs)) return null;
  return doc;
}
async function _mcpWriteJobs(env, email, doc) {
  doc.updatedAt = Math.max(Date.now(), (Number(doc.updatedAt) || 0) + 1);
  const str = JSON.stringify(doc);
  if (str.length > 200000) throw err(413, "Your tracker is full. Remove some old jobs at " + _MCP_TRACKER + " and try again.");
  await env.HIREFLOW_KV.put(`jobs:${email}`, str);
}
// Writes need a tracker that has synced at least once, so a cloud write can never
// replace jobs that only exist in a browser that has not synced yet.
async function _mcpJobsForWrite(env, email) {
  const doc = await _mcpReadJobs(env, email);
  if (!doc) throw err(409, "Your Applio tracker has not synced yet. Open " + _MCP_TRACKER + " once while signed in, then try again.");
  return doc;
}
function _mcpStr(v, name, max, required) {
  const s = v == null ? "" : String(v).trim();
  if (required && !s) throw err(400, name + " is required.");
  if (s.length > max) throw err(400, name + " must be " + max + " characters or fewer.");
  return s;
}
function _mcpUrl(v) {
  const s = _mcpStr(v, "url", 2000, false);
  if (!s) return "";
  let u; try { u = new URL(s); } catch { throw err(400, "url must be a full http or https link."); }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw err(400, "url must be a full http or https link.");
  return u.href;
}
function _mcpStatus(v, fallback) {
  if (v == null || v === "") { if (fallback) return fallback; throw err(400, "status is required."); }
  const s = MCP_JOB_STATUSES.find(x => x.toLowerCase() === String(v).trim().toLowerCase());
  if (!s) throw err(400, "status must be one of: " + MCP_JOB_STATUSES.join(", ") + ".");
  return s;
}
function _mcpFindJob(doc, id) {
  const key = _mcpStr(id, "job_id", 40, true);
  const job = doc.jobs.find(j => j && String(j.id) === key);
  if (!job) throw err(404, "No job with id " + key + " in your tracker. Use list_jobs to see ids.");
  return job;
}
function _mcpJobLine(j) {
  const day = (ms) => (ms ? new Date(ms).toISOString().slice(0, 10) : "");
  let l = `- [${j.id}] ${j.title || "Untitled"} at ${j.company || "Unknown"} | ${j.status || "Saved"}`;
  if (j.location) l += ` | ${j.location}`;
  if (j.addedAt) l += ` | added ${day(j.addedAt)}`;
  if (j.statusAt && j.statusAt !== j.addedAt) l += ` | status since ${day(j.statusAt)}`;
  if (j.url) l += `\n  Link: ${j.url}`;
  return l;
}
async function _mcpWriteLimit(env, email) {
  if (await checkRateLimit(env.RL_AI, "mcp-tracker:" + email)) throw err(429, "Too many tracker changes. Please wait a minute and try again.");
}

const MCP_CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, Mcp-Session-Id, MCP-Protocol-Version",
  "Access-Control-Max-Age": "86400",
};
function mcpHttp(obj, status = 200) {
  return new Response(obj == null ? null : JSON.stringify(obj), {
    status, headers: { "Content-Type": "application/json", ...MCP_CORS },
  });
}
function mcpResult(id, result) { return { jsonrpc: "2.0", id, result }; }
function mcpErr(id, code, message) { return { jsonrpc: "2.0", id, error: { code, message } }; }

// --- Self-contained ATS scorer (mirrors js/ats-engine.js so results match the
//     public /ats-checker). Pure logic, no auth, no AI, no network. ---
const _ATS = (function () {
  const STOP = new Set("a an the and or but for nor of to in on at by with from as is are was were be been being this that these those you your our we they it its their will would can could should may might must do does did have has had not no if then than so into over under more most very who whom which what when where why how about after again all also any because before between both during each few here own same some too up out off down only just via per etc using use used uses including include includes work works working role roles team teams ability strong excellent good great new ideal candidate join help build builds building plus years year experience experienced required preferred responsibilities requirements skills".split(/\s+/));
  const PHRASES = ["project management","machine learning","data analysis","customer service","product management","software development","web development","cloud computing","ci/cd","unit testing","data science","user experience","quality assurance","business development","social media","supply chain","financial analysis","problem solving","time management","public speaking","team leadership","stakeholder management","continuous integration","rest api","version control"];
  const SKILLS = new Set("python java javascript typescript react angular vue node nodejs go golang rust ruby php swift kotlin scala sql nosql postgres postgresql mysql mongodb redis aws azure gcp kubernetes docker terraform linux git github graphql html css sass tailwind django flask spring express rails kafka spark hadoop tableau excel powerpoint salesforce sap jira figma photoshop seo marketing sales accounting finance leadership communication analytics agile scrum devops cybersecurity nursing teaching".split(/\s+/));
  const VERBS = new Set("led managed built created developed designed launched delivered drove increased decreased reduced improved grew scaled owned shipped implemented architected automated optimized streamlined coordinated directed founded established mentored trained negotiated analyzed researched produced generated achieved exceeded won spearheaded oversaw migrated rebuilt refactored deployed".split(/\s+/));
  const norm = s => String(s == null ? "" : s).toLowerCase();
  function extractKeywords(jd) {
    const text = norm(jd);
    if (!text.trim()) return [];
    const found = new Map();
    for (const ph of PHRASES) if (text.includes(ph)) found.set(ph, true);
    const words = text.match(/[a-z][a-z0-9+.#/]{1,}/g) || [];
    const freq = new Map();
    for (const raw of words) {
      const w = raw.replace(/^[.\-/_]+|[.\-/_]+$/g, "");
      if (w.length < 2 || STOP.has(w)) continue;
      freq.set(w, (freq.get(w) || 0) + 1);
      if (SKILLS.has(w)) found.set(w, true);
    }
    const ranked = [...freq.entries()].filter(([w]) => w.length >= 3).sort((a, b) => b[1] - a[1]);
    for (const [w] of ranked) { if (found.size >= 24) break; if (!found.has(w)) found.set(w, true); }
    return [...found.keys()].slice(0, 24);
  }
  function bulletLines(text) {
    return String(text || "").split(/\n+/).map(l => l.replace(/^[\s•*\-▪◦·–, >]+/, "").trim()).filter(l => l.length > 0);
  }
  function score(resumeText, jd) {
    const rt = norm(resumeText);
    const hasJD = !!(jd && String(jd).trim().length >= 20);
    const kws = hasJD ? extractKeywords(jd) : [];
    const matched = [], missing = [];
    for (const k of kws) {
      const esc = k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const present = k.includes(" ") ? rt.includes(k) : new RegExp("(^|[^a-z0-9])" + esc + "([^a-z0-9]|$)").test(rt);
      (present ? matched : missing).push(k);
    }
    const kwScore = (hasJD && kws.length) ? Math.round(100 * matched.length / kws.length) : 50;
    const lines = bulletLines(resumeText);
    const hasEmail = /[\w.+-]+@[\w-]+\.[\w.-]+/.test(resumeText);
    const hasPhone = /(\+?\d[\d\s().-]{7,}\d)/.test(resumeText);
    const hasBullets = /(^|\n)\s*[•*\-▪◦·]/.test(resumeText) || lines.length >= 5;
    const wordCount = (resumeText.match(/\b[\w']+\b/g) || []).length;
    const lenOk = wordCount >= 150 && wordCount <= 1200;
    const sectionHits = ["experience","education","skill","summary","project"].filter(s => rt.includes(s)).length;
    const fmtChecks = [hasEmail, hasPhone, hasBullets, lenOk, sectionHits >= 2];
    const fmtScore = Math.round(100 * fmtChecks.filter(Boolean).length / fmtChecks.length);
    const quantified = lines.filter(l => /\d/.test(l)).length;
    const actionStarts = lines.filter(l => VERBS.has((l.split(/\s+/)[0] || "").toLowerCase().replace(/[^a-z]/g, ""))).length;
    const quantRatio = lines.length ? quantified / lines.length : 0;
    const actionRatio = lines.length ? actionStarts / lines.length : 0;
    const impactScore = Math.round(100 * (0.55 * Math.min(1, quantRatio / 0.4) + 0.45 * Math.min(1, actionRatio / 0.5)));
    const hasSummary = /summary|objective|profile/.test(rt);
    const hasExp = /experience|employment|work history/.test(rt);
    const hasEdu = /education|university|college|degree|b\.s\.|b\.a\.|bachelor|master/.test(rt);
    const hasSkills = /skills|technologies|proficienc|competenc/.test(rt);
    const compChecks = [hasSummary, hasExp, hasEdu, hasSkills, wordCount >= 150];
    const compScore = Math.round(100 * compChecks.filter(Boolean).length / compChecks.length);
    const w = hasJD ? { kw: .40, fmt: .20, impact: .25, comp: .15 } : { kw: .10, fmt: .30, impact: .35, comp: .25 };
    const overall = Math.max(0, Math.min(100, Math.round(kwScore * w.kw + fmtScore * w.fmt + impactScore * w.impact + compScore * w.comp)));
    const wins = [], issues = [];
    if (hasJD && matched.length) wins.push(`Matches ${matched.length} of ${kws.length} key terms from the job posting`);
    if (quantRatio >= 0.4) wins.push(`${Math.round(quantRatio * 100)}% of lines include measurable results`);
    if (actionRatio >= 0.5) wins.push(`Most lines start with a strong action verb`);
    if (hasEmail && hasPhone) wins.push(`Contact details are clear and easy for an ATS to read`);
    if (compScore >= 80) wins.push(`All the core resume sections are present`);
    if (hasJD && missing.length) issues.push(`Add these terms from the posting where they truly apply: ${missing.slice(0, 8).join(", ")}`);
    if (quantRatio < 0.4) issues.push(`Only ${Math.round(quantRatio * 100)}% of lines include numbers, add metrics like %, $, time saved, or scale`);
    if (actionRatio < 0.5) issues.push(`Start more bullet points with strong action verbs (Led, Built, Improved...)`);
    if (!hasEmail || !hasPhone) issues.push(`Add clear contact info, email and phone, near the top`);
    if (!hasSummary) issues.push(`Add a short professional summary at the top`);
    if (!lenOk) issues.push(wordCount < 150 ? `Your resume looks short, add more detail` : `Your resume is long, trim to your most relevant, recent experience`);
    if (!wins.length) wins.push(`You have a solid base to build on`);
    if (!issues.length) issues.push(`Looking strong, polish the wording and keep it concise`);
    return { score: overall, hasJD, breakdown: { keywords: kwScore, formatting: fmtScore, impact: impactScore, completeness: compScore }, matchedKeywords: matched, missingKeywords: missing, wins: wins.slice(0, 4), issues: issues.slice(0, 5) };
  }
  return { score, extractKeywords };
})();

const MCP_TEMPLATES = [
  ["classic", "Clean single-column, safe on every ATS. A great default."],
  ["ats", "Maximum ATS-safety: standard headings, no columns or graphics."],
  ["modern", "Contemporary look with subtle accents, still ATS-friendly."],
  ["minimal", "Lots of whitespace, understated and elegant."],
  ["professional", "Traditional corporate style for finance, law, consulting."],
  ["executive", "Senior-level layout that leads with impact and leadership."],
  ["creative", "More visual personality for design and marketing roles."],
  ["deedy", "Compact technical template popular with engineers."],
  ["twocolumn", "Two-column layout that fits more on one page."],
  ["harvard", "Based on the classic Harvard resume format."],
  ["stanford", "Academic-leaning, clean and formal."],
  ["wharton", "Business-school style, strong for MBA and finance."],
  ["faang", "Engineer-focused, tuned for big-tech applications."],
  ["healthcare", "Structured for nurses and clinical roles."],
  ["sales", "Results-forward layout that highlights numbers."],
  ["timeline", "Visual timeline of your career progression."],
];

// Call an internal /ai/{action} handler with a synthetic authenticated request.
// A connector token is not a session, so it is swapped for a 60-second in-process
// session for the same account (never returned to the client).
async function _mcpCallAi(action, body, c) {
  let authHeader = c.authHeader;
  if (c.auth && c.auth.kind === "connector") {
    authHeader = "Bearer " + await signToken({ email: c.auth.email, exp: Math.floor(Date.now() / 1000) + 60 }, c.env.JWT_SECRET);
  }
  const env = c.env;
  const r = new Request("https://applio/ai/" + action, {
    method: "POST",
    headers: { "Authorization": authHeader, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await ai(r, env, action);
  if (data == null) return "No result.";
  if (typeof data === "string") return data;
  // Prefer a human-readable field if the AI handler returned structured data.
  return data.text || data.result || data.content || data.output || JSON.stringify(data, null, 2);
}

const _MCP_CONNECT = "https://appliohq.com/connect";

const MCP_TOOLS = [
  {
    name: "search_jobs",
    description: "Search live job listings by title/keywords and optional location. Returns real openings with company, location, salary when available, and an apply link. Powered by Applio's job search.",
    inputSchema: { type: "object", properties: {
      query: { type: "string", description: "Job title or keywords, e.g. 'product manager' or 'react developer'" },
      location: { type: "string", description: "City, state, or country, e.g. 'New York' or 'Remote'" },
      page: { type: "number", description: "Page number, 1-10 (default 1)" },
    }, required: ["query"] },
    run: async (a, { env, ip }) => {
      if (await checkRateLimit(env.RL_JOBS, ip)) throw err(429, "Too many job searches. Please wait a minute and try again.");
      const params = new URLSearchParams({ q: String(a.query || "") });
      if (a.location) params.set("location", String(a.location));
      if (a.page) params.set("page", String(a.page));
      const data = await jobSearch(new Request("https://applio/job-search?" + params.toString()), env);
      const results = (data && data.results) || [];
      if (!results.length) return "No jobs found for that search. Try broader keywords or a different location.";
      const lines = [`Found ${data.total != null ? data.total : results.length} jobs (page ${data.page || 1}/${data.pages || 1}):`];
      for (const j of results.slice(0, 10)) {
        let l = `\n- ${j.title} at ${j.company || "Unknown"}${j.location ? ", " + j.location : ""}`;
        if (j.salary_min && j.salary_max) l += ` | ${j.currency || "$"}${Number(j.salary_min).toLocaleString()}-${Number(j.salary_max).toLocaleString()}`;
        if (j.url) l += `\n  Apply: ${j.url}`;
        lines.push(l);
      }
      return lines.join("\n");
    },
  },
  {
    name: "ats_score",
    description: "Score a resume against a job description for ATS (Applicant Tracking System) compatibility. Returns an overall score (0-100), a breakdown, matched vs missing keywords, and specific fixes. Runs Applio's resume checker. No account needed.",
    inputSchema: { type: "object", properties: {
      resume_text: { type: "string", description: "The full plain-text resume" },
      job_description: { type: "string", description: "The job description to score against (optional but strongly recommended)" },
    }, required: ["resume_text"] },
    run: async (a) => {
      const s = _ATS.score(String(a.resume_text || ""), String(a.job_description || ""));
      const out = [`ATS score: ${s.score}/100`];
      out.push(`Breakdown: keywords ${s.breakdown.keywords}, formatting ${s.breakdown.formatting}, impact ${s.breakdown.impact}, completeness ${s.breakdown.completeness}`);
      if (s.hasJD) {
        if (s.matchedKeywords.length) out.push(`Matched keywords: ${s.matchedKeywords.join(", ")}`);
        if (s.missingKeywords.length) out.push(`Missing keywords: ${s.missingKeywords.join(", ")}`);
      } else {
        out.push("Tip: pass job_description for a keyword-match score tailored to the role.");
      }
      if (s.wins.length) out.push("What's working:\n- " + s.wins.join("\n- "));
      if (s.issues.length) out.push("How to improve:\n- " + s.issues.join("\n- "));
      out.push("This score is a heuristic estimate from keyword, formatting and content checks. It is not a guarantee that any ATS will accept the resume.");
      out.push("Build or fix your resume free at https://appliohq.com");
      return out.join("\n\n");
    },
  },
  {
    name: "extract_job_keywords",
    description: "Extract the most important skills and keywords from a job description, the terms an ATS and recruiter look for. Use these to tailor a resume. No account needed.",
    inputSchema: { type: "object", properties: {
      job_description: { type: "string", description: "The job description text" },
    }, required: ["job_description"] },
    run: async (a) => {
      const kws = _ATS.extractKeywords(String(a.job_description || ""));
      if (!kws.length) return "Couldn't find clear keywords. Paste a longer job description.";
      return "Key terms to mirror in the resume (where they truly apply):\n- " + kws.join("\n- ");
    },
  },
  {
    name: "list_resume_templates",
    description: "List Applio's free, ATS-friendly resume templates with a short description of each, so you can recommend one for a role.",
    inputSchema: { type: "object", properties: {} },
    run: async () => {
      return "Applio's free resume templates (all ATS-friendly, pick one at https://appliohq.com/resume-templates):\n" +
        MCP_TEMPLATES.map(([id, d]) => `- ${id}: ${d}`).join("\n");
    },
  },
  {
    name: "tailor_resume",
    description: "Tailor a resume to a specific job description, adjusting keywords, skills, and bullet emphasis to match the posting. Grounded in the candidate's real experience. Requires a connected Applio account.",
    needsAuth: true,
    inputSchema: { type: "object", properties: {
      resume: { type: "string", description: "The full resume text" },
      job_description: { type: "string", description: "The job description to tailor for" },
    }, required: ["resume", "job_description"] },
    run: (a, c) => _mcpCallAi("tailor", { resume: a.resume, jd: a.job_description }, c),
  },
  {
    name: "generate_cover_letter",
    description: "Write a cover letter tailored to a job, grounded in the candidate's resume. Requires a connected Applio account.",
    needsAuth: true,
    inputSchema: { type: "object", properties: {
      resume: { type: "string", description: "The candidate's resume text" },
      job_description: { type: "string", description: "The job description" },
      company: { type: "string", description: "Company name (optional)" },
    }, required: ["resume", "job_description"] },
    run: (a, c) => _mcpCallAi("letter", { resume: a.resume, jd: a.job_description, company: a.company || "" }, c),
  },
  {
    name: "improve_bullets",
    description: "Rewrite resume bullet points to be stronger, more quantified, and ATS-friendly, without fabricating anything. Requires a connected Applio account.",
    needsAuth: true,
    inputSchema: { type: "object", properties: {
      bullets: { type: "string", description: "Resume bullet points to improve, one per line" },
      role: { type: "string", description: "Target job title for context (optional)" },
    }, required: ["bullets"] },
    run: (a, c) => _mcpCallAi("improve", { text: a.bullets, section: "experience", target: "experience", role: a.role || "" }, c),
  },
  {
    name: "interview_prep",
    description: "Generate likely interview questions and talking points for a role, optionally personalized to a job description and resume. Requires a connected Applio account.",
    needsAuth: true,
    inputSchema: { type: "object", properties: {
      role: { type: "string", description: "Job title being interviewed for" },
      job_description: { type: "string", description: "The job description (optional)" },
      resume: { type: "string", description: "Candidate resume for personalized questions (optional)" },
    }, required: ["role"] },
    run: (a, c) => _mcpCallAi("interview", { role: a.role, jd: a.job_description || "", resume: a.resume || "" }, c),
  },
  {
    name: "career_coach",
    description: "Ask Applio's AI career coach about resumes, job-search strategy, interviews, or salary negotiation. Requires a connected Applio account.",
    needsAuth: true,
    inputSchema: { type: "object", properties: {
      message: { type: "string", description: "Your career question" },
      resume: { type: "string", description: "Resume for context (optional)" },
    }, required: ["message"] },
    run: (a, c) => _mcpCallAi("assistant", { message: a.message, resume: a.resume || "" }, c),
  },
  {
    name: "list_jobs",
    description: "List the jobs in your own Applio job tracker, newest first, with each job's id, status, and dates. Needs a connector token with tracker access (made at appliohq.com/connect).",
    scope: "tracker:read",
    annotations: { title: "List my tracked jobs", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: { type: "object", properties: {
      status: { type: "string", enum: MCP_JOB_STATUSES, description: "Only jobs with this status (optional)" },
      limit: { type: "number", description: "How many to return, 1-50 (default 20)" },
    } },
    run: async (a, c) => {
      const doc = await _mcpReadJobs(c.env, c.auth.email);
      const all = doc ? doc.jobs.filter(j => j && typeof j === "object") : [];
      const status = a.status ? _mcpStatus(a.status) : "";
      const list = status ? all.filter(j => (j.status || "Saved") === status) : all;
      if (!list.length) return status ? `No ${status} jobs in your tracker.` : "Your tracker is empty. Use save_job to add one.";
      const limit = Math.max(1, Math.min(50, Math.floor(Number(a.limit) || 20)));
      const shown = list.slice(0, limit);
      return `${list.length} job${list.length === 1 ? "" : "s"}${status ? " with status " + status : ""} in your tracker` +
        (shown.length < list.length ? ` (showing ${shown.length})` : "") + ":\n" + shown.map(_mcpJobLine).join("\n") +
        `\n\nOpen your tracker: ${_MCP_TRACKER}`;
    },
  },
  {
    name: "save_job",
    description: "Save a job to your own Applio job tracker. If the same link, or the same title and company, is already saved, the existing entry is returned instead of a duplicate. Needs a connector token with permission to save and update jobs.",
    scope: "tracker:write",
    annotations: { title: "Save a job to my tracker", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: { type: "object", properties: {
      title: { type: "string", description: "Job title (max 200 characters)" },
      company: { type: "string", description: "Company name (max 200 characters)" },
      url: { type: "string", description: "Link to the posting, http or https (optional)" },
      location: { type: "string", description: "Location (optional, max 200 characters)" },
      notes: { type: "string", description: "Notes (optional, max 2000 characters)" },
      status: { type: "string", enum: MCP_JOB_STATUSES, description: "Starting status (default Saved)" },
    }, required: ["title", "company"] },
    run: async (a, c) => {
      const title = _mcpStr(a.title, "title", 200, true);
      const company = _mcpStr(a.company, "company", 200, true);
      const url = _mcpUrl(a.url);
      const location = _mcpStr(a.location, "location", 200, false);
      const notesIn = _mcpStr(a.notes, "notes", 2000, false);
      const status = _mcpStatus(a.status, "Saved");
      await _mcpWriteLimit(c.env, c.auth.email);
      const doc = await _mcpJobsForWrite(c.env, c.auth.email);
      const lc = (s) => String(s || "").trim().toLowerCase();
      const dup = doc.jobs.find(j => j && ((url && j.url === url) || (lc(j.title) === lc(title) && lc(j.company) === lc(company))));
      if (dup) return "Already in your tracker, nothing changed:\n" + _mcpJobLine(dup);
      // The tracker shows links inside notes today, so the link goes there too.
      const notes = url && !notesIn.includes(url) ? (notesIn ? notesIn + "\n" + url : url) : notesIn;
      const now = Date.now();
      const maxId = doc.jobs.reduce((m, j) => Math.max(m, Number(j && j.id) || 0), 0);
      const job = { id: Math.max(now, maxId + 1), addedAt: now, statusAt: now, title, company, location, status, notes };
      if (url) job.url = url;
      job.source = "mcp";
      doc.jobs.unshift(job);
      await _mcpWriteJobs(c.env, c.auth.email, doc);
      return "Saved to your tracker:\n" + _mcpJobLine(job) + `\n\nOpen your tracker: ${_MCP_TRACKER}`;
    },
  },
  {
    name: "update_job_status",
    description: "Change the status of a job in your own Applio tracker (Saved, Applied, Interviewing, Offer, Rejected). Returns the status before and after. Confirm the change with the user first. Needs a connector token with permission to save and update jobs.",
    scope: "tracker:write",
    annotations: { title: "Change a tracked job's status", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    inputSchema: { type: "object", properties: {
      job_id: { type: ["string", "number"], description: "The job's id from list_jobs or save_job" },
      status: { type: "string", enum: MCP_JOB_STATUSES, description: "The new status" },
    }, required: ["job_id", "status"] },
    run: async (a, c) => {
      const status = _mcpStatus(a.status);
      await _mcpWriteLimit(c.env, c.auth.email);
      const doc = await _mcpJobsForWrite(c.env, c.auth.email);
      const job = _mcpFindJob(doc, a.job_id);
      const before = job.status || "Saved";
      if (before === status) return `No change: ${job.title} at ${job.company} is already ${status}.`;
      job.status = status;
      job.statusAt = Date.now();
      await _mcpWriteJobs(c.env, c.auth.email, doc);
      return `Status changed for ${job.title} at ${job.company}: ${before} -> ${status}.`;
    },
  },
  {
    name: "add_job_note",
    description: "Add a dated note to a job in your own Applio tracker. Existing notes are kept; the new note is added at the end. Needs a connector token with permission to save and update jobs.",
    scope: "tracker:write",
    annotations: { title: "Add a note to a tracked job", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: { type: "object", properties: {
      job_id: { type: ["string", "number"], description: "The job's id from list_jobs or save_job" },
      note: { type: "string", description: "The note to add (max 1000 characters)" },
    }, required: ["job_id", "note"] },
    run: async (a, c) => {
      const note = _mcpStr(a.note, "note", 1000, true);
      await _mcpWriteLimit(c.env, c.auth.email);
      const doc = await _mcpJobsForWrite(c.env, c.auth.email);
      const job = _mcpFindJob(doc, a.job_id);
      const line = `[${new Date().toISOString().slice(0, 10)}] ${note}`;
      const prev = job.notes == null ? "" : String(job.notes);
      const next = prev ? prev + "\n" + line : line;
      if (next.length > MCP_NOTES_MAX) throw err(400, "This job's notes are full. Shorten them at " + _MCP_TRACKER + " first.");
      job.notes = next;
      await _mcpWriteJobs(c.env, c.auth.email, doc);
      return `Note added to ${job.title} at ${job.company}:\n${line}`;
    },
  },
];
const MCP_READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true };

async function handleMcp(req, env) {
  if (req.method === "OPTIONS") return new Response(null, { headers: MCP_CORS });
  if (req.method === "GET") {
    return mcpHttp({ name: "Applio", version: "1.0.0", transport: "streamable-http",
      note: "POST JSON-RPC 2.0 to this endpoint. Setup guide: " + _MCP_CONNECT });
  }
  if (req.method !== "POST") return mcpHttp(mcpErr(null, -32600, "Use POST for JSON-RPC."), 405);

  const ip = _clientIp(req) || "unknown";
  if (await checkRateLimit(env.RL_GLOBAL, ip)) {
    const r = mcpHttp(mcpErr(null, -32000, "Too many requests. Please wait a minute and try again."), 429);
    r.headers.set("Retry-After", String(RATE_LIMIT_PERIOD_S));
    return r;
  }

  const url = new URL(req.url);
  const qToken = url.searchParams.get("token");
  const authHeader = req.headers.get("Authorization") || (qToken ? "Bearer " + qToken : "");

  let msg;
  try { msg = await req.json(); } catch { return mcpHttp(mcpErr(null, -32700, "Parse error")); }

  const handleOne = async (m) => {
    const id = (m && m.id !== undefined) ? m.id : null;
    const method = m && m.method;
    if (method === "initialize") {
      const pv = (m.params && m.params.protocolVersion) || "2025-06-18";
      return mcpResult(id, {
        protocolVersion: pv,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "Applio", version: "1.0.0" },
        instructions: "Applio is a free AI resume toolkit for job seekers. Use search_jobs to find openings, ats_score to check a resume against a job (a heuristic estimate, not a guarantee), extract_job_keywords to tailor, and list_resume_templates to recommend a layout. Account tools (tailor_resume, generate_cover_letter, improve_bullets, interview_prep, career_coach) need an Applio token. Tracker tools (list_jobs, save_job, update_job_status, add_job_note) work only on the user's own tracker and only if they granted tracker access when making their connector token; confirm status changes with the user before calling update_job_status.",
      });
    }
    if (typeof method === "string" && method.startsWith("notifications/")) return null; // notifications get no response
    if (method === "ping") return mcpResult(id, {});
    if (method === "tools/list") {
      return mcpResult(id, { tools: MCP_TOOLS.map(t => ({ name: t.name, description: t.description, inputSchema: t.inputSchema,
        annotations: t.annotations || { ...MCP_READ_ONLY, openWorldHint: t.name === "search_jobs" } })) });
    }
    if (method === "tools/call") {
      const name = m.params && m.params.name;
      const rawArgs = m.params && m.params.arguments;
      const args = rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs) ? rawArgs : {};
      const tool = MCP_TOOLS.find(t => t.name === name);
      if (!tool) return mcpErr(id, -32602, "Unknown tool: " + name);
      const scope = tool.scope || (tool.needsAuth ? "ai" : null);
      if (scope && !authHeader) {
        return mcpResult(id, { content: [{ type: "text", text: scope === "ai"
          ? "This tool needs your Applio account. Add your Applio token to the connector (Authorization: Bearer <token>, or add ?token=<token> to the connector URL). Get your token and setup steps at " + _MCP_CONNECT + " ."
          : "This tool works on your own Applio job tracker. Make a connector URL with tracker access at " + _MCP_CONNECT + " and use it for this connector." }] });
      }
      let auth = null;
      if (scope) {
        auth = await _mcpAuth(authHeader, env);
        if (!auth || auth.error) {
          return mcpResult(id, { content: [{ type: "text", text: "Your Applio token is missing, invalid, expired, or was revoked. Make a new connector URL at " + _MCP_CONNECT + " ." }], isError: true });
        }
        if (!auth.scopes.includes(scope)) {
          const what = scope === "tracker:write" ? "save and update jobs in your tracker" : "view your tracker";
          return mcpResult(id, { content: [{ type: "text", text: "This connector was not given permission to " + what + ". To allow it, make a new connector URL at " + _MCP_CONNECT + " with that box ticked, and replace the URL in your connector settings." }], isError: true });
        }
      }
      try {
        const text = await tool.run(args, { env, authHeader, auth, ip });
        return mcpResult(id, { content: [{ type: "text", text: String(text) }] });
      } catch (e) {
        const msgText = (e && e.status === 401) ? "Your Applio token is missing or invalid. Re-copy it from " + _MCP_CONNECT + " ."
          : "Error running " + name + ": " + ((e && e.message) || String(e));
        return mcpResult(id, { content: [{ type: "text", text: msgText }], isError: true });
      }
    }
    return mcpErr(id, -32601, "Method not found: " + method);
  };

  if (Array.isArray(msg)) {
    if (msg.length > MCP_MAX_BATCH) return mcpHttp(mcpErr(null, -32600, `Batch too large: send at most ${MCP_MAX_BATCH} messages per request.`));
    const out = [];
    for (const m of msg) { const r = await handleOne(m); if (r) out.push(r); }
    return out.length ? mcpHttp(out) : new Response(null, { status: 202, headers: MCP_CORS });
  }
  const r = await handleOne(msg);
  if (!r) return new Response(null, { status: 202, headers: MCP_CORS }); // was a notification
  return mcpHttp(r);
}
