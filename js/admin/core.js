var API = window.HIREFLOW_CONFIG.API_URL;
var TOKEN = localStorage.getItem('hf_token');
if (!TOKEN) location.href = 'login';
var ALL_USERS = [];
var USERS_UNREADABLE = null;   // count, 'unreported' (older worker), 'invalid', or null before the first load
var ROLE = null;

function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c];});}
// Visible summary (window, denominator, lower-bound/unknown warnings) plus the full
// definition in a native, keyboard-operable disclosure. Both arguments are HTML.
// Render into a block element (div), never a <p>: a <details> would close the <p>.
function _cav(sumHtml,bodyHtml,label){
  return (sumHtml?'<span class="cav-sum">'+sumHtml+'</span>':'')
    +(bodyHtml?'<details class="cav"><summary>'+(label||'How this is counted')+'</summary><div class="cav-body">'+bodyHtml+'</div></details>':'');
}
function fmtDate(ts){var d=ts?new Date(ts):null;return d&&isFinite(d)?d.toLocaleDateString(undefined,{month:'short',day:'numeric',year:'numeric'}):'-';}
function fmtUnix(s){return s?new Date(s*1000).toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short'}):'-';}

// GETs are idempotent, so a timed-out request is safe to retry. The limit is
// well above a normal load; it exists so a hung request ends in an error.
var API_TIMEOUT_MS=90000;
// A read. `query` (optional) is sent as a JSON POST body, for lookups whose
// parameters must not appear in a URL (and so in request logs).
async function apiGet(path,query){
  // One timer covers headers and body: a stalled body aborts too.
  var ctrl=new AbortController(),timer=setTimeout(function(){ctrl.abort();},API_TIMEOUT_MS);
  try{
    var opts={headers:{Authorization:'Bearer '+TOKEN},signal:ctrl.signal};
    if(query){opts.method='POST';opts.headers['Content-Type']='application/json';opts.body=JSON.stringify(query);}
    var r=await fetch(API+path,opts);
    var text=await r.text();
    var data=null,parsed=true;
    try{data=JSON.parse(text);}catch(e){parsed=false;}
    if(!r.ok){var error=new Error(data&&data.error||('HTTP '+r.status));error.status=r.status;throw error;}
    if(!parsed)throw new Error('invalid response (not JSON)');
    return data;
  }catch(e){
    // Classify by our own signal: a body read cut off by the abort may reject with another error type.
    if(ctrl.signal.aborted){var te=new Error('timed out after '+Math.round(API_TIMEOUT_MS/1000)+'s');te.timeout=true;throw te;}
    throw e;
  }finally{clearTimeout(timer);}
}
async function apiPost(path,body){
  var r=await fetch(API+path,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+TOKEN},body:JSON.stringify(body||{})});
  var d=await r.json().catch(function(){return null;});
  if(!r.ok){var e=new Error(d&&d.error||('HTTP '+r.status));e.status=r.status;e.body=d;throw e;}
  return d;
}

/* ================================================================
   BENTO CHART ENGINE (ported from finance-bento, adapted for Applio)
   ================================================================ */
var reduce=window.matchMedia('(prefers-reduced-motion: reduce)').matches;
var NS='http://www.w3.org/2000/svg';
var ACC='#6d4dfc',T2='rgba(255,255,255,.56)',T3='rgba(255,255,255,.38)',HAIR='rgba(255,255,255,.14)';
function smoothPath(P,move){if(!P.length)return'';var d=(move!==false?'M':'L')+P[0][0]+','+P[0][1];for(var i=0;i<P.length-1;i++){var p0=P[i-1]||P[i],p1=P[i],p2=P[i+1],p3=P[i+2]||p2,k=.17;
  d+='C'+(p1[0]+(p2[0]-p0[0])*k)+','+(p1[1]+(p2[1]-p0[1])*k)+' '+(p2[0]-(p3[0]-p1[0])*k)+','+(p2[1]-(p3[1]-p1[1])*k)+' '+p2[0]+','+p2[1];}return d;}

