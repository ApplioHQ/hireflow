/* autopilot.js, Application Autopilot: one job description in, a full application
   packet out (fit verdict + tailored resume + cover letter + missing keywords).
   Calls the single /ai/autopilot endpoint, which orchestrates the tuned ATS, Tailor,
   and Cover Letter analyses server-side. Free and unlocked for everyone. */
(function () {
  'use strict';

  var API = (window.HIREFLOW_CONFIG && window.HIREFLOW_CONFIG.API_URL) || '';
  var TOKEN = localStorage.getItem('hf_token');
  var IS_ANON = !TOKEN; if (IS_ANON && window.initAnonTopbar) initAnonTopbar();

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; }); }
  function readResume() { try { var r = JSON.parse(localStorage.getItem('hf_resume') || 'null'); return (r && typeof r === 'object') ? r : null; } catch (e) { return null; } }
  function resumeName(r) { return (r && r.personal && r.personal.fullName) || ''; }
  function _activeResumeId() { try { return localStorage.getItem('hf_active_id') || ''; } catch (e) { return ''; } }
  // A stable content fingerprint used as a fallback identifier when the user
  // never went through the multi-resume editor and hf_active_id is unset.
  // Hash over the fields a user actually fills so renaming doesn't break it.
  function _resumeFingerprint(r) {
    if (!r) return '';
    try {
      var slim = {
        n: (r.personal && r.personal.fullName) || '',
        e: (r.personal && r.personal.email) || '',
        s: (r.personal && r.personal.summary) || '',
        x: (r.experience || []).map(function (e) { return (e && (e.title + '|' + e.company + '|' + (e.description || '').slice(0, 120))) || ''; }).join('§'),
        d: (r.education || []).map(function (e) { return (e && (e.school + '|' + e.degree)) || ''; }).join('§')
      };
      var str = JSON.stringify(slim);
      // djb2 hash -- stable, cheap, enough entropy to tell resumes apart.
      var h = 5381;
      for (var i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0;
      return 'fp:' + (h >>> 0).toString(36);
    } catch (e) { return ''; }
  }
  // At run-time, make sure the resume we analyze has an id in hf_resumes.
  // If hf_active_id is unset (first-time user who skipped the editor's
  // migration path) OR hf_resumes doesn't contain the current hf_resume,
  // seed the list so Apply has a stable target to write back to.
  function _ensureResumeIsTracked(r) {
    var aid = _activeResumeId();
    if (aid) return aid;   // already in the list
    if (!r) return '';
    try {
      var list = JSON.parse(localStorage.getItem('hf_resumes') || '[]');
      if (!Array.isArray(list)) list = [];
      var id = 'ap' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
      list.push({ id: id, name: resumeName(r) || 'Untitled resume', resume: JSON.parse(JSON.stringify(r)), updatedAt: Date.now() });
      localStorage.setItem('hf_resumes', JSON.stringify(list));
      localStorage.setItem('hf_active_id', id);
      return id;
    } catch (e) { return ''; }
  }
  // Persist the tailored resume to BOTH the active-slot (hf_resume) AND its
  // entry in the saved-resumes list (hf_resumes). Without the second write,
  // switching to another saved resume and back would reload the pre-autopilot
  // copy from the list and silently throw away the applied changes.
  function _persistResumeToSlotAndList(r, applyingToId) {
    try { localStorage.setItem('hf_resume', JSON.stringify(r)); } catch (e) { return false; }
    try {
      var list = JSON.parse(localStorage.getItem('hf_resumes') || '[]');
      if (Array.isArray(list) && applyingToId) {
        var idx = -1;
        for (var i = 0; i < list.length; i++) { if (list[i] && String(list[i].id) === String(applyingToId)) { idx = i; break; } }
        if (idx >= 0) {
          list[idx].resume = JSON.parse(JSON.stringify(r));
          list[idx].updatedAt = r.updatedAt || Date.now();
          localStorage.setItem('hf_resumes', JSON.stringify(list));
        }
      }
    } catch (e) {}
    return true;
  }

  var els = {
    jd: document.getElementById('ap-jd'),
    role: document.getElementById('ap-role'),
    company: document.getElementById('ap-company'),
    tone: document.getElementById('ap-tone'),
    run: document.getElementById('ap-run'),
    loading: document.getElementById('ap-loading'),
    results: document.getElementById('ap-results'),
    resumeNote: document.getElementById('ap-resume-note'),
    inputArea: document.getElementById('ap-input-area'),
    heroBlock: document.getElementById('ap-hero-block'),
    shortcut: document.getElementById('ap-shortcut')
  };

  function collapseInput() {
    if (els.inputArea) els.inputArea.classList.add('ap-has-results');
    if (els.heroBlock) els.heroBlock.style.display = 'none';
    if (els.shortcut) els.shortcut.style.display = 'none';
  }
  function expandInput() {
    if (els.inputArea) els.inputArea.classList.remove('ap-has-results');
    if (els.heroBlock) els.heroBlock.style.display = '';
    if (els.shortcut) els.shortcut.style.display = '';
  }

  // ---------- resume presence note ----------
  function refreshResumeNote() {
    var r = readResume();
    if (!r || !Object.keys(r).length) {
      els.resumeNote.innerHTML = ICON('alert','ico ico-sm') + ' <a href="editor">Build a resume</a> first';
      els.resumeNote.classList.remove('ap-rp-ok');
      return false;
    }
    // Prefer the shared active-resume name chain (entry.customName →
    // entry.name → personal.fullName → customize.name → "Untitled resume")
    // so this panel ALWAYS identifies which resume is loaded. The old
    // fallback hid the name when personal.fullName was empty (e.g. a
    // freshly imported resume where the name parse hadn't landed), which
    // a reviewer flagged as "Resume loaded" with nothing after it.
    var nm = (window.ApplioActiveResume && window.ApplioActiveResume.name && window.ApplioActiveResume.name()) || resumeName(r) || 'Untitled resume';
    els.resumeNote.innerHTML = '<span class="ap-rp-ok">' + ICON('check','ico ico-sm') + '</span> Resume loaded <strong>' + esc(nm) + '</strong> <a href="editor">Edit</a>';
    return true;
  }

  // ---------- run ----------
  // Progressive loading text so a slow run (which the real backend can take
  // 30-75s for) does not look like a hang, plus a visible elapsed counter.
  // The Run button stays disabled throughout so a double-click never fires a
  // second request against the same JD.
  var _timerId = null, _startedAt = 0;
  function _tickLoader() {
    var text = document.getElementById('ap-loading-text'); if (!text) return;
    var el = Math.max(0, Math.round((Date.now() - _startedAt) / 1000));
    var phase = el < 15 ? 'Reading the job description...'
              : el < 30 ? 'Scoring the fit...'
              : el < 50 ? 'Tailoring your resume...'
              : el < 70 ? 'Drafting the cover letter...'
                        : 'Almost done, finalizing...';
    text.textContent = phase + ' (' + el + 's) Safe to wait on this screen.';
  }
  function setLoading(on) {
    els.run.disabled = on;
    els.loading.classList.toggle('show', on);
    if (on) {
      els.run.textContent = 'Running...';
      _startedAt = Date.now();
      _tickLoader();
      if (_timerId) clearInterval(_timerId);
      _timerId = setInterval(_tickLoader, 1000);
    } else {
      if (_timerId) { clearInterval(_timerId); _timerId = null; }
      if (typeof ICON === 'function') els.run.innerHTML = ICON('sparkle') + ' <span>Run Autopilot</span>';
      else els.run.textContent = 'Run Autopilot';
    }
  }

  els.run.addEventListener('click', run);
  // Which resume was analyzed in the current render. Captured at run-time
  // so Apply writes to the SAME resume the user saw, even if the active
  // resume changed between analysis and apply.
  var _analyzedResumeId = null;
  var _analyzedResumeFingerprint = '';
  var _analyzedResumeName = '';
  var _runInFlight = false;
  function run() {
    if (IS_ANON) { if (window.promptSignup) promptSignup('run Application Autopilot on your resume'); return; }
    // Guard against double-clicks and keyboard-repeat firing a second request
    // (which would silently bill the user an extra AI call and race results).
    if (_runInFlight) { if (window.toast) toast('Already running, hang tight.', { type: 'info' }); return; }
    var jd = (els.jd.value || '').trim();
    if (jd.length < 40) { if (window.toast) toast('Paste the full job description first', { type: 'warn' }); els.jd.focus(); return; }
    var resume = readResume();
    if (!resume || !Object.keys(resume).length) { refreshResumeNote(); if (window.toast) toast('Build your resume first', { type: 'warn' }); return; }
    // Make sure the resume is tracked in hf_resumes. Without this, a user
    // who never went through the multi-resume editor has no hf_active_id,
    // and Apply has no stable id to write back to -- meaning if they
    // switch tabs and change the active resume, Apply would write to the
    // wrong one.
    _analyzedResumeId = _ensureResumeIsTracked(resume);
    _analyzedResumeFingerprint = _resumeFingerprint(resume);
    _analyzedResumeName = resumeName(resume);

    _runInFlight = true;
    setLoading(true);
    collapseInput();
    if (typeof skeleton === 'function') {
      els.results.innerHTML = '<div class="ap-scorecard">' + skeleton('card') + '</div><div class="ap-content">' + skeleton('letter') + '</div>';
      els.results.classList.add('show');
    } else {
      els.results.classList.remove('show');
    }
    fetch(API + '/ai/autopilot', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + TOKEN },
      body: JSON.stringify({ jobDescription: jd.slice(0, 8000), resume: resume, tone: els.tone.value, role: (els.role.value || '').trim(), company: (els.company.value || '').trim() })
    }).then(function (r) {
      if (r.status === 402) { renderRunError(); return null; }
      if (r.status === 429) { return r.json().catch(function () { return {}; }).then(function (d) { throw new Error(d.error || 'Too many AI requests at once. Wait a few seconds and try again.'); }); }
      if (!r.ok) { return r.json().catch(function () { return {}; }).then(function (d) { throw new Error(d.error || 'Autopilot failed (' + r.status + ')'); }); }
      return r.json();
    }).then(function (data) {
      if (data) { _lastPacket = data; render(data); if (window.ApplioActiveResume && ApplioActiveResume.markFresh) ApplioActiveResume.markFresh(); els.results.scrollIntoView({ behavior: 'smooth', block: 'start' }); if (window.HFEngagement) { HFEngagement.trackAI(); HFEngagement.microSurvey(); } }
    }).catch(function (e) {
      if (window.toast) toast(e.message || 'Something went wrong. Please try again.', { type: 'error', duration: 4500 });
    }).finally(function () { _runInFlight = false; setLoading(false); });
  }

  // ---------- free taste (client-side fit check, zero AI) ----------
  function resumeToText(r) {
    var out = [], p = r.personal || {};
    if (p.fullName) out.push(p.fullName);
    if (p.summary) out.push(p.summary);
    (r.experience || []).forEach(function (e) { out.push([e.title, e.company].filter(Boolean).join(' ')); if (e.description) out.push(e.description); });
    (r.education || []).forEach(function (e) { out.push([e.degree, e.field, e.school].filter(Boolean).join(' ')); });
    ((r.skills && r.skills.categories) || []).forEach(function (c) { if (c.items && c.items.length) out.push(c.items.join(', ')); });
    (r.projects || []).forEach(function (pr) { out.push([pr.name, pr.tech, pr.description].filter(Boolean).join(' ')); });
    return out.join('\n');
  }
  function runFree(jd, resume) {
    if (!window.AtsEngine || typeof window.AtsEngine.score !== 'function') { renderRunError(); return; }
    var s = window.AtsEngine.score(resumeToText(resume), jd) || {};
    var score = typeof s.score === 'number' ? s.score : null;
    var verdict = score == null ? 'stretch' : score >= 75 ? 'apply' : score >= 55 ? 'stretch' : 'skip';
    var label = score == null ? 'Assessed' : score >= 75 ? 'Strong fit, apply' : score >= 55 ? 'Worth a shot, a few gaps to close' : 'Long shot, close the gaps first';
    var bd = s.breakdown || {};
    var packet = {
      fit: { score: score, verdict: verdict, label: label },
      ats: { score: score, breakdown: { keywords: bd.keywords, experience: bd.impact, formatting: bd.formatting, completeness: bd.completeness }, feedback: '', wins: [], issues: [] },
      tailor: null, matchedKeywords: s.matchedKeywords || [], missingKeywords: s.missingKeywords || [], coverLetter: null,
      failed: {}, _free: true
    };
    render(packet);
  }

  // ---------- render ----------
  var VC = { apply: '#22c55e', stretch: '#f59e0b', skip: '#ef4444' };
  function ringColor(v) { return VC[v] || 'var(--accent)'; }

  // ---------- ATS match: before -> projected-after ----------
  function _resumeToText(r) {
    if (!r || typeof r !== 'object') return '';
    var p = r.personal || {}, out = [];
    out.push([p.fullName, p.email, p.phone, p.location, p.linkedin, p.github, p.website].filter(Boolean).join(' '));
    if (p.summary) out.push('Summary\n' + p.summary);
    if ((r.experience || []).length) { out.push('Experience'); r.experience.forEach(function (e) { out.push([e.title, e.company, e.location].filter(Boolean).join(' ')); if (e.description) out.push(e.description); }); }
    if ((r.projects || []).length) { out.push('Projects'); r.projects.forEach(function (e) { out.push([e.name, e.tech].filter(Boolean).join(' ')); if (e.description) out.push(e.description); }); }
    if ((r.education || []).length) { out.push('Education'); r.education.forEach(function (e) { out.push([e.degree, e.field, e.school, e.description].filter(Boolean).join(' ')); }); }
    var cats = (r.skills && r.skills.categories) || [];
    if (cats.length) { out.push('Skills'); cats.forEach(function (c) { if ((c.items || []).length) out.push((c.label ? c.label + ': ' : '') + c.items.join(', ')); }); }
    return out.filter(Boolean).join('\n');
  }
  function _atsImprove(resume, d, jd) {
    if (!window.AtsEngine || !resume || !jd || jd.length < 20 || !d.tailor) return null;
    try {
      var after = structuredClone(resume);
      if (d.tailor.summary && d.tailor.summary.trim()) { after.personal = after.personal || {}; after.personal.summary = d.tailor.summary.trim(); }
      _applyTailoredBullets(after, d.tailor.bulletSuggestions || []);
      var b = AtsEngine.score(_resumeToText(resume), jd).score;
      var a = AtsEngine.score(_resumeToText(after), jd).score;
      if (typeof b !== 'number' || typeof a !== 'number') return null;
      return { before: b, after: Math.max(a, b) };
    } catch (e) { return null; }
  }

  // Flag bullet suggestions that introduce substantive content (team roles,
  // artifacts, metrics) with no backing in the resume. Server prompt tuning
  // reduces fabrication but does not eliminate it. The filter is lexical and
  // cheap: tokenize the resume once, then score each bullet by how many of
  // its content words are missing from the resume vocabulary.
  //
  // Trigger words matter most -- phrases like "test plan", "engineer
  // collaboration", "owned {thing}" are exactly the kind of fabrications
  // callers reported. If a bullet mentions one AND the stem isn't in the
  // resume, mark it unverified and exclude from auto-apply.
  var _STOP = new Set(('a an the and or of in on at by for to with from as is are was were be been being '
    + 'have has had do does did will would can could should may might must this that these those '
    + 'it its them they their there here when where what who why how which about into over under '
    + 'if then than so but not no yes you your we our i me us my one two three four five more most '
    + 'new used using make made making take took taken get got getting also just like such other'
  ).split(/\s+/));
  function _tokens(text) {
    return String(text || '').toLowerCase().replace(/[^a-z0-9\s]+/g, ' ').split(/\s+/).filter(function (w) { return w && w.length >= 4 && !_STOP.has(w); });
  }
  function _flagFabricatedBullets(resume, tailor) {
    if (!tailor || !Array.isArray(tailor.bulletSuggestions) || !resume) return;
    var resumeVocab = new Set(_tokens(_resumeToText(resume)));
    // Reduce false positives by adding simple stem variants (-s, -ed, -ing).
    var stems = new Set();
    resumeVocab.forEach(function (w) {
      stems.add(w);
      if (w.length > 4) {
        if (w.endsWith('s')) stems.add(w.slice(0, -1));
        if (w.endsWith('ed')) stems.add(w.slice(0, -2));
        if (w.endsWith('ing')) stems.add(w.slice(0, -3));
      }
    });
    // Apply the same evidence check to the tailored summary. Fabricated
    // phrases like "led engineer collaboration on test plans" typically
    // appear in summaries, not just bullets.
    if (tailor.summary) {
      var sumWords = _tokens(tailor.summary);
      var sumUnsupported = 0;
      sumWords.forEach(function (w) {
        if (!stems.has(w) && !stems.has(w.replace(/s$/, '')) && !stems.has(w.replace(/ed$/, '')) && !stems.has(w.replace(/ing$/, ''))) sumUnsupported++;
      });
      var sumRatio = sumWords.length ? sumUnsupported / sumWords.length : 0;
      if (sumRatio >= 0.3 || sumUnsupported >= 6) {
        tailor._summaryUnverified = true;
      }
    }
    tailor.bulletSuggestions.forEach(function (b) {
      if (!b || !b.after) return;
      var words = _tokens(b.after);
      if (!words.length) return;
      var unsupported = 0, total = 0;
      words.forEach(function (w) {
        total++;
        if (!stems.has(w) && !stems.has(w.replace(/s$/, '')) && !stems.has(w.replace(/ed$/, '')) && !stems.has(w.replace(/ing$/, ''))) {
          unsupported++;
        }
      });
      var ratio = total ? unsupported / total : 0;
      // >=35% unsupported content-words OR >=5 completely novel words signals
      // the bullet is introducing claims the resume doesn't back.
      if (ratio >= 0.35 || unsupported >= 5) {
        b._unverified = true;
        b._unverifiedCount = unsupported;
      }
    });
  }
  var _lastPacket = null;
  function render(d) {
    _flagFabricatedBullets(readResume(), d.tailor);
    var _imp = _atsImprove(readResume(), d, (els.jd.value || '').trim());
    var left = scorecardHTML(d, _imp);
    var right = contentHTML(d, _imp);
    // A persistent, prominent reviewability notice. The AI can and does
    // pattern-match on the job description and propose achievements the
    // resume does not actually support. The notice frames the output as a
    // draft to verify, not as a certified claim. Apply remains manual.
    var verifyBanner =
      '<div class="ap-verify" style="margin:0 0 14px;padding:12px 14px;border-radius:10px;background:rgba(245,158,11,.1);border:1px solid rgba(245,158,11,.3);color:var(--text);font-size:13px;line-height:1.5;">'
      + '<strong style="color:#f59e0b;">Review before applying.</strong> These are AI suggestions, not verified facts. The model can propose bullets, skills, or cover-letter claims that reflect the job description more than your actual experience. '
      + 'Every proposed bullet is shown next to your original so you can compare, and nothing is written to your resume until you click Apply.'
      + ' Where ' + (_analyzedResumeName ? '<strong>' + esc(_analyzedResumeName) + '</strong>' : 'your resume') + ' does not back up a specific claim, remove or rewrite it before you send anything.'
      + '</div>';
    els.results.innerHTML = verifyBanner + '<div class="ap-scorecard">' + left + '</div><div class="ap-content">' + right + '</div>';
    els.results.classList.add('show');
    wireActions(d);
    // animate the ring
    var f = document.getElementById('ap-ring-fill');
    if (f && d.fit && typeof d.fit.score === 'number') {
      var C = 2 * Math.PI * 38;
      requestAnimationFrame(function () { f.style.strokeDashoffset = String(C * (1 - d.fit.score / 100)); });
    }
    var fails = d.failed || {};
    if (fails.ats || fails.tailor || fails.cover) {
      var miss = []; if (fails.ats) miss.push('fit score'); if (fails.tailor) miss.push('resume tailoring'); if (fails.cover) miss.push('cover letter');
      var note = document.createElement('div'); note.className = 'ap-fail';
      note.textContent = 'The ' + miss.join(' and ') + ' couldn\'t be generated this time, try running again.';
      els.results.querySelector('.ap-content').insertBefore(note, els.results.querySelector('.ap-content').firstChild);
    }
  }

  // ---------- left scorecard ----------
  function scorecardHTML(d, imp) {
    var parts = [];
    parts.push(verdictCard(d, imp));
    parts.push(keywordsCard(d));
    return parts.join('');
  }

  function verdictCard(d, imp) {
    var fit = d.fit || {}, ats = d.ats || {};
    var score = typeof fit.score === 'number' ? fit.score : null;
    var col = ringColor(fit.verdict);
    var C = 2 * Math.PI * 38;
    var ring = score == null ? '' :
      '<div class="ap-ring"><svg viewBox="0 0 100 100" width="72" height="72">'
      + '<circle cx="50" cy="50" r="38" fill="none" stroke="var(--border)" stroke-width="7"/>'
      + '<circle id="ap-ring-fill" cx="50" cy="50" r="38" fill="none" stroke="' + col + '" stroke-width="7" stroke-linecap="round" stroke-dasharray="' + C.toFixed(1) + '" stroke-dashoffset="' + C.toFixed(1) + '" transform="rotate(-90 50 50)" style="transition:stroke-dashoffset .8s var(--ease-out,.4s)"/>'
      + '</svg><div class="ap-ring-num" style="color:' + col + ';">' + score + '</div></div>';
    var bars = '';
    if (ats.breakdown && typeof ats.breakdown === 'object') {
      bars = '<div class="ap-bars">' + [['keywords', 'Keyword match'], ['experience', 'Experience'], ['formatting', 'Formatting'], ['completeness', 'Completeness']].map(function (p) {
        var v = ats.breakdown[p[0]]; if (typeof v !== 'number') v = 0;
        var bc = v >= 75 ? '#22c55e' : v >= 50 ? '#f59e0b' : '#ef4444';
        return '<div><div class="ap-bar-row"><span class="label">' + p[1] + '</span><span class="value">' + v + '</span></div><div class="ap-bar-track"><div class="ap-bar-fill" style="width:' + Math.max(0, Math.min(100, v)) + '%;background:' + bc + ';"></div></div></div>';
      }).join('') + '</div>';
    }
    var deltaHTML = '';
    if (imp && typeof imp.before === 'number' && typeof imp.after === 'number') {
      var delta = imp.after - imp.before;
      deltaHTML = '<div class="ap-ats-delta">'
        + '<span class="ap-ats-num" style="color:var(--muted);">' + imp.before + '</span>'
        + '<span class="ap-ats-arrow">&rarr;</span>'
        + '<span class="ap-ats-num" style="color:#22c55e;">' + imp.after + '</span>'
        + (delta > 0 ? '<span class="ap-ats-badge">+' + delta + '</span>' : '')
        + '</div>';
    }
    return '<div class="ap-card"><h2>Fit verdict</h2>'
      + '<div class="ap-verdict">' + ring
      + '<div class="ap-verdict-text"><div class="ap-verdict-label" style="color:' + col + ';">' + esc(fit.label || 'Assessed') + '</div>'
      + (ats.feedback ? '<div class="ap-verdict-why">' + esc(ats.feedback) + '</div>' : '') + '</div></div>'
      + bars + deltaHTML + '</div>';
  }

  function keywordsCard(d) {
    var matched = (d.tailor && d.tailor.matchedKeywords) || d.matchedKeywords || [];
    var missing = d.missingKeywords || [];
    if (!matched.length && !missing.length) return '';
    var matchedHTML = '';
    if (matched.length) {
      matchedHTML = '<button class="ap-kw-matched" id="ap-kw-toggle" type="button">'
        + '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>'
        + matched.length + ' matched keywords</button>'
        + '<div class="ap-kw-expanded" id="ap-kw-expanded">' + matched.map(function (k) { return '<span class="ap-chip ap-chip-ok">' + esc(k) + '</span>'; }).join('') + '</div>';
    }
    var missingHTML = missing.length
      ? '<div style="font-size:11px;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:.04em;margin-bottom:6px;">Missing (' + missing.length + ')</div>'
        + '<div>' + missing.map(function (k) { return '<span class="ap-chip ap-chip-no">' + esc(k) + '</span>'; }).join('') + '</div>'
        + '<div style="font-size:11px;color:var(--muted);margin-top:8px;line-height:1.4;">Add these where genuinely true for you.</div>'
      : '';
    return '<div class="ap-card"><h2>Keywords</h2>' + missingHTML + matchedHTML + '</div>';
  }

  // ---------- right content column ----------
  function contentHTML(d, imp) {
    var parts = [];
    // Apply-all bar
    // Apply-all counts only grounded suggestions. _unverified ones (both
    // bullets and summary) stay visible for manual review but don't count.
    var allBullets = (d.tailor && d.tailor.bulletSuggestions || []).filter(function (b) { return b && b.after; });
    var bullets = allBullets.filter(function (b) { return !b._unverified; });
    var bulletsSkipped = allBullets.length - bullets.length;
    var hasGroundedSummary = !!(d.tailor && d.tailor.summary && !d.tailor._summaryUnverified);
    var summarySkipped = !!(d.tailor && d.tailor.summary && d.tailor._summaryUnverified);
    var hasChanges = hasGroundedSummary || bullets.length > 0;
    // When EVERYTHING is excluded, surface that explicitly so the user knows
    // why there's no Apply all button -- previous builds silently dropped the
    // bar and left the user wondering what was supposed to happen.
    if (!hasChanges && (bulletsSkipped > 0 || summarySkipped)) {
      var totalSkipped = bulletsSkipped + (summarySkipped ? 1 : 0);
      parts.push('<div class="ap-apply-bar" style="background:rgba(245,158,11,.08);border-color:rgba(245,158,11,.3);">'
        + '<div><div class="ap-ab-text" style="color:#f59e0b;">Nothing auto-applyable</div>'
        + '<div class="ap-ab-sub">All ' + totalSkipped + ' AI suggestion' + (totalSkipped === 1 ? '' : 's') + ' introduced claims not in your resume. Review each one manually below and copy anything that holds up.</div></div>'
        + '<a class="btn btn-ghost btn-sm" href="editor?section=personal">Open editor</a>'
        + '</div>');
    }
    if (hasChanges) {
      var what = (hasGroundedSummary && bullets.length) ? 'summary + ' + bullets.length + ' bullet' + (bullets.length === 1 ? '' : 's')
               : (hasGroundedSummary ? 'summary' : bullets.length + ' bullet' + (bullets.length === 1 ? '' : 's'));
      var skipped = bulletsSkipped + (summarySkipped ? 1 : 0);
      if (skipped > 0) what += ' (' + skipped + ' unverified skipped)';
      parts.push('<div class="ap-apply-bar">'
        + '<div><div class="ap-ab-text">Apply grounded changes to your resume</div><div class="ap-ab-sub">' + what + ' backed by your resume</div></div>'
        + '<button class="btn btn-primary btn-sm" id="ap-apply-tailor">' + (typeof ICON === 'function' ? ICON('check','ico ico-sm') : '') + ' Apply all</button>'
        + '<a class="btn btn-ghost btn-sm" href="editor?section=personal">Open editor</a>'
        + '</div>');
    }
    if (d.tailor) parts.push(tailorCard(d.tailor));
    if (d.coverLetter) parts.push(coverCard(d.coverLetter));
    parts.push(saveCard(d));
    return parts.join('');
  }

  function tailorCard(t) {
    var body = '';
    if (t.summary) {
      var sumWarn = t._summaryUnverified
        ? '<div style="margin:0 0 8px;padding:8px 10px;border-radius:8px;background:rgba(245,158,11,.1);border:1px solid rgba(245,158,11,.35);color:#f59e0b;font-size:11.5px;font-weight:600;line-height:1.4;"><span style="margin-right:4px;">!</span> Introduces claims not in your resume -- edit before applying. Excluded from Apply all.</div>'
        : '';
      body += '<div class="ap-sec-hd">' + (typeof ICON === 'function' ? ICON('doc','ico ico-sm') : '') + ' Tailored summary</div>'
        + '<div class="ap-sec-sub">Rewritten to match the job\'s language</div>'
        + sumWarn
        + '<div class="ap-diff"><div class="ap-diff-label ap-diff-label-new">Tailored</div><div class="ap-diff-after' + (t._summaryUnverified ? ' ap-unverified' : '') + '" id="ap-new-summary" data-unverified="' + (t._summaryUnverified ? '1' : '0') + '">' + esc(t.summary) + '</div></div>';
    }
    var bullets = (t.bulletSuggestions || []).filter(function (b) { return b && b.after; });
    if (bullets.length) {
      body += '<div class="ap-sec-hd" style="margin-top:16px;">' + (typeof ICON === 'function' ? ICON('clipboard','ico ico-sm') : '') + ' Bullet rewrites</div>'
        + '<div class="ap-sec-sub">Your original on the left, tailored on the right</div>';
      body += bullets.map(function (b) {
        var warn = b._unverified
          ? '<div class="ap-bullet-warn" style="grid-column:1/-1;margin-bottom:6px;padding:8px 10px;border-radius:8px;background:rgba(245,158,11,.1);border:1px solid rgba(245,158,11,.35);color:#f59e0b;font-size:11.5px;font-weight:600;line-height:1.4;"><span style="margin-right:4px;">!</span> Introduces words not in your resume. Review carefully before applying -- excluded from Apply all.</div>'
          : '';
        return '<div class="ap-bullet-diff' + (b._unverified ? ' ap-bullet-unverified' : '') + '">'
          + warn
          + (b.before ? '<div class="ap-bullet-side ap-bullet-old">' + esc(b.before) + '</div>' : '<div class="ap-bullet-side ap-bullet-old" style="color:var(--muted);font-style:italic;">New bullet</div>')
          + '<div class="ap-bullet-side ap-bullet-new">' + esc(b.after) + '</div></div>';
      }).join('');
    }
    if (t.emphasize && t.emphasize.length) {
      body += '<div style="margin-top:14px;font-size:12px;font-weight:700;color:var(--muted);margin-bottom:6px;">What to emphasize</div><ul class="ap-list">'
        + t.emphasize.map(function (e) { return '<li><span class="arrow">&rarr;</span><span>' + esc(e) + '</span></li>'; }).join('') + '</ul>';
    }
    return '<div class="ap-card">' + body + '</div>';
  }

  function coverCard(text) {
    return '<div class="ap-card">'
      + '<div class="ap-sec-hd">' + (typeof ICON === 'function' ? ICON('inbox','ico ico-sm') : '') + ' Cover letter draft</div>'
      + '<div class="ap-sec-sub" style="color:#f59e0b;">AI draft -- verify every specific claim against your actual experience before sending. The model can infer skills or collaborations from the job posting that are not in your resume.</div>'
      + '<div class="ap-cover" id="ap-cover-text">' + esc(text) + '</div>'
      + '<div class="ap-actions"><button class="btn btn-secondary btn-sm" id="ap-copy-cover">' + (typeof ICON === 'function' ? ICON('clipboard','ico ico-sm') : '') + ' Copy</button>'
      + '<a class="btn btn-ghost btn-sm" href="cover-letter">Refine in Cover Letter Maker</a></div></div>';
  }

  function saveCard(d) {
    return '<div class="ap-card"><div class="ap-next">'
      + '<div class="ap-next-icon">' + (typeof ICON === 'function' ? ICON('briefcase') : '') + '</div>'
      + '<div class="ap-next-text"><div class="ap-next-title">Save to Job Tracker</div><div class="ap-next-sub">Track this application and get follow-up reminders</div></div>'
      + '<button class="btn btn-primary btn-sm" id="ap-save-job">' + (typeof ICON === 'function' ? ICON('plus','ico ico-sm') : '') + ' Save</button>'
      + '</div></div>';
  }

  function renderRunError() {
    els.results.innerHTML = '<div class="ap-card"><h3>Couldn\'t run Autopilot</h3>'
      + '<p>Something went wrong running the full packet. Please try again in a moment.</p></div>';
    els.results.classList.add('show');
  }

  // ---------- apply tailored content to the saved resume ----------
  function _normLine(s) {
    return String(s == null ? '' : s).toLowerCase()
      .replace(/^\s*[•\-\*•▪›→◦●·]\s*/, '')
      .replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  }
  function _toks(s) { return _normLine(s).split(' ').filter(function (w) { return w.length > 2; }); }
  function _jaccard(a, b) {
    var ta = _toks(a), tb = _toks(b); if (!ta.length || !tb.length) return 0;
    var sa = {}; ta.forEach(function (w) { sa[w] = 1; });
    var sb = {}, inter = 0; tb.forEach(function (w) { if (!sb[w]) { sb[w] = 1; if (sa[w]) inter++; } });
    var uni = Object.keys(sa).length + Object.keys(sb).length - inter;
    return uni ? inter / uni : 0;
  }
  function _applyTailoredBullets(resume, suggestions) {
    if (!resume || !Array.isArray(resume.experience) || !Array.isArray(suggestions)) return 0;
    var used = {}, applied = 0;
    suggestions.forEach(function (sug) {
      if (!sug || !sug.after) return;
      var probe = (sug.before && sug.before.trim()) ? sug.before : sug.after;
      var best = null, bestScore = 0;
      resume.experience.forEach(function (exp, ei) {
        String(exp.description || '').split('\n').forEach(function (line, li) {
          var key = ei + ':' + li;
          if (used[key] || !line.trim()) return;
          var sc = _jaccard(probe, line);
          if (sc > bestScore) { bestScore = sc; best = { ei: ei, li: li, key: key }; }
        });
      });
      if (best && bestScore >= 0.45) {
        var exp = resume.experience[best.ei];
        var lines = String(exp.description || '').split('\n');
        var marker = (lines[best.li].match(/^\s*[•\-\*•▪›→◦●·]\s*/) || [''])[0];
        lines[best.li] = marker + sug.after;
        exp.description = lines.join('\n');
        used[best.key] = true; applied++;
      }
    });
    return applied;
  }

  // ---------- actions ----------
  function wireActions(d) {
    // Keywords toggle
    var kwToggle = document.getElementById('ap-kw-toggle');
    if (kwToggle) kwToggle.addEventListener('click', function () {
      var exp = document.getElementById('ap-kw-expanded');
      if (exp) { exp.classList.toggle('show'); this.classList.toggle('open'); }
    });

    var applyBtn = document.getElementById('ap-apply-tailor');
    if (applyBtn) applyBtn.addEventListener('click', function () {
      // Apply has to target the SAME resume we analyzed. Two safety nets:
      //   1. _analyzedResumeId: the hf_resumes id captured at run time.
      //   2. _analyzedResumeFingerprint: content hash so we can identify
      //      the resume even if its id got reassigned somehow.
      // If the active resume changed between Run and Apply (user switched
      // resumes in another tab), we patch ONLY the analyzed entry's slot
      // in the list -- never the active hf_resume, which now refers to a
      // different document the user is looking at.
      var currentActiveId = _activeResumeId();
      var targetId = _analyzedResumeId || '';
      var r = null;
      var activeChanged = !!(_analyzedResumeId && currentActiveId && _analyzedResumeId !== currentActiveId);

      // Locate the analyzed resume in the list by id first, then by fingerprint
      // as a defensive fallback (handles edge cases like list migration).
      function _findAnalyzedInList() {
        try {
          var list = JSON.parse(localStorage.getItem('hf_resumes') || '[]');
          if (!Array.isArray(list)) return null;
          for (var i = 0; i < list.length; i++) {
            if (list[i] && String(list[i].id) === String(targetId)) return { list: list, idx: i };
          }
          if (_analyzedResumeFingerprint) {
            for (var j = 0; j < list.length; j++) {
              if (list[j] && _resumeFingerprint(list[j].resume) === _analyzedResumeFingerprint) return { list: list, idx: j };
            }
          }
        } catch (e) {}
        return null;
      }

      if (activeChanged) {
        var found = _findAnalyzedInList();
        if (!found) { if (window.toast) toast('The resume Autopilot analyzed (' + (_analyzedResumeName || 'this document') + ') is no longer available. Re-run Autopilot on the current resume.', { type: 'error', duration: 5500 }); return; }
        r = JSON.parse(JSON.stringify(found.list[found.idx].resume));
      } else {
        r = readResume();
        // Extra safety: even when active didn't change, verify the current
        // hf_resume still matches what we analyzed. If a storage event from
        // another tab changed hf_resume in place, abort rather than apply
        // changes to a resume the user didn't see tailored.
        if (_analyzedResumeFingerprint && _resumeFingerprint(r) !== _analyzedResumeFingerprint) {
          var found2 = _findAnalyzedInList();
          if (!found2) { if (window.toast) toast('The active resume changed since Autopilot ran, and the original (' + (_analyzedResumeName || 'this document') + ') is no longer accessible. Re-run on the current resume.', { type: 'error', duration: 5500 }); return; }
          r = JSON.parse(JSON.stringify(found2.list[found2.idx].resume));
          activeChanged = true;   // write-only-to-list path below
        }
      }
      if (!r) return;
      var changed = [];
      var el = document.getElementById('ap-new-summary');
      // Skip the summary from auto-apply when it's been flagged unverified.
      // The user can still copy it manually.
      if (el && el.textContent.trim() && el.getAttribute('data-unverified') !== '1') {
        r.personal = r.personal || {};
        r.personal.summary = el.textContent.trim();
        changed.push('summary');
      }
      // Apply-all only applies grounded bullets. Unverified ones stay in the
      // UI with a warning so the user can review them one by one.
      var sug = ((d.tailor && d.tailor.bulletSuggestions) || []).filter(function (b) { return b && !b._unverified; });
      var n = _applyTailoredBullets(r, sug);
      if (n) changed.push(n + ' bullet' + (n === 1 ? '' : 's'));
      if (!changed.length) { if (window.toast) toast('Nothing matched to apply, edit in the editor instead.', { type: 'warn' }); return; }
      r.updatedAt = Date.now();
      // When the user is no longer on the analyzed resume, only patch its
      // list entry -- do not clobber the active hf_resume with a different
      // resume's data.
      var ok;
      if (activeChanged) {
        try {
          var list2 = JSON.parse(localStorage.getItem('hf_resumes') || '[]');
          var idx2 = -1;
          for (var k = 0; k < list2.length; k++) { if (list2[k] && String(list2[k].id) === String(targetId)) { idx2 = k; break; } }
          if (idx2 >= 0) { list2[idx2].resume = JSON.parse(JSON.stringify(r)); list2[idx2].updatedAt = r.updatedAt; localStorage.setItem('hf_resumes', JSON.stringify(list2)); ok = true; }
        } catch (e) { ok = false; }
      } else {
        ok = _persistResumeToSlotAndList(r, targetId);
      }
      if (!ok) { if (window.toast) toast('Could not save', { type: 'error' }); return; }
      applyBtn.textContent = 'Applied'; applyBtn.disabled = true;
      var unmatched = sug.length - n;
      var label = _analyzedResumeName ? ' to ' + _analyzedResumeName : '';
      // Deep-link straight to the Personal section (where the summary lives),
      // not to the editor root which loads the dashboard. Also pre-select the
      // analyzed resume as active so the editor opens on the right document
      // even if the user is currently viewing a different one.
      if (activeChanged && targetId) {
        try { localStorage.setItem('hf_active_id', String(targetId)); } catch (e) {}
      }
      var openHref = 'editor?section=personal';
      var openLink = ' <a href="' + openHref + '" style="color:var(--accent);font-weight:600;text-decoration:underline;">Open ' + (_analyzedResumeName || 'editor') + '</a>';
      // esc() for the dynamic resume-name portion so a crafted resume name
      // cannot inject markup into the HTML-rendered toast.
      var safeName = _analyzedResumeName ? esc(_analyzedResumeName) : '';
      var safeLabel = safeName ? ' to ' + safeName : '';
      var msg = 'Applied ' + esc(changed.join(' + ')) + safeLabel + '.'
        + (unmatched > 0 ? ' ' + unmatched + ' rewrite' + (unmatched === 1 ? '' : 's') + " didn't auto-match, add " + (unmatched === 1 ? 'it' : 'them') + ' in the editor.' : '')
        + ' <a href="' + openHref + '" style="color:var(--accent);font-weight:600;text-decoration:underline;">Open ' + (safeName || 'editor') + '</a>';
      if (window.toast) toast(msg, { type: unmatched > 0 ? 'warn' : 'success', duration: 6000, html: true });
    });

    var copyBtn = document.getElementById('ap-copy-cover');
    if (copyBtn) copyBtn.addEventListener('click', function () {
      var el = document.getElementById('ap-cover-text'); if (!el) return;
      navigator.clipboard.writeText(el.textContent).then(function () {
        copyBtn.textContent = 'Copied'; setTimeout(function () { copyBtn.innerHTML = (typeof ICON === 'function' ? ICON('clipboard','ico ico-sm') : '') + ' Copy'; }, 2000);
      }).catch(function () { if (window.toast) toast('Copy failed', { type: 'error' }); });
    });

    var saveBtn = document.getElementById('ap-save-job');
    if (saveBtn) saveBtn.addEventListener('click', function () {
      var role = (els.role.value || '').trim(), company = (els.company.value || '').trim();
      if (!role && !company) { if (window.toast) toast('Add a role and company above to save this job', { type: 'warn' }); return; }
      var jobs; try { jobs = JSON.parse(localStorage.getItem('hf_jobs') || '[]'); if (!Array.isArray(jobs)) jobs = []; } catch (e) { jobs = []; }
      var now = Date.now();
      jobs.unshift({ id: now, addedAt: now, statusAt: now, title: role || 'Role', company: company || 'Company', location: '', status: 'Saved',
        jd: (els.jd.value || '').trim().slice(0, 8000),
        notes: 'Added by Autopilot' + (d.fit && typeof d.fit.score === 'number' ? ' - fit ' + d.fit.score + '/100' : '') });
      try { localStorage.setItem('hf_jobs', JSON.stringify(jobs)); if (window.HFJobsSync) HFJobsSync.push(); } catch (e) { if (window.toast) toast('Could not save', { type: 'error' }); return; }
      saveBtn.textContent = 'Saved'; saveBtn.disabled = true;
      if (window.toast) toast('Saved to Job Tracker', { type: 'success' });
    });
  }

  // ---------- account center ----------
  window.signOut = function () { ['hf_token', 'hf_email', 'hf_resume', 'hf_jobs', 'hf_jobs_ts', 'hf_ai_results', 'hf_welcome', 'hf_profile'].forEach(function (k) { localStorage.removeItem(k); }); location.href = '/'; };
  window.toggleAcctMenu = function (e) { if (e) e.stopPropagation(); var m = document.getElementById('acct-menu'); if (!m) return; if (m.hasAttribute('hidden')) { m.removeAttribute('hidden'); var t = document.getElementById('acct-trigger'); if (t) t.setAttribute('aria-expanded', 'true'); document.getElementById('acct-center').classList.add('open'); } else { closeAcctMenu(); } };
  window.closeAcctMenu = function () { var m = document.getElementById('acct-menu'); if (!m || m.hasAttribute('hidden')) return; m.setAttribute('hidden', ''); var t = document.getElementById('acct-trigger'); if (t) t.setAttribute('aria-expanded', 'false'); var c = document.getElementById('acct-center'); if (c) c.classList.remove('open'); };
  document.addEventListener('click', function (e) { var c = document.getElementById('acct-center'); if (c && !c.contains(e.target)) closeAcctMenu(); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeAcctMenu(); });
  function hydrateAccount() {
    var email = (window.CURRENT_USER && CURRENT_USER.email) || localStorage.getItem('hf_email') || '';
    var initials = email ? email.trim().charAt(0).toUpperCase() : 'A';
    ['acct-avatar', 'acct-avatar-lg'].forEach(function (id) { var el = document.getElementById(id); if (el) el.textContent = initials; });
    var emEl = document.getElementById('acct-email'); if (emEl) emEl.textContent = email || 'Account';
    var admin = (typeof isAdmin === 'function' && isAdmin());
    var plEl = document.getElementById('acct-plan-label'); if (plEl) plEl.textContent = admin ? 'Admin - full access' : 'Everything free';
    var pill = document.getElementById('plan-pill');
    if (pill) pill.innerHTML = admin ? '<span class="pill success">Admin</span>' : '';
  }

  // ---------- boot ----------
  refreshResumeNote();
  // Mount shared active-resume strip once the component JS is on page.
  // active-resume.js is loaded with `defer`, so it may arrive after this
  // IIFE. After it loads, re-run refreshResumeNote so the inline "Resume
  // loaded <name>" falls back to the shared name chain instead of the
  // generic "Untitled resume" fallback.
  var _stripMounted = false;
  function _stripUp() {
    if (_stripMounted) return true;
    if (!(window.ApplioActiveResume && typeof window.ApplioActiveResume.mount === 'function')) return false;
    _stripMounted = true;
    try { window.ApplioActiveResume.mount('active-resume-strip'); } catch (e) {}
    try { refreshResumeNote(); } catch (e) {}
    // Preserve job description + Role/Company/Tone across resume switch.
    // outputKey is 'ap-results' -- generated output triggers a stale
    // banner (guarded in active-resume.js against empty/skeleton states).
    try {
      window.ApplioActiveResume.registerDraft({
        scope: 'autopilot',
        inputs: ['#ap-jd', '#ap-role', '#ap-company', '#ap-tone'],
        outputKey: 'ap-results',
        // The packet is scored against the resume it was made from, so it is
        // only re-shown for that resume (carryStale: false).
        output: {
          get: function () { return _lastPacket; },
          set: function (d) { _lastPacket = d; render(d); },
          carryStale: false
        }
      });
    } catch (_) {}
    return true;
  }
  if (!_stripUp()) {
    window.addEventListener('DOMContentLoaded', _stripUp);
    setTimeout(_stripUp, 300);
  }
  hydrateAccount();
  if (typeof loadCurrentUser === 'function') { Promise.resolve(loadCurrentUser()).then(hydrateAccount).catch(function () {}); }
})();
