var _GEO_MAP_DATA = null;
function _ensureGeoMapDrawn() {
  var svg = document.getElementById('geo-map-svg');
  if (!svg || svg.getAttribute('data-drawn')) return;
  var ns = 'http://www.w3.org/2000/svg';
  Object.keys(WORLD_MAP_PATHS).forEach(function (cc) {
    var el = document.createElementNS(ns, 'path');
    el.setAttribute('d', WORLD_MAP_PATHS[cc]);
    el.setAttribute('class', 'geo-country');
    el.setAttribute('data-cc', cc);
    el.setAttribute('fill', 'rgba(255,255,255,.06)');
    svg.appendChild(el);
  });
  svg.setAttribute('data-drawn', '1');
  var tip = document.getElementById('geo-map-tip');
  var wrap = document.getElementById('geo-map-wrap');
  svg.addEventListener('mousemove', function (e) {
    var t = e.target;
    if (!t.classList || !t.classList.contains('geo-country')) { tip.style.display = 'none'; return; }
    var cc = t.getAttribute('data-cc');
    var info = (_GEO_MAP_DATA && _GEO_MAP_DATA[cc]) || { count: 0, pct: 0 };
    var name = WORLD_MAP_NAMES[cc] || cc;
    var rect = wrap.getBoundingClientRect();
    tip.style.left = (e.clientX - rect.left) + 'px';
    tip.style.top = (e.clientY - rect.top) + 'px';
    tip.innerHTML = '<strong>' + esc(name) + '</strong>'
      + info.count.toLocaleString() + ' user' + (info.count === 1 ? '' : 's') + ' &middot; ' + info.pct + '%';
    tip.style.display = 'block';
  });
  svg.addEventListener('mouseleave', function () { tip.style.display = 'none'; });
}
// One color scale for the map fill, the top-country swatches and the legend.
function _geoFill(count, max) {
  if (!count || !max) return 'rgba(255,255,255,.06)';
  var t = Math.sqrt(count / max);
  return 'rgba(' + Math.round(109 + t * 146) + ',' + Math.round(77 + t * 50) + ',' + Math.round(252 - t * 100) + ',' + (.25 + t * .75).toFixed(2) + ')';
}
function renderGeoMap(raw, allUsers) {
  var wrap = document.getElementById('geo-map-wrap');
  if (!wrap) return;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    wrap.innerHTML = '<div class="unk-note" id="geo-empty">Country data is unavailable in this response, so the map is not shown.</div>';
    return;
  }
  var data = {}, bad = 0;
  Object.keys(raw).forEach(function (k) { var v = raw[k]; if (_isCount(v) && v > 0 && /^[A-Z]{2}$/.test(k)) data[k] = v; else bad++; });   // contract: uppercase ISO alpha-2 from request.cf.country
  var total = 0, max = 0;
  Object.keys(data).forEach(function (k) {
    var v = data[k] || 0;
    total += v;
    if (v > max) max = v;
  });
  var info = {};
  Object.keys(data).forEach(function (k) {
    var cc = String(k).toUpperCase();
    var v = data[k] || 0;
    info[cc] = { count: v, pct: total ? Math.round((v / total) * 1000) / 10 : 0 };
  });
  _GEO_MAP_DATA = info;

  // Hero stat + top 5 bar
  var sorted = Object.keys(data).sort(function(a,b){return(data[b]||0)-(data[a]||0);});
  var top5 = sorted.slice(0,5);
  var colors = top5.map(function (c) { return _geoFill(data[c], max); });
  var cname = function (c) { return WORLD_MAP_NAMES[String(c).toUpperCase()] || c; };
  var pctOf = function (c) { return total ? Math.round(data[c] / total * 1000) / 10 : 0; };
  var known = _isCount(allUsers);
  var over = known && total > allUsers;
  var cover = bad ? total.toLocaleString() + ' users in the valid country entries shown; how many users lack a country is unknown' + (over ? '. These alone exceed the ' + allUsers.toLocaleString() + ' total users, so the counts are also inconsistent' : '')
    : !known ? total.toLocaleString() + ' users have a recorded country (total user count unavailable)'
    : total > allUsers ? total.toLocaleString() + ' users counted by country, more than the ' + allUsers.toLocaleString() + ' total users, so the counts are inconsistent'
    : total.toLocaleString() + ' of ' + allUsers.toLocaleString() + ' users have a recorded country' + (allUsers > total ? '; the other ' + (allUsers - total).toLocaleString() + (allUsers - total === 1 ? ' is' : ' are') + ' not on the map' : '');
  var heroHtml = '<div class="geo-hero"><span class="geo-big">' + total.toLocaleString() + '</span><span class="cap">located users across ' + sorted.length + (sorted.length === 1 ? ' country' : ' countries') + '</span></div>'
    + '<p class="src-note" id="geo-cover">' + cover + '.' + (bad ? ' ' + bad + ' malformed country ' + (bad === 1 ? 'entry was' : 'entries were') + ' ignored, so the totals may be incomplete.' : '') + ' Shares are of located users.</p>';
  if (!total) {
    wrap.innerHTML = bad
      ? '<div class="unk-note" id="geo-empty">All ' + bad + ' country ' + (bad === 1 ? 'entry is' : 'entries are') + ' malformed, so no countries are shown.</div>'
      : heroHtml + '<div class="unk-note" id="geo-empty">No users have a recorded country yet, so the map is empty.</div>';
    return;
  }
  heroHtml += '<div class="seg-bar" aria-hidden="true">' + top5.map(function(c,i){
    return '<div style="flex:0 0 ' + (data[c]/total*100) + '%;background:' + colors[i] + '"></div>';}).join('') + '</div>';
  heroHtml += '<ol class="geo-top" aria-label="Top countries">' + top5.map(function(c,i){
    return '<li><i style="background:' + colors[i] + '" aria-hidden="true"></i><span class="geo-n">' + esc(cname(c)) + '</span><span class="mono">' + data[c].toLocaleString() + '</span><span class="muted mono">' + pctOf(c) + '%</span></li>';}).join('') + '</ol>';
  var tableHtml = '<details class="geo-all"' + (sorted.length <= 8 ? ' open' : '') + '><summary>All ' + sorted.length + (sorted.length === 1 ? ' country' : ' countries') + ' as a table</summary>'
    + '<div class="table-scroll geo-table-wrap" tabindex="0" role="region" aria-label="Users by country table"><table class="user-table q-table" id="geo-table"><caption class="sr-only">Users by country, all time, most recent country seen. ' + esc(cover) + '.</caption>'
    + '<thead><tr><th scope="col">Country</th><th scope="col" class="num">Users</th><th scope="col" class="num">Share of located users</th></tr></thead><tbody>'
    + sorted.map(function (c) { return '<tr><th scope="row">' + esc(cname(c)) + '</th><td class="num">' + data[c].toLocaleString() + '</td><td class="num">' + pctOf(c) + '%</td></tr>'; }).join('')
    + '</tbody></table></div></details>';

  // Build SVG map inline
  wrap.innerHTML = heroHtml
    + '<svg id="geo-map-svg" role="img" aria-label="World map shaded by users per country. The same data is in the table below." viewBox="0 0 900 440.71" style="width:100%;height:auto;display:block;border-radius:16px;background:rgba(0,0,0,.2)"></svg>'
    + '<div id="geo-map-tip" class="geo-tip" style="display:none;" aria-hidden="true"></div>'
    + '<div class="geo-legend" aria-hidden="true"><span>Fewer</span><div style="background:linear-gradient(to right,' + [.02,.25,.5,.75,1].map(function (f) { return _geoFill(f * max, max); }).join(',') + ')"></div><span>More</span><span class="geo-hint">Hover for a tooltip</span></div>'
    + tableHtml;

  _ensureGeoMapDrawn();

  // Color countries
  var svg = document.getElementById('geo-map-svg');
  if (svg) {
    Array.prototype.forEach.call(svg.querySelectorAll('.geo-country'), function (el) {
      var cc = el.getAttribute('data-cc');
      el.setAttribute('fill', _geoFill((info[cc] && info[cc].count) || 0, max));
    });
  }
}
// Onboarding, profile, retention, outcomes, exports, AI bars, feature bars, templates, users, status, feedback, testimonials
// (kept from original, with label maps)
var _ONB_CATEGORY_LABELS={'student':'Student','recent-grad':'Recent graduate','early-career':'Early career (0-3y)',
  'mid-career':'Mid career (3-10y)','senior':'Senior / executive (10y+)',
  'software-engineer':'Software engineer','finance':'Finance','project-manager':'Project manager',
  'nurse':'Nurse / healthcare','teacher':'Teacher / educator','career-changer':'Career changer','other':'Other (older response, unsplit)',
  other_or_default:'Other, or a server default (cannot tell apart)',not_asked:'Not asked (hidden form default sent "Other")'};
