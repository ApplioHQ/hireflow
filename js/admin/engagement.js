function _tickGauge(frac,color,w){
  w=w||120;var n=28,s='';
  for(var i=0;i<n;i++){var on=i/n<=frac;var x=1+i*(w-2)/(n-1);
    s+='<line x1="'+x+'" x2="'+x+'" y1="'+(i%7===0?0:3)+'" y2="10" stroke="'+(on?color:'rgba(255,255,255,.18)')+'" stroke-width="1.4" stroke-linecap="round" vector-effect="non-scaling-stroke" style="opacity:0;animation:tk .3s '+(i*12)+'ms forwards"/>';}
  return'<svg class="tick-gauge" width="'+w+'" height="10" viewBox="0 0 '+w+' 10" preserveAspectRatio="none" aria-hidden="true" style="display:block;margin-top:8px"><style>@keyframes tk{to{opacity:1}}</style>'+s+'</svg>';
}

// Repeat AI use over users with a recorded per-user AI count (same field for both
// sides of the ratio). Users flagged as AI users without a count are listed, not
// guessed; counts can miss concurrent writes, so the direction of any error is unknown.
function _aiRepeatCard(d){
  var isCount=function(v){return typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;};
  var head,sub,gauge='';
  if(!isCount(d.aiCounted)){
    // Older or partial worker: its aiRepeatRate divides fields from different sources.
    head='<span class="ms-num unk" data-unknown>unavailable</span>';
    sub='This worker version does not report the counted-user cohort, so the repeat rate is not shown.';
  }else if(d.aiCounted===0){
    head='<span class="ms-num unk" data-unknown>unknown</span>';
    sub='No users have a recorded per-user AI count.';
  }else if(!isCount(d.aiRepeat)||d.aiRepeat>d.aiCounted||typeof d.aiRepeatRate!=='number'||!isFinite(d.aiRepeatRate)||d.aiRepeatRate<0||d.aiRepeatRate>100){
    head='<span class="ms-num unk" data-unknown>unavailable</span>';
    sub='Inconsistent repeat-rate fields in the response, so the rate is not shown.';
  }else{
    head='<span class="ms-num">'+d.aiRepeatRate+'%</span>';gauge=_tickGauge(d.aiRepeatRate/100,'#FFB37A');
    sub=d.aiRepeat.toLocaleString()+' of '+d.aiCounted.toLocaleString()+' users with a recorded AI count had 2+ AI actions, all time; not a return-visit measure.';
  }
  if(isCount(d.aiCounted)){
    if(isCount(d.aiUsedNoCount)&&d.aiUsedNoCount)sub+=' '+d.aiUsedNoCount.toLocaleString()+' users marked as AI users have no count and are excluded.';
    if(isCount(d.aiCountNoFlag)&&d.aiCountNoFlag)sub+=' '+d.aiCountNoFlag.toLocaleString()+' counted users lack the AI-used flag.';
    sub+=' Lower bound.';
  }
  return '<div class="mini-stat" style="--ms-accent:#FFB37A" id="ai-repeat-card"><div class="ms-label">Repeat AI use (2+ AI actions, all time)</div><div class="row" style="gap:10px;align-items:baseline;margin-top:2px">'+head+'</div>'+gauge+'<div class="ms-sub">'+sub+'</div></div>';
}
function renderRetention(d){
  var el=document.getElementById('retention-grid');if(!el)return;
  var sr=_ratio(d.wau,d.mau,d.stickiness),rr=_returnRatio(d),tz=esc(_tzName(d));
  var unk='<span class="ms-num unk" data-unknown>unknown</span>';
  var since=typeof d.activityCodeDate==='string'?' Cohort: users created since '+esc(d.activityCodeDate)+', the git date the day tracker was added (not a verified deploy date).':'';
  var excl=[];
  if(_isCount(d.returnUntracked)&&d.returnUntracked)excl.push(d.returnUntracked.toLocaleString()+' in the cohort have no valid day count');
  if(_isCount(d.returnLegacy)&&d.returnLegacy)excl.push(d.returnLegacy.toLocaleString()+' created earlier');
  if(_isCount(d.returnUnknownCreated)&&d.returnUnknownCreated){var cc=d.createdClasses&&typeof d.createdClasses==='object'?d.createdClasses:{};
    var oor=_isCount(cc.out_of_range)?cc.out_of_range:0;
    excl.push(d.returnUnknownCreated.toLocaleString()+' with a missing, malformed or future creation time'+(oor?' (including '+oor.toLocaleString()+' dated before 2020: out of range and unverified, not proven invalid)':''));}
  var exclTxt=excl.length?' Excluded, not counted as non-returners: '+excl.join('; ')+'.':'';
  var exclN=[d.returnUntracked,d.returnLegacy,d.returnUnknownCreated].reduce(function(a,v){return a+(_isCount(v)?v:0);},0);
  el.innerHTML=
    '<div class="mini-stat" style="--ms-accent:#6d4dfc" id="wau-card"><div class="ms-label">Weekly active users</div>'+(_isCount(d.wau)?'<div class="ms-num">'+d.wau.toLocaleString()+'</div>':unk)
      +'<div class="ms-sub">Users active in the last 7 '+tz+' days (today partial). '+(_isCount(d.activeToday)?d.activeToday.toLocaleString()+' active today.':'Active today unknown.')+'</div></div>'
    +'<div class="mini-stat" style="--ms-accent:#8a73f8" id="stick-card"><div class="ms-label">Stickiness (WAU/MAU)</div><div class="row" style="gap:10px;align-items:baseline;margin-top:2px">'+(sr.ok?'<span class="ms-num">'+sr.rate+'%</span>':unk)+'</div>'+(sr.ok?_tickGauge(sr.rate/100,'#8a73f8'):'')
      +'<div class="ms-sub">'+(sr.ok?d.wau.toLocaleString()+' weekly of '+d.mau.toLocaleString()+' monthly active users (last 7 and 30 '+tz+' days, today partial).':'Unknown: '+esc(_ratioWhy(sr,'no monthly active users'))+'.')+'</div></div>'
    +'<div class="mini-stat" style="--ms-accent:#10b981" id="return-card"><div class="ms-label">Recorded return rate</div><div class="row" style="gap:10px;align-items:baseline;margin-top:2px">'+(rr.ok?'<span class="ms-num">'+rr.rate+'%</span>':unk)+'</div>'+(rr.ok?_tickGauge(rr.rate/100,'#10b981'):'')
      +'<div class="ms-sub">'+_cav((rr.ok?d.returning.toLocaleString()+' of '+d.returnObserved.toLocaleString()+' tracked users have 2+ recorded active days, all time (lower bound).':'Unknown: '+esc(_ratioWhy(rr,'no tracked users'))+'.')
          +(excl.length?' '+exclN.toLocaleString()+' excluded, not counted as non-returners.':''),
        (rr.ok?'Tracking may have started after signup and writes can be lost, so users below 2 days are not proven non-returners, and 2 days do not prove a visit after the signup day.':'')+since+exclTxt+' Activity writes can be lost under concurrent use.','Definition and exclusions')+'</div></div>'
    +_aiRepeatCard(d);
}

