/* template-picker.js -- full-screen template picker for anonymous first-time guests.
   Shows ONLY when: not signed in, hasn't picked before, no meaningful resume content.
   Fires before editor.js renders the main UI. */
(function () {
  'use strict';
  try {
    if (localStorage.getItem('hf_token')) return;
    if (localStorage.getItem('hf_tpl_picked')) return;
    // Arriving from a template page with ?tpl=: the editor applies that choice itself.
    if (/[?&]tpl=/.test(location.search) || window._editorUrlTpl) return;
    var r = null;
    try { r = JSON.parse(localStorage.getItem('hf_resume') || 'null'); } catch (e) {}
    if (r && r.personal && (r.personal.fullName || r.personal.email)) return;
    if (r && r.experience && r.experience.length) return;
  } catch (e) { return; }

  var FEATURED = ['modern','harvard','executive','minimal','cascade','elegant','professional','classic'];
  var defs = (typeof TEMPLATE_DEFS !== 'undefined') ? TEMPLATE_DEFS : [];
  var thumbs = (typeof TEMPLATE_THUMBS !== 'undefined') ? TEMPLATE_THUMBS : {};

  var featured = [];
  FEATURED.forEach(function (id) {
    var t = defs.find(function (d) { return d.id === id; });
    if (t) featured.push(t);
  });
  if (!featured.length) featured = defs.slice(0, 8);

  function esc(s) { var d = document.createElement('div'); d.textContent = s; return d.innerHTML; }
  // Guests can use these without an account (mirrors ANON_FREE_TEMPLATES in editor.js).
  var OPEN = (typeof ANON_FREE_TEMPLATES !== 'undefined') ? ANON_FREE_TEMPLATES : ['harvard', 'modern'];
  function isOpen(id) { return OPEN.indexOf(id) !== -1; }
  function card(t) {
    return '<div class="tplp-card" data-tpl="' + esc(t.id) + '" role="button" tabindex="0" aria-label="' + esc(t.name) + (isOpen(t.id) ? ', no account needed' : ', needs a free account') + '">'
      + '<div class="tplp-thumb">' + (thumbs[t.id] || '') + '</div>'
      + '<div class="tplp-name">' + esc(t.name) + '</div>'
      + '<div class="tplp-tag' + (isOpen(t.id) ? ' tplp-open' : '') + '">' + (isOpen(t.id) ? 'No account needed' : 'Free account') + '</div>'
      + '</div>';
  }

  var css = document.createElement('style');
  css.id = 'tplp-css';
  css.textContent = ''
    + '#tplp-overlay{position:fixed;inset:0;z-index:99998;background:#07091a;color:#e6e9f5;overflow-y:auto;display:flex;flex-direction:column;align-items:center;justify-content:flex-start;padding-top:env(safe-area-inset-top,0);padding-bottom:env(safe-area-inset-bottom,0);font-family:var(--font-display,Sora),-apple-system,BlinkMacSystemFont,sans-serif;}'
    /* Narrow viewports (phones) always start at the top so the gallery's
       first row is in view. Desktop/tablets with room to spare get the
       original centered layout. */
    + '@media (min-width:600px) and (min-height:900px){#tplp-overlay{justify-content:center;}}'
    + '.tplp-bg{position:fixed;inset:0;overflow:hidden;pointer-events:none;}'
    + '.tplp-orb{position:absolute;border-radius:50%;mix-blend-mode:screen;filter:blur(80px);opacity:.3;}'
    + '.tplp-o1{width:340px;height:340px;background:radial-gradient(circle,#6d4dfc,transparent 70%);top:-80px;left:-60px;animation:tplpD1 19s ease-in-out infinite;}'
    + '.tplp-o2{width:280px;height:280px;background:radial-gradient(circle,#8370ff,transparent 70%);bottom:-40px;right:-40px;animation:tplpD2 23s ease-in-out infinite;}'
    + '@keyframes tplpD1{0%,100%{transform:translate(0,0) scale(1)}50%{transform:translate(30px,20px) scale(1.1)}}'
    + '@keyframes tplpD2{0%,100%{transform:translate(0,0) scale(1)}50%{transform:translate(-20px,-30px) scale(1.15)}}'
    + '.tplp-dots{position:absolute;inset:0;background-image:radial-gradient(rgba(255,255,255,.06) 1px,transparent 1px);background-size:24px 24px;mask-image:radial-gradient(ellipse at 50% 40%,black 10%,transparent 65%);opacity:.5;}'
    + '.tplp-inner{position:relative;z-index:2;width:100%;max-width:620px;padding:48px 24px;text-align:center;}'
    + '.tplp-h{font-size:clamp(24px,3vw,32px);font-weight:700;letter-spacing:-.02em;margin:0 0 8px;}'
    + '.tplp-sub{font-size:15px;color:#9a9aa2;line-height:1.55;margin:0 0 28px;}'
    + '.tplp-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin-bottom:24px;text-align:center;}'
    + '.tplp-card{background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.08);border-radius:10px;padding:8px;cursor:pointer;transition:all .2s;}'
    + '.tplp-card:hover{border-color:rgba(109,77,252,.4);background:rgba(109,77,252,.06);}'
    + '.tplp-card.sel{border-color:#6d4dfc;background:rgba(109,77,252,.12);transform:scale(1.02);box-shadow:0 0 20px rgba(109,77,252,.12);}'
    + '.tplp-thumb{aspect-ratio:8.5/11;overflow:hidden;border-radius:6px;background:rgba(255,255,255,.03);margin-bottom:6px;}'
    + '.tplp-thumb svg{width:100%;height:100%;}'
    + '.tplp-name{font-size:11px;font-weight:600;color:#9a9aa2;}'
    + '.tplp-tag{font-size:10px;font-weight:600;color:#9a9aa2;margin-top:2px;}'
    + '.tplp-tag.tplp-open{color:#7ee2a8;}'
    + '.tplp-card:focus-visible{outline:2px solid #8370ff;outline-offset:2px;}'
    + '.tplp-btn{display:inline-flex;align-items:center;gap:8px;background:#6d4dfc;color:#fff;border:none;border-radius:12px;padding:14px 32px;font-size:15px;font-weight:700;font-family:inherit;cursor:pointer;transition:all .2s;}'
    + '.tplp-btn:hover{background:#8370ff;transform:translateY(-1px);box-shadow:0 8px 24px rgba(109,77,252,.3);}'
    + '.tplp-btn:disabled{opacity:.35;cursor:default;transform:none;box-shadow:none;}'
    + '.tplp-skip{background:none;border:none;color:#9a9aa2;font-size:14px;font-weight:600;cursor:pointer;padding:12px 14px;min-height:44px;min-width:44px;font-family:inherit;margin-left:6px;}'
    /* The action row stays in view while the gallery scrolls under it (phones, short laptops). */
    + '.tplp-actions{position:sticky;bottom:0;z-index:3;display:flex;align-items:center;justify-content:center;margin:0 -24px;padding:14px 24px calc(14px + env(safe-area-inset-bottom,0px));background:linear-gradient(to bottom,rgba(7,9,26,0),#07091a 30%);}'
    + '.tplp-skip:hover{color:#e6e9f5;}'
    + '.tplp-browse{background:none;border:none;color:#8a73f8;font-size:13px;font-weight:600;cursor:pointer;padding:0;font-family:inherit;margin-bottom:20px;}'
    + '.tplp-browse:hover{color:#a090ff;}'
    + '.tplp-all{display:none;}'
    + '.tplp-all.show{display:grid;}'
    + '@media(max-width:768px){.tplp-grid{grid-template-columns:repeat(2,1fr);}.tplp-inner{padding:32px 20px 0;}.tplp-actions{margin:0 -20px;padding-left:20px;padding-right:20px;}}';
  document.head.appendChild(css);

  var allGrid = defs.map(card).join('');
  var featuredGrid = featured.map(card).join('');

  var overlay = document.createElement('div');
  overlay.id = 'tplp-overlay';
  overlay.innerHTML = ''
    + '<div class="tplp-bg"><div class="tplp-orb tplp-o1"></div><div class="tplp-orb tplp-o2"></div><div class="tplp-dots"></div></div>'
    + '<div class="tplp-inner">'
    +   '<h2 class="tplp-h">Pick a template to start</h2>'
    +   '<p class="tplp-sub">Harvard and Modern work right away, no account needed. The other ' + (defs.length - OPEN.length) + ' are free with a free account (no credit card). You can change anytime.</p>'
    +   '<div class="tplp-grid" id="tplp-featured">' + featuredGrid + '</div>'
    +   '<button class="tplp-browse" id="tplp-browse-btn">Browse all ' + defs.length + ' templates</button>'
    +   '<div class="tplp-grid tplp-all" id="tplp-all">' + allGrid + '</div>'
    +   '<div class="tplp-actions">'
    +     '<button class="tplp-btn" id="tplp-go" disabled>Start building <span style="margin-left:4px">&rarr;</span></button>'
    +     '<button class="tplp-skip" id="tplp-skip">Skip</button>'
    +   '</div>'
    + '</div>';
  document.body.appendChild(overlay);
  document.documentElement.style.overflow = 'hidden';
  // Reset scroll to the top of the gallery on every open. The overlay
  // DOM is fresh, so overlay.scrollTop is 0 by default, but on narrow
  // viewports the "justify-content:center" layout can start with the
  // gallery's top clipped above the viewport, which reads as "opened
  // mid-list". The @media (min-height:720px) rule above flips the
  // layout to flex-start on short screens; also force scrollTop=0 after
  // paint so the title + first card row are always in view.
  overlay.scrollTop = 0;
  requestAnimationFrame(function () {
    overlay.scrollTop = 0;
    // Defensive: overlay is fresh so .sel should already be absent, but
    // guard so "Start building" stays disabled until a real pick.
    overlay.querySelectorAll('.tplp-card.sel').forEach(function (c) { c.classList.remove('sel'); });
  });

  var selected = null;

  function pick(id) {
    selected = id;
    overlay.querySelectorAll('.tplp-card').forEach(function (c) {
      c.classList.toggle('sel', c.getAttribute('data-tpl') === id);
    });
    var btn = document.getElementById('tplp-go');
    if (btn) {
      btn.disabled = false;
      btn.firstChild.nodeValue = isOpen(id) ? 'Start building ' : 'Sign up free to use it ';
    }
  }

  function dismiss() {
    try { localStorage.setItem('hf_tpl_picked', '1'); } catch (e) {}
    overlay.style.transition = 'opacity .2s';
    overlay.style.opacity = '0';
    setTimeout(function () { overlay.remove(); }, 210);
    document.documentElement.style.overflow = '';
    if (selected && typeof selectTemplate === 'function') {
      selectTemplate(selected);
    }
  }

  overlay.addEventListener('keydown', function (e) {
    var card = e.target.closest ? e.target.closest('.tplp-card') : null;
    if (card && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); pick(card.getAttribute('data-tpl')); }
  });

  overlay.addEventListener('click', function (e) {
    var card = e.target.closest ? e.target.closest('.tplp-card') : null;
    if (card) {
      pick(card.getAttribute('data-tpl'));
      return;
    }
    if (e.target.id === 'tplp-browse-btn') {
      var all = document.getElementById('tplp-all');
      var feat = document.getElementById('tplp-featured');
      if (all) { all.classList.add('show'); }
      if (feat) feat.style.display = 'none';
      e.target.style.display = 'none';
      return;
    }
    if (e.target.id === 'tplp-go' || e.target.closest('#tplp-go')) {
      dismiss();
      return;
    }
    if (e.target.id === 'tplp-skip' || e.target.closest('#tplp-skip')) {
      selected = null;
      dismiss();
      return;
    }
  });
})();
