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

  var TOTAL = 3;
  var step = 0;
  var data = {};
  var overlay, progFill;

  var STAGE_MAP = {
    'Actively applying': 'active',
    'Starting to look': 'casual',
    'Preparing for later': 'passive',
    'Just exploring': 'exploring'
  };
  var EXP_MAP = {
    '0-2': 'entry',
    '3-5': 'mid',
    '6-10': 'senior',
    '10+': 'expert'
  };

  var ICONS = {
    rocket: '<path d="M4 13a8 8 0 0 1 7 7a6 6 0 0 0 3 -5a9 9 0 0 0 6 -8a3 3 0 0 0 -3 -3a9 9 0 0 0 -8 6a6 6 0 0 0 -5 3"/><path d="M7 14a6 6 0 0 0 -3 6a6 6 0 0 0 6 -3"/><path d="M14 9a1 1 0 1 0 2 0a1 1 0 1 0 -2 0"/>',
    send: '<path d="M10 14l11 -11"/><path d="M21 3l-6.5 18a.55 .55 0 0 1 -1 0l-3.5 -7l-7 -3.5a.55 .55 0 0 1 0 -1l18 -6.5"/>',
    eye: '<path d="M10 12a2 2 0 1 0 4 0a2 2 0 0 0 -4 0"/><path d="M21 12c-2.4 4 -5.4 6 -9 6c-3.6 0 -6.6 -2 -9 -6c2.4 -4 5.4 -6 9 -6c3.6 0 6.6 2 9 6"/>',
    calendar: '<path d="M4 7a2 2 0 0 1 2 -2h12a2 2 0 0 1 2 2v12a2 2 0 0 1 -2 2h-12a2 2 0 0 1 -2 -2v-12"/><path d="M16 3v4"/><path d="M8 3v4"/><path d="M4 11h16"/>',
    compass: '<path d="M8 16l2 -6l6 -2l-2 6l-6 2"/><path d="M3 12a9 9 0 1 0 18 0a9 9 0 1 0 -18 0"/>',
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
      + '#onb-overlay{position:fixed;inset:0;z-index:99999;background:#07091a;color:#e6e9f5;overflow:hidden;display:flex;flex-direction:column;font-family:var(--font-display,Sora),-apple-system,BlinkMacSystemFont,sans-serif;}'
      + '.onb-bg{position:absolute;inset:0;overflow:hidden;pointer-events:none;}'
      + '.onb-orb{position:absolute;border-radius:50%;mix-blend-mode:screen;filter:blur(80px);opacity:.3;}'
      + '.onb-o1{width:340px;height:340px;background:radial-gradient(circle,#6d4dfc,transparent 70%);top:-80px;left:-60px;animation:onbD1 19s ease-in-out infinite;}'
      + '.onb-o2{width:280px;height:280px;background:radial-gradient(circle,#8370ff,transparent 70%);bottom:-40px;right:-40px;animation:onbD2 23s ease-in-out infinite;}'
      + '.onb-o3{width:200px;height:200px;background:radial-gradient(circle,#5a3ce8,transparent 70%);top:40%;left:50%;animation:onbD3 27s ease-in-out infinite;}'
      + '@keyframes onbD1{0%,100%{transform:translate(0,0) scale(1)}50%{transform:translate(30px,20px) scale(1.1)}}'
      + '@keyframes onbD2{0%,100%{transform:translate(0,0) scale(1)}50%{transform:translate(-20px,-30px) scale(1.15)}}'
      + '@keyframes onbD3{0%,100%{transform:translate(0,0) scale(.9)}50%{transform:translate(-40px,20px) scale(1.05)}}'
      + '.onb-dots-pat{position:absolute;inset:0;background-image:radial-gradient(rgba(255,255,255,.06) 1px,transparent 1px);background-size:24px 24px;mask-image:radial-gradient(ellipse at 50% 40%,black 10%,transparent 65%);opacity:.5;}'
      + '.onb-prog{position:relative;z-index:3;height:4px;background:rgba(255,255,255,.05);flex-shrink:0;}'
      + '.onb-prog-fill{height:100%;background:linear-gradient(90deg,#5a3ce8,#8370ff);transition:width .5s cubic-bezier(.22,1,.36,1);border-radius:0 2px 2px 0;}'
      + '.onb-step-label{text-align:center;padding:16px 0 0;font-size:13px;font-weight:600;color:#9a9aa2;position:relative;z-index:3;}'
      + '.onb-body{display:flex;flex:1;position:relative;z-index:2;overflow:hidden;}'
      + '.onb-left{flex:1;display:flex;flex-direction:column;justify-content:center;overflow:hidden;position:relative;}'
      + '.onb-screen{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;padding:48px;opacity:0;pointer-events:none;transform:translateY(16px);transition:opacity .4s cubic-bezier(.22,1,.36,1),transform .4s cubic-bezier(.22,1,.36,1);overflow-y:auto;}'
      + '.onb-screen.on{opacity:1;pointer-events:auto;transform:none;}'
      + '.onb-inner{width:100%;max-width:520px;}'
      + '.onb-label{font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:.08em;color:#8a73f8;margin-bottom:10px;}'
      + '.onb-h{font-size:clamp(24px,3vw,32px);font-weight:700;letter-spacing:-.02em;line-height:1.3;margin:0 0 8px;}'
      + '.onb-sub{font-size:15px;color:#9a9aa2;line-height:1.55;margin:0 0 28px;}'
      + '.onb-cards{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:24px;}'
      + '.onb-card{background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.08);border-radius:14px;padding:18px 16px;cursor:pointer;transition:all .2s cubic-bezier(.4,0,.2,1);}'
      + '.onb-card:hover{border-color:rgba(109,77,252,.4);background:rgba(109,77,252,.06);}'
      + '.onb-card.sel{border-color:#6d4dfc;background:rgba(109,77,252,.12);transform:scale(1.015);box-shadow:0 0 20px rgba(109,77,252,.15);}'
      + '.onb-card-ico{color:#8a73f8;margin-bottom:8px;}'
      + '.onb-card-ico svg{width:24px;height:24px;}'
      + '.onb-card-t{font-size:15px;font-weight:600;}'
      + '.onb-card-d{font-size:12px;color:#9a9aa2;margin-top:4px;}'
      + '.onb-inp{width:100%;box-sizing:border-box;background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.1);border-radius:10px;padding:13px 16px;color:#e6e9f5;font-size:15px;font-family:inherit;outline:none;transition:border-color .2s,box-shadow .2s;margin-bottom:14px;}'
      + '.onb-inp:focus{border-color:#6d4dfc;box-shadow:0 0 0 3px rgba(109,77,252,.2);}'
      + '.onb-inp::placeholder{color:#555;}'
      + '.onb-btn{display:inline-flex;align-items:center;gap:8px;background:#6d4dfc;color:#fff;border:none;border-radius:12px;padding:14px 32px;font-size:15px;font-weight:700;font-family:inherit;cursor:pointer;transition:all .2s;}'
      + '.onb-btn:hover{background:#8370ff;transform:translateY(-1px);box-shadow:0 8px 24px rgba(109,77,252,.3);}'
      + '.onb-btn:disabled{opacity:.35;cursor:default;transform:none;box-shadow:none;}'
      + '.onb-btn:not(:disabled):active{transform:scale(.98);}'
      + '.onb-skip{background:none;border:none;color:#9a9aa2;font-size:13px;font-weight:600;cursor:pointer;padding:8px 0;font-family:inherit;}'
      + '.onb-skip:hover{color:#e6e9f5;}'
      + '.onb-nav{display:flex;align-items:center;gap:14px;margin-top:4px;}'
      + '.onb-exp{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin-bottom:18px;}'
      + '.onb-ec{background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.08);border-radius:14px;padding:16px 10px;cursor:pointer;text-align:center;transition:all .2s;}'
      + '.onb-ec:hover{border-color:rgba(109,77,252,.4);background:rgba(109,77,252,.06);}'
      + '.onb-ec.sel{border-color:#6d4dfc;background:rgba(109,77,252,.12);transform:scale(1.015);box-shadow:0 0 20px rgba(109,77,252,.15);}'
      + '.onb-ec-n{font-size:20px;font-weight:800;color:#8a73f8;}'
      + '.onb-ec-l{font-size:11px;color:#9a9aa2;margin-top:3px;}'
      + '.onb-import{display:grid;grid-template-columns:1fr 1fr;gap:14px;margin-bottom:20px;}'
      + '.onb-ic{background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.08);border-radius:14px;padding:26px 16px;cursor:pointer;text-align:center;transition:all .2s;}'
      + '.onb-ic:hover{border-color:rgba(109,77,252,.4);}'
      + '.onb-ic.pri{border-color:rgba(109,77,252,.3);background:rgba(109,77,252,.06);}'
      + '.onb-ic.sel{border-color:#6d4dfc;background:rgba(109,77,252,.12);transform:scale(1.02);box-shadow:0 0 20px rgba(109,77,252,.12);}'
      + '.onb-ic-ico{color:#8a73f8;margin-bottom:8px;}'
      + '.onb-ic-ico svg{width:30px;height:30px;}'
      + '.onb-ic-t{font-size:15px;font-weight:700;margin-bottom:4px;}'
      + '.onb-ic-d{font-size:12px;color:#9a9aa2;}'
      + '.onb-ta{width:100%;box-sizing:border-box;height:180px;max-height:180px;overflow-y:auto;padding:14px 16px;background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.1);border-radius:12px;color:#e6e9f5;font-size:14px;line-height:1.55;font-family:inherit;resize:none;outline:none;transition:border-color .2s;margin-bottom:12px;}'
      + '.onb-ta:focus{border-color:#6d4dfc;}'
      + '.onb-tpl-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin-bottom:16px;}'
      + '.onb-tpl-card{background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.08);border-radius:10px;padding:8px;cursor:pointer;text-align:center;transition:all .2s;}'
      + '.onb-tpl-card:hover{border-color:rgba(109,77,252,.4);background:rgba(109,77,252,.06);}'
      + '.onb-tpl-card.sel{border-color:#6d4dfc;background:rgba(109,77,252,.12);transform:scale(1.02);box-shadow:0 0 20px rgba(109,77,252,.12);}'
      + '.onb-tpl-thumb{aspect-ratio:8.5/11;overflow:hidden;border-radius:6px;background:rgba(255,255,255,.03);margin-bottom:6px;}'
      + '.onb-tpl-thumb svg{width:100%;height:100%;}'
      + '.onb-tpl-name{font-size:11px;font-weight:600;color:#9a9aa2;}'
      + '.onb-import-toggle{margin-top:16px;}'
      + '.onb-import-sum{cursor:pointer;color:#9a9aa2;font-size:13px;font-weight:600;list-style:none;}'
      + '.onb-import-sum::-webkit-details-marker{display:none;}'
      + '.onb-import-sum::before{content:"+ ";color:#8a73f8;}'
      + 'details[open] .onb-import-sum::before{content:"- ";}'
      + '@media(prefers-reduced-motion:reduce){.onb-orb{animation:none;}.onb-screen{transition:opacity .15s;transform:none!important;}}'
      + '@media(max-width:768px){.onb-screen{padding:32px 20px;}.onb-cards,.onb-import{grid-template-columns:1fr 1fr;}.onb-exp{grid-template-columns:1fr 1fr;}.onb-tpl-grid{grid-template-columns:repeat(2,1fr);}}';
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
    var label = overlay.querySelector('.onb-step-label');
    if (label) label.textContent = 'Step ' + (n + 1) + ' of ' + TOTAL;
  }

  // Screen 0: Job search stage
  function s0() {
    var cards = [
      ['send', 'Actively applying', 'Sending apps this week'],
      ['eye', 'Starting to look', 'Browsing, not committed'],
      ['calendar', 'Preparing for later', 'Building my toolkit now'],
      ['compass', 'Just exploring', 'Curious what\'s here']
    ];
    return '<div class="onb-inner">'
      + '<h2 class="onb-h">Where are you in your job search?</h2>'
      + '<p class="onb-sub">This shapes which tools we surface first.</p>'
      + '<div class="onb-cards">' + cards.map(function (c) {
        var sel = data.stage === c[1] ? ' sel' : '';
        return '<div class="onb-card' + sel + '" data-pick="stage" data-val="' + esc(c[1]) + '">'
          + '<div class="onb-card-ico">' + ico(c[0]) + '</div>'
          + '<div class="onb-card-t">' + esc(c[1]) + '</div>'
          + '<div class="onb-card-d">' + esc(c[2]) + '</div></div>';
      }).join('') + '</div>'
      + '<div class="onb-nav"><button class="onb-btn" data-go="1"' + (data.stage ? '' : ' disabled') + '>Continue</button><button class="onb-skip" data-skip>Skip for now</button></div>'
      + '</div>';
  }

  // Screen 1: Target role + experience + location (combined, all optional)
  function s1() {
    var levels = [['0-2', 'Entry'], ['3-5', 'Mid'], ['6-10', 'Senior'], ['10+', 'Expert']];
    return '<div class="onb-inner">'
      + '<h2 class="onb-h">Tell us about you</h2>'
      + '<p class="onb-sub">All optional. This personalizes salary insights, templates, and AI suggestions.</p>'
      + '<input class="onb-inp" id="onb-role" placeholder="Target role, e.g. Senior Product Manager" value="' + esc(data.targetRole || '') + '">'
      + '<div class="onb-exp">' + levels.map(function (l) {
        var sel = data.exp === l[0] ? ' sel' : '';
        return '<div class="onb-ec' + sel + '" data-pick="exp" data-val="' + l[0] + '"><div class="onb-ec-n">' + l[0] + '</div><div class="onb-ec-l">' + l[1] + '</div></div>';
      }).join('') + '</div>'
      + '<input class="onb-inp" id="onb-location" placeholder="Location, e.g. San Francisco, CA" value="' + esc(data.location || '') + '">'
      + '<div class="onb-nav"><button class="onb-btn" data-go="2">Continue</button><button class="onb-skip" data-skip>Skip for now</button></div>'
      + '</div>';
  }

  // Screen 2: Pick a template + optional import
  var FEATURED_TPLS = ['modern','harvard','executive','minimal','cascade','elegant','professional','classic'];
  function s2() {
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
      + '<h2 class="onb-h">Pick a template to start</h2>'
      + '<p class="onb-sub">All 31 templates are free. You can change anytime.</p>'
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
    if (overlay) { overlay.style.transition = 'opacity .2s'; overlay.style.opacity = '0'; setTimeout(function () { if (overlay) overlay.remove(); }, 210); }
    document.documentElement.style.overflow = '';
    if (data.template) {
      try {
        var r = JSON.parse(localStorage.getItem('hf_resume') || 'null') || {};
        r.template = data.template;
        localStorage.setItem('hf_resume', JSON.stringify(r));
      } catch (e) {}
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
      + '<div class="onb-bg"><div class="onb-orb onb-o1"></div><div class="onb-orb onb-o2"></div><div class="onb-orb onb-o3"></div><div class="onb-dots-pat"></div></div>'
      + '<div class="onb-prog"><div class="onb-prog-fill" id="onb-prog-fill" style="width:33.3%"></div></div>'
      + '<div class="onb-step-label">Step 1 of 3</div>'
      + '<div class="onb-body">'
      +   '<div class="onb-left">'
      +     '<div class="onb-screen on" data-s="0">' + s0() + '</div>'
      +     '<div class="onb-screen" data-s="1">' + s1() + '</div>'
      +     '<div class="onb-screen" data-s="2">' + s2() + '</div>'
      +   '</div>'
      + '</div>';
    document.body.appendChild(overlay);
    document.documentElement.style.overflow = 'hidden';

    progFill = document.getElementById('onb-prog-fill');

    overlay.addEventListener('click', onClick);
    overlay.addEventListener('input', onInput);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
