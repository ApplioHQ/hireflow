
function renderStatus(s){
  var r=document.getElementById('status-readout');if(!r)return;
  var row=function(label,isOn,onText,offText,isLast){
    return'<div class="row" style="padding:10px 0;'+(isLast?'':'border-bottom:1px solid rgba(255,255,255,.06)')+'"><span style="flex:1;font-size:13px;font-weight:600;">'+label+'</span>'
      +(isOn?'<span class="status-on" style="font-size:12px">'+onText+'</span>':'<span class="status-off" style="font-size:12px">'+offText+'</span>')+'</div>';
  };
  r.innerHTML=row('AI System',s.aiDisabled,'DISABLED until '+fmtUnix(s.aiDisabledUntil),'Enabled')
    +row('Site Status',s.maintenance,'OFFLINE until '+fmtUnix(s.maintenanceUntil),'Online')
    +row('Shared ADMIN sign-in',s.adminEnabled===false,'DISABLED','Enabled',true);
}
function _maskEmail(e){e=String(e||'');if(!e)return e;var at=e.indexOf('@');if(at<1)return'-----';var domain=e.slice(at+1),dot=domain.lastIndexOf('.');var dn=dot>0?domain.slice(0,dot):domain,tld=dot>0?domain.slice(dot):'';return e[0]+'---@'+(dn?dn[0]:'')+'---'+tld;}

async function setAdminAccessFromPanel(enabled){
  if(!enabled){var ok=await confirmDialog({title:'Disable ADMIN tier?',body:'All ADMIN users will be signed out immediately.',confirmText:'Disable ADMIN',cancelText:'Cancel',danger:true});if(!ok)return;}
  var res=await setAdminAccess(enabled);if(res)refresh();
}
function controlMinutes(id,override){
  if(override===0)return 0;
  var input=document.getElementById(id);
  var minutes=input.valueAsNumber;
  if(Number.isInteger(minutes)&&input.validity.valid)return minutes;
  toast('Enter whole minutes from '+input.min+' to '+input.max,{type:'warn'});
  input.focus();
  return null;
}
async function setAI(minutesOverride){
  var m=controlMinutes('ai-mins',minutesOverride);
  if(m===null)return;
  try{var res=await apiPost('/admin/ai-disable',{minutes:m});toast(res.aiDisabledUntil?'AI disabled for '+m+' min':'AI re-enabled',{type:'success'});refresh();}
  catch(e){toast('Failed: '+e.message,{type:'error'});}
}
async function setMaint(minutesOverride){
  var m=controlMinutes('maint-mins',minutesOverride);
  if(m===null)return;
  if(m>0){
    var ok=await confirmDialog({title:'Take site offline?',body:'Non-admin visitors see an offline screen for '+m+' minutes.',confirmText:'Take offline',cancelText:'Cancel',danger:true});if(!ok)return;}
  try{var res=await apiPost('/admin/maintenance',{minutes:m});toast(res.maintenanceUntil?'Site offline for '+m+' min':'Site back online',{type:'success'});refresh();}
  catch(e){toast('Failed: '+e.message,{type:'error'});}
}
async function sendTestNudge(){
  var el=document.getElementById('testnudge-email');var email=(el.value||'').trim()||(localStorage.getItem('hf_email')||'');
  if(!email||email.indexOf('@')<0)return toast('Enter a valid email',{type:'warn'});
  try{var res=await apiPost('/admin/test-win-nudge',{email:email});if(res.ok)toast('Test email sent to '+email,{type:'success'});else toast('Send failed: '+(res.error||'unknown'),{type:'error'});}
  catch(e){toast('Failed: '+e.message,{type:'error'});}
}
var ipSaveVersion=0,ipSaving=false;
async function loadExcludedIps(){
  var input=document.getElementById('excluded-ips');
  if(ipSaving)return;
  var version=ipSaveVersion;
  var res=await apiGet('/admin/excluded-ips');
  document.getElementById('your-ip').textContent=res.yourIp||'unknown';
  // Keep local edits and ignore reads that overlap a save.
  if(version!==ipSaveVersion||input.value!==input.defaultValue)return;
  input.value=input.defaultValue=res.ips||'';
  input.disabled=false;
  input.parentElement.querySelectorAll('button').forEach(function(btn){btn.disabled=false;});
}
async function saveExcludedIps(){
  var input=document.getElementById('excluded-ips');
  var ips=input.value;
  var buttons=input.parentElement.querySelectorAll('button');
  buttons.forEach(function(btn){btn.disabled=true;});
  ipSaving=true;
  ipSaveVersion++;
  try{
    await apiPost('/admin/excluded-ips',{ips:ips});
    input.defaultValue=ips;
    toast('Excluded IPs saved',{type:'success'});
  }catch(e){toast('Failed: '+e.message,{type:'error'});}
  finally{
    ipSaving=false;
    buttons.forEach(function(btn){btn.disabled=false;});
  }
}
function addMyIp(){
  var ip=document.getElementById('your-ip').textContent;if(!ip||ip==='...'||ip==='unknown')return toast('IP not loaded yet',{type:'warn'});
  var el=document.getElementById('excluded-ips');var current=el.value.split(',').map(function(s){return s.trim();}).filter(Boolean);
  if(current.indexOf(ip)>=0)return toast('Already excluded',{type:'warn'});current.push(ip);el.value=current.join(', ');saveExcludedIps();
}
function signOut(){localStorage.removeItem('hf_token');localStorage.removeItem('hf_email');location.href='/';}
var SENTRY_STATUS_COLOR={ok:'#22c55e',warn:'#eab308',fail:'#ef4444',unconfigured:'#64748b'};
var SENTRY_STATUS_LABEL={ok:'Healthy',warn:'Degraded',fail:'Down',unconfigured:'Not configured',unknown:'Unknown (no fresh check)'};
var SENTRY_FRIENDLY={kv:'KV Store',stripe:'Stripe',resend:'Resend Email',google_oauth:'Google OAuth',linkedin_oauth:'LinkedIn OAuth',adzuna:'Adzuna',bls:'BLS (Labor Stats)',jsearch:'JSearch / RapidAPI',browser_rendering:'PDF Rendering',workers_ai:'Workers AI',static_site:'Static Site',system_flags:'System Flags',cron_health:'Cron Jobs'};

