
function _tickGauge(frac,color,w){
  w=w||120;var n=28,s='';
  for(var i=0;i<n;i++){var on=i/n<=frac;var x=1+i*(w-2)/(n-1);
    s+='<line x1="'+x+'" x2="'+x+'" y1="'+(i%7===0?0:3)+'" y2="10" stroke="'+(on?color:'rgba(255,255,255,.18)')+'" stroke-width="1.4" stroke-linecap="round" style="opacity:0;animation:tk .3s '+(i*12)+'ms forwards"/>';}
  return'<svg width="'+w+'" height="10" style="display:block;margin-top:8px"><style>@keyframes tk{to{opacity:1}}</style>'+s+'</svg>';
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
  if(jt){var avg=o.jobTrackerUsers?Math.round((o.jobTrackerJobsTotal||0)/o.jobTrackerUsers*10)/10:0;
    var pct=d.total?Math.round((o.jobTrackerUsers||0)/d.total*1000)/10:0;
    jt.innerHTML=
      '<div class="mini-stat" style="--ms-accent:#8a73f8"><div class="ms-label">Adoption</div><div class="ms-row"><span class="ms-num">'+pct+'%</span><span class="muted" style="font-size:12px">of users</span></div>'+_tickGauge(pct/100,'#8a73f8')+'<div class="ms-sub">'+(o.jobTrackerUsers||0).toLocaleString()+' tracker users</div></div>'
      +'<div class="mini-stat" style="--ms-accent:#FFB37A"><div class="ms-label">Jobs Tracked</div><div class="ms-num">'+(o.jobTrackerJobsTotal||0).toLocaleString()+'</div><div class="ms-sub">'+avg+' avg per user</div></div>'
      +_miniStat('Tracker Opens',o.jobTrackerOpens||0,'all time','#14b8a6')
      +_miniStat('Save Actions',o.jobTrackerSaves||0,'all time','#f59e0b');}
}

function renderExports(d){
  var el=document.getElementById('exports-grid');if(!el)return;
  var fu=d.featureUsage||{},fl7=d.featureLast7||{};
  var stOf=function(k){return _counterStatus(d,'feature',k,fu[k]);};
  var val=function(k){var st=stOf(k);return st==='valid'||st==='legacy'?(fu[k]||0):0;};
  var pdf=val('download_pdf'),gdoc=val('export_gdoc'),print=val('export_print');
  var anyValid=['download_pdf','export_gdoc','export_print'].some(function(k){var st=stOf(k);return st==='valid'||st==='legacy';});
  var total=pdf+gdoc+print||1;
  var usersExported=d.exportedUsers||0;
  var convRate=d.total?Math.round(usersExported/d.total*1000)/10:0;
  // Bento-style: hero number + segmented bar + row breakdown
  var segHtml='<div style="display:flex;gap:2px;height:6px;border-radius:3px;overflow:hidden;margin:12px 0 16px">'+[['#ff2a85',pdf],['#36956f',gdoc],['#c2683a',print]].map(function(x){
    return'<div style="flex:0 0 '+(x[1]/total*100)+'%;background:'+x[0]+';transition:flex .8s var(--ease)"></div>';}).join('')+'</div>';
  el.innerHTML='<div class="mini-stat" style="--ms-accent:#6d4dfc;grid-column:1/-1"><div class="ms-label">Total Exports</div>'
    +'<div style="display:flex;align-items:baseline;gap:12px;margin-top:4px"><span style="font-size:36px;font-weight:200;letter-spacing:-.04em;line-height:1;font-family:Geist,sans-serif">'+(anyValid?(pdf+gdoc+print).toLocaleString():'<span class="unk" style="font-size:20px">not recorded</span>')+'</span><span class="chip" style="background:rgba(255,255,255,.12)">'+convRate+'% of users exported ('+usersExported.toLocaleString()+')</span></div>'
    +'<div class="ms-sub">Export events counted by site-wide counters (not users). The user share comes from user records.</div>'
    +segHtml
    +[['PDF Downloads',pdf,fl7.download_pdf||0,'#ff2a85','download_pdf'],['Google Docs',gdoc,fl7.export_gdoc||0,'#36956f','export_gdoc'],['Print',print,0,'#c2683a','export_print']].map(function(r,i){
      return'<div class="row" style="padding:8px 0;'+(i?'border-top:1px solid rgba(255,255,255,.06)':'')+'"><i style="width:8px;height:8px;border-radius:50%;background:'+r[3]+';flex:0 0 8px"></i><span style="flex:1;font-size:13px;font-weight:600">'+r[0]+'</span>'+(r[2]&&(stOf(r[4])==='valid'||stOf(r[4])==='legacy')?'<span class="muted mono" style="font-size:12px;text-align:right">'+r[2]+' in 7 days</span>':'')+'<span style="min-width:96px;text-align:right;font-size:13px;font-weight:600">'+_countCell(r[1],'events',stOf(r[4]))+'</span></div>';
    }).join('')+'</div>';
}

