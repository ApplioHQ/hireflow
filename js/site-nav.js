/* Public site header. The Resources disclosure runs on every page with .nav-dd (home too);
   the mobile menu and scroll behaviour run only on inner pages (.site-nav), since
   js/home.js already drives them on the home page. */
(function () {
  var header = document.querySelector('.home-nav');
  if (!header) return;

  // ----- Resources disclosure: hover/focus opens (CSS), Escape or a click dismisses -----
  var desktop = matchMedia('(min-width: 981px)');
  document.querySelectorAll('.nav-dd').forEach(function (dd) {
    var trigger = dd.querySelector('.nav-dd-trigger');
    var menu = dd.querySelector('.nav-dd-menu');
    if (!trigger || !menu) return;
    menu.removeAttribute('role');
    menu.querySelectorAll('[role="menuitem"]').forEach(function (a) { a.removeAttribute('role'); });
    trigger.removeAttribute('aria-haspopup');
    var hovered = false;
    function isOpen() {
      if (!desktop.matches) return true;
      if (dd.classList.contains('dd-dismissed')) return false;
      return dd.classList.contains('dd-open') || hovered || dd.contains(document.activeElement);
    }
    function sync() { trigger.setAttribute('aria-expanded', isOpen() ? 'true' : 'false'); }
    function close(refocus) {
      dd.classList.remove('dd-open');
      dd.classList.add('dd-dismissed');
      sync();
      if (refocus) trigger.focus();
    }
    trigger.addEventListener('click', function () {
      if (!desktop.matches) return;
      // Hover or focus already shows the menu; a click pins it open, a second click closes it.
      if (dd.classList.contains('dd-open')) close(false);
      else { dd.classList.remove('dd-dismissed'); dd.classList.add('dd-open'); sync(); }
    });
    dd.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && desktop.matches && isOpen()) { e.stopPropagation(); close(true); }
    });
    dd.addEventListener('mouseenter', function () { hovered = true; sync(); });
    dd.addEventListener('mouseleave', function () {
      hovered = false;
      if (!dd.contains(document.activeElement)) dd.classList.remove('dd-dismissed', 'dd-open');
      sync();
    });
    dd.addEventListener('focusin', sync);
    dd.addEventListener('focusout', function () {
      setTimeout(function () {
        if (!dd.contains(document.activeElement)) { if (!hovered) dd.classList.remove('dd-dismissed', 'dd-open'); sync(); }
      }, 0);
    });
    document.addEventListener('click', function (e) {
      if (!dd.contains(e.target) && dd.classList.contains('dd-open')) { dd.classList.remove('dd-open'); sync(); }
    });
    if (desktop.addEventListener) desktop.addEventListener('change', sync);
    sync();
  });

  // ----- Open mobile menu is modal: page content outside the header is inert, the toggle
  // names its action. Follows aria-expanded, so it also covers the home page's own menu code. -----
  var toggle = document.getElementById('nav-hamburger');
  if (toggle && window.MutationObserver) {
    var made = [];
    var applyModal = function () {
      var open = toggle.getAttribute('aria-expanded') === 'true';
      toggle.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
      made.forEach(function (el) { el.inert = false; });
      made = [];
      if (!open) return;
      Array.prototype.forEach.call(document.body.children, function (el) {
        if (el.contains(header) || el.classList.contains('nav-mobile-overlay') || el.inert || el.tagName === 'SCRIPT') return;
        el.inert = true; made.push(el);
      });
    };
    new MutationObserver(applyModal).observe(toggle, { attributes: true, attributeFilter: ['aria-expanded'] });
    // Widening past the mobile breakpoint hides the menu, so close it rather than leave the page inert.
    var wide = matchMedia('(min-width: 981px)');
    var onWide = function () { if (wide.matches && toggle.getAttribute('aria-expanded') === 'true') toggle.click(); };
    if (wide.addEventListener) wide.addEventListener('change', onWide);
    applyModal();
  }

  if (!header.classList.contains('site-nav')) return;

  // ----- Mobile menu -----
  var hamburger = document.getElementById('nav-hamburger');
  var links = document.getElementById('nav-links');
  if (hamburger && links) {
    var overlay = document.createElement('div');
    overlay.className = 'nav-mobile-overlay';
    document.body.appendChild(overlay);
    var setOpen = function (open) {
      hamburger.classList.toggle('open', open);
      links.classList.toggle('nav-open', open);
      overlay.classList.toggle('active', open);
      hamburger.setAttribute('aria-expanded', open ? 'true' : 'false');
      hamburger.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
    };
    hamburger.addEventListener('click', function () {
      var open = !hamburger.classList.contains('open');
      setOpen(open);
      // The links precede the button in DOM order, so move focus into the menu on open.
      if (open) { var first = links.querySelector('a'); if (first) first.focus(); }
    });
    overlay.addEventListener('click', function () { setOpen(false); });
    links.querySelectorAll('a').forEach(function (a) { a.addEventListener('click', function () { setOpen(false); }); });
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape' || !hamburger.classList.contains('open')) return;
      var inMenu = links.contains(document.activeElement);
      setOpen(false);
      if (inMenu || document.activeElement === hamburger || document.activeElement === document.body) hamburger.focus();
    });
    var mq = matchMedia('(max-width: 980px)');
    var onMq = function () { if (!mq.matches) setOpen(false); };
    if (mq.addEventListener) mq.addEventListener('change', onMq);
  }

  // ----- Solid bar on scroll, hide on scroll down (JS fallback without scroll-state queries) -----
  var hasScrollState = window.CSS && CSS.supports && CSS.supports('container-type', 'scroll-state');
  var root = document.documentElement;
  var lastY = 0, ticking = false;
  function setOffset() {
    var b = header.getBoundingClientRect().bottom;
    root.style.setProperty('--site-nav-h', Math.max(0, Math.round(b)) + 'px');
  }
  function onScroll() {
    ticking = false;
    var y = window.scrollY;
    if (y > 20) header.classList.add('home-nav-solid'); else if (y < 6) header.classList.remove('home-nav-solid');
    if (!hasScrollState) {
      var clamped = Math.max(0, Math.min(y, root.scrollHeight - window.innerHeight));
      var delta = clamped - lastY;
      if (Math.abs(delta) > 5) {
        header.classList.toggle('nav-hidden', delta > 0 && clamped > header.offsetHeight);
        lastY = clamped;
      }
    }
    setOffset();
  }
  addEventListener('scroll', function () { if (!ticking) { ticking = true; requestAnimationFrame(onScroll); } }, { passive: true });
  addEventListener('resize', setOffset, { passive: true });
  header.addEventListener('transitionend', setOffset);
  header.addEventListener('focusin', function () { requestAnimationFrame(setOffset); });
  onScroll();
})();
