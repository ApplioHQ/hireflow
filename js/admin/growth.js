/* Admin view: growth. Where users come from (map, channels, sources) and who they are (onboarding, profile). */

/* ---- shared helpers (growth only) ---- */
function _grObj(v){return !!v&&typeof v==='object'&&!Array.isArray(v);}
function _grPct(v,total){return total?Math.round(v/total*1000)/10:0;}
function _grTicks(frac,color){
  var n=28,w=120,s='';
  for(var i=0;i<n;i++){var x=1+i*(w-2)/(n-1);s+='<line x1="'+x+'" x2="'+x+'" y1="'+(i%7===0?0:3)+'" y2="10" stroke="'+(i/n<=frac&&frac>0?color:'rgba(255,255,255,.18)')+'" stroke-width="1.4" stroke-linecap="round"/>';}
  return '<svg class="gr-ticks" width="'+w+'" height="10" aria-hidden="true">'+s+'</svg>';
}
// Valid answers only: a non-count value is malformed and reported, never shown as 0.
function _grClean(raw){
  var data={},bad=0;
  Object.keys(raw).forEach(function(k){var v=raw[k];if(_isCount(v)){if(v>0)data[k]=v;}else bad++;});
  return {data:data,bad:bad};
}
// Compact bar list for a tile. Top `limit` rows visible, the rest one keyboard-operable disclosure away.
// opts: limit, missing (field absent), empty (no answers), minGroup (hide groups smaller than this).
function _grBars(id,raw,color,opts){
  var el=document.getElementById(id);if(!el)return null;
  opts=opts||{};
  if(!_grObj(raw)){el.innerHTML='<p class="gr-empty">'+esc(opts.missing||'Not in this response.')+'</p>';return null;}
  var c=_grClean(raw),data=c.data,hidden=0,hiddenGroups=0;
  if(opts.minGroup)Object.keys(data).forEach(function(k){if(data[k]<opts.minGroup){hidden+=data[k];hiddenGroups++;delete data[k];}});
  var keys=Object.keys(data).sort(function(a,b){return data[b]-data[a];});
  var total=keys.reduce(function(s,k){return s+data[k];},0)+hidden;
  var max=keys.length?data[keys[0]]:1,n=opts.limit||10;
  var note=(hidden?'<p class="gr-supp">'+hidden.toLocaleString()+' '+(hidden===1?'answer':'answers')+' in '+hiddenGroups+' '+(hiddenGroups===1?'value':'values')+' given by fewer than '+opts.minGroup+' users '+(hidden===1?'is':'are')+' hidden. Shares include them.</p>':'')
    +(c.bad&&(keys.length||hidden)?'<p class="gr-supp">'+c.bad+' malformed '+(c.bad===1?'entry was':'entries were')+' ignored, so these counts may be incomplete.</p>':'');
  if(!keys.length){
    el.innerHTML='<p class="gr-empty">'+esc(c.bad&&!hidden?'All '+c.bad+' '+(c.bad===1?'entry is':'entries are')+' malformed, so nothing is shown.':hidden?'Every value was given by fewer than '+opts.minGroup+' users, so none is shown.':(opts.empty||'No answers recorded yet.'))+'</p>'+note;
    return {total:total,bad:c.bad};
  }
  var row=function(k){
    var v=data[k],pct=total?Math.round(v/total*100):0;
    return '<div class="row gr-row" '+chartValue(k,v.toLocaleString()+' · '+pct+'%')+'><span class="gr-lbl">'+esc(k)+'</span><span class="gr-pct">'+pct+'%</span><span class="gr-n">'+v.toLocaleString()+'</span>'
      +'<span class="gr-track" aria-hidden="true"><span class="gr-fill" style="width:'+Math.max(2,Math.round(v/max*100))+'%;background:'+color+'"></span></span></div>';
  };
  var rest=keys.slice(n);
  el.innerHTML=keys.slice(0,n).map(row).join('')
    +(rest.length?'<details class="cav hbars-more"><summary>Show all '+keys.length+' ('+rest.length+' more)</summary><div>'+rest.map(row).join('')+'</div></details>':'')
    +note;
  return {total:total,bad:c.bad};
}