var tip=document.getElementById('tip');
function showTip(x,y,title,rows){tip.innerHTML='<div class="t">'+esc(title)+'</div>'+rows.map(function(r){return'<div class="r"><span>'+(r[2]?'<i style="background:'+r[2]+'"></i>':'')+r[0]+'</span><b>'+r[1]+'</b></div>';}).join('');
  tip.classList.add('on');var rect=tip.getBoundingClientRect();var L=x+16,T=y-rect.height-14;if(L+rect.width>innerWidth-8)L=x-rect.width-16;if(T<8)T=y+16;tip.style.left=Math.max(8,L)+'px';tip.style.top=Math.max(8,Math.min(T,innerHeight-rect.height-8))+'px';}
function hideTip(){tip.classList.remove('on');}
function chartValue(label,value){
  return `tabindex="0" role="img" aria-label="${esc(label+' · '+value)}" data-chart-label="${esc(label)}" data-chart-value="${esc(value)}"`;
}
function displayChartValue(event){
  const mark=event.target.closest('[data-chart-label]');
  if(!mark)return;
  const box=mark.getBoundingClientRect();
  const keyboard=event.type==='focusin';
  showTip(keyboard?box.left+box.width/2:event.clientX,keyboard?box.top:event.clientY,
    mark.dataset.chartLabel,[['',esc(mark.dataset.chartValue)]]);
}
for(const type of ['pointerover','pointermove','focusin'])document.addEventListener(type,displayChartValue);
for(const type of ['pointerout','focusout'])document.addEventListener(type,event=>{
  if(event.target.closest('[data-chart-label]'))hideTip();
});
document.addEventListener('keydown',event=>{if(event.key==='Escape')hideTip()});
window.addEventListener('scroll',hideTip,true);


function bg(o){return'';}
var GR={
  blue:{top:'#b9a6ff',base:'#2e43ff',bottom:'#6d7dff',core:'#05082a'},
  graph:{top:'#9a9aa8',base:'#3a3a44',bottom:'#55555f',core:'#060608'},
  pink:{top:'#ffb3d6',base:'#ff2a85',bottom:'#ff6aa8',core:'#3a031c'},
  copper:{top:'#f6bf96',base:'#c2683a',bottom:'#dc8a5c',core:'#1d0b05'},
  green:{top:'#a6e8c8',base:'#36956f',bottom:'#58b58c',core:'#061d15'},
  lime:{top:'#f4ffb8',base:'#a3c400',bottom:'#c9e03a',core:'#121700'},
  purple:{top:'#c4b5fd',base:'#7c3aed',bottom:'#a78bfa',core:'#1a0536'},
  teal:{top:'#99f6e4',base:'#14b8a6',bottom:'#5eead4',core:'#042f2e'},
  amber:{top:'#fde68a',base:'#d97706',bottom:'#fbbf24',core:'#1c0a00'},
  rose:{top:'#fda4af',base:'#e11d48',bottom:'#fb7185',core:'#300a14'},
  slate:{top:'#94a3b8',base:'#334155',bottom:'#64748b',core:'#0a0f1a'}
};
function sbg(o,dim){return'';}

/* ---- State ---- */
function preference(key,fallback){
  try{return sessionStorage.getItem('admin.'+key)||fallback;}catch(e){return fallback;}
}
function remember(key,value){
  try{sessionStorage.setItem('admin.'+key,value);}catch(e){}
}
var savedPeriod=preference('period','30d');
var S={period:['7d','14d','30d'].includes(savedPeriod)?savedPeriod:'30d'};
var LAST_ANALYTICS=null,LAST_STATUS=null;

/* ================================================================
   BENTO CARD RENDERERS
   ================================================================ */
