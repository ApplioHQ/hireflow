/* walkthrough.js -- guided tour of the resume builder (10 desktop / 5 mobile steps).
   Runs once after onboarding, or on first editor visit for already-onboarded users.
   Self-contained IIFE. */
(function () {
  'use strict';
  var FLAG = 'hf_walkthrough_done';

  function scrollSidebarTo(sel) {
    return function () {
      var el = document.querySelector(sel);
      if (el) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    };
  }

  var STEPS_DESKTOP = [
    { find: function () { return document.querySelector('.sidebar'); }, place: 'right',
      title: 'Your resume sections',
      body: 'Build your resume step by step on the left. Sections with a purple dot still need content.' },
    { find: function () { return document.querySelector('.sidebar-item[data-section="template"]'); }, place: 'right',
      title: 'Pick a template',
      body: 'Start with a professional template. Switch anytime -- your content carries over.' },
    { find: function () { return document.querySelector('.sidebar-item[data-section="personal"]'); }, place: 'right',
      title: 'Start with your info',
      body: 'Add your name, email, phone, and links. This is the first thing recruiters see.' },
    { find: function () { return document.querySelector('.sidebar-item[data-section="quickfix"]'); }, place: 'right',
      before: scrollSidebarTo('.sidebar-item[data-section="quickfix"]'),
      title: 'Quick Fixes',
      body: 'Instant checks for formatting, missing sections, and resume best practices. Fix issues in one click.' },
    { find: function () { return document.querySelector('.sidebar-item[data-section="tailor"]'); }, place: 'right',
      before: scrollSidebarTo('.sidebar-item[data-section="tailor"]'),
      title: 'Tailor to any job',
      body: 'Paste a job description and AI rewrites your bullets to match. The single most impactful thing you can do.' },
    { find: function () { return document.querySelector('.sidebar-item[data-section="ats"]'); }, place: 'right',
      before: scrollSidebarTo('.sidebar-item[data-section="ats"]'),
      title: 'ATS score + keywords',
      body: 'See how your resume scores against applicant tracking systems, with a keyword heatmap on your preview.' },
    { find: function () { return document.querySelector('.sidebar-item[data-section="analysis"]'); }, place: 'right',
      before: scrollSidebarTo('.sidebar-item[data-section="analysis"]'),
      title: 'AI Analysis + more',
      body: 'Get a deep AI critique, age-proof your language, optimize for LinkedIn, or run a 6-second recruiter scan.' },
    { find: function () { return document.getElementById('copilot-rail') || document.querySelector('.rh-card'); }, place: 'left',
      title: 'Your resume copilot',
      body: 'Tracks your resume health score and suggests the best next action. Updates as you build.' },
    { find: function () { return document.getElementById('preview'); }, place: 'left',
      title: 'Live preview',
      body: 'Your resume renders in real time as you type. Zoom in or open full-page mode anytime.' },
    { find: function () { return document.getElementById('btn-export'); }, place: 'bottom',
      title: 'Export when ready',
      body: 'Download an ATS-safe PDF in one click, or open Version History to compare past drafts.' }
  ];

  var STEPS_MOBILE = [
    { find: function () { return document.querySelector('.app-dock'); }, place: 'top',
      title: 'Your tool dock',
      body: 'All your career tools live here. Swipe to see them all.' },
    { find: function () { return document.getElementById('mob-menu-btn'); }, place: 'top',
      title: 'Build your resume',
      body: 'Tap Sections to open the sidebar. Build each part from Personal Info through Skills.' },
    { find: function () { return document.getElementById('mob-menu-btn'); }, place: 'top',
      title: 'AI tools inside',
      body: 'The sidebar also has Tailor, ATS Check, Quick Fixes, and AI Analysis -- scroll down past your sections.' },
    { find: function () { return document.getElementById('mob-preview-btn'); }, place: 'top',
      title: 'Preview anytime',
      body: 'See exactly how your resume looks as you build. Updates in real time.' },
    { find: function () { return document.querySelector('a.mobile-nav-btn[href="export"]'); }, place: 'top',
      title: 'Export a PDF',
      body: 'Download a clean, ATS-safe PDF when you are ready.' }
  ];

  function isVisible(el) {
    if (!el) return false;
    var r = el.getBoundingClientRect();
    return r.width > 10 && r.height > 10;
  }

  var i = 0, steps = [], overlay, hole, tip;

  function injectCSS() {
    if (document.getElementById('wt-css')) return;
    var css = ''
      + '#wt-overlay{position:fixed;inset:0;z-index:100000;pointer-events:auto;}'
      + '#wt-hole{position:fixed;border-radius:12px;box-shadow:0 0 0 9999px rgba(4,6,18,.74);transition:all .25s ease;pointer-events:none;outline:2px solid var(--accent,#6d4dfc);outline-offset:2px;}'
      + '#wt-tip{position:fixed;max-width:300px;background:#0d1130;color:var(--text,#e6e9f5);border:1px solid var(--border,#2a2f55);border-radius:14px;padding:16px 18px;box-shadow:0 20px 50px rgba(0,0,0,.5);transition:all .25s ease;z-index:100001;}'
      + '#wt-tip h4{font-size:15px;font-weight:800;margin:0 0 6px;}'
      + '#wt-tip p{font-size:13px;line-height:1.55;color:var(--muted,#9aa3c7);margin:0 0 14px;}'
      + '.wt-foot{display:flex;align-items:center;justify-content:space-between;gap:12px;}'
      + '.wt-counter{font-size:11.5px;color:var(--muted,#9aa3c7);font-weight:600;white-space:nowrap;}'
      + '.wt-btns{display:flex;gap:8px;}'
      + '.wt-btn{border:0;border-radius:9px;font-size:13px;font-weight:700;padding:8px 16px;cursor:pointer;background:var(--accent,#6d4dfc);color:#fff;}'
      + '.wt-skip{background:none;color:var(--muted,#9aa3c7);font-size:12.5px;font-weight:600;border:0;cursor:pointer;padding:8px 6px;}'
      + '@media(prefers-reduced-motion:reduce){#wt-hole,#wt-tip{transition:none;}}';
    var st = document.createElement('style'); st.id = 'wt-css'; st.textContent = css;
    document.head.appendChild(st);
  }

  function done() {
    try { localStorage.setItem(FLAG, '1'); } catch (e) {}
    window.removeEventListener('resize', position);
    window.removeEventListener('scroll', position, true);
    document.removeEventListener('keydown', onKey);
    if (overlay) { overlay.style.opacity = '0'; setTimeout(function () { if (overlay) overlay.remove(); }, 200); }
  }

  function onKey(e) { if (e.key === 'Escape') done(); else if (e.key === 'Enter' || e.key === 'ArrowRight') next(); }

  function renderTip() {
    var s = steps[i];
    var last = i === steps.length - 1;
    tip.innerHTML = '<h4>' + s.title + '</h4><p>' + s.body + '</p>'
      + '<div class="wt-foot">'
      + '<span class="wt-counter">' + (i + 1) + ' of ' + steps.length + '</span>'
      + '<div class="wt-btns">'
      + (last ? '' : '<button class="wt-skip" data-wt="skip">Skip</button>')
      + '<button class="wt-btn" data-wt="next">' + (last ? 'Done' : 'Next') + '</button>'
      + '</div></div>';
  }

  function position() {
    var s = steps[i]; if (!s) return;
    var el = s.el;
    var r = el.getBoundingClientRect();
    var pad = 6;
    hole.style.left = (r.left - pad) + 'px';
    hole.style.top = (r.top - pad) + 'px';
    hole.style.width = (r.width + pad * 2) + 'px';
    hole.style.height = (r.height + pad * 2) + 'px';
    var tr = tip.getBoundingClientRect();
    var vw = window.innerWidth, vh = window.innerHeight, gap = 14;
    var fits = {
      right: r.right + gap + tr.width < vw,
      left: r.left - gap - tr.width > 0,
      bottom: r.bottom + gap + tr.height < vh,
      top: r.top - gap - tr.height > 0
    };
    var order = [s.place, 'bottom', 'top', 'right', 'left'];
    var side = order.find(function (p) { return fits[p]; }) || 'bottom';
    var x, y;
    if (side === 'right') { x = r.right + gap; y = r.top; }
    else if (side === 'left') { x = r.left - gap - tr.width; y = r.top; }
    else if (side === 'top') { x = r.left + r.width / 2 - tr.width / 2; y = r.top - gap - tr.height; }
    else { x = r.left + r.width / 2 - tr.width / 2; y = r.bottom + gap; }
    x = Math.max(12, Math.min(x, vw - tr.width - 12));
    y = Math.max(12, Math.min(y, vh - tr.height - 12));
    tip.style.left = x + 'px';
    tip.style.top = y + 'px';
  }

  function show() {
    var s = steps[i];
    if (s.before) s.before();
    var delay = s.before ? 120 : 0;
    setTimeout(function () {
      try { s.el.scrollIntoView({ block: 'center', behavior: 'auto' }); } catch (e) {}
      renderTip();
      position();
      setTimeout(position, 80);
    }, delay);
  }

  function next() { if (i < steps.length - 1) { i++; show(); } else { done(); } }

  function start(force) {
    if (document.getElementById('wt-overlay')) return;
    try { if (!force && localStorage.getItem(FLAG)) return; } catch (e) { return; }
    var SET = window.innerWidth < 900 ? STEPS_MOBILE : STEPS_DESKTOP;
    steps = SET.map(function (s) { var el = s.find(); return isVisible(el) ? Object.assign({}, s, { el: el }) : null; }).filter(Boolean);
    if (!steps.length) return;
    injectCSS();
    overlay = document.createElement('div');
    overlay.id = 'wt-overlay';
    overlay.style.transition = 'opacity .2s ease';
    overlay.innerHTML = '<div id="wt-hole"></div><div id="wt-tip" aria-live="polite"></div>';
    document.body.appendChild(overlay);
    hole = document.getElementById('wt-hole');
    tip = document.getElementById('wt-tip');
    overlay.addEventListener('click', function (e) {
      var t = e.target.closest ? e.target.closest('[data-wt]') : null;
      if (t) { e.preventDefault(); (t.getAttribute('data-wt') === 'next') ? next() : done(); }
    });
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    document.addEventListener('keydown', onKey);
    i = 0; show();
  }

  window.startAppWalkthrough = function () { setTimeout(function () { start(false); }, 400); };

  function autoRun() {
    try {
      if (!localStorage.getItem('hf_token')) return;
      if (!localStorage.getItem('hf_onboarded')) return;
      if (localStorage.getItem(FLAG)) return;
    } catch (e) { return; }
    function tryStart() {
      if (document.querySelector('.dashboard-mode')) return;
      if (document.getElementById('attr-backdrop') || document.getElementById('onb-overlay')) {
        setTimeout(tryStart, 500);
        return;
      }
      var sidebar = document.querySelector('.sidebar');
      if (!sidebar || !isVisible(sidebar)) {
        setTimeout(tryStart, 1000);
        return;
      }
      start(false);
    }
    setTimeout(tryStart, 1200);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', autoRun);
  else autoRun();
})();