function renderOutcomes(d){
  var o=d.outcomes||{};
  var el=document.getElementById('outcomes-grid');
  // Wins are self-reported after an export, so the only honest denominator is
  // people who answered; with no answers there is no rate (not 0%).
  var qo=d.quality&&d.quality.outcomes;
  if(el){var resp=qo&&_isCount(qo.respondents)?qo.respondents:null;
    var winTile;
    if(resp==null)winTile='<span class="ms-num unk">unknown</span><div class="ms-sub">Response counts not reported in this response.</div>';
    else if(!resp)winTile='<span class="ms-num unk">no responses</span><div class="ms-sub">Nobody has answered the outcome question yet, so there is no win share. Not evidence of zero wins.</div>';
    else if(!_isCount(qo.respondentsWithWin)||qo.respondentsWithWin>resp)winTile='<span class="ms-num unk">unknown</span><div class="ms-sub">'+resp.toLocaleString()+' answered, but the win count is missing or inconsistent in this response.</div>';
    else{var ws=Math.round(qo.respondentsWithWin/resp*1000)/10;
      winTile='<div class="ms-row"><span class="ms-num">'+ws+'%</span><span class="muted">of '+resp.toLocaleString()+' respondents, all time</span></div>'+_tickGauge(ws/100,'#22c55e')
        +'<div class="ms-sub">'+_cohortCoverage(qo)+'</div>';}
    el.innerHTML=
      '<div class="mini-stat" style="--ms-accent:#22c55e" id="win-share"><div class="ms-label">Wins among respondents</div>'+winTile+'</div>'
      +_miniStat('Interview reports',_isCount(o.interviewEvents)?o.interviewEvents:'unknown',resp===0?'answers logged; none yet':'answers logged, all time','#10b981')
      +_miniStat('Offer reports',_isCount(o.offerEvents)?o.offerEvents:'unknown',resp===0?'answers logged; none yet':'answers logged, all time','#a3c400')
      +'<div class="mini-stat" style="--ms-accent:#6d4dfc"><div class="ms-label">Win reports (interview + offer)</div><div class="ms-num">'+(_isCount(o.winsTotal)?o.winsTotal.toLocaleString():'unknown')+'</div><div class="ms-sub"><span class="chip" style="background:rgba(109,77,252,.2);font-size:12px">'+(o.winsLast30||0)+' in last 30d</span></div></div>';}
  var jt=document.getElementById('jobtracker-grid');
  // A missing or invalid counter reads "unknown"; a rate needs a valid count and a positive denominator.
  if(jt){var cnt=function(v){return _isCount(v)?v.toLocaleString():'unknown';};
    var jtU=o.jobTrackerUsers,jtJ=o.jobTrackerJobsTotal;
    var avg=_isCount(jtU)&&jtU>0&&_isCount(jtJ)?String(Math.round(jtJ/jtU*10)/10)+' avg per user':'no average (count unknown)';
    if(_isCount(jtU)&&jtU===0&&_isCount(jtJ))avg='no tracker users yet';
    var pct=_isCount(jtU)&&_isCount(d.total)&&d.total>0&&jtU<=d.total?Math.round(jtU/d.total*1000)/10:null;
    jt.innerHTML=
      '<div class="mini-stat" style="--ms-accent:#8a73f8"><div class="ms-label">Adoption</div><div class="ms-row"><span class="ms-num">'+(pct==null?'unknown':pct+'%')+'</span><span class="muted" style="font-size:12px">of users</span></div>'+(pct==null?'':_tickGauge(pct/100,'#8a73f8'))+'<div class="ms-sub">'+cnt(jtU)+' tracker users'+(pct==null?' (no rate: user total unavailable or inconsistent)':'')+'</div></div>'
      +'<div class="mini-stat" style="--ms-accent:#FFB37A"><div class="ms-label">Jobs Tracked</div><div class="ms-num">'+cnt(jtJ)+'</div><div class="ms-sub">'+avg+'</div></div>'
      +_miniStat('Tracker Opens',_isCount(o.jobTrackerOpens)?o.jobTrackerOpens:'unknown','all time','#14b8a6')
      +_miniStat('Save Actions',_isCount(o.jobTrackerSaves)?o.jobTrackerSaves:'unknown','all time','#f59e0b');}
}