function renderAiBars(byAction,byUser,d){
  var el=document.getElementById('ai-bars');if(!el)return;d=d||{};
  var cm=d.counterMeta||{};
  var keys=_rowKeys(byAction,byUser,cm.aiActions);
  var note=_sourceNote('<b>Actions</b>: successful AI calls, site-wide counters'+_codeDate(cm.aiCodeDate)+'. <b>Users</b>: accounts listing the feature. Both are lower bounds.');
  var valid={},shown={};Object.keys(byAction).forEach(function(k){var st=_counterStatus(d,'ai',k,byAction[k]);if(st==='valid')valid[k]=byAction[k];if(st==='valid'||st==='legacy')shown[k]=byAction[k];});
  if(_aiDrift(d))note=_sourceNote(esc(_aiDrift(d)))+note;
  if(!keys.length){el.innerHTML='<div class="unk-note">'+esc(_aiEmptyText(d))+'</div>'+note;return;}
  keys.sort(function(a,b){return(shown[b]||0)-(shown[a]||0)||(byUser[b]||0)-(byUser[a]||0);});
  el.innerHTML=_segBar(keys,valid,'138,115,248')+'<ul class="use-list">'+keys.map(function(k){var users=byUser[k]||0;
    return'<li class="use-row"><span class="use-ico ai" aria-hidden="true">'+esc(_aiLabel(k).charAt(0))+'</span><span class="use-main"><span class="use-name">'+esc(_aiLabel(k))+'</span><span class="use-sub">'+users.toLocaleString()+(users===1?' user':' users')+'</span></span><span class="use-val">'+_countCell(byAction[k],'actions',_counterStatus(d,'ai',k,byAction[k]))+'</span></li>';}).join('')+'</ul>'+note;
}

function renderFeatureBars(byFeature,byUser,last7,d){
  var el=document.getElementById('feature-bars');if(!el)return;d=d||{};
  var cm=d.counterMeta||{},l7=Array.isArray(cm.last7Features)?cm.last7Features:[];
  var keys=_rowKeys(byFeature,byUser,cm.features);
  var valid={},shown={};Object.keys(byFeature).forEach(function(k){var st=_counterStatus(d,'feature',k,byFeature[k]);if(st==='valid')valid[k]=byFeature[k];if(st==='valid'||st==='legacy')shown[k]=byFeature[k];});
  var note=_sourceNote('<b>Events</b>: site-wide counters'+_codeDate(cm.featureCodeDate)+'; 7-day counts only for '+(l7.length?l7.map(_featureLabel).map(esc).join(', '):'a few features')+'. <b>Users</b>: accounts listing the feature. Both are lower bounds.');
  if(!keys.length){el.innerHTML='<div class="unk-note">'+(!d.counterMeta?'Feature counter status is unknown (older worker response) and no user records list a feature.':!Object.keys(cm.features||{}).length?'No feature events recorded; feature counters do not exist yet.':'No feature events recorded by the site counters or user records.')+'</div>'+note;return;}
  keys.sort(function(a,b){return(shown[b]||0)-(shown[a]||0)||(byUser[b]||0)-(byUser[a]||0);});
  el.innerHTML=_segBar(keys,valid,'20,184,166')+'<ul class="use-list">'+keys.map(function(k){var users=byUser[k]||0,st=_counterStatus(d,'feature',k,byFeature[k]);
    var w=st==='valid'&&l7.indexOf(k)>=0?' · '+(last7[k]||0).toLocaleString()+' events last 7 days':'';
    return'<li class="use-row"><span class="use-ico ft" aria-hidden="true">'+esc(_featureLabel(k).charAt(0))+'</span><span class="use-main"><span class="use-name">'+esc(_featureLabel(k))+'</span><span class="use-sub">'+users.toLocaleString()+(users===1?' user':' users')+w+'</span></span><span class="use-val">'+_countCell(byFeature[k],'events',st)+'</span></li>';}).join('')+'</ul>'+note;
}

