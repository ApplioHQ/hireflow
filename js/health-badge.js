// ============ Resume Health Score Badge ============
// Self-contained: works on editor (where `resume`, countFilled() and
// _scoreBullet() exist) AND on jobs/interview (reads localStorage only).
// NEVER makes network requests, it only reads already-cached/local data.
(function () {
  function _resume() {
    if (typeof resume !== 'undefined' && resume) return resume;
    try { return JSON.parse(localStorage.getItem('hf_resume') || '{}'); } catch { return {}; }
  }
  function _cachedAts() {
    // In-memory cache (editor) first, then the localStorage mirror.
    if (typeof AI_RESULTS !== 'undefined' && AI_RESULTS && AI_RESULTS.ats && typeof AI_RESULTS.ats.score === 'number') {
      return AI_RESULTS.ats.score;
    }
    try {
      const c = JSON.parse(localStorage.getItem('hf_ai_results') || 'null');
      if (c && c.ats && typeof c.ats.score === 'number') return c.ats.score;
    } catch {}
    return null;
  }
  // Fallback MUST stay identical to editor.js `countFilled()` so the health
  // score matches on every screen (editor vs. match/jobs/interview). Both
  // count only entries with substantive content, not array length.
  function _completeness(r) {
    if (typeof countFilled === 'function') { try { return countFilled().score; } catch {} }
    const p = r.personal || {};
    const _s = function (v) { return String(v == null ? '' : v).trim().length > 0; };
    let done = 0;
    if (_s(p.fullName) && _s(p.email)) done++;
    if ((r.experience || []).some(function(e){ return e && (_s(e.title) || _s(e.company) || _s(e.description)); })) done++;
    if ((r.education || []).some(function(e){ return e && (_s(e.school) || _s(e.degree) || _s(e.field)); })) done++;
    if (((r.skills && r.skills.categories) || []).some(function(c){ return c && (c.items || []).some(function(i){ return _s(i); }); })) done++;
    if ((r.projects || []).some(function(p){ return p && (_s(p.name) || _s(p.description)); })) done++;
    return done / 5;
  }
  // Fallback MUST stay identical to editor.js `_scoreBullet()` so the health
  // score matches on every screen (editor vs. match/jobs/interview).
  function _bulletScore(text) {
    if (typeof _scoreBullet === 'function') { try { return _scoreBullet(text); } catch {} }
    if (!text || !text.trim()) return 0;
    var lines = text.split('\n').map(function (l) { return l.replace(/^[•\-\*]\s*/, '').trim(); }).filter(Boolean);
    if (!lines.length) return 0;
    var score = 0;
    // Broader verb list: the old regex rewarded only "impact" verbs, so an
    // honest line like "Tested product workflows and documented defects"
    // scored 0 on hasVerb -- and adding that line LOWERED the overall score
    // vs leaving the description blank (bq null was treated more generously
    // than bq low). Add the testing, writing, support, and research verbs
    // real contributors actually use.
    var ACTION_VERBS = /^(led|built|created|designed|developed|launched|improved|increased|reduced|managed|delivered|implemented|drove|grew|optimized|architected|deployed|scaled|mentored|negotiated|spearheaded|revamped|authored|engineered|coordinated|established|exceeded|automated|migrated|collaborated|achieved|generated|saved|cut|boosted|accelerated|transformed|streamlined|restructured|recruited|trained|oversaw|pioneered|directed|facilitated|tested|documented|wrote|researched|analyzed|supported|resolved|maintained|owned|handled|processed|reviewed|investigated|diagnosed|configured|monitored|triaged|reported|tracked|updated|assisted|contributed|participated|evaluated|assessed|verified|validated|debugged|fixed|refactored|planned|organized|scheduled|conducted|performed|wrote|edited|prepared|administered|served|answered|responded|shipped)/i;
    var hasVerb = lines.some(function (l) { return ACTION_VERBS.test(l); });
    var hasMetric = /\d+\s*(%|x|k\b|\$|million|billion|users|customers|hours|days|weeks|months|years|points|ms\b|seconds)|\$\s*[\d,]+|\d[\d,]{2,}/i.test(text);
    var totalChars = lines.reduce(function (a, l) { return a + l.length; }, 0);
    var avgLen = totalChars / lines.length;
    if (hasVerb) score += 30;
    if (hasMetric) score += 35;
    if (avgLen >= 40) score += 20; else if (avgLen >= 20) score += 10;
    if (lines.length >= 2) score += 10;
    if (lines.length >= 3) score += 5;
    // Monotonicity floor: any substantive description line (4+ words of real
    // content) gets at least 50 so adding an honest non-metric description
    // never drops the total health score. Users were seeing the resume
    // score fall from 46 to 40 for writing "Tested product workflows and
    // documented defects", which rewards leaving descriptions blank.
    var wordCount = (text.match(/\b[a-z][a-z'-]{2,}\b/gi) || []).length;
    if (wordCount >= 4) score = Math.max(score, 50);
    return Math.min(100, score);
  }
  function _bulletQuality(r) {
    const texts = [];
    (r.experience || []).forEach(e => { if (e && e.description) texts.push(e.description); });
    (r.projects || []).forEach(p => { if (p && p.description) texts.push(p.description); });
    if (!texts.length) return null;
    const scores = texts.map(_bulletScore);
    return scores.reduce((a, b) => a + b, 0) / scores.length;
  }

  // Weighted composite with the standard redistribution: a null signal's
  // weight reallocates to completeness (which we always have).
  function _composite(completeness, bq, ats) {
    let wC = 0.4, wB = 0.3, wA = 0.3;
    if (bq === null)  { wC += wB; wB = 0; }
    if (ats === null) { wC += wA; wA = 0; }
    return completeness * wC + (bq || 0) * wB + (ats || 0) * wA;
  }
  function calculateHealthScore() {
    const r = _resume();
    const completeness = _completeness(r) * 100;      // 0-100
    const bq = _bulletQuality(r);                       // 0-100 or null
    const ats = _cachedAts();                           // 0-100 or null
    // Monotonicity guard: weight redistribution means a non-null bq (or
    // ats) reclaims weight FROM completeness. If the new signal scores
    // below completeness, the composite can drop even when the user adds
    // real content. Users saw their score fall from 40 → 34 for writing
    // "Tested product workflows and documented defects", which rewards
    // omission over honest description. Fix: compare the full weighted
    // score against the "as if that signal were null" baseline and take
    // the max. Adding any description can only hold-or-improve the score.
    const full       = _composite(completeness, bq, ats);
    const asIfNoBq   = _composite(completeness, null, ats);
    const asIfNoAts  = _composite(completeness, bq, null);
    const asIfNoBoth = _composite(completeness, null, null);
    const score = Math.max(full, asIfNoBq, asIfNoAts, asIfNoBoth);
    return {
      score: Math.round(score),
      completeness: Math.round(completeness),
      bulletQuality: bq === null ? null : Math.round(bq),
      ats: ats === null ? null : Math.round(ats),
    };
  }
  window.calculateHealthScore = calculateHealthScore;
  // Canonical name: one resume score for the whole app (badge, editor panel,
  // Copilot rail, dashboard all resolve to this single function).
  window.resumeScore = calculateHealthScore;

  function _color(s) { return s >= 75 ? 'var(--success)' : s >= 50 ? 'var(--warning)' : 'var(--danger)'; }
  function _miniBar(label, val, note) {
    const has = val !== null;
    const c = has ? _color(val) : 'var(--muted)';
    return `<div style="margin-bottom:10px;">
      <div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:4px;">
        <span style="color:var(--text);">${label}</span>
        <span style="color:${c};font-weight:700;">${has ? val : 'N/A'}</span>
      </div>
      <div style="height:5px;background:var(--bg-1);border-radius:3px;overflow:hidden;">
        <div style="height:100%;width:${has ? val : 0}%;background:${c};border-radius:3px;transition:width .4s;"></div>
      </div>
      ${note ? `<div style="font-size:11px;color:var(--muted);margin-top:4px;">${note}</div>` : ''}
    </div>`;
  }

  function _closePopover() {
    const p = document.getElementById('health-popover');
    if (p) p.remove();
    document.removeEventListener('click', _outside, true);
  }
  function _outside(e) {
    const p = document.getElementById('health-popover');
    const b = document.getElementById('health-badge');
    if (p && !p.contains(e.target) && b && !b.contains(e.target)) _closePopover();
  }
  function _togglePopover() {
    if (document.getElementById('health-popover')) { _closePopover(); return; }
    const d = calculateHealthScore();
    const badge = document.getElementById('health-badge');
    if (!badge) return;

    // Editor-only: the real, actionable issues + one-tap fix. This is where the
    // old right-panel Copilot card's content now lives.
    let issues = [];
    if (typeof window._resumeHealth === 'function') {
      try { issues = (window._resumeHealth().issues) || []; } catch (e) {}
    }
    let fixesHtml = '';
    if (issues.length) {
      fixesHtml =
        '<div style="border-top:1px solid var(--border);margin:12px -14px 0;padding:12px 14px 2px;">' +
          '<div style="font-size:10.5px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--muted);margin-bottom:8px;">' + (d.score >= 100 ? 'Suggestions to polish' : 'Fix to raise your score') + '</div>' +
          issues.slice(0, 4).map(function (iss, i) {
            return '<button class="hp-fix" data-qf="' + i + '" style="display:flex;align-items:center;gap:8px;width:100%;text-align:left;background:var(--bg-1);border:1px solid var(--border);border-radius:9px;padding:8px 10px;margin-bottom:6px;color:var(--text);font-size:12px;cursor:pointer;">' +
              '<span style="flex:1;">' + iss.title + '</span>' +
              '<span style="color:var(--muted);">&rarr;</span>' +
            '</button>';
          }).join('') +
          '<button class="hp-fix" data-qf="0" style="width:100%;margin-top:2px;background:var(--accent);border:0;border-radius:9px;padding:9px;color:var(--on-accent);font-size:12.5px;font-weight:700;cursor:pointer;">Fix it</button>' +
        '</div>';
    }

    const pop = document.createElement('div');
    pop.id = 'health-popover';
    pop.style.cssText = 'position:absolute;top:calc(100% + 8px);right:0;z-index:300;width:260px;background:var(--bg-2);border:1px solid var(--border);border-radius:12px;box-shadow:0 12px 32px rgba(0,0,0,.4);padding:14px;';
    pop.innerHTML =
      `<div style="display:flex;align-items:center;gap:8px;margin-bottom:12px;">
        <span style="font-size:22px;font-weight:800;color:${_color(d.score)};line-height:1;">${d.score}</span>
        <span style="font-size:12px;color:var(--muted);">Resume Health</span>
      </div>` +
      _miniBar('Completeness', d.completeness) +
      _miniBar('Bullet Quality', d.bulletQuality, d.bulletQuality === null ? 'Add experience bullets to score this' : '') +
      _miniBar('ATS Match', d.ats, d.ats === null ? 'Not checked yet, run a check' : '') +
      fixesHtml +
      `<a href="editor#dashboard" style="display:block;text-align:center;margin-top:12px;font-size:12px;font-weight:600;color:var(--accent);text-decoration:none;">View Dashboard &rarr;</a>`;
    badge.appendChild(pop);

    // Wire each fix to the editor's quick-fix action, then close the popover.
    pop.querySelectorAll('.hp-fix').forEach(function (b) {
      b.addEventListener('click', function (e) {
        e.stopPropagation();
        var i = +b.getAttribute('data-qf');
        _closePopover();
        if (typeof qfAction === 'function') qfAction(i);
      });
    });

    setTimeout(() => document.addEventListener('click', _outside, true), 0);
  }

  function renderHealthBadge() {
    const slot = document.getElementById('health-badge');
    if (!slot) return;
    const d = calculateHealthScore();
    const r = 12, circ = 2 * Math.PI * r;
    const wasOpen = !!document.getElementById('health-popover');
    slot.style.cssText = 'position:relative;display:inline-flex;align-items:center;cursor:pointer;';
    // Nothing to score yet (no name/email, experience, education, skills or
    // projects): a bare "0" in the header reads as a counter. Show an explicit
    // not-scored ring instead; the popover still explains the 0/100.
    const empty = d.completeness === 0 && d.bulletQuality === null && d.ats === null;
    slot.dataset.state = empty ? 'empty' : 'scored';
    if (empty) {
      slot.title = 'Resume Health: not scored yet. Add your details to get a score.';
      slot.setAttribute('aria-label', slot.title);
      slot.innerHTML =
        `<svg width="28" height="28" viewBox="0 0 28 28" style="display:block;" aria-hidden="true">
          <circle cx="14" cy="14" r="${r}" fill="none" stroke="var(--border)" stroke-width="2" stroke-dasharray="3 3"/>
          <text x="14" y="14" text-anchor="middle" dominant-baseline="central"
            font-size="10" font-weight="700" fill="var(--muted)">&ndash;</text>
        </svg>`;
      slot.onclick = (e) => { e.stopPropagation(); _togglePopover(); };
      if (wasOpen) { _closePopover(); _togglePopover(); }
      return;
    }
    const c = _color(d.score);
    const off = circ * (1 - d.score / 100);
    slot.title = 'Resume Health: ' + d.score + '/100';
    slot.setAttribute('aria-label', slot.title);
    slot.innerHTML =
      `<svg width="28" height="28" viewBox="0 0 28 28" style="display:block;">
        <circle cx="14" cy="14" r="${r}" fill="none" stroke="var(--bg-1)" stroke-width="3"/>
        <circle cx="14" cy="14" r="${r}" fill="none" stroke="${c}" stroke-width="3" stroke-linecap="round"
          stroke-dasharray="${circ.toFixed(1)}" stroke-dashoffset="${off.toFixed(1)}"
          transform="rotate(-90 14 14)" style="transition:stroke-dashoffset .5s ease;"/>
        <text x="14" y="14" text-anchor="middle" dominant-baseline="central"
          font-size="9" font-weight="700" fill="var(--text)">${d.score}</text>
      </svg>`;
    slot.onclick = (e) => { e.stopPropagation(); _togglePopover(); };
    if (wasOpen) { _closePopover(); _togglePopover(); }
  }
  window.renderHealthBadge = renderHealthBadge;

  // Auto-render on pages that include the slot (jobs/interview rely on this).
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', renderHealthBadge);
  } else {
    renderHealthBadge();
  }
})();