function _stackLabel(table){
  var head=table.tHead&&table.tHead.rows[0];if(!head)return;
  var names=[].map.call(head.cells,function(c){return c.textContent.replace(/[\u2195\u2191\u2193]/g,'').trim();});
  table.setAttribute('role','table');
  [table.tHead].concat([].slice.call(table.tBodies)).forEach(function(g){g.setAttribute('role','rowgroup');});
  head.setAttribute('role','row');
  [].forEach.call(head.cells,function(c){c.setAttribute('role','columnheader');});
  [].forEach.call(table.tBodies,function(b){[].forEach.call(b.rows,function(r){r.setAttribute('role','row');
    [].forEach.call(r.cells,function(c,i){
      c.setAttribute('role',c.tagName==='TH'?'rowheader':'cell');
      if(c.colSpan>1)c.setAttribute('data-span','');else c.setAttribute('data-label',names[i]||'');});});});
}
function setupStackTables(){
  ['q-coverage','q-cohorts','user-dir-table'].forEach(function(id){
    var t=document.getElementById(id);if(!t)return;
    t.classList.add('stack');_stackLabel(t);
    new MutationObserver(function(){_stackLabel(t);}).observe(t,{childList:true,subtree:true});
  });
}
/* Tables that still scroll sideways show a visible cue and edge shading. */
function _syncNavH(){
  // Height of whatever sticks to the top of the viewport: the view bar on narrow screens, nothing beside the sidebar.
  var side=document.getElementById('adm-side');if(!side)return;
  var set=function(){document.documentElement.style.setProperty('--nav-h',(innerWidth>1000?0:Math.ceil(side.getBoundingClientRect().height))+'px');};
  set();window.addEventListener('resize',set);if(window.ResizeObserver)new ResizeObserver(set).observe(side);
}
function setupScrollCues(){
  _syncNavH();
  document.querySelectorAll('.ab .table-scroll').forEach(function(el){
    var cue=document.createElement('p');cue.className='scroll-cue';cue.setAttribute('aria-hidden','true');
    cue.textContent='More columns: swipe sideways, or focus the table and use the arrow keys';
    el.parentNode.insertBefore(cue,el);
    var update=function(){
      var over=el.scrollWidth-el.clientWidth>2;
      el.toggleAttribute('data-x-overflow',over);cue.hidden=!over;
      el.toggleAttribute('data-at-start',el.scrollLeft<=1);
      el.toggleAttribute('data-at-end',el.scrollLeft>=el.scrollWidth-el.clientWidth-1);
    };
    el.addEventListener('scroll',update,{passive:true});
    if(window.ResizeObserver){var ro=new ResizeObserver(update);ro.observe(el);var tb=el.querySelector('table');if(tb)ro.observe(tb);}
    update();
  });
}

function initSectionBento(){
  var map={
    'channel-bars':GR.blue,'attribution-bars':GR.purple,
    'geo-map-wrap':GR.graph,'onb-category-bars':GR.copper,
    'retention-grid':GR.blue,'ai-bars':GR.purple,'feature-bars':GR.teal,
    'exports-grid':GR.pink,'outcomes-grid':GR.green,'jobtracker-grid':GR.amber,
    'testimonials-body':GR.graph,'template-bars':GR.purple,
    'daily-tbody':GR.graph,'user-summary':GR.blue,'fb-body':GR.rose,
    'pob-has-company':GR.blue,'pob-companies-bars':GR.blue,'pob-roles-bars':GR.purple
  };
  document.querySelectorAll('.ab .section-card').forEach(function(card){
    var gr=null;
    var bd=card.querySelector('.section-bd');
    var ids=card.querySelectorAll('[id]');
    for(var i=0;i<ids.length;i++){if(map[ids[i].id]){gr=map[ids[i].id];break;}}
    if(!gr)gr=GR.graph;
    var inner=card.innerHTML;
    card.innerHTML=sbg(gr,true)+'<div class="sc-in">'+inner+'</div><div class="rim"></div>';
  });
}

/* ================================================================
   BELOW-GRID SECTION RENDERERS
   ================================================================ */

