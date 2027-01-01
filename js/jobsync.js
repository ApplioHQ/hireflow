/* jobsync.js, cross-device sync for the job tracker (hf_jobs). One shared module
   used by the tracker, dashboard, autopilot, and editor so a job saved on any device
   shows up everywhere. Last-write-wins by a local timestamp (hf_jobs_ts). Fail-open:
   any network hiccup just leaves local data untouched. Exposes window.HFJobsSync. */
(function () {
  'use strict';
  var API = (window.HIREFLOW_CONFIG && window.HIREFLOW_CONFIG.API_URL) || '';
  var TOKEN = localStorage.getItem('hf_token');

  function localJobs() {
    try { var j = JSON.parse(localStorage.getItem('hf_jobs') || '[]'); return Array.isArray(j) ? j : []; }
    catch (e) { return []; }
  }
  function localTs() { return parseInt(localStorage.getItem('hf_jobs_ts') || '0', 10) || 0; }

  var QUIET_DAYS = 7;
  function localMidnight(t) { var d = new Date(t); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); }

  window.HFJobsSync = {
    // Follow-up state for one job, shared by the tracker, dashboard and nudges.
    // A follow-up date the user set (followUpAt, 'YYYY-MM-DD') wins: due on or after
    // that day for any status but Rejected. Otherwise the original rule applies:
    // Applied/Interviewing with no status change for 7+ days.
    // Returns null, or { due, days, kind: 'date'|'quiet', date? } where days is
    // days past the date (negative = upcoming) or days since the last status change.
    followUp: function (j, now) {
      if (!j) return null;
      now = now || Date.now();
      var m = typeof j.followUpAt === 'string' && j.followUpAt.match(/^(\d{4})-(\d{2})-(\d{2})$/);
      if (m) {
        var day = new Date(+m[1], +m[2] - 1, +m[3]).getTime();
        if (!isNaN(day)) {
          var diff = Math.round((localMidnight(now) - day) / 86400000);
          return { kind: 'date', date: j.followUpAt, days: diff, due: j.status !== 'Rejected' && diff >= 0 };
        }
      }
      if (j.status !== 'Applied' && j.status !== 'Interviewing') return null;
      var days = Math.floor((now - (j.statusAt || j.addedAt || now)) / 86400000);
      return { kind: 'quiet', days: days, due: days >= QUIET_DAYS };
    },

    // Push current local jobs to the cloud (call after any local add/edit/delete).
    push: function () {
      if (!API || !TOKEN) return;
      var ts = Date.now();
      try { localStorage.setItem('hf_jobs_ts', String(ts)); } catch (e) {}
      fetch(API + '/jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + TOKEN },
        body: JSON.stringify({ jobs: localJobs(), updatedAt: ts })
      }).catch(function () {});
    },
    // Pull cloud jobs; if newer than local, adopt them and call onAdopt(true).
    pull: function (onAdopt) {
      onAdopt = onAdopt || function () {};
      if (!API || !TOKEN) { onAdopt(false); return; }
      fetch(API + '/jobs', { headers: { 'Authorization': 'Bearer ' + TOKEN } })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (d) {
          // Jobs saved by a page that never stamped hf_jobs_ts (ts 0) still count as
          // local work: upload them when the cloud is empty, and merge them in by id
          // (never drop them) when adopting a cloud list.
          var mine = localJobs(), lTs = localTs();
          if (!d || !Array.isArray(d.jobs)) {
            if (lTs || (d && d.jobs === null && mine.length)) window.HFJobsSync.push();
            onAdopt(false); return;
          }
          var cloudTs = d.updatedAt || 0;
          if (cloudTs > lTs) {
            var adopt = d.jobs, extra = [];
            if (!lTs && mine.length) {
              var ids = {};
              adopt.forEach(function (j) { if (j && j.id != null) ids[j.id] = 1; });
              extra = mine.filter(function (j) { return j && !ids[j.id]; });
              adopt = extra.concat(adopt);
            }
            try { localStorage.setItem('hf_jobs', JSON.stringify(adopt)); localStorage.setItem('hf_jobs_ts', String(cloudTs)); } catch (e) {}
            if (extra.length) window.HFJobsSync.push();
            onAdopt(true);
          } else {
            if (lTs > cloudTs) window.HFJobsSync.push();   // local newer → update cloud
            onAdopt(false);
          }
        }).catch(function () { onAdopt(false); });
    }
  };
})();