// Fewest rows for the columns that fit at 210px, then the fewest columns that keep that
// row count (6 at 5-fit -> 3+3; 7 at 5-fit -> 4+3; 7 at 3-fit -> 3+3+1, a remainder a
// uniform grid cannot avoid). Width-driven, so mobile stays one column.
function _balanceGrid(g){
  var n=g.querySelectorAll(':scope > .sentry-card').length;
  if(!n){g.style.gridTemplateColumns='';return;}
  var max=Math.max(1,Math.floor((g.clientWidth+12)/(210+12))),rows=Math.ceil(n/max),cols=Math.ceil(n/rows);
  var v='repeat('+cols+',minmax(0,1fr))';if(g.style.gridTemplateColumns!==v)g.style.gridTemplateColumns=v;
}
// Section cards are rebuilt via innerHTML at startup, which replaces #sentry-grid, so
// the grid is (re)attached on every render: one observer re-targeted to the live node
// (the old node is unobserved), or, without ResizeObserver, one window resize listener
// that looks the grid up by id each time. _balanceGrid writes only when the computed
// value changes; a column change can alter the grid's height and cause one more
// observation, which recomputes the same value from the unchanged width and writes
// nothing, so it settles.
var _gridRO=null,_gridEl=null,_gridFallback=false;
function _watchGrid(g){
  if(_gridEl===g)return;
  if(typeof ResizeObserver==='function'){
    if(!_gridRO)_gridRO=new ResizeObserver(function(es){es.forEach(function(e){if(e.target.isConnected)_balanceGrid(e.target);});});
    if(_gridEl)_gridRO.unobserve(_gridEl);
    _gridRO.observe(g);
  }else if(!_gridFallback){
    _gridFallback=true;
    window.addEventListener('resize',function(){var x=document.getElementById('sentry-grid');if(x)_balanceGrid(x);});
  }
  _gridEl=g;
}
function renderSentryGrid(report,stale){
  var grid=document.getElementById('sentry-grid');if(!grid)return;
  _watchGrid(grid);
  if(!report||!report.checks){grid.innerHTML='<div class="unk" style="padding:16px;">No health check has been recorded yet.</div>';_balanceGrid(grid);return;}
  grid.classList.toggle('is-stale',!!stale);
  grid.innerHTML=report.checks.map(function(c){
    var color=stale?'#64748b':(SENTRY_STATUS_COLOR[c.status]||'#64748b');
    var label=(stale?'Last reported: ':'')+(SENTRY_STATUS_LABEL[c.status]||'Unknown');
    var latency=c.cached?'cached '+timeAgo(c.checkedAt):(c.status==='unconfigured'?'fallback in use':(c.latencyMs!=null?c.latencyMs+'ms':'--'));
    var friendly=SENTRY_FRIENDLY[c.name]||c.name;
    return '<div class="sentry-card '+(stale?'stale':esc(c.status))+'">'
      +'<div style="display:flex;align-items:center;gap:7px;">'
      +'<span class="sc-dot" style="background:'+color+'"></span>'
      +'<span class="sc-name">'+esc(friendly)+'</span></div>'
      +'<div class="sc-latency">'+latency+'</div>'
      +(function(){var m=c.status==='unconfigured'&&c.message?c.message:label+(c.message?' -- '+c.message:'');return'<div class="sc-msg" title="'+esc(m)+'">'+esc(m)+'</div>';})()
      +'</div>';
  }).join('');
  _balanceGrid(grid);
}

