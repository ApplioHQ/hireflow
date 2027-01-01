// Job search page: filters, honest dates and pay provenance, grounded listing
// signals, rough resume keyword overlap, and save to the job tracker (hf_jobs).
// Pure helpers are exported as ApplioJobSearch for node tests; the page wiring
// only runs when #search-form exists.
(function (g) {
  'use strict';
  var DAY = 86400000;
  var SOURCE = { adzuna: 'Adzuna', jsearch: 'JSearch' };
  var SYM = { USD: '$', GBP: '£', EUR: '€', CAD: 'CA$', AUD: 'A$', INR: '₹', SGD: 'S$', NZD: 'NZ$', BRL: 'R$', MXN: 'MX$', CHF: 'CHF ', PLN: 'PLN ', ZAR: 'R' };
  var PER = { HOUR: '/hr', DAY: '/day', WEEK: '/wk', MONTH: '/mo', YEAR: '/yr' };
  var STALE_DAYS = 30;

  function sourceLabel(s) { return SOURCE[s] || ''; }

  function ageInfo(created, now) {
    var t = created ? Date.parse(created) : NaN;
    if (isNaN(t)) return { unknown: true, days: null, text: 'Date unknown', exact: '' };
    var days = Math.max(0, Math.floor(((now || Date.now()) - t) / DAY));
    var exact = new Date(t).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
    var text = days === 0 ? 'Posted today' : days === 1 ? 'Posted 1 day ago'
      : days <= 60 ? 'Posted ' + days + ' days ago' : 'Posted ' + exact + ' (' + days + ' days ago)';
    return { unknown: false, days: days, text: text, exact: exact };
  }

  function formatPay(j) {
    var min = Number(j.salary_min) || 0, max = Number(j.salary_max) || 0;
    if (!min && !max) return null;
    var sym = SYM[j.currency] || ((j.currency || '') + ' ');
    var fmt = function (n) { return sym + Math.round(n).toLocaleString('en-US'); };
    var text = (min && max && min !== max) ? fmt(min) + ' - ' + fmt(max) : fmt(min || max);
    text += PER[String(j.salary_period || '').toUpperCase()] || '';
    var estimated = j.salary_source === 'estimated';
    var src = sourceLabel(j.source);
    return {
      text: text,
      estimated: estimated,
      label: estimated ? 'Estimated' + (src ? ' by ' + src : '') : 'Listed pay',
      detail: estimated ? (src || 'The provider') + ' estimated this pay; it is not from the job ad.'
        : 'Pay as listed in the job posting' + (src ? ' (via ' + src + ')' : '') + '.'
    };
  }

  function _norm(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); }
  // Indexes of listings that repeat an earlier one on the same page (same title,
  // company and location).
  function duplicateIndexes(results) {
    var seen = {}, dup = {};
    (results || []).forEach(function (j, i) {
      var k = _norm(j.title) + '|' + _norm(j.company) + '|' + _norm(j.location);
      if (seen[k]) dup[i] = true; else seen[k] = true;
    });
    return dup;
  }

  // Signals come only from fields the provider returned; nothing is scored.
  function signals(j, opts) {
    opts = opts || {};
    var out = [];
    var age = ageInfo(j.created, opts.now);
    if (!age.unknown && age.days > STALE_DAYS) out.push({ level: 'warn', text: 'Posted ' + age.days + ' days ago, it may already be filled or closed' });
    if (age.unknown) out.push({ level: 'info', text: 'The source did not give a posting date' });
    if (!String(j.company || '').trim()) out.push({ level: 'warn', text: 'No company name listed' });
    if (j.salary_source === 'estimated') out.push({ level: 'info', text: 'Pay is an estimate, not from the ad' });
    if (opts.duplicate) out.push({ level: 'info', text: 'Repeats another listing on this page' });
    var scan = opts.scan || g.scanJDRedFlags;
    if (typeof scan === 'function' && j.description) {
      var r = scan(String(j.description)) || {};
      (r.flags || []).forEach(function (f) {
        out.push({ level: f.severity === 'red' ? 'warn' : 'info', text: 'Snippet mentions: ' + f.title.replace(/"/g, '') });
      });
    }
    return out;
  }

  function resumeToText(r) {
    r = r || {};
    var out = [], p = r.personal || {};
    if (p.summary) out.push(p.summary);
    if (r.summary) out.push(r.summary);
    (r.experience || []).forEach(function (e) { out.push([e.title, e.company].filter(Boolean).join(' ')); if (e.description) out.push(e.description); });
    (r.education || []).forEach(function (e) { out.push([e.degree, e.field, e.school].filter(Boolean).join(' ')); });
    ((r.skills && r.skills.categories) || []).forEach(function (c) { if (c.items && c.items.length) out.push(c.items.join(', ')); });
    (r.projects || []).forEach(function (pr) { out.push([pr.name, pr.tech, pr.description].filter(Boolean).join(' ')); });
    return out.join('\n');
  }

  // Rough keyword overlap between the saved resume and a short listing snippet.
  // Not a fit score: the snippet is only the first ~300 characters of the ad.
  function keywordOverlap(resumeText, snippet, engine) {
    engine = engine || g.AtsEngine;
    if (!engine || !resumeText || !snippet || String(snippet).length < 40) return null;
    var s = engine.score(resumeText, snippet);
    var matched = s.matchedKeywords || [], missing = s.missingKeywords || [];
    if (matched.length + missing.length < 3) return null;
    return { matched: matched, missing: missing, total: matched.length + missing.length };
  }

  var FILTER_NOTES = {
    days: {
      local: 'Posted date: applied by Applio to this page of JSearch results.',
      unsupported: 'Posted date: JSearch only returns jobs from the last 30 days, so "Any time" cannot be applied.'
    },
    distance: { unsupported: 'Distance: JSearch does not support it, so it was not applied. Your location is still part of the search.' },
    salary_min: {
      provider: 'Minimum pay: applied by Adzuna, which may count its own pay estimates.',
      local: 'Minimum pay: applied by Applio to this page. Jobs that do not list pay are hidden; hourly pay is counted at 40 hours a week.'
    },
    remote: {
      keyword: 'Remote only: Adzuna has no remote field, so this matches the word "remote" in the title, location or snippet.',
      local: 'Remote only: uses JSearch\'s remote flag for each listing.'
    },
    sort: { local: 'Newest first: sorts this page of JSearch results only.' }
  };
  function filterNotes(data) {
    var out = [], f = (data && data.filters) || {};
    Object.keys(FILTER_NOTES).forEach(function (k) { var n = FILTER_NOTES[k][f[k]]; if (n) out.push(n); });
    if (data && data.filtered_out) out.push(data.filtered_out + ' listing' + (data.filtered_out === 1 ? ' on this page was' : 's on this page were') + ' hidden by your filters.');
    return out;
  }

  // Same record shape as the tracker's own form (jobs.html saveJob), plus the
  // listing's link, posting date and source.
  function trackerRecord(j, id, now) {
    var age = ageInfo(j.created, now);
    var src = sourceLabel(j.source);
    var notes = [];
    if (j.url) notes.push('Link: ' + j.url);
    notes.push((age.unknown ? 'Posting date unknown' : 'Posted ' + age.exact) + (src ? ' (found via ' + src + ')' : ''));
    if (j.description) notes.push('Description below is a short snippet; paste the full posting for better tailoring.');
    return {
      id: id, addedAt: now, statusAt: now,
      title: j.title || 'Untitled role', company: j.company || 'Company not listed', location: j.location || '',
      status: 'Saved', notes: notes.join('\n'), jd: String(j.description || '').slice(0, 8000),
      url: j.url || '', postedAt: age.unknown ? '' : new Date(Date.parse(j.created)).toISOString(), source: j.source || ''
    };
  }
  function isSaved(jobs, j) {
    return (jobs || []).some(function (x) {
      return x && ((j.url && x.url === j.url) || (_norm(x.title) === _norm(j.title) && _norm(x.company) === _norm(j.company || 'Company not listed') && x.source === j.source));
    });
  }

  g.ApplioJobSearch = { ageInfo: ageInfo, formatPay: formatPay, duplicateIndexes: duplicateIndexes, signals: signals,
    resumeToText: resumeToText, keywordOverlap: keywordOverlap, filterNotes: filterNotes, trackerRecord: trackerRecord, isSaved: isSaved };

  if (typeof document === 'undefined' || !document.getElementById('search-form')) return;

  // ---------- page ----------
  var API = g.HIREFLOW_CONFIG ? g.HIREFLOW_CONFIG.API_URL : '';
  var form = document.getElementById('search-form');
  var area = document.getElementById('results-area');
  var btn = document.getElementById('search-btn');
  var live = document.getElementById('js-live');
  var el = function (id) { return document.getElementById(id); };
  var TOKEN = ''; try { TOKEN = localStorage.getItem('hf_token') || ''; } catch (e) {}
  var lastData = null, currentPage = 1, searched = false, seq = 0, filterTimer = 0;

  var resumeText = '';
  try { resumeText = resumeToText(JSON.parse(localStorage.getItem('hf_resume') || '{}')); } catch (e) {}
  if (resumeText.replace(/\s/g, '').length < 40) resumeText = '';

  var pulled = !TOKEN || !g.HFJobsSync, pullWaiters = [];
  if (!pulled) g.HFJobsSync.pull(function () { pulled = true; pullWaiters.splice(0).forEach(function (fn) { fn(); }); });

  function readJobs() { try { var a = JSON.parse(localStorage.getItem('hf_jobs') || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; } }
  var _lastId = 0;
  function uid() { var n = Date.now(); _lastId = n > _lastId ? n : _lastId + 1; return _lastId; }

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; }); }
  function announce(msg) { if (live) { live.textContent = ''; setTimeout(function () { live.textContent = msg; }, 30); } }

  function syncDistance() {
    var hasLoc = !!el('loc').value.trim();
    el('f-distance').disabled = !hasLoc;
    el('f-distance-hint').hidden = hasLoc;
  }

  function card(j, i, dup) {
    var pay = formatPay(j);
    var age = ageInfo(j.created);
    var src = sourceLabel(j.source);
    var sig = signals(j, { duplicate: !!dup[i] });
    var h = '<article class="js-card" aria-labelledby="js-t' + i + '">';
    h += '<div class="js-card-top"><h3 class="js-title" id="js-t' + i + '">' + esc(j.title) + '</h3>';
    if (pay) h += '<div class="js-pay' + (pay.estimated ? ' est' : '') + '"><span class="js-salary">' + (pay.estimated ? '~' : '') + esc(pay.text) + '</span><span class="js-pay-src" title="' + esc(pay.detail) + '">' + esc(pay.label) + '</span></div>';
    h += '</div>';
    h += '<div class="js-company">' + (j.company ? esc(j.company) : '<span class="js-muted">Company not listed</span>') + '</div>';
    h += '<div class="js-loc"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg>' + esc(j.location || 'Location not listed') + '</div>';
    h += '<div class="js-dates"><span class="js-age' + (!age.unknown && age.days > STALE_DAYS ? ' old' : '') + '"' + (age.exact ? ' title="' + esc(age.exact) + '"' : '') + '>' + esc(age.text) + '</span>';
    if (src) h += '<span class="js-src">via ' + esc(src) + (j.publisher ? ' from ' + esc(j.publisher) : '') + '</span>';
    h += '</div>';
    if (j.description) h += '<p class="js-desc">' + esc(j.description) + '...</p>';
    if (sig.length) {
      h += '<ul class="js-signals" aria-label="Listing notes">';
      sig.forEach(function (s) { h += '<li class="js-sig ' + s.level + '">' + esc(s.text) + '</li>'; });
      h += '</ul>';
    }
    var ov = resumeText ? keywordOverlap(resumeText, j.description) : null;
    if (ov) {
      h += '<details class="js-overlap"><summary>Rough keyword overlap with your resume: ' + ov.matched.length + ' of ' + ov.total + ' terms in this snippet</summary>';
      h += '<p>Compares your saved resume with the short snippet above only. It is not a fit score.</p>';
      if (ov.matched.length) h += '<p><b>In your resume:</b> ' + esc(ov.matched.join(', ')) + '</p>';
      if (ov.missing.length) h += '<p><b>Not found:</b> ' + esc(ov.missing.join(', ')) + '</p>';
      h += '</details>';
    }
    h += '<div class="js-card-actions">';
    if (j.url) h += '<a class="js-apply" href="' + esc(j.url) + '" target="_blank" rel="noopener noreferrer">Apply<span class="sr-only"> to ' + esc(j.title) + ' (opens in a new tab)</span> →</a>';
    if (TOKEN) {
      var saved = isSaved(readJobs(), j);
      h += '<button type="button" class="js-save" data-i="' + i + '"' + (saved ? ' disabled' : '') + '>' + (saved ? 'Saved to tracker' : 'Save to tracker') + '<span class="sr-only"> ' + esc(j.title) + '</span></button>';
    } else {
      h += '<a class="js-save" href="/login?mode=signup">Sign in to save<span class="sr-only"> ' + esc(j.title) + '</span></a>';
    }
    h += '<a class="js-tailor" href="/editor">Tailor resume to this job →</a>';
    var tags = [j.contract_type, j.contract_time, j.category].filter(Boolean);
    if (tags.length) h += '<div class="js-tags">' + tags.map(function (t) { return '<span class="js-tag">' + esc(t) + '</span>'; }).join('') + '</div>';
    h += '</div></article>';
    return h;
  }

  function renderResults(data) {
    lastData = data;
    var notes = filterNotes(data);
    var src = sourceLabel(data.source);
    if (!data.results || !data.results.length) {
      area.innerHTML = '<div class="js-empty"><h2>No jobs match your search</h2><p>Try broader keywords, a different location, or a wider "Posted" range.</p>' +
        (notes.length ? '<ul class="js-notes">' + notes.map(function (n) { return '<li>' + esc(n) + '</li>'; }).join('') + '</ul>' : '') + '</div>';
      announce('No jobs match your search');
      return;
    }
    var countText = data.source === 'jsearch' ? data.results.length + ' jobs on this page' : (data.total || 0).toLocaleString('en-US') + ' jobs found';
    var html = '<div class="js-meta"><span class="js-count">' + countText + '</span><span class="js-region">' + esc(data.country || '') + (src ? ' · Results from ' + esc(src) : '') + '</span></div>';
    if (notes.length) html += '<ul class="js-notes" aria-label="How your filters were applied">' + notes.map(function (n) { return '<li>' + esc(n) + '</li>'; }).join('') + '</ul>';
    if (!TOKEN) html += '<p class="js-hint">Saving jobs to your tracker needs a free account. Search, filters and Apply links work without one.</p>';
    var dup = duplicateIndexes(data.results);
    html += '<div class="js-results">' + data.results.map(function (j, i) { return card(j, i, dup); }).join('') + '</div>';
    if (data.pages > 1) {
      html += '<nav class="js-pager" aria-label="Result pages">';
      for (var i = 1; i <= data.pages; i++) html += '<button type="button" class="js-page-btn' + (i === data.page ? ' active' : '') + '" data-page="' + i + '"' + (i === data.page ? ' aria-current="page"' : '') + '>' + i + '</button>';
      html += '</nav>';
    }
    area.innerHTML = html;
    announce(countText);
  }

  area.addEventListener('click', function (e) {
    var pb = e.target.closest('.js-page-btn');
    if (pb) { doSearch(parseInt(pb.getAttribute('data-page'), 10)); return; }
    var sb = e.target.closest('button.js-save');
    if (!sb || !lastData) return;
    var j = lastData.results[parseInt(sb.getAttribute('data-i'), 10)];
    if (!j) return;
    sb.disabled = true;
    var save = function () {
      var jobs = readJobs();
      if (!isSaved(jobs, j)) {
        jobs.unshift(trackerRecord(j, uid(), Date.now()));
        try { localStorage.setItem('hf_jobs', JSON.stringify(jobs)); if (g.HFJobsSync) g.HFJobsSync.push(); }
        catch (err) { sb.disabled = false; announce('Could not save, your browser storage may be full'); return; }
      }
      sb.innerHTML = 'Saved to tracker<span class="sr-only"> ' + esc(j.title) + '</span>';
      announce('Saved ' + j.title + ' to your job tracker');
    };
    if (pulled) save(); else pullWaiters.push(save);
  });

  function doSearch(page) {
    var q = el('q').value.trim();
    var loc = el('loc').value.trim();
    if (!q) return;
    currentPage = page || 1; searched = true;
    btn.disabled = true;
    area.setAttribute('aria-busy', 'true');
    area.innerHTML = '<div class="js-loading">Searching jobs...</div>';
    var params = new URLSearchParams({ q: q, page: String(currentPage), days: el('f-days').value, sort: el('f-sort').value });
    if (loc) params.set('location', loc);
    if (loc && el('f-distance').value !== '0') params.set('distance', el('f-distance').value);
    if (el('f-pay').value !== '0') params.set('salary_min', el('f-pay').value);
    if (el('f-remote').checked) params.set('remote', '1');
    var mine = ++seq;   // only the latest search may render
    fetch(API + '/job-search?' + params.toString())
      .then(function (r) { return r.json(); })
      .then(function (data) {
        if (mine !== seq) return;
        btn.disabled = false; area.removeAttribute('aria-busy');
        if (data.error) { area.innerHTML = '<div class="js-empty"><h2>Something went wrong</h2><p>' + esc(data.error) + '</p></div>'; announce(data.error); return; }
        renderResults(data);
        window.scrollTo({ top: area.offsetTop - 80, behavior: 'smooth' });
      })
      .catch(function () {
        if (mine !== seq) return;
        btn.disabled = false; area.removeAttribute('aria-busy');
        area.innerHTML = '<div class="js-empty"><h2>Connection error</h2><p>Check your internet and try again.</p></div>';
        announce('Connection error');
      });
  }

  form.addEventListener('submit', function (e) { e.preventDefault(); clearTimeout(filterTimer); doSearch(1); });
  el('loc').addEventListener('input', syncDistance);
  ['f-days', 'f-sort', 'f-distance', 'f-pay', 'f-remote'].forEach(function (id) {
    // Short debounce so adjusting several filters runs one search, not one per control.
    el(id).addEventListener('change', function () {
      if (!searched) return;
      clearTimeout(filterTimer);
      filterTimer = setTimeout(function () { doSearch(1); }, 400);
    });
  });

  var up = new URLSearchParams(location.search);
  if (up.get('location')) el('loc').value = up.get('location');
  syncDistance();
  if (up.get('q')) { el('q').value = up.get('q'); doSearch(1); }
})(typeof window !== 'undefined' ? window : globalThis);