/* ---- acquisition: first-touch channels and self-reported signup sources ---- */
var _GR_PERIOD={channels:'all',sources:'all'},_GR_D=null;
var _GR_PERIODS=[['all','All time'],['30','30 days'],['7','7 days']];
function _grSeg(kind,available){
  var box=document.querySelector('#growth [data-gr-period="'+kind+'"]');if(!box)return;
  if(!available){box.hidden=true;box.innerHTML='';_GR_PERIOD[kind]='all';return;}
  box.hidden=false;
  box.innerHTML=_GR_PERIODS.map(function(p){return '<button type="button" data-p="'+p[0]+'" aria-pressed="'+(_GR_PERIOD[kind]===p[0])+'">'+p[1]+'</button>';}).join('');
  box.onclick=function(e){var b=e.target.closest('button[data-p]');if(!b||!_GR_D)return;_GR_PERIOD[kind]=b.dataset.p;renderAcquisition(_GR_D);
    var again=document.querySelector('#growth [data-gr-period="'+kind+'"] button[data-p="'+b.dataset.p+'"]');if(again)again.focus();};
}
function renderAcquisition(d){
  if(!_grObj(d))return;
  _GR_D=d;
  var cov=_grObj(d.channelCoverage)?d.channelCoverage:{},all=cov.total;
  var kinds=[
    {k:'channels',bars:'channel-bars',chip:'acq-channel-chip',cover:'acq-channel-cover',color:'#6d9dfc',unit:['user','users'],
      src:{all:d.channels,'30':d.channelsLast30,'7':d.channelsLast7},with:cov.withChannel,
      what:'have a recorded first-touch channel',rest:'the rest are unknown, not "direct"',
      missing:'First-touch channels are not in this response.',empty:'No first-touch channels recorded yet.'},
    {k:'sources',bars:'attribution-bars',chip:'acq-source-chip',cover:'acq-source-cover',color:'#8a73f8',unit:['answer','answers'],
      src:{all:d.attribution,'30':d.attributionLast30,'7':d.attributionLast7},with:cov.withAttribution,
      what:'answered the signup-form question',rest:'the question is optional; unanswered is unknown, not zero',
      missing:'Signup sources are not in this response.',empty:'No signup-source answers yet.'}];
  kinds.forEach(function(o){
    _grSeg(o.k,_grObj(o.src['30'])&&_grObj(o.src['7']));
    var p=_GR_PERIOD[o.k],raw=o.src[p];
    var r=_grBars(o.bars,raw,o.color,{limit:6,missing:o.missing,empty:o.empty});
    var chip=document.getElementById(o.chip);
    if(chip)chip.textContent=r?r.total.toLocaleString()+' '+o.unit[r.total===1?0:1]:'unknown';
    var cv=document.getElementById(o.cover);if(!cv)return;
    if(!r){cv.textContent='';return;}
    if(p==='all')cv.textContent=_isCount(all)&&_isCount(o.with)&&o.with<=all
      ?o.with.toLocaleString()+' of '+all.toLocaleString()+' users ('+_grPct(o.with,all)+'%) '+o.what+'; '+o.rest+'. Shares are of those users.'
      :'Coverage is not in this response. Shares are of recorded values.';
    else cv.textContent='Accounts created in the last '+p+' report-zone days, today partial. Shares are of recorded values; undated accounts are not included.';
  });
}
// The overview loader fills these two lists with the shared renderer, before the rest of the
// response is stored. Defer to the full response so a missing field reads as missing, not empty.
// (Candidate for the lead: call renderAcquisition(d) from loadAnalytics instead.)
var _grCoreHBars=_renderHBars;
_renderHBars=function(id){
  if(id==='channel-bars'||id==='attribution-bars'){queueMicrotask(function(){if(LAST_ANALYTICS)renderAcquisition(LAST_ANALYTICS);});return;}
  return _grCoreHBars.apply(this,arguments);
};

