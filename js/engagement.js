/* engagement.js -- client-side engagement nudges for Applio.
   Include on any page that loads appshell.js (after it). All features
   self-gate on localStorage state so they never fire on fresh/logged-out users. */

(function () {
  'use strict';

  var API = (window.HIREFLOW_CONFIG && window.HIREFLOW_CONFIG.API_URL) || '';
  function token() { return localStorage.getItem('hf_token'); }
  function logged() { return !!token(); }
  function readJSON(k, fb) { try { var v = JSON.parse(localStorage.getItem(k)); return (v && typeof v === 'object') ? v : fb; } catch (_) { return fb; } }

  // Shared toast-style slide-in prompt
  function slideIn(html, opts) {
    opts = opts || {};
    var el = document.createElement('div');
    el.style.cssText = [
      'position:fixed', opts.left ? 'left:20px' : 'right:20px', 'bottom:20px', 'z-index:9996',
      'width:' + (opts.width || 300) + 'px', 'max-width:calc(100vw - 40px)',
      'background:var(--bg-1)', 'color:var(--text)',
      'border:1px solid var(--border)', 'border-radius:12px',
      'box-shadow:0 10px 30px rgba(0,0,0,.45)', 'padding:16px', 'font-size:13px',
      'opacity:0', 'transform:translateY(16px)',
      'transition:opacity .25s ease, transform .25s ease'
    ].join(';');
    el.innerHTML = html;
    document.body.appendChild(el);
    requestAnimationFrame(function () { el.style.opacity = '1'; el.style.transform = 'translateY(0)'; });
    var timer;
    function dismiss() {
      clearTimeout(timer);
      el.style.opacity = '0'; el.style.transform = 'translateY(16px)';
      setTimeout(function () { el.remove(); }, 260);
    }
    function arm(ms) { clearTimeout(timer); timer = setTimeout(dismiss, ms || 15000); }
    arm(opts.timeout || 15000);
    el.querySelectorAll('[data-eng-close]').forEach(function (b) { b.onclick = dismiss; });
    return { el: el, dismiss: dismiss, arm: arm };
  }

  // =========================================================================
  //  1. Micro-survey after Autopilot results
  // =========================================================================
  function microSurvey() {
    if (typeof location === 'undefined') return;
    if (location.pathname.indexOf('autopilot') === -1) return;
    if (!logged()) return;
    var count = parseInt(localStorage.getItem('hf_ap_runs') || '0', 10);
    localStorage.setItem('hf_ap_runs', String(count + 1));
    if (count < 1) return; // show from 2nd run onward
    // only ask once per 30 days
    var last = parseInt(localStorage.getItem('hf_ap_survey_ts') || '0', 10);
    if (last && (Date.now() - last) < 30 * 864e5) return;

    setTimeout(function () {
      localStorage.setItem('hf_ap_survey_ts', String(Date.now()));
      var q = ['How useful were these results?', 'Did it save you time?', 'Would you use this again?'];
      var pick = q[Math.floor(Math.random() * q.length)];
      var s = slideIn(
        '<div style="position:relative;">' +
        '<button data-eng-close aria-label="Dismiss" style="position:absolute;top:-4px;right:0;background:none;border:none;color:var(--muted);font-size:16px;cursor:pointer;">x</button>' +
        '<div style="font-weight:600;margin-bottom:10px;padding-right:18px;">' + pick + '</div>' +
        '<div style="display:flex;gap:8px;">' +
          '<button data-ms="yes" style="flex:1;cursor:pointer;background:var(--bg-2);border:1px solid var(--border);border-radius:8px;padding:8px;font-size:13px;color:var(--text);">Yes</button>' +
          '<button data-ms="somewhat" style="flex:1;cursor:pointer;background:var(--bg-2);border:1px solid var(--border);border-radius:8px;padding:8px;font-size:13px;color:var(--text);">Somewhat</button>' +
          '<button data-ms="no" style="flex:1;cursor:pointer;background:var(--bg-2);border:1px solid var(--border);border-radius:8px;padding:8px;font-size:13px;color:var(--text);">Not really</button>' +
        '</div></div>',
        { timeout: 20000 }
      );
      s.el.querySelectorAll('[data-ms]').forEach(function (b) {
        b.onclick = function () {
          var val = b.dataset.ms;
          sendSurvey('autopilot_micro', pick, val);
          s.el.innerHTML = '<div style="text-align:center;font-weight:600;padding:6px 0;">Thanks for the feedback!</div>';
          setTimeout(s.dismiss, 2000);
        };
      });
    }, 4000); // wait for results to settle
  }

  function sendSurvey(type, question, answer) {
    var t = token();
    if (!t || !API) return;
    fetch(API + '/feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + t },
      body: JSON.stringify({ rating: answer, message: question, context: type, page: location.pathname })
    }).catch(function () {});
  }

  // =========================================================================
  //  2. "New" badges on dock tools the user hasn't tried
  // =========================================================================
  function newBadges() {
    var seen = readJSON('hf_seen', {});
    var page = (location.pathname || '/').replace(/\.html$/, '').replace(/\/$/, '') || '/';
    // mark current page as seen
    seen[page] = 1;
    try { localStorage.setItem('hf_seen', JSON.stringify(seen)); } catch (_) {}

    // only add badges after user has visited at least 2 pages (not brand new)
    if (Object.keys(seen).length < 2) return;

    var dock = document.querySelector('.app-dock');
    if (!dock) return;

    var items = dock.querySelectorAll('.dock-item');
    items.forEach(function (a) {
      var href = a.getAttribute('href') || '';
      var key = href.replace(/\.html$/, '').replace(/\/$/, '') || '/';
      if (!seen[key] && key !== page) {
        var dot = document.createElement('span');
        dot.style.cssText = 'position:absolute;top:4px;right:4px;width:7px;height:7px;border-radius:50%;background:#6d4dfc;pointer-events:none;';
        dot.className = 'eng-new-dot';
        a.appendChild(dot);
      }
    });
  }

  // =========================================================================
  //  3. Resume staleness nudge
  // =========================================================================
  function stalenessNudge() {
    if (!logged()) return;
    // only on dashboard or editor
    var p = location.pathname || '';
    if (p.indexOf('dashboard') === -1 && p.indexOf('editor') === -1) return;

    var resume = readJSON('hf_resume', null);
    if (!resume) return;

    var lastExport = parseInt(localStorage.getItem('hf_last_export_ts') || '0', 10);
    var lastEdit = parseInt(localStorage.getItem('hf_resume_edit_ts') || '0', 10);
    var ref = Math.max(lastExport, lastEdit);
    if (!ref) return;

    var daysSince = Math.floor((Date.now() - ref) / 864e5);
    if (daysSince < 14) return;

    // only nudge once per 14 days
    var lastNudge = parseInt(localStorage.getItem('hf_stale_nudge_ts') || '0', 10);
    if (lastNudge && (Date.now() - lastNudge) < 14 * 864e5) return;

    setTimeout(function () {
      localStorage.setItem('hf_stale_nudge_ts', String(Date.now()));
      var weeks = Math.floor(daysSince / 7);
      slideIn(
        '<div style="position:relative;">' +
        '<button data-eng-close aria-label="Dismiss" style="position:absolute;top:-4px;right:0;background:none;border:none;color:var(--muted);font-size:16px;cursor:pointer;">x</button>' +
        '<div style="font-weight:600;margin-bottom:6px;padding-right:18px;">Your resume is ' + weeks + ' week' + (weeks === 1 ? '' : 's') + ' old</div>' +
        '<div style="color:var(--muted);font-size:12.5px;margin-bottom:12px;">A quick update keeps you ready for opportunities.</div>' +
        '<a href="/editor" class="btn btn-primary btn-sm btn-block" style="text-decoration:none;text-align:center;">Update resume</a>' +
        '</div>',
        { timeout: 20000 }
      );
    }, 3000);
  }

  // =========================================================================
  //  4. Job tracker follow-up reminders
  // =========================================================================
  function followUpReminders() {
    if (!logged()) return;
    var p = location.pathname || '';
    if (p.indexOf('dashboard') === -1) return;

    var jobs = readJSON('hf_jobs', []);
    if (!Array.isArray(jobs) || !jobs.length) return;

    // find jobs applied 7+ days ago with no interview/offer status
    var now = Date.now();
    var stale = jobs.filter(function (j) {
      if (!j.appliedAt && !j.savedAt) return false;
      var ts = new Date(j.appliedAt || j.savedAt).getTime();
      if (isNaN(ts)) return false;
      var days = (now - ts) / 864e5;
      return days >= 7 && (!j.status || j.status === 'applied' || j.status === 'saved');
    });
    if (!stale.length) return;

    // only remind once per 7 days
    var lastRemind = parseInt(localStorage.getItem('hf_followup_ts') || '0', 10);
    if (lastRemind && (now - lastRemind) < 7 * 864e5) return;

    setTimeout(function () {
      localStorage.setItem('hf_followup_ts', String(now));
      var count = stale.length;
      var first = stale[0];
      var company = first.company || first.title || 'a company';
      var msg = count === 1
        ? 'You applied to ' + company + ' over a week ago.'
        : 'You have ' + count + ' applications from over a week ago.';

      slideIn(
        '<div style="position:relative;">' +
        '<button data-eng-close aria-label="Dismiss" style="position:absolute;top:-4px;right:0;background:none;border:none;color:var(--muted);font-size:16px;cursor:pointer;">x</button>' +
        '<div style="font-weight:600;margin-bottom:6px;padding-right:18px;">Time to follow up?</div>' +
        '<div style="color:var(--muted);font-size:12.5px;margin-bottom:12px;">' + msg + ' Following up can boost your chances.</div>' +
        '<a href="/dashboard#jobs" class="btn btn-primary btn-sm btn-block" style="text-decoration:none;text-align:center;">View job tracker</a>' +
        '</div>',
        { timeout: 20000, left: true }
      );
    }, 5000);
  }

  // =========================================================================
  //  5. NPS pulse after Nth AI use
  // =========================================================================
  function npsPulse() {
    if (!logged()) return;
    var uses = parseInt(localStorage.getItem('hf_ai_uses') || '0', 10);
    // show at 5th use, then every 50 uses
    if (uses < 5) return;
    if (uses !== 5 && uses % 50 !== 0) return;

    // only once per 90 days
    var last = parseInt(localStorage.getItem('hf_nps_ts') || '0', 10);
    if (last && (Date.now() - last) < 90 * 864e5) return;

    setTimeout(function () {
      localStorage.setItem('hf_nps_ts', String(Date.now()));
      var s = slideIn(
        '<div style="position:relative;">' +
        '<button data-eng-close aria-label="Dismiss" style="position:absolute;top:-4px;right:0;background:none;border:none;color:var(--muted);font-size:16px;cursor:pointer;">x</button>' +
        '<div style="font-weight:600;margin-bottom:6px;padding-right:18px;">How likely are you to recommend Applio?</div>' +
        '<div style="color:var(--muted);font-size:12px;margin-bottom:10px;">0 = not likely, 10 = very likely</div>' +
        '<div id="nps-row" style="display:flex;gap:4px;"></div>' +
        '</div>',
        { timeout: 25000, width: 320 }
      );
      var row = s.el.querySelector('#nps-row');
      for (var i = 0; i <= 10; i++) {
        (function (score) {
          var btn = document.createElement('button');
          btn.textContent = score;
          btn.style.cssText = 'flex:1;cursor:pointer;background:var(--bg-2);border:1px solid var(--border);border-radius:6px;padding:6px 0;font-size:12px;color:var(--text);font-weight:600;';
          btn.onclick = function () {
            sendSurvey('nps', 'nps_score', String(score));
            if (score >= 9) {
              s.el.innerHTML = '<div style="text-align:center;padding:6px 0;"><div style="font-weight:600;margin-bottom:6px;">Awesome, thank you!</div><div style="color:var(--muted);font-size:12.5px;">Would you mind sharing a quick testimonial?</div><a href="/feedback" class="btn btn-primary btn-sm btn-block" style="margin-top:8px;text-decoration:none;text-align:center;">Leave a testimonial</a></div>';
              s.arm(10000);
            } else if (score <= 6) {
              s.el.innerHTML = '<div style="text-align:center;padding:6px 0;"><div style="font-weight:600;margin-bottom:6px;">We appreciate the honesty</div><div style="color:var(--muted);font-size:12.5px;">Any specific thing we could improve?</div>' +
                '<textarea id="nps-why" rows="2" placeholder="Optional..." style="width:100%;box-sizing:border-box;margin-top:8px;padding:8px;background:var(--bg-2);border:1px solid var(--border);border-radius:8px;color:var(--text);font-size:12px;font-family:inherit;resize:none;"></textarea>' +
                '<button id="nps-send" class="btn btn-primary btn-sm btn-block" style="margin-top:6px;">Send</button></div>';
              var sendBtn = s.el.querySelector('#nps-send');
              if (sendBtn) sendBtn.onclick = function () {
                var ta = s.el.querySelector('#nps-why');
                sendSurvey('nps_detail', 'nps_' + score, ta ? ta.value.trim() : '');
                s.el.innerHTML = '<div style="text-align:center;font-weight:600;padding:6px 0;">Thanks for helping us improve!</div>';
                setTimeout(s.dismiss, 2000);
              };
              s.arm(30000);
            } else {
              s.el.innerHTML = '<div style="text-align:center;font-weight:600;padding:6px 0;">Thanks for the feedback!</div>';
              setTimeout(s.dismiss, 2000);
            }
          };
          row.appendChild(btn);
        })(i);
      }
    }, 6000);
  }

  // =========================================================================
  //  6. Streak / progress indicator
  // =========================================================================
  function streakIndicator() {
    if (!logged()) return;
    var p = location.pathname || '';
    if (p.indexOf('dashboard') === -1) return;

    var jobs = readJSON('hf_jobs', []);
    if (!Array.isArray(jobs)) return;

    // count jobs applied this month
    var now = new Date();
    var monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
    var thisMonth = jobs.filter(function (j) {
      var ts = new Date(j.appliedAt || j.savedAt || 0).getTime();
      return ts >= monthStart;
    }).length;

    if (thisMonth < 1) return;

    // inject a streak banner at top of dashboard content
    var main = document.querySelector('.dash-content, .dashboard-content, main, .content');
    if (!main) return;
    var existing = document.getElementById('eng-streak');
    if (existing) existing.remove();

    var banner = document.createElement('div');
    banner.id = 'eng-streak';
    banner.style.cssText = 'display:flex;align-items:center;gap:10px;padding:10px 14px;margin-bottom:16px;background:linear-gradient(135deg,rgba(109,77,252,.12),rgba(109,77,252,.04));border:1px solid rgba(109,77,252,.2);border-radius:10px;font-size:13px;color:var(--text);';
    banner.innerHTML =
      '<span style="font-size:20px;">&#127942;</span>' +
      '<div><span style="font-weight:700;">' + thisMonth + ' application' + (thisMonth === 1 ? '' : 's') + '</span> this month' +
      (thisMonth >= 10 ? ' <span style="color:var(--accent,#6d4dfc);font-weight:600;">-- on fire!</span>' : '') +
      '</div>';
    main.insertBefore(banner, main.firstChild);
  }

  // =========================================================================
  //  7. "Resume not exported" re-engagement nudge (48h after last edit)
  // =========================================================================
  function noExportNudge() {
    if (!logged()) return;
    var p = location.pathname || '';
    if (p.indexOf('editor') === -1 && p.indexOf('dashboard') === -1) return;

    var resume = readJSON('hf_resume', null);
    if (!resume) return;

    var lastEdit = parseInt(localStorage.getItem('hf_resume_edit_ts') || '0', 10);
    var lastExport = parseInt(localStorage.getItem('hf_last_export_ts') || '0', 10);
    if (!lastEdit || lastExport >= lastEdit) return;

    var hoursSinceEdit = (Date.now() - lastEdit) / 36e5;
    if (hoursSinceEdit < 48) return;

    // once per 7 days
    var lastNudge = parseInt(localStorage.getItem('hf_noexport_ts') || '0', 10);
    if (lastNudge && (Date.now() - lastNudge) < 7 * 864e5) return;

    setTimeout(function () {
      localStorage.setItem('hf_noexport_ts', String(Date.now()));
      slideIn(
        '<div style="position:relative;">' +
        '<button data-eng-close aria-label="Dismiss" style="position:absolute;top:-4px;right:0;background:none;border:none;color:var(--muted);font-size:16px;cursor:pointer;">x</button>' +
        '<div style="font-weight:600;margin-bottom:6px;padding-right:18px;">Don\'t forget to export!</div>' +
        '<div style="color:var(--muted);font-size:12.5px;margin-bottom:12px;">You edited your resume but haven\'t downloaded it yet.</div>' +
        '<a href="/export" class="btn btn-primary btn-sm btn-block" style="text-decoration:none;text-align:center;">Export resume</a>' +
        '</div>',
        { timeout: 18000 }
      );
    }, 4000);
  }

  // =========================================================================
  //  Track timestamps for staleness / no-export detection
  // =========================================================================
  function trackTimestamps() {
    // track resume edits
    if ((location.pathname || '').indexOf('editor') !== -1) {
      var editTs = localStorage.getItem('hf_resume_edit_ts');
      if (!editTs) localStorage.setItem('hf_resume_edit_ts', String(Date.now()));
      // update on any storage change to hf_resume
      window.addEventListener('storage', function (e) {
        if (e.key === 'hf_resume') localStorage.setItem('hf_resume_edit_ts', String(Date.now()));
      });
    }
    // track exports
    if ((location.pathname || '').indexOf('export') !== -1) {
      var origSetItem = localStorage.setItem;
      // watch for hf_export_count changes (set by tryExport)
      var curCount = localStorage.getItem('hf_export_count');
      var observer = setInterval(function () {
        var now = localStorage.getItem('hf_export_count');
        if (now !== curCount) { curCount = now; localStorage.setItem('hf_last_export_ts', String(Date.now())); }
      }, 2000);
    }
  }

  // =========================================================================
  //  8. AI use counter (increment from outside: window.HFEngagement.trackAI())
  // =========================================================================
  function trackAI() {
    var c = parseInt(localStorage.getItem('hf_ai_uses') || '0', 10);
    localStorage.setItem('hf_ai_uses', String(c + 1));
  }

  // =========================================================================
  //  Init -- run appropriate features for the current page
  // =========================================================================
  function init() {
    if (typeof window === 'undefined') return;
    trackTimestamps();
    newBadges();

    // stagger nudges: only show the highest-priority one
    var nudges = [stalenessNudge, noExportNudge, followUpReminders, npsPulse];
    for (var i = 0; i < nudges.length; i++) {
      try { nudges[i](); } catch (_) {}
    }

    streakIndicator();
  }

  // Expose for external callers
  window.HFEngagement = {
    trackAI: trackAI,
    microSurvey: microSurvey,
    init: init
  };

  // Run on DOMContentLoaded or immediately if already loaded
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
