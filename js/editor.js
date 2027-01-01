// ============ HireFlow Editor ============
const API = window.HIREFLOW_CONFIG.API_URL;

const TOKEN = localStorage.getItem('hf_token');

// Fire-and-forget feature tracking beacon. Never awaited, never blocks UI.
// Silently no-ops for anonymous users (no token = nothing to attribute).
function track(name, meta) {
  if (!TOKEN) return;
  fetch(API + '/track', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + TOKEN },
    body: JSON.stringify({ name, meta }),
  }).catch(() => {});
}
// Anonymous "try it" mode: visitors can build + preview a full resume with NO
// account (everything runs from localStorage). Signing up is only asked for at the
// moments it's actually needed (saving to the cloud, AI features, and export),
// which removes the up-front signup wall that was killing conversion.
const IS_ANON = !TOKEN;

// ---- Default state ----
const DEFAULT_RESUME = {
  template: 'modern',
  customize: {
    accent: '#6d4dfc', font: 'Inter', spacing: 'medium', textSize: 'm', margins: 'Normal', lineHeight: 'normal', bullet: 'dot', headingCase: 'uppercase', paperSize: 'Letter',
    sections: { education:true, experience:true, skills:true, projects:true, certifications:true, awards:true, volunteer:false, publications:false, leadership:true },
    sectionOrder: ['experience','education','skills','projects','certifications','awards','leadership','volunteer','publications']
  },
  personal: { fullName:'', email:'', phone:'', location:'', linkedin:'', github:'', website:'', summary:'' },
  experience: [], education: [], skills: { categories: [] }, projects: [],
  certifications: [], awards: [], leadership: [], volunteer: [], publications: [],
  tailor: { jobDescription:'', tailoredSummary:'' },
  versions: []
};

function _resumeSnapshot(source) {
  const snapshot = structuredClone(source || {});
  delete snapshot.versions;
  return snapshot;
}

// Deep-merge any loaded resume against the default shape so a valid-but-partial or
// legacy record (missing customize / personal / skills.categories / tailor) can never
// white-screen the editor (renderPreview reads resume.customize.accent on every render).
function _normalizeResume(raw) {
  const base = structuredClone(DEFAULT_RESUME);
  if (!raw || typeof raw !== 'object') return base;
  for (const k of Object.keys(base)) {
    if (raw[k] == null) continue;
    if (Array.isArray(base[k])) { if (Array.isArray(raw[k])) base[k] = raw[k]; }
    else if (base[k] && typeof base[k] === 'object') { if (typeof raw[k] === 'object') base[k] = Object.assign({}, base[k], raw[k]); }
    else base[k] = raw[k];
  }
  for (const k of Object.keys(raw)) { if (!(k in base)) base[k] = raw[k]; }   // keep custom-section arrays
  if (!base.skills || !Array.isArray(base.skills.categories)) base.skills = { categories: [] };
  base.versions = Array.isArray(base.versions) ? base.versions.slice(0, 25).map(function (version) {
    return Object.assign({}, version, { data: _resumeSnapshot(version && version.data) });
  }) : [];
  return base;
}

// Whether the browser already had a saved resume, drives the cloud hydrate below.
const HAD_LOCAL_RESUME = !!localStorage.getItem('hf_resume');
let resume = (function () {
  try { return _normalizeResume(JSON.parse(localStorage.getItem('hf_resume') || 'null')); }
  catch { return structuredClone(DEFAULT_RESUME); }
})();
let currentSection = 'dashboard';
// Cache of the last AI results (read by the health-score badge, never re-fetched).
let AI_RESULTS = (function(){ try { return JSON.parse(localStorage.getItem('hf_ai_results') || '{}'); } catch { return {}; } })();

// ---- Multi-resume storage ----
// Each entry: { id, name, resume, updatedAt }
// The "active" resume is always `resume` (synced to hf_resume + cloud).
// hf_resumes holds the saved list; hf_active_id tracks which one is loaded.
let _allResumes = (function () {
  try { return JSON.parse(localStorage.getItem('hf_resumes') || '[]'); } catch { return []; }
})();
let _activeResumeId = localStorage.getItem('hf_active_id') || null;

function _genId() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }

function _resumeName(r) {
  const name = (r.personal && r.personal.fullName || '').trim();
  const role = ((r.experience || [])[0] || {}).title || '';
  if (name && role) return name + ', ' + role;
  if (name) return name;
  if (role) return role;
  return 'Untitled resume';
}

// Migrate: if user has content in hf_resume but no hf_resumes list, seed the list.
if (_allResumes.length === 0 && _hasAnyResumeContent()) {
  _activeResumeId = _genId();
  _allResumes = [{ id: _activeResumeId, name: _resumeName(resume), resume: structuredClone(resume), updatedAt: resume.updatedAt || Date.now() }];
  localStorage.setItem('hf_resumes', JSON.stringify(_allResumes));
  localStorage.setItem('hf_active_id', _activeResumeId);
}

// Persist the saved-resumes list (debounced alongside save).
function _persistResumes() {
  localStorage.setItem('hf_resumes', JSON.stringify(_allResumes));
  localStorage.setItem('hf_active_id', _activeResumeId || '');
}

// Sync the active resume back into the list entry.
function _syncActiveToList() {
  if (!_activeResumeId) return;
  const idx = _allResumes.findIndex(r => r.id === _activeResumeId);
  if (idx >= 0) {
    _allResumes[idx].resume = structuredClone(resume);
    _allResumes[idx].updatedAt = resume.updatedAt || Date.now();
    const autoName = _resumeName(resume);
    _allResumes[idx].name = _allResumes[idx].customName || (autoName !== 'Untitled resume' ? autoName : _allResumes[idx].name || autoName);
  }
  _persistResumes();
}

// Load a resume from the list into the active slot.
function _loadResume(id) {
  const entry = _allResumes.find(r => r.id === id);
  if (!entry) return;
  _activeResumeId = id;
  resume = _normalizeResume(structuredClone(entry.resume));
  localStorage.setItem('hf_resume', JSON.stringify(resume));
  localStorage.setItem('hf_active_id', id);
}

// Delete a resume from the list.
function deleteResume(id) {
  const idx = _allResumes.findIndex(r => r.id === id);
  if (idx < 0) return;
  const removed = _allResumes.splice(idx, 1)[0];
  _persistResumes();
  if (_activeResumeId === id) {
    if (_allResumes.length) {
      _loadResume(_allResumes[0].id);
    } else {
      _activeResumeId = null;
      resume = structuredClone(DEFAULT_RESUME);
      localStorage.setItem('hf_resume', JSON.stringify(resume));
      localStorage.removeItem('hf_active_id');
    }
  }
  goSection('dashboard');
  if (typeof toast === 'function') {
    toast('Resume deleted', { type: 'success', duration: 6000, action: { label: 'Undo', onClick: () => {
      _allResumes.splice(idx, 0, removed);
      _persistResumes();
      if (!_activeResumeId) { _loadResume(removed.id); }
      goSection('dashboard');
      toast('Resume restored', { type: 'success' });
    }}});
  }
}
window.deleteResume = deleteResume;

// Rename a resume.
function renameResume(id) {
  const entry = _allResumes.find(r => r.id === id);
  if (!entry) return;
  const current = entry.customName || entry.name || '';
  const name = prompt('Rename resume:', current);
  if (name === null || !name.trim()) return;
  entry.customName = name.trim();
  entry.name = name.trim();
  _persistResumes();
  goSection('dashboard');
}
window.renameResume = renameResume;

// Duplicate a resume.
function duplicateResume(id) {
  const entry = _allResumes.find(r => r.id === id);
  if (!entry) return;
  const newId = _genId();
  const dup = {
    id: newId,
    name: (entry.name || 'Untitled') + ' (copy)',
    customName: (entry.customName || entry.name || 'Untitled') + ' (copy)',
    resume: structuredClone(entry.resume),
    updatedAt: Date.now()
  };
  _allResumes.push(dup);
  _persistResumes();
  goSection('dashboard');
  if (typeof toast === 'function') toast('Resume duplicated', { type: 'success' });
}
window.duplicateResume = duplicateResume;

// Open a resume from the dashboard.
function openResume(id) {
  if (_activeResumeId && _activeResumeId !== id) _syncActiveToList();
  _loadResume(id);
  goSection('personal');
}
window.openResume = openResume;

// ---- Section label/icon map ----
const SECTION_INFO = {
  template:      { label: 'Templates',      icon: 'doc' },
  personal:      { label: 'Personal Info',  icon: 'user' },
  experience:    { label: 'Experience',     icon: 'briefcase' },
  education:     { label: 'Education',      icon: 'grad' },
  skills:        { label: 'Skills',         icon: 'bolt' },
  projects:      { label: 'Projects',       icon: 'tool' },
  certifications:{ label: 'Certifications', icon: 'badge' },
  awards:        { label: 'Awards',         icon: 'trophy' },
  leadership:    { label: 'Leadership',     icon: 'team' },
  volunteer:     { label: 'Volunteer',      icon: 'heart' },
  publications:  { label: 'Publications',   icon: 'book' },
  tailor:        { label: 'Tailor to Job',  icon: 'target' },
  ats:           { label: 'ATS Check',      icon: 'check' },
  analysis:      { label: 'AI Analysis',    icon: 'beaker' },
  modernize:     { label: 'Age-Proof',      icon: 'clock' },
  linkedin:      { label: 'LinkedIn',       icon: 'user' },
  interview:     { label: 'Interview Prep', icon: 'chat' },
  sixsec:        { label: '6-Sec Scan',    icon: 'gauge' },
  dashboard:     { label: 'Dashboard',      icon: 'chart' },
  quickfix:      { label: 'Quick Fixes',    icon: 'check' },
  customize:     { label: 'Customize',      icon: 'settings' }
};

// ---- Hydrate icons in static markup ----

// A list entry only counts once it actually says something. "Add Experience" inserts
// a blank row, and counting that as done let the progress meter jump to 1/5 for a
// resume with nothing in it. Field-name agnostic, so it holds for every list section.
function _entryHasContent(entry) {
  if (!entry || typeof entry !== 'object') return false;
  return Object.keys(entry).some(function (k) {
    var v = entry[k];
    if (Array.isArray(v)) return v.length > 0;
    return String(v == null ? '' : v).trim() !== '';
  });
}
function _listComplete(arr) { return Array.isArray(arr) && arr.some(_entryHasContent); }

function _sectionComplete(sec) {
  switch(sec) {
    case 'personal':      return !!(resume.personal.fullName && resume.personal.email);
    case 'experience':    return _listComplete(resume.experience);
    case 'education':     return _listComplete(resume.education);
    case 'skills':        return resume.skills.categories.flatMap(c=>c.items).length > 0;
    case 'projects':      return _listComplete(resume.projects);
    case 'certifications':return _listComplete(resume.certifications);
    case 'awards':        return _listComplete(resume.awards);
    case 'leadership':    return _listComplete(resume.leadership);
    case 'volunteer':     return _listComplete(resume.volunteer);
    case 'publications':  return _listComplete(resume.publications);
    default:              return false;
  }
}

function hydrate() {
  document.querySelectorAll('.sidebar-item').forEach(el => {
    const s = el.dataset.section;
    const info = SECTION_INFO[s];
    if (!info) return;
    const done = _sectionComplete(s);
    const indicator = done
      ? `<span class="s-check"><svg viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="1.5 5 4 7.5 8.5 2.5"/></svg></span>`
      : `<span class="s-dot"></span>`;
    if (done) el.classList.add('has-content');
    else el.classList.remove('has-content');
    el.innerHTML = `${ICON(info.icon)}<span>${info.label}</span>${indicator}`;
    el.title = info.label;   // native tooltip for the slim icon rail
  });
  const _isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
  const _mod = _isMac ? '⌘' : 'Ctrl+';
  document.getElementById('btn-import').innerHTML = `${ICON('upload')} <span>Import</span>`;
  document.getElementById('btn-save').innerHTML = `${ICON('check')} <span>Save</span><span class="kbd-hint">${_mod}S</span>`;
  document.getElementById('btn-export').innerHTML = `<span class="flow-arrow-left"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/><path d="M19 12l-6-6"/><path d="M19 12l-6 6"/></svg></span><span class="flow-label">Preview &amp; Export</span><span class="flow-circle"></span><span class="flow-arrow-right"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/><path d="M19 12l-6-6"/><path d="M19 12l-6 6"/></svg></span>`;
  document.getElementById('copilot-label').innerHTML = `${ICON('sparkle')} <span>Smart writing copilot</span>`;
  document.getElementById('rp-export').innerHTML = `<span class="flow-arrow-left"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/><path d="M19 12l-6-6"/><path d="M19 12l-6 6"/></svg></span><span class="flow-label">${ICON('download')} Export PDF</span><span class="flow-circle"></span><span class="flow-arrow-right"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/><path d="M19 12l-6-6"/><path d="M19 12l-6 6"/></svg></span>`;
  document.getElementById('rp-preview').innerHTML = `<span class="flow-arrow-left"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/><path d="M19 12l-6-6"/><path d="M19 12l-6 6"/></svg></span><span class="flow-label">Full Preview</span><span class="flow-circle"></span><span class="flow-arrow-right"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/><path d="M19 12l-6-6"/><path d="M19 12l-6 6"/></svg></span>`;
  document.getElementById('rp-history').innerHTML = `${ICON('clock')} <span>Version History</span>`;
  document.getElementById('modal-import-title').innerHTML = `${ICON('upload','ico ico-lg')} <span class="icon-label-sm">Import Your Resume</span>`;
  document.getElementById('modal-version-title').innerHTML = `${ICON('clock','ico ico-lg')} <span class="icon-label-sm">Version History</span>`;
  document.getElementById('btn-import-go').innerHTML = `${ICON('sparkle')} <span>Import with AI</span>`;

  // Plan pill (download counter lives only on the export page now)
  const planPill = document.getElementById('plan-pill');
  const ipTab = document.getElementById('ip-tab');
  const obadge = document.getElementById('optimize-badge');

  const _admin = (typeof isAdmin === 'function' && isAdmin());
  if (_admin) {
    planPill.innerHTML = `<span class="pill success" title="Admin, full access">${ICON('crown','ico ico-sm')} Admin</span>`;
    if (obadge) obadge.replaceChildren();
  } else {
    // Applio is completely free: no upgrade CTA, no "Pro" badge.
    planPill.replaceChildren();
    if (obadge) obadge.replaceChildren();
  }

  // Account center identity (avatar initials, email, plan label)
  const acctEmail = (CURRENT_USER && CURRENT_USER.email) || localStorage.getItem('hf_email') || '';
  const initials = acctEmail ? acctEmail.trim().charAt(0).toUpperCase() : 'A';
  let avatar = '';
  try { avatar = (JSON.parse(localStorage.getItem('hf_profile') || '{}') || {}).avatar || ''; } catch (e) {}
  ['acct-avatar', 'acct-avatar-lg'].forEach(function (id) {
    const el = document.getElementById(id); if (!el) return;
    if (avatar) {
      el.innerHTML = `<img src="${avatar}" alt="" style="width:100%;height:100%;object-fit:cover;border-radius:inherit;">`;
      el.style.overflow = 'hidden';
    } else {
      el.textContent = initials;
    }
  });
  const emEl = document.getElementById('acct-email'); if (emEl) emEl.textContent = acctEmail || 'Account';
  const plEl = document.getElementById('acct-plan-label'); if (plEl) plEl.textContent = _admin ? 'Admin · full access' : 'Everything free';
  // Admin Console: only admins/super-admins (moved here from the topbar button).
  const adRow = document.getElementById('acct-admin-console');
  if (adRow) adRow.style.display = (typeof isAdmin === 'function' && isAdmin()) ? '' : 'none';
  const refBadge = document.getElementById('acct-ref-count');
  if (refBadge && typeof CURRENT_USER === 'object' && CURRENT_USER && CURRENT_USER.referralCount > 0) {
    refBadge.textContent = CURRENT_USER.referralCount;
    refBadge.style.display = '';
  }

  // Interview Prep is free for everyone, no lock, navigates normally.
  if (ipTab) {
    ipTab.innerHTML = 'Interview Prep';
    ipTab.onclick = null;
  }

  // Welcome banner
  const params = new URLSearchParams(location.search);
  const welcome = params.get('welcome');
  if (welcome) {
    const b = document.getElementById('welcome-banner');
    b.style.display = '';
    b.innerHTML = `${ICON('sparkle')} <span class="icon-label-sm">Welcome to Applio! Every feature is free and unlocked.</span>`;
    setTimeout(() => { b.style.display = 'none'; history.replaceState(null,'','editor'); }, 6000);
  }

  // "Resume getting stale" nudge for returning users inactive 14+ days
  if (CURRENT_USER && CURRENT_USER.lastSeen && !welcome) {
    const daysSince = Math.floor((Date.now() - Number(CURRENT_USER.lastSeen)) / 86400000);
    const sb = document.getElementById('stale-banner');
    if (sb && daysSince >= 14 && !sessionStorage.getItem('hf_stale_dismissed')) {
      const w = daysSince >= 30 ? Math.floor(daysSince / 7) + ' weeks' : daysSince + ' days';
      sb.style.display = '';
      sb.innerHTML = '<span class="stale-text">' + ICON('sparkle') + ' <strong>Welcome back!</strong> Your resume hasn\'t been updated in ' + w +
        '. Job markets move fast. <button class="stale-cta" onclick="document.querySelectorAll(\'.sidebar-item\')[0].click(); document.getElementById(\'stale-banner\').style.display=\'none\';">refresh it with AI</button></span>' +
        '<button class="stale-close" onclick="this.parentElement.style.display=\'none\'; sessionStorage.setItem(\'hf_stale_dismissed\',\'1\')">&times;</button>';
    }
  }
}

// ---- Sidebar (with plan gating) ----
document.querySelectorAll('.sidebar-item').forEach(item => {
  item.addEventListener('click', () => {
    const sec = item.dataset.section;
    document.querySelectorAll('.sidebar-item').forEach(i => i.classList.remove('active'));
    item.classList.add('active');
    currentSection = sec;
    renderMain();
  });
});

// The ATS score is the one screen with a user's full attention, and most people stop
// there. Turn it into a springboard to the next feature: a score-aware headline + a
// clear primary action + a couple of related tools. This is the main lever for getting
// users past "import + ATS" into tailoring, cover letters, and Autopilot.
function _atsNextSteps(score, missingCount) {
  const strong = score >= 70 && !missingCount;
  const head = strong
    ? "You're interview-ready. Finish the application."
    : score >= 70
      ? 'Strong score. Lock in the keyword match by tailoring to this job.'
      : score >= 50
        ? "You're close. A few targeted moves will push this over the line."
        : "Let's raise this score. Here's the fastest path.";
  // Primary action: below "strong", tailoring is the biggest lever; when strong, move
  // them toward applying (cover letter).
  const primary = strong
    ? `<a class="btn btn-primary" href="/cover-letter">${ICON('doc','ico ico-sm')} Generate a matching cover letter</a>`
    : `<button class="btn btn-primary" onclick="goSection('tailor')">${ICON('target','ico ico-sm')} Tailor to this job</button>`;
  // Secondary, related tools. De-dupe the primary.
  const chips = [];
  if (!strong) chips.push(`<a class="btn btn-secondary btn-sm" href="/cover-letter">${ICON('doc','ico ico-sm')} Cover letter</a>`);
  chips.push(`<a class="btn btn-secondary btn-sm" href="/skill-gap">${ICON('chart','ico ico-sm')} Skills I'm missing</a>`);
  chips.push(`<a class="btn btn-secondary btn-sm" href="/autopilot">${ICON('sparkle','ico ico-sm')} Full application (Autopilot)</a>`);
  if (score < 70) chips.unshift(`<button class="btn btn-secondary btn-sm" onclick="goSection('analysis')">${ICON('beaker','ico ico-sm')} Deep AI analysis</button>`);
  return `<div class="ats-next">
      <div class="ats-next-head">${esc(head)}</div>
      <div class="ats-next-primary">${primary}</div>
      <div class="ats-next-chips">${chips.join('')}</div>
    </div>`;
}

// Programmatically open an editor section (used by the ATS "next step" springboard
// and other in-app cross-links). Mirrors a sidebar-item click.
function goSection(key) {
  currentSection = key;
  document.querySelectorAll('.sidebar-item').forEach(i => i.classList.toggle('active', i.dataset.section === key));
  renderMain();
  // Only a cross-section navigation resets scroll. Same-section re-renders
  // (addItem, etc.) leave scroll alone and reveal the new row themselves.
  // Reset both: .main-area (desktop, where #main is the scroller) and the
  // document scrollingElement (narrow widths, where the HTML scrolls).
  const m = document.querySelector('.main-area'); if (m) m.scrollTo({ top: 0, behavior: 'smooth' });
  if (document.scrollingElement) document.scrollingElement.scrollTop = 0;
  _closeMobileDrawers && _closeMobileDrawers();
  // Track AI-tool section visits separately (they have their own AI counters);
  // track general content sections so we know which resume sections users actually fill in.
  const AI_SECTIONS = new Set(['tailor','ats','analysis','modernize','quickfix','interview','linkedin','sixsec','assistant']);
  if (!AI_SECTIONS.has(key)) track('section_visit', { variant: key });
}

// ---- Renderers ----
const SECTIONS = {
  template: renderTemplateSection, personal: renderPersonal, experience: renderExperience,
  education: renderEducation, skills: renderSkills, projects: renderProjects,
  certifications: renderCertifications, awards: renderAwards, leadership: renderLeadership,
  volunteer: renderVolunteer, publications: renderPublications,
  tailor: renderTailor, ats: renderATS, analysis: renderAnalysis, modernize: renderModernize,
  linkedin: renderLinkedIn, interview: renderInterview, sixsec: renderSixSec,
  dashboard: renderDashboard, quickfix: renderQuickFix, customize: renderCustomize
};

function renderMain() {
  const mainEl = document.getElementById('main');
  const renderer = SECTIONS[currentSection]
    || (isCustomSection(currentSection) ? () => renderCustomSection(currentSection) : null)
    || (() => '<p>Section not built yet.</p>');

  // Skeleton loader while section renders
  mainEl.innerHTML = `
    <div class="sk-page">
      <div class="sk sk-bar"></div>
      <div class="sk sk-bar sk-sub"></div>
      <div class="sk-grid">
        <div class="sk sk-card"></div>
        <div class="sk sk-card"></div>
        <div class="sk sk-card"></div>
      </div>
    </div>`;

  const _applyContent = () => {
    mainEl.innerHTML = renderer();
    _renderFirstActionBanner();
    // Toggle dashboard mode: hide editing sidebar + right panel when on the home screen.
    const shell = document.querySelector('.app-shell-inner');
    if (shell) shell.classList.toggle('dashboard-mode', currentSection === 'dashboard');
    const card = mainEl.firstElementChild;
    if (card) { card.classList.remove('main-section-enter'); void card.offsetWidth; card.classList.add('main-section-enter'); }
    _closeMobileDrawers();
    bindAutoSave();
    _wireAutoGrow();
    setTimeout(_wireAutoGrow, 60);
    renderPreview();
    if (currentSection === 'skills') setTimeout(_bindTagInput, 0);
    if (currentSection === 'tailor') setTimeout(() => _renderJDRedFlags(resume.tailor.jobDescription, 'tailor-redflags'), 0);
    setTimeout(_bindDragReorder, 0);
    setTimeout(_bindSectionDrag, 0);
    _refreshCompletion();
    if (currentSection === 'dashboard') _mountFolders();
    // Dock-overlap safety: ensure the primary action-row (Continue, Save,
    // etc.) is scrolled into view above the dock after the section renders --
    // but ONLY when the whole section still fits above the dock. If the
    // section is taller than the visible area, forcing action-row into view
    // pushes the section's header (eg. "Personal Info") off the top of the
    // viewport, which reads as "opened near the bottom". Deferred to the
    // next frame so the render has settled.
    requestAnimationFrame(function () {
      try {
        var mainScroll = document.getElementById('main');
        var actionRow = mainEl.querySelector('.action-row');
        var dock = document.querySelector('.app-dock:not([hidden])');
        // Scroll reset lives in goSection() now so same-section re-renders
        // (addItem, removeItem, save-triggered refreshes) can preserve the
        // user's scroll position and reveal the new/changed item.
        if (!actionRow || !mainScroll || !dock || dock.hidden) return;
        var mainRect = mainScroll.getBoundingClientRect();
        var sectionCard = mainEl.querySelector('.section-card') || mainEl.firstElementChild;
        var sectionH = sectionCard ? sectionCard.getBoundingClientRect().height : mainEl.scrollHeight;
        var dockRect = dock.getBoundingClientRect();
        var availableH = dockRect.top - mainRect.top;
        // Only lift the action-row above the dock when the whole card fits
        // above the dock -- otherwise leave the user at the top so the
        // section header is visible and they can scroll naturally.
        if (sectionH <= availableH) {
          var rowRect = actionRow.getBoundingClientRect();
          if (rowRect.bottom > dockRect.top) {
            actionRow.scrollIntoView({ block: 'end', behavior: 'instant' });
          }
        }
      } catch (e) {}
    });
  };

  // Use View Transitions API for a polished cross-fade when switching sections. Not inside a
  // frame: Chromium's renderer can crash running one in an embedded editor.
  if (document.startViewTransition && mainEl.dataset.vtReady && window.self === window.top) {
    mainEl.style.viewTransitionName = 'main-content';
    document.startViewTransition(() => _applyContent());
  } else {
    mainEl.dataset.vtReady = '1';
    _applyContent();
  }
}

// Guided first-action banner (replaces the old tooltip tour). A persistent, non-
// dismissible prompt at the top of the editor that stays until the user has imported a
// resume OR filled their name + email in Personal Info (both fill personal.fullName/email),
// then it removes itself permanently. No close button by design.
function _firstActionDone() {
  try { if (localStorage.getItem('hf_first_action_done') === '1') return true; } catch (e) {}
  const p = (resume && resume.personal) || {};
  return !!((p.fullName || '').trim() && (p.email || '').trim());
}
// ============ Live resume health panel (Rezi/Teal-style) ============
// A persistent 0-100 quality score + the top issues, always visible in the right
// panel and refreshed on every edit. Reuses the existing Quick Fixes engine
// (_qfGather / qfAction) so the checks and one-click fixes stay in one place.
function _resumeHealth() {
  const g = _qfGather();                                   // {passed,total,issues}; also sets _qfIssues
  // ONE score everywhere: the topbar badge, this panel, the Copilot rail and the
  // dashboard all read calculateHealthScore(), so the number can't disagree with
  // itself on the same screen. The qf checks still drive the issues list below.
  let score = (typeof window.calculateHealthScore === 'function')
    ? window.calculateHealthScore().score
    : null;
  if (score == null) {
    // Defensive fallback if the shared scorer hasn't loaded yet.
    const checksPct = g.total ? g.passed / g.total : 0;
    const done = _CORE_SECTIONS.filter(_sectionComplete).length;
    const compPct = _CORE_SECTIONS.length ? done / _CORE_SECTIONS.length : 0;
    const exps = (resume.experience || []).map(e => _scoreBullet(e.description || '')).filter(s => s > 0);
    const bulletPct = exps.length ? (exps.reduce((a, b) => a + b, 0) / exps.length) / 100 : 0;
    score = Math.round(100 * (0.45 * checksPct + 0.30 * compPct + 0.25 * bulletPct));
  }
  score = Math.max(0, Math.min(100, score));
  return { score, passed: g.passed, total: g.total, issues: g.issues };
}
// Expose for the Copilot rail so it shows the SAME score + issues as this panel.
window._resumeHealth = _resumeHealth;

let _healthAnim = 0;
function _renderHealthPanel() {
  const host = document.getElementById('resume-health');
  if (!host || (typeof IS_ANON !== 'undefined' && IS_ANON)) { if (host) host.replaceChildren(); return; }
  const h = _resumeHealth();
  const scoreClass = h.score >= 80 ? 'good' : h.score >= 55 ? 'warn' : 'bad';
  const label = h.score >= 80 ? 'Strong' : h.score >= 55 ? 'Getting there' : 'Needs work';
  // Top issues (index into _qfIssues is their position, since _qfGather pushes in order).
  const top = h.issues.slice(0, 3).map((iss, i) => {
    const lvl = iss.level === 'warn' ? 'warn' : 'info';
    const btnLabel = (iss.action && iss.action.type === 'fix') ? (iss.action.label || 'Fix') : 'Go';
    return `<li class="rh-issue">
        <span class="rh-idot rh-${lvl}"></span>
        <div class="rh-itxt"><div class="rh-ititle">${esc(iss.title)}</div></div>
        <button class="rh-fix" onclick="qfAction(${i})">${esc(btnLabel)}</button>
      </li>`;
  }).join('');
  const allGood = !h.issues.length;
  host.innerHTML = `
    <div class="rh-card">
      <div class="rh-top">
        <span class="rh-label">Resume health</span>
        <span class="rh-score ${scoreClass}">${h.score}<small>/100</small></span>
      </div>
      <div class="rh-track"><div class="rh-fill ${scoreClass}" style="width:${h.score}%;"></div></div>
      <div class="rh-sub"><span class="${scoreClass}" style="font-weight:700;">${label}</span> · ${h.passed}/${h.total} checks passing</div>
      ${allGood
        ? (h.score >= 80
          ? `<div class="rh-clean">${ICON('check','ico ico-sm')} Looks strong, all ${h.total} checks passing.</div>`
          : `<div class="rh-clean" style="color:var(--muted);">${ICON('check','ico ico-sm')} All ${h.total} checks passing. Score reflects content depth, bullet quality, and ATS fit.</div>`)
        : `<ul class="rh-issues">${top}</ul>
           <button class="rh-all" onclick="goSection('quickfix')">See all ${h.issues.length} issue${h.issues.length === 1 ? '' : 's'} &rarr;</button>`}
    </div>`;
}

function _renderFirstActionBanner() {
  const mainEl = document.getElementById('main');
  if (!mainEl || (typeof IS_ANON !== 'undefined' && IS_ANON)) return;
  const existing = document.getElementById('first-action-banner');
  if (_firstActionDone()) {
    try { localStorage.setItem('hf_first_action_done', '1'); } catch (e) {}
    if (existing) existing.remove();
    return;
  }
  if (existing) return;   // already showing
  const b = document.createElement('div');
  b.id = 'first-action-banner';
  b.className = 'fa-banner';
  b.innerHTML = '<span class="fa-txt">' + ICON('sparkle', 'ico ico-sm')
    + ' <strong>Start here:</strong> add your name and email in Personal Info to unlock your resume health score.</span>'
    + '<button class="btn btn-primary btn-sm" onclick="goSection(\'personal\')">Go to Personal Info</button>';
  mainEl.insertBefore(b, mainEl.firstChild);
}

// Sidebar completion dots + the overall progress meter. Called on navigation AND on
// every edit: the meter is the main "how far along am I" signal, so it must not sit
// at 0/5 while someone fills the form in front of it and only catch up once they
// happen to click another section.
function _refreshCompletion() {
  _renderFirstActionBanner();
  _renderHealthPanel();
  if (window.renderCopilotRail) window.renderCopilotRail();
  document.querySelectorAll('.sidebar-item').forEach(function (el) {
    var sec = el.dataset.section;
    if (!sec) return;
    var done = _sectionComplete(sec);
    el.classList.toggle('has-content', done);
    var dot = el.querySelector('.s-dot');
    if (dot) { dot.style.background = done ? 'var(--accent)' : 'var(--border)'; }
  });
  _renderSidebarProgress();
}

// Overall resume-completion meter at the top of the sidebar, so users always know
// how far along they are and what's left. Counts the core sections that make a
// resume submittable.
const _CORE_SECTIONS = ['personal', 'experience', 'education', 'skills', 'projects'];
function _renderSidebarProgress() {
  const host = document.getElementById('sidebar-progress');
  if (!host) return;
  const done = _CORE_SECTIONS.filter(_sectionComplete).length;
  const total = _CORE_SECTIONS.length;
  const pct = Math.round((done / total) * 100);
  const allDone = done === total;
  host.innerHTML =
    '<div class="sp-top">'
    + '<span class="sp-label">' + (allDone ? 'Resume ready' : 'Resume progress') + '</span>'
    + '<span class="sp-count' + (allDone ? ' sp-done' : '') + '">' + (allDone ? '✓ ' : '') + done + '/' + total + '</span>'
    + '</div>'
    + '<div class="sp-track"><div class="sp-fill progress-fill" style="width:' + pct + '%"></div></div>';
}


// ============ Section: Templates ============
// ---- Anonymous "try it" limits ----
// Guests can enter their content and preview it in a couple of starter templates,
// but the polished output (all templates, customization, AI, save, export) needs a
// free account, so building the resume becomes a reason to sign up.
const ANON_FREE_TEMPLATES = ['harvard', 'modern'];
function _tplLocked(id) { return IS_ANON && ANON_FREE_TEMPLATES.indexOf(id) === -1; }
const _LOCK_SVG = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>';
// A locked feature panel shown to guests in place of a premium/account-only section.
function _lockedPanel(title, desc, action) {
  return `<div class="section-card centered" style="padding:44px 28px;">
    <div class="lock-icon">${_LOCK_SVG}</div>
    <h3 class="mb-8">${title}</h3>
    <p class="muted-text" style="font-size:14px; max-width:400px; margin:0 auto 22px; line-height:1.65;">${desc}</p>
    <button class="btn btn-primary" onclick="_promptSignup('${action}')">Sign up free to unlock &rarr;</button>
    <div class="small-text muted-text" style="margin-top:12px;">Free forever &middot; No credit card</div>
  </div>`;
}

function renderTemplateSection() {
  return `
    <div class="section-card">
      <div class="section-head">
        <h2>${ICON('doc')} Templates</h2>
        <span class="pill">${TEMPLATE_DEFS.length} templates</span>
      </div>
      <p class="muted-text" style="font-size:13px; margin-bottom:${IS_ANON ? '8' : '18'}px;">Choose a style, grouped by what you're applying for. Colors and fonts are in Customize.</p>
      ${IS_ANON ? '<p class="small-text muted-text tpl-anon-note" style="margin-bottom:18px;">Without an account you can use Harvard and Modern. The other ' + (TEMPLATE_DEFS.length - ANON_FREE_TEMPLATES.length) + ' templates, saving, and PDF download need a free account (no credit card).</p>' : ''}
      ${(typeof TEMPLATE_CATEGORIES !== 'undefined' ? TEMPLATE_CATEGORIES : [null]).map(cat => {
        const items = TEMPLATE_DEFS.filter(t => (cat ? t.cat === cat : true));
        if (!items.length) return '';
        return `
        ${cat ? `<div class="tpl-cat-label">${cat}</div>${cat === 'Your Resume' ? '<div class="small-text muted-text" style="margin:-6px 0 8px;">Keep the look your resume already has</div>' : ''}` : ''}
        <div class="template-grid">
          ${items.map(t => `
            <div class="template-card ${resume.template===t.id?'selected':''} ${_tplLocked(t.id)?'tpl-locked':''}" onclick="selectTemplate('${t.id}')">
              <div class="template-thumb">${TEMPLATE_THUMBS[t.id] || ''}${_tplLocked(t.id)?'<span class="tpl-lock">'+_LOCK_SVG.replace('width="22" height="22"','width="12" height="12"')+'</span>':''}</div>
              <div class="template-card-foot">
                <span class="t-name">${t.name}</span>
                ${resume.template===t.id ? '<span class="t-badge" style="color:#a5b4fc;">✓ Active</span>' : (_tplLocked(t.id) ? '<span class="t-badge muted-text">Sign up</span>' : '')}
              </div>
            </div>`).join('')}
        </div>`;
      }).join('')}
      <div class="action-row">
        <span></span>
        <button class="btn btn-primary" onclick="nextSection('personal')">Continue ${ICON('arrowRight')}</button>
      </div>
    </div>`;
}
function selectTemplate(id) {
  if (_tplLocked(id)) {
    // Remember the pick so it is applied right after signup instead of being lost.
    try { localStorage.setItem('hf_signup_tpl', id); } catch (_) {}
    _promptSignup('use this template (all ' + TEMPLATE_DEFS.length + ' templates are free with an account)');
    return;
  }
  resume.template = id; save(); renderMain();
  track('template_select', { variant: id });
}


// ── Illustrated template thumbnails ──
const TEMPLATE_THUMBS = {
  harvard: `<svg viewBox="0 0 85 110" xmlns="http://www.w3.org/2000/svg">
    <rect width="85" height="110" fill="#fff"/>
    <rect x="24" y="10" width="37" height="5" rx="1" fill="#111"/>
    <rect x="28" y="18" width="29" height="1.8" rx="1" fill="#777"/>
    <rect x="8" y="29" width="26" height="2" rx=".5" fill="#111"/><rect x="8" y="32.4" width="69" height=".9" fill="#111"/>
    <rect x="8" y="37" width="40" height="1.6" rx=".5" fill="#444"/><rect x="8" y="41" width="63" height="1.3" rx=".5" fill="#cfcfcf"/><rect x="8" y="45" width="58" height="1.3" rx=".5" fill="#cfcfcf"/>
    <rect x="8" y="55" width="26" height="2" rx=".5" fill="#111"/><rect x="8" y="58.4" width="69" height=".9" fill="#111"/>
    <rect x="8" y="63" width="40" height="1.6" rx=".5" fill="#444"/><rect x="8" y="67" width="61" height="1.3" rx=".5" fill="#cfcfcf"/><rect x="8" y="71" width="55" height="1.3" rx=".5" fill="#cfcfcf"/>
    <rect x="8" y="81" width="26" height="2" rx=".5" fill="#111"/><rect x="8" y="84.4" width="69" height=".9" fill="#111"/>
    <rect x="8" y="89" width="60" height="1.3" rx=".5" fill="#cfcfcf"/>
  </svg>`,
  stanford: `<svg viewBox="0 0 85 110" xmlns="http://www.w3.org/2000/svg">
    <rect width="85" height="110" fill="#fff"/>
    <rect x="8" y="10" width="46" height="6.5" rx="1" fill="#111"/>
    <rect x="8" y="20" width="52" height="1.8" rx="1" fill="#888"/>
    <rect x="8" y="32" width="18" height="1.8" rx=".5" fill="#111"/>
    <rect x="8" y="37" width="40" height="1.6" rx=".5" fill="#555"/><rect x="8" y="41" width="64" height="1.3" rx=".5" fill="#d4d4d4"/><rect x="8" y="45" width="58" height="1.3" rx=".5" fill="#d4d4d4"/>
    <rect x="8" y="58" width="18" height="1.8" rx=".5" fill="#111"/>
    <rect x="8" y="63" width="40" height="1.6" rx=".5" fill="#555"/><rect x="8" y="67" width="62" height="1.3" rx=".5" fill="#d4d4d4"/><rect x="8" y="71" width="55" height="1.3" rx=".5" fill="#d4d4d4"/>
    <rect x="8" y="84" width="18" height="1.8" rx=".5" fill="#111"/>
    <rect x="8" y="89" width="60" height="1.3" rx=".5" fill="#d4d4d4"/>
  </svg>`,
  jake: `<svg viewBox="0 0 85 110" xmlns="http://www.w3.org/2000/svg">
    <rect width="85" height="110" fill="#fff"/>
    <rect x="23" y="10" width="39" height="5.5" rx="1" fill="#111"/>
    <rect x="20" y="18" width="45" height="1.8" rx="1" fill="#777"/>
    <rect x="8" y="28" width="28" height="2" rx=".5" fill="#111"/><rect x="8" y="31.6" width="69" height=".8" fill="#333"/>
    <rect x="8" y="36" width="34" height="1.7" rx=".5" fill="#333"/><rect x="62" y="36" width="15" height="1.7" rx=".5" fill="#999"/>
    <rect x="8" y="40" width="63" height="1.3" rx=".5" fill="#cfcfcf"/><rect x="8" y="44" width="57" height="1.3" rx=".5" fill="#cfcfcf"/>
    <rect x="8" y="54" width="28" height="2" rx=".5" fill="#111"/><rect x="8" y="57.6" width="69" height=".8" fill="#333"/>
    <rect x="8" y="62" width="34" height="1.7" rx=".5" fill="#333"/><rect x="62" y="62" width="15" height="1.7" rx=".5" fill="#999"/>
    <rect x="8" y="66" width="61" height="1.3" rx=".5" fill="#cfcfcf"/><rect x="8" y="70" width="55" height="1.3" rx=".5" fill="#cfcfcf"/>
    <rect x="8" y="80" width="28" height="2" rx=".5" fill="#111"/><rect x="8" y="83.6" width="69" height=".8" fill="#333"/>
    <rect x="8" y="88" width="60" height="1.3" rx=".5" fill="#cfcfcf"/>
  </svg>`,
  consulting: `<svg viewBox="0 0 85 110" xmlns="http://www.w3.org/2000/svg">
    <rect width="85" height="110" fill="#fff"/>
    <rect x="22" y="9" width="41" height="5" rx="1" fill="#1a1a1a"/>
    <rect x="28" y="17" width="29" height="2" rx="1" fill="#777"/>
    <rect x="8" y="28" width="69" height="2.4" rx="1" fill="#1a1a1a"/>
    <rect x="8" y="27.5" width="69" height=".7" fill="#1a1a1a"/>
    <rect x="8" y="34" width="34" height="1.8" rx=".5" fill="#444"/>
    <rect x="8" y="39" width="63" height="1.4" rx=".5" fill="#cfcfcf"/>
    <rect x="8" y="43" width="58" height="1.4" rx=".5" fill="#cfcfcf"/>
    <rect x="8" y="47" width="61" height="1.4" rx=".5" fill="#cfcfcf"/>
    <rect x="8" y="56" width="69" height="1.6" rx=".5" fill="#1a1a1a"/>
    <rect x="8" y="62" width="34" height="1.8" rx=".5" fill="#444"/>
    <rect x="8" y="67" width="63" height="1.4" rx=".5" fill="#cfcfcf"/>
    <rect x="8" y="71" width="57" height="1.4" rx=".5" fill="#cfcfcf"/>
    <rect x="8" y="80" width="69" height="1.6" rx=".5" fill="#1a1a1a"/>
    <rect x="8" y="86" width="40" height="1.8" rx=".5" fill="#444"/>
    <rect x="8" y="91" width="60" height="1.4" rx=".5" fill="#cfcfcf"/>
  </svg>`,
  faang: `<svg viewBox="0 0 85 110" xmlns="http://www.w3.org/2000/svg">
    <rect width="85" height="110" fill="#fff"/>
    <rect x="8" y="9" width="44" height="6" rx="1" fill="#111"/>
    <rect x="8" y="18" width="50" height="2" rx="1" fill="#9aa0a6"/>
    <rect x="8" y="29" width="22" height="2.4" rx="1" fill="#2563eb"/>
    <rect x="8" y="33" width="69" height="1" fill="#2563eb" opacity=".25"/>
    <rect x="8" y="38" width="36" height="1.9" rx=".5" fill="#202124"/>
    <rect x="11" y="43" width="60" height="1.4" rx=".5" fill="#d4d6da"/>
    <rect x="11" y="47" width="55" height="1.4" rx=".5" fill="#d4d6da"/>
    <rect x="8" y="56" width="22" height="2.4" rx="1" fill="#2563eb"/>
    <rect x="8" y="60" width="69" height="1" fill="#2563eb" opacity=".25"/>
    <rect x="8" y="65" width="36" height="1.9" rx=".5" fill="#202124"/>
    <rect x="11" y="70" width="62" height="1.4" rx=".5" fill="#d4d6da"/>
    <rect x="11" y="74" width="56" height="1.4" rx=".5" fill="#d4d6da"/>
    <rect x="8" y="83" width="22" height="2.4" rx="1" fill="#2563eb"/>
    <rect x="8" y="87" width="69" height="1" fill="#2563eb" opacity=".25"/>
    <rect x="8" y="92" width="64" height="1.4" rx=".5" fill="#d4d6da"/>
  </svg>`,
  modern: `<svg viewBox="0 0 85 110" xmlns="http://www.w3.org/2000/svg">
    <rect width="85" height="110" fill="#fff"/>
    <rect x="0" y="0" width="85" height="28" fill="#6d4dfc"/>
    <rect x="8" y="7" width="40" height="5" rx="2" fill="rgba(255,255,255,.9)"/>
    <rect x="8" y="15" width="28" height="3" rx="1" fill="rgba(255,255,255,.5)"/>
    <rect x="8" y="35" width="20" height="2.5" rx="1" fill="#6d4dfc"/>
    <rect x="8" y="41" width="65" height="1.5" rx=".5" fill="#e5e7eb"/>
    <rect x="8" y="45" width="55" height="1.5" rx=".5" fill="#e5e7eb"/>
    <rect x="8" y="49" width="60" height="1.5" rx=".5" fill="#e5e7eb"/>
    <rect x="8" y="58" width="20" height="2.5" rx="1" fill="#6d4dfc"/>
    <rect x="8" y="64" width="50" height="1.5" rx=".5" fill="#d1d5db"/>
    <rect x="8" y="68" width="65" height="1.5" rx=".5" fill="#e5e7eb"/>
    <rect x="8" y="72" width="60" height="1.5" rx=".5" fill="#e5e7eb"/>
    <rect x="8" y="76" width="55" height="1.5" rx=".5" fill="#e5e7eb"/>
    <rect x="8" y="85" width="20" height="2.5" rx="1" fill="#6d4dfc"/>
    <rect x="8" y="91" width="18" height="4" rx="2" fill="#e0e7ff"/>
    <rect x="28" y="91" width="22" height="4" rx="2" fill="#e0e7ff"/>
    <rect x="52" y="91" width="16" height="4" rx="2" fill="#e0e7ff"/>
  </svg>`,
  classic: `<svg viewBox="0 0 85 110" xmlns="http://www.w3.org/2000/svg">
    <rect width="85" height="110" fill="#fff"/>
    <rect x="8" y="8" width="69" height="6" rx="1" fill="#1f2937"/>
    <rect x="20" y="18" width="45" height="2" rx="1" fill="#6b7280"/>
    <rect x="25" y="23" width="35" height="1.5" rx=".5" fill="#9ca3af"/>
    <rect x="8" y="31" width="69" height=".5" fill="#d1d5db"/>
    <rect x="8" y="36" width="18" height="2" rx="1" fill="#374151"/>
    <rect x="8" y="41" width="65" height="1.5" rx=".5" fill="#9ca3af"/>
    <rect x="8" y="45" width="60" height="1.5" rx=".5" fill="#9ca3af"/>
    <rect x="8" y="49" width="55" height="1.5" rx=".5" fill="#9ca3af"/>
    <rect x="8" y="56" width="69" height=".5" fill="#d1d5db"/>
    <rect x="8" y="61" width="18" height="2" rx="1" fill="#374151"/>
    <rect x="8" y="67" width="65" height="1.5" rx=".5" fill="#9ca3af"/>
    <rect x="8" y="71" width="58" height="1.5" rx=".5" fill="#9ca3af"/>
    <rect x="8" y="78" width="69" height=".5" fill="#d1d5db"/>
    <rect x="8" y="83" width="18" height="2" rx="1" fill="#374151"/>
    <rect x="8" y="89" width="15" height="3" rx="1" fill="#f3f4f6"/>
    <rect x="25" y="89" width="15" height="3" rx="1" fill="#f3f4f6"/>
    <rect x="42" y="89" width="18" height="3" rx="1" fill="#f3f4f6"/>
  </svg>`,
  creative: `<svg viewBox="0 0 85 110" xmlns="http://www.w3.org/2000/svg">
    <rect width="85" height="110" fill="#fff"/>
    <rect x="0" y="0" width="28" height="110" fill="#0f172a"/>
    <rect x="6" y="10" width="16" height="16" rx="8" fill="#8a73f8"/>
    <rect x="6" y="30" width="16" height="2" rx="1" fill="rgba(255,255,255,.8)"/>
    <rect x="6" y="35" width="12" height="1.5" rx=".5" fill="rgba(255,255,255,.4)"/>
    <rect x="6" y="50" width="10" height="1.5" rx=".5" fill="#8a73f8"/>
    <rect x="6" y="55" width="16" height="1" rx=".5" fill="rgba(255,255,255,.3)"/>
    <rect x="6" y="58" width="14" height="1" rx=".5" fill="rgba(255,255,255,.3)"/>
    <rect x="6" y="61" width="16" height="1" rx=".5" fill="rgba(255,255,255,.3)"/>
    <rect x="6" y="72" width="10" height="1.5" rx=".5" fill="#8a73f8"/>
    <rect x="6" y="77" width="12" height="3" rx="1" fill="rgba(139,92,246,.3)"/>
    <rect x="6" y="82" width="16" height="3" rx="1" fill="rgba(139,92,246,.3)"/>
    <rect x="6" y="87" width="14" height="3" rx="1" fill="rgba(139,92,246,.3)"/>
    <rect x="35" y="10" width="40" height="4" rx="1" fill="#1f2937"/>
    <rect x="35" y="18" width="30" height="2" rx="1" fill="#6b7280"/>
    <rect x="35" y="30" width="16" height="2" rx="1" fill="#8a73f8"/>
    <rect x="35" y="36" width="42" height="1.5" rx=".5" fill="#9ca3af"/>
    <rect x="35" y="40" width="38" height="1.5" rx=".5" fill="#9ca3af"/>
    <rect x="35" y="50" width="16" height="2" rx="1" fill="#8a73f8"/>
    <rect x="35" y="56" width="42" height="1.5" rx=".5" fill="#9ca3af"/>
    <rect x="35" y="60" width="36" height="1.5" rx=".5" fill="#9ca3af"/>
  </svg>`,
  minimal: `<svg viewBox="0 0 85 110" xmlns="http://www.w3.org/2000/svg">
    <rect width="85" height="110" fill="#fff"/>
    <rect x="10" y="10" width="45" height="5" rx="1" fill="#111827"/>
    <rect x="10" y="19" width="60" height="1.5" rx=".5" fill="#9ca3af"/>
    <rect x="10" y="23" width="50" height="1.5" rx=".5" fill="#9ca3af"/>
    <rect x="10" y="33" width="65" height=".5" fill="#f3f4f6"/>
    <rect x="10" y="38" width="20" height="2" rx=".5" fill="#6b7280"/>
    <rect x="10" y="44" width="65" height="1" rx=".5" fill="#e5e7eb"/>
    <rect x="10" y="47" width="60" height="1" rx=".5" fill="#e5e7eb"/>
    <rect x="10" y="50" width="55" height="1" rx=".5" fill="#e5e7eb"/>
    <rect x="10" y="58" width="20" height="2" rx=".5" fill="#6b7280"/>
    <rect x="10" y="64" width="65" height="1" rx=".5" fill="#e5e7eb"/>
    <rect x="10" y="67" width="55" height="1" rx=".5" fill="#e5e7eb"/>
    <rect x="10" y="75" width="20" height="2" rx=".5" fill="#6b7280"/>
    <rect x="10" y="81" width="14" height="3" rx="1.5" fill="#f9fafb" stroke="#e5e7eb" stroke-width=".5"/>
    <rect x="26" y="81" width="18" height="3" rx="1.5" fill="#f9fafb" stroke="#e5e7eb" stroke-width=".5"/>
    <rect x="46" y="81" width="14" height="3" rx="1.5" fill="#f9fafb" stroke="#e5e7eb" stroke-width=".5"/>
  </svg>`,
  professional: `<svg viewBox="0 0 85 110" xmlns="http://www.w3.org/2000/svg">
    <rect width="85" height="110" fill="#f8fafc"/>
    <rect x="0" y="0" width="85" height="22" fill="#1e293b"/>
    <rect x="8" y="5" width="35" height="4" rx="1" fill="#fff"/>
    <rect x="8" y="13" width="50" height="2" rx="1" fill="rgba(255,255,255,.5)"/>
    <rect x="0" y="22" width="85" height="3" fill="#3b82f6"/>
    <rect x="8" y="32" width="18" height="2" rx="1" fill="#1e293b"/>
    <rect x="8" y="38" width="65" height="1.5" rx=".5" fill="#94a3b8"/>
    <rect x="8" y="42" width="58" height="1.5" rx=".5" fill="#94a3b8"/>
    <rect x="8" y="46" width="62" height="1.5" rx=".5" fill="#94a3b8"/>
    <rect x="8" y="55" width="18" height="2" rx="1" fill="#1e293b"/>
    <rect x="8" y="61" width="50" height="1.5" rx=".5" fill="#cbd5e1"/>
    <rect x="8" y="65" width="65" height="1.5" rx=".5" fill="#94a3b8"/>
    <rect x="8" y="69" width="60" height="1.5" rx=".5" fill="#94a3b8"/>
    <rect x="8" y="78" width="18" height="2" rx="1" fill="#1e293b"/>
    <rect x="8" y="84" width="16" height="3.5" rx="1.5" fill="#dbeafe"/>
    <rect x="26" y="84" width="20" height="3.5" rx="1.5" fill="#dbeafe"/>
    <rect x="48" y="84" width="16" height="3.5" rx="1.5" fill="#dbeafe"/>
  </svg>`,
  executive: `<svg viewBox="0 0 85 110" xmlns="http://www.w3.org/2000/svg">
    <rect width="85" height="110" fill="#fff"/>
    <rect x="8" y="8" width="69" height=".5" fill="#1f2937"/>
    <rect x="8" y="12" width="50" height="6" rx="1" fill="#1f2937"/>
    <rect x="8" y="22" width="40" height="2" rx="1" fill="#6b7280"/>
    <rect x="8" y="27" width="69" height=".5" fill="#1f2937"/>
    <rect x="8" y="33" width="16" height="2" rx="1" fill="#1f2937"/>
    <rect x="8" y="39" width="69" height="1.5" rx=".5" fill="#9ca3af"/>
    <rect x="8" y="43" width="65" height="1.5" rx=".5" fill="#9ca3af"/>
    <rect x="8" y="47" width="60" height="1.5" rx=".5" fill="#9ca3af"/>
    <rect x="8" y="55" width="16" height="2" rx="1" fill="#1f2937"/>
    <rect x="8" y="61" width="55" height="1.5" rx=".5" fill="#d1d5db"/>
    <rect x="8" y="65" width="69" height="1.5" rx=".5" fill="#9ca3af"/>
    <rect x="8" y="69" width="65" height="1.5" rx=".5" fill="#9ca3af"/>
    <rect x="8" y="77" width="16" height="2" rx="1" fill="#1f2937"/>
    <rect x="8" y="83" width="69" height=".5" fill="#e5e7eb"/>
    <rect x="8" y="89" width="12" height="3" rx="1" fill="#f3f4f6"/>
    <rect x="22" y="89" width="16" height="3" rx="1" fill="#f3f4f6"/>
    <rect x="40" y="89" width="20" height="3" rx="1" fill="#f3f4f6"/>
  </svg>`,
  compact: `<svg viewBox="0 0 85 110" xmlns="http://www.w3.org/2000/svg">
    <rect width="85" height="110" fill="#fff"/>
    <rect x="0" y="0" width="85" height="18" fill="#7c3aed"/>
    <rect x="8" y="5" width="30" height="3.5" rx="1" fill="#fff"/>
    <rect x="8" y="11" width="45" height="1.5" rx=".5" fill="rgba(255,255,255,.6)"/>
    <rect x="8" y="23" width="14" height="1.8" rx=".5" fill="#7c3aed"/>
    <rect x="8" y="27" width="69" height="1.2" rx=".5" fill="#e5e7eb"/>
    <rect x="8" y="30" width="65" height="1.2" rx=".5" fill="#e5e7eb"/>
    <rect x="8" y="33" width="60" height="1.2" rx=".5" fill="#e5e7eb"/>
    <rect x="8" y="38" width="14" height="1.8" rx=".5" fill="#7c3aed"/>
    <rect x="8" y="42" width="50" height="1.2" rx=".5" fill="#d1d5db"/>
    <rect x="8" y="45" width="69" height="1.2" rx=".5" fill="#e5e7eb"/>
    <rect x="8" y="48" width="62" height="1.2" rx=".5" fill="#e5e7eb"/>
    <rect x="8" y="53" width="14" height="1.8" rx=".5" fill="#7c3aed"/>
    <rect x="8" y="57" width="69" height="1.2" rx=".5" fill="#e5e7eb"/>
    <rect x="8" y="60" width="55" height="1.2" rx=".5" fill="#e5e7eb"/>
    <rect x="8" y="68" width="14" height="1.8" rx=".5" fill="#7c3aed"/>
    <rect x="8" y="72" width="12" height="2.5" rx="1" fill="#ede9fe"/>
    <rect x="22" y="72" width="16" height="2.5" rx="1" fill="#ede9fe"/>
    <rect x="40" y="72" width="14" height="2.5" rx="1" fill="#ede9fe"/>
  </svg>`,
  elegant: `<svg viewBox="0 0 85 110" xmlns="http://www.w3.org/2000/svg">
    <rect width="85" height="110" fill="#fffbf7"/>
    <rect x="0" y="0" width="85" height="32" fill="#292524"/>
    <rect x="22" y="7" width="41" height="5" rx="1" fill="#fff"/>
    <rect x="27" y="16" width="31" height="2" rx="1" fill="rgba(255,255,255,.5)"/>
    <rect x="30" y="21" width="25" height="1.5" rx=".5" fill="rgba(255,255,255,.3)"/>
    <rect x="8" y="38" width="16" height="2" rx=".5" fill="#78716c"/>
    <rect x="8" y="43" width="69" height="1.5" rx=".5" fill="#a8a29e"/>
    <rect x="8" y="47" width="62" height="1.5" rx=".5" fill="#a8a29e"/>
    <rect x="8" y="56" width="16" height="2" rx=".5" fill="#78716c"/>
    <rect x="8" y="62" width="52" height="1.5" rx=".5" fill="#c7c3bf"/>
    <rect x="8" y="66" width="69" height="1.5" rx=".5" fill="#a8a29e"/>
    <rect x="8" y="70" width="65" height="1.5" rx=".5" fill="#a8a29e"/>
    <rect x="8" y="79" width="16" height="2" rx=".5" fill="#78716c"/>
    <rect x="8" y="85" width="13" height="3" rx="1.5" fill="#e7e5e4"/>
    <rect x="23" y="85" width="17" height="3" rx="1.5" fill="#e7e5e4"/>
    <rect x="42" y="85" width="15" height="3" rx="1.5" fill="#e7e5e4"/>
  </svg>`,
  slate: `<svg viewBox="0 0 85 110" xmlns="http://www.w3.org/2000/svg">
    <rect width="85" height="110" fill="#fff"/>
    <rect x="0" y="0" width="85" height="26" fill="#0f172a"/>
    <rect x="8" y="8" width="34" height="5" rx="1" fill="#fff"/>
    <rect x="8" y="16" width="22" height="2" rx="1" fill="#0ea5e9"/>
    <rect x="60" y="8" width="18" height="1.5" rx=".5" fill="#cbd5e1"/>
    <rect x="60" y="12" width="18" height="1.5" rx=".5" fill="#cbd5e1"/>
    <rect x="60" y="16" width="18" height="1.5" rx=".5" fill="#cbd5e1"/>
    <rect x="8" y="34" width="2" height="5" fill="#0ea5e9"/>
    <rect x="13" y="34" width="18" height="2.5" rx="1" fill="#0ea5e9"/>
    <rect x="13" y="40" width="64" height="1.5" rx=".5" fill="#e5e7eb"/>
    <rect x="13" y="44" width="58" height="1.5" rx=".5" fill="#e5e7eb"/>
    <rect x="8" y="54" width="2" height="5" fill="#0ea5e9"/>
    <rect x="13" y="54" width="18" height="2.5" rx="1" fill="#0ea5e9"/>
    <rect x="13" y="60" width="50" height="1.5" rx=".5" fill="#d1d5db"/>
    <rect x="13" y="64" width="64" height="1.5" rx=".5" fill="#e5e7eb"/>
    <rect x="13" y="68" width="60" height="1.5" rx=".5" fill="#e5e7eb"/>
    <rect x="8" y="78" width="2" height="5" fill="#0ea5e9"/>
    <rect x="13" y="78" width="18" height="2.5" rx="1" fill="#0ea5e9"/>
    <rect x="13" y="84" width="55" height="1.5" rx=".5" fill="#e5e7eb"/>
  </svg>`,
  ivory: `<svg viewBox="0 0 85 110" xmlns="http://www.w3.org/2000/svg">
    <rect width="85" height="110" fill="#fff"/>
    <rect x="0" y="0" width="28" height="110" fill="#f1f3f5"/>
    <rect x="5" y="9" width="18" height="3.4" rx=".5" fill="#111"/>
    <rect x="5" y="15" width="14" height="1.6" rx=".5" fill="#6d4dfc"/>
    <rect x="5" y="24" width="11" height="1.5" rx=".5" fill="#6d4dfc"/>
    <rect x="5" y="28" width="20" height="1.2" rx=".3" fill="#9aa0a6"/><rect x="5" y="31" width="17" height="1.2" rx=".3" fill="#9aa0a6"/><rect x="5" y="34" width="19" height="1.2" rx=".3" fill="#9aa0a6"/>
    <rect x="5" y="42" width="9" height="1.5" rx=".5" fill="#6d4dfc"/>
    <rect x="5" y="46" width="20" height="1.2" rx=".3" fill="#bbb"/><rect x="5" y="49" width="18" height="1.2" rx=".3" fill="#bbb"/>
    <rect x="5" y="57" width="13" height="1.5" rx=".5" fill="#6d4dfc"/>
    <rect x="5" y="61" width="19" height="1.2" rx=".3" fill="#bbb"/><rect x="5" y="64" width="15" height="1.2" rx=".3" fill="#bbb"/>
    <rect x="34" y="10" width="20" height="2" rx=".5" fill="#111"/><rect x="34" y="13.4" width="43" height="1" fill="#6d4dfc"/>
    <rect x="34" y="18" width="42" height="1.4" rx=".3" fill="#cfcfcf"/><rect x="34" y="22" width="38" height="1.4" rx=".3" fill="#cfcfcf"/>
    <rect x="34" y="31" width="20" height="2" rx=".5" fill="#111"/><rect x="34" y="34.4" width="43" height="1" fill="#6d4dfc"/>
    <rect x="34" y="39" width="30" height="1.6" rx=".5" fill="#444"/><rect x="34" y="43" width="42" height="1.4" rx=".3" fill="#cfcfcf"/><rect x="34" y="47" width="38" height="1.4" rx=".3" fill="#cfcfcf"/>
    <rect x="34" y="55" width="30" height="1.6" rx=".5" fill="#444"/><rect x="34" y="59" width="41" height="1.4" rx=".3" fill="#cfcfcf"/><rect x="34" y="63" width="36" height="1.4" rx=".3" fill="#cfcfcf"/>
    <rect x="34" y="72" width="20" height="2" rx=".5" fill="#111"/><rect x="34" y="75.4" width="43" height="1" fill="#6d4dfc"/>
    <rect x="34" y="80" width="40" height="1.4" rx=".3" fill="#cfcfcf"/>
  </svg>`,
  cascade: `<svg viewBox="0 0 85 110" xmlns="http://www.w3.org/2000/svg">
    <rect width="85" height="110" fill="#fff"/>
    <rect x="0" y="0" width="85" height="26" fill="#f3f4f6"/>
    <rect x="0" y="24.4" width="85" height="1.6" fill="#6d4dfc"/>
    <rect x="8" y="7" width="38" height="5" rx="1" fill="#111"/>
    <rect x="8" y="15" width="24" height="1.9" rx=".5" fill="#6d4dfc"/>
    <rect x="8" y="20" width="52" height="1.5" rx=".3" fill="#9aa0a6"/>
    <rect x="8" y="34" width="26" height="2" rx=".5" fill="#111"/><rect x="8" y="37.4" width="69" height=".9" fill="#d1d5db"/>
    <rect x="8" y="42" width="63" height="1.4" rx=".3" fill="#cfcfcf"/><rect x="8" y="46" width="57" height="1.4" rx=".3" fill="#cfcfcf"/>
    <rect x="8" y="55" width="26" height="2" rx=".5" fill="#111"/><rect x="8" y="58.4" width="69" height=".9" fill="#d1d5db"/>
    <rect x="8" y="63" width="34" height="1.7" rx=".5" fill="#444"/><rect x="8" y="67" width="61" height="1.4" rx=".3" fill="#cfcfcf"/><rect x="8" y="71" width="55" height="1.4" rx=".3" fill="#cfcfcf"/>
    <rect x="8" y="80" width="26" height="2" rx=".5" fill="#111"/><rect x="8" y="83.4" width="69" height=".9" fill="#d1d5db"/>
    <rect x="8" y="88" width="60" height="1.4" rx=".3" fill="#cfcfcf"/>
  </svg>`,
  deedy: `<svg viewBox="0 0 85 110" xmlns="http://www.w3.org/2000/svg">
    <rect width="85" height="110" fill="#fff"/>
    <rect x="8" y="10" width="20" height="5.5" rx="1" fill="#111"/><rect x="30" y="10" width="15" height="5.5" rx="1" fill="#2563eb"/>
    <rect x="58" y="8" width="19" height="1.3" rx=".3" fill="#9aa0a6"/><rect x="58" y="11" width="19" height="1.3" rx=".3" fill="#9aa0a6"/><rect x="58" y="14" width="19" height="1.3" rx=".3" fill="#9aa0a6"/>
    <rect x="8" y="19.5" width="69" height="1.2" fill="#111"/>
    <rect x="8" y="24" width="65" height="1.3" rx=".3" fill="#cfcfcf"/><rect x="8" y="27.5" width="55" height="1.3" rx=".3" fill="#cfcfcf"/>
    <rect x="8" y="34" width="18" height="1.8" rx=".5" fill="#2563eb"/><rect x="8" y="37" width="22" height=".8" fill="#e5e7eb"/>
    <rect x="8" y="41" width="20" height="1.5" rx=".5" fill="#333"/><rect x="8" y="44" width="17" height="1.2" rx=".3" fill="#bbb"/><rect x="8" y="47" width="15" height="1.2" rx=".3" fill="#bbb"/>
    <rect x="8" y="54" width="13" height="1.8" rx=".5" fill="#2563eb"/><rect x="8" y="57" width="22" height=".8" fill="#e5e7eb"/>
    <rect x="8" y="61" width="21" height="1.2" rx=".3" fill="#bbb"/><rect x="8" y="64" width="18" height="1.2" rx=".3" fill="#bbb"/>
    <rect x="36" y="34" width="24" height="1.8" rx=".5" fill="#2563eb"/><rect x="36" y="37" width="41" height=".8" fill="#e5e7eb"/>
    <rect x="36" y="41" width="30" height="1.5" rx=".5" fill="#333"/><rect x="36" y="45" width="40" height="1.3" rx=".3" fill="#cfcfcf"/><rect x="36" y="49" width="35" height="1.3" rx=".3" fill="#cfcfcf"/>
    <rect x="36" y="55" width="30" height="1.5" rx=".5" fill="#333"/><rect x="36" y="59" width="39" height="1.3" rx=".3" fill="#cfcfcf"/><rect x="36" y="63" width="34" height="1.3" rx=".3" fill="#cfcfcf"/>
    <rect x="36" y="71" width="24" height="1.8" rx=".5" fill="#2563eb"/><rect x="36" y="74" width="41" height=".8" fill="#e5e7eb"/>
    <rect x="36" y="78" width="30" height="1.5" rx=".5" fill="#333"/><rect x="36" y="82" width="38" height="1.3" rx=".3" fill="#cfcfcf"/>
  </svg>`,
  timeline: `<svg viewBox="0 0 85 110" xmlns="http://www.w3.org/2000/svg">
    <rect width="85" height="110" fill="#fff"/>
    <rect x="8" y="9" width="42" height="5.5" rx="1" fill="#111"/>
    <rect x="8" y="18" width="52" height="1.5" rx=".5" fill="#9aa0a6"/>
    <rect x="14" y="27" width="1.2" height="77" fill="#c7d2fe"/>
    <rect x="20" y="27" width="20" height="2" rx=".5" fill="#6d4dfc"/>
    <rect x="20" y="31" width="55" height="1.4" rx=".3" fill="#cfcfcf"/><rect x="20" y="35" width="48" height="1.4" rx=".3" fill="#cfcfcf"/>
    <rect x="20" y="43" width="24" height="2" rx=".5" fill="#6d4dfc"/>
    <circle cx="14.6" cy="49.6" r="2.1" fill="#fff" stroke="#6d4dfc" stroke-width="1.3"/>
    <rect x="20" y="48" width="30" height="1.6" rx=".5" fill="#333"/><rect x="20" y="52" width="52" height="1.3" rx=".3" fill="#cfcfcf"/><rect x="20" y="56" width="46" height="1.3" rx=".3" fill="#cfcfcf"/>
    <circle cx="14.6" cy="64.6" r="2.1" fill="#fff" stroke="#6d4dfc" stroke-width="1.3"/>
    <rect x="20" y="63" width="30" height="1.6" rx=".5" fill="#333"/><rect x="20" y="67" width="50" height="1.3" rx=".3" fill="#cfcfcf"/>
    <rect x="20" y="76" width="22" height="2" rx=".5" fill="#6d4dfc"/>
    <circle cx="14.6" cy="82.6" r="2.1" fill="#fff" stroke="#6d4dfc" stroke-width="1.3"/>
    <rect x="20" y="81" width="28" height="1.6" rx=".5" fill="#333"/><rect x="20" y="85" width="44" height="1.3" rx=".3" fill="#cfcfcf"/>
  </svg>`,
  twocolumn: `<svg viewBox="0 0 85 110" xmlns="http://www.w3.org/2000/svg">
    <rect width="85" height="110" fill="#fff"/>
    <rect width="28" height="110" fill="#f1f5f9"/>
    <rect x="4" y="10" width="20" height="4" rx="1" fill="#1e40af"/>
    <rect x="4" y="18" width="16" height="1.2" rx=".5" fill="#666"/>
    <rect x="4" y="21" width="14" height="1.2" rx=".5" fill="#666"/>
    <rect x="4" y="30" width="12" height="1.6" rx=".5" fill="#1e40af"/><rect x="4" y="33" width="20" height="1" fill="#1e40af22"/>
    <rect x="4" y="37" width="18" height="1.2" rx=".5" fill="#999"/>
    <rect x="4" y="48" width="12" height="1.6" rx=".5" fill="#1e40af"/><rect x="4" y="51" width="20" height="1" fill="#1e40af22"/>
    <rect x="4" y="55" width="18" height="1.2" rx=".5" fill="#333"/><rect x="4" y="59" width="16" height="1.2" rx=".5" fill="#999"/>
    <rect x="33" y="10" width="22" height="2" rx=".5" fill="#1e40af"/><rect x="33" y="13.5" width="44" height=".8" fill="#1e40af22"/>
    <rect x="33" y="18" width="36" height="1.6" rx=".5" fill="#333"/><rect x="73" y="18" width="7" height="1.6" rx=".5" fill="#999"/>
    <rect x="33" y="22" width="42" height="1.2" rx=".5" fill="#cfcfcf"/><rect x="33" y="26" width="38" height="1.2" rx=".5" fill="#cfcfcf"/>
    <rect x="33" y="34" width="34" height="1.6" rx=".5" fill="#333"/><rect x="73" y="34" width="7" height="1.6" rx=".5" fill="#999"/>
    <rect x="33" y="38" width="40" height="1.2" rx=".5" fill="#cfcfcf"/><rect x="33" y="42" width="36" height="1.2" rx=".5" fill="#cfcfcf"/>
    <rect x="33" y="52" width="22" height="2" rx=".5" fill="#1e40af"/><rect x="33" y="55.5" width="44" height=".8" fill="#1e40af22"/>
    <rect x="33" y="60" width="30" height="1.6" rx=".5" fill="#333"/><rect x="33" y="64" width="40" height="1.2" rx=".5" fill="#cfcfcf"/>
  </svg>`,
  healthcare: `<svg viewBox="0 0 85 110" xmlns="http://www.w3.org/2000/svg">
    <rect width="85" height="110" fill="#fff"/>
    <rect x="8" y="9" width="44" height="5.5" rx="1" fill="#0d9488"/>
    <rect x="8" y="17" width="52" height="1.5" rx=".5" fill="#777"/>
    <rect x="8" y="20.5" width="69" height=".6" fill="#0d9488"/>
    <rect x="6" y="25" width="73" height="16" rx="2" fill="#0d94880d" stroke="#0d948822" stroke-width=".5"/>
    <rect x="10" y="28" width="26" height="1.6" rx=".5" fill="#0d9488"/>
    <rect x="10" y="32" width="40" height="1.3" rx=".5" fill="#444"/><rect x="56" y="32" width="18" height="1.3" rx=".5" fill="#999"/>
    <rect x="10" y="36" width="36" height="1.3" rx=".5" fill="#444"/><rect x="56" y="36" width="14" height="1.3" rx=".5" fill="#999"/>
    <rect x="8" y="48" width="22" height="2" rx=".5" fill="#0d9488"/><rect x="8" y="51.5" width="69" height=".6" fill="#0d948822"/>
    <rect x="8" y="56" width="36" height="1.6" rx=".5" fill="#333"/><rect x="62" y="56" width="15" height="1.6" rx=".5" fill="#999"/>
    <rect x="8" y="60" width="60" height="1.3" rx=".5" fill="#cfcfcf"/><rect x="8" y="64" width="54" height="1.3" rx=".5" fill="#cfcfcf"/>
    <rect x="8" y="74" width="22" height="2" rx=".5" fill="#0d9488"/><rect x="8" y="77.5" width="69" height=".6" fill="#0d948822"/>
    <rect x="8" y="82" width="60" height="1.3" rx=".5" fill="#cfcfcf"/>
  </svg>`,
  sales: `<svg viewBox="0 0 85 110" xmlns="http://www.w3.org/2000/svg">
    <rect width="85" height="110" fill="#fff"/>
    <rect x="8" y="9" width="40" height="5.5" rx="1" fill="#111"/>
    <rect x="8" y="16" width="24" height="2" rx=".5" fill="#dc2626"/>
    <rect x="8" y="20.5" width="69" height=".8" fill="#dc2626"/>
    <rect x="6" y="25" width="73" height="14" rx="2" fill="#dc262608" stroke="#dc262618" stroke-width=".5"/>
    <rect x="11" y="29" width="12" height="4" rx="1" fill="#dc2626"/><rect x="11" y="34" width="14" height="1.2" rx=".5" fill="#999"/>
    <rect x="30" y="29" width="12" height="4" rx="1" fill="#dc2626"/><rect x="30" y="34" width="14" height="1.2" rx=".5" fill="#999"/>
    <rect x="49" y="29" width="12" height="4" rx="1" fill="#dc2626"/><rect x="49" y="34" width="14" height="1.2" rx=".5" fill="#999"/>
    <rect x="8" y="46" width="22" height="2" rx=".5" fill="#dc2626"/><rect x="8" y="49.5" width="69" height=".6" fill="#dc262622"/>
    <rect x="8" y="54" width="36" height="1.6" rx=".5" fill="#333"/><rect x="62" y="54" width="15" height="1.6" rx=".5" fill="#999"/>
    <rect x="8" y="58" width="60" height="1.3" rx=".5" fill="#cfcfcf"/><rect x="8" y="62" width="54" height="1.3" rx=".5" fill="#cfcfcf"/>
    <rect x="8" y="72" width="22" height="2" rx=".5" fill="#dc2626"/><rect x="8" y="75.5" width="69" height=".6" fill="#dc262622"/>
    <rect x="8" y="80" width="60" height="1.3" rx=".5" fill="#cfcfcf"/>
  </svg>`,
  ats: `<svg viewBox="0 0 85 110" xmlns="http://www.w3.org/2000/svg">
    <rect width="85" height="110" fill="#fff"/>
    <rect x="22" y="10" width="41" height="5" rx="1" fill="#000"/>
    <rect x="18" y="18" width="49" height="1.5" rx=".5" fill="#555"/>
    <rect x="8" y="28" width="22" height="2" rx=".5" fill="#000"/><rect x="8" y="31.5" width="69" height=".7" fill="#000"/>
    <rect x="8" y="36" width="62" height="1.3" rx=".5" fill="#cfcfcf"/><rect x="8" y="40" width="56" height="1.3" rx=".5" fill="#cfcfcf"/>
    <rect x="8" y="50" width="22" height="2" rx=".5" fill="#000"/><rect x="8" y="53.5" width="69" height=".7" fill="#000"/>
    <rect x="8" y="58" width="36" height="1.6" rx=".5" fill="#333"/><rect x="62" y="58" width="15" height="1.6" rx=".5" fill="#999"/>
    <rect x="8" y="62" width="60" height="1.3" rx=".5" fill="#cfcfcf"/><rect x="8" y="66" width="54" height="1.3" rx=".5" fill="#cfcfcf"/>
    <rect x="8" y="76" width="22" height="2" rx=".5" fill="#000"/><rect x="8" y="79.5" width="69" height=".7" fill="#000"/>
    <rect x="8" y="84" width="36" height="1.6" rx=".5" fill="#333"/><rect x="8" y="88" width="58" height="1.3" rx=".5" fill="#cfcfcf"/>
  </svg>`,
  wharton: `<svg viewBox="0 0 85 110" xmlns="http://www.w3.org/2000/svg">
    <rect width="85" height="110" fill="#fff"/>
    <rect x="18" y="10" width="49" height="4.5" rx="1" fill="#111"/>
    <rect x="22" y="17" width="41" height="1.6" rx=".5" fill="#777"/>
    <rect x="8" y="21" width="69" height=".8" fill="#111"/>
    <rect x="26" y="28" width="33" height="1.8" rx=".5" fill="#111"/><rect x="8" y="31" width="69" height=".5" fill="#111"/>
    <rect x="8" y="35" width="36" height="1.6" rx=".5" fill="#333"/><rect x="60" y="35" width="17" height="1.4" rx=".5" fill="#999"/>
    <rect x="8" y="39" width="63" height="1.2" rx=".5" fill="#d4d4d4"/><rect x="8" y="42.5" width="57" height="1.2" rx=".5" fill="#d4d4d4"/>
    <rect x="8" y="48" width="36" height="1.6" rx=".5" fill="#333"/><rect x="60" y="48" width="17" height="1.4" rx=".5" fill="#999"/>
    <rect x="8" y="52" width="60" height="1.2" rx=".5" fill="#d4d4d4"/><rect x="8" y="55.5" width="55" height="1.2" rx=".5" fill="#d4d4d4"/>
    <rect x="26" y="63" width="33" height="1.8" rx=".5" fill="#111"/><rect x="8" y="66" width="69" height=".5" fill="#111"/>
    <rect x="8" y="70" width="36" height="1.6" rx=".5" fill="#333"/><rect x="60" y="70" width="17" height="1.4" rx=".5" fill="#999"/>
    <rect x="8" y="74" width="61" height="1.2" rx=".5" fill="#d4d4d4"/>
    <rect x="26" y="82" width="33" height="1.8" rx=".5" fill="#111"/><rect x="8" y="85" width="69" height=".5" fill="#111"/>
    <rect x="8" y="89" width="58" height="1.2" rx=".5" fill="#d4d4d4"/>
  </svg>`,
  plain: `<svg viewBox="0 0 85 110" xmlns="http://www.w3.org/2000/svg">
    <rect width="85" height="110" fill="#fff"/>
    <rect x="22" y="10" width="41" height="5" rx="1" fill="#111"/>
    <rect x="24" y="18" width="37" height="1.6" rx=".5" fill="#777"/>
    <rect x="8" y="26" width="26" height="2" rx=".5" fill="#111"/><rect x="8" y="29.5" width="69" height=".6" fill="#333"/>
    <rect x="8" y="34" width="36" height="1.6" rx=".5" fill="#333"/><rect x="62" y="34" width="15" height="1.4" rx=".5" fill="#999"/>
    <rect x="8" y="38" width="63" height="1.2" rx=".5" fill="#d4d4d4"/><rect x="8" y="41.5" width="57" height="1.2" rx=".5" fill="#d4d4d4"/>
    <rect x="8" y="48" width="26" height="2" rx=".5" fill="#111"/><rect x="8" y="51.5" width="69" height=".6" fill="#333"/>
    <rect x="8" y="56" width="36" height="1.6" rx=".5" fill="#333"/><rect x="62" y="56" width="15" height="1.4" rx=".5" fill="#999"/>
    <rect x="8" y="60" width="61" height="1.2" rx=".5" fill="#d4d4d4"/><rect x="8" y="63.5" width="55" height="1.2" rx=".5" fill="#d4d4d4"/>
    <rect x="8" y="70" width="26" height="2" rx=".5" fill="#111"/><rect x="8" y="73.5" width="69" height=".6" fill="#333"/>
    <rect x="8" y="78" width="36" height="1.6" rx=".5" fill="#333"/>
    <rect x="8" y="82" width="58" height="1.2" rx=".5" fill="#d4d4d4"/>
    <rect x="8" y="89" width="26" height="2" rx=".5" fill="#111"/><rect x="8" y="92.5" width="69" height=".6" fill="#333"/>
    <rect x="8" y="97" width="56" height="1.2" rx=".5" fill="#d4d4d4"/>
  </svg>`,
  mit: `<svg viewBox="0 0 85 110" xmlns="http://www.w3.org/2000/svg">
    <rect width="85" height="110" fill="#fff"/>
    <rect x="8" y="9" width="48" height="6" rx="1" fill="#111"/>
    <rect x="8" y="18" width="42" height="1.8" rx=".5" fill="#888"/>
    <rect x="8" y="22" width="69" height="2" fill="#8a1a2b"/>
    <rect x="8" y="30" width="22" height="1.8" rx=".5" fill="#8a1a2b"/>
    <rect x="8" y="35" width="36" height="1.6" rx=".5" fill="#333"/><rect x="62" y="35" width="15" height="1.4" rx=".5" fill="#999"/>
    <polygon points="8,40 10,41.2 8,42.4" fill="#8a1a2b"/><rect x="11" y="40" width="58" height="1.3" rx=".5" fill="#d4d4d4"/>
    <polygon points="8,44 10,45.2 8,46.4" fill="#8a1a2b"/><rect x="11" y="44" width="52" height="1.3" rx=".5" fill="#d4d4d4"/>
    <rect x="8" y="52" width="22" height="1.8" rx=".5" fill="#8a1a2b"/>
    <rect x="8" y="57" width="36" height="1.6" rx=".5" fill="#333"/><rect x="62" y="57" width="15" height="1.4" rx=".5" fill="#999"/>
    <polygon points="8,62 10,63.2 8,64.4" fill="#8a1a2b"/><rect x="11" y="62" width="60" height="1.3" rx=".5" fill="#d4d4d4"/>
    <polygon points="8,66 10,67.2 8,68.4" fill="#8a1a2b"/><rect x="11" y="66" width="54" height="1.3" rx=".5" fill="#d4d4d4"/>
    <rect x="8" y="74" width="22" height="1.8" rx=".5" fill="#8a1a2b"/>
    <rect x="8" y="79" width="18" height="3.5" rx="1.5" fill="#f3e8ea"/><rect x="28" y="79" width="22" height="3.5" rx="1.5" fill="#f3e8ea"/>
    <rect x="52" y="79" width="16" height="3.5" rx="1.5" fill="#f3e8ea"/>
    <rect x="8" y="85" width="20" height="3.5" rx="1.5" fill="#f3e8ea"/><rect x="30" y="85" width="24" height="3.5" rx="1.5" fill="#f3e8ea"/>
  </svg>`,
  googledocs: `<svg viewBox="0 0 85 110" xmlns="http://www.w3.org/2000/svg">
    <rect width="85" height="110" fill="#fff"/>
    <rect x="8" y="10" width="42" height="6" rx="1" fill="#202124"/>
    <rect x="8" y="19" width="30" height="1.8" rx=".5" fill="#1a73e8"/>
    <rect x="8" y="25" width="52" height="1.4" rx=".5" fill="#5f6368"/>
    <rect x="8" y="34" width="20" height="1.8" rx=".5" fill="#1a73e8"/><rect x="8" y="37.4" width="69" height=".7" fill="#dadce0"/>
    <rect x="8" y="42" width="36" height="1.6" rx=".5" fill="#202124"/><rect x="62" y="42" width="15" height="1.4" rx=".5" fill="#9aa0a6"/>
    <rect x="8" y="46" width="30" height="1.3" rx=".5" fill="#5f6368"/>
    <rect x="8" y="50" width="62" height="1.3" rx=".5" fill="#dadce0"/><rect x="8" y="54" width="56" height="1.3" rx=".5" fill="#dadce0"/>
    <rect x="8" y="63" width="20" height="1.8" rx=".5" fill="#1a73e8"/><rect x="8" y="66.4" width="69" height=".7" fill="#dadce0"/>
    <rect x="8" y="71" width="36" height="1.6" rx=".5" fill="#202124"/><rect x="62" y="71" width="15" height="1.4" rx=".5" fill="#9aa0a6"/>
    <rect x="8" y="75" width="60" height="1.3" rx=".5" fill="#dadce0"/>
    <rect x="8" y="84" width="20" height="1.8" rx=".5" fill="#1a73e8"/><rect x="8" y="87.4" width="69" height=".7" fill="#dadce0"/>
    <rect x="8" y="92" width="54" height="1.3" rx=".5" fill="#dadce0"/>
  </svg>`,
  notion: `<svg viewBox="0 0 85 110" xmlns="http://www.w3.org/2000/svg">
    <rect width="85" height="110" fill="#fff"/>
    <rect x="8" y="9" width="48" height="6.5" rx="1" fill="#37352f"/>
    <rect x="8" y="18" width="30" height="1.8" rx=".5" fill="#787774"/>
    <rect x="8" y="23" width="16" height="3" rx="1.5" fill="#f1f1ef"/><rect x="26" y="23" width="22" height="3" rx="1.5" fill="#f1f1ef"/><rect x="50" y="23" width="14" height="3" rx="1.5" fill="#f1f1ef"/>
    <rect x="8" y="30" width="69" height=".5" fill="#e3e2e0"/>
    <rect x="8" y="35" width="16" height="1.6" rx=".5" fill="#9b9a97" style="font-variant:small-caps"/>
    <rect x="8" y="39.5" width="2" height="9" fill="#e3e2e0"/>
    <rect x="13" y="40" width="30" height="1.6" rx=".5" fill="#37352f"/><rect x="55" y="40" width="14" height="1.4" rx=".5" fill="#9b9a97"/>
    <rect x="13" y="44" width="55" height="1.3" rx=".5" fill="#d4d4d4"/><rect x="13" y="48" width="48" height="1.3" rx=".5" fill="#d4d4d4"/>
    <rect x="8" y="54.5" width="2" height="9" fill="#e3e2e0"/>
    <rect x="13" y="55" width="28" height="1.6" rx=".5" fill="#37352f"/><rect x="55" y="55" width="14" height="1.4" rx=".5" fill="#9b9a97"/>
    <rect x="13" y="59" width="52" height="1.3" rx=".5" fill="#d4d4d4"/><rect x="13" y="63" width="46" height="1.3" rx=".5" fill="#d4d4d4"/>
    <rect x="8" y="72" width="16" height="1.6" rx=".5" fill="#9b9a97"/>
    <rect x="8" y="77" width="14" height="3" rx="1.5" fill="#f1f1ef"/><rect x="24" y="77" width="18" height="3" rx="1.5" fill="#f1f1ef"/><rect x="44" y="77" width="16" height="3" rx="1.5" fill="#f1f1ef"/>
    <rect x="8" y="82" width="20" height="3" rx="1.5" fill="#f1f1ef"/><rect x="30" y="82" width="12" height="3" rx="1.5" fill="#f1f1ef"/>
  </svg>`,
  sidebar: `<svg viewBox="0 0 85 110" xmlns="http://www.w3.org/2000/svg">
    <rect width="85" height="110" fill="#fff"/>
    <rect x="0" y="0" width="24" height="110" fill="#111827"/>
    <rect x="5" y="10" width="14" height="14" rx="7" fill="#6d4dfc"/>
    <rect x="5" y="28" width="14" height="2.5" rx="1" fill="#fff"/>
    <rect x="5" y="33" width="10" height="1.5" rx=".5" fill="#6d4dfc" opacity=".8"/>
    <rect x="5" y="40" width="8" height="1.2" rx=".5" fill="#6d4dfc"/><rect x="5" y="42.5" width="12" height=".6" fill="#1f2937"/>
    <rect x="5" y="46" width="14" height="1" rx=".5" fill="rgba(255,255,255,.4)"/>
    <rect x="5" y="49" width="12" height="1" rx=".5" fill="rgba(255,255,255,.4)"/>
    <rect x="5" y="52" width="14" height="1" rx=".5" fill="rgba(255,255,255,.4)"/>
    <rect x="5" y="59" width="8" height="1.2" rx=".5" fill="#6d4dfc"/><rect x="5" y="61.5" width="12" height=".6" fill="#1f2937"/>
    <rect x="5" y="65" width="6" height="2" rx="1" fill="rgba(255,255,255,.08)"/><rect x="12" y="65" width="6" height="2" rx="1" fill="rgba(255,255,255,.08)"/>
    <rect x="5" y="69" width="8" height="2" rx="1" fill="rgba(255,255,255,.08)"/><rect x="5" y="73" width="6" height="2" rx="1" fill="rgba(255,255,255,.08)"/>
    <rect x="5" y="80" width="8" height="1.2" rx=".5" fill="#6d4dfc"/><rect x="5" y="82.5" width="12" height=".6" fill="#1f2937"/>
    <rect x="5" y="86" width="14" height="1" rx=".5" fill="rgba(255,255,255,.35)"/>
    <rect x="5" y="89" width="12" height="1" rx=".5" fill="rgba(255,255,255,.35)"/>
    <rect x="30" y="10" width="20" height="2.5" rx="1" fill="#6d4dfc"/><rect x="30" y="14" width="47" height="1.2" fill="#6d4dfc" opacity=".25"/>
    <rect x="30" y="19" width="45" height="1.5" rx=".5" fill="#94a3b8"/>
    <rect x="30" y="23" width="40" height="1.5" rx=".5" fill="#94a3b8"/>
    <rect x="30" y="32" width="20" height="2.5" rx="1" fill="#6d4dfc"/><rect x="30" y="36" width="47" height="1.2" fill="#6d4dfc" opacity=".25"/>
    <rect x="30" y="41" width="36" height="1.6" rx=".5" fill="#1f2937"/><rect x="73" y="41" width="7" height="1.4" rx=".5" fill="#9ca3af"/>
    <rect x="30" y="45" width="42" height="1.3" rx=".5" fill="#d1d5db"/><rect x="30" y="49" width="38" height="1.3" rx=".5" fill="#d1d5db"/>
    <rect x="30" y="56" width="36" height="1.6" rx=".5" fill="#1f2937"/><rect x="73" y="56" width="7" height="1.4" rx=".5" fill="#9ca3af"/>
    <rect x="30" y="60" width="40" height="1.3" rx=".5" fill="#d1d5db"/><rect x="30" y="64" width="35" height="1.3" rx=".5" fill="#d1d5db"/>
  </svg>`,
  federal: `<svg viewBox="0 0 85 110" xmlns="http://www.w3.org/2000/svg">
    <rect width="85" height="110" fill="#fff"/>
    <rect x="18" y="9" width="49" height="5.5" rx="1" fill="#000"/>
    <rect x="22" y="17" width="41" height="1.5" rx=".5" fill="#333"/>
    <rect x="8" y="22" width="69" height="2" fill="#000"/>
    <rect x="8" y="30" width="32" height="2.2" rx=".5" fill="#000"/><rect x="8" y="33.5" width="69" height="1" fill="#000"/>
    <rect x="8" y="38" width="58" height="1.5" rx=".5" fill="#999"/><rect x="8" y="42" width="65" height="1.5" rx=".5" fill="#999"/>
    <rect x="8" y="50" width="24" height="2.2" rx=".5" fill="#000"/><rect x="8" y="53.5" width="69" height="1" fill="#000"/>
    <rect x="8" y="58" width="36" height="1.6" rx=".5" fill="#333"/><rect x="62" y="58" width="15" height="1.4" rx=".5" fill="#999"/>
    <rect x="8" y="62" width="65" height="1.3" rx=".5" fill="#cfcfcf"/><rect x="8" y="66" width="60" height="1.3" rx=".5" fill="#cfcfcf"/><rect x="8" y="70" width="63" height="1.3" rx=".5" fill="#cfcfcf"/>
    <rect x="8" y="78" width="24" height="2.2" rx=".5" fill="#000"/><rect x="8" y="81.5" width="69" height="1" fill="#000"/>
    <rect x="8" y="86" width="36" height="1.6" rx=".5" fill="#333"/><rect x="62" y="86" width="15" height="1.4" rx=".5" fill="#999"/>
    <rect x="8" y="90" width="62" height="1.3" rx=".5" fill="#cfcfcf"/><rect x="8" y="94" width="57" height="1.3" rx=".5" fill="#cfcfcf"/>
  </svg>`,
  academic: `<svg viewBox="0 0 85 110" xmlns="http://www.w3.org/2000/svg">
    <rect width="85" height="110" fill="#fff"/>
    <rect x="14" y="9" width="57" height="5.5" rx="1" fill="#1e3a5f"/>
    <rect x="26" y="17" width="33" height="1.5" rx=".5" fill="#555" opacity=".8"/>
    <rect x="18" y="21" width="49" height="1.2" rx=".5" fill="#666"/>
    <rect x="8" y="26" width="69" height=".5" fill="#1e3a5f"/>
    <rect x="8" y="31" width="40" height="2" rx=".5" fill="#1e3a5f" opacity=".7"/>
    <rect x="8" y="34.4" width="69" height=".4" fill="#1e3a5f" opacity=".25"/>
    <rect x="8" y="39" width="60" height="1.4" rx=".5" fill="#999" opacity=".7"/>
    <rect x="8" y="47" width="52" height="2" rx=".5" fill="#1e3a5f" opacity=".7"/>
    <rect x="8" y="50.4" width="69" height=".4" fill="#1e3a5f" opacity=".25"/>
    <rect x="8" y="55" width="34" height="1.6" rx=".5" fill="#333"/><rect x="62" y="55" width="15" height="1.4" rx=".5" fill="#666" opacity=".7"/>
    <rect x="8" y="59" width="62" height="1.3" rx=".5" fill="#cfcfcf"/><rect x="8" y="63" width="56" height="1.3" rx=".5" fill="#cfcfcf"/>
    <rect x="8" y="70" width="34" height="1.6" rx=".5" fill="#333"/><rect x="62" y="70" width="15" height="1.4" rx=".5" fill="#666" opacity=".7"/>
    <rect x="8" y="74" width="60" height="1.3" rx=".5" fill="#cfcfcf"/><rect x="8" y="78" width="54" height="1.3" rx=".5" fill="#cfcfcf"/>
    <rect x="8" y="86" width="32" height="2" rx=".5" fill="#1e3a5f" opacity=".7"/>
    <rect x="8" y="89.4" width="69" height=".4" fill="#1e3a5f" opacity=".25"/>
    <rect x="8" y="94" width="58" height="1.3" rx=".5" fill="#cfcfcf"/>
  </svg>`,
  infographic: `<svg viewBox="0 0 85 110" xmlns="http://www.w3.org/2000/svg">
    <rect width="85" height="110" fill="#fff"/>
    <rect x="0" y="0" width="85" height="30" fill="#6d4dfc"/>
    <circle cx="72" cy="15" r="16" fill="rgba(255,255,255,.06)"/>
    <rect x="8" y="6" width="44" height="5.5" rx="1" fill="#fff"/>
    <rect x="8" y="14" width="26" height="1.8" rx=".5" fill="rgba(255,255,255,.7)"/>
    <rect x="8" y="20" width="16" height="1.2" rx=".5" fill="rgba(255,255,255,.55)"/><rect x="28" y="20" width="20" height="1.2" rx=".5" fill="rgba(255,255,255,.55)"/>
    <rect x="8" y="36" width="14" height="1.8" rx=".5" fill="#6d4dfc"/><rect x="24" y="36.7" width="53" height="1" fill="#6d4dfc" opacity=".15"/>
    <rect x="24" y="42" width="10" height="1" rx=".5" fill="#374151"/><rect x="36" y="42" width="36" height="4" rx="2" fill="#e5e7eb"/><rect x="36" y="42" width="30" height="4" rx="2" fill="#6d4dfc" opacity=".4"/>
    <rect x="24" y="49" width="8" height="1" rx=".5" fill="#374151"/><rect x="36" y="49" width="36" height="4" rx="2" fill="#e5e7eb"/><rect x="36" y="49" width="24" height="4" rx="2" fill="#6d4dfc" opacity=".4"/>
    <rect x="24" y="56" width="10" height="1" rx=".5" fill="#374151"/><rect x="36" y="56" width="36" height="4" rx="2" fill="#e5e7eb"/><rect x="36" y="56" width="20" height="4" rx="2" fill="#6d4dfc" opacity=".4"/>
    <rect x="8" y="67" width="18" height="1.8" rx=".5" fill="#6d4dfc"/><rect x="28" y="67.7" width="49" height="1" fill="#6d4dfc" opacity=".15"/>
    <rect x="8" y="72.5" width="2" height="8" fill="#6d4dfc" opacity=".2"/>
    <circle cx="9" cy="74" r="3" fill="#6d4dfc"/>
    <rect x="14" y="73" width="30" height="1.6" rx=".5" fill="#1f2937"/><rect x="60" y="73" width="14" height="1.4" rx=".5" fill="#9ca3af"/>
    <rect x="14" y="77" width="55" height="1.3" rx=".5" fill="#d1d5db"/>
    <rect x="8" y="84.5" width="2" height="8" fill="#6d4dfc" opacity=".2"/>
    <circle cx="9" cy="86" r="3" fill="#6d4dfc"/>
    <rect x="14" y="85" width="28" height="1.6" rx=".5" fill="#1f2937"/><rect x="60" y="85" width="14" height="1.4" rx=".5" fill="#9ca3af"/>
    <rect x="14" y="89" width="52" height="1.3" rx=".5" fill="#d1d5db"/>
  </svg>`,
};

// ============ Personal ============
function renderPersonal() {
  const p = resume.personal;
  return `
    <div class="section-card">
      <div class="section-head">
        <h2>${ICON('user')} Personal Info</h2>
        <button class="ai-btn" onclick="aiImprove('summary')">${ICON('sparkle','ico ico-sm')} AI Improve</button>
      </div>
      <div class="form-field"><label for="field-personal.fullName">Full Name</label><input id="field-personal.fullName" data-bind="personal.fullName" value="${esc(p.fullName)}"></div>
      <div class="form-field"><label for="field-personal.email">Email</label><input id="field-personal.email" data-bind="personal.email" value="${esc(p.email)}" type="email"></div>
      <div class="grid-2">
        <div class="form-field"><label for="field-personal.phone">Phone</label><input id="field-personal.phone" data-bind="personal.phone" value="${esc(p.phone)}"></div>
        <div class="form-field"><label for="field-personal.location">Location</label><input id="field-personal.location" data-bind="personal.location" value="${esc(p.location)}"></div>
      </div>
      <div class="grid-2">
        <div class="form-field"><label for="field-personal.linkedin">LinkedIn URL</label><input id="field-personal.linkedin" data-bind="personal.linkedin" value="${esc(p.linkedin)}"></div>
        <div class="form-field"><label for="field-personal.github">GitHub URL</label><input id="field-personal.github" data-bind="personal.github" value="${esc(p.github)}"></div>
      </div>
      <div class="form-field"><label for="field-personal.website">Personal Website</label><input id="field-personal.website" data-bind="personal.website" value="${esc(p.website)}"></div>
      <div class="form-field">
        <label for="field-personal.summary">Professional Summary</label>
        <textarea id="field-personal.summary" data-bind="personal.summary" rows="4" placeholder="A short summary highlighting your strengths…">${esc(p.summary)}</textarea>
      </div>
      ${navRow('template','experience')}
    </div>`;
}

// ============ Custom (user-defined) sections ============
// Metadata: resume.customize.customSections = [{ key, title }]; entries live in
// resume[key] (array), so all the generic editing machinery works unchanged.
function _customSections() {
  resume.customize = resume.customize || {};
  if (!Array.isArray(resume.customize.customSections)) resume.customize.customSections = [];
  return resume.customize.customSections;
}
function _ensureCustomSections() {
  _customSections().forEach(function (m) { if (!Array.isArray(resume[m.key])) resume[m.key] = []; });
}
function isCustomSection(key) { return _customSections().some(function (m) { return m.key === key; }); }
function _customTitle(key) { var m = _customSections().find(function (x) { return x.key === key; }); return m ? m.title : 'Section'; }

function addCustomSection() {
  _ensureCustomSections();
  var key = 'custom_' + Date.now().toString(36);
  resume[key] = [];
  _customSections().push({ key: key, title: 'New Section' });
  resume.customize.sections = resume.customize.sections || {};
  resume.customize.sections[key] = true;
  resume.customize.sectionOrder = Array.isArray(resume.customize.sectionOrder) ? resume.customize.sectionOrder : [];
  resume.customize.sectionOrder.push(key);
  save();
  renderCustomNav();
  currentSection = key;
  document.querySelectorAll('.sidebar-item').forEach(function (i) { i.classList.toggle('active', i.dataset.section === key); });
  renderMain();
  setTimeout(function () { var t = document.getElementById('custom-title-input'); if (t) { t.focus(); t.select(); } }, 40);
}

function deleteCustomSection(key) {
  var metas = _customSections();
  var idx = metas.findIndex(function (m) { return m.key === key; });
  if (idx === -1) return;
  metas.splice(idx, 1);
  delete resume[key];
  if (resume.customize.sections) delete resume.customize.sections[key];
  if (Array.isArray(resume.customize.sectionOrder)) resume.customize.sectionOrder = resume.customize.sectionOrder.filter(function (k) { return k !== key; });
  save();
  renderCustomNav();
  currentSection = 'template';
  document.querySelectorAll('.sidebar-item').forEach(function (i) { i.classList.toggle('active', i.dataset.section === 'template'); });
  renderMain();
  toast('Section deleted', { type: 'info' });
}

function renameCustomSection(key, title) {
  var m = _customSections().find(function (x) { return x.key === key; });
  if (!m) return;
  m.title = title || 'Section';
  save();
  renderCustomNav();
  schedulePreview();
}

// Build the sidebar nav items for custom sections + wire the "Add section" button.
function renderCustomNav() {
  var slot = document.getElementById('custom-nav');
  if (slot) {
    slot.innerHTML = _customSections().map(function (m) {
      var active = currentSection === m.key ? ' active' : '';
      var done = Array.isArray(resume[m.key]) && resume[m.key].length ? ' has-content' : '';
      return '<div class="sidebar-item' + active + done + '" data-section="' + m.key + '">'
        + ICON('doc') + '<span>' + esc(m.title || 'Section') + '</span>'
        + (resume[m.key] && resume[m.key].length
            ? '<span class="s-check"><svg viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="1.5 5 4 7.5 8.5 2.5"/></svg></span>'
            : '<span class="s-dot"></span>')
        + '</div>';
    }).join('');
    slot.querySelectorAll('.sidebar-item').forEach(function (item) {
      item.addEventListener('click', function () {
        document.querySelectorAll('.sidebar-item').forEach(function (i) { i.classList.remove('active'); });
        item.classList.add('active');
        currentSection = item.dataset.section;
        renderMain();
      });
    });
  }
  var addBtn = document.getElementById('sidebar-add-section');
  if (addBtn && !addBtn._wired) {
    addBtn._wired = true;
    addBtn.innerHTML = ICON('plus') + '<span>Add section</span>';
    addBtn.addEventListener('click', addCustomSection);
  }
}

// Editor panel for one custom section: rename, delete, plus the generic entry list.
function renderCustomSection(key) {
  _ensureCustomSections();
  if (!Array.isArray(resume[key])) resume[key] = [];
  var title = _customTitle(key);
  var fields = [['Heading', 'heading'], ['Subheading', 'subheading'], ['Date', 'date']];
  var list = resume[key];
  return `
    <div class="section-card">
      <div class="section-head">
        <h2>${ICON('doc')} <input id="custom-title-input" value="${esc(title)}" placeholder="Section title"
          oninput="renameCustomSection('${key}', this.value)"
          class="custom-title-input"></h2>
        <button class="ai-btn" onclick="aiImprove('${key}')">${ICON('sparkle','ico ico-sm')} AI Improve</button>
      </div>
      <p class="muted-text" style="font-size:12.5px;margin:-4px 0 14px;">A section you control, add anything: languages, patents, interests, references, and more.</p>
      ${list.length === 0 ? `<div class="empty-state">No entries yet. Add your first one below.</div>`
        : `<div class="drag-list">${list.map((it, i) => itemCard(key, i, fields.map(f => [f[0], f[1], it[f[1]]]), 'description', it.description)).join('')}</div>`}
      <button class="add-btn" onclick='addItem("${key}",${JSON.stringify(blank(fields, 'description'))})'>${ICON('plus','ico ico-sm')} Add entry</button>
      <div class="action-row" style="margin-top:16px;">
        <button class="btn btn-ghost btn-sm danger-text" onclick="deleteCustomSection('${key}')">${ICON('trash','ico ico-sm')} Delete section</button>
        <button class="btn btn-primary btn-sm" onclick="nextSection('customize')">Done ${ICON('arrowRight')}</button>
      </div>
    </div>`;
}

// ============ Experience / list-style sections ============
function renderExperience() {
  return `
    <div class="section-card">
      <div class="section-head">
        <h2>${ICON('briefcase')} Experience</h2>
        <button class="ai-btn" onclick="aiImprove('experience')">${ICON('sparkle','ico ico-sm')} AI Improve</button>
      </div>
      ${resume.experience.length === 0 ? `<div class="empty-state">Add your first role to begin.</div>`
        : `<div class="drag-list">${resume.experience.map((e,i) => itemCard('experience', i, [
            ['Job Title','title',e.title], ['Company','company',e.company],
            ['Start Date','start',e.start], ['End Date / Present','end',e.end],
            ['Location','location',e.location]
          ], 'description', e.description)).join('')}</div>`}
      <button class="add-btn" onclick="addItem('experience',{title:'',company:'',start:'',end:'',location:'',description:''})">${ICON('plus','ico ico-sm')} Add Experience</button>
      ${navRow('personal','education')}
    </div>`;
}

function renderEducation() {
  return `
    <div class="section-card">
      <div class="section-head"><h2>${ICON('grad')} Education</h2></div>
      ${resume.education.length === 0 ? `<div class="empty-state">Add your education.</div>`
        : `<div class="drag-list">${resume.education.map((e,i) => itemCard('education', i, [
            ['School','school',e.school], ['Degree','degree',e.degree],
            ['Field of Study','field',e.field], ['GPA','gpa',e.gpa],
            ['Start','start',e.start], ['End','end',e.end]
          ], 'notes', e.notes)).join('')}</div>`}
      <button class="add-btn" onclick="addItem('education',{school:'',degree:'',field:'',gpa:'',start:'',end:'',notes:''})">${ICON('plus','ico ico-sm')} Add Education</button>
      ${navRow('experience','skills')}
    </div>`;
}

function renderSkills() {
  const items = resume.skills.categories.flatMap(c=>c.items);
  const pillsHtml = items.map(function(sk, i) {
    return '<span class="tag-pill">' + esc(sk)
      + '<button type="button" data-skill-rm="' + i + '" title="Remove">&times;</button></span>';
  }).join('');
  return `
    <div class="section-card">
      <div class="section-head">
        <h2>${ICON('bolt')} Skills</h2>
        <button class="ai-btn" onclick="aiSuggestSkills()">${ICON('sparkle','ico ico-sm')} Suggest from Experience</button>
      </div>
      <div class="tag-input-wrap" id="tag-input-wrap" onclick="_focusSkillInput()">
        ${pillsHtml}
        <input id="skill-inp" placeholder="${items.length ? 'Add another skill...' : 'Type a skill and press Enter or comma...'}" autocomplete="off">
      </div>
      <div class="tag-hint">Press <strong>Enter</strong> or <strong>,</strong> after each skill. Click &times; to remove.</div>
      ${navRow('education','projects')}
    </div>`;
}

function _focusSkillInput() { var el = document.getElementById('skill-inp'); if (el) el.focus(); }

// Remove the Nth skill counting across ALL categories (the pills are a flattened list,
// so a flat index does not map to categories[0] once there is more than one category).
function _removeSkillAt(flatIdx) {
  var cats = (resume.skills && resume.skills.categories) || [];
  var i = flatIdx;
  for (var ci = 0; ci < cats.length; ci++) {
    var its = cats[ci].items || [];
    if (i < its.length) { its.splice(i, 1); return; }
    i -= its.length;
  }
}

function _bindTagInput() {
  var inp = document.getElementById('skill-inp');
  var wrap = document.getElementById('tag-input-wrap');
  if (!inp) return;

  function addSkill(val) {
    var sk = val.trim().replace(/,+$/, '').trim();
    if (!sk) return;
    var items = resume.skills.categories.flatMap(function(c){return c.items;});
    if (items.map(function(x){return x.toLowerCase();}).includes(sk.toLowerCase())) return;
    if (!resume.skills.categories.length) resume.skills.categories.push({name:'All',items:[]});
    resume.skills.categories[0].items.push(sk);
    save();
    // Re-render just the wrap content without full renderMain for snappy UX
    _refreshTagPills();
  }

  inp.addEventListener('keydown', function(e) {
    if ((e.key === 'Enter' && !e.isComposing) || e.key === ',') {
      e.preventDefault();
      addSkill(inp.value);
      inp.value = '';
    } else if (e.key === 'Backspace' && inp.value === '') {
      // Remove the last skill across all categories (not just category 0).
      var cats = resume.skills.categories, popped = false;
      for (var ci = cats.length - 1; ci >= 0; ci--) {
        if (cats[ci].items && cats[ci].items.length) { cats[ci].items.pop(); popped = true; break; }
      }
      if (popped) { save(); _refreshTagPills(); }
    }
  });
  inp.addEventListener('blur', function() {
    if (inp.value.trim()) { addSkill(inp.value); inp.value = ''; }
  });

  // Remove pill buttons
  if (wrap) wrap.addEventListener('click', function(e) {
    var btn = e.target.closest('[data-skill-rm]');
    if (!btn) return;
    var idx = +btn.dataset.skillRm;
    _removeSkillAt(idx);   // pills are a FLAT list across all categories; map the flat index back
    save(); _refreshTagPills();
  });
}

function _refreshTagPills() {
  var wrap = document.getElementById('tag-input-wrap');
  var inp  = document.getElementById('skill-inp');
  if (!wrap || !inp) return;
  var items = resume.skills.categories.flatMap(function(c){return c.items;});
  // Remove existing pills (not the input)
  Array.from(wrap.querySelectorAll('.tag-pill')).forEach(function(p){p.remove();});
  var frag = document.createDocumentFragment();
  items.forEach(function(sk, i) {
    var span = document.createElement('span'); span.className = 'tag-pill';
    span.innerHTML = esc(sk) + '<button type="button" data-skill-rm="' + i + '" title="Remove">&times;</button>';
    frag.appendChild(span);
  });
  wrap.insertBefore(frag, inp);
  inp.placeholder = items.length ? 'Add another skill...' : 'Type a skill and press Enter or comma...';
  // Keep the live preview and the health score in sync with every skill change,
  // the same way the normal form fields do on input. Without this the preview
  // kept showing skills that had already been added/removed in the form.
  schedulePreview();
  if (typeof _refreshCompletion === 'function') _refreshCompletion();
}

function saveSkills() {} // no-op, kept for safety


function renderProjects()      { return sectionList('projects','tool','Projects', resume.projects, [['Name','name'],['Role','role'],['Tech','tech'],['Link','link']], 'description', 'skills','certifications'); }
function renderCertifications(){ return sectionList('certifications','badge','Certifications', resume.certifications, [['Name','name'],['Issuer','issuer'],['Date','date'],['Credential URL','url']], null, 'projects','awards'); }
function renderAwards()        { return sectionList('awards','trophy','Awards', resume.awards, [['Name','name'],['Issuer','issuer'],['Date','date']], 'description','certifications','leadership'); }
function renderLeadership()    { return sectionList('leadership','team','Leadership', resume.leadership, [['Role','role'],['Organization','org'],['Start','start'],['End','end']], 'description','awards','volunteer'); }
function renderVolunteer()     { return sectionList('volunteer','heart','Volunteer', resume.volunteer, [['Role','role'],['Organization','org'],['Start','start'],['End','end']], 'description','leadership','publications'); }
function renderPublications()  { return sectionList('publications','book','Publications', resume.publications, [['Title','title'],['Venue','venue'],['Date','date'],['URL','url']], 'abstract','volunteer','tailor'); }

function sectionList(key, icon, title, list, fields, longField, prev, next) {
  return `
    <div class="section-card">
      <div class="section-head">
        <h2>${ICON(icon)} ${title}</h2>
      </div>
      ${list.length===0 ? `<div class="empty-state">No ${key} added yet.</div>` :
        `<div class="drag-list">${list.map((it,i)=> itemCard(key, i, fields.map(f=>[f[0],f[1],it[f[1]]]), longField, longField?it[longField]:null)).join('')}</div>`}
      <button class="add-btn" onclick='addItem("${key}",${JSON.stringify(blank(fields,longField))})'>${ICON('plus','ico ico-sm')} Add ${title}</button>
      ${navRow(prev,next)}
    </div>`;
}

function blank(fields, longField) { const o = {}; fields.forEach(f => o[f[1]] = ''); if (longField) o[longField] = ''; return o; }

function itemCard(key, idx, fields, longField, longValue) {
  // Smart field grouping: first field full-width, rest in grid
  const firstField = fields[0];
  const restFields = fields.slice(1);
  const halfLen = Math.ceil(restFields.length / 2);
  return `
    <div class="drag-item" draggable="true" data-drag-key="${key}" data-drag-idx="${idx}">
      <span class="drag-handle" title="Drag to reorder">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <line x1="8" y1="6" x2="16" y2="6"/><line x1="8" y1="12" x2="16" y2="12"/><line x1="8" y1="18" x2="16" y2="18"/>
        </svg>
      </span>
      <div class="item-card">
        <div class="item-card-header">
          <div>
            <div class="item-card-title">${esc(firstField[2] || 'New entry')}</div>
            ${fields[1] && fields[1][2] ? `<div class="item-card-sub">${esc(fields[1][2])}</div>` : ''}
          </div>
          <button class="item-card-remove" onclick="removeItem('${key}',${idx})" title="Remove">
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>
          </button>
        </div>
        <div class="form-field"><label for="field-${key}.${idx}.${firstField[1]}">${firstField[0]}</label><input id="field-${key}.${idx}.${firstField[1]}" data-bind="${key}.${idx}.${firstField[1]}" value="${esc(firstField[2]||'')}"></div>
        ${restFields.length ? `
        <div class="grid-2">
          ${restFields.map(f => `
            <div class="form-field"><label for="field-${key}.${idx}.${f[1]}">${f[0]}</label><input id="field-${key}.${idx}.${f[1]}" data-bind="${key}.${idx}.${f[1]}" value="${esc(f[2]||'')}"></div>
          `).join('')}
        </div>` : ''}
        ${longField ? `
        <div class="form-field">
          <div class="field-caption" style="display:flex;justify-content:space-between;align-items:center;gap:10px;">
            <label for="field-${key}.${idx}.${longField}">${longField === 'description' ? 'Description / Bullets' : _titleCase(longField)}</label>
            <span style="display:flex;align-items:center;gap:10px;">
              ${longField === 'description' ? '<span id="bm_' + key + '_' + idx + '" style="font-size:11px;"></span>' : ''}
              <button type="button" class="ai-btn ai-btn-sm" onclick="aiImprove('${key}',${idx})" title="Rewrite these bullets with AI">${ICON('sparkle','ico ico-sm')} AI Improve</button>
            </span>
          </div>
          <textarea id="field-${key}.${idx}.${longField}" data-bind="${key}.${idx}.${longField}" rows="4"
            placeholder="• Use bullets to describe achievements…"
            data-bmid="bm_${key}_${idx}"
            oninput="_liveBM(this,'bm_${key}_${idx}')"
            >${esc(longValue||'')}</textarea>
          ${longField === 'description' ? '<div id="bmbar_' + key + '_' + idx + '" class="bm-bar-wrap"></div>' : ''}
          ${longField === 'description' ? _winsHelper(key, idx) : ''}
        </div>` : ''}
      </div>
    </div>`;
}

// ============ Win journal → bullets ============
// Surfaces the accomplishments the user logged on the dashboard (hf_profile) so they
// can drop one into any Experience/Projects entry as a bullet in one click.
function _loggedWins() {
  try { const p = JSON.parse(localStorage.getItem('hf_profile') || '{}'); return Array.isArray(p.achievements) ? p.achievements : []; }
  catch (e) { return []; }
}
function _winsHelper(key, idx) {
  const wins = _loggedWins();
  if (!wins.length) return '';
  const pid = 'wins_' + key + '_' + idx;
  return '<div class="wins-helper">'
    + '<button type="button" class="wins-toggle" onclick="_toggleWins(\'' + pid + '\')">'
    + ICON('sparkle', 'ico ico-sm') + ' Add from your win journal (' + wins.length + ')</button>'
    + '<div class="wins-panel" id="' + pid + '" hidden>'
    + wins.map((w, i) => '<button type="button" class="wins-chip" title="Add as a bullet" onclick="_insertWin(\'' + key + '\',' + idx + ',' + i + ')">' + esc(w.text) + '</button>').join('')
    + '</div></div>';
}
function _toggleWins(pid) {
  const el = document.getElementById(pid);
  if (el) el.hidden = !el.hidden;
}
function _insertWin(key, idx, i) {
  const wins = _loggedWins();
  const w = wins[i];
  if (!w) return;
  const ta = document.querySelector('[data-bind="' + key + '.' + idx + '.description"]');
  if (!ta) return;
  const cur = (ta.value || '').replace(/\s+$/, '');
  ta.value = (cur ? cur + '\n' : '') + '• ' + w.text;
  ta.dispatchEvent(new Event('input', { bubbles: true }));   // triggers bindAutoSave + bullet meter + autogrow
  ta.focus();
  if (typeof toast === 'function') toast('Added to your bullets', { type: 'success' });
}

// Score a description/bullets block 0-100
function _scoreBullet(text) {
  if (!text || !text.trim()) return 0;
  var lines = text.split('\n').map(function(l){ return l.replace(/^[•\-\*]\s*/,'').trim(); }).filter(Boolean);
  if (!lines.length) return 0;
  var score = 0;
  var ACTION_VERBS = /^(led|built|created|designed|developed|launched|improved|increased|reduced|managed|delivered|implemented|drove|grew|optimized|architected|deployed|scaled|mentored|negotiated|spearheaded|revamped|authored|engineered|coordinated|established|exceeded|automated|migrated|collaborated|achieved|generated|saved|cut|boosted|accelerated|transformed|streamlined|restructured|recruited|trained|oversaw|pioneered|directed|facilitated)/i;
  var hasVerb = lines.some(function(l){ return ACTION_VERBS.test(l); });
  var hasMetric = /\d+\s*(%|x|k\b|\$|million|billion|users|customers|hours|days|weeks|months|years|points|ms\b|seconds)|\$\s*[\d,]+|\d[\d,]{2,}/i.test(text);
  var totalChars = lines.reduce(function(a,l){ return a+l.length; }, 0);
  var avgLen = totalChars / lines.length;
  if (hasVerb) score += 30;
  if (hasMetric) score += 35;
  if (avgLen >= 40) score += 20; else if (avgLen >= 20) score += 10;
  if (lines.length >= 2) score += 10;
  if (lines.length >= 3) score += 5;
  return Math.min(100, score);
}

// Live bullet meter update, called oninput on each description textarea
function _liveBM(ta, meterId) {
  var score = _scoreBullet(ta.value);
  var lbl = document.getElementById(meterId);
  var col = score >= 75 ? '#6ee7b7' : score >= 45 ? '#fcd34d' : '#fca5a5';
  var txt = score >= 75 ? '✦ Strong' : score >= 45 ? '◆ Decent' : '▲ Needs work';
  if (lbl) { lbl.textContent = score > 0 ? txt : ''; lbl.style.color = col; }
  var barWrap = document.getElementById(meterId.replace('bm_', 'bmbar_'));
  if (barWrap) {
    barWrap.innerHTML = score > 0
      ? '<div class="bm-track"><div class="bm-fill progress-fill" style="width:'+score+'%;background:'+col+';"></div></div>'
      : '';
    }
  }

// ============ Quick Fixes (100% client-side, no AI, no network) ============
// A self-serve checklist of resume best-practices. Every check below is a pure
// function over the in-memory `resume` object using only regex/string logic, // nothing here calls the Worker, ai(), fetch(), or Cloudflare Workers AI.
// Available to every user; nothing in Applio is gated.

// Static weak-opener → strong-verb lookup. Each entry rewrites the start of a
// bullet. Order matters (longer/more-specific phrases first).
const QF_VERB_SWAPS = [
  [/^responsible for\s+/i, 'Managed '],
  [/^was responsible for\s+/i, 'Managed '],
  [/^duties included\s+/i, 'Delivered '],
  [/^in charge of\s+/i, 'Directed '],
  [/^was tasked with\s+/i, 'Led '],
  [/^tasked with\s+/i, 'Led '],
  [/^worked on\s+/i, 'Built '],
  [/^helped with\s+/i, 'Contributed to '],
  [/^assisted with\s+/i, 'Supported '],
  [/^assisted\s+/i, 'Supported '],
  [/^helped\s+/i, 'Contributed to '],
];

// Collect every description-style bullet block from experience + projects.
function _qfBullets() {
  const out = [];
  (resume.experience || []).forEach((e, i) => out.push({ key: 'experience', idx: i, label: e.title || ('Experience ' + (i + 1)), desc: e.description || '' }));
  (resume.projects || []).forEach((e, i) => out.push({ key: 'projects', idx: i, label: e.name || ('Project ' + (i + 1)), desc: e.description || '' }));
  return out;
}

// --- Individual checks: each returns an array of issue objects (empty = pass) ---

function _qfWeakVerbs() {
  const issues = [];
  _qfBullets().forEach(b => {
    let count = 0;
    b.desc.split('\n').forEach(line => {
      const rest = line.replace(/^\s*[•\-\*]\s*/, '');
      if (QF_VERB_SWAPS.some(([rx]) => rx.test(rest))) count++;
    });
    if (count) issues.push({
      level: 'warn',
      title: count + ' weak ' + (count === 1 ? 'opener' : 'openers') + ' in “' + b.label + '”',
      detail: 'Bullets starting with phrases like “responsible for” read passively. Swap in strong action verbs (e.g. Managed, Built, Led).',
      action: { type: 'fix', label: 'Auto-fix', run: () => _qfFixVerbs(b.key, b.idx) }
    });
  });
  return issues;
}
function _qfFixVerbs(key, idx) {
  const entry = resume[key][idx];
  entry.description = (entry.description || '').split('\n').map(line => {
    const m = line.match(/^(\s*[•\-\*]\s*)?([\s\S]*)$/);
    const lead = m[1] || '';
    let rest = m[2];
    for (const [rx, rep] of QF_VERB_SWAPS) {
      if (rx.test(rest)) { rest = rest.replace(rx, rep); break; }
    }
    return lead + rest;
  }).join('\n');
}

function _qfMissingMetrics() {
  const issues = [];
  _qfBullets().forEach(b => {
    if (!b.desc.trim()) return;
    if (!/[\d$%]/.test(b.desc)) issues.push({
      level: 'info',
      title: 'No numbers in “' + b.label + '”',
      detail: 'Quantify impact with a number, %, or $ amount, recruiters scan for measurable results. (We can’t invent figures for you.)',
      action: { type: 'goto', section: b.key, focus: b.key + '.' + b.idx + '.description' }
    });
  });
  return issues;
}

function _qfContact() {
  const issues = [];
  const p = resume.personal;
  [['email', 'Email'], ['phone', 'Phone'], ['location', 'Location']].forEach(([f, lbl]) => {
    if (!String(p[f] || '').trim()) issues.push({
      level: 'warn',
      title: 'Missing ' + lbl,
      detail: 'Add your ' + lbl.toLowerCase() + ' so recruiters can reach you.',
      action: { type: 'goto', section: 'personal', focus: 'personal.' + f }
    });
  });
  return issues;
}

// A section entry only counts as filled when it has substantive content,
// not just a blank row that was added and never completed. Otherwise a
// blank "Add Experience" click would silently raise the health score
// and remove the "No work experience" warning without anything changing.
function _hasSubstance(s) { return String(s == null ? '' : s).trim().length > 0; }
function _expHasContent(e) {
  return _hasSubstance(e && e.title) || _hasSubstance(e && e.company)
      || _hasSubstance(e && e.description) || _hasSubstance(e && e.location)
      || _hasSubstance(e && e.start) || _hasSubstance(e && e.end);
}
function _eduHasContent(e) {
  return _hasSubstance(e && e.school) || _hasSubstance(e && e.degree)
      || _hasSubstance(e && e.field) || _hasSubstance(e && e.description)
      || _hasSubstance(e && e.start) || _hasSubstance(e && e.end);
}
function _qfEmptySections() {
  const issues = [];
  const exp = (resume.experience || []).filter(_expHasContent);
  const edu = (resume.education || []).filter(_eduHasContent);
  const blankExp = (resume.experience || []).length - exp.length;
  const blankEdu = (resume.education || []).length - edu.length;
  if (!exp.length) issues.push({ level: 'warn', title: 'No work experience', detail: 'Add at least one role, this is the most important section.', action: { type: 'goto', section: 'experience' } });
  else if (blankExp) issues.push({ level: 'info', title: blankExp + ' blank experience ' + (blankExp > 1 ? 'entries' : 'entry'), detail: 'Fill in the role or remove the empty entry so it does not render as a gap.', action: { type: 'goto', section: 'experience' } });
  if (!edu.length) issues.push({ level: 'info', title: 'No education listed', detail: 'Add your education history.', action: { type: 'goto', section: 'education' } });
  else if (blankEdu) issues.push({ level: 'info', title: blankEdu + ' blank education ' + (blankEdu > 1 ? 'entries' : 'entry'), detail: 'Fill in the school or remove the empty entry.', action: { type: 'goto', section: 'education' } });
  if (!resume.skills.categories.flatMap(c => c.items).length) issues.push({ level: 'warn', title: 'No skills listed', detail: 'Add skills so ATS keyword matching has something to match.', action: { type: 'goto', section: 'skills' } });
  return issues;
}

function _qfSummary() {
  const s = (resume.personal.summary || '').trim();
  if (!s) return [];
  const n = s.split(/\s+/).filter(Boolean).length;
  if (n < 20) return [{ level: 'info', title: 'Summary too short (' + n + ' words)', detail: 'Recruiters need more context, aim for 20-80 words.', action: { type: 'goto', section: 'personal', focus: 'personal.summary' } }];
  if (n > 80) return [{ level: 'info', title: 'Summary too long (' + n + ' words)', detail: 'Tighten this up, keep it under 80 words.', action: { type: 'goto', section: 'personal', focus: 'personal.summary' } }];
  return [];
}

function _qfDupSkills() {
  const seen = new Set();
  let dup = 0;
  (resume.skills.categories || []).forEach(c => (c.items || []).forEach(it => {
    const k = String(it).trim().toLowerCase();
    if (seen.has(k)) dup++; else seen.add(k);
  }));
  if (!dup) return [];
  return [{
    level: 'warn',
    title: dup + ' duplicate skill' + (dup > 1 ? 's' : ''),
    detail: 'The same skill appears more than once (case-insensitive). Remove duplicates to keep your list clean.',
    action: { type: 'fix', label: 'Remove duplicates', run: _qfFixDupSkills }
  }];
}
function _qfFixDupSkills() {
  const seen = new Set();
  (resume.skills.categories || []).forEach(c => {
    c.items = (c.items || []).filter(it => {
      const k = String(it).trim().toLowerCase();
      if (seen.has(k)) return false;
      seen.add(k);
      return true; // preserve first-seen casing
    });
  });
}

function _qfDateFormat() {
  const fmt = s => {
    s = String(s || '').trim();
    if (!s || /^present$/i.test(s)) return null;
    if (/^[A-Za-z]{3,9}\.?\s+\d{4}$/.test(s)) return 'Mon YYYY';      // Jan 2023
    if (/^\d{1,2}\/\d{4}$/.test(s)) return 'MM/YYYY';                 // 01/2023
    if (/^\d{1,2}\/\d{1,2}\/\d{2,4}$/.test(s)) return 'MM/DD/YYYY';   // 01/05/2023
    if (/^\d{4}$/.test(s)) return 'YYYY';                            // 2023
    return 'other';
  };
  const all = [];
  resume.experience.forEach((e, i) => ['start', 'end'].forEach(f => { const ff = fmt(e[f]); if (ff) all.push({ key: 'experience', idx: i, f, fmt: ff, label: e.title || ('Experience ' + (i + 1)) }); }));
  resume.education.forEach((e, i) => ['start', 'end'].forEach(f => { const ff = fmt(e[f]); if (ff) all.push({ key: 'education', idx: i, f, fmt: ff, label: e.school || ('Education ' + (i + 1)) }); }));
  if (all.length < 2) return [];
  const counts = {};
  all.forEach(a => counts[a.fmt] = (counts[a.fmt] || 0) + 1);
  const common = Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0];
  const off = all.filter(a => a.fmt !== common);
  if (!off.length) return [];
  return [{
    level: 'info',
    title: off.length + ' inconsistent date format' + (off.length > 1 ? 's' : ''),
    detail: 'Most dates use the “' + common + '” style. These differ: ' + off.map(o => '“' + o.label + '” (' + o.f + ')').join(', ') + '. Pick one style throughout. (Auto-fix is unsafe to guess here.)',
    action: { type: 'goto', section: off[0].key, focus: off[0].key + '.' + off[0].idx + '.' + off[0].f }
  }];
}

// Flag Start > End date ranges for recognized formats only, so free-form
// strings ("Summer 2024", "Jan-Mar 2023") are left alone. Present/blank
// end never fires. Non-blocking: surfaced as an info-level quickfix, same
// channel as _qfDateFormat; the user keeps whatever they typed.
function _qfDateChronology() {
  const parse = s => {
    s = String(s || '').trim();
    if (!s || /^present$/i.test(s)) return null;
    // "Jan 2023", "January 2023", "Jan. 2023"
    const mMon = s.match(/^([A-Za-z]{3,9})\.?\s+(\d{4})$/);
    if (mMon) {
      const months = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
      const mi = months.indexOf(mMon[1].slice(0, 3).toLowerCase());
      if (mi >= 0) return { y: +mMon[2], m: mi };
    }
    // "01/2023" or "1/2023"
    const mSlash = s.match(/^(\d{1,2})\/(\d{4})$/);
    if (mSlash) return { y: +mSlash[2], m: +mSlash[1] - 1 };
    // "01/05/2023" or "01/05/23"
    const mSlashD = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
    if (mSlashD) {
      let yr = +mSlashD[3]; if (yr < 100) yr += 2000;
      return { y: yr, m: +mSlashD[1] - 1 };
    }
    // "2023"
    if (/^\d{4}$/.test(s)) return { y: +s, m: 0 };
    return null;
  };
  const toMonths = d => d.y * 12 + d.m;
  const inverted = [];
  const scan = (key, label) => {
    (resume[key] || []).forEach((it, i) => {
      const a = parse(it.start), b = parse(it.end);
      if (a && b && toMonths(b) < toMonths(a)) {
        inverted.push({ key, idx: i, label: (it.title || it.school || (label + ' ' + (i + 1))), start: it.start, end: it.end });
      }
    });
  };
  scan('experience', 'Experience');
  scan('education', 'Education');
  if (!inverted.length) return [];
  return [{
    level: 'info',
    title: inverted.length + ' date range' + (inverted.length > 1 ? 's' : '') + ' with End before Start',
    detail: inverted.map(x => '“' + x.label + '” (' + x.start + ' -> ' + x.end + ')').join(', ') +
            '. Dates look inverted. Free-form dates and “Present” are preserved.',
    action: { type: 'goto', section: inverted[0].key, focus: inverted[0].key + '.' + inverted[0].idx + '.end' }
  }];
}

function _qfBulletLength() {
  var issues = [];
  _qfBullets().forEach(function (b) {
    var lines = b.desc.split('\n').filter(function (l) { return l.replace(/^\s*[*\-•]\s*/, '').trim(); });
    var long = 0, short = 0;
    lines.forEach(function (l) {
      var w = l.trim().split(/\s+/).length;
      if (w > 30) long++;
      if (w < 4 && w > 0) short++;
    });
    if (long) issues.push({ level: 'info', title: long + ' overly long bullet' + (long > 1 ? 's' : '') + ' in "' + b.label + '"', detail: 'Keep bullets under 25-30 words. Long bullets lose the recruiter in the 6-second scan.', action: { type: 'goto', section: b.key, focus: b.key + '.' + b.idx + '.description' } });
    if (short) issues.push({ level: 'info', title: short + ' very short bullet' + (short > 1 ? 's' : '') + ' in "' + b.label + '"', detail: 'Bullets under 4 words lack substance. Expand with context and impact.', action: { type: 'goto', section: b.key, focus: b.key + '.' + b.idx + '.description' } });
  });
  return issues;
}

function _qfFirstPerson() {
  var issues = [];
  _qfBullets().forEach(function (b) {
    var count = 0;
    b.desc.split('\n').forEach(function (l) {
      if (/^\s*[*\-•]?\s*I\s/i.test(l) || /\bmy\b.*\b(?:role|team|work|project|responsibility)\b/i.test(l)) count++;
    });
    if (count) issues.push({ level: 'info', title: count + ' first-person reference' + (count > 1 ? 's' : '') + ' in "' + b.label + '"', detail: 'Resumes conventionally drop "I" and "my". Start with an action verb instead.', action: { type: 'goto', section: b.key, focus: b.key + '.' + b.idx + '.description' } });
  });
  return issues;
}

const QF_CHECKS = [
  { name: 'Strong action verbs', fn: _qfWeakVerbs },
  { name: 'Quantified impact', fn: _qfMissingMetrics },
  { name: 'Contact info complete', fn: _qfContact },
  { name: 'Core sections filled', fn: _qfEmptySections },
  { name: 'Summary length', fn: _qfSummary },
  { name: 'No duplicate skills', fn: _qfDupSkills },
  { name: 'Consistent date formats', fn: _qfDateFormat },
  { name: 'Chronological date ranges', fn: _qfDateChronology },
  { name: 'Bullet length', fn: _qfBulletLength },
  { name: 'No first-person pronouns', fn: _qfFirstPerson },
];

// Flat list of the current render's actionable issues, indexed by qfAction().
let _qfIssues = [];

// Run every check and flatten the issues (shared by the Quick Fixes panel and
// the Dashboard's "top things to fix"). Sets the global _qfIssues so qfAction()
// indices stay valid for whatever rendered last.
function _qfGather() {
  _qfIssues = [];
  let passed = 0;
  QF_CHECKS.forEach(function (check) {
    let issues = [];
    try { issues = check.fn() || []; } catch (e) { issues = []; }
    if (!issues.length) passed++;
    issues.forEach(function (iss) { _qfIssues.push(iss); });
  });
  return { passed: passed, total: QF_CHECKS.length, issues: _qfIssues.slice() };
}

function _qfBuild() {
  _qfIssues = [];
  let passed = 0;
  const cards = QF_CHECKS.map(check => {
    let issues = [];
    try { issues = check.fn() || []; } catch (e) { issues = []; }
    if (!issues.length) {
      passed++;
      return `<div class="qf-card qf-pass">
        <span class="qf-ico qf-ico-ok">${_qfCheckSvg()}</span>
        <div class="qf-card-body"><div class="qf-card-title">${esc(check.name)}</div>
        <div class="qf-card-detail">Looks good, nothing to fix here.</div></div>
      </div>`;
    }
    return issues.map(issue => {
      const i = _qfIssues.push(issue) - 1;
      const lvl = issue.level === 'warn' ? 'warn' : 'info';
      const btn = issue.action && issue.action.type === 'fix'
        ? `<button class="btn btn-secondary qf-btn" onclick="qfAction(${i})">${esc(issue.action.label || 'Auto-fix')}</button>`
        : `<button class="qf-goto" onclick="qfAction(${i})">Go to section →</button>`;
      return `<div class="qf-card qf-${lvl}">
        <span class="qf-ico qf-ico-${lvl}">${_qfWarnSvg()}</span>
        <div class="qf-card-body">
          <div class="qf-card-title">${esc(issue.title)}</div>
          <div class="qf-card-detail">${esc(issue.detail)}</div>
        </div>
        ${btn}
      </div>`;
    }).join('');
  }).join('');

  const total = QF_CHECKS.length;
  const pct = Math.round((passed / total) * 100);
  const barCol = pct >= 80 ? 'var(--accent)' : pct >= 50 ? '#fcd34d' : '#fca5a5';
  return `
    <div class="qf-progress">
      <div class="qf-progress-head">
        <strong>${passed} of ${total} checks passing</strong>
        <span class="pill ${pct >= 80 ? 'success' : pct >= 50 ? 'warn' : 'error'}">${pct}%</span>
      </div>
      <div class="qf-track"><div class="qf-fill" style="width:${pct}%;background:${barCol};"></div></div>
    </div>
    <div class="qf-list">${cards}</div>`;
}

function renderQuickFix() {
  return `
    <div class="section-card">
      <div class="section-head">
        <h2>${ICON('check')} Quick Fixes</h2>
        <span class="qf-free-badge">Free for everyone</span>
      </div>
      <p style="color:var(--muted); font-size:13px; margin-bottom:18px;">
        Instant, self-serve best-practice checks that run entirely in your browser, included on every plan.
        Apply fixes with one click, or jump straight to the field that needs your input.
      </p>
      <div id="qf-body">${_qfBuild()}</div>
    </div>`;
}

// Live refresh of just the checklist body (called from renderPreview while the
// Quick Fixes section is open). The panel has no text inputs, so re-rendering
// its innerHTML never steals focus.
function _refreshQuickFix() {
  const host = document.getElementById('qf-body');
  if (host) host.innerHTML = _qfBuild();
}

function qfAction(i) {
  const issue = _qfIssues[i];
  if (!issue || !issue.action) return;
  const a = issue.action;
  if (a.type === 'fix') {
    a.run();
    save();
    renderMain(); // re-runs checks + preview
  } else {
    nextSection(a.section);
    if (a.focus) setTimeout(() => {
      const el = document.querySelector('[data-bind="' + a.focus + '"]');
      if (el) {
        el.focus();
        el.scrollIntoView({ block: 'center', behavior: 'smooth' });
        el.classList.add('qf-flash');
        setTimeout(() => el.classList.remove('qf-flash'), 1600);
      }
    }, 60);
  }
}

function _qfCheckSvg() { return '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 8.5 6.5 12 13 4.5"/></svg>'; }
function _qfWarnSvg() { return '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M8 1.6 15 14H1z"/><line x1="8" y1="6.5" x2="8" y2="9.5"/><circle cx="8" cy="11.6" r="0.4"/></svg>'; }


// ============ Tailor / ATS / Analysis / Dashboard / Customize ============
function _jdWordCount(text) {
  var n = (text || '').trim().split(/\s+/).filter(Boolean).length;
  return n ? n + ' words' : '';
}

function _jdWordCount(text) {
  var n = (text || '').trim().split(/\s+/).filter(Boolean).length;
  return n ? n + ' words' : '';
}

// Parse the tailor notes blob into structured blocks (shared by the renderer
// and the "Apply These Changes" action).
function _parseTailorBlocks(text) {
  const lines = String(text || '').split('\n');
  const blocks = [];
  let cur = null;
  const isHead = l => /^(matched keywords|missing keywords|what to emphasize|suggested bullet rewrites)/i.test(l);
  lines.forEach(raw => {
    const line = raw.trim();
    if (!line) return;
    if (isHead(line)) {
      let kind = 'card', title = line.replace(/:.*$/, '').trim(), hint = '';
      if (/^matched/i.test(line)) { kind = 'good'; title = 'Matched keywords'; }
      else if (/^missing/i.test(line)) { kind = 'bad'; title = 'Missing keywords'; hint = 'Add these only if you genuinely have them.'; }
      else if (/^what to emphasize/i.test(line)) title = 'What to emphasize';
      else if (/^suggested/i.test(line)) title = 'Suggested bullet rewrites';
      cur = { kind, title, hint, items: [] };
      blocks.push(cur);
      return;
    }
    const m = line.match(/^[✓✗×x→•\-*]\s*(.*)$/);
    const t = (m ? m[1] : line).trim();
    if (!t) return;
    if (cur) cur.items.push(t);
    else blocks.push({ kind: 'intro', items: [t], title: null });
  });
  return blocks;
}

// Lay out the parsed blocks: matched/missing keyword pills + emphasis/bullet cards.
// Structured tailoring result: keyword chips + before→after bullet diffs + emphasis.
function _renderTailorStructured(r) {
  const chip = (k, cls) => `<span class="ats-kw-pill ats-kw-${cls}">${esc(k)}</span>`;
  const matched = Array.isArray(r.matchedKeywords) ? r.matchedKeywords : [];
  const missing = Array.isArray(r.missingKeywords) ? r.missingKeywords : [];
  const bullets = Array.isArray(r.bulletSuggestions) ? r.bulletSuggestions : [];
  const emph = Array.isArray(r.emphasize) ? r.emphasize : [];
  let html = '';
  // ATS score lift from this tailoring: before -> projected after (client-side).
  const imp = resume.tailor && resume.tailor.ats;
  if (imp && typeof imp.before === 'number' && typeof imp.after === 'number') {
    const delta = imp.after - imp.before;
    const up = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 6 13.5 15.5 8.5 10.5 1 18"/><polyline points="17 6 23 6 23 12"/></svg>';
    const arrow = '<svg class="ti-arrow" width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="5" y1="12" x2="19" y2="12"/><polyline points="13 6 19 12 13 18"/></svg>';
    html += `<div class="tailor-block tailor-improve">
        <div class="ti-head">${up} ATS match ${delta > 0 ? 'improved' : 'score'}</div>
        <div class="ti-scores">
          <div class="ti-score"><span class="ti-num ti-before">${imp.before}</span><span class="ti-lbl">before</span></div>
          ${arrow}
          <div class="ti-score"><span class="ti-num ti-after">${imp.after}</span><span class="ti-lbl">after</span></div>
          ${delta > 0 ? `<span class="ti-delta">+${delta} pts</span>` : ''}
        </div>
        <div class="ti-note">${delta > 0
          ? 'Projected ATS match for this job with the rewrites below applied. Your summary was already updated, add the bullet rewrites to lock in the full lift.'
          : 'Your resume already matches this job strongly.'}</div>
      </div>`;
  }
  // Headline Job Match Score, the single number recruiters/candidates care about:
  // what share of the job's keywords the resume already covers. Rises as the user
  // adds the missing ones, so it doubles as a live target.
  const total = matched.length + missing.length;
  if (total) {
    const pct = Math.round(100 * matched.length / total);
    const col = pct >= 75 ? '#22c55e' : pct >= 50 ? '#f59e0b' : '#ef4444';
    const verdict = pct >= 75 ? 'Strong match' : pct >= 50 ? 'Partial match' : 'Weak match';
    html += `<div class="tailor-block tailor-match">
        <div class="tm-ring" style="background:conic-gradient(${col} ${pct * 3.6}deg, var(--border) 0);">
          <div class="tm-ring-in"><span class="tm-pct" style="color:${col};">${pct}<small>%</small></span></div>
        </div>
        <div class="tm-txt">
          <div class="tm-verdict" style="color:${col};">${verdict}</div>
          <div class="tm-sub">You cover <b>${matched.length}</b> of <b>${total}</b> job keywords.${missing.length ? ` Adding the ${missing.length} missing one${missing.length === 1 ? '' : 's'} below (only if true) raises this.` : ' Nicely done.'}</div>
        </div>
      </div>`;
  }
  if (matched.length) html += `<div class="tailor-block tailor-good"><div class="tailor-block-head">Matched keywords<span class="tailor-count">${matched.length}</span></div><div class="tailor-pills">${matched.map(k => chip(k, 'matched')).join('')}</div></div>`;
  if (missing.length) html += `<div class="tailor-block tailor-bad"><div class="tailor-block-head">Add these if true<span class="tailor-count">${missing.length}</span></div><div class="tailor-pills">${missing.map(k => chip(k, 'missing')).join('')}</div></div>`;
  if (bullets.length) {
    const applicable = bullets.filter(b => b.before && b.after).length;
    html += `<div class="tailor-block tailor-card"><div class="tailor-block-head">Bullet rewrites` +
      (applicable > 1 ? `<button class="btn btn-soft btn-xs" onclick="_applyAllTailorBullets(this)" style="margin-left:auto;">${ICON('check','ico ico-sm')} Apply all</button>` : '') +
      `</div>` +
      bullets.map(b => `
        <div class="td-diff">
          ${b.before ? `<div class="td-row td-before"><span class="td-tag td-tag-before">Before</span><span>${esc(_deName(b.before))}</span></div>` : ''}
          <div class="td-row td-after"><span class="td-tag td-tag-after">After</span><span>${esc(_deName(b.after))}</span>
            ${b.before ? `<button class="td-apply" title="Apply to your resume" onclick="_applyTailorBullet(this)" data-before="${esc(b.before)}" data-after="${esc(b.after)}">${ICON('check','ico ico-sm')} Apply</button>`
                       : `<button class="td-copy" title="Copy rewrite" onclick="_copyTailorBullet(this)" data-t="${esc(b.after)}">${ICON('doc','ico ico-sm')} Copy</button>`}
          </div>
        </div>`).join('') + `</div>`;
  }
  if (emph.length) html += `<div class="tailor-block tailor-card"><div class="tailor-block-head">What to emphasize</div><ul class="ai-rec-list">${emph.map(e => `<li class="ai-rec"><span class="ai-rec-ico">${ICON('sparkle', 'ico ico-sm')}</span><span>${esc(_deName(e))}</span></li>`).join('')}</ul></div>`;
  html += _tailorTrackerCTA();
  return `<div class="tailor-result">${html || '<p class="ai-para">Tailoring complete, no changes suggested.</p>'}</div>`;
}
function _tailorTrackerCTA() {
  const jd = (resume.tailor && resume.tailor.jobDescription || '').trim();
  if (jd.length < 30) return '';
  let arr = [];
  try { arr = JSON.parse(localStorage.getItem('hf_jobs') || '[]'); if (!Array.isArray(arr)) arr = []; } catch { arr = []; }
  const already = arr.some(j => j.tailored && j.notes && jd.slice(0, 100) === (j.notes || '').slice(0, 100));
  if (already) return '<div class="tailor-block" style="text-align:center;padding:10px 0;"><span style="font-size:12px;color:var(--muted);">' + ICON('check','ico ico-sm') + ' Already saved to your job tracker</span></div>';
  return '<div class="tailor-block" style="display:flex;align-items:center;gap:12px;padding:14px 16px;background:var(--bg-2);border-radius:10px;border:1px solid var(--border);">' +
    '<div style="flex:1;"><div style="font-size:13px;font-weight:600;">Track this application?</div>' +
    '<div style="font-size:12px;color:var(--muted);margin-top:2px;">Save to your job tracker so you can follow up later.</div></div>' +
    '<button class="btn btn-primary btn-sm" onclick="saveTailorToTracker()" style="flex-shrink:0;white-space:nowrap;">' + ICON('briefcase','ico ico-sm') + ' I applied</button>' +
  '</div>';
}

function _copyTailorBullet(btn) {
  const t = btn.getAttribute('data-t') || '';
  if (navigator.clipboard) navigator.clipboard.writeText(t).then(
    () => { const o = btn.innerHTML; btn.innerHTML = 'Copied ✓'; toast('Copied to clipboard', { type: 'copied', duration: 1200 }); setTimeout(() => { btn.innerHTML = o; }, 1400); },
    () => toast('Copy failed', { type: 'warn' })
  );
}

// ---- Apply a tailored bullet straight into the resume (no copy-paste) --------
// Normalize a bullet for matching: drop the marker + surrounding whitespace, lower-case.
function _normBullet(s) { return String(s || '').replace(/^\s*[•\-\*]\s*/, '').trim().toLowerCase(); }
// Find the entry + line that holds `before` and swap in `after`, preserving the
// line's bullet marker. Returns true if a confident match was replaced. Matching is
// conservative (exact normalized line, or a long shared prefix) so it never rewrites
// the wrong bullet.
function _replaceBulletInResume(before, after) {
  const target = _normBullet(before);
  if (target.length < 8) return false;   // too short to match safely
  const lists = [resume.experience || [], resume.projects || []];
  for (const list of lists) {
    for (const item of list) {
      if (!item || !item.description) continue;
      const lines = item.description.split('\n');
      for (let i = 0; i < lines.length; i++) {
        const ln = _normBullet(lines[i]);
        if (!ln) continue;
        const confident = ln === target
          || (target.length >= 24 && (ln.startsWith(target.slice(0, 32)) || target.startsWith(ln.slice(0, 32))));
        if (confident) {
          const marker = (lines[i].match(/^\s*[•\-\*]\s*/) || [''])[0] || '';
          lines[i] = marker + String(after).replace(/^\s*[•\-\*]\s*/, '');
          item.description = lines.join('\n');
          return true;
        }
      }
    }
  }
  return false;
}
function _markBulletApplied(row) {
  if (!row) return;
  row.classList.add('td-applied');
  const btn = row.querySelector('.td-apply');
  if (btn) btn.outerHTML = '<span class="td-applied-tag">' + ICON('check', 'ico ico-sm') + ' Applied</span>';
}
function _applyTailorBullet(btn) {
  const before = btn.getAttribute('data-before') || '';
  const after = btn.getAttribute('data-after') || '';
  if (!after) return;
  if (_replaceBulletInResume(before, after)) {
    save(); renderPreview(); _refreshCompletion();
    _markBulletApplied(btn.closest('.td-diff'));
    toast('Bullet applied to your resume', { type: 'success' });
  } else {
    toast("Couldn't place that rewrite automatically. Open the section to edit it directly.", { type: 'warn' });
  }
}
function _applyAllTailorBullets(btn) {
  const rows = document.querySelectorAll('#tailor-result .td-diff:not(.td-applied)');
  let done = 0;
  rows.forEach(function (row) {
    const b = row.querySelector('.td-apply');
    if (!b) return;
    if (_replaceBulletInResume(b.getAttribute('data-before') || '', b.getAttribute('data-after') || '')) {
      _markBulletApplied(row); done++;
    }
  });
  if (done) { save(); renderPreview(); _refreshCompletion(); toast('Applied ' + done + ' rewrite' + (done > 1 ? 's' : '') + ' to your resume', { type: 'success' }); }
  else toast('Nothing to apply. These rewrites are already in, or need a manual edit.', { type: 'info' });
}

function _renderTailorResult(text) {
  const blocks = _parseTailorBlocks(text);
  if (!blocks.length) {
    return `<div style="font-size:13px;line-height:1.6;white-space:pre-wrap;color:var(--text);">${esc(text)}</div>`;
  }
  const pill = (k, cls) => `<span class="ats-kw-pill ats-kw-${cls}">${esc(k)}</span>`;
  const card = (t, ico) => `<li class="ai-rec"><span class="ai-rec-ico">${ICON(ico,'ico ico-sm')}</span><span>${esc(_deName(t))}</span></li>`;
  return '<div class="tailor-result">' + blocks.map(b => {
    if (b.kind === 'intro') return `<p class="ai-para">${b.items.map(i => esc(_deName(i))).join('<br>')}</p>`;
    let inner, badge = '';
    if (b.kind === 'good') { inner = `<div class="tailor-pills">${b.items.map(i => pill(i,'matched')).join('')}</div>`; badge = `<span class="tailor-count">${b.items.length}</span>`; }
    else if (b.kind === 'bad') { inner = `<div class="tailor-pills">${b.items.map(i => pill(i,'missing')).join('')}</div>`; badge = `<span class="tailor-count">${b.items.length}</span>`; }
    else inner = `<ul class="ai-rec-list">${b.items.map(i => card(i, /^Suggested/.test(b.title) ? 'arrowRight' : 'check')).join('')}</ul>`;
    return `<div class="tailor-block tailor-${b.kind}">
        <div class="tailor-block-head">${esc(b.title)}${badge}</div>
        ${b.hint ? `<p class="tailor-hint">${esc(b.hint)}</p>` : ''}
        ${inner}
      </div>`;
  }).join('') + '</div>';
}

// One header for every AI tool (icon + title + sub + run button), replacing the
// old hero-vs-compact split. `tone` drives the card accent + icon color.
function _aiHead(tone, icon, title, sub, runFn, runLabel, runClass) {
  return '<div class="ai-card-header" title="' + title + '">'
    + '<div class="ai-card-icon ai-icon-' + tone + '">' + ICON(icon) + '</div>'
    + '<div style="flex:1 1 auto;min-width:0;"><h3 class="ai-card-title">' + title + '</h3><p class="ai-card-sub">' + sub + '</p></div>'
    + '<div style="margin-left:auto;flex-shrink:0;">'
    + '<button class="btn ' + runClass + ' btn-sm" onclick="' + runFn + '" style="white-space:nowrap;">'
    + ICON('sparkle', 'ico ico-sm') + ' ' + runLabel + '</button></div></div>';
}
let _aiInlineLoaderId = 0;
// One loading affordance: the shared animated dot grid, rendered inline into a tool's result host.
function _aiToolLoading(label) {
  const id = 'ai-inline-loader-' + (++_aiInlineLoaderId);
  setTimeout(function () {
    const slot = document.getElementById(id);
    if (!slot || typeof window.createAiDotLoader !== 'function') return;
    const light = document.documentElement.classList.contains('light-mode');
    const loader = window.createAiDotLoader(110, light
      ? { active: '#5b4ee5', inactive: 'rgba(57,48,135,.13)', glow: 'rgba(91,78,229,.42)' }
      : { active: '#a5b4fc', inactive: 'rgba(255,255,255,.12)', glow: 'rgba(129,140,248,.7)' });
    slot.appendChild(loader.el);
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) loader.staticFrame();
    else loader.start();
  }, 0);
  return '<div class="ai-tool-loading"><div class="ai-dot-loader" id="' + id + '" aria-hidden="true"></div><span>' + esc(label) + '</span></div>';
}

function renderTailor() {
  const jd = resume.tailor.jobDescription || (_atsLastJD || '');
  if (!resume.tailor.jobDescription && _atsLastJD) resume.tailor.jobDescription = _atsLastJD;
  const wc = _jdWordCount(jd);
  const hasResult = resume.tailor.result || resume.tailor.tailoredSummary;
  const fromATS = _atsLastJD && jd === _atsLastJD;
  return `
    <div class="section-card ai-card ai-card-indigo">
      ${_aiHead('indigo', 'target', 'Tailor to a Job', 'Rewrites your bullets and summary to match a posting &middot; ~30s', 'aiTailor()', 'Tailor', 'btn-primary')}
      <div class="ai-card-body">
        <div class="tailor-split">
          <div class="tailor-input">
            <div class="ats-console tailor-console">
              <div class="ats-console-head">
                <span class="ats-console-dots"><i></i><i></i><i></i></span>
                <span class="ats-console-title">Paste the job description${fromATS ? ' <span class="jd-shared-badge">Shared from ATS Check</span>' : ''}</span>
                <button type="button" class="tailor-paste-btn" onclick="_tailorPaste()">${ICON('doc','ico ico-sm')} Paste</button>
                <span id="tailor-wc" class="ats-wc">${wc}</span>
              </div>
              <textarea data-bind="tailor.jobDescription" rows="9"
                placeholder="Paste the full job description here: title, responsibilities, and requirements. The more detail, the better the tailoring."
                oninput="document.getElementById('tailor-wc').textContent=_jdWordCount(this.value);_renderJDRedFlags(this.value,'tailor-redflags')"
              >${esc(jd)}</textarea>
            </div>
            <div id="tailor-redflags" style="margin-top:14px;"></div>
          </div>
          <div class="tailor-output" id="tailor-result">
          ${hasResult ? `
            <div class="ai-result-box ai-result-indigo">
              <div class="ai-result-label" style="display:flex;justify-content:space-between;align-items:center;gap:10px;">
                <span>&#10022; Tailoring Results</span>
                <button class="btn btn-ghost btn-xs" onclick="saveTailorToTracker()" style="white-space:nowrap;">${ICON('briefcase','ico ico-sm')} Save to Job Tracker</button>
              </div>
              <div style="padding:14px;">${resume.tailor.result ? _renderTailorStructured(resume.tailor.result) : _renderTailorResult(resume.tailor.tailoredSummary)}</div>
            </div>` : _tailorEmptyState()}
          </div>
        </div>
        ${navRow('publications','ats')}
      </div>
    </div>`;
}
async function _tailorPaste() {
  const ta = document.querySelector('.tailor-console textarea');
  if (!ta) return;
  try {
    const txt = await navigator.clipboard.readText();
    if (txt && txt.trim()) {
      ta.value = txt.trim();
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      ta.focus();
    } else {
      toast('Clipboard is empty, copy a job description first.', { type: 'warn' });
    }
  } catch (_) {
    ta.focus();
    toast('Press ' + (navigator.platform.includes('Mac') ? '⌘V' : 'Ctrl+V') + ' to paste the job description.', { type: 'info' });
  }
}

function renderATS() {
  const sharedJD = (resume.tailor && resume.tailor.jobDescription || '').trim();
  const prefill = sharedJD || '';
  return `
    <div class="section-card ai-card ai-card-emerald">
      ${_aiHead('emerald', 'check', 'ATS Check', 'Scan for parse errors and missing keywords before a recruiter does', 'aiATS()', 'Run scan', 'btn-success')}
      <div class="ai-card-body">
        <div class="ats-single">
          <label for="ats-jd" style="font-size:13px;font-weight:600;color:var(--fg);display:flex;align-items:center;gap:6px;margin-bottom:6px;">Job Description <span style="color:var(--danger,#ef4444);font-size:11px;">Required</span>${sharedJD ? ' <span class="jd-shared-badge">Shared from Tailor</span>' : ''}</label>
          <textarea id="ats-jd" class="ats-ta" rows="6" required
            placeholder="Paste the full job description here: title, responsibilities, and requirements."
            oninput="document.getElementById('ats-wc').textContent=_jdWordCount(this.value);_runJDRedFlags(this.value);this.classList.remove('invalid')">${esc(prefill)}</textarea>
          <div class="ats-ta-bar">
            <button type="button" class="ats-paste-btn" onclick="_atsPaste()">${ICON('doc','ico ico-sm')} Paste from clipboard</button>
            <span id="ats-wc" class="ats-wc">${prefill ? _jdWordCount(prefill) : ''}</span>
            <span class="ats-required-hint">A job description is required to run the ATS scan.</span>
          </div>
          <div id="jd-redflags-result"></div>
          <div id="ats-result">${_atsLastResult || _atsEmptyState()}</div>
        </div>
        ${navRow('tailor','analysis')}
      </div>
    </div>`;
}
// Paste-from-clipboard convenience for the ATS job-description box.
async function _atsPaste() {
  const ta = document.getElementById('ats-jd');
  if (!ta) return;
  try {
    const txt = await navigator.clipboard.readText();
    if (txt && txt.trim()) {
      ta.value = txt.trim();
      const wc = document.getElementById('ats-wc');
      if (wc) wc.textContent = _jdWordCount(ta.value);
      _runJDRedFlags(ta.value);
      ta.focus();
    } else {
      toast('Clipboard is empty, copy a job description first.', { type: 'warn' });
    }
  } catch (_) {
    ta.focus();
    toast('Press ' + (navigator.platform.includes('Mac') ? '⌘V' : 'Ctrl+V') + ' to paste the job description.', { type: 'info' });
  }
}

function renderAnalysis() {
  return `
    <div class="section-card ai-card ai-card-violet">
      ${_aiHead('violet', 'beaker', 'AI Analysis', 'Detailed strengths, weaknesses, and fixes for your resume', 'aiAnalyze()', 'Analyze', 'btn-primary')}
      <div class="ai-card-body">
        <div id="analysis-result">${resume.analysis ? _analysisPanel(resume.analysis) : _analysisEmptyState()}</div>
        ${navRow('ats','modernize')}
      </div>
    </div>`;
}

// ---- Age-Proof: present decades of experience as current, defuse age-bias signals ----
function renderModernize() {
  return `
    <div class="section-card ai-card ai-card-violet">
      ${_aiHead('violet', 'clock', 'Age-Proof', 'Spot details that read as dated or reveal age, and get concrete fixes', 'aiModernize()', 'Age-proof', 'btn-primary')}
      <div class="ai-card-body">
        <div id="modernize-result">${resume.modernize ? _modernizePanel(resume.modernize) : _modernizeEmptyState()}</div>
        ${navRow('analysis','linkedin')}
      </div>
    </div>`;
}
function _modernizeEmptyState() {
  const tile = (ico, title, sub) =>
    `<div class="an-pre-tile an-pre-emerald">
      <span class="an-pre-ico">${ICON(ico, 'ico ico-sm')}</span>
      <div><b>${title}</b><span>${sub}</span></div>
    </div>`;
  return `
    <div class="an-pre">
      <p class="an-pre-lead">Decades of experience is an asset, but a few details can make a resume read as dated or invite age bias. Get a quick review and the exact fixes, plus a modernized summary.</p>
      <div class="an-pre-grid">
        ${tile('clock', 'Dated signals', 'Old dates, graduation years, "20+ years"')}
        ${tile('bolt', 'Currency check', 'Outdated tools, terms & phrasing')}
        ${tile('check', 'Concrete fixes', 'What to change, and a modernized summary')}
      </div>
    </div>`;
}
function _modernizePanel(r) {
  if (r && r.text && !Array.isArray(r.signals)) {
    return `<div class="ai-result-panel"><div class="ai-result-head"><span class="ai-suggest-spark">${ICON('clock')}</span><h4>Age-Proof Review</h4></div><div class="ai-body" style="padding:16px;">${_renderAiBody(r.text)}</div></div>`;
  }
  const level = r.riskLevel || 'moderate';
  const col = level === 'low' ? '#16a34a' : level === 'high' ? '#ef4444' : '#f59e0b';
  const lbl = level === 'low' ? 'Low age-bias risk' : level === 'high' ? 'High age-bias risk' : 'Moderate age-bias risk';
  const sev = s => s === 'high' ? '#ef4444' : s === 'low' ? '#16a34a' : '#f59e0b';
  const signals = (r.signals || []).map(s => `
    <li class="ai-rec" style="align-items:flex-start;border-left:3px solid ${sev(s.severity)};">
      <div>
        <div style="font-weight:650;color:var(--text);">${esc(s.issue || '')}${s.where ? ` <span style="color:var(--muted);font-weight:500;">· ${esc(s.where)}</span>` : ''}</div>
        ${s.why ? `<div style="font-size:12.5px;color:var(--muted);margin-top:3px;line-height:1.55;">${esc(s.why)}</div>` : ''}
        ${s.fix ? `<div style="font-size:13px;margin-top:6px;line-height:1.55;"><span style="color:var(--accent);font-weight:600;">Fix:</span> ${esc(s.fix)}</div>` : ''}
      </div>
    </li>`).join('');
  return `
    <div class="ai-result-panel">
      <div class="ai-result-head"><span class="ai-suggest-spark">${ICON('clock')}</span><h4>Age-Proof Review</h4></div>
      <div style="padding:16px;">
        <span style="display:inline-flex;align-items:center;gap:8px;padding:6px 14px;border-radius:999px;background:${col}1a;border:1px solid ${col}55;color:${col};font-weight:700;font-size:12.5px;">${esc(lbl)}</span>
        ${r.summary ? `<p style="color:var(--text);font-size:14px;line-height:1.6;margin:12px 0 14px;">${esc(r.summary)}</p>` : ''}
        ${signals ? `<ul class="ai-rec-list">${signals}</ul>` : ''}
        ${r.modernSummary ? `
          <div class="ai-ba-block ai-ba-after" style="margin-top:16px;">
            <div class="ai-ba-label">Modernized summary</div>
            <div style="font-size:13.5px;line-height:1.6;color:var(--text);">${esc(r.modernSummary)}</div>
            <button class="btn btn-primary btn-sm" style="margin-top:12px;" onclick="_applyModernSummary()">${ICON('check','ico ico-sm')} Use this summary</button>
          </div>` : ''}
      </div>
    </div>`;
}
function _applyModernSummary() {
  const r = resume.modernize;
  if (!r || !r.modernSummary) return;
  resume.personal.summary = r.modernSummary;
  save(); renderMain();
  toast('Summary updated ✓', { type: 'success' });
}

// Appealing pre-run state for ATS, previews the score + what gets graded.
function _atsEmptyState() {
  const tile = (ico, title, sub) =>
    `<div class="an-pre-tile an-pre-emerald">
      <span class="an-pre-ico">${ICON(ico, 'ico ico-sm')}</span>
      <div><b>${title}</b><span>${sub}</span></div>
    </div>`;
  return `
    <div class="ats-empty">
      <div class="ats-empty-label">What you get</div>
      <div class="an-pre-grid">
        ${tile('check', 'Keyword match', 'What the posting asks for vs yours')}
        ${tile('doc', 'Parse check', 'Formatting that trips up the ATS')}
        ${tile('bolt', 'Ranked fixes', 'Biggest score gains first')}
      </div>
    </div>`;
}

// Appealing pre-run state for Tailor, shows a before → after transformation.
function _tailorEmptyState() {
  const tile = (ico, title, sub) =>
    `<div class="an-pre-tile an-pre-fix">
      <span class="an-pre-ico">${ICON(ico, 'ico ico-sm')}</span>
      <div><b>${title}</b><span>${sub}</span></div>
    </div>`;
  return `
    <div class="tailor-pre">
      <div class="tailor-ba">
        <div class="tailor-ba-col tailor-ba-before">
          <span class="tailor-ba-tag">Your bullet</span>
          <p>Responsible for managing the team and helping out with various projects.</p>
        </div>
        <div class="tailor-ba-arrow">${ICON('arrowRight', 'ico')}</div>
        <div class="tailor-ba-col tailor-ba-after">
          <span class="tailor-ba-tag">Tailored to the role</span>
          <p>Led an <b>8-person team</b> to ship <b>3 cross-functional projects</b>mapping each win to the role's focus on <b>delivery &amp; ownership</b>.</p>
        </div>
      </div>
      <div class="an-pre-grid">
        ${tile('bolt',   'Rewrites bullets', 'Punchier, results-first')}
        ${tile('target', 'Aligns keywords',  'Mirrors the posting')}
        ${tile('user',   'Reframes summary', 'Speaks to the role')}
      </div>
      <p class="tailor-pre-note">Grounded in your real experience, never invented.</p>
    </div>`;
}

// Appealing pre-analysis state, previews what the AI critique will deliver.
function _analysisEmptyState() {
  const tile = (cls, ico, title, sub) =>
    `<div class="an-pre-tile ${cls}">
      <span class="an-pre-ico">${ICON(ico, 'ico ico-sm')}</span>
      <div><b>${title}</b><span>${sub}</span></div>
    </div>`;
  return `
    <div class="an-pre">
      <div class="an-pre-ring">
        <svg viewBox="0 0 120 120" width="92" height="92">
          <circle cx="60" cy="60" r="50" fill="none" stroke="var(--border)" stroke-width="9"/>
          <circle cx="60" cy="60" r="50" fill="none" stroke="url(#anGrad)" stroke-width="9"
            stroke-linecap="round" stroke-dasharray="70 244" transform="rotate(-90 60 60)" opacity=".85"/>
          <defs><linearGradient id="anGrad" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stop-color="#8a73f8"/><stop offset="1" stop-color="#6d4dfc"/>
          </linearGradient></defs>
          <text x="60" y="58" text-anchor="middle" font-size="30" font-weight="800" fill="var(--muted)">?</text>
          <text x="60" y="80" text-anchor="middle" font-size="11" fill="var(--muted)">/ 100</text>
        </svg>
      </div>
      <p class="an-pre-lead">Get a calibrated <b>0-100 score</b> and specific, fixable feedback on your resume, in seconds.</p>
      <div class="an-pre-grid">
        ${tile('an-pre-good', 'check',      'Strengths',  "What's already working")}
        ${tile('an-pre-bad',  'arrowRight', 'Weaknesses', "Exactly what's holding it back")}
        ${tile('an-pre-fix',  'sparkle',    'Top Fixes',  'With example rewrites you can paste in')}
      </div>
      <button class="btn btn-soft" onclick="aiAnalyze()" style="margin-top:4px;">${ICON('sparkle','ico ico-sm')} Analyze my resume</button>
    </div>`;
}

// ── Dashboard: Resume Builder home, Teal-style grid ──
// Four action tiles above a card for the user's current resume. Applio is
// single-resume today, so the grid shows the one resume + a "New resume"
// dashed card that offers to start fresh. Scales to a real grid the day
// multi-resume lands without a rewrite.
function _timeAgo(ts) {
  if (!ts) return '';
  const diff = Math.max(0, Date.now() - ts);
  const m = Math.floor(diff / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return m + 'm ago';
  const h = Math.floor(m / 60);
  if (h < 24) return h + 'h ago';
  const d = Math.floor(h / 24);
  if (d < 7) return d + 'd ago';
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function _hasAnyResumeContent() {
  const p = resume.personal || {};
  if ((p.fullName || '').trim() || (p.email || '').trim() || (p.summary || '').trim()) return true;
  if ((resume.experience || []).length) return true;
  if ((resume.education || []).length) return true;
  if ((resume.projects || []).length) return true;
  const cats = (resume.skills && resume.skills.categories) || [];
  if (cats.some(c => (c.items || []).length)) return true;
  return false;
}

// Reset the current resume to the default shape, with a confirm when the
// user has existing content so one accidental click can't wipe their work.
function _doStartNewResume(folderId) {
  if (_hasAnyResumeContent()) {
    if (_activeResumeId) {
      _syncActiveToList();
    } else {
      const id = _genId();
      _allResumes.push({ id, name: _resumeName(resume), resume: structuredClone(resume), updatedAt: resume.updatedAt || Date.now() });
    }
  }
  _activeResumeId = _genId();
  resume = structuredClone(DEFAULT_RESUME);
  save();
  _allResumes.push({ id: _activeResumeId, name: 'New resume', resume: structuredClone(resume), updatedAt: Date.now() });
  _persistResumes();
  if (folderId) addResumeToFolder(folderId, _activeResumeId);
  goSection('template');
  if (typeof toast === 'function') toast('New resume started', { type: 'success' });
}

function startNewResume(skipPicker) {
  if (skipPicker || !_resumeFolders.length) {
    _doStartNewResume(null);
    return;
  }
  _showFolderPicker(function (folderId) {
    _doStartNewResume(folderId);
  });
}
window.startNewResume = startNewResume;

// ── Resume Folders: group resumes by job application target ──
// Stored in hf_resume_folders as [{id, label, art, seed, resumeIds}].
// Resumes not in any folder get auto-grouped by company from their experience.
const ART_CYCLE = ['aurora', 'ember', 'dusk', 'verdant', 'glacier'];

let _resumeFolders = (function () {
  try { return JSON.parse(localStorage.getItem('hf_resume_folders') || '[]'); } catch { return []; }
})();

let _dismissedFromFolders = (function () {
  try { return new Set(JSON.parse(localStorage.getItem('hf_dismissed_from_folders') || '[]')); } catch { return new Set(); }
})();

function _persistFolders() {
  localStorage.setItem('hf_resume_folders', JSON.stringify(_resumeFolders));
}

function _persistDismissed() {
  localStorage.setItem('hf_dismissed_from_folders', JSON.stringify(Array.from(_dismissedFromFolders)));
}

function _getFolderForResume(entryId) {
  return _resumeFolders.find(f => (f.resumeIds || []).includes(entryId));
}

function _autoGroupResumes() {
  const assigned = new Set();
  _resumeFolders.forEach(f => (f.resumeIds || []).forEach(id => assigned.add(id)));

  // Resumes the user has specifically dismissed from folders stay out of
  // auto-grouping -- EXCEPT when they would end up homeless (not in any
  // folder yet counted on the dashboard header). That dead-end state
  // ("1 resume" with no visible card) reproduced live when a user had
  // previously dismissed every resume from folders and all folders were
  // then deleted. Force-regroup those so they're always openable.
  let ungrouped = _allResumes.filter(e => !assigned.has(e.id) && !_dismissedFromFolders.has(e.id));
  if (!ungrouped.length) {
    const homeless = _allResumes.filter(e => !assigned.has(e.id));
    if (homeless.length) {
      homeless.forEach(e => _dismissedFromFolders.delete(e.id));
      _persistDismissed();
      ungrouped = homeless;
    } else {
      return;
    }
  }

  const byCompany = {};
  ungrouped.forEach(entry => {
    const r = entry.resume || {};
    const company = ((r.experience || [])[0] || {}).company || '';
    const key = company.trim() || '_general';
    if (!byCompany[key]) byCompany[key] = [];
    byCompany[key].push(entry.id);
  });

  Object.keys(byCompany).forEach(key => {
    const label = key === '_general' ? 'General' : key;
    const existing = _resumeFolders.find(f => f.label === label);
    if (existing) {
      existing.resumeIds = (existing.resumeIds || []).concat(byCompany[key]);
    } else {
      _resumeFolders.push({
        id: _genId(),
        label: label,
        art: ART_CYCLE[_resumeFolders.length % ART_CYCLE.length],
        seed: Math.floor(Math.random() * 100),
        resumeIds: byCompany[key]
      });
    }
  });
  _persistFolders();
}

function createResumeFolder(label) {
  const name = (label || '').trim() || 'New application';
  const folder = {
    id: _genId(),
    label: name,
    art: ART_CYCLE[_resumeFolders.length % ART_CYCLE.length],
    seed: Math.floor(Math.random() * 100),
    resumeIds: []
  };
  _resumeFolders.push(folder);
  _persistFolders();
  return folder;
}
window.createResumeFolder = createResumeFolder;

function addResumeToFolder(folderId, resumeId) {
  const f = _resumeFolders.find(x => x.id === folderId);
  if (!f) return;
  if (!f.resumeIds) f.resumeIds = [];
  if (!f.resumeIds.includes(resumeId)) f.resumeIds.push(resumeId);
  _dismissedFromFolders.delete(resumeId);
  _persistFolders();
  _persistDismissed();
}
window.addResumeToFolder = addResumeToFolder;

function renameFolder(folderId) {
  const f = _resumeFolders.find(x => x.id === folderId);
  if (!f) return;
  _showInputModal('Rename folder', 'Folder name', f.label, function (val) {
    f.label = val;
    _persistFolders();
    goSection('dashboard');
  });
}
window.renameFolder = renameFolder;

function removeResumeFromFolder(resumeId) {
  _resumeFolders.forEach(f => {
    if (!f.resumeIds) return;
    const i = f.resumeIds.indexOf(resumeId);
    if (i >= 0) f.resumeIds.splice(i, 1);
  });
  _dismissedFromFolders.add(resumeId);
  _persistFolders();
  _persistDismissed();
}
window.removeResumeFromFolder = removeResumeFromFolder;

function moveResumeToFolder(resumeId, targetFolderId) {
  removeResumeFromFolder(resumeId);
  addResumeToFolder(targetFolderId, resumeId);
}
window.moveResumeToFolder = moveResumeToFolder;

function deleteFolder(folderId) {
  const idx = _resumeFolders.findIndex(x => x.id === folderId);
  if (idx < 0) return;
  _resumeFolders.splice(idx, 1);
  _persistFolders();
  goSection('dashboard');
  if (typeof toast === 'function') toast('Folder removed', { type: 'success' });
}
window.deleteFolder = deleteFolder;

function _promptNewFolder() {
  _showInputModal('New folder', 'Folder name', '', function (val) {
    createResumeFolder(val);
    goSection('dashboard');
  });
}
window._promptNewFolder = _promptNewFolder;

function _showInputModal(title, placeholder, defaultVal, callback) {
  var existing = document.getElementById('input-modal-backdrop');
  if (existing) existing.remove();

  var backdrop = document.createElement('div');
  backdrop.id = 'input-modal-backdrop';
  backdrop.className = 'modal-backdrop open';

  var modal = document.createElement('div');
  modal.className = 'modal';
  modal.innerHTML = '<button class="modal-close" type="button">&times;</button>'
    + '<h3>' + esc(title) + '</h3>'
    + '<input type="text" id="input-modal-field" class="form-control" placeholder="' + esc(placeholder) + '" value="' + esc(defaultVal || '') + '" style="width:100%;margin-bottom:16px;">'
    + '<div style="display:flex;gap:8px;justify-content:flex-end;">'
    + '<button type="button" id="input-modal-cancel" class="btn btn-sm">Cancel</button>'
    + '<button type="button" id="input-modal-ok" class="btn btn-primary btn-sm">OK</button>'
    + '</div>';
  backdrop.appendChild(modal);
  document.body.appendChild(backdrop);

  var field = document.getElementById('input-modal-field');
  field.focus();
  field.select();

  function close() { backdrop.remove(); }
  function submit() {
    var val = field.value.trim();
    if (!val) return;
    close();
    callback(val);
  }

  backdrop.addEventListener('click', function (e) { if (e.target === backdrop) close(); });
  modal.querySelector('.modal-close').onclick = close;
  document.getElementById('input-modal-cancel').onclick = close;
  document.getElementById('input-modal-ok').onclick = submit;
  field.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.isComposing) submit(); });
}

function _showFolderPicker(callback) {
  var existing = document.getElementById('folder-picker-backdrop');
  if (existing) existing.remove();

  var backdrop = document.createElement('div');
  backdrop.id = 'folder-picker-backdrop';
  backdrop.className = 'modal-backdrop open';

  var modal = document.createElement('div');
  modal.className = 'modal';
  modal.innerHTML = '<button class="modal-close" type="button">&times;</button>'
    + '<h3>Choose a folder</h3>'
    + '<p style="color:var(--muted);font-size:14px;margin-bottom:16px;">Where should this resume go?</p>'
    + '<div id="folder-picker-list" style="display:flex;flex-direction:column;gap:8px;max-height:300px;overflow-y:auto;"></div>'
    + '<div style="margin-top:16px;border-top:1px solid var(--border);padding-top:12px;">'
    + '<button type="button" id="folder-picker-new" class="btn btn-sm" style="width:100%;justify-content:center;">+ New folder</button>'
    + '</div>';
  backdrop.appendChild(modal);
  document.body.appendChild(backdrop);

  function close() { backdrop.remove(); }
  backdrop.addEventListener('click', function (e) { if (e.target === backdrop) close(); });
  modal.querySelector('.modal-close').onclick = close;

  var list = document.getElementById('folder-picker-list');
  _resumeFolders.forEach(function (f) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-sm';
    btn.style.cssText = 'width:100%;justify-content:flex-start;text-align:left;padding:10px 14px;';
    btn.innerHTML = '<span style="flex:1;">' + esc(f.label) + '</span>'
      + '<span style="color:var(--muted);font-size:12px;">' + (f.resumeIds || []).length + ' resume' + ((f.resumeIds || []).length === 1 ? '' : 's') + '</span>';
    btn.onclick = function () { close(); callback(f.id); };
    list.appendChild(btn);
  });

  document.getElementById('folder-picker-new').onclick = function () {
    close();
    _showInputModal('New folder', 'Folder name', '', function (val) {
      var folder = createResumeFolder(val);
      callback(folder.id);
    });
  };
}
window._showFolderPicker = _showFolderPicker;

function _showFileContextMenu(file, index, evt) {
  var existing = document.querySelector('.gf-file-ctx');
  if (existing) existing.remove();

  var resumeId = file._resumeId;
  if (!resumeId) return;

  var currentFolder = _getFolderForResume(resumeId);
  var menuEl = document.createElement('div');
  menuEl.className = 'gf-file-ctx';
  menuEl.style.cssText = 'position:fixed;z-index:200;min-width:180px;background:var(--bg-1);border:1px solid var(--border);border-radius:var(--r-md);box-shadow:var(--sh-3);padding:4px 0;';
  menuEl.style.left = Math.min(evt.clientX, window.innerWidth - 200) + 'px';
  menuEl.style.top = Math.min(evt.clientY, window.innerHeight - 120) + 'px';

  function item(label, danger, cb) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.style.cssText = 'all:unset;box-sizing:border-box;display:block;width:100%;padding:8px 14px;font-size:13px;cursor:pointer;color:' + (danger ? 'var(--error,#ff6b5e)' : 'var(--fg)') + ';';
    btn.textContent = label;
    btn.onmouseenter = function () { btn.style.background = 'var(--bg-2)'; };
    btn.onmouseleave = function () { btn.style.background = 'none'; };
    btn.onclick = function () { menuEl.remove(); cb(); };
    menuEl.appendChild(btn);
  }

  item('Move to...', false, function () {
    _showFolderPicker(function (targetId) {
      moveResumeToFolder(resumeId, targetId);
      goSection('dashboard');
      if (typeof toast === 'function') toast('Resume moved', { type: 'success' });
    });
  });

  item('Remove from folder', true, function () {
    removeResumeFromFolder(resumeId);
    goSection('dashboard');
    if (typeof toast === 'function') toast('Resume removed from folder', { type: 'success' });
  });

  document.body.appendChild(menuEl);
  function dismiss(e) {
    if (!menuEl.contains(e.target)) { menuEl.remove(); document.removeEventListener('click', dismiss, true); }
  }
  setTimeout(function () { document.addEventListener('click', dismiss, true); }, 0);
}

function _showManageResumes(folderId) {
  var f = _resumeFolders.find(function (x) { return x.id === folderId; });
  if (!f) return;

  var existing = document.getElementById('manage-resumes-backdrop');
  if (existing) existing.remove();

  var backdrop = document.createElement('div');
  backdrop.id = 'manage-resumes-backdrop';
  backdrop.className = 'modal-backdrop open';

  var modal = document.createElement('div');
  modal.className = 'modal';

  function render() {
    var entries = (f.resumeIds || [])
      .map(function (id) { return _allResumes.find(function (e) { return e.id === id; }); })
      .filter(Boolean);

    modal.innerHTML = '<button class="modal-close" type="button">&times;</button>'
      + '<h3>' + esc(f.label) + '</h3>'
      + '<p style="color:var(--muted);font-size:14px;margin-bottom:16px;">'
      + entries.length + ' resume' + (entries.length === 1 ? '' : 's') + ' in this folder</p>'
      + '<div id="manage-list" style="display:flex;flex-direction:column;gap:6px;max-height:360px;overflow-y:auto;"></div>';

    modal.querySelector('.modal-close').onclick = close;

    var list = document.getElementById('manage-list') || modal.querySelector('#manage-list');

    if (!entries.length) {
      list.innerHTML = '<p style="color:var(--muted);font-size:13px;padding:12px 0;">No resumes in this folder.</p>';
      return;
    }

    entries.forEach(function (entry) {
      var row = document.createElement('div');
      row.style.cssText = 'display:flex;align-items:center;gap:10px;padding:8px 12px;border-radius:var(--r-md);background:var(--bg-2);';

      var info = document.createElement('div');
      info.style.cssText = 'flex:1;min-width:0;';
      var nameEl = document.createElement('div');
      nameEl.style.cssText = 'font-size:14px;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
      nameEl.textContent = entry.customName || entry.name || 'Untitled';
      info.appendChild(nameEl);
      if (entry.updatedAt) {
        var meta = document.createElement('div');
        meta.style.cssText = 'font-size:12px;color:var(--muted);';
        meta.textContent = _timeAgo(entry.updatedAt);
        info.appendChild(meta);
      }
      row.appendChild(info);

      var moveBtn = document.createElement('button');
      moveBtn.type = 'button';
      moveBtn.className = 'btn btn-sm';
      moveBtn.style.cssText = 'flex-shrink:0;font-size:12px;padding:4px 10px;';
      moveBtn.textContent = 'Move';
      moveBtn.onclick = function () {
        close();
        _showFolderPicker(function (targetId) {
          moveResumeToFolder(entry.id, targetId);
          _mountFolders(true);
          if (typeof toast === 'function') toast('Resume moved', { type: 'success' });
        });
      };
      row.appendChild(moveBtn);

      var delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn btn-sm';
      delBtn.style.cssText = 'flex-shrink:0;font-size:12px;padding:4px 10px;color:var(--error,#ff6b5e);';
      delBtn.textContent = 'Remove';
      delBtn.onclick = function () {
        removeResumeFromFolder(entry.id);
        f = _resumeFolders.find(function (x) { return x.id === folderId; });
        if (f) { render(); _mountFolders(true); }
        else { close(); _mountFolders(true); }
      };
      row.appendChild(delBtn);

      list.appendChild(row);
    });
  }

  function close() { backdrop.remove(); }
  backdrop.addEventListener('click', function (e) { if (e.target === backdrop) close(); });
  backdrop.appendChild(modal);
  document.body.appendChild(backdrop);
  render();
}
window._showManageResumes = _showManageResumes;

function _mountFolders(skipAutoGroup) {
  // glass-folder.js loads after this file, so the first dashboard render can
  // run before it exists. Retry once the document has parsed instead of
  // leaving "Your applications" empty.
  if (typeof GlassFolder === 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { if (currentSection === 'dashboard') _mountFolders(skipAutoGroup); }, { once: true });
    return;
  }
  if (!skipAutoGroup) _autoGroupResumes();
  const container = document.getElementById('rb-folders');
  if (!container) return;
  container.replaceChildren();

  // Compute folder width: 4 columns with 24px gaps
  const gap = 24;
  const cols = 4;
  const avail = container.getBoundingClientRect().width;
  const cellWidth = Math.max(200, Math.min(340, Math.floor((avail - gap * (cols - 1)) / cols)));

  _resumeFolders.forEach((folder, fi) => {
    const resumeEntries = (folder.resumeIds || [])
      .map(id => _allResumes.find(e => e.id === id))
      .filter(Boolean);

    const files = resumeEntries.map(entry => {
      const r = entry.resume || {};
      const name = entry.customName || entry.name || _resumeName(r);
      const edited = entry.updatedAt ? _timeAgo(entry.updatedAt) : '';
      const hasJd = !!(r.tailor && (r.tailor.jobDescription || '').trim());
      const meta = (hasJd ? 'Tailored' : '') + (hasJd && edited ? ' - ' : '') + (edited ? edited : '');
      return {
        name: name,
        meta: meta || undefined,
        _resumeId: entry.id
      };
    });

    GlassFolder.create(container, {
      label: folder.label,
      tone: 'dark',
      art: folder.art || 'aurora',
      seed: folder.seed || fi,
      width: cellWidth,
      appear: true,
      appearDelay: fi * 120,
      action: 'more',
      files: files,
      menu: [
        { label: 'Manage resumes', onSelect: function () { _showManageResumes(folder.id); } },
        { label: 'Rename', onSelect: function () { renameFolder(folder.id); } },
        { label: 'New resume here', onSelect: function () {
          _doStartNewResume(folder.id);
        }},
        { label: 'Delete folder', danger: true, onSelect: function () { deleteFolder(folder.id); } }
      ],
      onFileSelect: function (file) {
        if (file._resumeId) openResume(file._resumeId);
      },
      onFileContextMenu: function (file, index, evt) {
        _showFileContextMenu(file, index, evt);
      },
      onAdd: function () {
        _doStartNewResume(folder.id);
        return null;
      }
    });
  });

  // "New application" card
  var addCard = document.createElement('button');
  addCard.type = 'button';
  addCard.className = 'rb-folder-add';
  addCard.onclick = _promptNewFolder;
  addCard.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg><div>New application</div>';
  container.appendChild(addCard);
}

function renderDashboard() {
  const p = resume.personal || {};
  const hasContent = _hasAnyResumeContent();

  const titleName = (p.fullName || '').trim();
  const greeting = titleName ? ('Welcome back, ' + esc(titleName.split(/\s+/)[0]) + '.') : 'Welcome to Applio.';
  const sub = (_allResumes.length > 0 || hasContent)
    ? "Jump back into your resume, or start somewhere new."
    : "Start fresh, drop in a job post, or pick a template. Every feature is free.";

  return `
    <div class="rb-page">
      <div class="rb-head">
        <div>
          <div class="rb-title">${greeting}</div>
          <div class="rb-sub">${sub}</div>
        </div>
      </div>

      <div class="rb-actions">
        <button class="rb-action" type="button" onclick="startNewResume()">
          <div class="rb-ic rb-ic-violet">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
          </div>
          <div class="rb-a-title">New resume</div>
          <div class="rb-a-desc">Start fresh. Pick a template, fill it in.</div>
        </button>

        <button class="rb-action" type="button" onclick="goSection('tailor')">
          <div class="rb-ic rb-ic-blue">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="7" width="20" height="14" rx="2"/><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/></svg>
          </div>
          <div class="rb-a-title">Start from a job post</div>
          <div class="rb-a-desc">Paste a job description, Applio tailors every bullet.</div>
        </button>

        <button class="rb-action" type="button" onclick="goSection('template')">
          <div class="rb-ic rb-ic-pink">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="9" rx="1"/><rect x="14" y="3" width="7" height="5" rx="1"/><rect x="14" y="12" width="7" height="9" rx="1"/><rect x="3" y="16" width="7" height="5" rx="1"/></svg>
          </div>
          <div class="rb-a-title">Start from a template</div>
          <div class="rb-a-desc">Browse ${TEMPLATE_DEFS.length} recruiter-ready layouts.</div>
        </button>

        <a class="rb-action" href="${TOKEN ? '/cover-letter' : '/login?mode=signup'}">
          <div class="rb-ic rb-ic-amber">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="13" y2="17"/></svg>
          </div>
          <div class="rb-a-title">New cover letter</div>
          <div class="rb-a-desc">${TOKEN ? 'AI-drafted from your resume + the job.' : 'Free account needed. Sign up to draft one with AI.'}</div>
        </a>
      </div>

      <div class="rb-rr-head">
        <div class="rb-rr-title">Your applications ${_allResumes.length ? '<span class="rb-count">' + _allResumes.length + ' resume' + (_allResumes.length === 1 ? '' : 's') + '</span>' : ''}</div>
      </div>

      <div class="rb-folders-wrap" id="rb-folders"></div>
    </div>`;
}

// Toggle the three-dot menu on a resume card.
function _toggleResumeMenu(id) {
  const menu = document.getElementById('rb-menu-' + id);
  if (!menu) return;
  const card = menu.closest('.rb-rr-card');
  const showing = menu.style.display !== 'none';
  // Close all menus first.
  document.querySelectorAll('.rb-rr-menu').forEach(m => m.style.display = 'none');
  document.querySelectorAll('.rb-rr-card.rb-rr-menu-open').forEach(c => c.classList.remove('rb-rr-menu-open'));
  if (!showing) {
    menu.style.display = '';
    if (card) card.classList.add('rb-rr-menu-open');
    // Close on outside click.
    const close = (e) => { if (!menu.contains(e.target)) { menu.style.display = 'none'; if (card) card.classList.remove('rb-rr-menu-open'); document.removeEventListener('click', close, true); } };
    setTimeout(() => document.addEventListener('click', close, true), 0);
  }
}
window._toggleResumeMenu = _toggleResumeMenu;

// Account status card. Applio is 100% free, so there's no subscription to
// manage, just a confirmation that everything is unlocked.
function _renderSubCard() {
  return `<div class="dash-card dash-sub-card">
    <div><strong>${ICON('check', 'ico ico-sm')} Everything's free</strong><div class="dash-sub-meta">Every Applio feature is unlocked, no plan, payment, or subscription needed.</div></div>
    <a class="btn btn-ghost btn-sm" href="mailto:support@appliohq.com?subject=Applio%20support">Contact support</a>
  </div>`;
}

// Core scorer for the whole app. Must count only entries with SUBSTANTIVE
// content, not just array length -- otherwise a blank "Add Experience"
// click would silently raise the health score from 18 to 32 without
// anything about the resume having actually improved. Each section counts
// toward Completeness ONCE, but only when a user-identifiable field
// (title, school/degree, skill item, project name) is actually filled.
function countFilled() {
  const _s = (v) => String(v == null ? '' : v).trim().length > 0;
  let done = 0;
  if (_s(resume.personal && resume.personal.fullName) && _s(resume.personal && resume.personal.email)) done++;
  if ((resume.experience || []).some(e => e && (_s(e.title) || _s(e.company) || _s(e.description)))) done++;
  if ((resume.education || []).some(e => e && (_s(e.school) || _s(e.degree) || _s(e.field)))) done++;
  if (((resume.skills && resume.skills.categories) || []).some(c => c && (c.items || []).some(i => _s(i)))) done++;
  if ((resume.projects || []).some(p => p && (_s(p.name) || _s(p.description)))) done++;
  return { done, total: 5, score: done/5 };
}

const SWATCHES = ['#6d4dfc','#2563eb','#0ea5e9','#0f766e','#059669','#65a30d','#ca8a04','#ea580c','#dc2626','#db2777','#9333ea','#1f2937'];
const FONT_OPTGROUPS = [['Sans-serif', ['Inter','Arial','Calibri','Helvetica','Tahoma','Verdana']], ['Serif', ['Georgia','Cambria','Garamond','Times','Palatino']]];
const FONTS = FONT_OPTGROUPS.reduce((a,g)=>a.concat(g[1]), []);
const TEXT_SIZES = [['xs','Extra small'],['s','Small'],['m','Medium'],['l','Large'],['xl','Extra large']];
const MARGIN_OPTS = ['Narrow','Normal','Wide'];
const LINE_OPTS = [['tight','Tight'],['normal','Normal'],['relaxed','Relaxed'],['loose','Loose']];
const BULLET_OPTS = [['dot','• Dot'],['dash','- Dash'],['square','▪ Square'],['chevron','› Chevron'],['arrow','→ Arrow'],['circle','◦ Circle'],['none','No bullets']];
const HEADING_STYLE_OPTS = [['underline','Underline'],['accent-bar','Accent bar'],['none','No decoration']];
const DATE_FORMAT_OPTS = [['short','Jan 2022'],['long','January 2022'],['numeric','01/2022']];
const SKILLS_LAYOUT_OPTS = [['pills','Pills'],['comma','Comma list'],['bars','Skill bars']];

function renderCustomize() {
  if (IS_ANON) return _lockedPanel('Customize your resume', 'Change colors, fonts, spacing, line height, margins, bullets and paper size, then make it truly yours. All free with an account.', 'customize your resume');
  const c = resume.customize;
  return `
    <div class="section-card">
      <div class="section-head"><h2>${ICON('settings')} Customize Template</h2></div>
      <div style="margin-bottom:18px;">
        <div class="field-caption" id="accent-color-caption" style="font-size:13px; color:var(--muted);">Accent color</div>
        <div role="group" aria-labelledby="accent-color-caption" class="swatch-grid" style="margin-top:8px;">
          ${SWATCHES.map((s,i)=>`<div class="swatch ${(c.accent||'').toLowerCase()===s?'selected':''}" style="background:${s};" role="button" tabindex="0" aria-label="Accent color ${i+1}${(c.accent||'').toLowerCase()===s?', selected':''}" onclick="setCustom('accent','${s}')"></div>`).join('')}
          <label class="swatch swatch-custom" title="Pick any color" style="background:${SWATCHES.includes((c.accent||'').toLowerCase())?'conic-gradient(from 0deg,#ef4444,#eab308,#22c55e,#3b82f6,#a855f7,#ef4444)':c.accent};">
            <input aria-label="Custom accent color" type="color" value="${/^#[0-9a-fA-F]{6}$/.test(c.accent||'')?c.accent:'#6d4dfc'}" oninput="setCustom('accent', this.value)" style="opacity:0;width:100%;height:100%;cursor:pointer;">
          </label>
        </div>
      </div>
      <div class="pf-grid2" style="display:grid;grid-template-columns:1fr 1fr;gap:12px;">
        <div class="form-field">
          <label for="field-customize.font">Font</label>
          <select id="field-customize.font" data-bind="customize.font">${FONT_OPTGROUPS.map(([g,list])=>`<optgroup label="${g}">${list.map(f=>`<option ${c.font===f?'selected':''}>${f}</option>`).join('')}</optgroup>`).join('')}</select>
        </div>
        <div class="form-field">
          <label for="field-customize.textSize">Text size</label>
          <select id="field-customize.textSize" data-bind="customize.textSize">${TEXT_SIZES.map(([v,l])=>`<option value="${v}" ${(c.textSize||'m')===v?'selected':''}>${l}</option>`).join('')}</select>
        </div>
      </div>
      <div class="pf-grid2" style="display:grid;grid-template-columns:1fr 1fr;gap:12px;">
        <div class="form-field">
          <label for="field-customize.spacing">Section spacing</label>
          <select id="field-customize.spacing" data-bind="customize.spacing">
            <option value="compact" ${c.spacing==='compact'?'selected':''}>Compact</option>
            <option value="medium" ${c.spacing==='medium'?'selected':''}>Medium</option>
            <option value="relaxed" ${c.spacing==='relaxed'?'selected':''}>Relaxed</option>
          </select>
        </div>
        <div class="form-field">
          <label for="field-customize.lineHeight">Line height</label>
          <select id="field-customize.lineHeight" data-bind="customize.lineHeight">${LINE_OPTS.map(([v,l])=>`<option value="${v}" ${(c.lineHeight||'normal')===v?'selected':''}>${l}</option>`).join('')}</select>
        </div>
      </div>
      <div class="pf-grid2" style="display:grid;grid-template-columns:1fr 1fr;gap:12px;">
        <div class="form-field">
          <label for="field-customize.margins">Margins</label>
          <select id="field-customize.margins" data-bind="customize.margins">${MARGIN_OPTS.map(m=>`<option value="${m}" ${(c.margins||'Normal')===m?'selected':''}>${m}</option>`).join('')}</select>
        </div>
        <div class="form-field">
          <label for="field-customize.bullet">Bullet style</label>
          <select id="field-customize.bullet" data-bind="customize.bullet">${BULLET_OPTS.map(([v,l])=>`<option value="${v}" ${(c.bullet||'dot')===v?'selected':''}>${l}</option>`).join('')}</select>
        </div>
      </div>
      <div class="form-field" style="margin-top:12px;">
        <div class="field-caption" id="paper-size-caption">Paper size</div>
        <div role="group" aria-labelledby="paper-size-caption" style="display:flex;gap:8px;margin-top:6px;">
          <button type="button" onclick="setCustom('paperSize','Letter')" style="flex:1;padding:9px;border-radius:8px;cursor:pointer;font-size:13px;border:1px solid ${(c.paperSize||'Letter')==='Letter'?'transparent':'var(--border)'};background:${(c.paperSize||'Letter')==='Letter'?'var(--accent,#6d4dfc)':'transparent'};color:${(c.paperSize||'Letter')==='Letter'?'#fff':'var(--text)'};font-weight:600;">US Letter <span style="opacity:.7;font-weight:400;font-size:11px;">8.5×11″</span></button>
          <button type="button" onclick="setCustom('paperSize','A4')" style="flex:1;padding:9px;border-radius:8px;cursor:pointer;font-size:13px;border:1px solid ${c.paperSize==='A4'?'transparent':'var(--border)'};background:${c.paperSize==='A4'?'var(--accent,#6d4dfc)':'transparent'};color:${c.paperSize==='A4'?'#fff':'var(--text)'};font-weight:600;">A4 <span style="opacity:.7;font-weight:400;font-size:11px;">210×297mm</span></button>
        </div>
      </div>
      <div class="form-field" style="margin-top:12px;">
        <div class="field-caption" id="heading-capitalization-caption">Heading capitalization</div>
        <div role="group" aria-labelledby="heading-capitalization-caption" style="display:flex;gap:8px;margin-top:6px;">
          <button type="button" onclick="setCustom('headingCase','uppercase')" style="flex:1;padding:9px;border-radius:8px;cursor:pointer;font-size:12px;letter-spacing:.06em;text-transform:uppercase;border:1px solid ${(c.headingCase||'uppercase')==='uppercase'?'transparent':'var(--border)'};background:${(c.headingCase||'uppercase')==='uppercase'?'var(--accent,#6d4dfc)':'transparent'};color:${(c.headingCase||'uppercase')==='uppercase'?'#fff':'var(--text)'};font-weight:600;">Uppercase</button>
          <button type="button" onclick="setCustom('headingCase','normal')" style="flex:1;padding:9px;border-radius:8px;cursor:pointer;font-size:13px;border:1px solid ${c.headingCase==='normal'?'transparent':'var(--border)'};background:${c.headingCase==='normal'?'var(--accent,#6d4dfc)':'transparent'};color:${c.headingCase==='normal'?'#fff':'var(--text)'};font-weight:600;">Normal case</button>
        </div>
      </div>
      <div class="pf-grid2" style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-top:12px;">
        <div class="form-field">
          <label for="field-customize.headingStyle">Heading style</label>
          <select id="field-customize.headingStyle" data-bind="customize.headingStyle">${HEADING_STYLE_OPTS.map(([v,l])=>`<option value="${v}" ${(c.headingStyle||'underline')===v?'selected':''}>${l}</option>`).join('')}</select>
        </div>
        <div class="form-field">
          <label for="field-customize.dateFormat">Date format</label>
          <select id="field-customize.dateFormat" data-bind="customize.dateFormat">${DATE_FORMAT_OPTS.map(([v,l])=>`<option value="${v}" ${(c.dateFormat||'short')===v?'selected':''}>${l}</option>`).join('')}</select>
        </div>
      </div>
      <div class="form-field" style="margin-top:12px;">
        <label for="field-customize.skillsLayout">Skills layout</label>
        <select id="field-customize.skillsLayout" data-bind="customize.skillsLayout">${SKILLS_LAYOUT_OPTS.map(([v,l])=>`<option value="${v}" ${(c.skillsLayout||'pills')===v?'selected':''}>${l}</option>`).join('')}</select>
      </div>
      <div style="margin-top:18px;">
        <strong>Resume Sections</strong>
        <p style="font-size:12px; color:var(--muted); margin:4px 0 10px;">Drag to reorder (or focus a row and press ↑ ↓), and use the switch to show or hide each one.</p>
        <div role="list">
          ${_sectionOrder().map(k=>`
            <div class="toggle-row sec-drag-item" draggable="true" data-sec="${k}" tabindex="0" role="listitem"
                 aria-label="${k} section. Drag, or press arrow up or down, to reorder.">
              <span style="display:flex; align-items:center; gap:10px;">
                <span class="sec-grip" aria-hidden="true" title="Drag to reorder"><svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor"><circle cx="5" cy="4" r="1.4"/><circle cx="11" cy="4" r="1.4"/><circle cx="5" cy="8" r="1.4"/><circle cx="11" cy="8" r="1.4"/><circle cx="5" cy="12" r="1.4"/><circle cx="11" cy="12" r="1.4"/></svg></span>
                <span style="text-transform:capitalize;${(c.sections[k] && _sectionHasContent(k))?'':'opacity:.5;'}">${k}${_sectionHasContent(k) ? '' : ' <span style="text-transform:none;font-size:11px;color:var(--muted);font-weight:400;" title="This section has no content yet, so it won\'t appear on your resume until you add some.">· empty</span>'}</span>
              </span>
              <div class="toggle ${c.sections[k]?'on':''}" role="switch" tabindex="0" aria-checked="${!!c.sections[k]}" aria-label="Show ${k} section" onclick="toggleSection('${k}')"></div>
            </div>`).join('')}
        </div>
        <button class="btn btn-ghost btn-xs" style="margin-top:12px;" onclick="resetSectionOrder()">↺ Reset to default order</button>
      </div>
    </div>`;
}
function resetSectionOrder(){ resume.customize.sectionOrder = ALL_SECTIONS.slice(); save(); renderMain(); toast('Section order reset', {type:'info'}); }
const ALL_SECTIONS = ['experience','education','skills','projects','certifications','awards','leadership','volunteer','publications'];
// Does a section actually have content? An empty section never renders on the resume
// even when its visibility toggle is on, so the Customize list marks it "empty".
function _sectionHasContent(k) {
  if (k === 'skills') {
    const cats = (resume.skills && resume.skills.categories) || [];
    return cats.some(c => c && Array.isArray(c.items) && c.items.length > 0);
  }
  return Array.isArray(resume[k]) && resume[k].length > 0;
}
// Current section order: saved order (valid keys only) + any missing sections appended.
function _sectionOrder() {
  const saved = (resume.customize.sectionOrder || []).filter(k => ALL_SECTIONS.includes(k));
  const seen = new Set(saved);
  return saved.concat(ALL_SECTIONS.filter(k => !seen.has(k)));
}
function moveSection(k, dir) {
  const order = _sectionOrder();
  const i = order.indexOf(k), j = i + dir;
  if (i < 0 || j < 0 || j >= order.length) return;
  order[i] = order[j]; order[j] = k;
  resume.customize.sectionOrder = order;
  save(); renderMain();
}
// Move a section so it lands at another section's position (drag & drop).
function _reorderSection(fromKey, toKey) {
  const order = _sectionOrder();
  const from = order.indexOf(fromKey), to = order.indexOf(toKey);
  if (from < 0 || to < 0 || from === to) return;
  const moved = order.splice(from, 1)[0];
  order.splice(to, 0, moved);
  resume.customize.sectionOrder = order;
  save(); renderMain();
}
// Wire drag-and-drop for the Resume Sections list (separate from the entry-list
// reorder, since this reorders the customize.sectionOrder string array).
function _bindSectionDrag() {
  const items = document.querySelectorAll('.sec-drag-item');
  let src = null;
  items.forEach(function (item) {
    item.addEventListener('dragstart', function (e) {
      src = item; setTimeout(function () { item.classList.add('dragging'); }, 0);
      e.dataTransfer.effectAllowed = 'move';
    });
    item.addEventListener('dragend', function () {
      item.classList.remove('dragging');
      items.forEach(function (i) { i.classList.remove('drag-over'); });
      src = null;
    });
    item.addEventListener('dragover', function (e) {
      e.preventDefault(); e.dataTransfer.dropEffect = 'move';
      if (item !== src) {
        items.forEach(function (i) { i.classList.remove('drag-over'); });
        item.classList.add('drag-over');
      }
    });
    item.addEventListener('drop', function (e) {
      e.preventDefault();
      if (!src || src === item) return;
      _reorderSection(src.dataset.sec, item.dataset.sec);
    });
    // Keyboard reorder for accessibility (drag-only would exclude keyboard users).
    item.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowUp') { e.preventDefault(); moveSection(item.dataset.sec, -1); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); moveSection(item.dataset.sec, 1); }
    });
  });
}
// Customize controls should not scroll-jump: changing an accent swatch or
// toggling a section visibility is an in-place update, not a navigation.
// Snapshot the scroll + focus before re-rendering and restore both after.
// The skeleton loader is also disabled for this path -- a Customize toggle
// is sub-100ms and flashing a skeleton makes it feel slower, not faster.
function _customizeRerender() {
  const mainEl = document.getElementById('main');
  const scrollTop = mainEl ? mainEl.scrollTop : 0;
  const focusedId = document.activeElement && document.activeElement.id;
  const focusedTag = document.activeElement && document.activeElement.tagName;
  // Render synchronously without the skeleton flash so scrollTop doesn't reset.
  if (mainEl && typeof renderCustomize === 'function') {
    mainEl.innerHTML = renderCustomize();
    try { bindAutoSave(); } catch (_) {}
    try { _wireAutoGrow(); } catch (_) {}
  }
  if (mainEl) mainEl.scrollTop = scrollTop;
  if (focusedId) {
    const el = document.getElementById(focusedId);
    if (el) try { el.focus({ preventScroll: true }); } catch (_) {}
  }
  // Repaint the live preview so toggles are visible immediately.
  try { renderPreview(); } catch (_) {}
  return !!mainEl;
}
function setCustom(k,v) {
  resume.customize[k]=v; save();
  if (currentSection === 'customize' && _customizeRerender()) return;
  renderMain();
}
function toggleSection(k){
  resume.customize.sections[k]=!resume.customize.sections[k]; save();
  if (currentSection === 'customize' && _customizeRerender()) return;
  renderMain();
}
// Keyboard support for the click-only swatches/toggles (Enter or Space activates).
document.addEventListener('keydown', function (e) {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const t = e.target;
  if (t && t.classList && (t.classList.contains('swatch') || t.classList.contains('toggle'))) {
    e.preventDefault();
    t.click();
  }
});

// ============ Nav row helper ============
function navRow(prev, next) {
  return `<div class="action-row">
    ${prev ? `<button class="btn btn-secondary" onclick="nextSection('${prev}')">${ICON('arrowLeft')} Back</button>` : '<span></span>'}
    ${next ? `<button class="btn btn-primary" onclick="nextSection('${next}')">Continue ${ICON('arrowRight')}</button>` : ''}
  </div>`;
}

// ============ Preview (uses template renderer) ============
// ============ Preview: single source of truth ============
// Both the mini panel and the full-screen overlay render the resume into an
// iframe at TRUE page width (816px = US-Letter at 96dpi), the exact document
// the PDF prints, and scale it with CSS transform. This guarantees the preview
// is pixel-identical to the export, instead of the old lossy font-size scaling.
let PAGE_PX = 1056; // one page height at 96dpi, full scale (US-Letter 1056 / A4 1123)

// Paper size is a single source of truth: resume.customize.paperSize ('Letter'|'A4').
// The whole preview/pagination pipeline reads PAGE_W / PAGE_PX / CANVAS_W, so we just
// refresh those before every mount and the mini + full previews reflow to the paper.
function _syncPaperDims() {
  const a4 = resume && resume.customize && resume.customize.paperSize === 'A4';
  PAGE_W = a4 ? 794 : 816;    // page width  (96dpi: Letter 8.5in / A4 210mm)
  PAGE_PX = a4 ? 1123 : 1056; // page height (96dpi: Letter 11in / A4 297mm)
  CANVAS_W = PAGE_W + CANVAS_PAD * 2;
}

// Render the resume into `frame`, wait for web fonts to load (so measurements
// aren't taken against the fallback font), then hand back the live document.
// `cb` may run more than once (initial + after fonts settle) and must be idempotent.
function _mountResume(frame, mini, cb) {
  _syncPaperDims();
  const html = renderTemplate(resume.template, resume, mini, resume.customize.accent);
  const doc = writeResumeFrame(frame, html, PAGE_W);
  const ready = () => { try { cb(doc); } catch (e) { /* preview is non-critical */ } };
  const fonts = doc.fonts;
  if (fonts && fonts.ready && typeof fonts.ready.then === 'function') {
    fonts.ready.then(ready);
    setTimeout(ready, 1000);   // fallback if font loading stalls
  } else {
    ready();
    setTimeout(ready, 60);
  }
  return doc;
}

// Mini preview zoom (1 = fit-to-width). Persists across re-renders.
let _miniZoom = 1;
// View mode: 'width' fits the whole page width (default, good overview); 'page'
// sizes ONE full page to the panel's reading height so multi-page resumes are
// legible and you scroll page-by-page through the painted sheets.
let _previewMode = 'width';
function _pageViewportH() { return Math.max(360, Math.round(window.innerHeight * 0.74)); }
function toggleFitMode() {
  _previewMode = _previewMode === 'page' ? 'width' : 'page';
  _miniZoom = 1;
  const r = _miniRefs();
  if (r.frame && r.frame._doc) _scaleMini(r.wrap, r.sizer, r.frame, r.frame._doc);
  const btn = document.getElementById('mini-mode-btn');
  if (btn) btn.textContent = _previewMode === 'page' ? 'Fit width' : 'One page';
  const lbl = document.getElementById('mini-zoom-label');
  if (lbl) lbl.textContent = 'Fit';
}
function _miniRefs() {
  const wrap = document.getElementById('preview');
  const sizer = wrap && wrap.querySelector('.preview-sizer');
  const frame = sizer && sizer.querySelector('iframe');
  return { wrap, sizer, frame };
}
function setMiniZoom(kind) {
  if (kind === 'fit') _miniZoom = 1;
  else _miniZoom = Math.min(2.5, Math.max(0.5, +(_miniZoom + kind).toFixed(2)));
  const r = _miniRefs();
  if (r.frame && r.frame._doc) _scaleMini(r.wrap, r.sizer, r.frame, r.frame._doc);
  const lbl = document.getElementById('mini-zoom-label');
  if (lbl) lbl.textContent = _miniZoom === 1 ? 'Fit' : Math.round(_miniZoom * 100) + '%';
}

function renderPreview() {
  const wrap = document.getElementById('preview');
  if (!wrap) return;
  let sizer = wrap.querySelector('.preview-sizer');
  let frame = sizer && sizer.querySelector('iframe');
  if (!frame) {
    wrap.replaceChildren();
    sizer = document.createElement('div');
    sizer.className = 'preview-sizer';
    sizer.style.cssText = 'position:relative; margin:0 auto;';
    frame = document.createElement('iframe');
    frame.id = 'preview-frame';
    frame.title = 'Resume preview';
    frame.setAttribute('scrolling', 'no');
    // Starts transparent; fades in once measured + scaled (kills the flash of
    // unscaled/unfonted content).
    frame.style.cssText = 'width:816px; border:0; background:#fff; display:block; transform-origin:top left; opacity:0; transition:opacity .18s ease;';
    sizer.appendChild(frame);
    wrap.appendChild(sizer);
    // Re-scale (not re-render) when the panel resizes.
    if (window.ResizeObserver && !wrap._ro) {
      wrap._ro = new ResizeObserver(() => {
        const r = _miniRefs();
        if (r.frame && r.frame._doc) _scaleMini(r.wrap, r.sizer, r.frame, r.frame._doc);
      });
      wrap._ro.observe(wrap);
    }
  }
  const sz = sizer, fr = frame;
  _mountResume(frame, true, function (doc) { fr._doc = doc; _renderMiniInto(wrap, sz, fr, doc); });
  if (_fullOverlay && _fullOverlay.style.display === 'flex') _renderFullPreview();
  if (window.renderHealthBadge) window.renderHealthBadge();
  // Keep the free Quick Fixes checklist current as the user edits (no network).
  if (currentSection === 'quickfix') _refreshQuickFix();
}

// Inject preview-only chrome (clickable-heading affordance + page gutters) into
// the iframe doc. Never touches the export render, so the PDF stays clean.
function _injectPreviewChrome(doc) {
  if (doc.getElementById('hf-preview-chrome')) return;
  const st = doc.createElement('style');
  st.id = 'hf-preview-chrome';
  st.textContent =
    // Google-Docs-style edit affordance: hovering anywhere in a section softly
    // highlights the WHOLE section (heading + its entries) and floats an "Edit …"
    // pill on the heading. Clicking anywhere in the section jumps to edit it.
    '.hf-edit{cursor:pointer;}' +
    // Tint as an inset box-shadow OVERLAY (not a background) so it never clobbers a
    // template's own section background — e.g. a solid-accent header with white text,
    // which the old `background:...!important` turned pale and unreadable on hover.
    '.hf-sec-hover{box-shadow:inset 0 0 0 999px rgba(109,77,252,.07);border-radius:3px;transition:box-shadow .16s ease;}' +
    '.hf-sec-head{position:relative;}' +
    '.hf-sec-head.hf-sec-hover{box-shadow:inset 3px 0 0 rgba(109,77,252,.6), inset 0 0 0 999px rgba(109,77,252,.07);}' +
    '.hf-sec-head.hf-sec-hover::after{content:attr(data-hf-label);position:absolute;top:50%;right:2px;transform:translateY(-50%);' +
      'background:linear-gradient(135deg,#6d4dfc,#8a73f8);color:#fff;font:700 9px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;' +
      'letter-spacing:.02em;text-transform:none;padding:4px 10px;border-radius:999px;box-shadow:0 3px 12px rgba(109,77,252,.5);white-space:nowrap;pointer-events:none;z-index:5;}' +
    '.hf-pagebreak{pointer-events:none;}';
  doc.head.appendChild(st);
}

// Idempotent: paint chrome, bind jumps once, compute fit, paginate, scale.
function _renderMiniInto(wrap, sizer, frame, doc) {
  _injectPreviewChrome(doc);
  _bindPreviewClicks(doc);   // re-tag every render: doc.write() recreated the elements
  _maybeFitOnePage(doc);
  const pages = _paginate(doc);
  _renderFitIndicator(doc._lastRatio, pages);
  _scaleMini(wrap, sizer, frame, doc);
  frame.style.opacity = '1';                  // reveal once measured + scaled
  // Re-scale after iframe fonts/images settle, the initial scrollHeight can be wrong
  // before web fonts load, causing the bottom half to appear cut off. (Re-pagination
  // after fonts is handled by _mountResume re-running this callback.)
  setTimeout(function () { _scaleMini(wrap, sizer, frame, doc); }, 400);
  if (doc.fonts && doc.fonts.ready) doc.fonts.ready.then(function () { _scaleMini(wrap, sizer, frame, doc); });
}

// Scale the true-size iframe down to fit the panel (× the user's zoom). The
// sizer reserves the *scaled* footprint so scrollbars reflect the zoomed size.
function _scaleMini(wrap, sizer, frame, doc) {
  const avail = wrap.clientWidth || 0;
  if (avail < 1) return;                       // hidden/collapsed, RO will retry
  const z = _miniZoom || 1;
  const h = doc.documentElement.scrollHeight || doc.body.scrollHeight || 0;
  // The iframe body is the gray canvas (CANVAS_W wide); scale that to the panel.
  const cw = CANVAS_W;
  let s;
  if (_previewMode === 'page') {
    // Size one full page to the reading viewport height (never wider than the
    // panel), then scroll vertically to move through the painted page sheets.
    s = Math.min(_pageViewportH() / PAGE_PX, avail / cw) * z;
  } else {
    s = (avail / cw) * z;
  }
  frame.style.width = cw + 'px';
  frame.style.height = h + 'px';
  frame.style.transform = 'scale(' + s + ')';
  sizer.style.width = Math.round(cw * s) + 'px';
  sizer.style.height = Math.round(h * s) + 'px';
  if (_previewMode === 'page') {
    // One-page reading view: fixed viewport, scroll page-to-page.
    wrap.style.height = _pageViewportH() + 'px';
    wrap.style.overflow = 'auto';
  } else if (z > 1) {
    // Zoomed in: fixed-height scroll viewport (both axes).
    wrap.style.height = '70vh';
    wrap.style.overflow = 'auto';
  } else {
    // Fit width: panel grows to the full resume, no scrollbars.
    wrap.style.height = Math.round(h * s) + 'px';
    wrap.style.overflow = 'hidden';
  }
}

function _renderFitIndicator(ratio, pages) {
  const preview = document.getElementById('preview');
  let ind = document.getElementById('page-fit-indicator');
  if (!ind) {
    ind = document.createElement('div');
    ind.id = 'page-fit-indicator';
    preview.parentNode.insertBefore(ind, preview.nextSibling);
  }
  const pct = Math.round(ratio * 100);
  pages = pages || Math.max(1, Math.ceil(ratio));
  let bg, border, color, text;
  if (ratio < 0.6) {
    bg = '#fef9c3'; border = '#eab308'; color = '#854d0e';
    text = '⚠ Too much empty space, your resume only fills ' + pct + '% of a page. Add more detail.';
  } else if (ratio <= 1.05) {
    bg = '#dcfce7'; border = '#22c55e'; color = '#166534';
    text = '✓ Great fit, fills one page nicely (' + pct + '%).';
  } else if (ratio <= 2.1) {
    // Two-page resumes are fine for experienced candidates, not an error.
    bg = '#dbeafe'; border = '#3b82f6'; color = '#1e40af';
    text = pages + ' pages, good for a fuller history. All pages export. Try “One page” to read each clearly.';
  } else {
    // Long resumes are legitimate (senior / academic). Encourage, don't scold.
    bg = '#dbeafe'; border = '#3b82f6'; color = '#1e40af';
    text = pages + ' pages, fine for senior or academic profiles. All pages export. Tip: tighten spacing or trim older roles to condense.';
  }
  ind.style.cssText = 'margin-top:10px; padding:8px 10px; border-radius:6px; font-size:11px; line-height:1.45; font-weight:500; background:' + bg + '; border:1px solid ' + border + '; color:' + color + ';';
  ind.textContent = text;
}

// Pick the container that holds the resume's main vertical flow (where section
// blocks are siblings) so gutters land at real block boundaries. Templates vary:
// some use a ".body" column, others stack sections directly in the root, so we
// fall back to the densest block container (ignoring bullet lists).
// Choose the elements a page break is allowed to land between. Keep every block
// WHOLE by default (keep-together: an experience entry's header never separates
// from its bullets), UNLESS the block is taller than a full page, in which case
// descend one level so the break can fall between its children (e.g. between
// individual entries) instead of slicing the block across the gutter. When no
// block is oversized this returns exactly flow.children, i.e. today's behavior.
function _breakUnits(root) {
  const units = [];
  const MAX_DEPTH = 5;   // descend at most this deep so recursion always terminates
  // Recursively descend into any block taller than a page (with >1 child to break
  // between) so even a huge single entry, or a giant bullet list, is split at a
  // real child boundary instead of slicing across the page gutter. Blocks that fit,
  // or that can't be subdivided (a single oversized paragraph/bullet), stay whole
  // and are handled as atomic oversized units by the paginator.
  function collect(el, depth) {
    if (el.classList && el.classList.contains('hf-pagebreak')) return;
    const kids = el.children
      ? Array.from(el.children).filter(c => !(c.classList && c.classList.contains('hf-pagebreak')))
      : [];
    const tooTall = el.getBoundingClientRect().height > PAGE_PX;
    if (tooTall && kids.length > 1 && depth < MAX_DEPTH) {
      for (const gc of kids) collect(gc, depth + 1);
    } else {
      units.push(el);
    }
  }
  for (const child of Array.from(root.children)) collect(child, 0);
  return units;
}

function _bestFlowRoot(preview) {
  const named = preview.querySelector('.body');
  if (named) return named;
  let best = preview.firstElementChild || preview, bestN = best.children ? best.children.length : 0;
  preview.querySelectorAll('div, section, main').forEach(el => {
    const n = el.children.length;
    if (n > bestN) { best = el; bestN = n; }
  });
  return best;
}

let PAGE_W = 816;          // page width (Letter 816 / A4 794 at 96dpi); set by _syncPaperDims
const SHEET_GAP = 24;      // gap between page sheets (true px)
const CANVAS_PAD = 20;     // canvas margin around the page column (true px)
let CANVAS_W = PAGE_W + CANVAS_PAD * 2;  // full iframe width incl. side margins; set by _syncPaperDims
const MAX_SHEETS = 40;     // safety cap so pathological content can't run away (covers even long academic CVs)

// Google-Docs-style pagination: lay the resume out as discrete white page sheets
// on a gray canvas. When a block won't fit on the current sheet, a spacer pushes
// it to the top of the next one (so a page "fills up" and a fresh page begins).
// Runs inside the preview iframe only, so the export/PDF stays a clean flow.
// Raise the resume's real content (every body child except <style> and our own
// sheets) above the painted sheets. Note body.firstElementChild is a <style> tag,
// so we can't target a single "root" element.
function _contentEls(body) {
  return Array.from(body.children).filter(el => el.tagName !== 'STYLE' && !el.classList.contains('hf-sheet'));
}

// Apply "Fit to one page" (shared compressor from templates.js) before paginating,
// when the user has enabled it. Runs on the same doc the export uses, so preview = PDF.
function _maybeFitOnePage(doc) {
  if (resume && resume.customize && resume.customize.fitOnePage && typeof fitDocToOnePage === 'function') {
    try { fitDocToOnePage(doc, PAGE_PX); } catch (e) { /* preview is non-critical */ }
  }
}

function _paginate(doc) {
  const body = doc.body;
  // --- Reset so re-renders (incl. the fonts-ready re-run) are idempotent: unwrap
  // the page column, remove sheets, and clear every inline style we set. ---
  doc.querySelectorAll('.hf-sheet, .hf-pagebreak').forEach(e => e.remove());
  const prevCol = Array.from(body.children).find(el => el.classList && el.classList.contains('hf-doc'));
  if (prevCol) { while (prevCol.firstChild) body.insertBefore(prevCol.firstChild, prevCol); prevCol.remove(); }
  ['background', 'minHeight', 'position', 'width', 'padding', 'margin'].forEach(p => { body.style[p] = ''; });
  _contentEls(body).forEach(el => {
    el.style.zIndex = '';
    if (el.dataset.hfpos) { el.style.position = ''; delete el.dataset.hfpos; }
  });

  // Measure true content height in this clean state (correct even on the
  // fonts-ready re-run, when the body was already paginated on entry).
  doc._lastRatio = (body.scrollHeight || doc.documentElement.scrollHeight) / PAGE_PX;

  // --- Wrap the resume (everything except the <style> tag) into a centered page
  // column on a visible desk. Each sheet stays its physical Letter/A4 size and
  // the desk makes the continuation gutter unambiguous in the editor. ---
  const col = doc.createElement('div');
  col.className = 'hf-doc';
  col.style.cssText = 'position:relative; width:' + PAGE_W + 'px; margin:0 auto;';
  _contentEls(body).forEach(el => col.appendChild(el));
  body.appendChild(col);
  body.style.background = '#e9eaef';
  body.style.width = CANVAS_W + 'px';
  body.style.padding = CANVAS_PAD + 'px 0';
  body.style.margin = '0';

  // Resume templates use height:100% to make a short document fill one sheet.
  // In a paginated preview that caps the root at one page and lets a long CV
  // paint past its edge without contributing to layout. Let each rendered root
  // grow naturally before measuring breaks.
  _contentEls(col).forEach(el => {
    el.style.setProperty('height', 'auto', 'important');
  });

  // --- Paginate via the SHARED decision (HFPaginate in templates.js), the exact
  // same code that shapes the exported PDF, so the preview is true WYSIWYG. Measure
  // continuously within the column, decide breaks, then push each break unit to the
  // top of its sheet with a spacer. ---
  const flow = HFPaginate.flowRoot(col);
  const units = HFPaginate.breakUnits(flow, PAGE_PX);
  const step = PAGE_PX + SHEET_GAP;
  const measured = HFPaginate.measure(units, col);
  // Google-Docs-style page margin: keep content off every page's bottom edge and
  // start continuation pages a margin below the top edge (so page 2+ never begins
  // flush against the sheet). The spacer that pushes a break unit onto its sheet
  // therefore lands it at (sheetTop + MARGIN), not at the bare sheet top.
  // Fit-to-one-page deliberately crams to the full sheet, so don't reserve margin
  // there (it would force a second page and defeat the feature).
  const MARGIN = HFPaginate.marginFor(measured, PAGE_PX, !!(resume && resume.customize && resume.customize.fitOnePage), flow, col);
  const dec = HFPaginate.decide(measured, PAGE_PX, MARGIN);
  let accGap = 0;
  for (const b of dec.breaks) {
    const spH = Math.max(0, Math.round(b.page * step + MARGIN - (b.top + accGap)));
    const sp = doc.createElement('div');
    sp.className = 'hf-pagebreak';
    sp.style.cssText = 'height:' + spH + 'px;';
    (b.el.parentNode || flow).insertBefore(sp, b.el);
    accGap += spH;
  }
  let totalPages = dec.pages;
  // Safety net: content must never hang below the last sheet into the gray void.
  // If the real laid-out content extends past the pages the decision computed (an
  // un-splittable block, a late font/layout shift, or a measurement edge case),
  // grow the page count to cover it. Inert whenever pagination is already correct.
  {
    const colTop = col.getBoundingClientRect().top;
    let bottom = 0;
    Array.from(col.children).forEach(function (el) {
      if (el.classList.contains('hf-pagebreak') || el.classList.contains('hf-sheet')) return;
      const b = el.getBoundingClientRect().bottom - colTop;
      if (b > bottom) bottom = b;
    });
    const flowBox = flow.getBoundingClientRect();
    const flowBottom = flowBox.top - colTop + Math.max(flowBox.height, flow.scrollHeight || 0);
    bottom = Math.max(bottom, flowBottom);
    const cap = (window.HFPaginate && HFPaginate.MAX_SHEETS) || 40;
    const tail = (window.HFPaginate && HFPaginate.TAIL) || 8;
    const needed = bottom <= PAGE_PX + tail ? 1
      : Math.min(cap, Math.ceil((bottom - PAGE_PX) / step) + 1);
    if (needed > totalPages) totalPages = needed;
  }

  // --- Raise the content above the sheets (within the column). ---
  Array.from(col.children).forEach(el => {
    if (el.classList.contains('hf-pagebreak')) return;
    if (doc.defaultView.getComputedStyle(el).position === 'static') { el.style.position = 'relative'; el.dataset.hfpos = '1'; }
    el.style.zIndex = '1';
  });
  // --- Paint white page sheets behind the content, with the page number in each gutter. ---
  for (let i = 0; i < totalPages; i++) {
    const sheet = doc.createElement('div');
    sheet.className = 'hf-sheet';
    sheet.style.cssText = 'position:absolute; left:0; right:0; top:' + (i * step) + 'px; height:' + PAGE_PX +
      'px; background:#fff; z-index:0; border-radius:2px;' +
      'box-shadow:0 0 0 1px rgba(0,0,0,.04), 0 1px 3px rgba(0,0,0,.16), 0 10px 24px rgba(0,0,0,.10);';
    col.appendChild(sheet);
    const num = doc.createElement('div');
    num.className = 'hf-sheet hf-sheet-num';
    num.textContent = 'Page ' + (i + 1) + ' of ' + totalPages;
    num.style.cssText = 'position:absolute; left:0; right:0; top:' + (i * step + PAGE_PX + 6) +
      'px; text-align:center; font:600 10px -apple-system,BlinkMacSystemFont,sans-serif; letter-spacing:.04em; color:#687386; z-index:3; pointer-events:none;';
    col.appendChild(num);
    if (i < totalPages - 1) {
      const gap = doc.createElement('div');
      gap.className = 'hf-sheet hf-page-gap';
      gap.style.cssText = 'position:absolute; left:0; right:0; top:' + (i * step + PAGE_PX) + 'px; height:' + SHEET_GAP +
        'px; background:#e9eaef; border-top:1px solid rgba(0,0,0,.10); border-bottom:1px solid rgba(0,0,0,.08); z-index:2; pointer-events:none;';
      col.appendChild(gap);
    }
  }
  // Reserve every complete sheet plus a final label gutter. This keeps an almost
  // empty final page at its real Letter/A4 height instead of cropping the canvas
  // to the final content block.
  const canvasHeight = totalPages * PAGE_PX + totalPages * SHEET_GAP;
  col.style.minHeight = canvasHeight + 'px';
  body.style.minHeight = (canvasHeight + CANVAS_PAD * 2) + 'px';
  return totalPages;
}

// ============ Full-screen preview lightbox (industrial-grade) ============
let _fullOverlay = null;
let _fullZoom = 1;
let _fullFit = true;          // auto-fit the page to the viewport width until the user zooms
let _fullContentH = 1056;     // measured content height (unscaled) for the sizer
let _fpTotal = 1;             // total pages in the current render (for the page navigator)

// ----- Page navigator (jump between pages, track the current one on scroll) -----
function _fpStep() { return (PAGE_PX + SHEET_GAP) * _fullZoom; }
function _fpCurrentPage() {
  const scroll = document.getElementById('full-scroll');
  if (!scroll) return 1;
  return Math.min(_fpTotal, Math.max(1, Math.round(scroll.scrollTop / _fpStep()) + 1));
}
function _fpUpdateNav() {
  const no = document.getElementById('fp-pageno');
  if (!no) return;
  const cur = _fpCurrentPage();
  no.textContent = _fpTotal <= 1 ? '1 page' : (cur + ' / ' + _fpTotal);
  const prev = document.getElementById('fp-prev'), next = document.getElementById('fp-next');
  if (prev) prev.disabled = _fpTotal <= 1 || cur <= 1;
  if (next) next.disabled = _fpTotal <= 1 || cur >= _fpTotal;
}
function _fpGoto(dir) {
  const scroll = document.getElementById('full-scroll');
  if (!scroll) return;
  const target = Math.min(_fpTotal - 1, Math.max(0, _fpCurrentPage() - 1 + dir));
  scroll.scrollTo({ top: Math.round(target * _fpStep()), behavior: 'smooth' });
}

let _fullOpener = null;   // element to restore focus to after close
function openFullPreview() {
  if (!_fullOverlay) _buildFullOverlay();
  _fullOpener = document.activeElement;
  _fullOverlay.style.display = 'flex';
  document.body.style.overflow = 'hidden';   // lock background scroll while open
  // Make everything behind the overlay inert so Tab cannot land on the
  // dock, topbar, mini-preview, or anything else outside the modal.
  // Without this, Tab can reach fixed dock links whose focus-scroll shifts
  // the shell and exposes the body-bg strip the earlier resize fix cleared.
  for (const sib of document.body.children) {
    if (sib !== _fullOverlay && sib.nodeType === 1) {
      sib.setAttribute('inert', '');
      sib.setAttribute('aria-hidden', 'true');
    }
  }
  requestAnimationFrame(() => {
    _fullOverlay.style.opacity = '1';
    _fullOverlay.classList.add('hf-fp-in');
    // Set initial focus to the close button so keyboard users land in
    // the modal, and Tab from here walks the overlay's own focusables.
    const closeBtn = _fullOverlay.querySelector('#fz-close');
    if (closeBtn) closeBtn.focus();
  });
  document.addEventListener('keydown', _fullKeyHandler);
  // Populate the overlay's iframe. Must come after the overlay is attached
  // and sized by the rAF above; writeResumeFrame measures the iframe in
  // doc.fonts.ready and then fits/paginates. Was accidentally dropped when
  // the focus-trap code landed in this function -- without this call the
  // overlay opens with a blank white strip and a 58-pixel-tall iframe.
  _renderFullPreview();
}

function closeFullPreview() {
  if (!_fullOverlay) return;
  _fullOverlay.style.opacity = '0';
  _fullOverlay.classList.remove('hf-fp-in');
  document.body.style.overflow = '';
  setTimeout(() => { if (_fullOverlay) _fullOverlay.style.display = 'none'; }, 220);
  document.removeEventListener('keydown', _fullKeyHandler);
  // Restore focus to the opener so keyboard users continue from where
  // they invoked the overlay; strip inert from the background.
  for (const sib of document.body.children) {
    if (sib !== _fullOverlay && sib.nodeType === 1) {
      sib.removeAttribute('inert');
      sib.removeAttribute('aria-hidden');
    }
  }
  // Clear any scrollTop the browser retained from focusing dock links
  // or anchors behind the overlay before inert was in place. Same clamp
  // the appshell scroll-reset applies; harmless when already 0.
  if (document.querySelector('.app-shell-inner') && document.scrollingElement) {
    document.scrollingElement.scrollTop = 0;
  }
  if (_fullOpener && typeof _fullOpener.focus === 'function') {
    try { _fullOpener.focus({ preventScroll: true }); } catch (e) { _fullOpener.focus(); }
  }
  _fullOpener = null;
}

function _fullKeyHandler(e) {
  if (e.key === 'Escape') return closeFullPreview();
  // Trap Tab/Shift+Tab inside the overlay. inert on the siblings already
  // blocks outbound tabbing in modern browsers, but older engines (and
  // any residual focusables inside the overlay) still need the trap so
  // Tab cycles between the first and last focusable in the modal.
  if (e.key === 'Tab' && _fullOverlay) {
    const focusables = _fullOverlay.querySelectorAll(
      'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])'
    );
    if (!focusables.length) return;
    const first = focusables[0], last = focusables[focusables.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    return;
  }
  if (e.key === '+' || e.key === '=') { e.preventDefault(); setFullZoom(0.15); }
  else if (e.key === '-' || e.key === '_') { e.preventDefault(); setFullZoom(-0.15); }
  else if (e.key === '0') { e.preventDefault(); _fitFullPreview('width'); }
  else if (e.key === '9') { e.preventDefault(); _fitFullPreview('page'); }
  else if (e.key === 'ArrowRight' || e.key === 'PageDown') { e.preventDefault(); _fpGoto(1); }
  else if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); _fpGoto(-1); }
  else if (e.key === 'Home') { e.preventDefault(); _fpGoto(-999); }
  else if (e.key === 'End') { e.preventDefault(); _fpGoto(999); }
}

let _fullFitMode = 'width';   // 'width' = whole page width fills the viewport; 'page' = a full page fits top-to-bottom
function _fitScale() {
  const scroll = document.getElementById('full-scroll');
  if (!scroll || !scroll.clientWidth) return 1;
  // Fit against CANVAS_W (page + gray side margins), not PAGE_W, the iframe renders
  // the full canvas, so fitting to PAGE_W left the content ~10% too wide (right edge clipped).
  const byWidth = (scroll.clientWidth - 56) / CANVAS_W;
  if (_fullFitMode === 'page') {
    const byHeight = (scroll.clientHeight - 60) / PAGE_PX;   // one whole page visible top-to-bottom
    return Math.max(0.35, Math.min(1.6, Math.min(byWidth, byHeight)));
  }
  return Math.max(0.35, Math.min(1.6, byWidth));
}
function _fitFullPreview(mode) {
  if (mode) _fullFitMode = mode;
  const curPage = _fpCurrentPage();
  const before = _fullZoom;
  _fullFit = true; _fullZoom = _fitScale(); _applyFullZoom();
  const scroll = document.getElementById('full-scroll');
  if (scroll && curPage >= 1) {
    scroll.scrollTop = Math.round((curPage - 1) * _fpStep());
  }
  _syncFitButtons();
}
function setFullZoom(delta, anchor) {
  _fullFit = false;
  const scroll = document.getElementById('full-scroll');
  const before = _fullZoom;
  _fullZoom = Math.min(3, Math.max(0.35, +(_fullZoom + delta).toFixed(2)));
  // Keep a point stable across the zoom: the cursor if given, else the viewport center.
  let nx, ny;
  if (scroll && before) {
    const r = _fullZoom / before;
    const ax = anchor ? anchor.x : scroll.clientWidth / 2;
    const ay = anchor ? anchor.y : scroll.clientHeight / 2;
    nx = (scroll.scrollLeft + ax) * r - ax;
    ny = (scroll.scrollTop + ay) * r - ay;
  }
  _applyFullZoom();
  if (scroll && nx != null) { scroll.scrollLeft = nx; scroll.scrollTop = ny; }
  _syncFitButtons();
}
// Highlight whichever fit control is currently active (only while in fit mode).
function _syncFitButtons() {
  if (!_fullOverlay) return;
  const w = _fullOverlay.querySelector('#fz-fitw'), p = _fullOverlay.querySelector('#fz-fitpage');
  if (w) w.classList.toggle('on', _fullFit && _fullFitMode === 'width');
  if (p) p.classList.toggle('on', _fullFit && _fullFitMode === 'page');
}
// Scale the iframe and reserve the SCALED footprint on a sizer, so the page stays
// centered and scrolls correctly at any zoom (mirrors the mini-preview approach).
function _applyFullZoom() {
  const f = document.getElementById('full-frame');
  const sizer = document.getElementById('full-sizer');
  if (!f || !sizer) return;
  // The iframe DOCUMENT is CANVAS_W wide (page + gray side margins). The iframe
  // ELEMENT must match, or scrolling="no" clips the right margin (and the page's
  // right edge) and the paper sits left-of-center in the wider sizer, which reads
  // as a tilt. This one line is the actual "right side cut off" fix.
  f.style.width = CANVAS_W + 'px';
  f.style.transformOrigin = 'top left';
  f.style.transform = 'scale(' + _fullZoom + ')';
  // Sizer reserves the SCALED footprint of the full canvas (page + side margins), so
  // horizontal scroll/centering match the actual content width.
  sizer.style.width = Math.round(CANVAS_W * _fullZoom) + 'px';
  sizer.style.height = Math.round(_fullContentH * _fullZoom) + 'px';
  const lbl = document.getElementById('full-zoom-label');
  if (lbl) lbl.textContent = Math.round(_fullZoom * 100) + '%';
  _fpUpdateNav();
}

function _renderFullPreview() {
  const f = document.getElementById('full-frame');
  if (!f) return;
  _mountResume(f, false, function (doc) {
    _injectPreviewChrome(doc);
    _bindPreviewClicks(doc);   // click anywhere in a section to jump-edit it
    _bindFullWheel(doc);       // wheel over the paper scrolls/zooms the outer viewport
    _maybeFitOnePage(doc);
    const pages = _paginate(doc);
    _fullContentH = doc.documentElement.scrollHeight || doc.body.scrollHeight || 1056;
    f.style.height = _fullContentH + 'px';
    _fpTotal = pages;
    _fpUpdateNav();
    _updateFit1Btn();
    if (_fullFit) _fitFullPreview(); else _applyFullZoom();
    _syncFitButtons();
  });
}

// "Fit to one page" toggle, lives on the full-preview toolbar. Persists to
// resume.customize so the mini preview AND the PDF export stay identical.
function _updateFit1Btn() {
  if (!_fullOverlay) return;
  const b = _fullOverlay.querySelector('#fp-fit1');
  if (b) b.classList.toggle('on', !!(resume && resume.customize && resume.customize.fitOnePage));
}

function _toggleFitOnePage() {
  if (!resume.customize) resume.customize = {};
  resume.customize.fitOnePage = !resume.customize.fitOnePage;
  if (typeof save === 'function') save();      // persist so export.html matches
  _updateFit1Btn();
  if (typeof renderPreview === 'function') renderPreview();  // refresh mini
  _renderFullPreview();                         // refresh full
}

function _buildFullOverlay() {
  const st = document.createElement('style');
  st.textContent =
    '#full-preview-overlay{position:fixed;inset:0;z-index:1000;display:none;flex-direction:column;background:radial-gradient(130% 100% at 50% -10%,#171b3d,#0a0c1b 68%);opacity:0;transition:opacity .22s ease;}' +
    '#full-preview-overlay .fp-bar{display:flex;align-items:center;gap:16px;padding:11px 18px;flex-shrink:0;background:rgba(13,16,38,.75);-webkit-backdrop-filter:blur(14px);backdrop-filter:blur(14px);border-bottom:1px solid rgba(255,255,255,.08);}' +
    '#full-preview-overlay .fp-left,#full-preview-overlay .fp-right{display:flex;align-items:center;gap:10px;flex:1;min-width:0;}' +
    '#full-preview-overlay .fp-right{justify-content:flex-end;}' +
    '#full-preview-overlay .fp-brand{display:flex;align-items:center;gap:8px;color:#fff;font-weight:700;font-size:14px;white-space:nowrap;}' +
    '#full-preview-overlay .fp-brand img{width:22px;height:22px;border-radius:5px;}' +
    '#full-preview-overlay .fp-pages{font-size:12px;color:#c7cbe0;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.1);border-radius:999px;padding:4px 11px;white-space:nowrap;}' +
    '#full-preview-overlay .fp-nav{display:flex;align-items:center;gap:1px;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.1);border-radius:999px;padding:2px;}' +
    '#full-preview-overlay .fp-nav button{width:26px;height:26px;border:0;background:transparent;color:#fff;border-radius:999px;cursor:pointer;font-size:16px;line-height:1;transition:background .12s;}' +
    '#full-preview-overlay .fp-nav button:not(:disabled):hover{background:rgba(255,255,255,.16);}' +
    '#full-preview-overlay .fp-nav button:disabled{opacity:.32;cursor:default;}' +
    '#full-preview-overlay .fp-pageno{font-size:12px;color:#c7cbe0;min-width:62px;text-align:center;white-space:nowrap;}' +
    '#full-preview-overlay .fp-fit1{display:inline-flex;align-items:center;gap:7px;font-size:12px;font-weight:600;color:#c7cbe0;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.12);border-radius:999px;padding:5px 13px;cursor:pointer;transition:background .12s,color .12s,border-color .12s,box-shadow .12s;white-space:nowrap;}' +
    '#full-preview-overlay .fp-fit1:hover{background:rgba(255,255,255,.13);}' +
    '#full-preview-overlay .fp-fit1 .dot{width:7px;height:7px;border-radius:50%;border:1.5px solid currentColor;box-sizing:border-box;transition:background .12s;}' +
    '#full-preview-overlay .fp-fit1.on{background:linear-gradient(135deg,#6d4dfc,#8a73f8);border-color:transparent;color:#fff;box-shadow:0 4px 14px rgba(109,77,252,.35);}' +
    '#full-preview-overlay .fp-fit1.on .dot{background:#fff;}' +
    '#full-preview-overlay .fp-zoom{display:flex;align-items:center;gap:2px;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.12);border-radius:11px;padding:3px;}' +
    '#full-preview-overlay .fp-zbtn{width:32px;height:30px;display:flex;align-items:center;justify-content:center;border:0;background:transparent;color:#fff;border-radius:8px;cursor:pointer;font-size:17px;line-height:1;transition:background .12s;}' +
    '#full-preview-overlay .fp-zbtn:hover{background:rgba(255,255,255,.14);}' +
    '#full-preview-overlay .fp-zlabel{min-width:52px;text-align:center;font-size:13px;font-weight:600;color:#fff;cursor:pointer;user-select:none;}' +
    '#full-preview-overlay .fp-fitgroup{display:flex;align-items:center;gap:2px;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.12);border-radius:11px;padding:3px;}' +
    '#full-preview-overlay .fp-fitbtn{border:0;background:transparent;color:#c7cbe0;border-radius:8px;padding:6px 12px;font-size:12.5px;font-weight:600;cursor:pointer;white-space:nowrap;transition:background .12s,color .12s;}' +
    '#full-preview-overlay .fp-fitbtn:hover{background:rgba(255,255,255,.12);color:#fff;}' +
    '#full-preview-overlay .fp-fitbtn.on{background:rgba(255,255,255,.16);color:#fff;}' +
    '#full-preview-overlay .fp-export{display:inline-flex;align-items:center;gap:7px;background:linear-gradient(135deg,#6d4dfc,#8a73f8);color:#fff;border:0;border-radius:9px;padding:9px 16px;font-size:14px;font-weight:600;text-decoration:none;cursor:pointer;box-shadow:0 6px 18px rgba(109,77,252,.35);transition:transform .12s,box-shadow .12s;}' +
    '#full-preview-overlay .fp-export:hover{transform:translateY(-1px);box-shadow:0 10px 24px rgba(109,77,252,.45);}' +
    '#full-preview-overlay .fp-close{display:inline-flex;align-items:center;gap:8px;background:rgba(255,255,255,.08);color:#fff;border:1px solid rgba(255,255,255,.16);border-radius:9px;padding:9px 13px;font-size:13px;cursor:pointer;transition:background .12s;}' +
    '#full-preview-overlay .fp-close:hover{background:rgba(255,255,255,.16);}' +
    '#full-preview-overlay .fp-close kbd{font:600 10px ui-monospace,monospace;background:rgba(255,255,255,.14);border-radius:4px;padding:1px 5px;}' +
    '#full-preview-overlay .fp-scroll{flex:1;overflow:auto;display:flex;justify-content:safe center;align-items:flex-start;padding:34px 24px 90px;overscroll-behavior:contain;}' +
    '#full-preview-overlay .fp-sizer{position:relative;flex:none;margin:0 auto;}' +
    '#full-preview-overlay #full-frame{position:absolute;top:0;left:0;width:' + CANVAS_W + 'px;border:0;background:#fff;border-radius:3px;box-shadow:0 30px 90px rgba(0,0,0,.6),0 2px 8px rgba(0,0,0,.4);}' +
    '#full-preview-overlay.hf-fp-in .fp-sizer{animation:fpRise .3s cubic-bezier(.2,.7,.2,1) both;}' +
    '@keyframes fpRise{from{opacity:0;transform:translateY(16px);}to{opacity:1;transform:none;}}' +
    '@media (max-width:640px){#full-preview-overlay .fp-brand span,#full-preview-overlay .fp-pages{display:none;}}' +
    // Narrow (~420px). Previously the toolbar wrapped and overlapped itself,
    // and the Export PDF button clipped off-screen. Stack the bar vertically
    // and hide the secondary zoom-fit presets + Fit-to-1-page chip; keep
    // zoom controls, close, and Export visible and reachable.
    // Below 720px, let .fp-bar wrap naturally AND use a 2-row layout:
    // row 1 = brand + nav (fp-left), row 2 = zoom + export + close (right
    // side). Hide every optional control -- fp-fit1, fp-fitgroup, and any
    // "Fit width / Fit page" labels -- with !important so no base rule can
    // win. These three were the ones the user still saw colliding at
    // 455-550px despite the previous 620px rule, because fp-zoom and
    // fp-fitgroup are direct children of .fp-bar (not inside fp-left /
    // fp-right) and the previous rule only reset those two containers.
    // Raised 720px -> 820px: at 768 CSS px (common tablet / Chrome side-panel)
    // the full bar still fit horizontally but zoom + "Fit to 1 page" labels
    // overprinted and "Export PDF ->" wrapped to two lines. 820px covers 768
    // and the 800px dev-tools preset with cushion.
    '@media (max-width:820px){' +
      '#full-preview-overlay .fp-bar{flex-wrap:wrap;gap:8px 12px;padding:8px 14px;align-items:center;}' +
      '#full-preview-overlay .fp-left{flex:1 1 auto;min-width:0;justify-content:flex-start;flex-wrap:wrap;gap:8px;}' +
      '#full-preview-overlay .fp-right{flex:0 0 auto;justify-content:flex-end;gap:8px;}' +
      '#full-preview-overlay .fp-zoom{order:3;flex:1 1 100%;justify-content:center;}' +
      '#full-preview-overlay .fp-fitgroup{display:none!important;}' +
      '#full-preview-overlay .fp-fit1{display:none!important;}' +
      '#full-preview-overlay .fp-fitbtn{display:none!important;}' +
      '#full-preview-overlay .fp-export{padding:8px 12px;font-size:13px;}' +
      '#full-preview-overlay .fp-close kbd{display:none;}' +
    '}' +
    // Below 480px (phones) compress the bar further: smaller brand, nav,
    // zoom and Export/Close. Zoom stays on its own row (order:3 above).
    '@media (max-width:480px){' +
      '#full-preview-overlay .fp-bar{padding:6px 10px;gap:6px 8px;}' +
      '#full-preview-overlay .fp-brand{font-size:12px;gap:4px;}' +
      '#full-preview-overlay .fp-brand img{width:18px;height:18px;}' +
      '#full-preview-overlay .fp-nav button{padding:3px 8px;}' +
      '#full-preview-overlay .fp-pageno{font-size:11px;}' +
      '#full-preview-overlay .fp-zbtn{padding:3px 8px;font-size:14px;}' +
      '#full-preview-overlay .fp-zlabel{font-size:11px;min-width:40px;}' +
      '#full-preview-overlay .fp-export{padding:6px 10px;font-size:12px;gap:4px;}' +
      '#full-preview-overlay .fp-close{padding:4px 8px;font-size:12px;}' +
    '}';
  document.head.appendChild(st);

  _fullOverlay = document.createElement('div');
  _fullOverlay.id = 'full-preview-overlay';
  _fullOverlay.setAttribute('role', 'dialog');
  _fullOverlay.setAttribute('aria-modal', 'true');
  _fullOverlay.setAttribute('aria-label', 'Full resume preview');
  _fullOverlay.innerHTML =
    '<div class="fp-bar">' +
      '<div class="fp-left"><span class="fp-brand"><img src="logo-mark.png" width="22" height="22" alt="">Preview</span>' +
        '<span class="fp-nav" id="fp-nav"><button id="fp-prev" title="Previous page" aria-label="Previous page">‹</button>' +
        '<span class="fp-pageno" id="fp-pageno">1 page</span>' +
        '<button id="fp-next" title="Next page" aria-label="Next page">›</button></span>' +
        '<button class="fp-fit1" id="fp-fit1" title="Compress the resume to fit exactly one page"><span class="dot"></span>Fit to 1 page</button></div>' +
      '<div class="fp-zoom">' +
        '<button class="fp-zbtn" id="fz-out" title="Zoom out (−)" aria-label="Zoom out">−</button>' +
        '<span class="fp-zlabel" id="full-zoom-label" title="Reset to fit (press 0)">100%</span>' +
        '<button class="fp-zbtn" id="fz-in" title="Zoom in (+)" aria-label="Zoom in">+</button>' +
      '</div>' +
      '<div class="fp-fitgroup">' +
        '<button class="fp-fitbtn" id="fz-fitw" title="Fit page width (press 0)">Fit width</button>' +
        '<button class="fp-fitbtn" id="fz-fitpage" title="Fit a whole page (press 9)">Fit page</button>' +
      '</div>' +
      '<div class="fp-right">' +
        '<a class="fp-export" href="/export">Export PDF →</a>' +
        '<button class="fp-close" id="fz-close" aria-label="Close preview">Close <kbd>Esc</kbd></button>' +
      '</div>' +
    '</div>' +
    '<div class="fp-scroll" id="full-scroll"><div class="fp-sizer" id="full-sizer"><iframe id="full-frame" title="Full resume preview" scrolling="no"></iframe></div></div>';
  document.body.appendChild(_fullOverlay);

  const q = s => _fullOverlay.querySelector(s);
  q('#fz-out').onclick = () => setFullZoom(-0.15);
  q('#fz-in').onclick = () => setFullZoom(0.15);
  q('#fz-fitw').onclick = () => _fitFullPreview('width');
  q('#fz-fitpage').onclick = () => _fitFullPreview('page');
  q('#full-zoom-label').onclick = () => _fitFullPreview();
  q('#fz-close').onclick = closeFullPreview;
  q('#fp-prev').onclick = () => _fpGoto(-1);
  q('#fp-next').onclick = () => _fpGoto(1);
  q('#fp-fit1').onclick = _toggleFitOnePage;
  const scroll = q('#full-scroll');
  scroll.addEventListener('scroll', () => {
    if (scroll._navRaf) return;
    scroll._navRaf = requestAnimationFrame(() => { scroll._navRaf = 0; _fpUpdateNav(); });
  }, { passive: true });
  // Cmd/Ctrl + wheel over the gray canvas = zoom toward the cursor. (Wheeling over
  // the paper is handled by a forwarder inside the iframe, see _bindFullWheel.)
  scroll.addEventListener('wheel', (e) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    const r = scroll.getBoundingClientRect();
    setFullZoom(e.deltaY < 0 ? 0.12 : -0.12, { x: e.clientX - r.left, y: e.clientY - r.top });
  }, { passive: false });
  // Click the empty backdrop (never the page) to close.
  _fullOverlay.addEventListener('click', (e) => { if (e.target === _fullOverlay || e.target === scroll || e.target.id === 'full-sizer') closeFullPreview(); });
  if (window.ResizeObserver) new ResizeObserver(() => { if (_fullFit && _fullOverlay.style.display === 'flex') _fitFullPreview(); }).observe(scroll);
}

// A same-origin iframe swallows wheel events, so the outer scroller never moves
// when you wheel over the paper. Forward them: plain wheel scrolls the preview,
// Cmd/Ctrl + wheel zooms toward the cursor. Re-bound each render (doc.write()
// recreates the document), guarded so it attaches only once per doc.
function _bindFullWheel(doc) {
  if (!doc || doc._hfWheelBound) return;
  doc._hfWheelBound = true;
  doc.addEventListener('wheel', (e) => {
    const scroll = document.getElementById('full-scroll');
    const f = document.getElementById('full-frame');
    if (!scroll || !f) return;
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const fr = f.getBoundingClientRect(), sr = scroll.getBoundingClientRect();
      // Map the cursor (iframe-internal coords) onto the outer scroll viewport.
      const ax = fr.left + e.clientX * _fullZoom - sr.left;
      const ay = fr.top + e.clientY * _fullZoom - sr.top;
      setFullZoom(e.deltaY < 0 ? 0.12 : -0.12, { x: ax, y: ay });
    } else {
      e.preventDefault();
      scroll.scrollTop += e.deltaY;
      scroll.scrollLeft += e.deltaX;
    }
  }, { passive: false });
}

function _bindPreviewClicks(doc) {
  if (!doc || !doc.body) return;
  const SECTION_MAP = {
    'experience': 'experience', 'education': 'education', 'skills': 'skills',
    'projects': 'projects', 'certifications': 'certifications', 'awards': 'awards',
    'leadership': 'leadership', 'volunteer': 'volunteer', 'publications': 'publications',
    'summary': 'personal', 'profile': 'personal', 'objective': 'personal',
    'workexperience': 'experience', 'professionalexperience': 'experience',
  };
  // doc.write() recreates every element on each render, so we (re)tag + (re)bind
  // fresh elements every time, no listener accumulation, no stale classes.
  const titleCase = s => s.replace(/\s+/g, ' ').trim().toLowerCase().replace(/\b\w/g, c => c.toUpperCase());
  const setActive = (sec) => {
    if (doc._hfActive === sec) return;
    if (doc._hfActive) doc.querySelectorAll('.hf-sec-hover').forEach(x => x.classList.remove('hf-sec-hover'));
    doc._hfActive = sec;
    if (sec) doc.querySelectorAll('[data-hf-sec="' + sec + '"]').forEach(x => x.classList.add('hf-sec-hover'));
  };
  doc._hfActive = null;
  // Bind one element into a section group: click jumps to edit; hovering any
  // member lights the whole group (with a short leave-delay to avoid flicker
  // when the pointer crosses between entries of the same section).
  const bind = (el, sec, label, isHead) => {
    el.classList.add('hf-edit');
    el.setAttribute('data-hf-sec', sec);
    el.title = label;
    if (isHead) { el.classList.add('hf-sec-head'); el.setAttribute('data-hf-label', label); }
    // _mountResume fires its callback twice (fonts-ready + timeout fallback) on the
    // same elements, so guard against attaching duplicate listeners. Fresh elements
    // from doc.write() start without the flag, so re-renders still rebind correctly.
    if (el._hfBound) return;
    el._hfBound = true;
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      nextSection(sec);
      // If they clicked from the full-screen lightbox, close it so they land on the editor.
      if (_fullOverlay && _fullOverlay.style.display === 'flex') closeFullPreview();
    });
    el.addEventListener('mouseenter', () => { clearTimeout(doc._hfClearT); setActive(sec); });
    el.addEventListener('mouseleave', () => { doc._hfClearT = setTimeout(() => setActive(null), 40); });
  };
  // Each section = an <h2> heading + every sibling up to the next <h2>.
  doc.querySelectorAll('h2').forEach(h2 => {
    const key = h2.textContent.toLowerCase().replace(/[^a-z]/g, '');
    const section = SECTION_MAP[key] || Object.keys(SECTION_MAP).reduce((found, k) => found || (key.includes(k) ? SECTION_MAP[k] : null), null);
    if (!section) return;
    const label = 'Edit ' + titleCase(h2.textContent);
    bind(h2, section, label, true);
    let el = h2.nextElementSibling;
    while (el && el.tagName !== 'H2') {
      if (!el.classList.contains('hf-pagebreak') && !el.classList.contains('hf-sheet')) bind(el, section, label, false);
      el = el.nextElementSibling;
    }
  });
  // Header / name block edits contact info.
  const header = doc.querySelector('[class*="header"], [class*="name"]');
  if (header) bind(header, 'personal', 'Edit Contact Info', true);
  // Let the inline bullet-AI toolbar tag individual bullets for this render.
  if (window.inlineAI && typeof window.inlineAI.tag === 'function') window.inlineAI.tag(doc);
}

// ============ Helpers ============
function nextSection(s) {
  currentSection = s;
  document.querySelectorAll('.sidebar-item').forEach(i => i.classList.toggle('active', i.dataset.section === s));
  renderMain();
}
function addItem(key, b) {
  resume[key].push(b);
  save();
  renderMain();
  // Reveal the newly added row -- previously renderMain's scroll-reset ran
  // on every re-render and left the new entry below the fold. Deferred a
  // frame so the row exists in the DOM; focus its first input so a
  // keyboard user can start typing immediately, and scroll it into view
  // with a small top margin so the row's header isn't hugging the dock.
  requestAnimationFrame(function () {
    try {
      var rows = document.querySelectorAll('.drag-item[data-drag-key="' + key + '"]');
      var last = rows[rows.length - 1];
      if (!last) return;
      last.scrollIntoView({ block: 'center', behavior: 'smooth' });
      var firstInput = last.querySelector('input:not([type=hidden]):not([disabled]), textarea');
      if (firstInput) setTimeout(function () { firstInput.focus({ preventScroll: true }); }, 220);
    } catch (e) {}
  });
}
function removeItem(key, idx) {
  const removed = resume[key][idx];
  resume[key].splice(idx, 1); save(); renderMain();
  toast('Item removed', { type: 'info', duration: 6000, action: { label: 'Undo', onClick: () => {
    resume[key].splice(idx, 0, removed); save(); renderMain(); toast('Restored', { type: 'success' });
  } } });
}

// Coalesce rapid keystrokes into one preview re-render so typing stays smooth
// (each render re-writes the iframe + re-measures; doing it per keystroke flickers).
let _previewTimer = null;
function schedulePreview() {
  clearTimeout(_previewTimer);
  _previewTimer = setTimeout(renderPreview, 160);
}

// Grow a textarea to fit its content so long bullets aren't cramped in a tiny box.
function _autoGrow(el) {
  if (CSS.supports('field-sizing', 'content')) return;
  el.style.height = 'auto'; el.style.height = el.scrollHeight + 'px';
}
function _wireAutoGrow() {
  document.querySelectorAll('#main textarea').forEach(el => {
    if (!el._agBound) { el._agBound = true; el.style.overflowY = 'hidden'; el.addEventListener('input', () => _autoGrow(el)); }
    _autoGrow(el);
  });
}
function bindAutoSave() {
  document.querySelectorAll('[data-bind]').forEach(el => {
    el.addEventListener('input', () => {
      const path = el.dataset.bind.split('.');
      let obj = resume;
      for (let i=0;i<path.length-1;i++) obj = obj[path[i]];
      obj[path[path.length-1]] = el.value;
      save(); schedulePreview(); _refreshCompletion();
    });
  });
}

let _saveStatusTimer = null;
function _setSaveStatus(msg, color) {
  const el = document.getElementById('save-status');
  if (!el) return;
  el.textContent = msg;
  el.style.color = color || 'var(--muted)';
  el.classList.toggle('save-saving', msg === 'Saving…');
  clearTimeout(_saveStatusTimer);
  if (color) _saveStatusTimer = setTimeout(() => { el.textContent = ''; el.classList.remove('save-saving'); }, 4000);
}

let _cloudTimer = null;
function save() {
  resume.updatedAt = Date.now();
  localStorage.setItem('hf_resume', JSON.stringify(resume));
  try { localStorage.setItem('hf_resume_edit_ts', String(Date.now())); } catch (_) {}
  _syncActiveToList();
  _setSaveStatus('● Unsaved changes', 'var(--warning)');
  clearTimeout(_cloudTimer);
  _cloudTimer = setTimeout(_cloudSaveNow, 1400);
  if (IS_ANON) _refreshAnonBar();
  _scheduleAutoScore();
  // Keep the sidebar section checks in sync with the current resume so a
  // blank "Add Experience" row doesn't leave a stale green check in place
  // and filling a required field flips the dot to a check without reload.
  try { hydrate(); } catch (_) {}
}
async function _cloudSaveNow() {
  if (IS_ANON) { _setSaveStatus('Saved on this device · Sign up to save it forever', 'var(--muted)'); return; }
  _setSaveStatus('Saving…', 'var(--muted)');
  try {
    const r = await fetch(API + '/resume', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + TOKEN },
      body: JSON.stringify({ resume })
    });
    _setSaveStatus(r.ok ? '✓ All changes saved' : 'Saved on this device', r.ok ? 'var(--success)' : 'var(--muted)');
  } catch (_) {
    _setSaveStatus('Saved on this device', 'var(--muted)');
  }
}

async function saveResume(silent) {
  if (IS_ANON) { _promptSignup('save your resume and pick up on any device'); return; }
  resume.versions = resume.versions || [];
  // Snapshot excludes versions array to prevent recursive nesting
  resume.versions.unshift({ ts: Date.now(), label: 'Manual save', data: _resumeSnapshot(resume) });
  resume.versions = resume.versions.slice(0, 10);
  save();
  let cloudOk = false;
  if (!IS_ANON) {
    try {
      const r = await fetch(API + '/resume', {
        method:'POST',
        headers:{'Content-Type':'application/json','Authorization':'Bearer '+TOKEN},
        body: JSON.stringify({ resume })
      });
      cloudOk = r.ok;
    } catch (_) {}
  }
  _setSaveStatus('✓ Saved', 'var(--success)');
  track('version_save');
  // Open version history (button save) so users can restore versions. A keyboard
  // save (⌘S) stays quiet so it doesn't yank focus into a modal mid-edit.
  if (!silent) openModal('version');
  toast(cloudOk ? 'Saved to cloud' : 'Saved locally', { type: 'saved' });
}
// ⌘/Ctrl+S saves to the cloud without opening the version modal.
document.addEventListener('keydown', function (e) {
  if ((e.metaKey || e.ctrlKey) && (e.key === 's' || e.key === 'S')) {
    e.preventDefault();
    saveResume(true);
  }
});

function signOut() {
  ['hf_token','hf_email','hf_resume','hf_jobs','hf_jobs_ts','hf_profile','hf_ai_results','hf_welcome','hf_onboarded','hf_onboarding_answers','hf_first_action_done'].forEach(k => localStorage.removeItem(k));
  location.href = '/';
}

// ---- Account center dropdown ----
function toggleAcctMenu(e) {
  if (e) e.stopPropagation();
  const menu = document.getElementById('acct-menu');
  if (!menu) return;
  if (menu.hasAttribute('hidden')) {
    menu.removeAttribute('hidden');
    const t = document.getElementById('acct-trigger'); if (t) t.setAttribute('aria-expanded', 'true');
    document.getElementById('acct-center').classList.add('open');
  } else {
    closeAcctMenu();
  }
}
function closeAcctMenu() {
  const menu = document.getElementById('acct-menu');
  if (!menu || menu.hasAttribute('hidden')) return;
  menu.setAttribute('hidden', '');
  const t = document.getElementById('acct-trigger'); if (t) t.setAttribute('aria-expanded', 'false');
  const c = document.getElementById('acct-center'); if (c) c.classList.remove('open');
}
// Close on outside click or Escape.
document.addEventListener('click', function (e) {
  const c = document.getElementById('acct-center');
  if (c && !c.contains(e.target)) closeAcctMenu();
});
document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeAcctMenu(); });

// ============ Referral panel ============
async function openReferralPanel() {
  let bd = document.getElementById('referral-bd');
  if (bd) { bd.remove(); return; }
  track('referral_open');
  bd = document.createElement('div'); bd.id = 'referral-bd'; bd.className = 'modal-backdrop';
  bd.innerHTML = '<div class="modal referral-modal">' +
    '<button class="modal-close" onclick="document.getElementById(\'referral-bd\').remove()">&times;</button>' +
    '<div class="ref-icon"><svg viewBox="0 0 24 24" fill="none" stroke="var(--accent)" stroke-width="1.5" width="40" height="40"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><line x1="19" y1="8" x2="19" y2="14"/><line x1="22" y1="11" x2="16" y2="11"/></svg></div>' +
    '<h3 class="ref-title">Refer a Friend</h3>' +
    '<p class="ref-sub">Share your link and help a friend build a resume that gets interviews. Applio is <strong>100% free</strong> for both of you.</p>' +
    '<div class="ref-link-row" id="ref-link-row"><span class="ref-loading">Generating your link…</span></div>' +
    '<div class="ref-stats" id="ref-stats"></div>' +
    '<div class="ref-tp-nudge"><a href="https://www.trustpilot.com/evaluate/appliohq.com" target="_blank" rel="noopener" class="ref-tp-link">' +
      '<svg viewBox="0 0 24 24" fill="currentColor" width="14" height="14"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>' +
      ' Love Applio? Leave us a Trustpilot review' +
    '</a></div>' +
    '</div>';
  document.body.appendChild(bd);
  bd.addEventListener('click', function (e) { if (e.target === bd) bd.remove(); });
  try {
    const token = localStorage.getItem('hf_token');
    if (!token) throw new Error('Not signed in');
    const r = await fetch(API + '/referral/code', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token } });
    if (r.status === 401 || r.status === 403) throw new Error('Session expired');
    if (!r.ok) { const d = await r.json().catch(function() { return {}; }); throw new Error(d.error || 'Failed'); }
    const d = await r.json();
    const link = 'https://appliohq.com/?ref=' + d.code;
    const row = document.getElementById('ref-link-row');
    if (row) row.innerHTML = '<input class="ref-link-input" type="text" readonly value="' + link + '" onclick="this.select()">' +
      '<button class="ref-copy-btn" onclick="_copyRefLink(this)">Copy</button>';
    const sr = await fetch(API + '/referral/stats', { headers: { Authorization: 'Bearer ' + token } });
    if (sr.ok) {
      const sd = await sr.json();
      const stats = document.getElementById('ref-stats');
      if (stats && sd.count > 0) stats.innerHTML = '<span class="ref-stat-num">' + sd.count + '</span> friend' + (sd.count !== 1 ? 's' : '') + ' joined through your link';
      const badge = document.getElementById('acct-ref-count');
      if (badge && sd.count > 0) { badge.textContent = sd.count; badge.style.display = ''; }
    }
  } catch (e) {
    const row = document.getElementById('ref-link-row');
    if (row) {
      if (e.message === 'Not signed in') {
        row.innerHTML = '<span class="ref-error">Sign in to get your referral link.</span>';
      } else if (e.message === 'Token expired' || e.message === 'Session expired') {
        row.innerHTML = '<span class="ref-error">Your session expired. <a href="/login" style="color:var(--accent)">Sign in again</a> to get your link.</span>';
      } else if (e instanceof TypeError) {
        row.innerHTML = '<span class="ref-error">Could not connect. Check your internet and <button style="background:none;border:none;color:var(--accent);cursor:pointer;padding:0;font-size:inherit;" onclick="document.getElementById(\'referral-bd\').remove();openReferralPanel()">try again</button>.</span>';
      } else {
        row.innerHTML = '<span class="ref-error">Could not load referral link. <button style="background:none;border:none;color:var(--accent);cursor:pointer;padding:0;font-size:inherit;" onclick="document.getElementById(\'referral-bd\').remove();openReferralPanel()">Retry</button></span>';
      }
    }
  }
}
function _copyRefLink(btn) {
  const input = btn.previousElementSibling;
  navigator.clipboard.writeText(input.value).then(function () {
    btn.textContent = 'Copied!'; setTimeout(function () { btn.textContent = 'Copy'; }, 2000);
  });
}

// ============ AI calls ============
async function ai(endpoint, body) {
  // The auto-run "instant score" (ATS with auto:true) skips the signup prompt below,
  // and if the backend ever declines it, the caller fails silently.
  const isAutoScore = endpoint === 'ats' && body && body.auto === true;
  // Anonymous users can build freely, but AI features need a (free) account.
  if (IS_ANON && !isAutoScore) { _promptSignup('use AI features like tailoring, ATS scoring and analysis'); throw new Error('Sign up required'); }
  // Every AI feature is free and unlimited; only the server's abuse limits apply.
  // AI imports can take longer than ordinary requests, especially for multi-page
  // resumes, but they must not leave the editor behind an overlay forever.
  const controller = endpoint === 'parse' ? new AbortController() : null;
  const timeoutId = controller ? setTimeout(function () { controller.abort(); }, 60000) : null;
  let r;
  try {
    r = await fetch(API + '/ai/' + endpoint, {
      method:'POST',
      headers:{'Content-Type':'application/json','Authorization':'Bearer '+TOKEN},
      body: JSON.stringify(body),
      signal: controller ? controller.signal : undefined
    });
  } catch (e) {
    if (controller && controller.signal.aborted) throw new Error('Resume import timed out');
    throw e;
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
  // Session expired or revoked (tokens last 30 days, so returning users hit this).
  // Without this it falls through to the generic error and tells them "Something went
  // wrong, please try again", which can never succeed and leaves them retrying a dead
  // session. Send them to sign in and bring them back to the editor; their resume
  // lives in localStorage, so nothing they typed is lost.
  if (r.status === 401 || r.status === 403) {
    // handleSessionExpired (plan.js) clears the dead token, tells them, and routes to
    // sign-in with a return-to. The global guard there usually fires first; this call
    // is idempotent, so it just means we never fall through to "please try again".
    if (typeof handleSessionExpired === 'function') handleSessionExpired('editor');
    throw new Error('Session expired');
  }
  if (r.status === 402) {
    // Nothing is paywalled. Should an older backend still answer 402, show a neutral error.
    throw new Error('This AI feature is temporarily unavailable. Please try again in a moment.');
  }
  if (!r.ok) {
    const data = await r.json().catch(() => ({}));
    throw new Error(data.error || `Request failed (${r.status})`);
  }
  const data = await r.json();
  if (window.HFEngagement) HFEngagement.trackAI();
  // After a successful AI call, nudge the user for feedback on their 2nd or 3rd use
  // this session. Only once per session, only for real feature calls (not auto-score).
  if (!isAutoScore) _maybeAiFeedbackNudge();
  return data;
}

// Show a small non-blocking feedback invite after the user has gotten real value from AI.
// Fires once per session at the 2nd successful AI call. Skipped if the full feedback
// modal is already open, or if they've dismissed it before this session.
function _maybeAiFeedbackNudge() {
  try {
    if (sessionStorage.getItem('hf_ai_fb_shown')) return;
    const count = parseInt(sessionStorage.getItem('hf_ai_call_count') || '0', 10) + 1;
    sessionStorage.setItem('hf_ai_call_count', String(count));
    if (count !== 2) return;   // fire exactly on the 2nd successful AI use
    sessionStorage.setItem('hf_ai_fb_shown', '1');
  } catch { return; }

  // Don't stack on top of another modal
  if (document.getElementById('feedback-modal-bd') || document.getElementById('ai-suggest-bd')) {
    setTimeout(_showAiFeedbackNudge, 1800);
  } else {
    setTimeout(_showAiFeedbackNudge, 800);
  }
}

function _showAiFeedbackNudge() {
  if (document.getElementById('ai-fb-nudge') || document.getElementById('feedback-modal-bd')) return;
  const el = document.createElement('div');
  el.id = 'ai-fb-nudge';
  el.style.cssText = [
    'position:fixed', 'bottom:24px', 'left:50%', 'transform:translateX(-50%)',
    'z-index:8888', 'background:var(--bg-2)', 'border:1px solid var(--border)',
    'border-radius:12px', 'padding:14px 18px', 'display:flex', 'align-items:center',
    'gap:14px', 'box-shadow:0 8px 32px rgba(0,0,0,.35)',
    'animation:aiOverlayIn .22s ease both', 'max-width:420px', 'width:calc(100vw - 48px)',
  ].join(';');
  el.innerHTML = `
    ${ICON('sparkle','ico" style="font-size:20px;')}
    <div style="flex:1;min-width:0;">
      <div style="font-size:13px;font-weight:600;color:var(--text);margin-bottom:2px;">How's the AI working for you?</div>
      <div style="font-size:12px;color:var(--muted);">Takes 30 seconds. Helps us make it better.</div>
    </div>
    <button onclick="document.getElementById('ai-fb-nudge').remove(); if(typeof openFeedbackModal==='function') openFeedbackModal({context:'ai_nudge', rating:'up'})"
      style="background:var(--accent);color:#fff;border:none;border-radius:8px;padding:8px 14px;font-size:12px;font-weight:600;cursor:pointer;white-space:nowrap;">
      Give feedback
    </button>
    <button onclick="document.getElementById('ai-fb-nudge').remove()"
      aria-label="Dismiss"
      style="background:none;border:none;color:var(--muted);font-size:18px;cursor:pointer;padding:0 2px;line-height:1;flex-shrink:0;">×</button>`;
  document.body.appendChild(el);
  // Auto-dismiss after 12 seconds if ignored
  setTimeout(() => { const n = document.getElementById('ai-fb-nudge'); if (n) n.remove(); }, 12000);
}

// Streaming AI call, shows text building up in the loading overlay as tokens arrive.
// Returns the full accumulated text when the stream ends.
// `onChunk(accumulated)` is called after each chunk with the text so far (optional).
async function aiStream(endpoint, body, onChunk) {
  // Same auth gate as ai()
  const isAutoScore = endpoint === 'ats' && body && body.auto === true;
  if (IS_ANON && !isAutoScore) { _promptSignup('use AI features'); throw new Error('Sign up required'); }
  const r = await fetch(API + '/ai/stream/' + endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + TOKEN },
    body: JSON.stringify(body),
  });
  if (r.status === 401 || r.status === 403) {
    if (typeof handleSessionExpired === 'function') handleSessionExpired('editor');
    throw new Error('Session expired');
  }
  if (r.status === 402) {
    // Nothing is paywalled. Should an older backend still answer 402, show a neutral error.
    throw new Error('This AI feature is temporarily unavailable. Please try again in a moment.');
  }
  if (!r.ok || !r.body) {
    const d = await r.json().catch(() => ({}));
    throw new Error(d.error || `Request failed (${r.status})`);
  }

  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let buf = '', accumulated = '';

  // Once first tokens arrive, switch the loading overlay to show live text
  let overlaySwapped = false;
  const _swapOverlay = () => {
    if (overlaySwapped) return;
    overlaySwapped = true;
    const overlay = document.getElementById('ai-loading-overlay');
    if (!overlay) return;
    // Replace the dot-loader with a streaming text box
    overlay.innerHTML = `
      <style>
        @keyframes aiStreamIn { from { opacity:0 } to { opacity:1 } }
        @keyframes aiCursorBlink { 0%,100% { opacity:1 } 50% { opacity:0 } }
      </style>
      <div id="ai-stream-box" style="
        background:rgba(20,25,56,.95);border:1px solid #2a2f55;border-radius:12px;
        padding:20px 24px;max-width:560px;width:90%;max-height:60vh;overflow-y:auto;
        animation:aiStreamIn .2s ease both;position:relative;
      ">
        <div style="font-size:11px;font-weight:600;letter-spacing:.08em;color:#9aa3c7;text-transform:uppercase;margin-bottom:12px;display:flex;align-items:center;gap:6px;">
          <span style="width:6px;height:6px;border-radius:50%;background:#6d4dfc;display:inline-block;"></span>
          AI is writing...
        </div>
        <div id="ai-stream-text" style="font-size:14px;line-height:1.7;color:#e6e9f5;white-space:pre-wrap;word-break:break-word;"></div>
        <span id="ai-stream-cursor" style="display:inline-block;width:2px;height:1em;background:#6d4dfc;vertical-align:text-bottom;margin-left:2px;animation:aiCursorBlink .8s step-start infinite;"></span>
      </div>`;
  };

  // eslint-disable-next-line no-constant-condition
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop(); // keep incomplete line
    for (const line of lines) {
      if (!line.startsWith('data: ')) continue;
      const raw = line.slice(6).trim();
      if (raw === '[DONE]') break;
      let chunk;
      try { chunk = JSON.parse(raw); } catch { continue; }
      if (chunk && chunk.error) throw new Error(chunk.error);
      if (typeof chunk === 'string') {
        accumulated += chunk;
        _swapOverlay();
        const textEl = document.getElementById('ai-stream-text');
        if (textEl) textEl.textContent = accumulated;
        if (onChunk) onChunk(accumulated);
      }
    }
  }
  _maybeAiFeedbackNudge();
  return accumulated;
}

// ============ AI output: pretty formatting + apply ============
// Render freeform AI text into clean recommendation cards: bullet lines become
// a checklist, ALL-CAPS / colon-terminated lines become subheadings, the rest
// become readable paragraphs.
// Safety net: AI output should address the user as "you", never by name or in the
// third person ("Jane's resume…", "The candidate…"). This scrubs any slips client-side
// so the rule holds regardless of backend deploy state. Applied to every AI render path.
function _deName(text) {
  if (text == null) return text;
  let s = String(text);
  // Third-person "candidate" phrasings → second person.
  s = s.replace(/\bthe candidate['’]s\b/gi, 'your').replace(/\bthe candidate\b/gi, 'you');
  const full = ((typeof resume !== 'undefined' && resume && resume.personal && resume.personal.fullName) || '').trim();
  if (full) {
    const parts = full.split(/\s+/).filter(Boolean);
    // Longest first so "Jane Doe's" is handled before "Jane's".
    const names = Array.from(new Set([full, parts[0]].filter(Boolean))).sort((a, b) => b.length - a.length);
    names.forEach(n => {
      const e = n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      s = s.replace(new RegExp('\\b' + e + "['’]s\\b", 'g'), 'your'); // possessive → your
      s = s.replace(new RegExp('\\b' + e + '\\b', 'g'), 'you');        // standalone → you
    });
  }
  // Re-capitalize "you/your" when it starts a sentence or a bullet.
  s = s.replace(/(^|[.!?]\s+|[•✓✗→]\s*)(your|you)\b/g, (_, p, w) => p + w.charAt(0).toUpperCase() + w.slice(1));
  // Fix the most common subject-verb breaks introduced by name→"you" swaps.
  s = s.replace(/\byou has\b/gi, m => m[0] === 'Y' ? 'You have' : 'you have')
       .replace(/\byou is\b/gi, m => m[0] === 'Y' ? 'You are' : 'you are')
       .replace(/\byou was\b/gi, m => m[0] === 'Y' ? 'You were' : 'you were')
       .replace(/\byou does\b/gi, m => m[0] === 'Y' ? 'You do' : 'you do');
  return s;
}

function _renderAiBody(text) {
  text = _deName(text);
  text = String(text || '').replace(/\s*\u2014\s*/g, ', '); // no em dashes in shown output
  const lines = String(text || '').split('\n').map(l => l.trim()).filter(Boolean);
  if (!lines.length) return '<p class="ai-para" style="color:var(--muted);">No suggestions returned.</p>';
  const bulletRe = /^([•\-\*\u2013]|\d+[.)])\s+(.*)$/;
  let html = '', inList = false;
  const closeList = () => { if (inList) { html += '</ul>'; inList = false; } };
  lines.forEach(line => {
    const m = line.match(bulletRe);
    if (m) {
      if (!inList) { html += '<ul class="ai-rec-list">'; inList = true; }
      html += `<li class="ai-rec"><span class="ai-rec-ico">${ICON('check','ico ico-sm')}</span><span>${esc(m[2])}</span></li>`;
    } else if (/^[A-Z][A-Za-z0-9 &/()-]{2,42}:?$/.test(line) && line.length <= 44) {
      closeList();
      html += `<h4 class="ai-subhead">${esc(line.replace(/:$/, ''))}</h4>`;
    } else {
      closeList();
      html += `<p class="ai-para">${esc(line)}</p>`;
    }
  });
  closeList();
  return html;
}

function _titleCase(s) { return String(s || '').replace(/\b\w/g, c => c.toUpperCase()); }

// Turn raw backend/model errors into a calm, human message.
function _aiErrMsg(e) {
  const m = (e && e.message) || '';
  // Log the RAW backend reason so it's diagnosable from the browser console
  // (the toast shows a friendly message; this shows the real cause).
  try { console.warn('[Applio AI] request failed:', m); } catch (_) {}
  if (/too many|faster than|429/i.test(m)) {
    return 'Too many AI requests at once. Wait a few seconds and try again.';
  }
  if (/usage limit|limit reached|quota|neuron/i.test(m)) {
    return 'The AI service is at capacity right now. Please try again in a little while.';
  }
  if (/resume import timed out/i.test(m)) {
    return 'This resume is taking too long to import. Try again, or paste the most recent pages first.';
  }
  if (/empty response|model error|502|503|timeout|timed out|network|failed to fetch|overload/i.test(m)) {
    return 'The AI is busy right now, give it a few seconds and try again.';
  }
  // Never surface raw model/binding/internal text to the user.
  return 'Something went wrong generating that. Please try again.';
}

// Polished AI suggestion modal with an optional Apply button.
let _aiSuggestState = null;
// Render the ORIGINAL text (the "before") as plain, muted lines for the diff view.
function _renderPlainLines(text) {
  const lines = String(text || '').split('\n').map(l => l.trim()).filter(Boolean);
  if (!lines.length) return '<p class="ai-ba-empty">You hadn\'t written anything here yet.</p>';
  return lines.map(l => {
    const m = l.match(/^([•\-\*\u2013]|\d+[.)])\s+(.*)$/);
    return `<p>${esc(m ? m[2] : l)}</p>`;
  }).join('');
}
// ---- Word-level diff so users see EXACTLY what AI changed ----------------------
// Splits into bullet lines, pairs each improved line with its closest original, and
// renders an inline word diff: removed words struck through (red), added words
// highlighted (green), unchanged words plain. Replaces the old side-by-side that made
// it hard to tell what actually changed.
function _diffBullets(text) {
  return String(text || '').split('\n').map(l => l.trim()).filter(Boolean)
    .map(l => { const m = l.match(/^([•\-\*, ]|\d+[.)])\s+(.*)$/); return (m ? m[2] : l).trim(); })
    .filter(Boolean);
}
function _wnorm(w) { return String(w).toLowerCase().replace(/[^a-z0-9%$]/g, ''); }
function _overlap(a, b) {
  const A = new Set(a.map(_wnorm).filter(Boolean)), B = b.map(_wnorm).filter(Boolean);
  if (!A.size || !B.length) return 0;
  let hit = 0; for (const w of B) if (A.has(w)) hit++;
  return hit / Math.max(A.size, B.length);
}
function _tokenDiff(a, b) {
  const n = a.length, m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
    dp[i][j] = _wnorm(a[i]) === _wnorm(b[j]) ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out = []; let i = 0, j = 0;
  while (i < n && j < m) {
    if (_wnorm(a[i]) === _wnorm(b[j])) { out.push({ t: 'same', w: b[j] }); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { out.push({ t: 'del', w: a[i] }); i++; }
    else { out.push({ t: 'ins', w: b[j] }); j++; }
  }
  while (i < n) out.push({ t: 'del', w: a[i++] });
  while (j < m) out.push({ t: 'ins', w: b[j++] });
  return out;
}
function _renderDiffLine(tokens) {
  return tokens.map(tk => {
    const w = esc(tk.w);
    if (tk.t === 'del') return `<del class="ai-df-del">${w}</del>`;
    if (tk.t === 'ins') return `<ins class="ai-df-ins">${w}</ins>`;
    return w;
  }).join(' ');
}
// Plain-English "what changed and why" summary, computed from the diff. This is the
// transparency Teal/Rezi lead with: never edit silently, always tell the user exactly
// what the AI did. Returns an array of short chip strings.
const _BUZZWORDS = /^(results-driven|dynamic|passionate|team\s?player|detail-oriented|hard-working|go-getter|synergy|self-starter|proactive|motivated|responsible)$/i;
const _METRIC_TOK = /\d|%|\$/;
function _changeSummary(original, improved) {
  const oAll = _diffBullets(original).join(' ').split(/\s+/).filter(Boolean);
  const iAll = _diffBullets(improved).join(' ').split(/\s+/).filter(Boolean);
  if (!oAll.length) return ['Wrote ' + _diffBullets(improved).length + ' new bullet' + (_diffBullets(improved).length === 1 ? '' : 's')];
  const toks = _tokenDiff(oAll, iAll);
  const added = toks.filter(t => t.t === 'ins');
  const removed = toks.filter(t => t.t === 'del');
  const metricsAdded = added.filter(t => _METRIC_TOK.test(t.w)).length;
  const buzzRemoved = removed.filter(t => _BUZZWORDS.test(String(t.w).replace(/[^a-z\s-]/gi, ''))).length;
  // Bullets that changed: improved bullets whose best-match original wasn't identical.
  const oB = _diffBullets(original), iB = _diffBullets(improved);
  let changed = 0;
  iB.forEach(l => { if (!oB.some(o => _wnorm(o.replace(/\s+/g, '')) === _wnorm(l.replace(/\s+/g, '')))) changed++; });
  const chips = [];
  if (changed) chips.push((changed === iB.length ? 'Rewrote' : 'Sharpened') + ' ' + changed + ' bullet' + (changed === 1 ? '' : 's'));
  if (metricsAdded) chips.push('Added ' + metricsAdded + ' metric' + (metricsAdded === 1 ? '' : 's'));
  if (added.length) chips.push('+' + added.length + ' word' + (added.length === 1 ? '' : 's'));
  if (removed.length) chips.push('-' + removed.length + ' cut');
  if (buzzRemoved) chips.push('Removed ' + buzzRemoved + ' buzzword' + (buzzRemoved === 1 ? '' : 's'));
  return chips.length ? chips : ['Polished the wording'];
}

// Total number of words the AI actually added or removed (normalized, so pure
// punctuation/case tweaks count as zero). Used to tell a real rewrite apart from
// a no-op where the model returned the text essentially unchanged.
function _diffMagnitude(original, improved) {
  const oAll = _diffBullets(original).join(' ').split(/\s+/).filter(Boolean);
  const iAll = _diffBullets(improved).join(' ').split(/\s+/).filter(Boolean);
  if (!oAll.length && !iAll.length) return 0;
  const toks = _tokenDiff(oAll, iAll);
  return toks.filter(t => t.t === 'ins' || t.t === 'del').length;
}

function _renderImproveDiff(original, improved) {
  const orig = _diffBullets(original), imp = _diffBullets(improved);
  if (!orig.length) return `<div class="ai-df"><div class="ai-df-line"><ins class="ai-df-ins">${esc(imp.join(' '))}</ins></div></div>`;
  const usedOrig = new Set();
  const rows = [];
  imp.forEach(iLine => {
    const iw = iLine.split(/\s+/);
    let best = -1, bestScore = 0;
    orig.forEach((oLine, oi) => {
      if (usedOrig.has(oi)) return;
      const s = _overlap(oLine.split(/\s+/), iw);
      if (s > bestScore) { bestScore = s; best = oi; }
    });
    if (best >= 0 && bestScore >= 0.2) {
      usedOrig.add(best);
      rows.push(`<div class="ai-df-line">${_renderDiffLine(_tokenDiff(orig[best].split(/\s+/), iw))}</div>`);
    } else {
      rows.push(`<div class="ai-df-line"><ins class="ai-df-ins">${esc(iLine)}</ins></div>`);
    }
  });
  orig.forEach((oLine, oi) => { if (!usedOrig.has(oi)) rows.push(`<div class="ai-df-line"><del class="ai-df-del">${esc(oLine)}</del></div>`); });
  return `<div class="ai-df">${rows.join('')}</div>`;
}

function showAiSuggestion({ title, text, original, apply, hint }) {
  closeAiSuggest();
  const bd = document.createElement('div');
  bd.id = 'ai-suggest-bd';
  bd.className = 'app-dialog-bd';
  document.body.appendChild(bd);
  _aiSuggestState = { text, apply };
  const hasBefore = original != null && String(original).trim().length > 0;
  const noChange = hasBefore && _diffMagnitude(original, text) === 0;

  const _arrowDown = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14"/><path d="M18 13l-6 6"/><path d="M6 13l6 6"/></svg>';
  const _closeIcon = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6L6 18"/><path d="M6 6l12 12"/></svg>';

  const chips = hasBefore && !noChange ? _changeSummary(original, text) : [];
  const chipsHtml = chips.map(c => {
    var cls = 'ai-df-chip';
    if (c.startsWith('+')) cls += ' ai-chip-add';
    else if (c.startsWith('-')) cls += ' ai-chip-cut';
    return `<span class="${cls}">${esc(c)}</span>`;
  }).join('');

  const bodyInner = noChange ? `
        <div class="ai-nochange">
          <div class="ai-nochange-ico">${ICON('check')}</div>
          <div class="ai-nochange-title">Already looking strong</div>
          <div class="ai-nochange-sub">These lines already follow resume best practices -- distinct action verbs, tight phrasing, and real metrics -- so the AI kept them as they are.</div>
        </div>` : hasBefore ? `
        <div class="ai-ba-block ai-ba-before">
          <span class="ai-ba-label">Before</span>
          <div class="ai-ba-text"><p>${esc(original)}</p></div>
        </div>
        <div class="ai-ba-arrow">${_arrowDown}</div>
        <div class="ai-ba-block ai-ba-after" id="ai-ba-after">
          <span class="ai-ba-label">After</span>
          <div class="ai-body">${_renderAiBody(text)}</div>
        </div>
        <div id="ai-df-diff" style="display:none;">${_renderImproveDiff(original, text)}</div>
        ${chipsHtml ? `<div class="ai-df-summary" style="margin-top:16px;">${chipsHtml}</div>` : ''}
        ` : `<div class="ai-body">${_renderAiBody(text)}</div>`;

  bd.innerHTML = `
    <div class="app-dialog ai-suggest">
      <div class="ai-suggest-head">
        <h3>${esc(title || 'AI suggestion')}</h3>
        <button class="modal-close" onclick="closeAiSuggest()" aria-label="Close">${_closeIcon}</button>
      </div>
      <div class="ai-suggest-body">${bodyInner}</div>
      ${hint ? `<p class="ai-suggest-hint">${esc(hint)}</p>` : ''}
      <div class="ai-suggest-actions">
        ${hasBefore && !noChange ? `<button class="ai-suggest-toggle" onclick="_aiToggleDiff(this)">Show changes</button>` : '<span></span>'}
        <div class="ai-suggest-actions-right">
          <button class="btn btn-ghost" onclick="closeAiSuggest()">${(apply && !noChange) ? 'Keep original' : (noChange ? 'Got it' : 'Close')}</button>
          ${noChange ? '' : `<button class="btn btn-secondary" onclick="_copyAiSuggestion()">Copy</button>`}
          ${apply && !noChange ? `<button class="btn btn-primary" onclick="_applyAiSuggestion()">${ICON('check','ico ico-sm')} <span>Use improved</span></button>` : ''}
        </div>
      </div>
    </div>`;
  bd.addEventListener('click', e => { if (e.target === bd) closeAiSuggest(); });
  document.addEventListener('keydown', _aiSuggestKey);
  // Origin-aware animation: scale from the last-clicked button position
  const dialog = bd.querySelector('.app-dialog');
  if (dialog && window._lastAiClickY) {
    const rect = dialog.getBoundingClientRect();
    const originY = Math.max(0, Math.min(100, ((window._lastAiClickY - rect.top) / (rect.height || 1)) * 100));
    dialog.style.transformOrigin = '50% ' + originY + '%';
  }
  requestAnimationFrame(() => {
    bd.classList.add('app-dialog-bd-in');
    if (dialog) {
      const focusable = dialog.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const trap = (e) => {
        if (e.key !== 'Tab') return;
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      };
      dialog.addEventListener('keydown', trap);
      bd._focusTrap = trap;
      bd._focusDialog = dialog;
      first?.focus();
    }
  });
}
function _aiToggleDiff(btn) {
  const diff = document.getElementById('ai-df-diff'), after = document.getElementById('ai-ba-after');
  if (!diff || !after) return;
  const showDiff = diff.style.display === 'none';
  diff.style.display = showDiff ? '' : 'none';
  after.style.display = showDiff ? 'none' : '';
  btn.textContent = showDiff ? 'Show clean version' : 'Show changes';
}
function _aiSuggestKey(e) { if (e.key === 'Escape') closeAiSuggest(); }
function closeAiSuggest() {
  const bd = document.getElementById('ai-suggest-bd');
  if (!bd) return;
  document.removeEventListener('keydown', _aiSuggestKey);
  if (bd._focusTrap && bd._focusDialog) bd._focusDialog.removeEventListener('keydown', bd._focusTrap);
  bd.classList.remove('app-dialog-bd-in');
  setTimeout(() => bd.remove(), 180);
}
function _copyAiSuggestion() {
  if (!_aiSuggestState) return;
  navigator.clipboard.writeText(_aiSuggestState.text)
    .then(() => toast('Copied to clipboard', { type: 'copied' }))
    .catch(() => toast('Copy failed', { type: 'error' }));
}
function _applyAiSuggestion() {
  if (!_aiSuggestState || !_aiSuggestState.apply) return;
  _aiSuggestState.apply(_aiSuggestState.text);
  closeAiSuggest();
  save(); renderMain();
  toast('Changes applied ✓', { type: 'success' });
}

// Improve one specific entry. `idx` targets the exact card the button lives on, so
// every entry (not just the first) can be improved independently.
async function aiImprove(target, idx = 0) {
  if (event) window._lastAiClickY = event.clientY;
  // Optimistic shimmer on the card being improved
  const _shimCard = document.querySelector(`.drag-item[data-drag-key="${target}"][data-drag-idx="${idx}"] .item-card`);
  if (_shimCard) _shimCard.classList.add('ai-shimmer');
  aiLoading('Improving your ' + (target === 'summary' ? 'summary' : target) + '…');
  try {
    // Send the exact text being improved plus role/company context so the AI writes
    // bullets relevant to the real position instead of generic filler.
    let text, context = {}, applyField = null, applyIdx = idx;
    if (target === 'summary') {
      text = resume.personal.summary || '';
      const top = (resume.experience || [])[0] || {};
      context = { role: top.title || '', company: top.company || '', section: 'summary' };
    } else {
      const item = (resume[target] || [])[idx] || {};
      applyField = ('description' in item) ? 'description'
                  : ('abstract' in item) ? 'abstract'
                  : Object.keys(item).find(k => typeof item[k] === 'string' && (item[k] || '').length > 20);
      text = applyField ? (item[applyField] || '') : '';
      context = {
        role: item.title || item.role || item.name || '',
        company: item.company || item.org || item.issuer || item.venue || '',
        section: target
      };
    }
    if (!String(text).trim()) { aiLoadingDone(); return toast('Add a few details to this entry first, then AI can improve it.', { type: 'warn' }); }
    const suggestion = (await aiStream('improve', { target, text, context })) || '';
    if (!suggestion.trim()) throw new Error('AI returned an empty response. Please try again.');
    let apply = null;
    if (target === 'summary') {
      apply = (t) => { resume.personal.summary = t; };
    } else if (applyField && Array.isArray(resume[target]) && resume[target][applyIdx]) {
      apply = (t) => { resume[target][applyIdx][applyField] = t; };
    }
    const entryLabel = target === 'summary' ? 'summary'
      : ((resume[target] || [])[idx] && (resume[target][idx].title || resume[target][idx].role || resume[target][idx].name)) || _titleCase(target);
    showAiSuggestion({ title: 'Improved: ' + entryLabel, text: suggestion, original: text, apply });
  } catch(e) { toast(_aiErrMsg(e), { type: 'error' }); }
  finally { aiLoadingDone(); if (_shimCard) _shimCard.classList.remove('ai-shimmer'); }
}

// Map a rendered bullet index (Nth non-empty line) back to its raw line in the
// description, so we edit exactly the clicked bullet and nothing else.
function _bulletRawIndex(desc, bulletIdx) {
  const rawLines = String(desc || '').split('\n');
  let count = -1;
  for (let i = 0; i < rawLines.length; i++) {
    const stripped = rawLines[i].replace(/^\s*[•\-*–▪◦·]\s*/, '').trim();
    if (stripped) { count++; if (count === bulletIdx) return i; }
  }
  return -1;
}

// Inline per-bullet AI: improve/quantify/shorten/rewrite a SINGLE bullet, then
// write just that line back. Reuses the proven aiStream + suggestion flow.
async function aiImproveBullet(section, entryIdx, bulletIdx, mode) {
  if (event) window._lastAiClickY = event.clientY;
  const item = (resume[section] || [])[entryIdx];
  if (!item) return;
  const field = ('description' in item) ? 'description' : ('abstract' in item) ? 'abstract' : null;
  if (!field) return;
  const desc = item[field] || '';
  const rawIdx = _bulletRawIndex(desc, bulletIdx);
  if (rawIdx < 0) return;
  const rawLines = desc.split('\n');
  const marker = (rawLines[rawIdx].match(/^\s*[•\-*–▪◦·]\s*/) || [''])[0];
  const bulletText = rawLines[rawIdx].slice(marker.length).trim();
  if (!bulletText) return toast('Add some text to this bullet first.', { type: 'warn' });
  const INSTR = {
    improve: 'Make this one bullet stronger and more specific. Return a single bullet line.',
    quantify: 'Use a metric only if this original bullet explicitly states one. Otherwise, keep the improvement qualitative. Return a single bullet line.',
    shorten: 'Make this one bullet more concise without losing impact. Return a single bullet line.',
    rewrite: 'Rewrite this one bullet more impactfully with a strong action verb. Return a single bullet line.'
  };
  aiLoading('Improving this bullet…');
  try {
    const context = {
      role: item.title || item.role || item.name || '',
      company: item.company || item.org || item.issuer || item.venue || '',
      section, mode, instruction: INSTR[mode] || INSTR.improve
    };
    const suggestion = (await aiStream('improve', { target: section, text: bulletText, context })) || '';
    if (!suggestion.trim()) throw new Error('AI returned an empty response. Please try again.');
    // Collapse to a single bullet line.
    const newText = (suggestion.split('\n')
      .map(s => s.replace(/^\s*[•\-*–▪◦·]\s*/, '').trim())
      .filter(Boolean)[0]) || suggestion.trim();
    const apply = (t) => {
      const lines = (resume[section][entryIdx][field] || '').split('\n');
      lines[rawIdx] = marker + t;
      resume[section][entryIdx][field] = lines.join('\n');
      save(); renderMain();
    };
    showAiSuggestion({ title: 'Improved bullet', text: newText, original: bulletText, apply });
  } catch (e) { toast(_aiErrMsg(e), { type: 'error' }); }
  finally { aiLoadingDone(); }
}
window.aiImproveBullet = aiImproveBullet;

async function aiSuggestSkills() {
  aiLoading('Generating skills from your experience…');
  try {
    const r = await ai('skills', { experience: resume.experience });
    const items = (r.skills||'').split(',').map(s=>s.trim()).filter(Boolean);
    if (items.length) {
      resume.skills.categories = [{ name:'All', items: Array.from(new Set([...(resume.skills.categories.flatMap(c=>c.items)||[]),...items]))}];
      save(); renderMain();
      toast(`Added ${items.length} skills`, { type: 'success' });
    } else {
      toast('No skills suggested', { type: 'warn' });
    }
  } catch(e) { toast(_aiErrMsg(e), { type: 'error' }); }
  finally { aiLoadingDone(); }
}

// ---- ATS before/after for the Tailor flow (client-side, via js/ats-engine.js) ----
// Flatten a resume object to the plain text the ATS engine scores.
function _resumeToText(r) {
  if (!r || typeof r !== 'object') return '';
  const p = r.personal || {}, out = [];
  out.push([p.fullName, p.email, p.phone, p.location, p.linkedin, p.github, p.website].filter(Boolean).join(' '));
  if (p.summary) out.push('Summary\n' + p.summary);
  if ((r.experience || []).length) { out.push('Experience'); r.experience.forEach(e => { out.push([e.title, e.company, e.location].filter(Boolean).join(' ')); if (e.description) out.push(e.description); }); }
  if ((r.projects || []).length) { out.push('Projects'); r.projects.forEach(e => { out.push([e.name, e.tech].filter(Boolean).join(' ')); if (e.description) out.push(e.description); }); }
  if ((r.education || []).length) { out.push('Education'); r.education.forEach(e => out.push([e.degree, e.field, e.school, e.description].filter(Boolean).join(' '))); }
  const cats = (r.skills && r.skills.categories) || [];
  if (cats.length) { out.push('Skills'); cats.forEach(c => { if ((c.items || []).length) out.push((c.label ? c.label + ': ' : '') + c.items.join(', ')); }); }
  return out.filter(Boolean).join('\n');
}
// Fuzzy-apply the tailored bullet rewrites to a CLONE (for the projected score only;
// matches each rewrite's `before` to an existing experience line by word overlap).
function _applyTailorBulletsClone(r, suggestions) {
  if (!r || !Array.isArray(r.experience) || !Array.isArray(suggestions)) return;
  const nrm = s => String(s == null ? '' : s).toLowerCase().replace(/^\s*[•\-*•▪›→◦●·]\s*/, '').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  const toks = s => nrm(s).split(' ').filter(w => w.length > 2);
  const jac = (a, b) => { const ta = toks(a), tb = toks(b); if (!ta.length || !tb.length) return 0; const sa = {}; ta.forEach(w => sa[w] = 1); let inter = 0, sb = {}; tb.forEach(w => { if (!sb[w]) { sb[w] = 1; if (sa[w]) inter++; } }); const uni = Object.keys(sa).length + Object.keys(sb).length - inter; return uni ? inter / uni : 0; };
  const used = {};
  suggestions.forEach(sug => {
    if (!sug || !sug.after) return;
    const probe = (sug.before && sug.before.trim()) ? sug.before : sug.after;
    let best = null, bestScore = 0;
    r.experience.forEach((exp, ei) => String(exp.description || '').split('\n').forEach((line, li) => {
      const key = ei + ':' + li; if (used[key] || !line.trim()) return;
      const sc = jac(probe, line); if (sc > bestScore) { bestScore = sc; best = { ei, li, key }; }
    }));
    if (best && bestScore >= 0.45) {
      const exp = r.experience[best.ei], lines = String(exp.description || '').split('\n');
      const marker = (lines[best.li].match(/^\s*[•\-*•▪›→◦●·]\s*/) || [''])[0];
      lines[best.li] = marker + sug.after; exp.description = lines.join('\n'); used[best.key] = true;
    }
  });
}
// before -> projected-after ATS score for the tailoring just produced.
function _tailorAtsImprovement(beforeResume, r, jd) {
  if (!window.AtsEngine || !jd || String(jd).trim().length < 20) return null;
  try {
    const after = structuredClone(beforeResume);
    if (r && r.summary && r.summary.trim()) { after.personal = after.personal || {}; after.personal.summary = r.summary.trim(); }
    _applyTailorBulletsClone(after, (r && r.bulletSuggestions) || []);
    const b = AtsEngine.score(_resumeToText(beforeResume), jd).score;
    const a = AtsEngine.score(_resumeToText(after), jd).score;
    if (typeof b !== 'number' || typeof a !== 'number') return null;
    return { before: b, after: Math.max(a, b) };
  } catch (e) { return null; }
}

async function aiTailor() {
  const jd = (resume.tailor.jobDescription || '').trim();
  if (jd.length < 30) {
    toast('Paste a job description first, so we have a role to tailor to.', { type: 'warn' });
    const ta = document.querySelector('[data-bind="tailor.jobDescription"]'); if (ta) ta.focus();
    return;
  }
  // Snapshot the resume BEFORE tailoring so we can show the ATS score lift afterward.
  const _beforeSnap = structuredClone(resume);
  const _host = document.getElementById('tailor-result');
  if (_host) _host.innerHTML = _aiToolLoading('Tailoring your resume to the job description…');
  try {
    const r = await ai('tailor', { jobDescription: resume.tailor.jobDescription, resume });
    // Prefer the structured result (keyword chips + before→after bullet diffs).
    resume.tailor.result = (r && (r.bulletSuggestions || r.matchedKeywords || r.emphasize)) ? r : null;
    // Before -> projected-after ATS match, shown at the top of the result.
    resume.tailor.ats = resume.tailor.result ? _tailorAtsImprovement(_beforeSnap, r, jd) : null;
    resume.tailor.tailoredSummary = r.text || '';   // legacy fallback text
    const summaryChanged = r.summary && r.summary !== resume.personal.summary;
    if (summaryChanged) {
      // Tailoring rewrites the summary in place. Snapshot the current resume first so
      // the user's original summary is always recoverable from version history.
      if ((resume.personal.summary || '').trim()) {
        resume.versions = resume.versions || [];
        resume.versions.unshift({ ts: Date.now(), label: 'Before AI tailor', data: _resumeSnapshot(resume) });
        if (resume.versions.length > 25) resume.versions.length = 25;
      }
      resume.personal.summary = r.summary;
    }
    save(); renderMain();
    toast(summaryChanged ? 'Resume tailored, summary updated (restore the original in version history if needed)' : 'Resume tailored', { type: 'success', duration: summaryChanged ? 5000 : 3000 });
  } catch(e) { renderMain(); toast(_aiErrMsg(e), { type: 'error' }); }
}

// Best-effort title/company from the pasted job description (first line + an
// "at <Company>" / "Company:" pattern). The user confirms/edits before saving.
function _guessJob(jd) {
  const lines = (jd || '').split('\n').map(s => s.trim()).filter(Boolean);
  let title = lines[0] || '';
  if (title.length > 70) title = title.slice(0, 70);
  let company = '';
  const m = (jd || '').match(/(?:\bat|@|company:)\s+([A-Z][\w&.'-]+(?:\s+[A-Z][\w&.'-]+){0,2})/);
  if (m) company = m[1].trim();
  return { title, company };
}
// Save the tailored-to job into the Job Tracker (shared hf_jobs localStorage),
// matching the tracker's record shape so follow-up reminders etc. just work.
function saveTailorToTracker() {
  const jd = (resume.tailor.jobDescription || '').trim();
  if (jd.length < 30) { toast('Add a job description first', { type: 'warn' }); return; }
  const g = _guessJob(jd);
  _trackerDialog(g.title, g.company, jd);
}
function _trackerDialog(title, company, jd) {
  const old = document.getElementById('trk-dialog-bd'); if (old) old.remove();
  const bd = document.createElement('div');
  bd.id = 'trk-dialog-bd';
  bd.style.cssText = 'position:fixed;inset:0;z-index:1000;background:rgba(8,10,25,.6);display:flex;align-items:center;justify-content:center;padding:20px;';
  const f = 'width:100%;box-sizing:border-box;padding:9px 11px;background:var(--bg-2);border:1px solid var(--border);border-radius:8px;color:var(--text);font-size:13px;font-family:inherit;';
  bd.innerHTML =
    '<div class="section-card" style="max-width:440px;width:100%;position:relative;">' +
      '<button id="trk-x" style="position:absolute;top:12px;right:14px;background:none;border:none;color:var(--muted);font-size:20px;cursor:pointer;line-height:1;">×</button>' +
      '<h3 style="margin:0 0 4px;">' + ICON('briefcase','ico ico-sm') + ' Save to Job Tracker</h3>' +
      '<p style="font-size:12px;color:var(--muted);margin:0 0 14px;">Added as <b>Applied</b>. Confirm the details, edit anytime in the tracker.</p>' +
      '<label for="trk-title" style="font-size:12px;color:var(--muted);">Job title</label>' +
      '<input id="trk-title" style="' + f + 'margin:4px 0 12px;">' +
      '<label for="trk-company" style="font-size:12px;color:var(--muted);">Company</label>' +
      '<input id="trk-company" style="' + f + 'margin:4px 0 4px;">' +
      '<div style="display:flex;gap:8px;margin-top:16px;">' +
        '<button class="btn btn-secondary" id="trk-cancel" style="flex:1;">Cancel</button>' +
        '<button class="btn btn-primary" id="trk-save" style="flex:1;">Add to Tracker</button>' +
      '</div>' +
    '</div>';
  document.body.appendChild(bd);
  bd.querySelector('#trk-title').value = title || '';
  bd.querySelector('#trk-company').value = company || '';
  const close = () => bd.remove();
  bd.addEventListener('click', e => { if (e.target === bd) close(); });
  bd.querySelector('#trk-x').onclick = close;
  bd.querySelector('#trk-cancel').onclick = close;
  bd.querySelector('#trk-save').onclick = () => {
    const t = bd.querySelector('#trk-title').value.trim();
    const c = bd.querySelector('#trk-company').value.trim();
    if (!t || !c) { toast('Title and company are required', { type: 'warn' }); return; }
    let arr = [];
    try { arr = JSON.parse(localStorage.getItem('hf_jobs') || '[]'); if (!Array.isArray(arr)) arr = []; } catch { arr = []; }
    const now = Date.now();
    arr.unshift({ id: now, addedAt: now, statusAt: now, title: t, company: c, location: '', status: 'Applied', notes: jd.slice(0, 280), tailored: true });
    try { localStorage.setItem('hf_jobs', JSON.stringify(arr)); if (window.HFJobsSync) HFJobsSync.push(); } catch (e) { toast('Could not save, storage may be full', { type: 'error' }); return; }
    close();
    toast('Added to Job Tracker', { type: 'success' });
  };
}

function _runJDRedFlags(text) {
  var host = document.getElementById('jd-redflags-result');
  if (!host || !window.scanJDRedFlags) return;
  if (!text || text.trim().length < 40) { host.replaceChildren(); return; }
  var r = scanJDRedFlags(text);
  if (!r.flags.length) { host.replaceChildren(); return; }
  var sevIcon = { red: '<span style="color:#ef4444;">&#9679;</span>', yellow: '<span style="color:#f59e0b;">&#9679;</span>' };
  var html = '<div style="margin:12px 0 4px;padding:12px 14px;border-radius:10px;border:1px solid var(--border);background:var(--bg-card,var(--bg));">' +
    '<div style="display:flex;align-items:center;gap:6px;margin-bottom:8px;">' +
    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#f59e0b" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>' +
    '<span style="font-weight:700;font-size:13px;">Job Posting Red Flags</span>' +
    '<span style="margin-left:auto;font-size:12px;font-weight:600;color:' + (r.score >= 70 ? '#22c55e' : r.score >= 40 ? '#f59e0b' : '#ef4444') + ';">' + r.score + '/100</span></div>';
  r.flags.forEach(function (f) {
    html += '<div style="display:flex;gap:6px;align-items:flex-start;margin:6px 0;font-size:12px;line-height:1.5;">' +
      (sevIcon[f.severity] || sevIcon.yellow) +
      '<div><strong>' + f.title + '</strong><br><span style="color:var(--muted);">' + f.detail + '</span>' +
      (f.quote ? '<br><span style="color:var(--muted);font-style:italic;font-size:11px;">' + f.quote.replace(/</g, '&lt;') + '</span>' : '') +
      '</div></div>';
  });
  html += '</div>';
  host.innerHTML = html;
}

let _atsLastResult = '';
let _atsLastJD = '';

async function aiATS() {
  const ta = document.getElementById('ats-jd');
  const jd = (ta ? ta.value : '').trim();
  if (jd.length < 30) {
    if (ta) { ta.classList.add('invalid'); ta.focus(); }
    return;
  }
  _atsLastJD = jd;
  if (resume.tailor) {
    resume.tailor.jobDescription = jd;
  }
  const host = document.getElementById('ats-result');
  if (host) {
    host.innerHTML = _aiToolLoading('Scanning your resume against the posting…');
    host.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
  try {
    const r = await ai('ats', { jobDescription: jd, resume });
    _renderATSResult(r);
    _atsLastResult = document.getElementById('ats-result') ? document.getElementById('ats-result').innerHTML : '';
    AI_RESULTS.ats = { score: r.score, ts: Date.now() };
    try { localStorage.setItem('hf_ai_results', JSON.stringify(AI_RESULTS)); } catch {}
    if (window.renderHealthBadge) window.renderHealthBadge();
  } catch(e) {
    if (host) {
      host.innerHTML = `<div style="padding:16px;border:1px solid var(--danger,#ef4444);border-radius:10px;background:rgba(239,68,68,.06);margin-top:12px;">
        <div style="font-weight:600;color:var(--danger,#ef4444);margin-bottom:6px;">Scan failed</div>
        <div style="font-size:13px;color:var(--muted);margin-bottom:10px;">${esc(_aiErrMsg(e))}. Your job description and resume are preserved.</div>
        <button class="btn btn-secondary btn-sm" onclick="aiATS()">Retry scan</button>
      </div>`;
    }
  }
}

// True if a string looks like a (possibly fenced) JSON object rather than prose.
function _looksLikeJSON(s) { return typeof s === 'string' && /^\s*(```)?\s*(json)?\s*\{/i.test(s); }

// Turn the deterministic engine's issues into a ranked fix list with estimated
// point gains (gap in each dimension x its AtsEngine weight), biggest gain first.
function _atsBuildFixes(eng) {
  if (!eng) return [];
  const bd = eng.breakdown || {}, hasJD = eng.hasJD;
  const w = hasJD ? { kw: .40, fmt: .20, imp: .25, comp: .15 } : { kw: .10, fmt: .30, imp: .35, comp: .25 };
  const pool = {
    kw: Math.max(0, Math.round((90 - (bd.keywords || 0)) * w.kw)),
    fmt: Math.max(0, Math.round((95 - (bd.formatting || 0)) * w.fmt)),
    imp: Math.max(0, Math.round((88 - (bd.impact || 0)) * w.imp)),
    comp: Math.max(0, Math.round((95 - (bd.completeness || 0)) * w.comp)),
  };
  return (eng.issues || []).map(txt => {
    const t = txt.toLowerCase(); let dim = 'comp';
    if (/term|keyword|posting/.test(t)) dim = 'kw';
    else if (/number|metric|%|\$/.test(t)) dim = 'imp';
    else if (/action verb/.test(t)) dim = 'imp';
    else if (/contact|email|phone/.test(t)) dim = 'fmt';
    else if (/summary|objective|profile/.test(t)) dim = 'comp';
    let gain = (pool[dim] && pool[dim] > 0) ? pool[dim] : 1;
    pool[dim] = Math.max(0, (pool[dim] || 0) - gain);
    gain = Math.max(1, gain);
    return { txt, gain };
  }).sort((a, b) => b.gain - a.gain);
}

function _renderATSResult(r) {
  // Recover structured fields if the backend handed back raw/blob text (e.g. an
  // un-deployed worker, or the model wrapped output in a ```json fence). This
  // guarantees we never print raw JSON to the user.
  let data = r || {};
  if (data.breakdown == null || _looksLikeJSON(data.feedback) || typeof data.text === 'string') {
    const extracted = _extractJSON(_looksLikeJSON(data.feedback) ? data.feedback : data.text) || _extractJSON(data.feedback);
    if (extracted) data = Object.assign({}, data, extracted);
  }

  const score = Number.isFinite(+data.score) ? Math.max(0, Math.min(100, +data.score)) : 0;
  const color = score >= 70 ? '#22c55e' : score >= 50 ? '#f59e0b' : '#ef4444';
  const label = score >= 70 ? 'Strong Match ✓' : score >= 50 ? 'Decent Match' : 'Needs Work';
  const circ  = 2 * Math.PI * 50;
  const bd      = (data.breakdown && typeof data.breakdown === 'object') ? data.breakdown : null;
  const wins    = Array.isArray(data.wins) ? data.wins : [];
  const missing = Array.isArray(data.missingKeywords) ? data.missingKeywords
                : Array.isArray(data.missing) ? data.missing : [];
  // Only show feedback if it's actual prose, never a raw JSON blob.
  const feedbackText = (typeof data.feedback === 'string' && !_looksLikeJSON(data.feedback)) ? data.feedback : '';

  // Enrich with the deterministic engine (loaded in the editor) for matched/missing
  // keyword chips, a ranked fix list with estimated point gains, and a projected score.
  const jdText = (document.getElementById('ats-jd') || {}).value || '';
  let eng = null;
  try { if (window.AtsEngine && jdText.trim().length >= 20) eng = AtsEngine.score(_resumeToText(resume), jdText); } catch {}
  const fixes = _atsBuildFixes(eng);
  const totalGain = fixes.reduce((s, f) => s + f.gain, 0);
  const projected = Math.min(96, score + totalGain);
  const shownGain = projected - score;   // keep "+N pts" consistent with the capped projection
  const matched = (eng && Array.isArray(eng.matchedKeywords)) ? eng.matchedKeywords : [];
  const missChips = (missing && missing.length) ? missing : ((eng && eng.missingKeywords) ? eng.missingKeywords : []);

  const scoreC = v => v >= 70 ? '#22c55e' : v >= 50 ? '#f59e0b' : '#ef4444';
  const tile = (lbl, v) => {
    const val = Number.isFinite(+v) ? Math.max(0, Math.min(100, +v)) : null;
    if (val == null) return '';
    const c = scoreC(val);
    return `<div class="ats-bd-tile">
        <div class="ats-bd-tile-top"><span>${esc(lbl)}</span><span style="color:${c};font-weight:800;">${val}</span></div>
        <div class="ats-bd-meter"><div class="ats-bd-meter-fill" style="width:${val}%;background:${c};"></div></div>
      </div>`;
  };
  const chip = (txt, cls) => `<span class="ats-chip ${cls}">${esc(txt)}</span>`;
  const dotC = g => g >= 8 ? '#ef4444' : g >= 4 ? '#f59e0b' : '#94a3b8';
  const fixHtml = fixes.map(f => `<div class="ats-fix"><span class="ats-fix-dot" style="color:${dotC(f.gain)};">●</span><span class="ats-fix-txt">${esc(f.txt)}</span><span class="ats-fix-pts">+${f.gain} pts</span></div>`).join('');
  const upSvg = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-3px;"><polyline points="23 6 13.5 15.5 8.5 10.5 1 18"/><polyline points="17 6 23 6 23 12"/></svg>';
  const okSvg = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#4ade80" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px;"><polyline points="20 6 9 17 4 12"/></svg>';
  const warnSvg = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#fbbf24" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px;"><path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>';
  const projHtml = (shownGain > 0 && fixes.length)
    ? `<div class="ats-proj">${upSvg} Reaches <strong style="margin:0 2px;">${projected}</strong> after the ${fixes.length} fix${fixes.length === 1 ? '' : 'es'} below · <strong style="margin-left:2px;">+${shownGain} pts</strong></div>`
    : '';

  document.getElementById('ats-result').innerHTML = `
    <div class="ats-result-card">
      <div class="ats-score-top">
        <div class="ats-ring-wrap">
          <svg viewBox="0 0 120 120" width="100" height="100">
            <circle cx="60" cy="60" r="50" fill="none" stroke="var(--border)" stroke-width="10"/>
            <circle id="ats-res-ring" cx="60" cy="60" r="50" fill="none" stroke="${color}" stroke-width="10"
              stroke-dasharray="${circ.toFixed(1)}" stroke-dashoffset="${circ.toFixed(1)}"
              stroke-linecap="round" transform="rotate(-90 60 60)"
              style="transition:stroke-dashoffset 1.4s cubic-bezier(.2,0,.2,1);filter:drop-shadow(0 0 6px ${color}88);"/>
          </svg>
          <div class="ats-ring-center">
            <div class="ats-ring-num" id="ats-res-num">0</div>
            <div class="ats-ring-sub">/100</div>
          </div>
        </div>
        <div class="ats-score-text">
          <div class="ats-verdict" style="color:${color};">${label}</div>
          ${projHtml}
          ${feedbackText ? `<div class="ats-feedback-text ai-body" style="margin-top:8px;">${_renderAiBody(feedbackText)}</div>` : ''}
        </div>
      </div>
      ${bd ? `<div class="ats-bd-grid">
        ${tile('Keywords', bd.keywords)}
        ${tile('Experience', bd.experience)}
        ${tile('Formatting', bd.formatting)}
        ${tile('Completeness', bd.completeness)}
      </div>` : ''}
      ${matched.length ? `<div class="ats-kw-section"><div class="ats-kw-title" style="color:#4ade80;text-transform:none;font-size:13px;letter-spacing:0;">${okSvg} Matched keywords <span style="color:var(--muted);font-weight:600;">(${matched.length})</span></div><div class="ats-chips">${matched.map(k => chip(k, 'ats-chip-ok')).join('')}</div></div>` : ''}
      ${missChips.length ? `<div class="ats-kw-section"><div class="ats-kw-title" style="color:#fbbf24;text-transform:none;font-size:13px;letter-spacing:0;">${warnSvg} Missing from your resume <span style="color:var(--muted);font-weight:600;">(${missChips.length})</span></div><div class="ats-chips">${missChips.map(k => chip(k, 'ats-chip-miss')).join('')}</div></div>` : ''}
      ${(matched.length || missChips.length) ? `<div class="ats-heatmap-row" style="display:flex;align-items:center;gap:10px;margin:8px 0 4px;">
        <label style="display:flex;align-items:center;gap:6px;font-size:12px;font-weight:600;color:var(--fg);cursor:pointer;">
          <input type="checkbox" id="ats-heatmap-toggle" style="accent-color:#6d4dfc;width:15px;height:15px;cursor:pointer;"> Show on resume
        </label>
        <span id="ats-heatmap-legend" style="opacity:.8;"></span>
      </div>` : ''}
      ${fixes.length ? `<div class="ats-fix-section"><div class="ats-fix-title">Do these next, biggest gain first</div>${fixHtml}</div>` : ''}
      ${_renderRedFlags(jdText)}
      ${_atsNextSteps(score, missChips.length)}
    </div>`;

  // Animate ring + counter
  requestAnimationFrame(() => {
    const ring = document.getElementById('ats-res-ring');
    const numEl = document.getElementById('ats-res-num');
    if (ring) ring.style.strokeDashoffset = (circ * (1 - score / 100)).toFixed(1);
    if (numEl) {
      const start = performance.now();
      (function tick(ts) {
        const p = Math.min((ts - start) / 1400, 1);
        const eased = 1 - Math.pow(1 - p, 3);
        numEl.textContent = Math.floor(eased * score);
        if (p < 1) requestAnimationFrame(tick); else numEl.textContent = score;
      })(performance.now());
    }
  });

  // Keyword heatmap toggle
  var hmToggle = document.getElementById('ats-heatmap-toggle');
  var hmLegend = document.getElementById('ats-heatmap-legend');
  if (hmToggle && window.keywordHeatmap) {
    if (hmLegend) hmLegend.innerHTML = keywordHeatmap.legend();
    hmToggle.addEventListener('change', function () {
      var iframe = document.querySelector('.right-panel iframe');
      var doc = iframe && iframe.contentDocument;
      if (!doc) return;
      if (this.checked) keywordHeatmap.apply(doc, matched, missChips);
      else keywordHeatmap.clear(doc);
    });
  }

}

// Tolerantly pull a JSON object out of an AI string (handles ```json fences,
// preamble, trailing prose). Returns null if nothing parseable.
function _extractJSON(text) {
  if (!text) return null;
  let s = String(text).replace(/```(?:json)?/gi, '').trim();
  const a = s.indexOf('{');
  if (a === -1) return null;
  s = s.slice(a);
  // Kill trailing commas before } or ], the most common thing that makes an
  // otherwise-valid LLM JSON fail JSON.parse (e.g. ["a","b",]).
  const stripCommas = str => str.replace(/,(\s*[}\]])/g, '$1');
  const cands = [s, stripCommas(s)];
  const b = s.lastIndexOf('}');
  if (b > 0) { const t = s.slice(0, b + 1); cands.push(t, stripCommas(t)); }
  // Salvage TRUNCATED JSON (model hit its token limit mid-object): walk the text,
  // then close any still-open string, array, and object so it parses. We can then
  // render whatever fields completed instead of dumping raw JSON.
  let inStr = false, escp = false, stack = [], out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i]; out += c;
    if (inStr) { if (escp) escp = false; else if (c === '\\') escp = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === '{') stack.push('}');
    else if (c === '[') stack.push(']');
    else if (c === '}' || c === ']') stack.pop();
  }
  if (inStr) out += '"';
  out = out.replace(/,\s*"[^"]*"\s*:?\s*$/, '').replace(/,\s*$/, '');  // drop a dangling trailing key/comma
  for (let i = stack.length - 1; i >= 0; i--) out += stack[i];         // close in correct nesting order
  cands.push(out, stripCommas(out));
  for (const cand of cands) { try { return JSON.parse(cand); } catch {} }
  return null;
}

function _renderAnalysis(r) {
  // Prefer already-structured fields; else parse JSON out of r.text.
  const j = (r && (r.strengths || r.weaknesses || r.topFixes)) ? r : _extractJSON(r && r.text);
  if (!j) {
    // Never dump raw JSON at the user. If the leftover text looks like JSON we
    // couldn't parse, ask for a re-run; otherwise show it as readable prose.
    const raw = String((r && r.text) || (typeof r === 'string' ? r : '')).trim();
    // Strip any code fence first, then decide: JSON-looking → friendly retry (never
    // dump braces at the user); real prose → render as-is.
    const rawClean = raw.replace(/```(?:json)?/gi, '').trim();
    if (/^[\{\[]/.test(rawClean)) {
      return `<div class="ai-body" style="text-align:center;color:var(--muted);padding:8px 4px;">
        The analysis came back in an unexpected format. Please run it again, this is usually a one-off.</div>`;
    }
    return `<div class="ai-body">${_renderAiBody(rawClean || raw)}</div>`;
  }
  const cards = (arr, ico) => `<ul class="ai-rec-list">${(arr || []).map(t =>
    `<li class="ai-rec"><span class="ai-rec-ico">${ICON(ico,'ico ico-sm')}</span><span>${esc(_deName(t))}</span></li>`).join('')}</ul>`;
  const score = j.overallScore != null ? j.overallScore : null;
  const scoreColor = score == null ? 'var(--accent)' : score >= 80 ? '#22c55e' : score >= 60 ? '#f59e0b' : '#ef4444';
  let html = '';
  if (score != null) {
    const C = 2 * Math.PI * 42;
    const off = (C * (1 - Math.max(0, Math.min(100, score)) / 100)).toFixed(1);
    const verdict = score >= 80 ? 'Excellent' : score >= 65 ? 'Strong' : score >= 50 ? 'Solid' : 'Needs work';
    html += `<div class="an-ring-wrap">
      <div class="an-ring-svg">
        <svg viewBox="0 0 100 100" width="100" height="100" style="display:block;">
          <circle cx="50" cy="50" r="42" fill="none" stroke="var(--border)" stroke-width="8"/>
          <circle cx="50" cy="50" r="42" fill="none" stroke="${scoreColor}" stroke-width="8" stroke-linecap="round"
            stroke-dasharray="${C.toFixed(1)}" stroke-dashoffset="${off}" transform="rotate(-90 50 50)"
            style="filter:drop-shadow(0 0 5px ${scoreColor}66);"/>
        </svg>
        <div class="an-ring-center">
          <div class="an-ring-num" style="color:${scoreColor};">${score}</div>
          <div class="an-ring-sub">/100</div>
        </div>
      </div>
      <div class="an-ring-verdict" style="color:${scoreColor};">${verdict}</div>
      <div class="an-ring-label">Resume quality</div>
    </div>`;
  }
  if (j.summary) html += `<p class="ai-para" style="margin-bottom:14px;">${esc(_deName(j.summary))}</p>`;
  if (j.strengths && j.strengths.length) html += `<div class="tailor-block tailor-good"><div class="tailor-block-head">Strengths<span class="tailor-count">${j.strengths.length}</span></div>${cards(j.strengths,'check')}</div>`;
  if (j.weaknesses && j.weaknesses.length) html += `<div class="tailor-block tailor-bad"><div class="tailor-block-head">Weaknesses<span class="tailor-count">${j.weaknesses.length}</span></div>${cards(j.weaknesses,'arrowRight')}</div>`;
  if (j.topFixes && j.topFixes.length) {
    const fixes = j.topFixes.map((f, i) => {
      const pr = String(f.priority || '').toLowerCase();
      const prBadge = pr === 'high'
        ? `<span class="an-fix-pri" style="background:rgba(239,68,68,.16);color:#f87171;">High impact</span>`
        : pr === 'medium'
          ? `<span class="an-fix-pri" style="background:rgba(245,158,11,.16);color:#fbbf24;">Medium</span>`
          : '';
      return `<li class="ai-rec an-fix">
        <span class="an-fix-num">${i + 1}</span>
        <span style="min-width:0;">
          <strong>${esc(_deName(f.action || ''))}</strong>${prBadge}
          ${f.where ? `<span class="an-fix-where">${esc(_deName(f.where))}</span>` : ''}
          ${f.impact ? `<span class="an-fix-why">${esc(_deName(f.impact))}</span>` : ''}
          ${f.example ? `<span class="an-fix-example">✎ Try: “${esc(_deName(f.example))}”</span>` : ''}
        </span>
      </li>`;
    }).join('');
    html += `<div class="tailor-block tailor-card"><div class="tailor-block-head">Top fixes</div><ul class="ai-rec-list">${fixes}</ul></div>`;
  }
  if (j.missingSections && j.missingSections.length) {
    html += `<div class="tailor-block tailor-card"><div class="tailor-block-head">Consider adding</div><div class="tailor-pills">${j.missingSections.map(s => `<span class="ats-kw-pill ats-kw-missing">+ ${esc(s)}</span>`).join('')}</div></div>`;
  }
  return `<div class="tailor-result">${html}</div>`;
}

// Result panel markup, shared by a fresh run and by re-rendering the section
// (so the analysis survives navigating away and back).
function _analysisPanel(r) {
  return `
    <div class="ai-result-panel">
      <div class="ai-result-head"><span class="ai-suggest-spark">${ICON('sparkle')}</span><h4>Resume Analysis</h4></div>
      <div style="padding:16px;">${_renderAnalysis(r)}</div>
    </div>`;
}

// Shimmer skeleton shaped like the real analysis result, shown inline while the
// AI runs (an optimistic, "premium" feel instead of a blocking overlay).
function _skLine(w) { return `<div class="sk" style="height:12px;width:${w};border-radius:6px;margin:8px 0;"></div>`; }
function _skBlock(n) {
  return `<div style="border:1px solid var(--border);border-radius:10px;padding:14px;margin-top:12px;">
    <div class="sk" style="height:13px;width:120px;border-radius:6px;margin-bottom:6px;"></div>
    ${Array.from({ length: n }).map(() => _skLine('100%')).join('')}
  </div>`;
}
function _analysisSkeleton() {
  return `
    <div class="ai-result-panel">
      <div class="ai-result-head"><span class="ai-suggest-spark">${ICON('sparkle')}</span><h4>Analyzing your resume…</h4></div>
      <div style="padding:16px;">
        <div style="display:flex;flex-direction:column;align-items:center;gap:10px;margin:4px 0 18px;">
          <div class="sk" style="width:100px;height:100px;border-radius:50%;"></div>
          <div class="sk" style="width:90px;height:14px;border-radius:6px;"></div>
        </div>
        ${_skLine('100%')}${_skLine('94%')}${_skLine('72%')}
        ${_skBlock(2)}${_skBlock(2)}${_skBlock(1)}
      </div>
    </div>`;
}
function _atsSkeleton() {
  const bar = () => `<div style="display:flex;align-items:center;gap:12px;margin:11px 0;">
    <div class="sk" style="width:84px;height:10px;border-radius:6px;"></div>
    <div class="sk" style="flex:1;height:8px;border-radius:999px;"></div></div>`;
  const chip = () => `<div class="sk" style="width:64px;height:24px;border-radius:8px;"></div>`;
  return `
    <div class="ats-result-card">
      <div style="display:flex;align-items:center;gap:20px;">
        <div class="sk" style="width:100px;height:100px;border-radius:50%;flex-shrink:0;"></div>
        <div style="flex:1;">
          <div class="sk" style="width:110px;height:16px;border-radius:6px;margin-bottom:8px;"></div>
          <div class="sk" style="width:180px;height:10px;border-radius:6px;"></div>
        </div>
      </div>
      <div style="width:100%;">${bar()}${bar()}${bar()}${bar()}</div>
      <div style="display:flex;gap:7px;flex-wrap:wrap;margin-top:14px;">${chip()}${chip()}${chip()}${chip()}</div>
    </div>`;
}

async function aiAnalyze() {
  const host = document.getElementById('analysis-result');
  const prev = host ? host.innerHTML : null;
  if (host) host.innerHTML = _aiToolLoading('Analyzing your resume…');
  try {
    const r = await ai('analyze', { resume });
    resume.analysis = r;            // persist so it's restored when revisiting the section
    save();
    if (host) host.innerHTML = _analysisPanel(r);
  } catch(e) {
    if (host && prev != null) host.innerHTML = prev;   // restore the previous panel
    toast(_aiErrMsg(e), { type: 'error' });
  }
}

async function aiModernize() {
  const host = document.getElementById('modernize-result');
  const prev = host ? host.innerHTML : null;
  if (host) host.innerHTML = _aiToolLoading('Reviewing your resume for dated signals…');
  try {
    const r = await ai('modernize', { resume });
    resume.modernize = r;           // persist so it's restored when revisiting the section
    save();
    if (host) host.innerHTML = _modernizePanel(r);
  } catch(e) {
    if (host && prev != null) host.innerHTML = prev;   // restore the previous panel
    toast(_aiErrMsg(e), { type: 'error' });
  }
}

function openModal(id) {
  document.getElementById('modal-'+id).classList.add('open');
  if(id==='version') renderVersions();
  if(id==='import') _updateImportHint();
}
// Resume import is free for everyone, no trial counter.
function _updateImportHint(){
  const el = document.getElementById('import-hint');
  if (!el) return;
  el.innerHTML = `<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-1px;opacity:.8;"><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"/></svg> <strong style="color:var(--accent);">Free for everyone.</strong> Import as many resumes as you like.`;
}
function closeModal(id) { document.getElementById('modal-'+id).classList.remove('open'); }

// ---- Anonymous "try it" conversion prompt ----
// Shown when a signed-out visitor hits a gated action (AI / export / cloud save).
// Their resume is already in localStorage, so it's waiting after they sign up.
function _promptSignup(action) {
  if (document.getElementById('signup-prompt-bd')) return;
  const bd = document.createElement('div');
  bd.id = 'signup-prompt-bd';
  bd.className = 'modal-backdrop open';
  // Must sit above the Full Preview overlay (z-index 99998) and any
  // preview drawer so the gate is always visible when a guest hits a
  // paywall. Belt-and-braces with the Full-Preview teardown above.
  bd.style.zIndex = '100000';
  bd.innerHTML =
    '<div class="modal" style="max-width:440px; text-align:center;">' +
      '<button class="modal-close" onclick="document.getElementById(\'signup-prompt-bd\').remove()">×</button>' +
      '<div style="width:58px;height:58px;border-radius:16px;margin:6px auto 16px;display:flex;align-items:center;justify-content:center;background:#fff;box-shadow:0 12px 34px rgba(109,77,252,.45);overflow:hidden;"><img src="logo.jpeg" alt="Applio" style="width:100%;height:100%;object-fit:cover;"></div>' +
      '<h3 style="margin-bottom:8px;">Create your free account</h3>' +
      '<p style="color:var(--muted); font-size:14px; margin-bottom:20px; line-height:1.6;">Your resume is saved and waiting. Sign up free to ' + (action || 'continue') + ', no credit card, takes 20 seconds.</p>' +
      '<a href="/login?mode=signup" class="btn btn-primary btn-block">Sign up free &rarr;</a>' +
      '<button class="btn btn-ghost btn-block" style="margin-top:8px;" onclick="document.getElementById(\'signup-prompt-bd\').remove()">Keep editing</button>' +
      '<div style="margin-top:12px;font-size:12px;color:var(--muted);">Already have an account? <a href="/login" style="color:var(--accent);">Sign in</a></div>' +
    '</div>';
  document.body.appendChild(bd);
}

// Swap the account avatar for clear Sign in / Sign up CTAs while anonymous, and
// intercept export so it prompts a free signup instead of bouncing to a login page.
function _initAnonUI() {
  const acct = document.getElementById('acct-center'); if (acct) acct.style.display = 'none';
  const pill = document.getElementById('download-pill'); if (pill) pill.style.display = 'none';
  const right = document.querySelector('.topbar-right');
  if (right && !document.getElementById('anon-signup-btn')) {
    const si = document.createElement('a');
    si.id = 'anon-signin-btn';
    si.href = '/login'; si.className = 'btn btn-ghost btn-sm'; si.textContent = 'Sign in';
    const su = document.createElement('a');
    su.id = 'anon-signup-btn'; su.href = '/login?mode=signup'; su.className = 'btn btn-primary btn-sm'; su.textContent = 'Sign up free';
    right.appendChild(si); right.appendChild(su);
  }
  // Export buttons -> signup prompt (their work is local; sign up to download).
  // Delegated on purpose: this file is loaded before the mobile bottom nav markup
  // further down editor.html, so binding each element directly missed the mobile
  // Export link entirely (a phone's ONLY export button) and hard-bounced guests to
  // the login page. Delegation also survives the preview panel re-rendering #rp-export.
  document.addEventListener('click', e => {
    if (!e.target.closest) return;
    const el = e.target.closest('a[href="/export"], a[href="export"], #btn-export, #rp-export');
    if (!el) return;
    e.preventDefault(); e.stopPropagation();
    try { localStorage.setItem('hf_after_signup', 'export'); } catch (_) {}
    // Full Preview overlay sits at z-index 99998 and the preview drawer is
    // also above the app's standard .modal-backdrop. Showing the signup
    // prompt without tearing those down left the modal invisible beneath
    // two layers (reproduced on iPhone guest: Export PDF "did nothing"
    // until both Full Preview and the drawer were dismissed). Close them
    // first so the signup lands at the top of the stack where the user
    // tapped from.
    try { if (typeof closeFullPreview === 'function' && document.getElementById('full-preview-overlay') && _fullOverlay && _fullOverlay.style.display !== 'none') closeFullPreview(); } catch (_) {}
    const drawer = document.querySelector('.preview-drawer.open, #preview-drawer.open');
    if (drawer) drawer.classList.remove('open');
    _promptSignup('download your resume as a PDF');
  }, true);
  _anonBarInject();
  // The nudge is earned by an edit in this visit, not by content restored from
  // an earlier one: listen for real (trusted) input in the editor form.
  const _markEdited = e => {
    if (!e.isTrusted || _anonEditedThisVisit) return;
    const t = e.target;
    if (!t || !t.closest || !t.closest('input, textarea, select, [contenteditable="true"]')) return;
    if (t.closest('#anon-bar, .modal-backdrop, #tplp-overlay')) return;
    _anonEditedThisVisit = true;
    _refreshAnonBar();
  };
  document.addEventListener('input', _markEdited, true);
  document.addEventListener('change', _markEdited, true);
  _refreshAnonBar();
}

// True once a guest has actually started building (so the nudge is earned, not nagging).
function _hasResumeContent() {
  const p = resume.personal || {};
  if ((p.fullName || '').trim() || (p.summary || '').trim()) return true;
  return ['experience', 'education', 'projects'].some(k => Array.isArray(resume[k]) && resume[k].length) ||
    ((resume.skills && resume.skills.categories) || []).some(c => c && (c.items || []).length);
}
// Once per browser session: after a dismissal it stays hidden until the tab session ends.
let _anonBarDismissed = (function () { try { return sessionStorage.getItem('hf_anon_bar_dismissed') === '1'; } catch (_) { return false; } })();
let _anonEditedThisVisit = false;
function _anonBarInject() {
  if (document.getElementById('anon-bar')) return;
  const bar = document.createElement('div');
  bar.id = 'anon-bar';
  bar.className = 'anon-bar';
  bar.innerHTML =
    '<div class="anon-bar-in">' +
      '<span class="anon-bar-msg"><strong>Looking good.</strong> Sign up free to save and download your PDF.</span>' +
      '<a href="/login?mode=signup" class="btn btn-primary btn-sm">Sign up free &rarr;</a>' +
      '<button class="anon-bar-x" aria-label="Dismiss" onclick="_dismissAnonBar()">&times;</button>' +
    '</div>';
  document.body.appendChild(bar);
}
function _refreshAnonBar() {
  if (!IS_ANON) return;
  const bar = document.getElementById('anon-bar'); if (!bar) return;
  bar.classList.toggle('show', !_anonBarDismissed && _anonEditedThisVisit && _hasResumeContent());
}
function _dismissAnonBar() {
  _anonBarDismissed = true;
  try { sessionStorage.setItem('hf_anon_bar_dismissed', '1'); } catch (_) {}
  _refreshAnonBar();
}

function _relTime(ts) {
  const secs = Math.floor((Date.now() - ts) / 1000);
  if (secs < 60) return 'just now';
  if (secs < 3600) return Math.floor(secs / 60) + 'm ago';
  if (secs < 86400) return Math.floor(secs / 3600) + 'h ago';
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

// ---- JD Red Flag Scanner (integrated into ATS results) ----
function _renderRedFlags(jdText) {
  if (!window.scanJDRedFlags || !jdText || jdText.trim().length < 30) return '';
  var result = window.scanJDRedFlags(jdText);
  if (!result || !result.flags || !result.flags.length) return '';
  var sevColor = function (s) { return s === 'red' ? '#ef4444' : '#f59e0b'; };
  var flags = result.flags.map(function (f) {
    return '<div class="ats-fix" style="border-left:3px solid ' + sevColor(f.severity) + ';padding-left:10px;margin-bottom:8px;">'
      + '<div style="font-weight:650;color:var(--text);font-size:13px;">'
      + '<span style="color:' + sevColor(f.severity) + ';">' + (f.severity === 'red' ? ICON('alert','ico ico-sm') : ICON('alert','ico ico-sm')) + '</span> '
      + esc(f.title) + '</div>'
      + (f.detail ? '<div style="font-size:12.5px;color:var(--muted);margin-top:3px;line-height:1.55;">' + esc(f.detail) + '</div>' : '')
      + (f.quote ? '<div style="font-size:12px;font-style:italic;color:var(--muted);margin-top:2px;opacity:.7;">"' + esc(f.quote) + '"</div>' : '')
      + '</div>';
  }).join('');
  var scoreColor = result.score >= 70 ? '#22c55e' : result.score >= 40 ? '#f59e0b' : '#ef4444';
  return '<div style="margin-top:16px;padding:14px;background:var(--bg-2);border-radius:10px;border:1px solid var(--border);">'
    + '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">'
    + '<span style="font-size:13px;font-weight:700;color:var(--text);">' + ICON('alert','ico ico-sm') + ' Job Posting Red Flags</span>'
    + '<span style="font-size:12px;font-weight:700;color:' + scoreColor + ';">Posting health: ' + result.score + '/100</span>'
    + '</div>' + flags + '</div>';
}

// ---- 6-Second Recruiter Scan Simulator ----
function renderSixSec() {
  return `
    <div class="section-card ai-card ai-card-amber">
      ${_aiHead('amber', 'gauge', '6-Second Scan', 'See what a recruiter notices in their first 6-second glance at your resume', '_startSixSecScan()', 'Start scan', 'btn-primary')}
      <div class="ai-card-body">
        <div style="font-size:12px;color:var(--muted);line-height:1.6;margin-bottom:12px;">
          Recruiters spend an average of <strong>6 seconds</strong> on a first-pass resume scan.
          This tool blurs your resume preview, then reveals it section by section to show what stands out
          in that critical window -- and what gets missed.
        </div>
        <div id="sixsec-result"></div>
        ${navRow('interview','quickfix')}
      </div>
    </div>`;
}

var _sixSecTimer = null;
function _startSixSecScan() {
  var host = document.getElementById('sixsec-result');
  if (!host) return;
  if (_sixSecTimer) { clearInterval(_sixSecTimer); _sixSecTimer = null; }

  var p = resume.personal || {};
  var checks = [];
  if ((p.fullName || '').trim()) checks.push({ pass: true, label: 'Name visible', detail: 'Your name is the first thing recruiters look for.' });
  else checks.push({ pass: false, label: 'Name missing', detail: 'Without a name, your resume gets skipped instantly.' });

  if ((p.email || '').trim() || (p.phone || '').trim()) checks.push({ pass: true, label: 'Contact info present', detail: 'Recruiters check they can reach you.' });
  else checks.push({ pass: false, label: 'No contact info', detail: 'No way to reach you = instant rejection.' });

  var hasTitle = (p.summary || '').trim().length >= 10;
  if (hasTitle) checks.push({ pass: true, label: 'Summary/headline exists', detail: 'A strong opening line anchors the 6-second scan.' });
  else checks.push({ pass: false, label: 'No summary or headline', detail: 'The top of your resume is blank real estate. Add a 1-2 line professional summary.' });

  var exp = resume.experience || [];
  if (exp.length && exp[0].title) checks.push({ pass: true, label: 'Most recent role visible', detail: '"' + exp[0].title + '" at the top of experience is what recruiters see next.' });
  else checks.push({ pass: false, label: 'No recent role', detail: 'Experience section is empty or missing a title -- recruiters move on.' });

  var hasDates = exp.length && (exp[0].start || exp[0].end);
  if (hasDates) checks.push({ pass: true, label: 'Dates present', detail: 'Recruiters check for tenure and gaps.' });
  else if (exp.length) checks.push({ pass: false, label: 'Missing dates', detail: 'No dates on your most recent role raises a red flag.' });

  var skills = (resume.skills && resume.skills.categories || []).flatMap(function (c) { return c.items || []; });
  if (skills.length >= 3) checks.push({ pass: true, label: 'Skills section populated', detail: skills.length + ' skills listed. Recruiters keyword-scan this section.' });
  else checks.push({ pass: false, label: 'Skills section thin', detail: 'Only ' + skills.length + ' skills. This section gets scanned for ATS keywords.' });

  var bullets = [];
  exp.forEach(function (e) { (e.description || '').split('\n').forEach(function (l) { var t = l.replace(/^\s*[*\-•]\s*/, '').trim(); if (t) bullets.push(t); }); });
  var hasMetrics = bullets.some(function (b) { return /\d+\s*(%|x\b|k\b|\$|users|customers|clients|projects|teams?)|\$\s*[\d,]+|\d[\d,]{2,}/.test(b); });
  if (hasMetrics) checks.push({ pass: true, label: 'Metrics catch the eye', detail: 'Quantified achievements pop visually during a quick scan.' });
  else if (bullets.length) checks.push({ pass: false, label: 'No quantified results', detail: 'No measurable outcomes (numbers, $, %) in your bullets. Specific metrics are what recruiters remember.' });

  var passed = checks.filter(function (c) { return c.pass; }).length;
  var score = Math.round(passed / checks.length * 100);
  var color = score >= 70 ? '#22c55e' : score >= 50 ? '#f59e0b' : '#ef4444';
  var label = score >= 80 ? 'Your resume passes the 6-second test' : score >= 50 ? 'Some elements need work' : 'Major gaps in the first impression';

  var secs = 6;
  var revealed = 0;
  host.innerHTML =
    '<div style="text-align:center;margin:16px 0 20px;">' +
      '<div id="sixsec-timer" style="font-size:48px;font-weight:900;font-variant-numeric:tabular-nums;color:var(--accent);line-height:1;">' + secs + '</div>' +
      '<div style="font-size:12px;color:var(--muted);margin-top:4px;">seconds remaining</div>' +
    '</div>' +
    '<div id="sixsec-checks" style="display:flex;flex-direction:column;gap:6px;"></div>' +
    '<div id="sixsec-summary" style="display:none;margin-top:16px;padding:14px;border-radius:10px;border:1px solid var(--border);background:var(--bg-2);text-align:center;"></div>';

  var checksHost = document.getElementById('sixsec-checks');
  var timerEl = document.getElementById('sixsec-timer');
  var summaryEl = document.getElementById('sixsec-summary');

  function revealNext() {
    if (revealed >= checks.length) {
      clearInterval(_sixSecTimer); _sixSecTimer = null;
      if (timerEl) timerEl.textContent = '0';
      if (summaryEl) {
        summaryEl.style.display = 'block';
        summaryEl.innerHTML =
          '<div style="font-size:36px;font-weight:900;color:' + color + ';line-height:1;">' + score + '<span style="font-size:16px;font-weight:600;">/100</span></div>' +
          '<div style="font-size:13px;font-weight:600;margin-top:4px;color:' + color + ';">' + label + '</div>' +
          '<div style="font-size:12px;color:var(--muted);margin-top:6px;">' + passed + ' of ' + checks.length + ' first-impression checks passed</div>';
      }
      return;
    }
    var c = checks[revealed];
    var row = document.createElement('div');
    row.style.cssText = 'display:flex;align-items:flex-start;gap:8px;padding:8px 10px;border-radius:8px;background:var(--bg-2);border:1px solid var(--border);opacity:0;transform:translateY(8px);transition:opacity .3s,transform .3s;';
    row.innerHTML =
      '<span style="flex-shrink:0;margin-top:1px;font-size:14px;">' + (c.pass ? '<span style="color:#22c55e;">&#10003;</span>' : '<span style="color:#ef4444;">&#10007;</span>') + '</span>' +
      '<div><div style="font-size:13px;font-weight:600;color:var(--fg);">' + c.label + '</div>' +
      '<div style="font-size:11px;color:var(--muted);margin-top:1px;">' + c.detail + '</div></div>';
    checksHost.appendChild(row);
    requestAnimationFrame(function () { row.style.opacity = '1'; row.style.transform = 'translateY(0)'; });
    revealed++;
  }

  var interval = Math.floor(6000 / (checks.length + 1));
  revealNext();
  _sixSecTimer = setInterval(function () {
    secs--;
    if (timerEl) timerEl.textContent = Math.max(0, secs);
    revealNext();
    if (revealed >= checks.length) { clearInterval(_sixSecTimer); _sixSecTimer = null; }
  }, interval);
}

function renderVersions() {
  const versions = resume.versions || [];
  if (!versions.length) {
    document.getElementById('version-list').innerHTML =
      `<div style="text-align:center;padding:32px 16px;color:var(--muted);">
        <div style="margin-bottom:8px;color:var(--muted);">${ICON('clipboard','ico" style="width:32px;height:32px;')}</div>
        <div style="font-size:14px;font-weight:600;margin-bottom:4px;">Save a version to track your progress</div>
        <div style="font-size:12px;">Click <strong>Save</strong> to create your first snapshot.</div>
       </div>`;
    return;
  }
  const list = versions.map((v, i) => `
    <div style="display:flex;justify-content:space-between;align-items:center;padding:12px 14px;background:var(--bg-2);border-radius:10px;border:1px solid var(--border);${i===0?'border-color:var(--accent);':''}" >
      <div style="min-width:0;">
        <div style="display:flex;align-items:center;gap:6px;">
          <span style="font-size:13px;font-weight:600;">${esc(v.label)}</span>
          ${i === 0 ? '<span style="font-size:10px;background:var(--accent);color:#fff;padding:1px 6px;border-radius:4px;font-weight:600;">LATEST</span>' : ''}
        </div>
        <div style="font-size:11px;color:var(--muted);margin-top:2px;">
          ${new Date(v.ts).toLocaleString()} &nbsp;·&nbsp; ${_relTime(v.ts)}
        </div>
      </div>
      <div style="display:flex;gap:6px;">
        <button class="btn btn-ghost btn-xs" onclick="diffVersion(${i})" title="Compare with current">${ICON('eye','ico')} Diff</button>
        <button class="btn btn-secondary btn-xs" onclick="restoreVersion(${i})" ${i===0?'disabled title="This is the latest version"':''}>
          ${i === 0 ? 'Current' : 'Restore'}
        </button>
      </div>
    </div>`).join('');
  document.getElementById('version-list').innerHTML = list;
}
function diffVersion(i) {
  const versions = resume.versions || [];
  const snap = versions[i] && versions[i].data;
  if (!snap) return;
  const current = _resumeSnapshot(resume);
  const diff = window.versionDiff.compute(current, snap);
  document.getElementById('modal-vdiff-title').textContent =
    'Diff: Current vs ' + (versions[i].label || new Date(versions[i].ts).toLocaleString());
  document.getElementById('vdiff-body').innerHTML = window.versionDiff.render(diff);
  openModal('vdiff');
}

async function restoreVersion(i) {
  const ok = await confirmDialog({
    title: 'Restore this version?',
    body: 'Your current changes will be replaced with the snapshot from ' + new Date(resume.versions[i].ts).toLocaleString() + '.',
    confirmText: 'Restore',
    cancelText: 'Keep current',
    danger: true
  });
  if (!ok) return;
  const history = resume.versions || [];
  const snap = history[i] && history[i].data;
  if (!snap) return;
  // Deep-clone so edits don't mutate the archived snapshot, and KEEP the
  // version history (snapshots are stored without it, so a raw assign would
  // wipe every saved version on the next save).
  resume = _normalizeResume(structuredClone(snap));   // legacy snapshots may miss keys
  resume.versions = history;
  save(); closeModal('version'); renderMain();
  toast('Version restored', { type: 'success' });
  track('version_restore');
}

// ============ JD Red Flags (client-side, via js/jd-redflags.js) ============
function _renderJDRedFlags(text, hostId) {
  const host = document.getElementById(hostId);
  if (!host || !window.scanJDRedFlags) return;
  if (!text || text.trim().length < 30) { host.replaceChildren(); return; }
  const r = scanJDRedFlags(text);
  if (!r.flags.length) {
    host.innerHTML = '<div style="display:flex;align-items:center;gap:6px;padding:8px 12px;background:var(--bg-2);border:1px solid var(--border);border-radius:10px;font-size:12px;color:var(--muted);">' +
      '<span style="color:#4ade80;font-size:16px;">&#10003;</span> No red flags detected in this job description.</div>';
    return;
  }
  const sevColor = { red: '#ef4444', yellow: '#eab308' };
  const sevLabel = { red: 'Red flag', yellow: 'Caution' };
  const catIcons = { culture: '🏢', turnover: '🔄', compensation: '💰', scope: '📋', discrimination: '⚠️', unrealistic: '🎯' };
  const cards = r.flags.map(f =>
    '<div style="display:flex;gap:10px;padding:10px 12px;background:var(--bg-2);border:1px solid var(--border);border-radius:8px;">' +
      '<div style="flex-shrink:0;font-size:18px;">' + (catIcons[f.category] || '⚠️') + '</div>' +
      '<div style="min-width:0;">' +
        '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">' +
          '<span style="font-size:10px;font-weight:700;text-transform:uppercase;color:' + (sevColor[f.severity] || '#eab308') + ';letter-spacing:.5px;">' + (sevLabel[f.severity] || 'Note') + '</span>' +
          '<span style="font-size:13px;font-weight:600;color:var(--fg);">' + esc(f.title) + '</span>' +
        '</div>' +
        '<div style="font-size:12px;color:var(--muted);margin-top:2px;line-height:1.5;">' + esc(f.detail) + '</div>' +
        (f.quote ? '<div style="font-size:11px;color:var(--muted);opacity:.7;margin-top:4px;font-style:italic;">\"' + esc(f.quote) + '\"</div>' : '') +
      '</div>' +
    '</div>'
  ).join('');
  const scoreColor = r.score >= 70 ? '#4ade80' : r.score >= 40 ? '#eab308' : '#ef4444';
  host.innerHTML =
    '<div style="border:1px solid var(--border);border-radius:12px;overflow:hidden;">' +
      '<div style="display:flex;align-items:center;justify-content:space-between;padding:10px 14px;background:var(--bg-2);border-bottom:1px solid var(--border);">' +
        '<div style="font-size:13px;font-weight:700;color:var(--fg);">JD Red Flag Scanner</div>' +
        '<div style="display:flex;align-items:center;gap:6px;">' +
          '<span style="font-size:11px;color:var(--muted);">Trust score</span>' +
          '<span style="font-size:14px;font-weight:700;color:' + scoreColor + ';">' + r.score + '/100</span>' +
        '</div>' +
      '</div>' +
      '<div style="display:flex;flex-direction:column;gap:6px;padding:10px 14px;">' + cards + '</div>' +
    '</div>';
}
window._renderJDRedFlags = _renderJDRedFlags;

// ============ LinkedIn Optimizer ============
function renderLinkedIn() {
  return `
    <div class="section-card ai-card ai-card-sky">
      ${_aiHead('sky', 'user', 'LinkedIn Optimizer', 'AI-powered headline and About section, grounded in your resume', 'aiLinkedInGen()', 'Optimize', 'btn-primary')}
      <div class="ai-card-body">
        <div class="form-field">
          <label for="li-role">Target role</label>
          <input id="li-role" placeholder="e.g. Senior Product Manager" value="${esc((resume.personal && resume.personal.summary || '').split(/[,.\n]/)[0].trim().slice(0, 80))}">
        </div>
        <div class="form-field" style="margin-top:10px;">
          <label for="li-headline">Current LinkedIn headline <span style="color:var(--muted);font-weight:400;">(optional)</span></label>
          <input id="li-headline" placeholder="Paste your current headline so we can improve it">
        </div>
        <div class="form-field" style="margin-top:10px;">
          <label for="li-about">Current LinkedIn About <span style="color:var(--muted);font-weight:400;">(optional)</span></label>
          <textarea id="li-about" rows="5" placeholder="Paste your current About section, or leave blank and we'll write one from scratch."></textarea>
        </div>
        <div id="li-result" style="margin-top:18px;"></div>
        ${navRow('modernize','interview')}
      </div>
    </div>`;
}

async function aiLinkedInGen() {
  const role = (document.getElementById('li-role').value || '').trim();
  const headline = (document.getElementById('li-headline').value || '').trim();
  const about = (document.getElementById('li-about').value || '').trim();
  if (!role && !headline && !about) {
    toast('Add your target role or paste your current headline first.', { type: 'warn' });
    document.getElementById('li-role').focus();
    return;
  }
  const host = document.getElementById('li-result');
  host.innerHTML = _aiToolLoading('Crafting your LinkedIn profile...');
  aiLoadingStart();
  try {
    const r = await ai('linkedin', { role, currentHeadline: headline, currentAbout: about, resume: _resumeSnapshot(resume) });
    track('ai_linkedin');
    let html = '<div class="ai-result-box ai-result-sky"><div class="ai-result-label">✦ LinkedIn Optimization</div><div style="padding:14px;">';
    if (r.headline) {
      html += '<div style="margin-bottom:16px;">' +
        '<div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.5px;color:var(--muted);margin-bottom:6px;">Headline</div>' +
        '<div style="background:var(--bg-2);border:1px solid var(--border);border-radius:8px;padding:12px 14px;font-size:14px;font-weight:600;line-height:1.5;">' + esc(r.headline) + '</div>' +
        '<button class="btn btn-ghost btn-xs" style="margin-top:6px;" onclick="navigator.clipboard.writeText(this.previousElementSibling.textContent);toast(\'Headline copied!\',{type:\'success\'})">Copy headline</button>' +
      '</div>';
    }
    if (r.about) {
      html += '<div style="margin-bottom:16px;">' +
        '<div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.5px;color:var(--muted);margin-bottom:6px;">About Section</div>' +
        '<div id="li-about-result" style="background:var(--bg-2);border:1px solid var(--border);border-radius:8px;padding:12px 14px;font-size:13px;line-height:1.7;white-space:pre-wrap;">' + esc(r.about) + '</div>' +
        '<button class="btn btn-ghost btn-xs" style="margin-top:6px;" onclick="navigator.clipboard.writeText(document.getElementById(\'li-about-result\').textContent);toast(\'About section copied!\',{type:\'success\'})">Copy About</button>' +
      '</div>';
    }
    if (r.tips && r.tips.length) {
      html += '<div style="margin-top:12px;">' +
        '<div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.5px;color:var(--muted);margin-bottom:8px;">Profile Tips</div>' +
        '<div style="display:flex;flex-direction:column;gap:6px;">' +
        r.tips.map(t => '<div style="display:flex;gap:8px;align-items:flex-start;padding:8px 10px;background:var(--bg-2);border-radius:8px;border:1px solid var(--border);font-size:12px;line-height:1.5;"><span style="color:#38bdf8;flex-shrink:0;">&#10070;</span><span>' + esc(t) + '</span></div>').join('') +
        '</div></div>';
    }
    html += '</div></div>';
    host.innerHTML = html;
  } catch (e) { if (e.message !== 'Sign up required') { host.replaceChildren(); toast(_aiErrMsg(e), { type: 'error' }); } else host.replaceChildren(); }
  finally { aiLoadingDone(); }
}
window.aiLinkedInGen = aiLinkedInGen;

// ============ Interview Prep ============
function renderInterview() {
  return `
    <div class="section-card ai-card ai-card-amber">
      ${_aiHead('amber', 'chat', 'Interview Prep', 'Practice questions tailored to your resume and target role', 'aiInterviewPrep()', 'Generate Questions', 'btn-primary')}
      <div class="ai-card-body">
        <div class="form-field">
          <label for="iv-role">Role you're interviewing for</label>
          <input id="iv-role" placeholder="e.g. Backend Engineer at Stripe">
        </div>
        <div class="form-field" style="margin-top:10px;">
          <label for="iv-jd">Job description <span style="color:var(--muted);font-weight:400;">(optional, improves relevance)</span></label>
          <textarea id="iv-jd" rows="5" placeholder="Paste the job description for more targeted questions."></textarea>
        </div>
        <div id="iv-result" style="margin-top:18px;"></div>
        ${navRow('linkedin','sixsec')}
      </div>
    </div>`;
}

let _ivQCounter = 0;
function _renderInterviewResult(text) {
  if (!text) return '';
  _ivQCounter = 0;
  const lines = text.split('\n');
  let html = '', inSection = false;
  lines.forEach(line => {
    const trimmed = line.trim();
    if (!trimmed) return;
    const sectionMatch = trimmed.match(/^\[(.+)\]$/);
    if (sectionMatch) {
      if (inSection) html += '</div>';
      html += '<div style="margin-top:16px;"><div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.5px;color:var(--accent);margin-bottom:8px;">' + esc(sectionMatch[1]) + '</div>';
      inSection = true;
      return;
    }
    const qMatch = trimmed.match(/^(\d+)\.\s+(.+)/);
    if (qMatch) {
      const qId = 'iv-q-' + (++_ivQCounter);
      const qText = qMatch[2];
      html += '<div style="background:var(--bg-2);border:1px solid var(--border);border-radius:10px;padding:12px 14px;margin-bottom:8px;" id="' + qId + '">' +
        '<div style="display:flex;gap:8px;align-items:flex-start;">' +
          '<span style="flex-shrink:0;width:22px;height:22px;border-radius:50%;background:var(--accent);color:#fff;display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:700;">' + esc(qMatch[1]) + '</span>' +
          '<div style="flex:1;font-size:13px;font-weight:600;line-height:1.5;">' + esc(qText) + '</div>' +
          '<button class="btn btn-ghost btn-xs iv-practice-btn" data-qid="' + qId + '" data-q="' + esc(qText) + '" onclick="ivTogglePractice(this.dataset.qid,this.dataset.q)" style="flex-shrink:0;white-space:nowrap;">' + ICON('mic','ico ico-sm') + ' Practice</button>' +
        '</div>' +
        '<div class="iv-practice-zone" id="' + qId + '-zone" style="display:none;"></div>';
      return;
    }
    const tipMatch = trimmed.match(/^Tip:\s*(.+)/);
    if (tipMatch) {
      html += '<div style="margin-top:6px;padding:6px 10px;background:rgba(251,191,36,.08);border-radius:6px;border:1px solid rgba(251,191,36,.2);font-size:12px;color:var(--muted);line-height:1.5;">' +
        '<span style="color:#fbbf24;font-weight:600;">Tip:</span> ' + esc(tipMatch[1]) + '</div></div>';
      return;
    }
    html += '<div style="font-size:12px;color:var(--muted);line-height:1.5;padding:2px 0;">' + esc(trimmed) + '</div>';
  });
  if (inSection) html += '</div>';
  return html;
}

async function aiInterviewPrep() {
  const role = (document.getElementById('iv-role').value || '').trim();
  const jd = (document.getElementById('iv-jd').value || '').trim();
  if (!role) {
    toast('Enter the role you are interviewing for.', { type: 'warn' });
    document.getElementById('iv-role').focus();
    return;
  }
  const host = document.getElementById('iv-result');
  host.innerHTML = _aiToolLoading('Preparing interview questions...');
  aiLoadingStart();
  try {
    const r = await ai('interview', { role, jobDescription: jd, resume: _resumeSnapshot(resume) });
    track('ai_interview');
    const body = typeof r === 'string' ? r : (r && r.text) || '';
    host.innerHTML = '<div class="ai-result-box ai-result-amber"><div class="ai-result-label">✦ Interview Questions</div><div style="padding:14px;">' +
      _renderInterviewResult(body) + '</div></div>';
  } catch (e) { if (e.message !== 'Sign up required') { host.replaceChildren(); toast(_aiErrMsg(e), { type: 'error' }); } else host.replaceChildren(); }
  finally { aiLoadingDone(); }
}
window.aiInterviewPrep = aiInterviewPrep;

// ---- Interview Practice Mode ----
function ivTogglePractice(qId, questionText) {
  const zone = document.getElementById(qId + '-zone');
  if (!zone) return;
  if (zone.style.display !== 'none') { zone.style.display = 'none'; return; }
  zone.style.display = 'block';
  if (zone.dataset.init) return;
  zone.dataset.init = '1';
  zone.innerHTML =
    '<div style="margin-top:10px;">' +
      '<textarea id="' + qId + '-ans" rows="5" placeholder="Type your answer here. Use STAR format: Situation, Task, Action, Result." style="width:100%;box-sizing:border-box;"></textarea>' +
      '<div style="display:flex;gap:8px;align-items:center;margin-top:8px;">' +
        '<button class="btn btn-primary btn-sm" data-qid="' + esc(qId) + '" data-q="' + esc(questionText) + '" onclick="ivSubmitAnswer(this.dataset.qid,this.dataset.q)">' + ICON('sparkle','ico ico-sm') + ' Score my answer</button>' +
        '<span style="font-size:11px;color:var(--muted);">AI will evaluate structure, impact, and clarity</span>' +
      '</div>' +
      '<div id="' + qId + '-fb" style="margin-top:12px;"></div>' +
    '</div>';
}
window.ivTogglePractice = ivTogglePractice;

async function ivSubmitAnswer(qId, questionText) {
  const ta = document.getElementById(qId + '-ans');
  const answer = (ta && ta.value || '').trim();
  if (!answer) { toast('Write your answer first.', { type: 'warn' }); if (ta) ta.focus(); return; }
  const role = (document.getElementById('iv-role').value || '').trim() || 'the target role';
  const fb = document.getElementById(qId + '-fb');
  if (!fb) return;
  fb.innerHTML = _aiToolLoading('Scoring your answer...');
  aiLoadingStart();
  try {
    const r = await ai('interview-feedback', { question: questionText, answer, role });
    track('ai_interview_practice');
    fb.innerHTML = _renderFeedbackResult(r);
  } catch (e) {
    if (e.message !== 'Sign up required') {
      fb.replaceChildren();
      toast(_aiErrMsg(e), { type: 'error' });
    } else fb.replaceChildren();
  } finally { aiLoadingDone(); }
}
window.ivSubmitAnswer = ivSubmitAnswer;

function _renderFeedbackResult(r) {
  if (!r) return '';
  const score = typeof r.score === 'number' ? r.score : 50;
  const color = score >= 80 ? '#22c55e' : score >= 60 ? '#f59e0b' : '#ef4444';
  const band = score >= 90 ? 'Excellent' : score >= 70 ? 'Strong' : score >= 50 ? 'Needs work' : 'Major gaps';

  let html = '<div style="border:1px solid var(--border);border-radius:10px;overflow:hidden;">';
  // Score header
  html += '<div style="display:flex;align-items:center;gap:14px;padding:14px 16px;background:var(--bg-2);border-bottom:1px solid var(--border);">';
  html += '<div style="position:relative;width:52px;height:52px;flex-shrink:0;">' +
    '<svg viewBox="0 0 36 36" style="width:52px;height:52px;transform:rotate(-90deg);">' +
      '<circle cx="18" cy="18" r="15.9" fill="none" stroke="var(--border)" stroke-width="3"/>' +
      '<circle cx="18" cy="18" r="15.9" fill="none" stroke="' + color + '" stroke-width="3" stroke-dasharray="' + score + ' 100" stroke-linecap="round"/>' +
    '</svg>' +
    '<span style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:14px;font-weight:700;color:' + color + ';">' + score + '</span>' +
  '</div>';
  html += '<div><div style="font-size:14px;font-weight:600;">' + band + '</div>';
  if (r.feedback) html += '<div style="font-size:12px;color:var(--muted);line-height:1.5;margin-top:2px;">' + esc(typeof r.feedback === 'string' ? r.feedback.split('\n')[0] : r.feedback) + '</div>';
  html += '</div></div>';

  // Breakdown bars
  if (r.breakdown) {
    html += '<div style="padding:12px 16px;display:flex;flex-direction:column;gap:8px;">';
    var dims = [['Structure (STAR)', r.breakdown.structure], ['Impact & results', r.breakdown.impact], ['Clarity', r.breakdown.clarity]];
    dims.forEach(function(d) {
      var v = typeof d[1] === 'number' ? d[1] : 50;
      var c = v >= 80 ? '#22c55e' : v >= 60 ? '#f59e0b' : '#ef4444';
      html += '<div>' +
        '<div style="display:flex;justify-content:space-between;font-size:11px;font-weight:600;margin-bottom:3px;">' +
          '<span>' + d[0] + '</span><span style="color:' + c + ';">' + v + '/100</span>' +
        '</div>' +
        '<div style="height:5px;border-radius:3px;background:var(--border);overflow:hidden;">' +
          '<div style="height:100%;width:' + v + '%;background:' + c + ';border-radius:3px;transition:width .4s ease;"></div>' +
        '</div></div>';
    });
    html += '</div>';
  }

  // Strengths & improvements
  var feedback = typeof r.feedback === 'string' ? r.feedback : '';
  var strengths = [], improvements = [];
  feedback.split('\n').forEach(function(line) {
    var t = line.trim();
    if (t.match(/^[✓]\s/)) strengths.push(t.slice(2));
    else if (t.match(/^[→]\s/) || t.match(/^->\s/)) improvements.push(t.slice(2).trim() || t.slice(3));
  });
  if (strengths.length) {
    html += '<div style="padding:0 16px 8px;"><div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.5px;color:#22c55e;margin-bottom:6px;">Strengths</div>';
    strengths.forEach(function(s) {
      html += '<div style="display:flex;gap:6px;align-items:flex-start;font-size:12px;line-height:1.5;margin-bottom:4px;"><span style="color:#22c55e;flex-shrink:0;">&#10003;</span><span>' + esc(s) + '</span></div>';
    });
    html += '</div>';
  }
  if (improvements.length) {
    html += '<div style="padding:0 16px 12px;"><div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.5px;color:#f59e0b;margin-bottom:6px;">Improvements</div>';
    improvements.forEach(function(s) {
      html += '<div style="display:flex;gap:6px;align-items:flex-start;font-size:12px;line-height:1.5;margin-bottom:4px;"><span style="color:#f59e0b;flex-shrink:0;">&#8594;</span><span>' + esc(s) + '</span></div>';
    });
    html += '</div>';
  }

  html += '</div>';
  return html;
}

// Coerce whatever /ai/parse returns into the exact shape the editor renders, so
// a malformed AI response (skills as array/string, missing categories, non-array
// sections) can't throw inside renderSkills/renderExperience/renderCustomize.
function _normalizeImported(raw) {
  const base = structuredClone(DEFAULT_RESUME);
  if (!raw || typeof raw !== 'object') return base;
  if (raw.personal && typeof raw.personal === 'object') Object.assign(base.personal, raw.personal);
  for (const k of ['experience','education','projects','certifications','awards','leadership','volunteer','publications']) {
    if (Array.isArray(raw[k])) base[k] = raw[k];
  }
  // skills: accept {categories:[...]}, a bare array, or a comma/pipe string.
  let cats = null;
  if (raw.skills && Array.isArray(raw.skills.categories)) cats = raw.skills.categories;
  else if (Array.isArray(raw.skills)) cats = [{ name: 'All', items: raw.skills }];
  else if (typeof raw.skills === 'string') cats = [{ name: 'All', items: raw.skills.split(/[,|]/).map(s => s.trim()).filter(Boolean) }];
  if (cats) base.skills = { categories: cats.map(c => ({ name: (c && c.name) || 'All', items: Array.isArray(c && c.items) ? c.items : [] })) };
  // Import replaces CONTENT only, preserve the user's template/styling, version history,
  // and any custom sections so re-importing to refresh content doesn't wipe all that.
  if (resume && typeof resume === 'object') {
    if (resume.customize) base.customize = resume.customize;
    if (Array.isArray(resume.versions)) base.versions = resume.versions;
    if (resume.tailor) base.tailor = resume.tailor;
    const metas = (base.customize && Array.isArray(base.customize.customSections)) ? base.customize.customSections : [];
    metas.forEach(m => { if (m && m.key && Array.isArray(resume[m.key])) base[m.key] = resume[m.key]; });
  }
  return base;
}

// Parse pasted resume text with AI. Accepts optional text (the onboarding overlay passes
// its own textarea value); otherwise reads the import modal's field. Returns true on a
// successful parse so callers (the onboarding flow) can react.
async function importResume(optText) {
  const text = (typeof optText === 'string' ? optText : document.getElementById('import-text').value) || '';
  if (!text.trim()) { toast('Paste some text first', { type: 'warn' }); return false; }
  if (typeof optText !== 'string') closeModal('import');
  aiLoading('Parsing your resume with AI…');
  let ok = false;
  try {
    const r = await ai('parse', { text });
    if (r.resume) {
      resume = _normalizeImported(r.resume);
      save(); goSection('personal');
      toast('Resume imported', { type: 'success' });
      track('resume_import');
      ok = true;
    } else {
      toast('Could not parse resume, try cleaning up the text and re-importing', { type: 'error', duration: 4500 });
    }
  } catch(e) { toast(_aiErrMsg(e), { type: 'error' }); }
  finally { aiLoadingDone(); }
  setTimeout(_maybeAutoScore, 600);
  return ok;
}

// Import from LinkedIn — opens OAuth popup, fetches profile, passes to importResume
async function importFromLinkedIn() {
  const CFG = window.HIREFLOW_CONFIG || {};
  const clientId = CFG.LINKEDIN_CLIENT_ID;
  if (!clientId) { toast('LinkedIn import not configured', { type: 'warn' }); return; }
  
  const redirectUri = `${CFG.API_URL}/auth/linkedin/callback`;
  const state = btoa(JSON.stringify({ ts: Date.now() }));
  const scope = 'openid profile email';
  const authUrl = `https://www.linkedin.com/oauth/v2/authorization?response_type=code&client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}&state=${encodeURIComponent(state)}&scope=${encodeURIComponent(scope)}`;
  
  // Open popup
  const popup = window.open(authUrl, 'linkedin-import', 'width=600,height=700');
  if (!popup) { toast('Popup blocked. Allow popups for appliohq.com', { type: 'warn' }); return; }
  
  // Wait for callback message
  return new Promise((resolve) => {
    const listener = (event) => {
      if (event.origin !== CFG.API_URL.replace(/^https?:\/\//, 'https://')) return;
      if (event.data?.type === 'linkedin-import') {
        window.removeEventListener('message', listener);
        popup.close();
        if (event.data.error) { toast(event.data.error, { type: 'error' }); resolve(false); }
        else { importResume(event.data.profileText).then(resolve); }
      }
    };
    window.addEventListener('message', listener);
    
    // Timeout after 3 min
    setTimeout(() => {
      window.removeEventListener('message', listener);
      if (!popup.closed) { popup.close(); toast('LinkedIn import timed out', { type: 'warn' }); resolve(false); }
    }, 180000);
  });
}

// ======================================================================
// One-time "instant score" aha
// Auto-runs a FREE ATS score the moment a real resume exists (imported, loaded, or built),
// then reveals it. This is the activation hook: it guarantees every user sees a concrete AI
// result instead of leaving without ever using a feature. The backend grants the first score
// free (no trial spent); ai() skips its gates for it; and it can only ever fire once.
// ======================================================================
let _autoScoreRunning = false, _autoScoreTimer = null;

// Debounced trigger for people building manually: waits for a typing pause and never fires
// while an input is focused, so it can't interrupt someone mid-sentence.
function _scheduleAutoScore() {
  if (IS_ANON || (resume && resume._autoScored)) return;
  clearTimeout(_autoScoreTimer);
  _autoScoreTimer = setTimeout(function () {
    const a = document.activeElement;
    if (a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.isContentEditable)) return;
    _maybeAutoScore();
  }, 3000);
}

function _autoScoreEligible() {
  if (IS_ANON) return false;                              // AI needs an account; anon gets the signup nudge instead
  if (_autoScoreRunning || (resume && resume._autoScored)) return false;
  try { if (localStorage.getItem('hf_seen_score')) return false; } catch (_) {}
  // Need a resume substantial enough for a meaningful score: some identity + at least one role.
  const p = (resume && resume.personal) || {};
  const hasName = ((p.fullName || p.name || '').trim().length > 1);
  const hasExp = Array.isArray(resume.experience) && resume.experience.length > 0;
  return hasName && hasExp;
}

async function _maybeAutoScore() {
  if (!_autoScoreEligible()) return;
  _autoScoreRunning = true;
  try {
    const r = await ai('ats', { resume, auto: true });   // backend: first score is free, no trial spent
    resume._autoScored = true; save();
    try { localStorage.setItem('hf_seen_score', '1'); } catch (_) {}
    if (r && Number.isFinite(+r.score)) {
      AI_RESULTS.ats = { score: +r.score, ts: Date.now() };
      try { localStorage.setItem('hf_ai_results', JSON.stringify(AI_RESULTS)); } catch (_) {}
      if (window.renderHealthBadge) window.renderHealthBadge();
      _showScoreReveal(r);
    }
  } catch (_) {
    // Offline / declined / out of daily cap: never nag. Mark attempted so we don't loop.
    if (resume) { resume._autoScored = true; try { save(); } catch (_) {} }
  } finally { _autoScoreRunning = false; }
}

function _showScoreReveal(r) {
  const score = Math.max(0, Math.min(100, Math.round(+r.score || 0)));
  const color = score >= 70 ? '#22c55e' : score >= 50 ? '#f59e0b' : '#ef4444';
  const label = score >= 70 ? 'Strong start' : score >= 50 ? 'Solid, with room to grow' : 'Needs some work';
  const issues = (Array.isArray(r.issues) ? r.issues : []).filter(Boolean).slice(0, 3);
  const circ = 2 * Math.PI * 52;
  const off = circ * (1 - score / 100);
  const showFeedback = typeof r.feedback === 'string' && r.feedback.trim() && r.feedback.trim()[0] !== '{';
  const old = document.getElementById('score-reveal'); if (old) old.remove();
  const el = document.createElement('div');
  el.id = 'score-reveal';
  el.className = 'score-reveal-backdrop';
  el.innerHTML =
    '<div class="score-reveal-card" role="dialog" aria-label="Your ATS score">' +
      '<button class="score-reveal-x" aria-label="Close" onclick="_closeScoreReveal()">&times;</button>' +
      '<div class="score-reveal-eyebrow">' + ICON('sparkle', 'ico ico-sm') + ' Your resume’s ATS score</div>' +
      '<div class="score-reveal-ring">' +
        '<svg viewBox="0 0 120 120" width="132" height="132" aria-hidden="true">' +
          '<circle cx="60" cy="60" r="52" fill="none" stroke="rgba(148,163,184,.18)" stroke-width="10"/>' +
          '<circle id="sr-ring" cx="60" cy="60" r="52" fill="none" stroke="' + color + '" stroke-width="10" stroke-linecap="round" stroke-dasharray="' + circ.toFixed(1) + '" stroke-dashoffset="' + circ.toFixed(1) + '" transform="rotate(-90 60 60)" style="transition:stroke-dashoffset 1s cubic-bezier(.2,.7,.2,1);"/>' +
        '</svg>' +
        '<div class="score-reveal-num"><span id="sr-num" style="color:' + color + ';">0</span><span class="score-reveal-den">/100</span></div>' +
      '</div>' +
      '<div class="score-reveal-label" style="color:' + color + ';">' + esc(label) + '</div>' +
      (showFeedback ? '<p class="score-reveal-feedback">' + esc(r.feedback.trim()) + '</p>' : '') +
      (issues.length
        ? '<div class="score-reveal-fixes"><div class="srf-title">Top fixes to raise your score</div><ul>' +
            issues.map(function (i) { return '<li>' + ICON('arrowRight', 'ico ico-sm') + '<span>' + esc(i) + '</span></li>'; }).join('') +
          '</ul></div>'
        : '') +
      '<button class="btn btn-primary btn-block score-reveal-cta" onclick="_closeScoreReveal()">Let’s improve it ' + ICON('arrowRight', 'ico ico-sm') + '</button>' +
      '<div class="score-reveal-note">Free instant score · no credit card needed</div>' +
    '</div>';
  document.body.appendChild(el);
  requestAnimationFrame(function () {
    el.classList.add('show');
    const ring = document.getElementById('sr-ring'); if (ring) ring.style.strokeDashoffset = off.toFixed(1);
    const numEl = document.getElementById('sr-num');
    const t0 = performance.now(), dur = 950;
    (function tick(t) {
      const k = Math.min(1, (t - t0) / dur);
      const eased = 1 - Math.pow(1 - k, 3);
      if (numEl) numEl.textContent = Math.round(eased * score);
      if (k < 1) requestAnimationFrame(tick);
    })(t0);
  });
}
function _closeScoreReveal() {
  const el = document.getElementById('score-reveal'); if (!el) return;
  el.classList.remove('show');
  setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 260);
}

// Deep link from the Job Tracker: editor?section=tailor&job=<id> opens the AI Tailor with
// that job's saved posting pre-loaded, so a tracked job is one tap from a tailored resume.
// This is the retention loop: every application is a reason to come back and tailor.
// Returns true if it navigated (so the caller can skip other first-load popups).
function _maybeDeepLinkTailor() {
  let params; try { params = new URLSearchParams(location.search); } catch (_) { return false; }
  const section = params.get('section');
  const jobId = params.get('job');
  if (!section && !jobId) return false;
  let jobLabel = '';
  if (jobId) {
    try {
      const jobs = JSON.parse(localStorage.getItem('hf_jobs') || '[]');
      const j = Array.isArray(jobs) ? jobs.find(x => String(x.id) === String(jobId)) : null;
      if (j) {
        jobLabel = [j.title, j.company].filter(Boolean).join(' at ');
        if (j.jd && String(j.jd).trim()) {
          resume.tailor = resume.tailor || { jobDescription: '', tailoredSummary: '' };
          resume.tailor.jobDescription = String(j.jd);
          save();
        }
      }
    } catch (_) {}
  }
  const target = (section && SECTION_INFO[section]) ? section : (jobId ? 'tailor' : null);
  try { history.replaceState(null, '', 'editor'); } catch (_) {}   // don't re-trigger on refresh
  if (!target) return false;
  nextSection(target);
  if (target === 'tailor') {
    const hasJd = resume.tailor && (resume.tailor.jobDescription || '').trim();
    setTimeout(function () {
      toast(hasJd
        ? ('Loaded the posting' + (jobLabel ? ' for ' + jobLabel : '') + '. Click "Tailor with AI" to rewrite your resume for it.')
        : 'Paste the job posting, then "Tailor with AI" matches your resume to it.',
        { type: 'info', duration: 6000 });
    }, 500);
  }
  return true;
}


// ── Drag-to-reorder wiring ──
function _bindDragReorder() {
  var items = document.querySelectorAll('.drag-item');
  var dragSrc = null;
  items.forEach(function(item) {
    item.addEventListener('dragstart', function(e) {
      dragSrc = item;
      setTimeout(function(){ item.classList.add('dragging'); }, 0);
      e.dataTransfer.effectAllowed = 'move';
    });
    item.addEventListener('dragend', function() {
      item.classList.remove('dragging');
      document.querySelectorAll('.drag-item').forEach(function(i){ i.classList.remove('drag-over'); });
      dragSrc = null;
    });
    item.addEventListener('dragover', function(e) {
      e.preventDefault(); e.dataTransfer.dropEffect = 'move';
      if (item !== dragSrc) {
        document.querySelectorAll('.drag-item').forEach(function(i){ i.classList.remove('drag-over'); });
        item.classList.add('drag-over');
      }
    });
    item.addEventListener('drop', function(e) {
      e.preventDefault();
      if (!dragSrc || dragSrc === item) return;
      var key = dragSrc.dataset.dragKey;
      var fromIdx = +dragSrc.dataset.dragIdx;
      var toIdx   = +item.dataset.dragIdx;
      if (key !== item.dataset.dragKey) return;
      var arr = resume[key];
      var moved = arr.splice(fromIdx, 1)[0];
      arr.splice(toIdx, 0, moved);
      save(); renderMain();
    });
  });
}

// ============ Mobile drawer helpers ============
function _toggleSidebar() {
  const sb = document.getElementById('app-sidebar');
  const ov = document.getElementById('mob-overlay');
  const rp = document.querySelector('.right-panel');
  const isOpen = sb.classList.toggle('mob-open');
  if (isOpen) { rp && rp.classList.remove('mob-open'); }
  ov.classList.toggle('open', isOpen);
}
function _togglePreview() {
  const rp = document.querySelector('.right-panel');
  const ov = document.getElementById('mob-overlay');
  const sb = document.getElementById('app-sidebar');
  const isOpen = rp.classList.toggle('mob-open');
  if (isOpen) { sb && sb.classList.remove('mob-open'); }
  ov.classList.toggle('open', isOpen);
}
function _closeMobileDrawers() {
  document.getElementById('app-sidebar')?.classList.remove('mob-open');
  document.querySelector('.right-panel')?.classList.remove('mob-open');
  document.getElementById('mob-overlay')?.classList.remove('open');
}

// ── Template hover zoom ──
(function () {
  const popup = document.createElement('div');
  popup.id = 'template-zoom-popup';
  popup.innerHTML = '<div class="tzp-inner"><div class="tzp-thumb" id="tzp-thumb"></div><div class="tzp-name" id="tzp-name"></div><div class="tzp-hint">Click to select</div></div>';
  document.body.appendChild(popup);

  let hideTimer, showTimer;
  document.addEventListener('mouseover', function (e) {
    const card = e.target.closest('.template-card');
    if (!card) return;
    clearTimeout(hideTimer);
    showTimer = setTimeout(() => {
      const tid = card.querySelector('[onclick]')?.getAttribute('onclick')?.match(/selectTemplate\('([^']+)'\)/)?.[1];
      if (!tid) return;
      const thumb = TEMPLATE_THUMBS[tid];
      const name  = TEMPLATE_DEFS.find(t => t.id === tid)?.name || tid;
      document.getElementById('tzp-thumb').innerHTML = thumb || '';
      document.getElementById('tzp-name').textContent = name;
      const r = card.getBoundingClientRect();
      popup.style.top  = (r.top + window.scrollY - 8) + 'px';
      popup.style.left = (r.right + window.scrollX + 12) + 'px';
      popup.classList.add('active');
    }, 300);
  });
  document.addEventListener('mouseout', function (e) {
    const card = e.target.closest('.template-card');
    if (!card) return;
    clearTimeout(showTimer);
    hideTimer = setTimeout(() => popup.classList.remove('active'), 120);
  });
  popup.addEventListener('mouseenter', () => clearTimeout(hideTimer));
  popup.addEventListener('mouseleave', () => { hideTimer = setTimeout(() => popup.classList.remove('active'), 120); });
})();

// ============ Boot ============
// ---- First-signup welcome screen (plays once) ----
// Funnel from the free ATS checker: it stashes the resume the visitor pasted, so on
// their first editor load we pre-fill the import box and run the free AI import
// automatically. They land on a resume already built from what they pasted, instead
// of a blank editor, the single highest-intent onboarding path.
function _maybePendingImport() {
  let pending = '';
  try { pending = localStorage.getItem('hf_pending_import') || ''; } catch (e) {}
  if (!pending.trim()) return;
  try { localStorage.removeItem('hf_pending_import'); localStorage.removeItem('hf_pending_jd'); } catch (e) {}
  const ta = document.getElementById('import-text');
  if (!ta) return;
  ta.value = pending;
  if (typeof openModal === 'function') openModal('import');
  setTimeout(function () { if (typeof importResume === 'function') importResume(); }, 350);
}

// Pending-handoff pickup for the two guest tool flows (bullet examples and
// summary generator). Rules:
//   * 15-minute TTL so a stale stash from weeks ago never ambushes an edit.
//   * Never overwrite an existing resume field -- only fill when the target
//     is empty. The alternative (merging) risks clobbering a returning
//     user's real work.
//   * Always clear the key on consume OR expiry, including on skip paths,
//     so we never re-trigger.
const _PENDING_HANDOFF_TTL_MS = 15 * 60 * 1000;
function _readPendingHandoff(key) {
  let raw = '';
  try { raw = localStorage.getItem(key) || sessionStorage.getItem(key) || ''; } catch (e) {}
  if (!raw) return null;
  // Always clear so we don't keep trying.
  try { localStorage.removeItem(key); sessionStorage.removeItem(key); } catch (e) {}
  let obj = null;
  try { obj = JSON.parse(raw); } catch (e) { return null; }
  if (!obj || typeof obj !== 'object') return null;
  if (!obj.ts || (Date.now() - Number(obj.ts) > _PENDING_HANDOFF_TTL_MS)) return null;
  return obj;
}
function _maybePendingHandoff() {
  if (!resume) return;
  // Bullet handoff: append as the description of the first experience entry
  // ONLY when that entry has no description yet. If no experience rows
  // exist, create a blank one so the bullet has a home, but never modify
  // other fields. Does not trigger on full accounts with real experience text.
  var bulletObj = _readPendingHandoff('hf_pending_bullet');
  if (bulletObj && bulletObj.bullet) {
    try {
      if (!Array.isArray(resume.experience)) resume.experience = [];
      if (!resume.experience.length) {
        resume.experience.push({ title: '', company: '', start: '', end: '', location: '', description: '' });
      }
      var first = resume.experience[0];
      if (first && !String(first.description || '').trim()) {
        first.description = String(bulletObj.bullet).slice(0, 2000);
        save();
        if (typeof toast === 'function') toast('Bullet added from your library', { type: 'success' });
      }
    } catch (e) {}
  }
  // Summary handoff: fill resume.personal.summary ONLY when currently empty.
  // Format: "<Role> with <exp> of experience. <strengths>". A tag line the
  // user can edit before continuing; we never silently keep or send it.
  var sumObj = _readPendingHandoff('hf_pending_summary');
  if (sumObj && sumObj.role) {
    try {
      if (!resume.personal || typeof resume.personal !== 'object') resume.personal = {};
      if (!String(resume.personal.summary || '').trim()) {
        var parts = [];
        var r = String(sumObj.role || '').slice(0, 200).trim();
        var e = String(sumObj.exp || '').slice(0, 20).trim();
        var s = String(sumObj.strengths || '').slice(0, 2000).trim();
        if (r) parts.push(r + (e ? ' with ' + e + ' of experience' : ''));
        if (s) parts.push(s);
        if (parts.length) {
          resume.personal.summary = parts.join('. ').replace(/\.{2,}/g, '.');
          save();
          if (typeof toast === 'function') toast('Summary draft loaded', { type: 'success' });
        }
      }
    } catch (ex) {}
  }
}

// One-time cloud hydrate: on a fresh device or after cleared storage, the local
// working copy is empty even though a saved resume exists in the cloud. Pull it
// so the user doesn't see a blank editor and overwrite their real resume. We only
// do this when there was NO local resume, so unsaved local edits are never clobbered.
async function _hydrateFromCloud() {
  if (IS_ANON) return;   // nothing in the cloud for anonymous users
  try {
    const r = await fetch(API + '/resume', { headers: { Authorization: 'Bearer ' + TOKEN } });
    if (!r.ok) return;
    const data = await r.json();
    if (!(data && data.resume && typeof data.resume === 'object')) return;
    const cloud = _normalizeResume(data.resume);
    const localTs = Number(resume && resume.updatedAt) || 0;
    const cloudTs = Number(cloud.updatedAt) || 0;
    // Adopt the cloud copy when there's no local resume at all, OR when the cloud was
    // saved more recently than this device's local copy (edited on another device).
    // Same-device local is always >= cloud, so this never clobbers newer local edits,
    // which was the cross-device data-loss bug (stale local overwriting a newer cloud).
    if (!HAD_LOCAL_RESUME || cloudTs > localTs) {
      const adopting = HAD_LOCAL_RESUME && cloudTs > localTs;
      resume = cloud;
      localStorage.setItem('hf_resume', JSON.stringify(resume));
      if (adopting && typeof toast === 'function') toast('Loaded the latest version of your resume from another device.', { type: 'info', duration: 4000 });
    }
  } catch (_) { /* offline / transient, keep the local copy */ }
}

(async () => {
  // First-run onboarding (js/onboarding.js) now owns the welcome + import-first flow for
  // new users (no hf_onboarded). The old welcome overlay is retired.
  await loadCurrentUser();
  if (typeof loadCurrentProfile === 'function') await loadCurrentProfile();
  await _hydrateFromCloud();
  _ensureCustomSections();
  hydrate();
  renderCustomNav();
  // Apply a chosen template: editor?tpl=<id> from a template page, or hf_signup_tpl
  // persisted through signup. A guest-locked choice stays pending until they sign up.
  var _urlTpl = null;
  try { _urlTpl = new URLSearchParams(location.search).get('tpl'); } catch (_) {}
  var _signupTpl = _urlTpl || localStorage.getItem('hf_signup_tpl');
  if (_urlTpl) {
    window._editorUrlTpl = _urlTpl;   // template-picker.js may run after the URL is cleaned
    try { var _tq = new URLSearchParams(location.search); _tq.delete('tpl'); var _tqs = _tq.toString(); history.replaceState(null, '', 'editor' + (_tqs ? '?' + _tqs : '')); } catch (_) {}
  }
  if (_signupTpl) {
    var _tplDef = TEMPLATE_DEFS.find(function (t) { return t.id === _signupTpl; });
    if (_tplDef && !_tplLocked(_signupTpl)) {
      localStorage.removeItem('hf_signup_tpl');
      resume.template = _signupTpl;
      save();
    } else if (_tplDef) {
      try { localStorage.setItem('hf_signup_tpl', _signupTpl); } catch (_) {}
      if (_urlTpl && typeof toast === 'function') toast(_tplDef.name + ' needs a free account. We will apply it when you sign up; meanwhile you can build in Harvard or Modern.', { type: 'info', duration: 6000 });
    } else {
      localStorage.removeItem('hf_signup_tpl');
    }
  }
  renderMain();
  if (IS_ANON) _initAnonUI();
  // Only auto-open the ATS-funnel import for ALREADY-onboarded users; for brand-new
  // users the mandatory onboarding flow handles their pasted resume on its import step.
  if (localStorage.getItem('hf_onboarded')) _maybePendingImport();
  // Pick up guest-tool handoff keys set on the bullet-examples and
  // summary-generator pages before the user signed up. Runs for anon and
  // signed-in alike; _maybePendingHandoff refuses to overwrite non-empty
  // fields, so returning users never see their work changed. It also fires
  // on dashboard-landing signups where _maybePendingImport is a no-op.
  _maybePendingHandoff();
  // ?resume=<id> deep link from cover-letter / autopilot "Open resume".
  // Runs for anon AND signed-in paths because this init block always does.
  // Must come AFTER _allResumes is finalized by renderMain + any handoff.
  try {
    var _rp = new URLSearchParams(location.search);
    var _rid = _rp.get('resume');
    if (_rid && Array.isArray(_allResumes) && _allResumes.some(function (e) { return e && e.id === _rid; })) {
      // Already active (the usual case from Open resume): don't reload it from
      // the list, which can be older than hf_resume; just open the editor view.
      if (_activeResumeId !== _rid) openResume(_rid);
      else goSection('personal');
      // Strip ?resume= but preserve any other params (e.g. welcome=1).
      _rp.delete('resume');
      var _q = _rp.toString();
      history.replaceState(null, '', 'editor' + (_q ? '?' + _q : ''));
    }
  } catch (_rpErr) {}
  const _deepLinked = _maybeDeepLinkTailor();   // Job Tracker "Tailor resume" deep link
  // Returning users with a real resume get their instant score on load, unless we just
  // deep-linked them into the tailor flow (don't stack a score modal over that).
  if (!_deepLinked) setTimeout(_maybeAutoScore, 1200);

  // Flush the active resume to localStorage before navigating to /export so the
  // export page never reads a stale or cloud-overwritten hf_resume.
  if (!IS_ANON) {
    document.addEventListener('click', e => {
      if (!e.target.closest) return;
      const el = e.target.closest('a[href="/export"], a[href="export"], #btn-export, #rp-export');
      if (!el) return;
      try {
        resume.updatedAt = Date.now();
        localStorage.setItem('hf_resume', JSON.stringify(resume));
        _syncActiveToList();
      } catch (_) {}
    });
  }
})();

// ---- Keyboard shortcuts for editor ----
(function () {
  const _isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
  const MOD = _isMac ? 'metaKey' : 'ctrlKey';

  function isTyping(e) {
    const t = e.target;
    return t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
  }

  function goSectionByNumber(n) {
    const items = document.querySelectorAll('.sidebar-item[data-section]');
    const idx = n - 1;
    if (items[idx]) { items[idx].click(); return true; }
    return false;
  }

  document.addEventListener('keydown', (e) => {
    // Ctrl/Cmd + Shift + Z: dev reset panel (works even when typing)
    if (e[MOD] && e.shiftKey && (e.key === 'z' || e.key === 'Z')) {
      e.preventDefault();
      _toggleDevResetPanel();
      return;
    }

    if (isTyping(e)) return;

    // Cmd/Ctrl + 1-9: jump to sidebar section
    if (e[MOD] && !e.shiftKey && !e.altKey && e.key >= '1' && e.key <= '9') {
      e.preventDefault();
      goSectionByNumber(parseInt(e.key, 10));
      return;
    }

    // Cmd/Ctrl + S: save
    if (e[MOD] && e.key === 's') {
      e.preventDefault();
      const saveBtn = document.getElementById('btn-save');
      if (saveBtn) saveBtn.click();
      return;
    }

    // Cmd/Ctrl + E: export
    if (e[MOD] && e.key === 'e') {
      e.preventDefault();
      const exportBtn = document.getElementById('btn-export') || document.getElementById('rp-export');
      if (exportBtn) exportBtn.click();
      return;
    }

    // / (slash): open command palette
    if (e.key === '/' && !isTyping(e)) {
      e.preventDefault();
      const cmd = document.getElementById('cmd-palette');
      if (cmd) cmd.click();
      return;
    }

    // Escape: close modals/drawers
    if (e.key === 'Escape') {
      const backdrop = document.querySelector('.modal-backdrop.open, .app-dialog-bd.app-dialog-bd-in');
      if (backdrop) backdrop.click();
      const sidebar = document.querySelector('.sidebar.mob-open');
      if (sidebar) sidebar.classList.remove('mob-open');
      const overlay = document.getElementById('sidebar-overlay');
      if (overlay) overlay.classList.remove('show');
      // Also close dev reset panel
      const devPanel = document.getElementById('dev-reset-bd');
      if (devPanel) devPanel.remove();
      return;
    }

  });

  function _toggleDevResetPanel() {
    var old = document.getElementById('dev-reset-bd');
    if (old) { old.remove(); return; }

    var RESETS = [
      { label: 'Replay onboarding flow', desc: 'Clears onboarding flags only. Your resume, jobs, and account stay.', keys: ['hf_onboarded', 'hf_onboarding_answers', 'hf_first_action_done'], set: { 'hf_onboard_new': '1' } },
      { label: 'Replay walkthrough tour', desc: 'Re-shows the guided editor tour on next page load.', keys: ['hf_walkthrough_done'] },
      { label: 'Replay auto-score popup', desc: 'Re-triggers the first-visit resume score.', keys: ['hf_seen_score'] },
      { label: 'Clear AI result cache', desc: 'Forgets cached AI results (tailor, ATS, etc). Resume content stays.', keys: ['hf_ai_results'] },
      { label: 'Clear job tracker', desc: 'Removes all saved jobs from the tracker. Resume stays.', keys: ['hf_jobs', 'hf_jobs_ts'] },
      { label: 'Full fresh-user reset', desc: 'Clears everything EXCEPT your login token and email -- you stay signed in but see the app as a new user.', keys: ['hf_resume', 'hf_resumes', 'hf_active_id', 'hf_jobs', 'hf_jobs_ts', 'hf_profile', 'hf_ai_results', 'hf_welcome', 'hf_onboarded', 'hf_onboarding_answers', 'hf_first_action_done', 'hf_walkthrough_done', 'hf_seen_score', 'hf_seen'], set: { 'hf_onboard_new': '1' } },
    ];

    var bd = document.createElement('div');
    bd.id = 'dev-reset-bd';
    bd.style.cssText = 'position:fixed;inset:0;z-index:9999;background:rgba(8,10,25,.7);display:flex;align-items:center;justify-content:center;padding:20px;';
    var html = '<div style="background:var(--bg-card,#1a1b2e);border:1px solid var(--border);border-radius:12px;max-width:460px;width:100%;padding:20px 24px;max-height:80vh;overflow-y:auto;">' +
      '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px;">' +
        '<h3 style="margin:0;font-size:15px;">Dev reset panel</h3>' +
        '<button id="dev-reset-close" style="background:none;border:none;color:var(--muted);font-size:20px;cursor:pointer;line-height:1;">&times;</button>' +
      '</div>' +
      '<p style="font-size:11px;color:var(--muted);margin:0 0 14px;">Each button snapshots the affected keys before clearing, so you can undo from the console:<br><code style="font-size:10px;">_devResetUndo()</code></p>';

    RESETS.forEach(function(r, i) {
      var isDanger = i === RESETS.length - 1;
      html += '<div style="display:flex;align-items:center;gap:12px;padding:10px 0;' + (i ? 'border-top:1px solid var(--border);' : '') + '">' +
        '<div style="flex:1;min-width:0;"><div style="font-size:13px;font-weight:600;">' + r.label + '</div>' +
        '<div style="font-size:11px;color:var(--muted);line-height:1.4;margin-top:2px;">' + r.desc + '</div></div>' +
        '<button class="btn btn-sm ' + (isDanger ? 'btn-danger' : 'btn-secondary') + '" data-idx="' + i + '" style="flex-shrink:0;white-space:nowrap;">' + (isDanger ? 'Reset' : 'Run') + '</button>' +
      '</div>';
    });
    html += '</div>';
    bd.innerHTML = html;
    document.body.appendChild(bd);

    bd.addEventListener('click', function(e) {
      if (e.target === bd || e.target.id === 'dev-reset-close') { bd.remove(); return; }
      var btn = e.target.closest('button[data-idx]');
      if (!btn) return;
      var r = RESETS[parseInt(btn.dataset.idx, 10)];
      if (!r) return;
      // Snapshot before clearing
      var snap = {};
      r.keys.forEach(function(k) { var v = localStorage.getItem(k); if (v !== null) snap[k] = v; });
      window._devResetSnapshot = snap;
      window._devResetUndo = function() {
        Object.keys(snap).forEach(function(k) { localStorage.setItem(k, snap[k]); });
        if (typeof toast === 'function') toast('Undo applied, reload to take effect.', { type: 'info' });
      };
      // Clear
      r.keys.forEach(function(k) { localStorage.removeItem(k); });
      if (r.set) Object.keys(r.set).forEach(function(k) { localStorage.setItem(k, r.set[k]); });
      bd.remove();
      if (typeof toast === 'function') toast(r.label + ' -- reload to take effect. Undo: _devResetUndo() in console.', { type: 'success', duration: 5000 });
    });
  }
})();