/* ---- world map ---- */
var _GEO_MAP_DATA = null;
// One color scale for the map fill, the top-country swatches, the legend and the mini map.
function _geoFill(count, max) {
  if (!count || !max) return 'rgba(255,255,255,.06)';
  var t = Math.sqrt(count / max);
  return 'rgba(' + Math.round(109 + t * 146) + ',' + Math.round(77 + t * 50) + ',' + Math.round(252 - t * 100) + ',' + (.25 + t * .75).toFixed(2) + ')';
}
function _geoName(c){return WORLD_MAP_NAMES[String(c).toUpperCase()] || c;}
// Contract: uppercase ISO alpha-2 keys from request.cf.country, positive integer counts.
function _geoParse(raw){
  if (!_grObj(raw)) return { ok: false };
  var data = {}, bad = 0, total = 0, max = 0;
  Object.keys(raw).forEach(function (k) { var v = raw[k]; if (_isCount(v) && v > 0 && /^[A-Z]{2}$/.test(k)) data[k] = v; else bad++; });
  Object.keys(data).forEach(function (k) { total += data[k]; if (data[k] > max) max = data[k]; });
  var sorted = Object.keys(data).sort(function (a, b) { return data[b] - data[a]; });
  return { ok: true, data: data, bad: bad, total: total, max: max, sorted: sorted };
}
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
    tip.innerHTML = '<strong>' + esc(_geoName(cc)) + '</strong>'
      + (info.count ? info.count.toLocaleString() + ' user' + (info.count === 1 ? '' : 's') + ' &middot; ' + info.pct + '% of located' : 'No located users');
    tip.style.display = 'block';
    var rect = wrap.getBoundingClientRect(), half = tip.offsetWidth / 2;
    tip.style.left = Math.max(half, Math.min(rect.width - half, e.clientX - rect.left)) + 'px';
    tip.style.top = (e.clientY - rect.top) + 'px';
  });
  svg.addEventListener('mouseleave', function () { tip.style.display = 'none'; });
}
function renderGeoMap(raw, allUsers) {
  var wrap = document.getElementById('geo-map-wrap');
  if (!wrap) return;
  var g = _geoParse(raw);
  if (!g.ok) {
    _GEO_MAP_DATA = null;
    wrap.innerHTML = '<div class="unk-note" id="geo-empty">Country data is unavailable in this response, so the map is not shown.</div>';
    return;
  }
  var data = g.data, bad = g.bad, total = g.total, max = g.max, sorted = g.sorted;
  var info = {};
  sorted.forEach(function (cc) { info[cc] = { count: data[cc], pct: _grPct(data[cc], total) }; });
  _GEO_MAP_DATA = info;

  var top = sorted.slice(0, 6);
  var colors = top.map(function (c) { return _geoFill(data[c], max); });
  var pctOf = function (c) { return _grPct(data[c], total); };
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
  var topPct = pctOf(top[0]) || 1;
  var side = heroHtml
    + '<div class="seg-bar" aria-hidden="true">' + top.map(function (c, i) { return '<div style="flex:0 0 ' + (data[c] / total * 100) + '%;background:' + colors[i] + '"></div>'; }).join('') + '</div>'
    + '<h5 class="geo-top-h">Top countries</h5>'
    + '<ol class="geo-top" aria-label="Top countries">' + top.map(function (c, i) {
      return '<li data-cc="' + esc(c) + '"><i style="background:' + colors[i] + '" aria-hidden="true"></i><span class="geo-n">' + esc(_geoName(c)) + '</span><span class="mono">' + data[c].toLocaleString() + '</span><span class="muted mono">' + pctOf(c) + '%</span>'
        + '<span class="geo-bar" aria-hidden="true"><span style="width:' + Math.max(3, Math.round(pctOf(c) / topPct * 100)) + '%;background:' + colors[i] + '"></span></span></li>'; }).join('') + '</ol>';
  var tableHtml = '<details class="geo-all"' + (sorted.length <= 8 ? ' open' : '') + '><summary>All ' + sorted.length + (sorted.length === 1 ? ' country' : ' countries') + ' as a table</summary>'
    + '<div class="table-scroll geo-table-wrap" tabindex="0" role="region" aria-label="Users by country table"><table class="user-table q-table" id="geo-table"><caption class="sr-only">Users by country, all time, most recent country seen. ' + esc(cover) + '.</caption>'
    + '<thead><tr><th scope="col">Country</th><th scope="col" class="num">Users</th><th scope="col" class="num">Share of located users</th></tr></thead><tbody>'
    + sorted.map(function (c) { return '<tr><th scope="row">' + esc(_geoName(c)) + '</th><td class="num">' + data[c].toLocaleString() + '</td><td class="num">' + pctOf(c) + '%</td></tr>'; }).join('')
    + '</tbody></table></div></details>';

  wrap.innerHTML = '<div class="geo-layout"><div class="geo-stage">'
    + '<svg id="geo-map-svg" role="img" aria-label="World map shaded by users per country. The same data is in the table below." viewBox="0 0 900 440.71"></svg>'
    + '<div class="geo-legend" aria-hidden="true"><span>Fewer</span><div style="background:linear-gradient(to right,' + [.02, .25, .5, .75, 1].map(function (f) { return _geoFill(f * max, max); }).join(',') + ')"></div><span>More</span><span class="geo-hint">Hover a country for its count</span></div>'
    + '</div><div class="geo-side">' + side + '</div></div>'
    + '<div id="geo-map-tip" class="geo-tip" style="display:none;" aria-hidden="true"></div>'
    + tableHtml;

  _ensureGeoMapDrawn();
  var svg = document.getElementById('geo-map-svg');
  Array.prototype.forEach.call(svg.querySelectorAll('.geo-country'), function (el) {
    var cc = el.getAttribute('data-cc');
    el.setAttribute('fill', _geoFill(info[cc] ? info[cc].count : 0, max));
    if (info[cc]) el.classList.add('lit');
  });
  // Pointing at a top-country row outlines that country on the map.
  Array.prototype.forEach.call(wrap.querySelectorAll('.geo-top li'), function (li) {
    var path = svg.querySelector('.geo-country[data-cc="' + li.dataset.cc + '"]');
    if (!path) return;
    li.addEventListener('mouseenter', function () { path.classList.add('hl'); path.parentNode.appendChild(path); });
    li.addEventListener('mouseleave', function () { path.classList.remove('hl'); });
  });
}

