/* job-capture.js, client-side helpers for the Job Tracker (jobs.html).
   Nothing here fetches the posting: "Add from link" reads only the address itself
   (known applicant-tracking URL patterns) and the text the user pastes, and only
   ever fills fields the user left empty. Also builds .ics follow-up reminders.
   Exposes window.HFJobCapture. */
(function (root) {
  'use strict';

  // Job boards that host many employers: their hostname says nothing about the company.
  var AGGREGATORS = /(^|\.)(linkedin|indeed|glassdoor|ziprecruiter|monster|simplyhired|dice|careerbuilder|google|adzuna|wellfound|angel|builtin|handshake|joinhandshake|usajobs|snagajob|otta|welcometothejungle|hired|idealist|flexjobs|remoteok|weworkremotely|jooble|talent|appliohq)\.[a-z.]+$/i;
  var ACRONYMS = /^(qa|ux|ui|it|hr|sre|ai|ml|vp|seo|rn|lpn|cna|api|cpa|svp|avp|gis|bi|pr|ehs|hvac|erp)$/i;
  var CAREER_SUBDOMAINS = /^(www|careers?|jobs?|boards?|apply|work|join|hiring|talent|recruiting)$/i;

  function cleanUrl(raw) {
    var s = String(raw == null ? '' : raw).trim();
    if (!s || s.length > 2000) return '';
    var u;
    try { u = new URL(s); } catch (e) { return ''; }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
    u.username = ''; u.password = '';
    return u.href;
  }

  function words(slug) {
    var s = decodeURIComponent(String(slug || '')).replace(/[-_+]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!s || /^\d+$/.test(s) || s.length > 90) return '';
    return s.split(' ').map(function (w) {
      if (ACRONYMS.test(w)) return w.toUpperCase();
      if (/[A-Z]/.test(w.slice(1))) return w;                // already cased: ExampleCorp, QA
      return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
    }).join(' ');
  }

  // { url, title, company, source } where title/company are '' when the address
  // does not say. `source` names the pattern used, for the UI hint.
  function parseJobUrl(raw) {
    var url = cleanUrl(raw), out = { url: url, title: '', company: '', source: '' };
    if (!url) return out;
    var u = new URL(url), host = u.hostname.toLowerCase().replace(/^www\./, '');
    var seg = u.pathname.split('/').filter(Boolean);
    var m;
    if (/(^|\.)greenhouse\.io$/.test(host) && seg[0] && seg[0] !== 'embed') {
      out.company = words(seg[0]); out.source = 'Greenhouse';
    } else if (host === 'jobs.lever.co' && seg[0]) {
      out.company = words(seg[0]); out.source = 'Lever';
    } else if (host === 'jobs.ashbyhq.com' && seg[0]) {
      out.company = words(seg[0]); out.source = 'Ashby';
    } else if (host === 'apply.workable.com' && seg[0]) {
      out.company = words(seg[0]); out.source = 'Workable';
    } else if (host === 'jobs.jobvite.com' && seg[0]) {
      out.company = words(seg[0]); out.source = 'Jobvite';
    } else if ((host === 'jobs.smartrecruiters.com' || host === 'careers.smartrecruiters.com') && seg[0]) {
      out.company = words(seg[0]); out.source = 'SmartRecruiters';
      if (seg[1] && (m = seg[1].match(/^\d+-(.+)$/))) out.title = words(m[1]);
    } else if ((m = host.match(/^([a-z0-9-]+)\.wd\d+\.myworkdayjobs\.com$/))) {
      out.company = words(m[1]); out.source = 'Workday';
      var j = seg.indexOf('job');
      var last = j >= 0 ? seg[seg.length - 1] : '';
      if (last && j < seg.length - 1) out.title = words(last.replace(/_[A-Za-z0-9-]+$/, ''));
    } else if ((m = host.match(/^([a-z0-9-]+)\.(bamboohr|recruitee|breezy|applytojob|teamtailor)\.(com|hr)$/))) {
      out.company = words(m[1]); out.source = m[2].charAt(0).toUpperCase() + m[2].slice(1);
      if (m[2] === 'recruitee' && seg[0] === 'o' && seg[1]) out.title = words(seg[1]);
      if (m[2] === 'breezy' && seg[0] === 'p' && seg[1]) out.title = words(seg[1].replace(/^[a-f0-9]+-/, ''));
    } else if (/(^|\.)linkedin\.com$/.test(host) && seg[0] === 'jobs' && seg[1] === 'view' && seg[2] &&
               (m = seg[2].match(/^(.+)-at-(.+)-\d+$/))) {
      out.title = words(m[1]); out.company = words(m[2]); out.source = 'LinkedIn';
    } else if (!AGGREGATORS.test(host) && !/(^|\.)(greenhouse\.io|lever\.co|ashbyhq\.com|myworkdayjobs\.com|workable\.com|smartrecruiters\.com|icims\.com|taleo\.net|successfactors\.com|oraclecloud\.com|jobvite\.com)$/.test(host)) {
      // Company career site (careers.example.com/..., example.com/jobs/...): the
      // registrable name is usually the company. Weakest signal, so it is labelled as such.
      var parts = host.split('.');
      while (parts.length > 2 && CAREER_SUBDOMAINS.test(parts[0])) parts.shift();
      var name = parts.length >= 2 ? parts[parts.length - 2] : '';
      if (/^(co|com|org|net|ac|gov)$/.test(name) && parts.length >= 3) name = parts[parts.length - 3];
      if (name && name.length > 1) { out.company = words(name); out.source = 'website'; }
    }
    return out;
  }

  // Light guess from pasted posting text: a short first line is often the title, and
  // "at Company" / "Company:" lines name the employer. Callers only fill empty fields.
  function guessFromText(text) {
    var out = { title: '', company: '' };
    var lines = String(text || '').split(/\r?\n/).map(function (l) { return l.trim(); }).filter(Boolean);
    if (!lines.length) return out;
    var first = lines[0];
    if (first.length <= 80 && !/[.!?:]$/.test(first) && first.split(/\s+/).length <= 10 && !/^(about|job description|description|overview|responsibilities)\b/i.test(first)) {
      var at = first.match(/^(.+?)\s+(?:at|@)\s+(.+)$/);
      if (at) { out.title = at[1].trim(); out.company = at[2].trim(); }
      else out.title = first;
    }
    if (!out.company) {
      var head = lines.slice(0, 8).join('\n');
      var m = head.match(/^(?:company|employer|organization)\s*:\s*(.{2,60})$/im) ||
              head.match(/\bat\s+([A-Z][\w&.'-]+(?:\s+[A-Z][\w&.'-]+){0,2})/);
      if (m) out.company = m[1].trim().replace(/[.,;]$/, '');
    }
    return out;
  }

  // ---- .ics follow-up reminder ----
  function icsText(s) {
    return String(s == null ? '' : s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
  }
  // RFC 5545 folds content lines longer than 75 octets.
  function fold(line) {
    var out = [], bytes = 0, cur = '', enc = new TextEncoder();
    for (var ch of line) {
      var n = enc.encode(ch).length;
      if (bytes + n > (out.length ? 74 : 75)) { out.push(cur); cur = ''; bytes = 0; }
      cur += ch; bytes += n;
    }
    out.push(cur);
    return out.join('\r\n ');
  }
  function ymd(d) { return d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0'); }
  function utcStamp(t) { return new Date(t).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, ''); }

  // date: 'YYYY-MM-DD'. Returns '' if the date is not valid.
  function buildIcs(job, date, now) {
    var m = String(date || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!job || !m) return '';
    var start = new Date(+m[1], +m[2] - 1, +m[3]);
    if (isNaN(start) || start.getMonth() !== +m[2] - 1) return '';
    var end = new Date(+m[1], +m[2] - 1, +m[3] + 1);
    var what = (job.title || 'Application') + (job.company ? ' at ' + job.company : '');
    var desc = 'Follow up on your ' + (job.status === 'Interviewing' ? 'interview' : 'application') + ' for ' + what + '.';
    var contact = Array.isArray(job.contacts) && job.contacts[0];
    if (contact && (contact.name || contact.email)) desc += '\nContact: ' + [contact.name, contact.role, contact.email].filter(Boolean).join(', ');
    desc += '\nTracked in Applio: https://appliohq.com/jobs';
    var url = cleanUrl(job.url);
    var lines = [
      'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Applio//Job Tracker//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
      'BEGIN:VEVENT',
      'UID:applio-job-' + String(job.id).replace(/[^\w-]/g, '') + '-' + ymd(start) + '@appliohq.com',
      'DTSTAMP:' + utcStamp(now || Date.now()),
      'DTSTART;VALUE=DATE:' + ymd(start),
      'DTEND;VALUE=DATE:' + ymd(end),
      'SUMMARY:' + icsText('Follow up: ' + what),
      'DESCRIPTION:' + icsText(desc)
    ];
    if (url) lines.push('URL:' + url);
    lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:' + icsText('Follow up: ' + what), 'TRIGGER:PT9H', 'END:VALARM', 'END:VEVENT', 'END:VCALENDAR');
    return lines.map(fold).join('\r\n') + '\r\n';
  }

  root.HFJobCapture = { cleanUrl: cleanUrl, parseJobUrl: parseJobUrl, guessFromText: guessFromText, buildIcs: buildIcs };
})(typeof window !== 'undefined' ? window : globalThis);