// All-time export events from the site counters, split by type. The total is a sum of
// the recorded types only: an invalid or unknown type makes it a lower bound, and the
// proportion bar is drawn only when every type is verified or absent.
function renderExports(d){
  var el=document.getElementById('exports-grid');if(!el)return;
  var fu=d.featureUsage||{},cm=d.counterMeta||{};
  var parts=[['download_pdf','PDF downloads','#ff5c9d'],['export_gdoc','Google Docs','#3fb68b'],['export_print','Print','#e08a52']].map(function(p){
    var st=_counterStatus(d,'feature',p[0],fu[p[0]]);
    return {key:p[0],label:p[1],color:p[2],st:st,v:st==='valid'||st==='legacy'?(fu[p[0]]||0):0};});
  var shown=parts.filter(function(p){return p.st==='valid'||p.st==='legacy';});
  var sum=shown.reduce(function(a,p){return a+p.v;},0);
  var gaps=shown.length&&parts.some(function(p){return p.st==='invalid'||p.st==='unknown';});
  var legacy=shown.some(function(p){return p.st==='legacy';});
  var verified=shown.length&&sum>0&&!gaps&&shown.every(function(p){return p.st==='valid';});
  var hero=shown.length
    ?'<div class="exp-hero">'+(gaps?'<span class="exp-pre">at least</span>':'')+'<span class="exp-num">'+sum.toLocaleString()+'</span><span class="exp-unit">export events'+(legacy?', unverified':'')+'</span></div>'
    :'<div class="exp-hero"><span class="exp-num unk" data-unknown>not recorded</span></div>';
  var tot=d.total,ex=d.exportedUsers,share;
  if(!_isCount(ex))share='<span class="unk">Accounts that exported: unknown in this response.</span>';
  else if(!_isCount(tot)||!tot)share=ex.toLocaleString()+' accounts exported; no account total, so no share is shown.';
  else if(ex>tot)share='<span class="unk">Accounts that exported: inconsistent fields in the response.</span>';
  else share='<b>'+(Math.round(ex/tot*1000)/10)+'%</b> of accounts exported ('+ex.toLocaleString()+' of '+tot.toLocaleString()+', user records)';
  var seg=verified?'<div class="seg-bar exp-seg" aria-hidden="true">'+shown.filter(function(p){return p.v;}).map(function(p){return '<div style="flex:0 0 '+(p.v/sum*100)+'%;background:'+p.color+'"></div>';}).join('')+'</div>':'';
  el.innerHTML=hero+'<p class="exp-share">'+share+'</p>'+seg
    +'<ul class="exp-list">'+parts.map(function(p){
      var pct=verified&&p.st==='valid'?'<span class="exp-pct">'+Math.round(p.v/sum*100)+'%</span>':'';
      return '<li class="exp-row"><i class="exp-dot" style="background:'+p.color+'" aria-hidden="true"></i><span class="exp-name">'+p.label+'</span>'+pct+'<span class="use-val">'+_countCell(p.v,'events',p.st)+'</span></li>';}).join('')+'</ul>'
    +_sourceNote('<b>Events</b>: site-wide export counters, not people'+_codeDate(cm.featureCodeDate)+'. <b>Accounts</b>: user records with an export. Both are lower bounds.');
}