function renderSentryOverall(report,stale,ageMs){
  var pill=document.getElementById('sentry-overall-pill');
  var dot=document.getElementById('sentry-overall-dot');
  var lastCheck=document.getElementById('sentry-last-check');
  if(!pill)return;
  var map={
    ok:{text:'ALL SYSTEMS GO',bg:'rgba(34,197,94,.12)',color:'#22c55e',border:'rgba(34,197,94,.25)'},
    degraded:{text:'DEGRADED',bg:'rgba(234,179,8,.12)',color:'#eab308',border:'rgba(234,179,8,.25)'},
    down:{text:'OUTAGE DETECTED',bg:'rgba(239,68,68,.12)',color:'#ef4444',border:'rgba(239,68,68,.25)'},
    unknown:{text:'STATUS UNKNOWN',bg:'rgba(100,116,139,.14)',color:'#94a3b8',border:'rgba(100,116,139,.3)'}
  };
  // A stale or missing report is not evidence of health.
  var s=(!report||stale)?map.unknown:(map[report.overallStatus]||map.down);
  pill.textContent=s.text;
  pill.style.cssText='display:inline-flex;align-items:center;height:26px;padding:0 12px;border-radius:13px;font:700 12px "Geist Mono",monospace;letter-spacing:.02em;background:'+s.bg+';color:'+s.color+';border:1px solid '+s.border;
  if(dot)dot.style.background=s.color;
  if(lastCheck){
    if(!report||!report.checkedAt)lastCheck.textContent='No check recorded yet';
    else{
      var d=new Date(report.checkedAt);
      lastCheck.textContent='Last check: '+d.toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit',second:'2-digit'})+' (worker self-check '+report.selfLatencyMs+' ms)'
        +(!stale&&ageMs!=null?'; '+timeAgo(Date.now()-ageMs)+', current (checks run every 5 min)':'')
        +(stale?(ageMs!=null?'; '+timeAgo(Date.now()-ageMs)+', too old to show current status (checks run every 5 min)':'; report age unknown, so current status is not shown'):'');
    }
  }
}