// Compact choropleth for the Overview. Self-contained (does not need the Growth view to have rendered),
// no measuring (viewBox scales), its own element ids. allUsers is optional.
function renderMiniMap(el, geoCountry, allUsers) {
  if (typeof el === 'string') el = document.getElementById(el);
  if (!el) return;
  var link = '<a class="geo-mini-link" href="#growth">Open the full map in Growth</a>';
  var g = _geoParse(geoCountry);
  var box = function (body) { el.innerHTML = '<div class="geo-mini">' + body + link + '</div>'; };
  if (!g.ok) return box('<p class="geo-mini-empty">Country data is unavailable in this response, so the map is not shown.</p>');
  var badNote = g.bad ? '<p class="geo-mini-note">' + g.bad + ' malformed country ' + (g.bad === 1 ? 'entry was' : 'entries were') + ' ignored, so the totals may be incomplete.</p>' : '';
  if (!g.total) return box('<p class="geo-mini-empty">' + (g.bad ? 'All ' + g.bad + ' country ' + (g.bad === 1 ? 'entry is' : 'entries are') + ' malformed, so no countries are shown.' : 'No users have a recorded country yet.') + '</p>');
  var top = g.sorted.slice(0, 3), id = (el.id || 'geo-mini') + '-svg';
  var paths = Object.keys(WORLD_MAP_PATHS).map(function (cc) {
    var v = g.data[cc] || 0;
    return '<path d="' + WORLD_MAP_PATHS[cc] + '" fill="' + _geoFill(v, g.max) + '"' + (v ? ' class="lit"><title>' + esc(_geoName(cc)) + ': ' + v.toLocaleString() + ' user' + (v === 1 ? '' : 's') + '</title></path>' : '/>');
  }).join('');
  var of = _isCount(allUsers) && g.total <= allUsers && !g.bad ? 'of ' + allUsers.toLocaleString() + ' users located' : 'users located';
  box('<div class="geo-mini-hd"><span class="geo-mini-big">' + g.total.toLocaleString() + '</span><span class="geo-mini-cap">' + of + ', in ' + g.sorted.length + (g.sorted.length === 1 ? ' country' : ' countries') + '</span></div>'
    + '<svg id="' + esc(id) + '" class="geo-mini-svg" viewBox="0 0 900 440.71" role="img" aria-label="World map of users by country. Top: ' + esc(top.map(function (c) { return _geoName(c) + ' ' + g.data[c]; }).join(', ')) + '.">' + paths + '</svg>'
    + '<ol class="geo-mini-top" aria-label="Top countries">' + top.map(function (c) {
      return '<li><i style="background:' + _geoFill(g.data[c], g.max) + '" aria-hidden="true"></i><span class="geo-mini-n">' + esc(_geoName(c)) + '</span><span class="geo-mini-v">' + g.data[c].toLocaleString() + '</span><span class="geo-mini-p">' + _grPct(g.data[c], g.total) + '%</span></li>'; }).join('') + '</ol>'
    + badNote);
}