// Two bars per row, each scaled to its own largest row: actions or events from the
// site counters (verified values only) and accounts from user records.
function _useBars(a,aMax,u,uMax){
  var w=function(v,m){return v>0&&m?Math.max(2,Math.round(v/m*100)):0;};
  return '<span class="use-bars" aria-hidden="true"><span class="ub ub-a'+(a==null?' ub-none':'')+'"><i style="width:'+(a==null?0:w(a,aMax))+'%"></i></span><span class="ub ub-u"><i style="width:'+w(u,uMax)+'%"></i></span></span>';
}
function _useLegend(unit){
  return '<div class="use-legend" aria-hidden="true"><span class="lg lg-a">'+unit+' (site counters)</span><span class="lg lg-u">Users (account records)</span><span class="lg-note">Each bar is scaled to its top row</span></div>';
}
function _maxOf(o,keys){return keys.reduce(function(m,k){var v=o[k];return typeof v==='number'&&v>m?v:m;},0);}

function renderAiBars(byAction,byUser,d){
  var el=document.getElementById('ai-bars');if(!el)return;d=d||{};
  var cm=d.counterMeta||{};
  var keys=_rowKeys(byAction,byUser,cm.aiActions);
  var note=_sourceNote('<b>Actions</b>: successful AI calls, site-wide counters'+_codeDate(cm.aiCodeDate)+'. <b>Users</b>: accounts listing the feature. Both are lower bounds.');
  var valid={},shown={};Object.keys(byAction).forEach(function(k){var st=_counterStatus(d,'ai',k,byAction[k]);if(st==='valid')valid[k]=byAction[k];if(st==='valid'||st==='legacy')shown[k]=byAction[k];});
  if(_aiDrift(d))note=_sourceNote(esc(_aiDrift(d)))+note;
  if(!keys.length){el.innerHTML='<div class="unk-note">'+esc(_aiEmptyText(d))+'</div>'+note;return;}
  keys.sort(function(a,b){return(shown[b]||0)-(shown[a]||0)||(byUser[b]||0)-(byUser[a]||0);});
  var aMax=_maxOf(valid,keys),uMax=_maxOf(byUser,keys);
  el.innerHTML=_segBar(keys,valid,'138,115,248')+_useLegend('Actions')+'<ul class="use-list">'+keys.map(function(k){var users=byUser[k]||0,st=_counterStatus(d,'ai',k,byAction[k]);
    return'<li class="use-row"><span class="use-ico ai" aria-hidden="true">'+esc(_aiLabel(k).charAt(0))+'</span><span class="use-main"><span class="use-name">'+esc(_aiLabel(k))+'</span><span class="use-sub">'+users.toLocaleString()+(users===1?' user':' users')+'</span>'+_useBars(st==='valid'?valid[k]||0:null,aMax,users,uMax)+'</span><span class="use-val">'+_countCell(byAction[k],'actions',st)+'</span></li>';}).join('')+'</ul>'+note;
}