var SG_STATE={ongoing:['Ongoing','#ef4444'],resolved:['Resolved','#22c55e'],unresolved_record_now_healthy:['Open record; service healthy now','#eab308'],open_record_status_unknown:['Open record; current status unknown','#94a3b8'],open_record_now_degraded:['Open record; service degraded now','#eab308']};
function _dt(ts){return ts?new Date(ts).toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}):'-';}
// Current-state summary for services with incident history. Current state comes only
// from the fresh check (currentStatus); a past recovery or an open record is history.
// A group whose recorded state contradicts its current check is flagged, not resolved.
function _incidentNow(groups,stale){
  if(stale)return 'No fresh check, so current status is unknown for all of these services.';
  var n=function(f){return groups.filter(f).length;};
  var cs=function(g){return ['ok','warn','fail','unconfigured'].indexOf(g.currentStatus)>=0?g.currentStatus:'unknown';};
  var down=n(function(g){return cs(g)==='fail';}),warn=n(function(g){return cs(g)==='warn';}),ok=n(function(g){return cs(g)==='ok';});
  var unconf=n(function(g){return cs(g)==='unconfigured';}),unk=n(function(g){return cs(g)==='unknown';});
  var bad=n(function(g){return _groupInconsistent(g);});
  var parts=[];
  if(down)parts.push(down+' failing on the latest check');
  if(warn)parts.push(warn+' degraded on the latest check');
  if(ok)parts.push(ok+' healthy on the latest check');
  if(unconf)parts.push(unconf+' not configured, so not checked');
  if(unk)parts.push(unk+' with unknown current status (no fresh check)');
  var txt=parts.join(', ')+'.';
  if(!down&&(unk||unconf))txt='No known active failure, but not confirmed healthy: '+txt;
  if(bad)txt+=' '+bad+' service record'+(bad===1?' has':'s have')+' a state that contradicts its current check.';
  return txt.charAt(0).toUpperCase()+txt.slice(1);
}
function _groupInconsistent(g){
  var c=g.currentStatus;
  return (g.state==='ongoing'&&c!=='fail')||(g.state==='unresolved_record_now_healthy'&&c!=='ok')||(g.state==='open_record_now_degraded'&&c!=='warn')||!SG_STATE[g.state];
}
function renderSentryIncidents(data){
  var el=document.getElementById('sentry-incidents');if(!el)return;
  var countEl=document.getElementById('sentry-incident-count');
  var raw=data&&data.serviceGroups;
  if(!Array.isArray(raw)){
    el.innerHTML='<div class="unk-note">Incident history is unavailable in this response.</div>';
    if(countEl)countEl.textContent='Incident history unavailable. Separate from current health above.';
    return;
  }
  var groups=raw.filter(function(g){return g&&typeof g==='object'&&typeof g.service==='string'&&g.service;});
  var dropped=raw.length-groups.length;
  if(!groups.length&&dropped){
    el.innerHTML='<div class="unk-note">All '+dropped+' incident group'+(dropped===1?' is':'s are')+' malformed, so incident history is unknown.</div>';
    if(countEl)countEl.textContent='Incident history unknown. Separate from current health above.';
    return;
  }
  if(!groups.length){
    var days=_isCount(data.retentionDays)?data.retentionDays:30;
    if(data.incidentTotal===0&&!data.truncated){
      el.innerHTML='<div style="text-align:center;color:var(--t3);font-size:13px;padding:28px 0;">No incidents in the last '+days+' days</div>';
      if(countEl)countEl.textContent='No disruptions recorded. Separate from current health above.';
    }else{
      var tot=_isCount(data.incidentTotal)?data.incidentTotal+' incident record'+(data.incidentTotal===1?' exists':'s exist'):'the record count is unknown';
      el.innerHTML='<div class="unk-note">No incident groups in this response, but '+tot+(data.truncated?' and the read was truncated':'')+', so the history shown is incomplete.</div>';
      if(countEl)countEl.textContent='Incident history incomplete. Separate from current health above.';
    }
    return;
  }
  if(countEl)countEl.textContent=(_isCount(data.incidentTotal)?data.incidentTotal:'An unknown number of')+' incident record(s) across '+groups.length+' service(s), last '+(_isCount(data.retentionDays)?data.retentionDays:30)+' days. '
    +_incidentNow(groups,data.stale)
    +(dropped?' '+dropped+' malformed group'+(dropped===1?' was':'s were')+' skipped, so this list may be incomplete.':'')
    +(data.truncated?' Showing the newest '+data.incidentsRead+'.':'')
    +' Counts approximate.';
  el.innerHTML=groups.map(function(g){
    var st=SG_STATE[g.state]||['Unknown','#64748b'];
    var friendly=SENTRY_FRIENDLY[g.service]||g.service;
    var meta=[(_isCount(g.incidents)?g.incidents:'?')+' incident(s), '+(_isCount(g.occurrences)?g.occurrences:'?')+' failing check(s)',
      'first '+_dt(g.firstDetectedAt)+', last seen '+_dt(g.lastSeenAt)];
    if(g.lastResolvedAt)meta.push('last recovery recorded '+_dt(g.lastResolvedAt));
    if(g.state==='unresolved_record_now_healthy')meta.push('no recovery was recorded on this record, so the recovery time is unknown');
    meta.push('current: '+(SENTRY_STATUS_LABEL[g.currentStatus]||'Unknown (no fresh check)'));
    if(_groupInconsistent(g))meta.push('recorded state contradicts the current check, treat as unverified');
    return '<div class="sg-row" style="border-left-color:'+st[1]+'">'
      +'<div style="display:flex;justify-content:space-between;align-items:center;gap:10px;">'
      +'<strong style="color:#fff;font-size:13px;">'+esc(friendly)+'</strong>'
      +'<span style="font-size:12px;font-weight:700;color:'+st[1]+'">'+esc(st[0])+'</span></div>'
      +'<div class="sg-meta">'+esc(g.lastMessage||'')+'</div>'
      +'<div class="sg-meta">'+esc(meta.join('; '))+'</div></div>';
  }).join('');
}