/* ---- onboarding answers ---- */
var _ONB_CATEGORY_LABELS={'student':'Student','recent-grad':'Recent graduate','early-career':'Early career (0-3y)',
  'mid-career':'Mid career (3-10y)','senior':'Senior / executive (10y+)',
  'software-engineer':'Software engineer','finance':'Finance','project-manager':'Project manager',
  'nurse':'Nurse / healthcare','teacher':'Teacher / educator','career-changer':'Career changer','other':'Other (older response, unsplit)',
  other_or_default:'Other, or a server default (cannot tell apart)',not_asked:'Not asked (hidden form default sent "Other")'};
function _labelMap(data,map){if(!_grObj(data))return data;var out={};Object.keys(data).forEach(function(k){var l=map[k]||k,v=data[k];out[l]=_isCount(v)&&(out[l]===undefined||_isCount(out[l]))?(out[l]||0)+v:NaN;});return out;}   // NaN: a malformed part stays malformed after merging

function renderOnboarding(o){
  var ok=_grObj(o);o=ok?o:{};
  var sub=document.getElementById('onb-sub'),rateEl=document.getElementById('onb-rate');
  var answered=o.answered,tot=o.totalUsers,counts=_isCount(answered)&&_isCount(tot)&&answered<=tot;
  var defs='The denominator is every current account, including ones created before the onboarding questions existed (added in code on 2026-08-25), so the share understates completion for newer users; the Data quality view shows the same-cohort figure. The onboarding target role is a separate answer from the Profile role. "Biggest challenge" and "Heard about Applio" were asked only from 2026-08-25 until the onboarding redesign on 2026-11-19 (per code history), so newer accounts never saw them. "Heard about Applio" is not the signup-form source shown under Signup sources; first-touch channel is captured automatically and is not expected to match either. Each list counts answers among respondents; an unanswered question is unknown, not zero.';
  if(!counts){
    if(sub)sub.innerHTML=_cav(ok?'Onboarding totals are '+(answered===undefined&&tot===undefined?'not in this response':'inconsistent in this response')+', so no completion share is shown.':'Onboarding answers are not in this response.',defs,'Denominators and sources');
    if(rateEl)rateEl.innerHTML='<span class="gr-big unk">unknown</span>';
  }else{
    var rate=_grPct(answered,tot),hasRole=_isCount(o.hasRole)?o.hasRole:null;
    if(sub)sub.innerHTML=_cav(answered.toLocaleString()+' of '+tot.toLocaleString()+' current accounts saved onboarding answers ('+(tot?rate+'%':'no accounts')+', all time). '
      +(answered?(hasRole===null?'How many gave a target role is not in this response.':hasRole.toLocaleString()+' of those '+answered.toLocaleString()+' gave a target role in onboarding ('+_grPct(hasRole,answered)+'%).'):'No onboarding answers yet.'),
      defs,'Denominators and sources');
    if(rateEl)rateEl.innerHTML=tot?'<span class="gr-big">'+rate+'<span class="gr-u">%</span></span><span class="gr-cap">of current accounts answered</span>'+_grTicks(answered/tot,'#c4b5fd')
      :'<span class="gr-big unk">no accounts</span>';
  }
  var miss=ok?'Not in this response.':'Onboarding answers are not in this response.';
  var B=function(id,data,color,extra){var opts={limit:5,missing:miss,empty:'No answers yet.'};for(var k in extra)opts[k]=extra[k];return _grBars(id,data,color,opts);};
  B('onb-category-bars',_labelMap(o.category,_ONB_CATEGORY_LABELS),'#6d4dfc');
  B('onb-stage-bars',_grObj(o.stageNormalized)?o.stageNormalized:o.stage,'#f59e0b');
  var merged=_grObj(o.stageAliasesMerged)&&Object.keys(o.stageAliasesMerged).length?o.stageAliasesMerged:null,stEl=document.getElementById('onb-stage-bars');
  if(stEl&&merged)stEl.insertAdjacentHTML('beforeend','<p class="src-note" id="onb-stage-merged">Older wording merged for display (stored answers unchanged): '
    +Object.keys(merged).map(function(k){return esc('"'+k+'"')+' ('+esc(merged[k])+')';}).join(', ')+'.</p>');
  B('onb-challenge-bars',o.challenge,'#ef4444');
  B('onb-seniority-bars',o.seniority,'#06b6d4');
  // Free text that is often a city: small groups stay hidden, like profile companies and roles.
  B('onb-location-bars',o.location,'#a78bfa',{minGroup:3});
  B('onb-template-bars',o.template,'#f472b6');
  var h=B('onb-heard-bars',o.heardFrom,'#10b981',{limit:6});
  var hc=document.getElementById('onb-heard-chip');if(hc)hc.textContent=h?h.total.toLocaleString()+' answer'+(h.total===1?'':'s'):'unknown';
}

