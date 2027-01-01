// Auth flow, talks to the Cloudflare Worker.
const API = window.HIREFLOW_CONFIG.API_URL;

// Account-scoped data lives in global localStorage keys (resume/jobs/AI cache).
// When a DIFFERENT account signs in, wipe the previous account's local copy so it
// never leaks into the new session (the editor then re-hydrates from that
// account's own cloud copy). Same-account re-login keeps the local working copy.
function _switchAccountIfNeeded(newEmail) {
  const prev = (localStorage.getItem('hf_email') || '').toLowerCase();
  const next = (newEmail || '').toLowerCase();
  if (prev !== next) {
    ['hf_resume', 'hf_jobs', 'hf_jobs_ts', 'hf_profile', 'hf_ai_results', 'hf_welcome'].forEach(k => localStorage.removeItem(k));
  }
}

var AUTH_TITLES = { signin: 'Sign in', signup: 'Sign up', reset: 'Reset password', 'reset-confirm': 'Choose a new password' };
function authViewFromUrl() {
  var m = new URLSearchParams(location.search).get('mode');
  return AUTH_TITLES[m] ? m : 'signin';
}
// opts.focus moves focus to the view's heading (after a user switch); opts.push records it in history.
function showView(v, opts) {
  opts = opts || {};
  if (!AUTH_TITLES[v]) v = 'signin';
  ['signin', 'signup', 'reset', 'reset-confirm'].forEach(function (id) {
    var el = document.getElementById('view-' + id);
    if (el) el.style.display = id === v ? '' : 'none';
  });
  document.title = AUTH_TITLES[v] + ' | Applio';
  if (opts.push) {
    var url = new URL(location.href);
    if (v === 'signin') url.searchParams.delete('mode'); else url.searchParams.set('mode', v);
    if (url.href !== location.href) history.pushState(null, '', url.pathname + url.search + url.hash);
  }
  if (opts.focus) {
    var h = document.querySelector('#view-' + v + ' h1');
    if (h) h.focus({ preventScroll: false });
  }
}
// In-page switch for plain clicks; modified clicks (new tab/window) keep the real link.
function authNav(e, v) {
  if (e && (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button > 0)) return true;
  if (e) e.preventDefault();
  showView(v, { push: true, focus: true });
  return false;
}

function setMsg(formId, type, text) {
  const el = document.getElementById('msg-' + formId);
  el.className = 'auth-msg ' + type;
  el.textContent = text;
}

async function apiPost(path, body) {
  let r;
  try {
    r = await fetch(API + path, {
      method: 'POST',
      headers: {'Content-Type':'application/json'},
      body: JSON.stringify(body)
    });
  } catch (e) {
    throw new Error('Could not reach the server. Check your internet connection and try again.');
  }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || 'Something went wrong. Please try again.');
  return data;
}

// Where to land after auth. Resumes whatever a guest was trying to do before we
// asked them to sign up (e.g. clicked Export) so signing up completes the action
// instead of dumping them on a blank editor.
function _afterAuthDest(role, fallback) {
  if (role === 'admin' || role === 'super') return 'admin';
  let after = '';
  try { after = localStorage.getItem('hf_after_signup') || ''; localStorage.removeItem('hf_after_signup'); } catch (e) {}
  if (after === 'export' || after === 'cover-letter') return after;
  if (localStorage.getItem('hf_pending_import')) return 'editor';
  return fallback;
}

document.getElementById('form-signin').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  try {
    setMsg('signin','success','Signing in…');
    const data = await apiPost('/auth/login', {
      email: f.get('email'),
      password: f.get('password')
    });
    _switchAccountIfNeeded(data.email);
    localStorage.setItem('hf_token', data.token);
    localStorage.setItem('hf_email', data.email);
    // Returning user: never run the first-run onboarding flow again. Mark it done so a
    // fresh browser / cleared storage doesn't re-trigger it (onboarding is signup-only).
    try { localStorage.setItem('hf_onboarded', '1'); localStorage.removeItem('hf_onboard_new'); } catch (e) {}
    // Admin / super-admin → admin console; regular users → the Career Home dashboard.
    // A pending import (from the ATS checker funnel) must land in the editor, which
    // is where that import gets consumed.
    location.href = _afterAuthDest(data.role, 'dashboard');
  } catch (err) {
    setMsg('signin','error', err.message);
  }
});