function _labelMap(data,map){var out={};Object.keys(data||{}).forEach(function(k){out[map[k]||k]=(out[map[k]||k]||0)+data[k];});return out;}

function renderOnboarding(o){
  o=o||{};
  var sub=document.getElementById('onb-sub');
  var answered=o.answered||0,tot=o.totalUsers||0;
  var rate=tot?Math.round(answered/tot*1000)/10:0;
  var roleRate=answered?Math.round((o.hasRole||0)/answered*1000)/10:0;
  if(sub)sub.innerHTML=_cav(answered.toLocaleString()+' of '+tot.toLocaleString()+' current accounts saved onboarding answers ('+(tot?rate+'%':'no accounts')+', all time). '
    +(answered?(o.hasRole||0).toLocaleString()+' of those '+answered.toLocaleString()+' gave a target role in onboarding ('+roleRate+'%).':'No onboarding answers yet.'),
    'The denominator is every current account, including ones created before the onboarding questions existed (added in code on 2026-08-25), so the share understates completion for newer users; the Data quality band shows the same-cohort figure. The onboarding target role is a separate answer from the Profile role below. "Where did you hear about us?" is the self-reported signup source; first-touch channel is captured automatically and is not expected to match. Each list counts answers among respondents; an unanswered question is unknown, not zero.','Denominators and sources');
  _renderHBars('onb-category-bars',_labelMap(o.category,_ONB_CATEGORY_LABELS),'#6d4dfc');
  _renderHBars('onb-source-bars',o.attribution||{},'#8a73f8');
  _renderHBars('onb-stage-bars',o.stageNormalized||o.stage||{},'#f59e0b');
  var merged=o.stageAliasesMerged&&Object.keys(o.stageAliasesMerged).length?o.stageAliasesMerged:null,stEl=document.getElementById('onb-stage-bars');
  if(stEl&&merged)stEl.insertAdjacentHTML('beforeend','<p class="src-note" id="onb-stage-merged">Older wording merged for display (stored answers unchanged): '
    +Object.keys(merged).map(function(k){return esc('"'+k+'"')+' ('+merged[k]+')';}).join(', ')+'.</p>');
  _renderHBars('onb-challenge-bars',o.challenge||{},'#ef4444');
  _renderHBars('onb-seniority-bars',o.seniority||{},'#06b6d4');
  _renderHBars('onb-location-bars',o.location||{},'#a78bfa');
  _renderHBars('onb-template-bars',o.template||{},'#f472b6');
  _renderHBars('onb-heard-bars',o.heardFrom||{},'#10b981');
}

