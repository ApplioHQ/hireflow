/* Single source for the public site header (index.html keeps its own copy with
   in-page anchors). Generators call siteHeader(); scripts/apply-site-header.js
   rewrites hand-maintained pages between the site-header markers. */

const NAV_CSS = '/css/site-nav.css?v=20261229';
const NAV_JS = '/js/site-nav.js?v=20261229';

const ICON = {
  examples: '<path d="M14 3v4a1 1 0 0 0 1 1h4"/><path d="M17 21h-10a2 2 0 0 1 -2 -2v-14a2 2 0 0 1 2 -2h7l5 5v11a2 2 0 0 1 -2 2z"/><path d="M9 17h6"/><path d="M9 13h6"/>',
  tools: '<path d="M7 10h3v-3l-3.5 -3.5a6 6 0 0 1 8 8l6 6a2 2 0 0 1 -3 3l-6 -6a6 6 0 0 1 -8 -8l3.5 3.5"/>',
  guides: '<path d="M3 19a9 9 0 0 1 9 0a9 9 0 0 1 9 0"/><path d="M3 6a9 9 0 0 1 9 0a9 9 0 0 1 9 0"/><path d="M3 6l0 13"/><path d="M12 6l0 13"/><path d="M21 6l0 13"/>',
  salary: '<path d="M3 13a1 1 0 0 1 1 -1h4a1 1 0 0 1 1 1v6a1 1 0 0 1 -1 1h-4a1 1 0 0 1 -1 -1l0 -6"/><path d="M15 9a1 1 0 0 1 1 -1h4a1 1 0 0 1 1 1v10a1 1 0 0 1 -1 1h-4a1 1 0 0 1 -1 -1l0 -10"/><path d="M9 5a1 1 0 0 1 1 -1h4a1 1 0 0 1 1 1v14a1 1 0 0 1 -1 1h-4a1 1 0 0 1 -1 -1l0 -14"/><path d="M4 20h14"/>',
  faq: '<path d="M8 8a3.5 3 0 0 1 3.5 -3h1a3.5 3 0 0 1 3.5 3a3 3 0 0 1 -2 3a3 4 0 0 0 -2 4"/><path d="M12 19l0 .01"/>'
};

const TOP = [
  ['templates', '/resume-templates/', 'Templates'],
  ['ats', '/ats-checker', 'ATS Checker'],
  ['jobs', '/job-search', 'Jobs'],
  ['pricing', '/pricing', 'Pricing']
];
const RESOURCES = [
  ['examples', '/resume-examples/', 'Resume Examples'],
  ['tools', '/tools/', 'Free Tools'],
  ['guides', '/guides/', 'Guides'],
  ['salary', '/salary', 'Salary Data'],
  ['faq', '/#faq', 'FAQ']
];

// Which header section a site path belongs to ('' for none).
function activeFor(rel) {
  const p = rel.replace(/\\/g, '/').replace(/^\/+/, '');
  if (/^resume-templates\//.test(p)) return 'templates';
  if (/^resume-examples\//.test(p)) return 'examples';
  if (/^tools\//.test(p)) return 'tools';
  if (/^guides\//.test(p)) return 'guides';
  if (/^salary\//.test(p)) return 'salary';
  if (p === 'ats-checker.html') return 'ats';
  if (p === 'job-search.html') return 'jobs';
  if (p === 'pricing.html') return 'pricing';
  return '';
}

// The URL a section hub is served at, to decide aria-current="page".
function isHubPath(rel, href) {
  const p = '/' + rel.replace(/\\/g, '/').replace(/^\/+/, '');
  const url = p.replace(/index\.html$/, '').replace(/\.html$/, '');
  const trim = u => u.length > 1 ? u.replace(/\/$/, '') : u;
  return trim(url) === trim(href);
}

function link(key, href, label, active, rel, extra) {
  let attrs = '';
  if (key === active) attrs = rel && isHubPath(rel, href) ? ' aria-current="page"' : ' class="nav-section"';
  return `<a href="${href}"${attrs}${extra || ''}>${label}</a>`;
}

// active: section key from activeFor(); rel: repo-relative path of the page (for aria-current).
function siteHeader({ active = '', rel = '' } = {}) {
  const top = TOP.map(([k, h, l]) => '    ' + link(k, h, l, active, rel)).join('\n');
  const inRes = RESOURCES.some(([k]) => k === active);
  const res = RESOURCES.map(([k, h, l]) => {
    let attrs = '';
    if (k === active) attrs = rel && isHubPath(rel, h) ? ' aria-current="page"' : ' class="nav-section"';
    return `        <a href="${h}"${attrs}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[k]}</svg>${l}</a>`;
  }).join('\n');
  return `<!-- site-header:start -->
<a href="#main-content" class="skip-link">Skip to content</a>
<header class="home-nav site-nav" id="home-nav">
  <div class="home-nav-in">
  <a href="/" class="home-brand"><img src="/logo-mark-64.png" width="32" height="32" alt=""><span>Applio</span></a>
  <nav class="home-nav-links" id="nav-links" aria-label="Primary">
${top}
    <div class="nav-dd${inRes ? ' nav-section' : ''}">
      <button class="nav-dd-trigger" type="button" aria-expanded="false" aria-controls="nav-dd-menu">Resources
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>
      </button>
      <div class="nav-dd-menu" id="nav-dd-menu">
${res}
      </div>
    </div>
    <a href="/login" class="nav-signin-m">Sign in</a>
  </nav>
  <div class="nav-actions">
    <a href="/login" class="btn btn-ghost btn-sm">Sign in</a>
    <a href="/editor" class="btn btn-primary btn-sm">Try It Free</a>
    <button class="nav-hamburger" id="nav-hamburger" type="button" aria-label="Open menu" aria-expanded="false" aria-controls="nav-links">
      <span></span><span></span><span></span>
    </button>
  </div>
  </div>
</header>
<!-- site-header:end -->`;
}

const headAssets = () => `<link rel="stylesheet" href="${NAV_CSS}">`;
const bodyAssets = () => `<script src="${NAV_JS}" defer></script>`;

// In-body sign-up CTAs go to the guest editor. ?tpl= links keep the signup flow
// because only that flow carries the chosen template into the editor.
function rewriteSignupLinks(html) {
  return html.replace(/href="\/?login\?mode=signup(?:&(?:amp;)?template=[\w-]+)?"/g, 'href="/editor"');
}

module.exports = { siteHeader, activeFor, headAssets, bodyAssets, rewriteSignupLinks, NAV_CSS, NAV_JS };