// Top `limit` rows (default 10) stay visible; the rest are one keyboard-operable
// disclosure away instead of being silently cut off.
function _renderHBars(id,data,color,limit){
  var el=document.getElementById(id);if(!el)return;
  var keys=Object.keys(data||{});
  if(!keys.length){el.innerHTML='<div style="color:var(--t3);font-size:12.5px;">No data yet</div>';return;}
  keys.sort(function(a,b){return(data[b]||0)-(data[a]||0);});
  var max=data[keys[0]]||1;
  var total=keys.reduce(function(s,k){return s+(data[k]||0);},0);
  var n=limit||10;
  var row=function(k,i){
    var v=data[k]||0;var pct=total?Math.round(v/total*100):0;
    return'<div class="row" '+chartValue(k,v.toLocaleString()+' · '+pct+'%')+' style="padding:9px 0;'+(i?'border-top:1px solid rgba(255,255,255,.06)':'')+'"><div style="flex:1;min-width:0;display:flex;align-items:center;gap:10px"><div style="width:4px;height:28px;border-radius:2px;background:'+color+';opacity:'+(.9-i*.06).toFixed(2)+';flex:0 0 4px"></div><div style="min-width:0"><div style="font-size:13px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">'+esc(k)+'</div><div style="display:flex;align-items:center;gap:6px;margin-top:3px"><div style="width:48px;height:4px;border-radius:2px;background:rgba(255,255,255,.06);overflow:hidden"><div style="height:100%;width:0%;background:'+color+';border-radius:2px;opacity:.7;transition:width .7s var(--ease) '+(i*40)+'ms" data-w="'+Math.round(v/max*100)+'"></div></div><span class="muted" style="font-size:12.5px">'+pct+'%</span></div></div></div><span class="mono" style="font-size:14px;font-weight:700;min-width:40px;text-align:right">'+v.toLocaleString()+'</span></div>';;
  };
  var rest=keys.slice(n);
  el.innerHTML=keys.slice(0,n).map(row).join('')
    +(rest.length?'<details class="cav hbars-more"><summary>Show all '+keys.length+' ('+rest.length+' more)</summary><div>'+rest.map(function(k,i){return row(k,i+n);}).join('')+'</div></details>':'');
  requestAnimationFrame(function(){requestAnimationFrame(function(){el.querySelectorAll('[data-w]').forEach(function(f){f.style.width=f.dataset.w+'%';});});});
}

function _miniStat(label,val,sub,accentColor){
  var c=accentColor||'var(--acc)';
  var numVal=typeof val==='number'?val:parseInt(String(val).replace(/[^0-9]/g,''),10);
  var display=typeof val==='number'?val.toLocaleString():val;
  return'<div class="mini-stat" style="--ms-accent:'+c+'">'
    +'<div class="ms-label">'+label+'</div>'
    +'<div class="ms-num" data-tw="'+(!isNaN(numVal)?numVal:'')+'">'+display+'</div>'
    +(sub?'<div class="ms-sub">'+sub+'</div>':'')
    +'</div>';
}

var _AI_LABELS={tailor:'Tailor to Job',ats:'ATS Check',analyze:'Resume Analysis',improve:'AI Improve','cover-letter':'Cover Letter',letter:'Letter Writer',interview:'Interview Prep','interview-feedback':'Interview Feedback',assistant:'Career Coach',autopilot:'Autopilot',skills:'Suggest Skills','skill-gap':'Skill Gap',salary:'Salary Insights',win:'Win Polish',parse:'Resume Import',linkedin:'LinkedIn Optimizer',modernize:'Resume Modernizer'};
function _aiLabel(k){return _AI_LABELS[k]||k;}
var _FEATURE_LABELS={template_select:'Template Changed',section_visit:'Section Visited',version_restore:'Version Restored',version_save:'Version Saved',download_pdf:'PDF Download',export_gdoc:'Google Docs Export',
  export_print:'Print',job_tracker_open:'Job Tracker',job_tracker_save:'Job Saved',cover_letter_open:'Cover Letter',interview_prep_open:'Interview Prep',
  salary_open:'Salary Lookup',skill_gap_open:'Skill Gap',resume_import:'Resume Imported',referral_open:'Referral Panel',feedback_open:'Feedback Opened',onboarding_complete:'Onboarding Done'};
function _featureLabel(k){return _FEATURE_LABELS[k]||k.replace(/_/g,' ');}

