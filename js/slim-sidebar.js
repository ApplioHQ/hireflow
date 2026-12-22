/* Applio Studio — slim icon sidebar (mockup 1).
   Adds the `app-slim` class to the editor shell so the sidebar collapses to an
   icon rail on desktop (the CSS is gated to >=901px, so the mobile overlay keeps
   full labels). Labels become hover tooltips; completion checks become corner
   badges. Pure presentation — the sidebar items and their click handlers are
   untouched. */
(function () {
  'use strict';
  function apply() {
    var shell = document.querySelector('.app-shell-inner');
    if (shell) shell.classList.add('app-slim');
    var sb = document.querySelector('.sidebar');
    if (!sb || sb.querySelector('.sidebar-pin-btn')) return;
    var pin = document.createElement('button');
    pin.className = 'sidebar-pin-btn';
    pin.setAttribute('aria-label', 'Pin sidebar open');
    pin.setAttribute('title', 'Pin sidebar labels');
    pin.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 4.5l-4 4l-4 1.5l-1.5 1.5l7 7l1.5 -1.5l1.5 -4l4 -4"/><line x1="9" y1="15" x2="4.5" y2="19.5"/><line x1="14.5" y1="4" x2="20" y2="9.5"/></svg>';
    sb.style.position = 'relative';
    sb.appendChild(pin);
    var pinned = false;
    try { pinned = localStorage.getItem('hf_sidebar_pinned') === '1'; } catch (e) {}
    if (pinned) { sb.classList.add('pinned-open'); pin.classList.add('active'); }
    pin.addEventListener('click', function (e) {
      e.stopPropagation();
      pinned = !pinned;
      sb.classList.toggle('pinned-open', pinned);
      pin.classList.toggle('active', pinned);
      pin.setAttribute('aria-label', pinned ? 'Unpin sidebar' : 'Pin sidebar open');
      try { localStorage.setItem('hf_sidebar_pinned', pinned ? '1' : '0'); } catch (e) {}
    });
    pin.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pin.click(); }
    });
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', apply);
  } else {
    apply();
  }
  document.addEventListener('keydown', function (e) {
    if ((e.metaKey || e.ctrlKey) && e.key === '\\') {
      e.preventDefault();
      var pin = document.querySelector('.sidebar-pin-btn');
      if (pin) pin.click();
    }
  });
})();