function renderFeatureBars(byFeature,byUser,last7,d){
  var el=document.getElementById('feature-bars');if(!el)return;d=d||{};
  var cm=d.counterMeta||{},l7=Array.isArray(cm.last7Features)?cm.last7Features:[];
  var keys=_rowKeys(byFeature,byUser,cm.features);
  var valid={},shown={};Object.keys(byFeature).forEach(function(k){var st=_counterStatus(d,'feature',k,byFeature[k]);if(st==='valid')valid[k]=byFeature[k];if(st==='valid'||st==='legacy')shown[k]=byFeature[k];});
  var note=_sourceNote('<b>Events</b>: site-wide counters'+_codeDate(cm.featureCodeDate)+'; 7-day counts only for '+(l7.length?l7.map(_featureLabel).map(esc).join(', '):'a few features')+'. <b>Users</b>: accounts listing the feature. Both are lower bounds.');
  if(!keys.length){el.innerHTML='<div class="unk-note">'+(!d.counterMeta?'Feature counter status is unknown (older worker response) and no user records list a feature.':!Object.keys(cm.features||{}).length?'No feature events recorded; feature counters do not exist yet.':'No feature events recorded by the site counters or user records.')+'</div>'+note;return;}
  keys.sort(function(a,b){return(shown[b]||0)-(shown[a]||0)||(byUser[b]||0)-(byUser[a]||0);});
  var aMax=_maxOf(valid,keys),uMax=_maxOf(byUser,keys);
  el.innerHTML=_segBar(keys,valid,'20,184,166')+_useLegend('Events')+'<ul class="use-list">'+keys.map(function(k){var users=byUser[k]||0,st=_counterStatus(d,'feature',k,byFeature[k]);
    var w=st==='valid'&&l7.indexOf(k)>=0?' · '+(last7[k]||0).toLocaleString()+' events last 7 days':'';
    return'<li class="use-row"><span class="use-ico ft" aria-hidden="true">'+esc(_featureLabel(k).charAt(0))+'</span><span class="use-main"><span class="use-name">'+esc(_featureLabel(k))+'</span><span class="use-sub">'+users.toLocaleString()+(users===1?' user':' users')+w+'</span>'+_useBars(st==='valid'?valid[k]||0:null,aMax,users,uMax)+'</span><span class="use-val">'+_countCell(byFeature[k],'events',st)+'</span></li>';}).join('')+'</ul>'+note;
}

function renderTemplateBars(picks){
  var el=document.getElementById('template-bars');if(!el)return;
  picks=picks||{};
  var keys=Object.keys(picks).sort(function(a,b){return(picks[b]||0)-(picks[a]||0);});
  if(!keys.length){el.innerHTML='<div class="unk-note" id="template-empty">No template picks recorded: either none happened or nothing was recording.</div>';return;}
  var total=keys.reduce(function(s,k){return s+(picks[k]||0);},0),max=picks[keys[0]]||1,n=8;
  var row=function(k,i){var v=picks[k]||0,pct=total?Math.round(v/total*100):0;
    return '<li class="tpl-row"><span class="tpl-rank" aria-hidden="true">'+(i+1)+'</span><span class="tpl-main"><span class="tpl-name">'+esc(k)+'</span><span class="tpl-track" aria-hidden="true"><i style="width:'+Math.max(2,Math.round(v/max*100))+'%;opacity:'+Math.max(.45,1-i*.08).toFixed(2)+'"></i></span></span><span class="tpl-val"><span class="mono cnt">'+v.toLocaleString()+'</span><span class="cnt-unit">'+pct+'%</span></span></li>';};
  var rest=keys.slice(n);
  el.innerHTML='<div class="tpl-hero"><span class="exp-num">'+total.toLocaleString()+'</span><span class="exp-unit">template picks (selection events, not users), all time, across '+keys.length+' templates</span></div>'
    +'<ol class="tpl-list">'+keys.slice(0,n).map(row).join('')+'</ol>'
    +(rest.length?'<details class="cav hbars-more"><summary>Show all '+keys.length+' ('+rest.length+' more)</summary><ol class="tpl-list" start="'+(n+1)+'">'+rest.map(function(k,i){return row(k,i+n);}).join('')+'</ol></details>':'');
}

