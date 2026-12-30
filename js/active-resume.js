// Shared "Active resume" strip for cross-tool pages (cover-letter, autopilot,
// ATS checker, etc.). Answers the question "which resume am I working on?"
// everywhere a tool pulls from the user's active resume, and gives a single
// labeled way to switch without re-navigating to the editor.
//
// Contract:
//   - Reads localStorage.hf_resumes / hf_active_id / hf_resume. Never edits
//     resume content; on an explicit switch it saves the outgoing hf_resume to
//     its list entry and loads the chosen entry into hf_resume (see _activate).
//   - Reloads the current page after a switch so the tool re-reads with the
//     new active resume. No silent data changes.
//   - Renders nothing for anonymous users (no token).
(function () {
  function _token() { try { return localStorage.getItem('hf_token') || ''; } catch (e) { return ''; } }
  function _readResume() { try { return JSON.parse(localStorage.getItem('hf_resume') || '{}') || {}; } catch (e) { return {}; } }
  function _readResumes() {
    try { var a = JSON.parse(localStorage.getItem('hf_resumes') || '[]'); return Array.isArray(a) ? a : []; }
    catch (e) { return []; }
  }
  function _activeId() { try { return localStorage.getItem('hf_active_id') || ''; } catch (e) { return ''; } }

  // Switch the active resume the same way the editor's _loadResume does:
  // hf_resume (what every tool reads) must hold the selected entry, not just
  // hf_active_id. The outgoing hf_resume is written back to its own entry
  // first, because tools like Autopilot update hf_resume without touching the
  // list; nothing is overwritten that isn't saved somewhere.
  function _activate(id) {
    try {
      var list = _readResumes();
      var next = list.find(function (r) { return r && r.id === id; });
      if (!next || !next.resume) return false;
      var curId = _activeId();
      var cur = list.find(function (r) { return r && r.id === curId; });
      var slot = localStorage.getItem('hf_resume');
      // A blank slot never replaces an entry that has content (stale or
      // test-seeded slots must not wipe a saved resume).
      if (slot && cur && (_hasContent(JSON.parse(slot)) || !_hasContent(cur.resume))) {
        cur.resume = JSON.parse(slot);
        cur.updatedAt = cur.resume.updatedAt || cur.updatedAt || Date.now();
      } else if (slot && !cur && _hasContent(JSON.parse(slot))) {
        return false;
      }
      localStorage.setItem('hf_resumes', JSON.stringify(list));
      localStorage.setItem('hf_resume', JSON.stringify(next.resume));
      localStorage.setItem('hf_active_id', id);
      return true;
    } catch (e) { return false; }
  }
  function _hasContent(r) {
    if (!r || typeof r !== 'object') return false;
    var p = r.personal || {};
    return !!(String(p.fullName || '').trim() || (r.experience || []).length || (r.education || []).length || String(r.summary || '').trim());
  }
  function _esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]; }); }

  // Name chain: entry customName → entry name → resume.personal.fullName →
  // resume.customize.name → "Untitled resume". Autopilot's old fallback
  // ("") caused the "Resume loaded" with no name a reviewer flagged.
  function _entryName(entry, resume) {
    if (!entry && !resume) return 'Untitled resume';
    var e = entry || {};
    var r = resume || (e.resume) || {};
    return (e.customName && String(e.customName).trim()) ||
           (e.name && String(e.name).trim()) ||
           (r.personal && r.personal.fullName && String(r.personal.fullName).trim()) ||
           (r.customize && r.customize.name && String(r.customize.name).trim()) ||
           'Untitled resume';
  }
  window.ApplioActiveResume = window.ApplioActiveResume || {};

  // ---- Draft preservation across switch -----------------------------
  // Pages opt in with:
  //   ApplioActiveResume.registerDraft({
  //     scope: 'cover-letter',
  //     inputs: ['#cl-company', ...],            // form fields
  //     custom: { tone: { get, set, onChange } }, // non-input controls
  //     outputKey: 'cl-body',                    // element that holds output
  //     output: { get, set, carryStale }         // generated result
  //   });
  // Storage (sessionStorage, so per tab):
  //   hf_draft_<scope>__<resumeId>  { inputs, custom, output: { value, rid } }
  //   hf_draft_carry__<scope>       { from, to, data }  written by Switch
  // Each resume keeps its own draft. Switch carries the current form to the
  // target; if the target already has a different draft, both are kept and
  // the user picks one. output.rid is the resume a result was generated from,
  // so a carried or restored result is labeled instead of passing as fresh.
  var _draftSpec = null;
  var _DRAFT_PREFIX = 'hf_draft_';
  var _CARRY_PREFIX = 'hf_draft_carry__';
  function _scopeKey(spec, id) { return _DRAFT_PREFIX + spec.scope + '__' + (id || _activeId() || 'none'); }
  function _readDraft(id) { try { return JSON.parse(sessionStorage.getItem(_scopeKey(_draftSpec, id)) || 'null'); } catch (e) { return null; } }
  function _writeDraft(id, obj) { try { sessionStorage.setItem(_scopeKey(_draftSpec, id), JSON.stringify(obj)); } catch (e) {} }
  function _carryKey() { return _CARRY_PREFIX + _draftSpec.scope; }
  function _readCarry() { try { return JSON.parse(sessionStorage.getItem(_carryKey()) || 'null'); } catch (e) { return null; } }
  function _clearCarry() { try { sessionStorage.removeItem(_carryKey()); } catch (e) {} }

  function _collect(withOutput) {
    var out = { inputs: {}, custom: {} };
    (_draftSpec.inputs || []).forEach(function (sel) {
      var el = document.querySelector(sel);
      if (!el) return;
      if (el.type === 'checkbox' || el.type === 'radio') out.inputs[sel] = !!el.checked;
      else if (typeof el.value === 'string') out.inputs[sel] = el.value;
    });
    var cs = _draftSpec.custom || {};
    Object.keys(cs).forEach(function (k) {
      try { var v = cs[k].get(); if (v !== undefined) out.custom[k] = v; } catch (_) {}
    });
    var o = _draftSpec.output;
    if (withOutput && o && typeof o.get === 'function') {
      var val = null; try { val = o.get(); } catch (_) {}
      if (val) out.output = { value: val, rid: _draftSpec._outRid || _draftSpec._rid };
    }
    return out;
  }
  function _norm(v) { return typeof v === 'string' ? v.trim() : v; }
  // Fields the user actually set (differs from the page's untouched state).
  function _hasFields(d) {
    if (!d) return false;
    var base = _draftSpec._defaults || { inputs: {}, custom: {} };
    var i = d.inputs || {}, c = d.custom || {};
    return Object.keys(i).some(function (k) { return _norm(i[k]) !== _norm(base.inputs[k]) && _norm(i[k]) !== ''; }) ||
           Object.keys(c).some(function (k) { return c[k] !== base.custom[k]; });
  }
  function _sameFields(a, b) {
    var keysI = (_draftSpec.inputs || []), keysC = Object.keys(_draftSpec.custom || {});
    return keysI.every(function (k) { return _norm((a.inputs || {})[k] || '') === _norm((b.inputs || {})[k] || ''); }) &&
           keysC.every(function (k) { return (a.custom || {})[k] === (b.custom || {})[k]; });
  }
  // Key by the resume this page loaded with, not whatever hf_active_id says
  // now: a switch (here or in another tab) rewrites it before pagehide, and
  // the old fields would otherwise be saved under the new resume's draft.
  function _snapshotDraft() { if (_draftSpec) _writeDraft(_draftSpec._rid, _collect(true)); }

  function _apply(d) {
    var inputs = d.inputs || {};
    (_draftSpec.inputs || []).forEach(function (sel) {
      if (inputs[sel] == null) return;
      var el = document.querySelector(sel);
      if (!el) return;
      if (el.type === 'checkbox' || el.type === 'radio') {
        if (el.checked === inputs[sel]) return;
        el.checked = inputs[sel];
      } else {
        if (el.value === inputs[sel]) return;
        el.value = inputs[sel];
      }
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });
    var cs = _draftSpec.custom || {}, saved = d.custom || {};
    Object.keys(cs).forEach(function (k) {
      if (saved[k] === undefined) return;
      try { cs[k].set(saved[k]); } catch (_) {}
    });
    var o = _draftSpec.output;
    if (o && d.output && d.output.value) {
      var fresh = d.output.rid === _draftSpec._rid;
      if (fresh || o.carryStale) {
        try { o.set(d.output.value); } catch (_) {}
        _draftSpec._outRid = d.output.rid;
        if (!fresh) _staleNotice(d.output.rid, true);
      } else {
        _staleNotice(d.output.rid, false);
      }
    }
  }

  function _bar(cls, html) {
    var out = _draftSpec.outputKey && document.getElementById(_draftSpec.outputKey);
    var host = out && out.parentNode;
    if (!host) return null;
    var old = host.querySelector('.' + cls); if (old) old.remove();
    var bar = document.createElement('div');
    bar.className = 'aps-stale ' + cls;
    bar.setAttribute('role', 'status');
    bar.innerHTML = html;
    host.insertBefore(bar, out);
    return bar;
  }
  function _staleNotice(fromId, shown) {
    var from = _esc(window.ApplioActiveResume.name(fromId));
    var cur = _esc(window.ApplioActiveResume.name(_draftSpec._rid));
    var bar = _bar('aps-stale-out', shown
      ? '<span><strong>This draft was written from ' + from + '.</strong> Regenerate to use <em>' + cur + '</em>.</span>'
      : '<span><strong>Your previous results were made from ' + from + '</strong> and are kept with that resume. Run again for <em>' + cur + '</em>, or switch back to see them.</span>');
    if (!bar) return;
    bar.insertAdjacentHTML('beforeend', '<button type="button" class="btn btn-ghost btn-sm" data-aps-dismiss aria-label="Dismiss notice">Dismiss</button>');
    bar.querySelector('[data-aps-dismiss]').addEventListener('click', function () { bar.remove(); });
  }
  function _fieldLabel(sel) {
    var el = document.querySelector(sel); if (!el) return sel;
    var l = el.labels && el.labels[0] ? el.labels[0].textContent : (el.getAttribute('aria-label') || el.placeholder || sel);
    return String(l).replace(/\(.*?\)/g, '').trim();
  }
  function _conflict(carry, own) {
    var fromName = _esc(window.ApplioActiveResume.name(carry.from));
    var curName = _esc(window.ApplioActiveResume.name(_draftSpec._rid));
    var diff = (_draftSpec.inputs || []).filter(function (k) {
      return _norm((own.inputs || {})[k] || '') !== _norm((carry.data.inputs || {})[k] || '');
    })[0];
    var detail = diff ? ' (' + _esc(_fieldLabel(diff)) + ': "' + _esc(String((own.inputs || {})[diff] || '').slice(0, 40)) +
      '" here, "' + _esc(String((carry.data.inputs || {})[diff] || '').slice(0, 40)) + '" from ' + fromName + ')' : '';
    var bar = _bar('aps-conflict',
      '<span><strong>' + curName + ' already has a saved draft.</strong> Showing it; the form you had open is still saved with ' +
      fromName + '.' + detail + '</span>' +
      '<span style="display:flex;gap:6px;flex-wrap:wrap;">' +
      '<button type="button" class="btn btn-ghost btn-sm" data-aps-keep>Keep this draft</button>' +
      '<button type="button" class="btn btn-secondary btn-sm" data-aps-use>Use form from ' + fromName + '</button></span>');
    if (!bar) return;
    bar.setAttribute('role', 'alert');
    bar.querySelector('[data-aps-keep]').addEventListener('click', function () { _clearCarry(); bar.remove(); });
    bar.querySelector('[data-aps-use]').addEventListener('click', function () {
      var data = JSON.parse(JSON.stringify(carry.data));
      if (own.output && own.output.rid === _draftSpec._rid && !(data.output && data.output.rid === _draftSpec._rid)) data.output = own.output;
      _apply(data); _snapshotDraft(); _clearCarry(); bar.remove();
    });
  }

  window.ApplioActiveResume.registerDraft = function (spec) {
    // Once per page: a second call would read the already-restored form as
    // the page's untouched defaults and could apply a carried draft over it.
    if (_draftSpec) return;
    _draftSpec = spec || null;
    if (!_draftSpec) return;
    _draftSpec._rid = _activeId() || 'none';
    _draftSpec._outRid = _draftSpec._rid;
    _draftSpec._defaults = _collect(false);
    try { localStorage.removeItem('hf_stale_' + _draftSpec.scope); } catch (e) {}  // legacy flag
    var t = null;
    function schedule() { clearTimeout(t); t = setTimeout(_snapshotDraft, 400); }
    _draftSpec._schedule = schedule;
    (_draftSpec.inputs || []).forEach(function (sel) {
      var el = document.querySelector(sel);
      if (!el) return;
      // Browser form restoration on reload would overwrite the draft applied
      // below with whatever was typed before a switch. Pages should also set
      // autocomplete="off" in markup, which takes effect before parsing ends.
      el.setAttribute('autocomplete', 'off');
      el.addEventListener('input', schedule);
      el.addEventListener('change', schedule);
    });
    var cs = _draftSpec.custom || {};
    Object.keys(cs).forEach(function (k) {
      if (typeof cs[k].onChange === 'function') { try { cs[k].onChange(schedule); } catch (_) {} }
    });
    window.addEventListener('pagehide', _snapshotDraft);

    var own = _readDraft(_draftSpec._rid);
    var carry = _readCarry();
    if (carry && (carry.to !== _draftSpec._rid || carry.from === _draftSpec._rid || !_hasFields(carry.data))) { _clearCarry(); carry = null; }
    if (!carry) { if (own) _apply(own); return; }
    if (!own || !_hasFields(own) || _sameFields(own, carry.data)) {
      var base = (own && _hasFields(own)) ? own : carry.data;
      var data = JSON.parse(JSON.stringify(base));
      // A result generated for this resume beats one carried from another.
      if (own && own.output && own.output.rid === _draftSpec._rid) data.output = own.output;
      else if (!data.output && carry.data.output) data.output = carry.data.output;
      _apply(data);
      _snapshotDraft();
      _clearCarry();
      return;
    }
    _apply(own);
    _conflict(carry, own);
  };
  // Pages may expose this so a synchronous external action can force a snapshot.
  window.ApplioActiveResume.snapshotNow = function () { _snapshotDraft(); };
  // Pages call this after generating a new result for the current resume.
  window.ApplioActiveResume.markFresh = function () {
    if (!_draftSpec) return;
    _draftSpec._outRid = _draftSpec._rid;
    var out = _draftSpec.outputKey && document.getElementById(_draftSpec.outputKey);
    var b = out && out.parentNode && out.parentNode.querySelector('.aps-stale-out'); if (b) b.remove();
    _snapshotDraft();
  };
  window.ApplioActiveResume.name = function (entryOrId) {
    var resumes = _readResumes();
    var id = typeof entryOrId === 'string' ? entryOrId : (entryOrId && entryOrId.id) || _activeId();
    var e = resumes.find(function (x) { return x && x.id === id; });
    return _entryName(e, (e && e.resume) || _readResume());
  };

  // Neutral fallback for missing or invalid timestamps -- was showing
  // "12/31/1969" from Number(ms)=0 cases. Any value not a positive number
  // within the last 20 years returns '' so the "Saved" line is just hidden.
  function _relativeTime(ms) {
    var n = Number(ms);
    if (!isFinite(n) || n <= 0) return '';
    var MIN_YEAR_2005 = 1104537600000;
    if (n < MIN_YEAR_2005) return '';
    var diff = Math.max(0, Date.now() - n);
    var min = Math.floor(diff / 60000);
    if (min < 1) return 'just now';
    if (min < 60) return min + ' min ago';
    var hr = Math.floor(min / 60);
    if (hr < 24) return hr + ' hr ago';
    var day = Math.floor(hr / 24);
    if (day < 7) return day + 'd ago';
    try { return new Date(n).toLocaleDateString(); } catch (e) { return ''; }
  }

  function _injectStyles() {
    if (document.getElementById('aps-styles')) return;
    var css = document.createElement('style');
    css.id = 'aps-styles';
    css.textContent =
      // Flat tinted bg, hairline border, no shadow, no gradient. Fits the
      // non-AI-looking visual direction without a bespoke theme.
      '.aps-strip{display:flex;align-items:center;gap:12px;padding:10px 14px;background:var(--bg-2,#15172b);border:1px solid var(--border,rgba(255,255,255,.08));border-radius:10px;margin:0 0 16px;flex-wrap:wrap;}' +
      '.aps-dot{width:32px;height:32px;flex:none;border-radius:8px;background:var(--accent,#6d4dfc);color:#fff;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:14px;letter-spacing:.02em;}' +
      '.aps-stale{display:flex;gap:12px;align-items:center;justify-content:space-between;padding:10px 14px;border:1px solid rgba(234,179,8,.35);background:rgba(234,179,8,.08);border-radius:10px;margin:0 0 12px;font-size:13.5px;color:var(--text,#e6e9f5);}' +
      '.aps-stale em{font-style:normal;color:var(--accent,#6d4dfc);font-weight:700;}' +
      '.aps-text{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1 1 180px;}' +
      '.aps-lbl{font-size:11.5px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--muted,#8e94a9);}' +
      '.aps-name{font-size:14.5px;font-weight:700;color:var(--text,#e6e9f5);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}' +
      '.aps-meta{font-size:12px;color:var(--muted,#8e94a9);}' +
      '.aps-actions{display:flex;gap:6px;align-items:center;flex-wrap:wrap;}' +
      '.aps-actions .btn{font-size:13px;padding:7px 11px;}' +
      '.aps-pop{position:absolute;z-index:200;top:48px;right:0;background:var(--bg-2,#15172b);border:1px solid var(--border,rgba(255,255,255,.1));border-radius:10px;padding:6px;min-width:240px;max-height:320px;overflow:auto;box-shadow:0 20px 50px rgba(0,0,0,.4);}' +
      '.aps-pop button{display:flex;flex-direction:column;align-items:flex-start;gap:2px;width:100%;text-align:left;background:transparent;border:0;color:var(--text,#e6e9f5);padding:9px 11px;border-radius:8px;cursor:pointer;font:inherit;}' +
      '.aps-pop button:hover,.aps-pop button:focus{background:rgba(109,77,252,.18);outline:none;}' +
      '.aps-pop button.active{background:rgba(109,77,252,.26);}' +
      '.aps-pop .aps-pop-nm{font-weight:700;font-size:13.5px;}' +
      '.aps-pop .aps-pop-sub{font-size:11.5px;color:var(--muted,#8e94a9);}' +
      '.aps-wrap{position:relative;}' +
      '@media (max-width:560px){.aps-strip{padding:8px 10px;gap:8px;}.aps-dot{width:30px;height:30px;}.aps-name{font-size:13.5px;}.aps-actions{width:100%;justify-content:space-between;}}';
    document.head.appendChild(css);
  }

  function _closePop() {
    var p = document.getElementById('aps-pop');
    if (p) p.remove();
    document.removeEventListener('click', _popOut, true);
    document.removeEventListener('keydown', _popKey, true);
  }
  function _popOut(e) { if (!e.target.closest || !e.target.closest('#aps-pop,#aps-switch-btn')) _closePop(); }
  function _popKey(e) { if (e.key === 'Escape') _closePop(); }

  function _openSwitcher(anchor) {
    _closePop();
    var resumes = _readResumes();
    if (!resumes.length) { location.href = 'editor'; return; }
    var active = _activeId();
    var wrap = anchor.closest('.aps-wrap') || anchor.parentElement;
    if (!wrap) return;
    var pop = document.createElement('div');
    pop.id = 'aps-pop';
    pop.className = 'aps-pop';
    pop.setAttribute('role', 'menu');
    var html = '';
    resumes.slice(0, 20).forEach(function (r) {
      var nm = _entryName(r);
      var ts = _relativeTime(r && r.updatedAt);
      html += '<button type="button" role="menuitemradio" ' +
        (r.id === active ? 'aria-checked="true" class="active"' : 'aria-checked="false"') +
        ' data-aps-id="' + _esc(r.id) + '">' +
        '<span class="aps-pop-nm">' + _esc(nm) + (r.id === active ? ' ✓' : '') + '</span>' +
        (ts ? '<span class="aps-pop-sub">Saved ' + _esc(ts) + '</span>' : '') +
        '</button>';
    });
    html += '<button type="button" data-aps-new>+ Start a new resume</button>';
    pop.innerHTML = html;
    wrap.appendChild(pop);
    pop.addEventListener('click', function (e) {
      var btn = e.target.closest('button');
      if (!btn) return;
      if (btn.hasAttribute('data-aps-new')) { _snapshotDraft(); location.href = 'editor'; return; }
      var id = btn.getAttribute('data-aps-id');
      if (!id || id === _activeId()) { _closePop(); return; }
      // Preserve any in-progress form fields + flag any generated output
      // as stale BEFORE the reload. Then pick the new resume and reload
      // so the tool re-reads its cached snapshot.
      // Save the open form under the current resume, then carry it to the
      // target (the target's own draft, if any, is never overwritten here).
      _snapshotDraft();
      var cur = _draftSpec ? _readDraft(_draftSpec._rid) : null;
      if (!_activate(id)) { _closePop(); return; }
      if (_draftSpec) {
        if (cur && _hasFields(cur)) { try { sessionStorage.setItem(_carryKey(), JSON.stringify({ from: _draftSpec._rid, to: id, data: cur })); } catch (e) {} }
        else _clearCarry();
      }
      location.reload();
    });
    setTimeout(function () {
      document.addEventListener('click', _popOut, true);
      document.addEventListener('keydown', _popKey, true);
      var first = pop.querySelector('button');
      if (first) first.focus();
    }, 0);
  }

  // Public: ApplioActiveResume.mount(containerId)
  window.ApplioActiveResume.mount = function (containerId) {
    // Shows for signed-in users AND for anons who already built a local
    // resume via the guest flow -- both need to see which version the
    // current tool will use. Fully-anonymous visitors (no stored resume)
    // get nothing.
    var hasAnyResume = _readResumes().length > 0 ||
                       !!(_readResume() && _readResume().personal && _readResume().personal.fullName);
    if (!_token() && !hasAnyResume) return;
    _injectStyles();
    var host = typeof containerId === 'string' ? document.getElementById(containerId) : containerId;
    if (!host) return;
    var resumes = _readResumes();
    var activeId = _activeId();
    var entry = resumes.find(function (r) { return r && r.id === activeId; });
    var resume = (entry && entry.resume) || _readResume();
    var nm = _entryName(entry, resume);
    var saved = _relativeTime(entry && entry.updatedAt) || _relativeTime(resume && resume.updatedAt);
    var initial = (nm.trim()[0] || 'R').toUpperCase();

    var hasResume = (resumes.length > 0) || (resume && resume.personal && resume.personal.fullName);
    if (!hasResume) {
      host.innerHTML =
        '<div class="aps-strip" role="region" aria-label="Active resume">' +
          '<div class="aps-dot" aria-hidden="true">+</div>' +
          '<div class="aps-text">' +
            '<span class="aps-lbl">Active resume</span>' +
            '<span class="aps-name">No resume yet</span>' +
            '<span class="aps-meta">Build one first to use this tool with your real content.</span>' +
          '</div>' +
          '<div class="aps-actions"><a class="btn btn-primary btn-sm" href="editor">Build a resume</a></div>' +
        '</div>';
      return;
    }

    // Build an Open-resume link that actually loads the selected resume.
    // editor.js checks ?resume=<id> on boot (added below) and calls
    // openResume(id). Without the id, the editor lands on the last-active
    // resume which is usually right but not guaranteed, and was reported
    // as "went to editor landing, not the selected resume".
    var openHref = 'editor' + (activeId ? '?resume=' + encodeURIComponent(activeId) : '');
    host.innerHTML =
      '<div class="aps-strip aps-wrap" role="region" aria-label="Active resume">' +
        '<div class="aps-dot" aria-hidden="true">' + _esc(initial) + '</div>' +
        '<div class="aps-text">' +
          '<span class="aps-lbl">Working with</span>' +
          '<span class="aps-name" id="aps-name" title="' + _esc(nm) + '">' + _esc(nm) + '</span>' +
          (saved ? '<span class="aps-meta">Saved ' + _esc(saved) + '</span>' : '') +
        '</div>' +
        '<div class="aps-actions">' +
          '<a class="btn btn-ghost btn-sm" href="' + _esc(openHref) + '" id="aps-open-btn">Open resume</a>' +
          (resumes.length > 1 ? '<button class="btn btn-secondary btn-sm" id="aps-switch-btn" aria-haspopup="menu" aria-expanded="false">Switch</button>' : '<a class="btn btn-ghost btn-sm" href="editor">Switch</a>') +
        '</div>' +
      '</div>';
    // Snapshot draft fields before navigating away so returning finds them.
    var openBtn = document.getElementById('aps-open-btn');
    if (openBtn) openBtn.addEventListener('click', _snapshotDraft);
    var sw = document.getElementById('aps-switch-btn');
    if (sw) sw.addEventListener('click', function () { _openSwitcher(sw); });
  };
})();