// Site-wide event counters and per-user records are separate sources. counterMeta
// (newer workers) says which counter keys exist; without it, assume they exist.
// Status of one site-wide counter value, for presentation only:
//  valid   - counterMeta says the key holds a contract value (an omitted map entry is a stored 0)
//  absent  - counterMeta says the key does not exist
//  invalid - stored value breaks the contract, or the reported number disagrees with 'valid'
//  legacy  - no counterMeta (older worker): a positive integer that cannot be verified
//            (old readers parseInt-coerce, e.g. "12abc" -> 12)
//  unknown - no counterMeta and no positive value: absent and zero are indistinguishable
var _isCount=function(v){return typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;};
function _counterStatus(d,kind,key,value){
  var cm=d&&d.counterMeta;
  if(!cm||typeof cm!=='object'||Array.isArray(cm)){
    if(_isCount(value)&&value>0)return 'legacy';
    return value==null||value===0?'unknown':'invalid';
  }
  var st;
  if(kind==='aiTotal')st=cm.aiTotal;
  else{var m=kind==='ai'?cm.aiActions:cm.features;
    if(!m||typeof m!=='object'||Array.isArray(m))return 'unknown';
    st=Object.prototype.hasOwnProperty.call(m,key)?m[key]:'absent';}
  if(st==='valid'){
    if(_isCount(value))return 'valid';
    if(value!=null)return 'invalid';
    // A missing value is a stored 0 only when it is an omitted entry of a value map
    // that is actually present; a missing scalar total or map proves nothing.
    if(kind==='aiTotal')return 'unknown';
    var vm=kind==='ai'?d.aiByAction:d.featureUsage;
    if(!vm||typeof vm!=='object'||Array.isArray(vm))return 'unknown';
    // Omitted key = stored 0; an own key holding null/undefined is a malformed entry.
    return Object.prototype.hasOwnProperty.call(vm,key)?'invalid':'valid';
  }
  return st==='invalid'||st==='absent'?st:'unknown';
}
// Per-action counter health: statuses of every action key the response mentions.
function _aiActionHealth(d){
  var cm=d.counterMeta,vm=d.aiByAction,keys=[];
  if(vm&&typeof vm==='object'&&!Array.isArray(vm))keys=Object.keys(vm);
  if(cm&&cm.aiActions&&typeof cm.aiActions==='object'&&!Array.isArray(cm.aiActions))keys=keys.concat(Object.keys(cm.aiActions));
  var h={bad:0,sum:0,valid:0,mapKnown:!!(vm&&typeof vm==='object'&&!Array.isArray(vm))&&!!(cm&&cm.aiActions&&typeof cm.aiActions==='object'&&!Array.isArray(cm.aiActions))};
  keys.filter(function(k,i,a){return a.indexOf(k)===i;}).forEach(function(k){var st=_counterStatus(d,'ai',k,vm&&vm[k]);
    if(st==='valid'){h.valid++;h.sum+=(vm&&vm[k])||0;}else if(st!=='absent')h.bad++;});
  return h;}
function _aiDrift(d){var h=_aiActionHealth(d);
  if(_aiTotalStatus(d)!=='valid'||h.bad||!h.valid||h.sum===d.aiUses)return '';
  return 'Per-action counters sum to '+h.sum.toLocaleString()+' while the total counter shows '+d.aiUses.toLocaleString()+'. They are written separately and either can miss increments, so neither is exact.';}
function _aiTotalStatus(d){return _counterStatus(d,'aiTotal',null,d.aiUses);}
// Empty-state copy: the total counter and the per-action data are described
// separately, and "none recorded" is said only when every source is known.
function _aiEmptyText(d){
  var users=_isCount(d.usedAi)?d.usedAi:0,st=_aiTotalStatus(d),h=_aiActionHealth(d);
  var who=users?' User records show '+users.toLocaleString()+(users===1?' user':' users')+' who used AI.':'';
  if(!d.counterMeta||typeof d.counterMeta!=='object')return 'AI counter status is unknown (older or incomplete worker response), so no counts are shown.'+who;
  var total={valid:'The total counter shows '+(_isCount(d.aiUses)?d.aiUses:0).toLocaleString()+' AI actions.',absent:'The total counter is not recorded.',invalid:'The total counter holds an invalid value.'}[st]||'The total counter status is unknown.';
  var actions=h.bad?h.bad+' per-action counter'+(h.bad===1?' is':'s are')+' invalid or unknown, so per-action counts are incomplete.'
    :!h.mapKnown?'Per-action counts are unavailable in this response.'
    :h.valid?'Per-action counters exist but read 0.'
    :'No per-action counters are recorded.';
  if(st==='valid'&&d.aiUses===0&&!h.bad&&h.mapKnown&&!users)return 'No AI actions recorded by the site counters or user records. Use before the counters existed, or lost writes, would not show here.';
  if(st==='absent'&&!h.bad&&h.mapKnown&&!h.valid&&!users)return 'No AI activity recorded; AI counters do not exist yet.';
  return total+' '+actions+who;
}
// Rows = keys with a reported count, a per-user count, or a counter key that exists
// per counterMeta (valid stored zeros and invalid values are omitted from count maps).
function _rowKeys(vals,users,meta){var k=Object.keys(vals).concat(Object.keys(users));
  if(meta&&typeof meta==='object'&&!Array.isArray(meta))Object.keys(meta).forEach(function(x){if(meta[x]==='valid'||meta[x]==='invalid')k.push(x);});
  return k.filter(function(x,i,a){return a.indexOf(x)===i;});}
