// ============ Letter designs ============
// Renders a cover letter (or any letter) on a Letter-size page whose header
// matches a resume template: same name treatment, contact line, rule, font and
// accent as js/templates.js. Used by cover-letter.html and letters.html for the
// designed preview and the "Download PDF" (browser print to PDF) export.
(function (root) {
  // Keep in sync with FONT_STACKS in js/templates.js (tests/letter-designs.test.mjs checks).
  var FONT_STACKS = {
    'Inter':     'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
    'Arial':     'Arial, "Helvetica Neue", Helvetica, sans-serif',
    'Calibri':   'Calibri, "Segoe UI", Candara, "Trebuchet MS", sans-serif',
    'Helvetica': '"Helvetica Neue", Helvetica, Arial, sans-serif',
    'Tahoma':    'Tahoma, Verdana, Segoe, sans-serif',
    'Verdana':   'Verdana, Geneva, Tahoma, sans-serif',
    'Georgia':   'Georgia, "Times New Roman", serif',
    'Cambria':   'Cambria, "Palatino Linotype", "Book Antiqua", Georgia, serif',
    'Garamond':  '"EB Garamond", Garamond, "Apple Garamond", "Times New Roman", serif',
    'Times':     '"Times New Roman", Times, serif',
    'Palatino':  '"Palatino Linotype", Palatino, "Book Antiqua", Georgia, serif'
  };

  var SERIF = 'Georgia, "Times New Roman", serif';
  var TIMES = '"Times New Roman", Times, Georgia, serif';
  var SANS = '"Helvetica Neue", Arial, sans-serif';
  var ARIAL = 'Arial, Helvetica, sans-serif';

  // Header tokens copied from the matching resume template renderer.
  // sep: contact separator. align: name/contact alignment. banner: accent header block.
  var DESIGNS = {
    plain:      { name: 'Plain',         font: TIMES, align: 'center', nameSize: 210, nameWeight: 700, sep: '|', rule: '1px solid #333' },
    harvard:    { name: 'Harvard',       font: SERIF, align: 'center', nameSize: 210, nameWeight: 700, sep: '\u2022', rule: '1.3px solid #111' },
    classic:    { name: 'Classic',       font: SERIF, align: 'center', nameSize: 240, nameWeight: 700, sep: '|', rule: '2px solid #1a1a1a', nameSpacing: '.02em' },
    jake:       { name: "Jake's Resume", font: SANS,  align: 'center', nameSize: 220, nameWeight: 700, sep: '|', rule: '1px solid #333', nameSpacing: '-.01em' },
    ats:        { name: 'ATS Clean',     font: ARIAL, align: 'center', nameSize: 190, nameWeight: 700, sep: '|', rule: '1px solid #000' },
    stanford:   { name: 'Stanford',      font: SANS,  align: 'left',   nameSize: 230, nameWeight: 800, sep: '', rule: '', nameSpacing: '-.02em' },
    minimal:    { name: 'Minimal',       font: SANS,  align: 'left',   nameSize: 220, nameWeight: 200, sep: '\u00b7', rule: '1px solid #e5e5e5', muted: '#888' },
    googledocs: { name: 'Google Docs',   font: ARIAL, align: 'left',   nameSize: 200, nameWeight: 700, sep: '\u00b7', rule: '1px solid #dadce0', accentTitle: true, defaultAccent: '#1a73e8' },
    modern:     { name: 'Modern',        font: SANS,  align: 'left',   nameSize: 212, nameWeight: 700, sep: '', banner: 'sheen', defaultAccent: '#6d4dfc', nameSpacing: '-.02em' },
    creative:   { name: 'Creative',      font: SANS,  align: 'left',   nameSize: 220, nameWeight: 800, sep: '\u00b7', banner: 'flat', defaultAccent: '#ec4899', nameSpacing: '-.01em' }
  };

  // Resume templates without their own letter design get the closest header style.
  var CLOSEST = {
    professional: 'classic', executive: 'classic', elegant: 'harvard', ivory: 'harvard', cascade: 'classic',
    wharton: 'harvard', consulting: 'harvard', federal: 'ats', academic: 'harvard',
    faang: 'jake', deedy: 'jake', mit: 'jake', notion: 'stanford', compact: 'jake',
    slate: 'modern', sidebar: 'modern', infographic: 'modern', timeline: 'modern',
    twocolumn: 'modern', healthcare: 'modern', sales: 'creative'
  };

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; }); }

  // { id, exact } for a resume template id. exact=false means a closest-style match.
  function designFor(templateId) {
    if (DESIGNS[templateId]) return { id: templateId, exact: true };
    if (CLOSEST[templateId]) return { id: CLOSEST[templateId], exact: false };
    return { id: 'plain', exact: !templateId };
  }

  function _accent(d, accent) {
    return /^#[0-9a-fA-F]{3,8}$/.test(accent || '') ? accent : (d.defaultAccent || '#6d4dfc');
  }

  function _paragraphs(text) {
    return String(text || '').replace(/\r\n?/g, '\n').trim().split(/\n\s*\n+/)
      .map(function (p) { return '<p>' + esc(p.trim()).replace(/\n/g, '<br>') + '</p>'; }).join('');
  }

  // Full printable HTML document for one letter.
  // opts: { date: string, paper: 'Letter'|'A4' }
  function renderLetterDoc(designId, resume, text, accent, opts) {
    var o = opts || {};
    var d = DESIGNS[designId] || DESIGNS.plain;
    var r = resume || {};
    var p = (r.personal && typeof r.personal === 'object') ? r.personal : {};
    var c = _accent(d, accent);
    var cust = (r.customize && typeof r.customize === 'object') ? r.customize : {};
    var font = (FONT_STACKS[cust.font] || d.font).replace(/"/g, "'");
    var a4 = o.paper === 'A4';
    var w = a4 ? 794 : 816;
    var role = r.experience && r.experience[0] && r.experience[0].title ? r.experience[0].title : '';
    var contact = [p.email, p.phone, p.location, p.linkedin, p.website].filter(Boolean);
    var muted = d.muted || (d.banner ? 'rgba(255,255,255,.9)' : '#444');
    var sepCss = d.sep ? '.lt-contact span:not(:last-child)::after{content:"  ' + d.sep + '  ";opacity:.6;}' : '.lt-contact{display:flex;flex-wrap:wrap;gap:4px 18px;}';
    var headBg = d.banner === 'sheen'
      ? 'background-color:' + c + ';background-image:linear-gradient(150deg,rgba(255,255,255,.13),rgba(255,255,255,0) 46%,rgba(0,0,0,.20));color:#fff;'
      : d.banner === 'flat' ? 'background:' + c + ';color:#fff;' : '';
    var css = ''
      + '@page{size:' + (a4 ? 'A4' : 'letter') + ';margin:0;}'
      + 'html,body{margin:0;padding:0;background:#fff;color:#1a1a1a;-webkit-print-color-adjust:exact;print-color-adjust:exact;}'
      + 'body{width:' + w + 'px;font-family:' + font + ';-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility;}'
      + '*{box-sizing:border-box;}'
      + '.lt-head{' + headBg + 'padding:' + (d.banner ? '44px 64px 36px' : '56px 64px 0') + ';text-align:' + d.align + ';}'
      + '.lt-name{font-size:' + (d.nameSize * 0.16).toFixed(1) + 'px;font-weight:' + d.nameWeight + ';letter-spacing:' + (d.nameSpacing || '.01em') + ';line-height:1.05;}'
      + '.lt-title{font-size:15px;margin-top:4px;font-weight:500;color:' + c + ';}'
      + '.lt-role{font-size:11px;font-weight:600;letter-spacing:.15em;text-transform:uppercase;opacity:.82;margin-top:8px;}'
      + '.lt-contact{font-size:12.5px;color:' + muted + ';margin-top:8px;' + (d.align === 'center' ? 'justify-content:center;' : '') + '}'
      + sepCss
      + '.lt-rule{border:0;border-top:' + (d.rule || '0') + ';margin:16px 64px 0;}'
      + '.lt-body{padding:' + (d.banner || !d.rule ? '36px 64px 56px' : '28px 64px 56px') + ';font-size:14.5px;line-height:1.6;color:#222;}'
      + '.lt-date{margin:0 0 22px;color:#444;}'
      + '.lt-body p{margin:0 0 14px;break-inside:avoid;}'
      + (d.muted ? '.lt-name{color:#2c2c2c;}' : '');
    var head = '<header class="lt-head">'
      + '<div class="lt-name">' + esc(p.fullName || '') + '</div>'
      + (d.accentTitle && role ? '<div class="lt-title">' + esc(role) + '</div>' : '')
      + (d.banner === 'sheen' && role ? '<div class="lt-role">' + esc(role) + '</div>' : '')
      + (contact.length ? '<div class="lt-contact">' + contact.map(function (x) { return '<span>' + esc(x) + '</span>'; }).join('') + '</div>' : '')
      + '</header>'
      + (!d.banner && d.rule ? '<hr class="lt-rule">' : '');
    return '<!DOCTYPE html><html><head><meta charset="utf-8"><title>' + esc((p.fullName ? p.fullName + ' - ' : '') + 'Letter') + '</title>'
      + '<style>' + css + '</style></head><body data-letter-design="' + esc(designId in DESIGNS ? designId : 'plain') + '">'
      + head
      + '<main class="lt-body">' + (o.date ? '<p class="lt-date">' + esc(o.date) + '</p>' : '') + _paragraphs(text) + '</main>'
      + '</body></html>';
  }

  function _today() {
    try { return new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }); } catch (e) { return ''; }
  }

  // Print the designed letter through a hidden iframe (browser "Save as PDF").
  function printLetter(html) {
    var f = document.createElement('iframe');
    f.setAttribute('aria-hidden', 'true');
    f.tabIndex = -1;
    f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden;';
    document.body.appendChild(f);
    var doc = f.contentDocument || f.contentWindow.document;
    doc.open(); doc.write(html); doc.close();
    var done = function () { setTimeout(function () { f.remove(); }, 1000); };
    setTimeout(function () {
      try { f.contentWindow.focus(); f.contentWindow.print(); } catch (e) {}
      done();
    }, 250);
  }

  // Adds a design picker, "Preview design" and "Download PDF" to a letter page.
  // opts: { actions: Element, getText: fn -> string, getResume: fn -> object }
  function mount(opts) {
    var actions = opts.actions;
    if (!actions || actions.querySelector('.lt-design-ctl')) return;
    var resume = (opts.getResume && opts.getResume()) || {};
    var match = designFor(resume.template);
    var tplName = resume.template || '';
    var wrap = document.createElement('div');
    wrap.className = 'lt-design-ctl';
    wrap.style.cssText = 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;';
    var sel = '<label style="display:flex;align-items:center;gap:6px;font-size:12.5px;font-weight:600;">Design'
      + '<select class="lt-design-select" style="padding:6px 8px;border-radius:8px;border:1px solid var(--border);background:var(--bg-2);color:var(--text);font:inherit;font-weight:500;">'
      + Object.keys(DESIGNS).map(function (k) { return '<option value="' + k + '"' + (k === match.id ? ' selected' : '') + '>' + esc(DESIGNS[k].name) + '</option>'; }).join('')
      + '</select></label>'
      + '<button type="button" class="btn btn-secondary btn-sm lt-preview-btn">Preview design</button>'
      + '<button type="button" class="btn btn-secondary btn-sm lt-pdf-btn">Download PDF</button>';
    wrap.innerHTML = sel;
    actions.insertBefore(wrap, actions.firstChild);
    var hint = document.createElement('div');
    hint.className = 'lt-design-hint';
    hint.style.cssText = 'flex-basis:100%;font-size:11.5px;color:var(--muted);';
    hint.textContent = tplName
      ? (match.exact ? 'Matches your resume template.' : 'Closest letter design to your resume template.')
      : 'Pick a design to match your resume.';
    actions.appendChild(hint);

    var select = wrap.querySelector('.lt-design-select');
    function html() { return renderLetterDoc(select.value, opts.getResume ? opts.getResume() : {}, opts.getText(), ((opts.getResume ? opts.getResume() : {}).customize || {}).accent, { date: _today() }); }

    wrap.querySelector('.lt-pdf-btn').addEventListener('click', function () { printLetter(html()); });
    wrap.querySelector('.lt-preview-btn').addEventListener('click', function () {
      var dlg = document.getElementById('lt-preview-dialog');
      if (!dlg) {
        dlg = document.createElement('dialog');
        dlg.id = 'lt-preview-dialog';
        dlg.setAttribute('aria-label', 'Designed letter preview');
        dlg.style.cssText = 'position:fixed;inset:0;margin:auto;width:min(900px,96vw);height:fit-content;max-height:92vh;padding:0;border:0;border-radius:14px;background:var(--bg-1,#fff);color:var(--text);overflow:hidden;';
        var st = document.createElement('style');
        st.textContent = '#lt-preview-dialog::backdrop{background:rgba(10,10,14,.6);}';
        document.head.appendChild(st);
        dlg.innerHTML = '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:12px 16px;border-bottom:1px solid var(--border);">'
          + '<strong style="font-size:14px;">Designed letter preview</strong>'
          + '<div style="display:flex;gap:8px;"><button type="button" class="btn btn-primary btn-sm lt-dlg-pdf">Download PDF</button>'
          + '<button type="button" class="btn btn-ghost btn-sm lt-dlg-close">Close</button></div></div>'
          + '<div class="lt-dlg-stage" style="overflow:auto;max-height:calc(92vh - 60px);background:#e9eaef;padding:16px;"><div class="lt-dlg-scale" style="overflow:hidden;margin:0 auto;box-shadow:0 2px 12px rgba(0,0,0,.15);"><div class="lt-dlg-inner" style="transform-origin:top left;width:816px;">'
          + '<iframe title="Letter preview" style="width:816px;height:1056px;border:0;background:#fff;display:block;"></iframe></div></div></div>';
        document.body.appendChild(dlg);
        dlg.querySelector('.lt-dlg-close').addEventListener('click', function () { dlg.close(); });
        dlg.addEventListener('click', function (e) { if (e.target === dlg) dlg.close(); });
      }
      dlg.querySelector('.lt-dlg-pdf').onclick = function () { printLetter(html()); };
      var frame = dlg.querySelector('iframe');
      frame.srcdoc = html();
      if (!dlg.open) dlg.showModal();
      var stage = dlg.querySelector('.lt-dlg-stage');
      var s = Math.min(1, (stage.clientWidth - 32) / 816);
      var box = dlg.querySelector('.lt-dlg-scale');
      dlg.querySelector('.lt-dlg-inner').style.transform = 'scale(' + s + ')';
      box.style.height = Math.ceil(1056 * s) + 'px';
      box.style.width = Math.ceil(816 * s) + 'px';
    });
  }

  root.LetterDesigns = { DESIGNS: DESIGNS, CLOSEST: CLOSEST, FONT_STACKS: FONT_STACKS, designFor: designFor, renderLetterDoc: renderLetterDoc, printLetter: printLetter, mount: mount };
})(typeof window !== 'undefined' ? window : globalThis);