// The report ages while the tab stays open (and when a later refresh fails), so
// staleness is re-derived from the server's age plus the time since it arrived.
// Elapsed time is the larger of a monotonic and a wall-clock reading, so neither a
// backwards clock change nor a paused monotonic clock (sleep) makes it look newer.
// A missing or non-finite server age is unknown and so stale. Timers may be
// throttled, so the view is also re-checked on resume and on a heartbeat. Per
// snapshot, elapsed time never decreases and stale is latched, so correcting a
// clock backwards cannot make the same report look current again; only a newer
// server result clears it.
var SENTRY_VIEW=null,SENTRY_TIMER=null;
function showSentry(data){
  SENTRY_VIEW={data:data,perf:performance.now(),wall:Date.now(),maxElapsed:0,staleLatched:false};
  renderSentryView();
}
function _sentryElapsed(v){v.maxElapsed=Math.max(v.maxElapsed,performance.now()-v.perf,Date.now()-v.wall);return v.maxElapsed;}
function renderSentryView(){
  if(!SENTRY_VIEW)return;
  clearTimeout(SENTRY_TIMER);
  // Contract: both are JSON numbers. Anything else (strings, booleans, arrays,
  // NaN, Infinity) is contract drift: the age is unknown and the limit falls back
  // to the server default, so nothing malformed can make a report look current.
  var d=SENTRY_VIEW.data;
  var isNum=function(v){return typeof v==='number'&&isFinite(v);};
  var limit=isNum(d.staleAfterMs)&&d.staleAfterMs>0?d.staleAfterMs:15*60000;
  var ageKnown=!!d.report&&isNum(d.reportAgeMs)&&d.reportAgeMs>=0;
  var age=ageKnown?d.reportAgeMs+_sentryElapsed(SENTRY_VIEW):null;
  var stale=SENTRY_VIEW.staleLatched||!ageKnown||!!d.stale||age>limit;
  SENTRY_VIEW.staleLatched=stale;
  var view=d;
  if(stale&&!d.stale&&Array.isArray(d.serviceGroups)){
    // Became stale in the browser: no fresh evidence for any current status.
    // Malformed members pass through unchanged; the renderer skips and counts them.
    view=Object.assign({},d,{stale:true,serviceGroups:d.serviceGroups.map(function(g){
      if(!g||typeof g!=='object')return g;
      return Object.assign({},g,{state:g.state==='resolved'?'resolved':'open_record_status_unknown',currentStatus:'unknown'});})});
  }
  renderSentryOverall(d.report,stale,age);
  renderSentryGrid(d.report,stale);
  renderSentryIncidents(view);
  // Heartbeat also while stale, so the shown age stays current.
  if(d.report)SENTRY_TIMER=setTimeout(renderSentryView,stale?30000:Math.min(limit-age+1000,30000));
}
document.addEventListener('visibilitychange',function(){if(!document.hidden)renderSentryView();});
window.addEventListener('focus',renderSentryView);
async function loadSentry(){
  showSentry(await apiGet('/admin/sentry'));
}

async function runSentryNow(){
  var btn=document.getElementById('sentry-run-btn');
  if(btn){btn.disabled=true;btn.textContent='Checking...';}
  try{
    var data=await apiPost('/admin/sentry/run');
    showSentry(data);   // same view shape as GET /admin/sentry
    toast('Sentry check complete',{type:'success'});
  }catch(e){toast('Sentry check failed: '+e.message,{type:'error'});}
  if(btn){btn.disabled=false;btn.textContent='Run check now';}
}