function _codeDate(v){return v?' (from code dated '+esc(v)+', deploy not verified)':'';}
function _sourceNote(text){return '<p class="src-note">'+text+'</p>';}
function _countCell(n,unit,st){
  if(st==='valid'||st==='legacy')return '<span class="mono cnt">'+(n||0).toLocaleString()+'</span><span class="cnt-unit">'+unit+(st==='legacy'?', unverified':'')+'</span>';
  return '<span class="unk">'+({invalid:'invalid value',absent:'not recorded'}[st]||'unknown')+'</span>';}
function _segBar(keys,vals,rgb){var total=keys.reduce(function(s,k){return s+(vals[k]||0);},0);if(!total)return '';
  return '<div class="seg-bar" aria-hidden="true">'+keys.slice(0,6).map(function(k,i){return'<div style="flex:0 0 '+((vals[k]||0)/total*100)+'%;background:rgba('+rgb+','+(.9-i*.12)+')"></div>';}).join('')+'</div>';}

function periodRows(rows){return rows.slice(-parseInt(S.period,10));}
function signupSummary(rows){
  function total(days){return days.reduce(function(sum,r){return sum+(_isCount(r&&r.signups)?r.signups:0);},0);}
  var current=periodRows(rows);
  var summary=total(current).toLocaleString()+' dated signups in '+current.length+' days';
  if(S.period==='7d' && rows.length>=14)summary+=' · '+total(rows.slice(-14,-7)).toLocaleString()+' prior week';
  return summary;
}

var dailyKey='day',dailyAscending=false;
function sortHeader(th,action){
  th.scope='col';
  var button=document.createElement('button');
  button.type='button';
  button.className='sort-btn';
  button.textContent=th.textContent;
  button.onclick=action;
  th.replaceChildren(button);
}
function markSort(table,index,ascending){
  var cells=document.getElementById(table).rows[0].cells;
  for(var i=0;i<cells.length;i++){
    if(i===index)cells[i].setAttribute('aria-sort',ascending?'ascending':'descending');
    else cells[i].removeAttribute('aria-sort');
  }
}
var dailyKeys=['day','signups','visitors','aiUses','exports'];
var userOrders={2:['newest','oldest'],3:['recent','inactive'],6:['downloads','fewest']};
function setupTables(){
  document.getElementById('user-dir-body').addEventListener('click',function(event){
    var button=event.target.closest('button[data-delete-index]');
    if(!button)return;
    var user=_filteredUsers[Number(button.dataset.deleteIndex)];
    if(user&&typeof user.email==='string'&&user.email&&user.deletable===true&&_refOk(user.deleteRef))deleteUserPrompt(user.email,user.deleteRef);   // never prompt for an absent or mismatched identity
  });
  var sort=document.getElementById('user-sort');
  sort.value=preference('sort','newest');
  if(!sort.value)sort.value='newest';
  var mask=document.getElementById('user-hide-emails');
  mask.checked=preference('mask','true')!=='false';
  mask.addEventListener('change',function(){remember('mask',mask.checked);});
  Object.keys(userOrders).forEach(function(index){
    var orders=userOrders[index];
    sortHeader(document.getElementById('user-dir-table').rows[0].cells[index],function(){
      sort.value=sort.value===orders[0]?orders[1]:orders[0];
      filterUsers();
    });
  });
  dailyKeys.forEach(function(key,index){
    sortHeader(document.getElementById('daily-table').rows[0].cells[index],function(){
      dailyAscending=dailyKey===key&&!dailyAscending;
      dailyKey=key;
      if(LAST_ANALYTICS)renderDailyBreakdown(LAST_ANALYTICS.dailyBreakdown||[]);
    });
  });
}