function _mbar(pct,cls){return '<span class="mbar" aria-hidden="true"><i class="'+cls+'" style="width:'+pct+'%"></i></span>';}
function renderDailyBreakdown(bd){
  document.getElementById('daily-title').textContent='Last '+parseInt(S.period,10)+' days';
  document.getElementById('daily-sub').textContent=bd.length?signupSummary(bd):'No daily records';
  markSort('daily-table',dailyKeys.indexOf(dailyKey),dailyAscending);
  var tbody=document.getElementById('daily-tbody');if(!tbody)return;
  if(!bd||!bd.length){tbody.innerHTML='<tr><td colspan="5" class="eng-empty">No data</td></tr>';return;}
  var rev=periodRows(bd).sort(function(a,b){
    var diff=dailyKey==='day'?a.day.localeCompare(b.day):(a[dailyKey]||0)-(b[dailyKey]||0);
    return dailyAscending?diff:-diff;
  });
  var obsMax=function(f){return Math.max.apply(null,rev.map(function(r){var x=f(r);return x.obs?x.v:0;}))||1;};
  var vis=function(r){return _dayVal(r,'visitors');},ai=function(r){return _dayVal(r,'aiUses');};
  var maxS=Math.max.apply(null,rev.map(function(r){return r.signups||0;}))||1,maxV=obsMax(vis),maxA=obsMax(ai),maxE=obsMax(_exportsDay);
  var cell=function(x,max,cls){return '<td class="num"><span class="dcell">'+_mbar(x.obs?Math.round(x.v/max*100):0,cls)+'<span class="mono dval'+(x.obs?'':' unk')+'">'+_dayText(x)+'</span></span></td>';};
  tbody.innerHTML=rev.map(function(r){
    return'<tr><td class="mono dday">'+r.day.slice(5)+'</td>'
      +'<td class="num"><span class="dcell">'+_mbar(Math.round((r.signups||0)/maxS*100),'m-s')+'<span class="mono dval">'+(r.signups||0)+'</span></span></td>'
      +cell(vis(r),maxV,'m-v')+cell(ai(r),maxA,'m-a')+cell(_exportsDay(r),maxE,'m-e')+'</tr>';
  }).join('');
  var foot=document.getElementById('daily-note');
  if(foot){var pr=periodRows(bd),cv=[_dayCaveat('Visitors',pr.map(function(r){return _dayVal(r,'visitors');})),_dayCaveat('AI uses',pr.map(function(r){return _dayVal(r,'aiUses');})),_dayCaveat('Exports',pr.map(_exportsDay))].filter(Boolean);
    var okN=function(xs){return xs.filter(function(x){return x.st==='valid';}).length;};
    var dsum='New users = dated signups among current accounts. Valid daily counters: visitors '+okN(pr.map(function(r){return _dayVal(r,'visitors');}))+', AI uses '+okN(pr.map(function(r){return _dayVal(r,'aiUses');}))+', exports '+okN(pr.map(_exportsDay))+' of '+pr.length+' days; "no counter" is not a zero.';
    foot.innerHTML=_cav(esc(dsum),esc((cv.length?cv.join(' ')+' "no counter" = none recorded (no use or not recording); "partial" = some export types had no counter that day, so the sum covers only the recorded types. ':'')+_DAY_NOTE+' New users: '+_signupScope(LAST_ANALYTICS||{})));}
}