function _profilePending(text){
  ['pob-has-company','pob-has-role','pob-optin','pob-email'].forEach(function(id){var el=document.getElementById(id);if(el){el.textContent=text;el.setAttribute('data-pending','');}
    var pct=document.getElementById(id+'-pct');if(pct)pct.textContent='';});
}
function renderProfileOnboarding(o){
  o=o||{};var p=o.profile||{};var total=p.totalUsers||0;
  if(!o.profile){_profilePending('-');return;}
  var sub=document.getElementById('profile-onb-sub');
  if(sub){var compPct=total?Math.round((p.hasCompany||0)/total*1000)/10:0;var rolePct=total?Math.round((p.hasRole||0)/total*1000)/10:0;
    sub.innerHTML=_cav('Shares are of all '+total.toLocaleString()+' current accounts, all time (profile fields are optional; blank is unknown, not "no").',
      'Role reads Account role, then target role, then current role, whichever is set. The two toggles are profile settings, not consent records: the company aggregate opt-in allows the company name in aggregate counts, and the win follow-up toggle asks for a follow-up email after a reported win. Contacting someone also needs a testimonial-contact consent record (Data quality, Exports &amp; consent). Toggles were added in code on 2026-11-02, so older accounts could not set them.','What these fields mean');}
  {
    var setKPI=function(id,val,pctId,color){var el=document.getElementById(id);if(el){el.textContent=val.toLocaleString();el.removeAttribute('data-pending');}
      var pct=document.getElementById(pctId);
      if(pct)pct.innerHTML=total?(Math.round(val/total*1000)/10)+'% of users'+_tickGauge(val/total,color||'var(--acc)',100):'<span class="unk">no users yet</span>';};
    setKPI('pob-has-company',p.hasCompany||0,'pob-has-company-pct','#6d4dfc');
    setKPI('pob-has-role',p.hasRole||0,'pob-has-role-pct','#8a73f8');
    setKPI('pob-optin',p.companyOptInCount||0,'pob-optin-pct','#10b981');
    setKPI('pob-email',p.emailConsentCount||0,'pob-email-pct','#FFB37A');
  }
  var bars=function(data){if(!Array.isArray(data))return data||{};return data.reduce(function(out,row){if(Array.isArray(row)&&row.length===2)out[row[0]]=row[1];return out;},{});};
  _renderHBars('pob-companies-bars',bars(p.topCompanies),'#6d4dfc');
  _renderHBars('pob-roles-bars',bars(p.topRoles),'#8a73f8');
}