// Password reset: request
var resetForm = document.getElementById('form-reset');
if (resetForm) resetForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  var f = new FormData(e.target);
  try {
    setMsg('reset', 'success', 'Sending reset link...');
    await apiPost('/auth/reset-request', { email: f.get('email') });
    setMsg('reset', 'success', 'If that email exists, we sent a reset link. Check your inbox (and spam folder).');
    e.target.querySelector('button').textContent = 'Link sent';
    e.target.querySelector('button').disabled = true;
  } catch (err) {
    setMsg('reset', 'error', err.message);
  }
});

// Password reset: confirm new password
var resetConfirmForm = document.getElementById('form-reset-confirm');
if (resetConfirmForm) resetConfirmForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  var f = new FormData(e.target);
  var params = new URLSearchParams(location.search);
  try {
    setMsg('reset-confirm', 'success', 'Resetting password...');
    var data = await apiPost('/auth/reset-confirm', {
      email: params.get('email'),
      token: params.get('token'),
      password: f.get('password')
    });
    localStorage.setItem('hf_token', data.token);
    localStorage.setItem('hf_email', data.email);
    setMsg('reset-confirm', 'success', 'Password updated! Redirecting...');
    setTimeout(function () { location.href = 'editor'; }, 1000);
  } catch (err) {
    setMsg('reset-confirm', 'error', err.message);
  }
});

document.getElementById('form-signup').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  // Quick format check for instant feedback; the server does the authoritative
  // validation (disposable domains, MX lookup), this just saves a round-trip on typos.
  const emailVal = String(f.get('email') || '').trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(emailVal)) {
    setMsg('signup','error','Please enter a valid email address.');
    return;
  }
  try {
    setMsg('signup','success','Creating account…');
    const refCode = localStorage.getItem('hf_ref') || undefined;
    let signupFt; try { signupFt = JSON.parse(localStorage.getItem('hf_attr') || 'null'); } catch (e) {}
    const data = await apiPost('/auth/signup', {
      email: f.get('email'),
      password: f.get('password'),
      category: f.get('category') || undefined,   // only if a form ever asks again
      referralCode: refCode,
      firstTouch: signupFt || undefined,
      consent: (function () {
        const all = f.get('consent_all') === 'on';
        return { marketing: all, research: all, testimonial_contact: all };
      })()
    });
    localStorage.removeItem('hf_ref');
    _switchAccountIfNeeded(data.email);
    localStorage.setItem('hf_token', data.token);
    localStorage.setItem('hf_email', data.email);
    localStorage.setItem('hf_welcome', '1'); // first-time welcome screen
    // Fresh account → run the first-run onboarding flow exactly once (consumed by
    // js/onboarding.js on the editor). Only set on genuine account creation.
    if (data.isNew) { try { localStorage.setItem('hf_onboard_new', '1'); localStorage.removeItem('hf_onboarded'); } catch (e) {} }
    // Send attribution: first-touch data (captured silently) + self-reported source
    const source = f.get('source');
    let attrPayload = { source: source || undefined };
    try {
      const ft = JSON.parse(localStorage.getItem('hf_attr') || 'null');
      if (ft) attrPayload.firstTouch = ft;
    } catch (e) {}
    if (source || attrPayload.firstTouch) {
      apiPost('/attribution', attrPayload).catch(() => {});
    }
    if (!source) {
      localStorage.setItem('hf_ask_attribution', '1');
    }
    location.href = _afterAuthDest(data.role, 'editor');
  } catch (err) {
    setMsg('signup','error', err.message);
  }
});