function renderTemplateBars(picks){
  var el=document.getElementById('template-bars');if(!el)return;
  var total=Object.values(picks||{}).reduce(function(s,v){return s+v;},0);
  var count=Object.keys(picks||{}).length;
  if(!count){el.innerHTML='<div class="unk-note" id="template-empty">No template picks recorded: either none happened or nothing was recording.</div>';return;}
  el.innerHTML='<div style="display:flex;align-items:baseline;gap:12px;margin-bottom:14px"><span style="font-size:32px;font-weight:200;letter-spacing:-.03em;line-height:1;font-family:Geist,sans-serif">'+total.toLocaleString()+'</span><span class="cap" style="font-size:12px">template picks (selection events, not users), all time, across '+count+' templates</span></div><div id="template-bars-inner"></div>';
  _renderHBars('template-bars-inner',picks,'#8a73f8',5);
}
function renderDailyBreakdown(bd){
  document.getElementById('daily-title').textContent='Last '+parseInt(S.period,10)+' days';
  document.getElementById('daily-sub').textContent=bd.length?signupSummary(bd):'No daily records';
  markSort('daily-table',dailyKeys.indexOf(dailyKey),dailyAscending);
  var tbody=document.getElementById('daily-tbody');if(!tbody)return;
  if(!bd||!bd.length){tbody.innerHTML='<tr><td colspan="5" style="color:var(--t3);">No data</td></tr>';return;}
  var rev=periodRows(bd).sort(function(a,b){
    var diff=dailyKey==='day'?a.day.localeCompare(b.day):(a[dailyKey]||0)-(b[dailyKey]||0);
    return dailyAscending?diff:-diff;
  });
  var maxS=Math.max.apply(null,rev.map(function(r){return r.signups||0;}))||1;
  var maxV=Math.max.apply(null,rev.map(function(r){var x=_dayVal(r,'visitors');return x.obs?x.v:0;}))||1;
  tbody.innerHTML=rev.map(function(r){
    var sPct=Math.round((r.signups||0)/maxS*100);
    var vx=_dayVal(r,'visitors'),ax=_dayVal(r,'aiUses'),ex=_exportsDay(r);
    var vPct=vx.obs?Math.round(vx.v/maxV*100):0;
    return'<tr><td style="font-weight:600;font-family:Geist Mono,monospace;font-size:12px;letter-spacing:-.01em">'+r.day.slice(5)+'</td>'
      +'<td style="text-align:right;"><div style="display:flex;align-items:center;gap:8px;justify-content:flex-end"><div class="mbar" aria-hidden="true" style="width:48px;height:5px;border-radius:3px;background:rgba(255,255,255,.06);overflow:hidden"><div style="height:100%;width:'+sPct+'%;background:var(--acc);border-radius:3px;transition:width .6s var(--ease)"></div></div><span class="mono" style="font-size:12.5px;font-weight:600;min-width:28px">'+(r.signups||0)+'</span></div></td>'
      +'<td style="text-align:right;"><div style="display:flex;align-items:center;gap:8px;justify-content:flex-end"><div class="mbar" aria-hidden="true" style="width:48px;height:5px;border-radius:3px;background:rgba(255,255,255,.06);overflow:hidden"><div style="height:100%;width:'+vPct+'%;background:rgba(255,255,255,.5);border-radius:3px;transition:width .6s var(--ease)"></div></div><span class="mono" style="font-size:12.5px;min-width:36px">'+_dayText(vx)+'</span></div></td>'
      +'<td style="text-align:right;" class="mono">'+_dayText(ax)+'</td>'
      +'<td style="text-align:right;" class="mono">'+_dayText(ex)+'</td></tr>';
  }).join('');
  var foot=document.getElementById('daily-note');
  if(foot){var pr=periodRows(bd),cv=[_dayCaveat('Visitors',pr.map(function(r){return _dayVal(r,'visitors');})),_dayCaveat('AI uses',pr.map(function(r){return _dayVal(r,'aiUses');})),_dayCaveat('Exports',pr.map(_exportsDay))].filter(Boolean);
    var okN=function(xs){return xs.filter(function(x){return x.st==='valid';}).length;};
    var dsum='New users = dated signups among current accounts. Valid daily counters: visitors '+okN(pr.map(function(r){return _dayVal(r,'visitors');}))+', AI uses '+okN(pr.map(function(r){return _dayVal(r,'aiUses');}))+', exports '+okN(pr.map(_exportsDay))+' of '+pr.length+' days; "no counter" is not a zero.';
    foot.innerHTML=_cav(esc(dsum),esc((cv.length?cv.join(' ')+' "no counter" = none recorded (no use or not recording); "partial" = some export types had no counter that day, so the sum covers only the recorded types. ':'')+_DAY_NOTE+' New users: '+_signupScope(LAST_ANALYTICS||{})));}
}