/* ---- profile completion, companies, roles ---- */
function _profilePending(text){
  ['pob-has-company','pob-has-role','pob-optin','pob-email'].forEach(function(id){var el=document.getElementById(id);if(el){el.textContent=text;el.setAttribute('data-pending','');}
    var pct=document.getElementById(id+'-pct');if(pct)pct.textContent='';});
}
function renderProfileOnboarding(o){
  var p=_grObj(o)&&_grObj(o.profile)?o.profile:null;
  var coNote=document.getElementById('pob-companies-note'),roNote=document.getElementById('pob-roles-note');
  if(coNote)coNote.textContent='';if(roNote)roNote.textContent='';
  var sub=document.getElementById('profile-onb-sub');
  if(!p){
    _profilePending('unknown');
    ['pob-has-company','pob-has-role','pob-optin','pob-email'].forEach(function(id){var pct=document.getElementById(id+'-pct');if(pct)pct.innerHTML='<span class="unk">not in this response</span>';});
    if(sub)sub.textContent='Profile data is not in this response.';
    _grBars('pob-companies-bars',null,'#6d4dfc',{missing:'Profile data is not in this response.'});
    _grBars('pob-roles-bars',null,'#8a73f8',{missing:'Profile data is not in this response.'});
    return;
  }
  var total=_isCount(p.totalUsers)?p.totalUsers:null;
  if(sub)sub.innerHTML=_cav(total===null?'The account total is not in this response, so no shares are shown.':'Shares are of all '+total.toLocaleString()+' current accounts, all time (profile fields are optional; blank is unknown, not "no").',
    'Role reads Account role, then target role, then current role, whichever is set. The two toggles are profile settings, not consent records: the company aggregate opt-in allows the company name in aggregate counts, and the win follow-up toggle asks for a follow-up email after a reported win. Contacting someone also needs a testimonial-contact consent record (Data quality, Exports &amp; consent). Toggles were added in code on 2026-11-02, so older accounts could not set them.','What these fields mean');
  var setKPI=function(id,val,color){
    var el=document.getElementById(id),pct=document.getElementById(id+'-pct'),okv=_isCount(val);
    if(el){el.textContent=okv?val.toLocaleString():'unknown';if(okv)el.removeAttribute('data-pending');else el.setAttribute('data-pending','');}
    if(!pct)return;
    if(!okv)pct.innerHTML='<span class="unk">not in this response</span>';
    else if(total===null)pct.innerHTML='<span class="unk">share unknown</span>';
    else if(!total)pct.innerHTML='<span class="unk">no users yet</span>';
    else if(val>total)pct.innerHTML='<span class="unk">more than all users; inconsistent</span>';
    else pct.innerHTML=_grPct(val,total)+'% of users'+_grTicks(val/total,color);
  };
  setKPI('pob-has-company',p.hasCompany,'#6d4dfc');
  setKPI('pob-has-role',p.hasRole,'#8a73f8');
  setKPI('pob-optin',p.companyOptInCount,'#10b981');
  setKPI('pob-email',p.emailConsentCount,'#FFB37A');
  var bars=function(data){if(!Array.isArray(data))return data;return data.reduce(function(out,row){if(Array.isArray(row)&&row.length===2)out[row[0]]=row[1];return out;},{});};
  // Newer workers count only opted-in companies and drop groups below companiesMinGroup;
  // an older worker sends neither, and then no suppression note is shown.
  var mg=_isCount(p.companiesMinGroup)&&p.companiesMinGroup>1?p.companiesMinGroup:null;
  var plural=function(n,one,many){return n.toLocaleString()+' '+(n===1?one:many);};
  _grBars('pob-companies-bars',bars(p.topCompanies),'#6d4dfc',{limit:8,missing:'Top companies are not in this response.',
    empty:mg?'No company has '+mg+' or more opted-in users yet.':'No companies recorded yet.'});
  if(coNote&&mg){
    var cs=p.companiesSuppressed,cn=p.companiesNotOptedIn;
    coNote.textContent='Counts only users who opted in to aggregate company counts. Companies with fewer than '+mg+' opted-in users are hidden'
      +(_isCount(cs)?(cs?' ('+plural(cs,'profile','profiles')+')':' (none right now)'):'; how many is not reported')+'.'
      +(_isCount(cn)?(cn?' '+plural(cn,'profile has','profiles have')+' a company but no opt-in and '+(cn===1?'is':'are')+' not counted.':''):' Profiles with a company but no opt-in are not counted; how many is not reported.');
  }
  _grBars('pob-roles-bars',bars(p.topRoles),'#8a73f8',{limit:8,missing:'Top roles are not in this response.',
    empty:mg?'No role is held by '+mg+' or more users yet.':'No roles recorded yet.'});
  if(roNote&&mg){
    var rs=p.rolesSuppressed;
    roNote.textContent='Roles held by fewer than '+mg+' users are hidden'+(_isCount(rs)?(rs?' ('+plural(rs,'profile','profiles')+')':' (none right now)'):'; how many is not reported')+'.';
  }
}
