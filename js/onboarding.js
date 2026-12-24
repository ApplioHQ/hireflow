/* onboarding.js -- first-run flow for new users.
   Full-screen, immersive. Three screens: search stage, profile, import resume.
   Triggers ONLY on first-time signup via hf_onboard_new flag. */
(function () {
  'use strict';
  try {
    if (!localStorage.getItem('hf_token')) return;
    if (localStorage.getItem('hf_onboarded')) return;
    if (localStorage.getItem('hf_onboard_new') !== '1') return;
    localStorage.removeItem('hf_onboard_new');
  } catch (e) { return; }

  var API = (window.HIREFLOW_CONFIG && window.HIREFLOW_CONFIG.API_URL) || '';
  var TOKEN = null;
  try { TOKEN = localStorage.getItem('hf_token'); } catch (e) {}

  var TOTAL = 4;
  var step = 0;
  var data = {};
  var overlay, progFill, asciiFieldInstance;

  var STAGE_MAP = {
    'Actively applying': 'active',
    'Just exploring': 'exploring',
    'Interviewing': 'interviewing',
    'Negotiating an offer': 'negotiating'
  };
  var EXP_MAP = {
    '0-2': 'entry',
    '3-5': 'mid',
    '6-10': 'senior',
    '10+': 'expert'
  };

  var ICONS = {
    eye: '<path d="M10 12a2 2 0 1 0 4 0a2 2 0 0 0 -4 0"/><path d="M21 12c-2.4 4 -5.4 6 -9 6c-3.6 0 -6.6 -2 -9 -6c2.4 -4 5.4 -6 9 -6c3.6 0 6.6 2 9 6"/>',
    arrowUpRight: '<path d="M17 7l-10 10"/><path d="M8 7l9 0l0 9"/>',
    microphone: '<path d="M9 2m0 3a3 3 0 0 1 3 -3h0a3 3 0 0 1 3 3v5a3 3 0 0 1 -3 3h0a3 3 0 0 1 -3 -3z"/><path d="M5 10a7 7 0 0 0 14 0"/><path d="M8 21l8 0"/><path d="M12 17l0 4"/>',
    scale: '<path d="M7 20l10 0"/><path d="M6 6l6 -1l6 1"/><path d="M12 3l0 17"/><path d="M9 12l-3 -6l-3 6a3 3 0 0 0 6 0"/><path d="M21 12l-3 -6l-3 6a3 3 0 0 0 6 0"/>',
    upload: '<path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2 -2v-2"/><path d="M7 9l5 -5l5 5"/><path d="M12 4l0 12"/>',
    filePlus: '<path d="M14 3v4a1 1 0 0 0 1 1h4"/><path d="M17 21h-10a2 2 0 0 1 -2 -2v-14a2 2 0 0 1 2 -2h7l5 5v11a2 2 0 0 1 -2 2"/><path d="M12 11l0 6"/><path d="M9 14l6 0"/>',
    arrowRight: '<path d="M5 12l14 0"/><path d="M13 18l6 -6"/><path d="M13 6l6 6"/>'
  };

  function ico(name) {
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + ICONS[name] + '</svg>';
  }

  function injectCSS() {
    if (document.getElementById('onb-css')) return;
    var css = ''
      + '#onb-overlay{position:fixed;inset:0;z-index:99999;background:#0a0a12;color:#e6e9f5;overflow:hidden;display:flex;flex-direction:column;font-family:var(--font-display,Sora),-apple-system,BlinkMacSystemFont,sans-serif;}'
      + '.onb-bg{position:absolute;inset:0;overflow:hidden;pointer-events:none;}'
      + '.onb-ascii-canvas{position:absolute;inset:0;width:100%;height:100%;display:block;}'
      + '.onb-topbar{position:relative;z-index:3;display:flex;align-items:center;justify-content:space-between;padding:20px 28px 0;flex-shrink:0;}'
      + '.onb-wordmark{font-size:15px;font-weight:500;color:rgba(255,255,255,.7);letter-spacing:-.01em;}'
      + '.onb-counter{font-size:12px;color:rgba(255,255,255,.3);font-variant-numeric:tabular-nums;}'
      + '.onb-prog{position:relative;z-index:3;height:2px;background:rgba(255,255,255,.04);flex-shrink:0;margin:16px 28px 0;border-radius:1px;}'
      + '.onb-prog-fill{height:100%;background:#6d4dfc;transition:width .5s cubic-bezier(.22,1,.36,1);border-radius:1px;}'
      + '.onb-body{display:flex;flex:1;position:relative;z-index:2;overflow:hidden;}'
      + '.onb-left{flex:1;display:flex;flex-direction:column;justify-content:center;overflow:hidden;position:relative;}'
      + '.onb-screen{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;padding:48px;opacity:0;pointer-events:none;transform:translateY(12px);transition:opacity .35s cubic-bezier(.22,1,.36,1),transform .35s cubic-bezier(.22,1,.36,1);overflow-y:auto;}'
      + '.onb-screen.on{opacity:1;pointer-events:auto;transform:none;}'
      + '.onb-inner{width:100%;max-width:460px;}'
      + '.onb-label{font-size:12px;font-weight:500;text-transform:uppercase;letter-spacing:.06em;color:rgba(196,181,253,.7);margin-bottom:10px;}'
      + '.onb-h{font-size:clamp(24px,3vw,30px);font-weight:500;letter-spacing:-.02em;line-height:1.3;margin:0 0 8px;}'
      + '.onb-sub{font-size:15px;color:rgba(255,255,255,.4);line-height:1.55;margin:0 0 28px;font-weight:400;}'
      + '.onb-cards{display:flex;flex-direction:column;gap:8px;margin-bottom:24px;}'
      + '.onb-card{background:rgba(255,255,255,.03);border:1px solid rgba(255,255,255,.08);border-radius:10px;padding:15px 18px;cursor:pointer;transition:border-color .15s,background .15s;display:flex;align-items:center;gap:14px;}'
      + '.onb-card:hover{border-color:rgba(255,255,255,.18);background:rgba(255,255,255,.06);}'
      + '.onb-card.sel{border-color:rgba(109,77,252,.4);background:rgba(109,77,252,.08);}'
      + '.onb-card-ico{width:36px;height:36px;border-radius:8px;background:rgba(255,255,255,.05);display:flex;align-items:center;justify-content:center;flex-shrink:0;color:rgba(255,255,255,.4);}'
      + '.onb-card.sel .onb-card-ico{background:rgba(109,77,252,.15);color:rgba(196,181,253,.8);}'
      + '.onb-card-ico svg{width:18px;height:18px;}'
      + '.onb-card-t{font-size:15px;font-weight:400;color:rgba(255,255,255,.7);}'
      + '.onb-card.sel .onb-card-t{color:#fff;font-weight:500;}'
      + '.onb-inp{width:100%;box-sizing:border-box;background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.08);border-radius:8px;padding:13px 16px;color:#e6e9f5;font-size:15px;font-family:inherit;outline:none;transition:border-color .15s;margin-bottom:14px;}'
      + '.onb-inp:focus{border-color:rgba(109,77,252,.5);}'
      + '.onb-inp::placeholder{color:rgba(255,255,255,.25);}'
      + '.onb-btn{display:inline-flex;align-items:center;gap:8px;background:#6d4dfc;color:#fff;border:none;border-radius:8px;padding:11px 36px;font-size:15px;font-weight:500;font-family:inherit;cursor:pointer;transition:background .15s;letter-spacing:-.01em;}'
      + '.onb-btn:hover{background:#5a3de8;}'
      + '.onb-btn:disabled{opacity:.3;cursor:default;}'
      + '.onb-btn:not(:disabled):active{transform:scale(.98);}'
      + '.onb-skip{background:none;border:none;color:rgba(255,255,255,.3);font-size:14px;font-weight:400;cursor:pointer;padding:8px 12px;font-family:inherit;transition:color .15s;}'
      + '.onb-skip:hover{color:rgba(255,255,255,.6);}'
      + '.onb-ta{width:100%;box-sizing:border-box;height:160px;max-height:200px;overflow-y:auto;padding:14px 16px;background:rgba(255,255,255,.03);border:1px solid rgba(255,255,255,.08);border-radius:10px;color:#e6e9f5;font-size:14px;line-height:1.55;font-family:inherit;resize:none;outline:none;transition:border-color .15s;margin-bottom:14px;}'
      + '.onb-ta:focus{border-color:rgba(109,77,252,.5);}'
      + '.onb-ta::placeholder{color:rgba(255,255,255,.25);}'
      + '.onb-nav{display:flex;align-items:center;gap:14px;margin-top:4px;}'
      + '.onb-exp{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-bottom:18px;}'
      + '.onb-ec{background:rgba(255,255,255,.03);border:1px solid rgba(255,255,255,.08);border-radius:10px;padding:14px 10px;cursor:pointer;text-align:center;transition:border-color .15s,background .15s;}'
      + '.onb-ec:hover{border-color:rgba(255,255,255,.18);background:rgba(255,255,255,.06);}'
      + '.onb-ec.sel{border-color:rgba(109,77,252,.4);background:rgba(109,77,252,.08);}'
      + '.onb-ec-n{font-size:18px;font-weight:500;color:rgba(255,255,255,.5);}'
      + '.onb-ec.sel .onb-ec-n{color:rgba(196,181,253,.8);}'
      + '.onb-ec-l{font-size:11px;color:rgba(255,255,255,.3);margin-top:3px;}'
      + '.onb-import{display:grid;grid-template-columns:1fr 1fr;gap:14px;margin-bottom:20px;}'
      + '.onb-ic{background:rgba(255,255,255,.03);border:1px solid rgba(255,255,255,.08);border-radius:10px;padding:24px 16px;cursor:pointer;text-align:center;transition:border-color .15s,background .15s;}'
      + '.onb-ic:hover{border-color:rgba(255,255,255,.18);}'
      + '.onb-ic.pri{border-color:rgba(255,255,255,.12);}'
      + '.onb-ic.sel{border-color:rgba(109,77,252,.4);background:rgba(109,77,252,.08);}'
      + '.onb-ic-ico{color:rgba(255,255,255,.4);margin-bottom:8px;}'
      + '.onb-ic-ico svg{width:28px;height:28px;}'
      + '.onb-ic-t{font-size:15px;font-weight:500;margin-bottom:4px;}'
      + '.onb-ic-d{font-size:12px;color:rgba(255,255,255,.3);}'
      + '.onb-tpl-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin-bottom:16px;}'
      + '.onb-tpl-card{background:rgba(255,255,255,.03);border:1px solid rgba(255,255,255,.08);border-radius:8px;padding:8px;cursor:pointer;text-align:center;transition:border-color .15s,background .15s;}'
      + '.onb-tpl-card:hover{border-color:rgba(255,255,255,.18);background:rgba(255,255,255,.06);}'
      + '.onb-tpl-card.sel{border-color:rgba(109,77,252,.4);background:rgba(109,77,252,.08);}'
      + '.onb-tpl-thumb{aspect-ratio:8.5/11;overflow:hidden;border-radius:5px;background:rgba(255,255,255,.03);margin-bottom:6px;}'
      + '.onb-tpl-thumb svg{width:100%;height:100%;}'
      + '.onb-tpl-name{font-size:11px;font-weight:400;color:rgba(255,255,255,.35);}'
      + '.onb-tpl-card.sel .onb-tpl-name{color:rgba(196,181,253,.7);}'
      + '.onb-import-toggle{margin-top:16px;}'
      + '.onb-import-sum{cursor:pointer;color:rgba(255,255,255,.35);font-size:13px;font-weight:400;list-style:none;}'
      + '.onb-import-sum::-webkit-details-marker{display:none;}'
      + '.onb-import-sum::before{content:"+ ";color:rgba(196,181,253,.5);}'
      + 'details[open] .onb-import-sum::before{content:"- ";}'
      + '@media(prefers-reduced-motion:reduce){.onb-screen{transition:opacity .15s;transform:none!important;}}'
      + '@media(max-width:768px){.onb-screen{padding:32px 20px;}.onb-cards{gap:8px;}.onb-exp{grid-template-columns:1fr 1fr;}.onb-tpl-grid{grid-template-columns:repeat(2,1fr);}}';
    var st = document.createElement('style'); st.id = 'onb-css'; st.textContent = css;
    document.head.appendChild(st);
  }

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; }); }

  function goTo(n) {
    var prev = overlay.querySelector('.onb-screen.on');
    if (prev) prev.classList.remove('on');
    step = n;
    var next = overlay.querySelector('[data-s="' + n + '"]');
    if (next) next.classList.add('on');
    if (progFill) progFill.style.width = ((n + 1) / TOTAL * 100) + '%';
    var counter = overlay.querySelector('.onb-counter');
    if (counter) counter.textContent = (n + 1) + ' / ' + TOTAL;
  }

  // Screen 0: Job search stage
  function s0() {
    var cards = [
      ['eye', 'Just exploring'],
      ['arrowUpRight', 'Actively applying'],
      ['microphone', 'Interviewing'],
      ['scale', 'Negotiating an offer']
    ];
    return '<div class="onb-inner">'
      + '<h2 class="onb-h">Where are you in your search?</h2>'
      + '<p class="onb-sub">We will shape everything around this</p>'
      + '<div class="onb-cards">' + cards.map(function (c) {
        var sel = data.stage === c[1] ? ' sel' : '';
        return '<div class="onb-card' + sel + '" data-pick="stage" data-val="' + esc(c[1]) + '">'
          + '<div class="onb-card-ico">' + ico(c[0]) + '</div>'
          + '<div class="onb-card-t">' + esc(c[1]) + '</div></div>';
      }).join('') + '</div>'
      + '<div class="onb-nav"><button class="onb-btn" data-go="1"' + (data.stage ? '' : ' disabled') + '>Continue</button><button class="onb-skip" data-go="1">Skip</button></div>'
      + '</div>';
  }

  // Screen 1: Target role + experience + location (combined, all optional)
  function s1() {
    var levels = [['0-2', 'Entry'], ['3-5', 'Mid'], ['6-10', 'Senior'], ['10+', 'Expert']];
    return '<div class="onb-inner">'
      + '<h2 class="onb-h">Tell us about you</h2>'
      + '<p class="onb-sub">All optional. Personalizes salary data, templates, and suggestions.</p>'
      + '<input class="onb-inp" id="onb-role" placeholder="Target role, e.g. Senior Product Manager" value="' + esc(data.targetRole || '') + '">'
      + '<div class="onb-exp">' + levels.map(function (l) {
        var sel = data.exp === l[0] ? ' sel' : '';
        return '<div class="onb-ec' + sel + '" data-pick="exp" data-val="' + l[0] + '"><div class="onb-ec-n">' + l[0] + '</div><div class="onb-ec-l">' + l[1] + '</div></div>';
      }).join('') + '</div>'
      + '<input class="onb-inp" id="onb-location" placeholder="Location, e.g. San Francisco, CA" value="' + esc(data.location || '') + '">'
      + '<div class="onb-nav"><button class="onb-btn" data-go="2">Continue</button><button class="onb-skip" data-go="2">Skip</button></div>'
      + '</div>';
  }

  // Screen 2: Try the AI -- paste a JD and see what Applio can do (value-first)
  function s2() {
    return '<div class="onb-inner">'
      + '<h2 class="onb-h">Paste a job description</h2>'
      + '<p class="onb-sub">We will tailor your resume, score it, and draft a cover letter -- all from this.</p>'
      + '<textarea class="onb-ta" id="onb-jd-ta" rows="5" placeholder="Paste a job posting here..."></textarea>'
      + '<div class="onb-nav">'
      +   '<button class="onb-btn" data-go="3" id="onb-jd-go">Continue</button>'
      +   '<button class="onb-skip" data-go="3">Skip</button>'
      + '</div>'
      + '</div>';
  }

  // Screen 3: Pick a template + optional import
  var FEATURED_TPLS = ['modern','harvard','executive','minimal','cascade','elegant','professional','classic'];
  function s3() {
    var defs = (typeof TEMPLATE_DEFS !== 'undefined') ? TEMPLATE_DEFS : [];
    var thumbs = (typeof TEMPLATE_THUMBS !== 'undefined') ? TEMPLATE_THUMBS : {};
    var featured = [];
    FEATURED_TPLS.forEach(function (id) {
      var t = defs.find(function (d) { return d.id === id; });
      if (t) featured.push(t);
    });
    if (!featured.length) featured = defs.slice(0, 8);
    var grid = featured.map(function (t) {
      var sel = data.template === t.id ? ' sel' : '';
      return '<div class="onb-tpl-card' + sel + '" data-pick="template" data-val="' + esc(t.id) + '">'
        + '<div class="onb-tpl-thumb">' + (thumbs[t.id] || '') + '</div>'
        + '<div class="onb-tpl-name">' + esc(t.name) + '</div>'
        + '</div>';
    }).join('');
    return '<div class="onb-inner">'
      + '<h2 class="onb-h">Pick a starting template</h2>'
      + '<p class="onb-sub">All 31 are free. Switch anytime.</p>'
      + '<div class="onb-tpl-grid">' + grid + '</div>'
      + '<details class="onb-import-toggle">'
      +   '<summary class="onb-import-sum">Have an existing resume? Import it</summary>'
      +   '<div style="margin-top:12px;">'
      +     '<textarea class="onb-ta" id="onb-import-ta" rows="4" placeholder="Paste your resume text here..."></textarea>'
      +     '<button class="onb-btn" id="onb-analyze-btn" data-analyze style="font-size:13px;padding:10px 20px;">Analyze with AI</button>'
      +   '</div>'
      + '</details>'
      + '<div class="onb-nav">'
      +   '<button class="onb-btn" data-finish' + (data.template ? '' : ' disabled') + '>Start building <span style="margin-left:4px">&rarr;</span></button>'
      +   '<button class="onb-skip" data-skip>Skip, use default</button>'
      + '</div>'
      + '</div>';
  }

  function captureInputs() {
    var r = document.getElementById('onb-role');
    if (r && r.value.trim()) data.targetRole = r.value.trim();
    var loc = document.getElementById('onb-location');
    if (loc && loc.value.trim()) data.location = loc.value.trim();
    var jd = document.getElementById('onb-jd-ta');
    if (jd && jd.value.trim()) {
      data.jdText = jd.value.trim();
      try { localStorage.setItem('hf_pending_jd', data.jdText); } catch (e) {}
    }
  }

  function saveToProfile() {
    var profile;
    try { profile = JSON.parse(localStorage.getItem('hf_profile') || '{}'); } catch (e) { profile = {}; }
    if (data.stage && STAGE_MAP[data.stage]) profile.searchStatus = STAGE_MAP[data.stage];
    if (data.targetRole) profile.targetRole = data.targetRole;
    if (data.exp && EXP_MAP[data.exp]) profile.seniority = EXP_MAP[data.exp];
    if (data.location) profile.location = data.location;
    profile.updatedAt = Date.now();
    try { localStorage.setItem('hf_profile', JSON.stringify(profile)); } catch (e) {}
    if (typeof window.pushProfile === 'function') {
      try { window.pushProfile(); } catch (e) {}
    }
  }

  function sendAnswers() {
    var answers = {
      stage: data.stage || '',
      targetRole: data.targetRole || '',
      seniority: (data.exp && EXP_MAP[data.exp]) || '',
      location: data.location || '',
      importChoice: data.importChoice || '',
      template: data.template || ''
    };
    try { localStorage.setItem('hf_onboarding_answers', JSON.stringify(answers)); } catch (e) {}
    if (API && TOKEN) {
      fetch(API + '/onboarding-answers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + TOKEN },
        body: JSON.stringify({ answers: answers })
      }).catch(function () {});
    }
  }

  function finish() {
    captureInputs();
    saveToProfile();
    sendAnswers();
    try { localStorage.setItem('hf_onboarded', '1'); } catch (e) {}
    if (API && TOKEN) {
      fetch(API + '/track', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + TOKEN },
        body: JSON.stringify({ name: 'onboarding_complete' })
      }).catch(function () {});
    }
    if (asciiFieldInstance) { try { asciiFieldInstance.destroy(); } catch (e) {} asciiFieldInstance = null; }
    if (overlay) { overlay.style.transition = 'opacity .2s'; overlay.style.opacity = '0'; setTimeout(function () { if (overlay) overlay.remove(); }, 210); }
    document.documentElement.style.overflow = '';
    if (data.template) {
      try {
        var r = JSON.parse(localStorage.getItem('hf_resume') || 'null') || {};
        r.template = data.template;
        localStorage.setItem('hf_resume', JSON.stringify(r));
      } catch (e) {}
    }
    if (data.jdText) {
      location.href = 'autopilot';
      return;
    }
    if (typeof goSection === 'function') { try { goSection('personal'); } catch (e) {} }
    setTimeout(function () {
      var inp = document.querySelector('[data-bind="personal.fullName"]');
      if (inp && !inp.value) inp.focus();
    }, 500);
    if (typeof window.startAppWalkthrough === 'function') window.startAppWalkthrough();
  }

  function onClick(e) {
    var t = e.target.closest ? e.target.closest('[data-go],[data-pick],[data-analyze],[data-finish],[data-skip]') : null;
    if (!t) return;

    if (t.hasAttribute('data-skip')) {
      finish();
      return;
    }

    if (t.hasAttribute('data-pick')) {
      var key = t.getAttribute('data-pick');
      var val = t.getAttribute('data-val');
      data[key] = val;
      var parent = t.parentNode;
      if (parent) {
        parent.querySelectorAll('[data-pick="' + key + '"]').forEach(function (c) {
          c.classList.toggle('sel', c === t);
        });
      }
      var screen = t.closest('.onb-screen');
      if (screen) {
        var btn = screen.querySelector('.onb-btn[data-go],.onb-btn[data-finish]');
        if (btn) btn.disabled = false;
      }
      if (key === 'importChoice') {
        var area = document.getElementById('onb-import-area');
        var b2 = document.getElementById('onb-b2');
        if (val === 'import') {
          if (area) area.style.display = '';
          if (b2) b2.style.display = 'none';
          var ta = document.getElementById('onb-import-ta');
          if (ta) setTimeout(function () { ta.focus(); }, 100);
        } else {
          if (area) area.style.display = 'none';
          if (b2) { b2.style.display = ''; b2.disabled = false; }
        }
      }
      return;
    }

    if (t.hasAttribute('data-analyze')) {
      var ta = document.getElementById('onb-import-ta');
      var text = ta ? ta.value : '';
      if (!text.trim()) {
        if (typeof toast === 'function') toast('Paste your resume text first', { type: 'warn' });
        return;
      }
      t.disabled = true; t.textContent = 'Analyzing...';
      Promise.resolve(typeof importResume === 'function' ? importResume(text) : false).then(function (ok) {
        if (ok) {
          finish();
        } else {
          t.disabled = false; t.textContent = 'Analyze with AI';
        }
      });
      return;
    }

    if (t.hasAttribute('data-go')) {
      if (t.disabled) return;
      captureInputs();
      var target = +t.getAttribute('data-go');
      goTo(target);
      return;
    }

    if (t.hasAttribute('data-finish')) {
      if (t.disabled) return;
      finish();
      return;
    }
  }

  function onInput(e) {
    var el = e.target;
    if (el.id === 'onb-role') {
      data.targetRole = el.value.trim();
    }
  }

  function start() {
    injectCSS();
    overlay = document.createElement('div');
    overlay.id = 'onb-overlay';
    overlay.innerHTML = ''
      + '<div class="onb-bg"><canvas class="onb-ascii-canvas" id="onb-ascii-canvas" aria-hidden="true"></canvas></div>'
      + '<div class="onb-topbar"><span class="onb-wordmark">applio</span><span class="onb-counter">1 / 4</span></div>'
      + '<div class="onb-prog"><div class="onb-prog-fill" id="onb-prog-fill" style="width:25%"></div></div>'
      + '<div class="onb-body">'
      +   '<div class="onb-left">'
      +     '<div class="onb-screen on" data-s="0">' + s0() + '</div>'
      +     '<div class="onb-screen" data-s="1">' + s1() + '</div>'
      +     '<div class="onb-screen" data-s="2">' + s2() + '</div>'
      +     '<div class="onb-screen" data-s="3">' + s3() + '</div>'
      +   '</div>'
      + '</div>';
    document.body.appendChild(overlay);
    document.documentElement.style.overflow = 'hidden';

    progFill = document.getElementById('onb-prog-fill');

    if (typeof window.AsciiField === 'function') {
      var canvas = document.getElementById('onb-ascii-canvas');
      asciiFieldInstance = window.AsciiField(canvas, {
        colors: ['#6d4dfc', '#8370ff', '#c4b5fd'],
        characters: ' .:-+x*#%@',
        cell: 10,
        wander: true,
        sweep: true
      });
    }

    overlay.addEventListener('click', onClick);
    overlay.addEventListener('input', onInput);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
