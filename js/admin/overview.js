
// Signup counts come from user records that still exist and have a usable
// createdAt: deleted accounts and undated or unreadable records are in no day.
function _signupScope(d){
  var und=d&&d.undatedAccounts,unr=d&&d.userRecordsUnreadable,lim=[];
  // Missing = not reported (possibly an older worker; the endpoint is unversioned);
  // present but not a count = malformed. Neither is a zero.
  var why=function(v){return v===undefined?'not reported in this response':'malformed in this response';};
  if(!_isCount(und))lim.push('undated accounts unknown ('+why(und)+')');
  else if(und)lim.push(und.toLocaleString()+' account'+(und===1?' has':'s have')+' no usable creation date and '+(und===1?'is':'are')+' in no day');
  if(!_isCount(unr))lim.push('unreadable records unknown ('+why(unr)+')');
  else if(unr)lim.push(unr.toLocaleString()+' user record'+(unr===1?' was':'s were')+' unreadable');
  var t=lim.join('; ');
  return 'Dated signups among current accounts; deleted accounts are not counted'+(t?'. '+t[0].toUpperCase()+t.slice(1):'')+'.';
}
let growthMetric=0;
function renderUserGrowth(d){
 const host=document.getElementById('nw');
 const rows=periodRows(d.dailyBreakdown||[]);
 if(!rows.length){host.innerHTML='<p>No growth data available</p>';return;}
 if(!host.querySelector('#chart')) host.innerHTML=`<div class="row"><h2 id="nw-title">User growth</h2><div class="switch" role="group" aria-label="Growth metric"><button aria-pressed="true">Signups</button><button>AI Uses</button><button>Visitors</button></div></div>
<div class="metric" aria-live="polite"><svg id="digits" aria-hidden="true"></svg><div><b id="label"></b><p id="summary"></p><p class="src-note" id="growth-note"></p></div></div>
<div class="row"><output id="readout" for="day"></output><label class="range"><select aria-label="Chart time range"><option value="7">Last 7 days</option><option value="14">Last 14 days</option><option value="30" selected>Last 30 days</option></select></label></div>
<div class="plot"><svg id="chart" role="img"></svg><input id="day" type="range" min="0" max="29" value="29" aria-label="Inspect daily value"></div>
${_ovGo('#growth','Growth')}`;
 const $=selector=>host.querySelector(selector);
 const date=i=>new Date(rows[i].day+'T00:00:00Z').toLocaleDateString('en-US',{month:'short',day:'numeric',timeZone:'UTC'});
  const glyphs = [
   [14,17,19,21,25,17,14],[4,12,4,4,4,4,14],[14,17,1,2,4,8,31],
   [30,1,1,14,1,1,30],[2,6,10,18,31,2,2],[31,16,16,30,1,1,30],
   [14,16,16,30,17,17,14],[31,1,2,4,8,8,8],[14,17,17,14,17,17,14],[14,17,17,15,1,1,14]
  ];
  function drawDigits(value){
   const digits = String(value);
   $('#digits').setAttribute('viewBox', '0 0 '+(digits.length*42-6)+' 49');
   $('#digits').innerHTML = [...digits].map((digit,i)=>glyphs[digit].map((bits,y)=>
     Array.from({length:5},(_,x)=>`<circle cx="${4+i*42+x*7}" cy="${4+y*7}" r="${bits & (16>>x)?2.55:1.35}" fill="${bits & (16>>x)?'#fff':'#292a35'}"/>`).join('')
   ).join('')).join('');
  }
  function curve(points){
   return points.reduce((path,[x,y],i)=>{
     if(!i) return 'M'+x+' '+y;
     const [a,b]=points[i-1], dx=(x-a)*.42;
     return path+` C${a+dx} ${b} ${x-dx} ${y} ${x} ${y}`;
   },'');
  }

  const day=$('#day'), range=$('select');
  range.value=parseInt(S.period,10);
  range.onchange=()=>setPeriod(range.value+'d');
  day.max=rows.length-1;
  day.value=day.max;
  let inspect=()=>{};
  day.oninput=day.onfocus=()=>{
    inspect(+day.value);
    const box=day.getBoundingClientRect();
    showTip(box.left+30+(box.width-49)*day.value/(+day.max||1),box.top,day.getAttribute('aria-valuetext'),[]);
  };
  day.onblur=day.onpointerleave=hideTip;
  function scrub(event){
   const box=day.getBoundingClientRect();
   const ratio=(event.clientX-box.left-30)/(box.width-49);
   inspect(Math.round(Math.max(0,Math.min(1,ratio))*day.max));
   showTip(event.clientX,event.clientY,day.getAttribute('aria-valuetext'),[]);
  }
  day.onpointermove=scrub;
  day.onpointerup=scrub;
  day.onclick=event=>{if(event.detail) scrub(event)};
  function drawChart(){
   const svg=$('#chart'), w=svg.clientWidth, h=svg.clientHeight;
   if(!w) return;
   const selected=growthMetric, count=rows.length;
   buttons.forEach((button,i)=>button.setAttribute('aria-pressed',i===selected));
   const key=['signups','aiUses','visitors'][selected];
   // Signups per day are counts of dated records (always numbers from the worker);
   // AI uses and visitors are daily counters: only valid stored values are plotted.
   const vals=rows.map(r=>selected?_dayVal(r,key):(_isCount(r&&r.signups)?{obs:true,v:r.signups,st:'valid'}:{obs:false,st:'unknown'}));
   const data=vals.map(x=>x.obs?x.v:null), obs=data.filter(v=>v!=null), total=obs.reduce((a,b)=>a+b,0);
   const gaps=vals.length-obs.length;
   const unit=['dated signups','AI uses recorded','visitors recorded'][selected];
   const aiSt=_aiTotalStatus(d);
   const value=[_isCount(d.total)?d.total:null,(aiSt==='valid'||aiSt==='legacy')&&_isCount(d.aiUses)?d.aiUses:null,obs.length?total:null][selected];
   const label=['Total users','Total AI uses'+(aiSt==='legacy'?' (unverified)':''),'Sum of daily visitors'][selected];
   if(value==null){$('#digits').innerHTML='';$('#digits').setAttribute('viewBox','0 0 1 49');}else drawDigits(value);
   $('#label').textContent=value==null?label+': unknown':label;
   $('#summary').textContent=(selected===2?(obs.length?'Daily peak · '+Math.max(...obs):'No valid daily counts'):total+' '+unit+' in '+count+' days')+(gaps?'; '+gaps+' day'+(gaps===1?'':'s')+(selected?' without a valid stored counter':' with a missing or malformed signup count')+' (gaps)':'');
   $('#growth-note').textContent=selected?_DAY_NOTE:_signupScope(d);
   $('#nw-title').textContent=['User growth','AI activity','Visitor traffic'][selected];
   svg.setAttribute('aria-label',(value==null?label+' unknown':value+' '+label)+'. '+vals.map((x,i)=>date(i)+' '+_dayText(x)).join(', '));
   const steps=selected?5:3;
   const top=Math.max(1,Math.ceil(Math.max(0,...obs)/steps))*steps, bottom=h-27;
   const X=i=>30+(w-49)*i/Math.max(1,count-1);
   const points=data.map((v,i)=>[X(i),v==null?null:bottom-(bottom-10)*v/top]);
   const runs=[];let cur=[];points.forEach(p=>{if(p[1]==null){if(cur.length)runs.push(cur);cur=[];}else cur.push(p);});if(cur.length)runs.push(cur);
   let markup='<defs><linearGradient id="growth-fill" x2="0" y2="1"><stop stop-color="#a6abff" stop-opacity=".42"/><stop offset="1" stop-color="#a6abff" stop-opacity=".02"/></linearGradient></defs>';
   for(let n=0;n<=steps;n++){
     const y=bottom-(bottom-10)*n/steps;
     markup+=`<path d="M30 ${y}H${w-19}" stroke="#ffffff1c"/><text x="23" y="${y+4}" text-anchor="end">${top*n/steps}</text>`;
   }
   runs.forEach(run=>{
     if(run.length>1){const path=curve(run);markup+=`<path class="g-area" d="${path} V${bottom} H${run[0][0]}Z" fill="url(#growth-fill)"/><path class="g-line" d="${path}" fill="none" stroke="#adb5ff" stroke-width="2.6"/>`;}
     else markup+=`<circle class="g-dot" cx="${run[0][0]}" cy="${run[0][1]}" r="3" fill="#adb5ff"/>`;
   });
   const intervals=Math.min(count-1,Math.max(2,Math.floor((w-49)/74)));
   for(let j=0;j<=intervals;j++){
     const i=Math.round(j*(count-1)/Math.max(1,intervals));
     markup+=`<text x="${X(i)}" y="${h-4}" text-anchor="${j===intervals?'end':'middle'}">${date(i)}</text>`;
   }
   svg.innerHTML=markup+`<path id="guide" stroke="#d0c5ff99" stroke-dasharray="3 4"/><g id="marker"><circle r="11" fill="#b5aaff40"/><circle r="5" fill="#b5aaff" stroke="white" stroke-width="2"/></g>`;
   inspect=i=>{
     day.value=i;
     const x=X(i),y=points[i][1]==null?bottom:points[i][1];
     $('#guide').setAttribute('d',`M${x} 4V${bottom}`);
     $('#marker').setAttribute('transform',`translate(${x} ${y})`);
     const description=date(i)+' · '+(vals[i].obs?vals[i].v+' '+(vals[i].v===1?['dated signup','AI use recorded','visitor recorded'][selected]:unit):_dayText(vals[i]));
     $('#readout').textContent=description;
     day.setAttribute('aria-valuetext',description);
   };
   inspect(+day.value);
  }

  const buttons=host.querySelectorAll('.switch button');
  buttons.forEach((button,i)=>button.onclick=()=>{growthMetric=i;drawChart()});
  drawChart();
}

// A rate is shown only when its numerator and denominator are valid counts, the
// numerator fits within the denominator, and the reported rate matches them.
function _ratio(num,den,rate){
  if(!_isCount(num)||!_isCount(den))return {why:'missing'};
  if(num>den)return {why:'inconsistent'};   // includes a positive numerator over a zero denominator
  if(den===0)return {why:'zero'};
  if(typeof rate!=='number'||!isFinite(rate))return {why:'missing'};
  if(Math.abs(Math.round(num/den*1000)/10-rate)>0.05)return {why:'inconsistent'};
  return {ok:true,rate:rate};
}
// Return rate over the observed cohort; also checks the cohort fields add up.
function _returnRatio(d){
  if(!_isCount(d.returnObserved))return {why:'missing'};
  if(_isCount(d.returnEligible)&&_isCount(d.returnUntracked)&&d.returnObserved+d.returnUntracked!==d.returnEligible)return {why:'inconsistent'};
  return _ratio(d.returning,d.returnObserved,d.returnRate);
}
function _ratioWhy(r,zeroText){return r.why==='zero'?zeroText:r.why==='inconsistent'?'inconsistent fields in the response':'missing or invalid fields in the response';}
function _tzName(d){return typeof d.reportTimezone==='string'?d.reportTimezone:'the report time zone';}

// One activation source for the card and the KPI strip. Strict (activationSignals):
// only well-formed recorded signals count, malformed-only users are unknown, and the
// buckets must partition total. Legacy (older responses): the worker's coercive
// activated/usedAi/exportedUsers, labeled as such.
const _SIG_KEYS=['recordedAi','recordedExport','recordedAny','recordedBoth','recordedWithMalformed','signalMalformed','noSignalOld','noSignalRecent','noSignalUndated'];
function _activation(d){
  // Only an omitted field is an older response; a present null is malformed.
  const S=d.activationSignals;
  if(!('activationSignals' in d))return {src:'legacy',r:_ratio(d.activated,d.total,d.activationRate),ai:d.usedAi,exp:d.exportedUsers,num:d.activated,dormant:d.dormant};
  if(S===null||typeof S!=='object'||Array.isArray(S)||!_SIG_KEYS.every(k=>_isCount(S[k])))return {src:'malformed',r:{why:'missing'}};
  const noSig=S.noSignalOld+S.noSignalRecent+S.noSignalUndated;
  // Partition, inclusion-exclusion and subset bounds: equations alone do not bound the intersection.
  if(!_isCount(d.total)||S.recordedAny+S.signalMalformed+noSig!==d.total||S.recordedAi+S.recordedExport-S.recordedBoth!==S.recordedAny
    ||S.recordedBoth>Math.min(S.recordedAi,S.recordedExport)||S.recordedAi>S.recordedAny||S.recordedExport>S.recordedAny||S.recordedAny>d.total||S.recordedWithMalformed>S.recordedAny)
    return {src:'inconsistent',r:{why:'inconsistent'}};
  const r=_ratio(S.recordedAny,d.total,d.total?Math.round(S.recordedAny/d.total*1000)/10:null);
  return {src:'strict',r,S,noSig,ai:S.recordedAi,exp:S.recordedExport,num:S.recordedAny};
}
function renderActivation(d){
  const A=_activation(d), ar=A.r;
  const rate=ar.ok?ar.rate:0, total=_isCount(d.total)?d.total:0;
  const marks=Array.from({length:61},(_,i)=>
    `<path transform="rotate(${i*3})" d="M-144 0H${i%6?-125:-119}" stroke="${i<Math.round(rate*.61)?'#ffb077':'#474850'}" stroke-linecap="round" stroke-width="3.6"/>`).join('');
  const L=A.src==='legacy'?' (legacy count)':' (recorded)';
  const items=A.src==='strict'?[['Used AI'+L,A.ai,'#c3b5ff'],['Exported'+L,A.exp,'#fff'],['No recorded AI or export',A.noSig,'#565660'],['Signal unknown (malformed)',A.S.signalMalformed,'#8a6d3b']]
    :A.src==='legacy'?[['Used AI'+L,A.ai,'#c3b5ff'],['Exported'+L,A.exp,'#fff'],['Dormant (legacy: no AI or export, account over 7 days old)',A.dormant,'#565660']]:[];
  const rel=['Recorded signals only: uses before tracking began, admin or test calls and lost writes are not recorded, so "no recorded" is not proof of no use.'];
  if(A.src==='strict'){
    const S=A.S;
    rel.push('Activated = Used AI or Exported, counting each user once; '+S.recordedBoth.toLocaleString()+' have both, so the two rows overlap.');
    rel.push('No recorded signal: '+S.noSignalOld.toLocaleString()+' accounts over 7 days old (dormant), '+S.noSignalRecent.toLocaleString()+' newer, '+S.noSignalUndated.toLocaleString()+' without a usable creation date.');
    rel.push(S.signalMalformed.toLocaleString()+' have no valid positive signal and at least one malformed signal field: unknown, outside both activated and no-signal.');
    if(S.recordedWithMalformed)rel.push(S.recordedWithMalformed.toLocaleString()+' activated users also have a malformed field beside a valid positive one.');
    rel.push('Percentages are of all '+total.toLocaleString()+' current account records; all time.');
  }else if(A.src==='legacy')rel.push('Strict signal breakdown not reported in this response: these are the legacy counts, which accept non-standard values (for example a text "false" counts as AI used), and the rows overlap by an unknown amount. Percentages are of all users; all time.');
  else rel.push(A.src==='malformed'?'Signal breakdown malformed in this response, so activation is unknown.':'Signal breakdown does not add up to the user total in this response, so activation is unknown.');
  const relSum=A.src==='strict'?'Of all '+total.toLocaleString()+' current accounts, all time; recorded signals only (lower bound).'+(A.S.recordedBoth?' '+A.S.recordedBoth.toLocaleString()+' have both, so the two rows overlap.':'')+(A.S.signalMalformed?' '+A.S.signalMalformed.toLocaleString()+' unknown (malformed signal).':'')
    :A.src==='legacy'?'Legacy counts: rows overlap by an unknown amount. All users, all time.':rel[1];
  document.getElementById('alloc').innerHTML=`
    <div class="row"><h2>Activation</h2><span class="chip">${_isCount(d.total)?total.toLocaleString()+' users':'users unknown'}</span></div>
    <div class="gauge" ${chartValue("Activation",ar.ok?A.num+" of "+total+" users · "+rate+"%":"unknown, "+_ratioWhy(ar,'no users yet'))}><svg id="gauge" viewBox="-150 -150 300 154" aria-hidden="true">${marks}</svg>
    <div class="center">${ar.ok?`<div class="num">${rate}<sup>%</sup></div><p>${A.num.toLocaleString()} of ${total.toLocaleString()} with recorded AI or export${A.src==='legacy'?' (legacy count)':''}</p>`:`<div class="num unk" style="font-size:28px">unknown</div><p>${esc(_ratioWhy(ar,'no users yet'))}</p>`}</div></div>
    <div>${items.map(([label,value,color])=>`<div class="item"><i style="--dot:${color}"></i>${label}
      <small>${_isCount(value)&&total&&value<=total?Math.round(value*1000/total)/10+'%':'-'}</small><span class="value">${_isCount(value)?value.toLocaleString():'unknown'}</span></div>`).join('')}<div class="src-note" id="act-rel">${_cav(esc(relSum),esc(rel.join(' ')))}</div></div>${_ovGo('#engagement','Engagement')}`;
}

function renderMomentum(d){
  const rows=(d.dailyBreakdown||[]).slice(-14);
  const peak=Math.max(1,...rows.map(r=>r.signups||0));
  // Percent change only against a nonzero baseline; otherwise say why there is none.
  const known=_isCount(d.last7Signups)&&_isCount(d.prev7Signups);
  const current=_isCount(d.last7Signups)?d.last7Signups:null, prior=_isCount(d.prev7Signups)?d.prev7Signups:null;
  const delta=known?current-prior:0;
  const trend=!known?'change unknown':prior?Math.abs(Math.round(delta*1000/prior)/10)+'%':current?'no dated signups before':'no dated signups either week';
  const limTxt=_signupScope(d);
  document.getElementById('ret').innerHTML=`
    <div class="row"><h3>New signups</h3><span class="chip ${known&&prior&&delta<0?'negative':known&&prior&&delta>0?'positive':''}">${known&&prior?(delta<0?'↘ ':delta?'↗ ':''):''}${trend}</span></div>
    <div><div id="week"><div class="num">${current==null?'<span class="unk">unknown</span>':current}</div>${known?`<small style="color:${delta<0?'#ffc5dd':'#83eac0'}">${delta>0?'+':''}${delta}</small>`:''}</div>
    <p>Last 7 calendar days, today partial · ${prior==null?'unknown':prior} in the 7 days before</p><p class="src-note">${esc(limTxt)}</p></div>
    <svg id="momentum" viewBox="0 0 210 48" preserveAspectRatio="none" role="group" aria-label="Daily signups over the last two weeks">
    ${rows.map((r,i)=>{
      const height=2+46*(r.signups||0)/peak;
      return `<rect x="${(14-rows.length+i)*15}" y="${48-height}" height="${height}" width="11" rx="3" fill="${i<rows.length-7?'#494a5b':'#83eac0'}"/><rect x="${(14-rows.length+i)*15}" width="15" height="48" fill="transparent" ${chartValue(r.day,(r.signups||0)+(r.signups===1?' signup':' signups'))}/>`;
    }).join('')}</svg>${_ovGo('#growth','Growth')}`;
}

function renderTopAI(d){
  const top=Object.entries(d.aiByAction||{}).map(([k,v])=>[k,v,_counterStatus(d,'ai',k,v)]).filter(([k,v,st])=>(st==='valid'||st==='legacy')&&v>0).sort((a,b)=>b[1]-a[1]).slice(0,3);
  const st=_aiTotalStatus(d),total=st==='valid'?(d.aiUses||0).toLocaleString()+' actions counted':st==='legacy'?(d.aiUses||0).toLocaleString()+' actions, unverified':st==='invalid'?'total invalid':st==='absent'?'total not recorded':'total unknown';
  document.getElementById('pay').innerHTML=`<div class="row"><h3>Top AI features</h3><small>${total}</small></div>
    <div class="top-ai-bd">${top.map(([key,count,cst])=>{
      const label=_aiLabel(key);
      return `<div class="item"><span class="icon">${esc(label.charAt(0).toUpperCase())}</span>${esc(label)}<span class="value">${count.toLocaleString()}${cst==='legacy'?' <small>unverified</small>':''}</span></div>`;
    }).join('')||'<p class="unk-note">'+esc(_aiEmptyText(d))+'</p>'}${top.length&&_aiActionHealth(d).bad?'<p class="src-note">'+_aiActionHealth(d).bad+' other per-action counter(s) invalid or unknown.</p>':''}${_aiDrift(d)?'<div class="src-note">'+_cav('Per-action counters and the total counter disagree.',esc(_aiDrift(d)))+'</div>':''}</div>${_ovGo('#engagement','Engagement')}`;
}

// ---- Daily Traffic (traditional dual-line area chart) ----
// Per-day counts. Compatibility rule, by worker version: rows with no "status"
// key come from the worker deployed before day statuses existed, so a positive
// value is unverified and 0 or a non-number is unknown ("legacy"). Any row WITH a
// "status" key comes from a worker that always writes a plain object holding
// each key, so a non-object, a missing key or an unknown status string is
// malformed metadata ("unknown"), never verified. A status that contradicts the
// value (absent but positive, valid but not a count) is "inconsistent".
// Only "valid" and "legacy" values are plotted; everything else is a gap.
const _DAY_ST=['valid','absent','invalid'];
function _dayStatus(r){
  if(!r||typeof r!=='object'||!Object.prototype.hasOwnProperty.call(r,'status'))return null;   // legacy row
  var sm=r.status;
  return sm&&typeof sm==='object'&&!Array.isArray(sm)?sm:false;   // false = malformed
}
function _legacyVal(v){return _isCount(v)&&v>0?{obs:true,v:v,st:'legacy'}:{obs:false,st:'oldunknown'};}
function _dayVal(r,key){
  var v=r&&r[key],sm=_dayStatus(r);
  if(sm===null)return _legacyVal(v);
  var st=sm?sm[key]:undefined;
  if(!_DAY_ST.includes(st))return {obs:false,st:'unknown'};
  if(st==='invalid')return {obs:false,st:'invalid'};
  if(st==='absent')return v===0?{obs:false,st:'absent'}:{obs:false,st:'inconsistent'};
  return _isCount(v)?{obs:true,v:v,st:'valid'}:{obs:false,st:'inconsistent'};
}
// Daily exports = pdf + gdoc + print. Any invalid part = invalid; all absent =
// no counter; some absent = "partial" (the sum covers only the recorded types).
function _exportsDay(r){
  var v=r&&r.exports,sm=_dayStatus(r);
  if(r&&r.exportsSafe===false)return {obs:false,st:'unsafe'};
  if(sm===null)return _legacyVal(v);
  var p=sm?sm.exportParts:undefined;
  if(!p||typeof p!=='object'||Array.isArray(p))return {obs:false,st:'unknown'};
  var sts=['pdf','gdoc','print'].map(function(k){return p[k];});
  if(sts.some(function(x){return !_DAY_ST.includes(x);}))return {obs:false,st:'unknown'};
  if(sts.includes('invalid'))return {obs:false,st:'invalid'};
  if(sts.every(function(x){return x==='absent';}))return v===0?{obs:false,st:'absent'}:{obs:false,st:'inconsistent'};
  if(!_isCount(v))return {obs:false,st:'inconsistent'};
  return {obs:true,v:v,st:sts.every(function(x){return x==='valid';})?'valid':'partial'};
}
function _dayText(x){return x.obs?x.v.toLocaleString()+(x.st==='legacy'?' (unverified)':x.st==='partial'?' (partial)':''):x.st==='absent'?'no counter':x.st==='invalid'?'invalid':x.st==='inconsistent'?'inconsistent':'unknown';}
// "Valid" checks the stored value's format only, not that every event was captured.
var _DAY_NOTE='Counts are what the daily counters stored: a valid value has the right format, but writes can be lost and counting only began once the counter code was deployed.';
function _dayCaveat(name,vals){
  var c={absent:0,invalid:0,unknown:0,oldunknown:0,legacy:0,partial:0,inconsistent:0},ok=0;
  vals.forEach(function(x){if(x.st==='valid')ok++;else c[x.st]++;});
  if(ok===vals.length)return '';
  var p=[ok+' of '+vals.length+' days have a valid stored counter'];
  if(c.absent)p.push(c.absent+' no counter (none recorded: no use or not recording)');
  if(c.invalid)p.push(c.invalid+' invalid');
  if(c.unknown)p.push(c.unknown+' unknown (missing or malformed in this response)');
  if(c.oldunknown)p.push(c.oldunknown+' unknown (no day status reported: 0 or missing cannot be told apart from no counter)');
  if(c.inconsistent)p.push(c.inconsistent+' inconsistent (status contradicts the value)');
  if(c.partial)p.push(c.partial+' partial (some export types had no counter)');
  if(c.legacy)p.push(c.legacy+' have an unverified value (no day status reported; may come from a malformed counter)');
  return name+': '+p.join(', ')+'.';
}
// The chart is absolutely positioned at the card's bottom with this fixed height;
// the header reserves exactly that space, so a taller header (long caveat, larger
// text) grows the card instead of running into the chart.
var TRAFFIC_H=246;
function renderTraffic(d){
  var el=document.getElementById('flow');
  if(!el)return;
  var bd=d.dailyBreakdown||[];
  var slice=periodRows(bd);
  if(!slice.length){el.innerHTML='<div class="empty-data">No traffic data available</div>';return;}

  var vD=slice.map(function(r){return _dayVal(r,'visitors');});
  var aD=slice.map(function(r){return _dayVal(r,'aiUses');});
  var labels=slice.map(function(r){return String(r&&r.day||'').slice(5);});
  var obsV=vD.concat(aD).filter(function(x){return x.obs;}).map(function(x){return x.v;});
  // Round the scale up to a multiple of 4 so the 5 gridline labels are distinct integers.
  var maxV=Math.max(4,Math.ceil((Math.max.apply(null,obsV.concat(0)))/4)*4);
  var notes=[_dayCaveat('Visitors',vD),_dayCaveat('AI uses',aD)].filter(Boolean);
  if(!obsV.length)notes.unshift('No valid daily counts in this window, so nothing is plotted.');
  else if(!notes.length&&obsV.every(function(v){return v===0;}))notes.push('Every day has a recorded count of 0.');
  else if(notes.length)notes.push('Gaps in the lines are days without a plotted value.');
  notes.push(_DAY_NOTE);
  var okDays=function(xs){return xs.filter(function(x){return x.st==='valid';}).length;};
  var flowSum=(!obsV.length?'Nothing plotted: no valid daily counts in this window. ':notes.length>1&&/Gaps/.test(notes[notes.length-2])?'Gaps are days without a plotted value. ':'')
    +'Valid counters: visitors '+okDays(vD)+' of '+vD.length+' days, AI uses '+okDays(aD)+' of '+aD.length+'. Counts are lower bounds.';

  el.innerHTML=bg(GR.pink)+'<div class="in-c">'
    +'<div class="row" style="justify-content:space-between;margin-bottom:'+(TRAFFIC_H+16)+'px"><div><div class="ttl">Daily traffic</div><div class="muted" style="margin-top:4px">Last '+slice.length+' days</div>'+'<div class="unk-note" id="flow-note" style="margin-top:10px;max-width:560px">'+_cav(esc(flowSum),esc(notes.join(' ')))+'</div>'+'</div>'
    +'<div class="legend" style="flex-direction:column;gap:4px;align-items:flex-end"><span><i style="background:#fff"></i>Visitors</span><span><i style="background:#FFD0E6"></i>AI Uses</span></div></div>'
    +'<svg class="fls" style="position:absolute;left:0;bottom:12px" aria-hidden="true"></svg></div><div class="rim"></div>'+_ovGo('#daily','Daily breakdown');

  requestAnimationFrame(function(){
    if(!el.querySelector('.fls'))return;
    var svg=el.querySelector('.fls'),W=el.clientWidth,Hh=TRAFFIC_H,pt=24,pb=28,pa=44,R=W-24;
    svg.setAttribute('width',W);svg.setAttribute('height',Hh);svg.setAttribute('viewBox','0 0 '+W+' '+Hh);
    var n2=slice.length;
    var X2=function(i){return pa+i/Math.max(1,n2-1)*(R-pa);};
    var Y=function(v){return pt+(1-v/maxV)*(Hh-pt-pb);};

    var s='<defs><linearGradient id="flv" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".2"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>'
      +'<linearGradient id="fla" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFD0E6" stop-opacity=".2"/><stop offset="1" stop-color="#FFD0E6" stop-opacity="0"/></linearGradient></defs>';

    // Grid lines
    for(var g=0;g<=4;g++){var gy=pt+g*(Hh-pt-pb)/4;var gv=Math.round(maxV*(1-g/4));
      s+='<line x1="'+pa+'" x2="'+R+'" y1="'+gy+'" y2="'+gy+'" stroke="rgba(255,255,255,.08)"/>';
      s+='<text x="'+(pa-6)+'" y="'+(gy+4)+'" text-anchor="end" font-size="9.5" fill="rgba(255,255,255,.4)" font-family="Geist Mono">'+gv+'</text>';}

    // X labels
    var step=Math.max(1,Math.ceil(n2/(W<410?4:6)));
    for(var i=0;i<n2;i+=step){
      s+='<text x="'+X2(i)+'" y="'+(Hh-6)+'" text-anchor="middle" font-size="10" fill="rgba(255,255,255,.5)" font-family="Geist Mono">'+labels[i]+'</text>';}

    // Areas + lines
    // Lines and areas only over runs of observed days; other days are gaps.
    var runs=function(vals){var out=[],cur=[];vals.forEach(function(x,i){if(x.obs)cur.push([X2(i),Y(x.v)]);else if(cur.length){out.push(cur);cur=[];}});if(cur.length)out.push(cur);return out;};
    [[vD,'#fff','flv','v'],[aD,'#FFD0E6','fla','a']].forEach(function(z){
      runs(z[0]).forEach(function(pts){
        if(pts.length>1){
          s+='<path class="seg-'+z[3]+'" d="'+smoothPath(pts)+'L'+pts[pts.length-1][0]+','+Y(0)+'L'+pts[0][0]+','+Y(0)+'Z" fill="url(#'+z[2]+')"/>';
          s+='<path class="line-'+z[3]+'" d="'+smoothPath(pts)+'" fill="none" stroke="'+z[1]+'" stroke-width="2.4" stroke-linecap="round"/>';
        }
        pts.forEach(function(p){s+='<circle class="dot-'+z[3]+'" cx="'+p[0]+'" cy="'+p[1]+'" r="3" fill="'+z[1]+'" opacity=".6"/>';});
      });
    });

    s+='<line class="hl" y1="'+pt+'" y2="'+(Hh-pb)+'" stroke="#fff" stroke-opacity=".5" opacity="0"/>';
    s+='<rect class="hit" x="'+(pa-10)+'" width="'+(R-pa+20)+'" height="'+Hh+'" fill="transparent"/>';
    svg.innerHTML=s;

    var hit=svg.querySelector('.hit'),hl=svg.querySelector('.hl');
    hit.onpointermove=function(e){var rect=svg.getBoundingClientRect(),z=rect.width/W,x=(e.clientX-rect.left)/z;
      var idx=Math.max(0,Math.min(n2-1,Math.round((x-pa)/(R-pa)*(n2-1))));
      hl.setAttribute('x1',X2(idx));hl.setAttribute('x2',X2(idx));hl.setAttribute('opacity',1);
      showTip(rect.left+X2(idx)*z,rect.top+Y(vD[idx].obs?vD[idx].v:0)*z,slice[idx].day,[['Visitors',_dayText(vD[idx]),'#fff'],['AI Uses',_dayText(aD[idx]),'#FFD0E6'],['Signups',(slice[idx].signups||0).toLocaleString(),'#A9B2FF']]);};
    hit.onpointerleave=function(){hl.setAttribute('opacity',0);hideTip();};
  });
}

// Seven-day counts by feature. The API does not return daily feature series.

// Last-7-day daily counters. With counterMeta.last7 each window is absent (no
// event recorded: no use or not recording), valid or invalid. Older responses
// lack it: positive values are unverified and zero is unknown.
// Only genuinely omitted metadata (counterMeta or its last7 key missing) is an older
// response; a present but null/array/scalar container is malformed -> unknown.
function _last7(d,key,v){
  var cm=d.counterMeta;
  if(cm===undefined||(cm&&typeof cm==='object'&&!Array.isArray(cm)&&!('last7' in cm)))return _isCount(v)&&v>0?'legacy':'unknown';
  if(!cm||typeof cm!=='object'||Array.isArray(cm))return 'unknown';
  var m=cm.last7;
  if(m&&typeof m==='object'&&!Array.isArray(m))return ['absent','valid','invalid'].includes(m[key])?m[key]:'unknown';
  return 'unknown';
}
// The current 7 report-zone days: the last 7 rows must be consecutive ascending dates
// and, when the response says which day it ends on (reportDay), end on that day.
// Duplicate, stale, missing or out-of-order rows give null (unknown), never a window.
// Returns {rows, anchored} or null. anchored=false: reportDay omitted (older response),
// so the rows are a dated window whose currentness is not verified.
function _civilMs(x){
  if(typeof x!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(x))return NaN;
  const t=Date.parse(x+'T12:00:00Z');
  return isFinite(t)&&new Date(t).toISOString().slice(0,10)===x?t:NaN;   // exact round-trip: no Feb 30
}
function _cur7Rows(d){
  const rows=Array.isArray(d.dailyBreakdown)?d.dailyBreakdown.slice(-7):[];
  if(rows.length!==7||!rows.every(r=>r&&isFinite(_civilMs(r.day))))return null;
  for(let i=1;i<7;i++)if(Math.round((_civilMs(rows[i].day)-_civilMs(rows[i-1].day))/864e5)!==1)return null;
  if(!('reportDay' in d))return {rows,anchored:false};
  if(!isFinite(_civilMs(d.reportDay))||rows[6].day!==d.reportDay)return null;
  return {rows,anchored:true};
}
// Print over the last 7 rows from the direct per-day counter (exportCounts.print) and
// its per-day status; never derived as a remainder of other totals.
function _print7(d){
  const W=_cur7Rows(d);
  if(!W)return {st:'unknown',v:0,why:'dates'};
  const rows=W.rows;
  if(!rows.every(r=>r&&r.exportCounts&&typeof r.exportCounts==='object'&&_isCount(r.exportCounts.print)))return {st:'unknown',v:0,why:'not reported'};
  let v=0,valid=0;
  for(const r of rows){
    const st=r.status&&r.status.exportParts&&r.status.exportParts.print, c=r.exportCounts.print;
    if(st==='invalid')return {st:'invalid',v:0};
    if(st==='absent'){if(c!==0)return {st:'inconsistent',v:0};continue;}
    if(st!=='valid')return {st:'unknown',v:0};
    v+=c;valid++;
  }
  if(!Number.isSafeInteger(v))return {st:'unsafe',v:0};
  const st=valid?'valid':'absent', ms=_last7(d,'export_print',v);
  if(ms==='invalid')return {st:'invalid',v:0};
  if(ms==='unknown')return {st:'unknown',v:0};                       // malformed or unrecognised window status
  if(ms==='legacy')return {st:v>0?'legacy':'unknown',v};             // omitted metadata: unverified
  if(!W.anchored)return {st:v>0?'legacy':'unknown',v};               // window not anchored: unverified
  if(ms!==st)return {st:'inconsistent',v:0};                         // window status disagrees with the days
  return {st,v,days:valid};
}
// Status and raw value together (worker contract: featureLast7[f] is written only when
// the 7-day sum is > 0, so omitted + valid = recorded 0; omitted/0 + absent = none).
function _l7Pair(d,key){
  const F=d.featureLast7, fOk=F!=null&&typeof F==='object'&&!Array.isArray(F);
  const raw=fOk?F[key]:undefined, meta=d.counterMeta&&d.counterMeta.last7&&typeof d.counterMeta.last7==='object'&&!Array.isArray(d.counterMeta.last7);
  if(meta&&!('featureLast7' in d))return {st:'unknown',v:0};   // container missing: omission no longer means zero
  if(meta&&!fOk)return {st:'inconsistent',v:0};                // present but null, array or scalar: malformed
  const st=_last7(d,key,raw), U=d.counterMeta&&d.counterMeta.last7Unsafe;
  if(st==='valid'&&Array.isArray(U)&&U.includes(key))return {st:'unsafe',v:0};   // worker: sum outside the safe-integer range, may be inexact
  if(st==='valid'){if(raw===undefined)return {st,v:0};if(typeof raw==='number'&&isFinite(raw)&&raw>Number.MAX_SAFE_INTEGER)return {st:'unsafe',v:0};return _isCount(raw)?{st,v:raw}:{st:'inconsistent',v:0};}
  if(st==='absent')return raw===undefined||raw===0?{st,v:0}:{st:'inconsistent',v:0};
  return {st,v:st==='legacy'?raw:0};
}
function _l7Text(st,v){return st==='unsafe'?'too large to show exactly':st==='inconsistent'?'unknown (value contradicts its status)':st==='valid'?v.toLocaleString():st==='legacy'?v.toLocaleString()+' unverified':st==='absent'?'none recorded':st==='invalid'?'invalid':'unknown';}
// The explicit 7-day range, as of this response (no auto-refresh: an open tab or a
// failed refresh keeps it). The older-day warning needs a valid report zone string; an
// omitted zone is never replaced by the browser's own. _l7Tick re-checks open tabs.
function _zoneToday(tz){
  if(typeof tz!=='string'||!tz)return null;
  try{return new Intl.DateTimeFormat('en-CA',{timeZone:tz}).format(Date.now());}catch(e){return null;}
}
function _l7RangeText(day,tz){
  const first=new Date(_civilMs(day)-6*864e5).toISOString().slice(0,10), today=_zoneToday(tz);
  return 'Window: '+first+' to '+day+(typeof tz==='string'&&today?' ('+tz+' days)':' (report time zone not reported or invalid)')
    +(today&&today>day?'; earlier report day than today ('+today+'); refresh for the current window.':'.');
}
function _l7Range(d){
  if(!isFinite(_civilMs(d.reportDay)))return '';
  return '<span class="l7-range" data-day="'+esc(d.reportDay)+'" data-tz="'+esc(typeof d.reportTimezone==='string'?d.reportTimezone:'')+'">'+esc(_l7RangeText(d.reportDay,d.reportTimezone))+'</span> ';
}
function _l7Tick(){document.querySelectorAll('.l7-range').forEach(function(e){var t=_l7RangeText(e.dataset.day,e.dataset.tz||undefined);if(e.textContent!==t)e.textContent=t;});}
setInterval(_l7Tick,60000);
document.addEventListener('visibilitychange',function(){if(!document.hidden)_l7Tick();});
// Always shown: what a 7-day counter total can and cannot prove.
function _l7Short(d){
  var cd=d.counterMeta&&typeof d.counterMeta.featureCodeDate==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d.counterMeta.featureCodeDate)?d.counterMeta.featureCodeDate:null;
  return 'No counter is not a proven zero'+(cd?' (code dated '+cd+'; the deploy date is not verified)':'')+'.';
}
function _l7Caveat(d){
  var cd=d.counterMeta&&typeof d.counterMeta.featureCodeDate==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d.counterMeta.featureCodeDate)?d.counterMeta.featureCodeDate:null;
  return 'Totals are what the daily counters recorded: a day with no counter adds nothing (no recorded writes, not a proven zero), concurrent writes can be lost, and counting began only once the counter code was deployed'
    +(cd?' (code dated '+cd+'; the deploy date is not verified)':'')+', so totals are lower bounds even when every day has a counter.';
}
function _l7Days(d,key){
  var m=d.counterMeta&&d.counterMeta.last7Days, r=m&&typeof m==='object'&&!Array.isArray(m)?m[key]:undefined;
  return r&&typeof r==='object'&&['valid','absent','invalid'].every(function(k){return _isCount(r[k]);})&&r.valid+r.absent+r.invalid===7?r:null;
}
function _l7Partial(d,keys,labels){
  var p=[];keys.forEach(function(k,i){var r=_l7Days(d,k);if(r&&r.valid&&r.absent)p.push(labels[i]+': '+r.valid+' of 7 days have a counter');});
  return p.length?p.join('; ')+'.':'';
}
function _l7Summary(sts,noun){
  var c=function(x){return sts.filter(function(s){return s===x;}).length;};
  if(c('absent')===sts.length)return 'No '+noun+' recorded in the last 7 days: either none happened or nothing was recording.';
  var parts=[];
  if(c('invalid'))parts.push(c('invalid')+' counter'+(c('invalid')===1?' has':'s have')+' invalid values and '+(c('invalid')===1?'is':'are')+' left out');
  if(c('unknown'))parts.push(c('unknown')+' '+(c('unknown')===1?'is':'are')+' unknown (status not reported or malformed in this response)');
  if(c('unsafe'))parts.push(c('unsafe')+' '+(c('unsafe')===1?'total exceeds':'totals exceed')+' the exactly representable range and '+(c('unsafe')===1?'is':'are')+' not shown');
  if(c('inconsistent'))parts.push(c('inconsistent')+' '+(c('inconsistent')===1?'value contradicts its':'values contradict their')+' counter status and '+(c('inconsistent')===1?'is':'are')+' unknown');
  if(c('legacy'))parts.push('values are unverified (no counter status reported)');
  return parts.length?parts.join('; ')+'.':'';
}
function renderFeatureAdoption(d){
  const features=[['PDF','download_pdf'],['Docs','export_gdoc'],['Layout','template_select'],['Letter','cover_letter_open'],['Prep','interview_prep_open']];
  const rows=features.map(([label,key])=>({label,key,..._l7Pair(d,key)}));
  const shown=rows.filter(r=>r.st==='valid'||r.st==='legacy'), fsum=shown.reduce((s,r)=>s+r.v,0);
  const peak=Math.max(1,...rows.map(r=>r.v));
  const note=_l7Summary(rows.map(r=>r.st),'feature events');
  document.getElementById('crypto').innerHTML=`<div class="row"><h2>Feature usage</h2><small>Last 7 days</small></div>
    ${shown.length?(Number.isSafeInteger(fsum)?`<p class="tot"><span class="num">${fsum.toLocaleString()}</span> <span>events recorded by daily counters</span></p>`:'<p class="unk-note">Event total too large to show exactly.</p>'):''}
    ${note?`<p class="unk-note">${esc(note)}</p>`:''}
    <div class="src-note l7-cav">${_l7Range(d)}${_cav(esc([_l7Partial(d,features.map(f=>f[1]),features.map(f=>f[0])),'Events, not users; lower bounds.',_l7Short(d)].filter(Boolean).join(' ')),esc(_l7Caveat(d)))}</div>
    <div class="bars">${rows.map(r=>`<div ${chartValue(r.key.replaceAll("_"," "),_l7Text(r.st,r.v)+" · Last 7 days")} style="height:${r.v*100/peak}%"><span>${r.st==='valid'||r.st==='legacy'?r.v:r.st==='absent'?'-':'?'}</span><small>${r.label}</small></div>`).join('')}</div>${_ovGo('#engagement','Engagement')}`;
}

function renderExportBars(d){
  const cur7=_cur7Rows(d), days7=(cur7?cur7.rows:[]).map(_exportsDay);
  const win=!cur7?'':cur7.anchored?'Last 7 days':'Rows dated '+cur7.rows[0].day+' to '+cur7.rows[6].day+' (report day not reported in this response, so not verified as the current 7 days)';
  const total=days7.reduce((sum,x)=>sum+(x.obs?x.v:0),0), totalSafe=Number.isSafeInteger(total);
  const badDays=days7.filter(x=>!x.obs&&x.st!=='absent').length;
  const P=_l7Pair(d,'download_pdf'), G=_l7Pair(d,'export_gdoc');
  const meta=d.counterMeta&&d.counterMeta.last7&&typeof d.counterMeta.last7==='object'&&!Array.isArray(d.counterMeta.last7);
  const PR=_print7(d);
  const formats=[['PDF','download_pdf',P],['Google Docs','export_gdoc',G]];
  if(PR.st!=='absent'&&!(PR.why==='not reported'&&(!meta||_last7(d,'export_print',0)==='absent')))formats.push(['Print','export_print',PR]);
  const sts=formats.map(f=>f[2].st);
  const ok=sts.some(s=>s==='valid'||s==='legacy'),bad=sts.some(s=>s==='invalid'||s==='unknown');
  const note=_l7Summary(meta&&formats.length===2?sts.concat(['absent']):sts,'exports');
  document.getElementById('stocks').innerHTML=`<h2>Exports</h2>${!cur7?'<p class="unk-note" id="exp-dates">Export total unknown: the daily rows in this response are not 7 consecutive days ending on the report day.</p>':!totalSafe?'<p class="unk-note" id="exp-unsafe">Export total too large to show exactly.</p>':ok?`<div><p class="tot"><span class="num">${total.toLocaleString()}</span> <span>exports recorded</span></p><p>${esc(win)}${badDays?'; excludes '+badDays+' day'+(badDays===1?'':'s')+' with invalid, inconsistent, unknown or too-large counts':bad?'; some export types have invalid or unknown counters':''}</p></div>`:''}
    ${note?`<p class="unk-note">${esc(note)}</p>`:''}
    <div class="src-note l7-cav">${cur7&&cur7.anchored?_l7Range(d):''}${_cav(esc([PR.why&&!meta&&total>P.v+G.v?'The total includes formats this response does not break down.':'',_l7Partial(d,['download_pdf','export_gdoc','export_print'],['PDF','Google Docs','Print']),'Export events, not users; lower bounds.',_l7Short(d)].filter(Boolean).join(' ')),esc(_l7Caveat(d)))}</div>
    <div class="end">${formats.map(([name,,x])=>`<div class="item">${name}<span class="value">${esc(_l7Text(x.st,x.v))}</span></div>`).join('')}</div>${_ovGo('#engagement','Engagement')}`;
}

function setupPeriod(){
  var host=document.getElementById('period');
  if(!host)return;
  var items=['7d','14d','30d'];
  host.innerHTML=items.map(function(k){return'<button type="button" aria-pressed="'+(S.period===k)+'">'+k+'</button>';}).join('');
  host.querySelectorAll('button').forEach(button=>{
    button.onclick=()=>setPeriod(button.textContent);
  });
}

function setPeriod(period){
  if(S.period===period)return;
  S.period=period;
  remember('period',period);
  document.querySelectorAll('#period button').forEach(button=>{
    button.setAttribute('aria-pressed',button.textContent===period);
  });
  if(!LAST_ANALYTICS)return;
  renderUserGrowth(LAST_ANALYTICS);
  renderTraffic(LAST_ANALYTICS);
  renderDailyBreakdown(LAST_ANALYTICS.dailyBreakdown||[]);
}

// Headline figures: same fields and validation as the cards below; nothing new is computed.
function renderKpiStrip(d){
  const n=v=>_isCount(v)?v.toLocaleString():null;
  const unk=why=>'<span class="unk">unknown</span><small class="kpi-why">'+esc(why)+'</small>';
  const pct=(r,zero)=>r.ok?'<span>'+r.rate+'<span class="kpi-u">%</span></span>':unk(_ratioWhy(r,zero));
  const sr=_ratio(d.wau,d.mau,d.stickiness),act=_activation(d),ar=act.r,rr=_returnRatio(d);
  const cur=d.last7Signups,prev=d.prev7Signups;
  const delta=_isCount(cur)&&_isCount(prev)?cur-prev:null;
  const cells=[
    ['Total users',n(d.total)||unk('not in this response'),'Current account records, all time'+(_isCount(d.userRecordsUnreadable)?(d.userRecordsUnreadable?'; '+d.userRecordsUnreadable.toLocaleString()+' unreadable not included':''):'; unreadable records unknown'),'#users'],
    ['New signups, 7 days',n(cur)!=null?n(cur)+(delta==null?'':'<small class="kpi-delta '+(delta<0?'down':'up')+'">'+(delta>0?'+':'')+delta+' vs prior 7</small>'):unk('not in this response'),'Dated current accounts created in the last 7 report-zone days, today partial'+(_isCount(d.undatedAccounts)&&d.undatedAccounts?'; '+d.undatedAccounts.toLocaleString()+' undated not included':!_isCount(d.undatedAccounts)?'; undated accounts unknown':''),'#acquisition'],
    ['Weekly active',n(d.wau)!=null?n(d.wau)+(sr.ok?'<small class="kpi-delta">'+sr.rate+'% of monthly</small>':''):unk('not in this response'),'Recorded activity in the last 7 days, today partial','#engagement'],
    ['Activation rate',pct(ar,'no users yet'),act.src==='legacy'?'Used AI or exported (legacy count), all users':'Recorded AI or export, all users','#engagement'],
    ['Recorded return rate',pct(rr,'no tracked users'),'2+ recorded active days, tracked users; not complete retention','#engagement']];
  document.getElementById('kpi-list').innerHTML=cells.map(([label,val,def,href])=>
    `<div class="kpi"><dt>${label}</dt><dd class="kpi-num">${val}</dd><dd class="kpi-def">${def} <a class="kpi-link" href="${href}" aria-label="${label}: details">Details</a></dd></div>`).join('');
}
// Corner link from a tile to the view that holds its full detail. Text-free (icon plus
// aria-label) so it adds nothing to the tile's reading text.
function _ovGo(href,view){
  return '<a class="ov-go" href="'+href+'" aria-label="Open '+esc(view)+'"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 11 11 5M6.5 5H11v4.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg></a>';
}

// Compact world map. The map itself is drawn by the Growth view's renderMiniMap; this
// tile adds the located-user summary and top countries as text. Same validity rule as
// the Growth map: uppercase ISO alpha-2 keys with positive counts; anything else is
// malformed and left out, never counted as 0.
function renderOverviewMap(d){
  const el=document.getElementById('ov-map');
  if(!el)return;
  const raw=d?d.geoCountry:undefined;
  const head='<div class="row"><h2 id="ov-map-h">Users by country</h2><small>All time</small></div>';
  const go=_ovGo('#growth','Growth');
  if(!raw||typeof raw!=='object'||Array.isArray(raw)){el.innerHTML=head+'<p class="unk-note" id="ov-map-state" data-state="no-data">Country data is not in this response, so the map is not shown.</p>'+go;return;}
  const data={};let bad=0;
  Object.keys(raw).forEach(k=>{const v=raw[k];if(_isCount(v)&&v>0&&/^[A-Z]{2}$/.test(k))data[k]=v;else bad++;});
  const codes=Object.keys(data).sort((a,b)=>data[b]-data[a]||(a<b?-1:1));
  const located=codes.reduce((s,k)=>s+data[k],0);
  const badTxt=bad?' '+bad+' malformed country '+(bad===1?'entry was':'entries were')+' left out.':'';
  if(!codes.length){
    el.innerHTML=head+'<p class="unk-note" id="ov-map-state" data-state="empty">'+(bad?'All '+bad+' country '+(bad===1?'entry is':'entries are')+' malformed, so no countries are shown.':'No users have a recorded country yet, so the map is empty.')+'</p>'+go;
    return;
  }
  const names=typeof WORLD_MAP_NAMES==='object'&&WORLD_MAP_NAMES?WORLD_MAP_NAMES:{};
  const pct=k=>Math.round(data[k]/located*1000)/10;
  const top=codes.slice(0,3).map(k=>'<li><span class="ov-cc">'+esc(k)+'</span><span class="ov-cn">'+esc(names[k]||k)+'</span><span class="value">'+data[k].toLocaleString()+'</span><small>'+pct(k)+'%</small></li>').join('');
  el.innerHTML=head
    +'<p class="ov-map-sum"><span class="ov-map-big">'+codes.length.toLocaleString()+'</span><span>'+(codes.length===1?'country':'countries')+', '+located.toLocaleString()+' located user'+(located===1?'':'s')+'</span></p>'
    +'<div class="ov-map-canvas" id="ov-map-canvas"></div>'
    +'<ol class="ov-map-top" aria-label="Top countries by located users">'+top+'</ol>'
    +'<p class="src-note">Each user\'s most recent country; shares are of located users.'+badTxt+'</p>'+go;
  const canvas=el.querySelector('#ov-map-canvas');
  let why=null;
  if(typeof renderMiniMap!=='function')why='The map is not available in this build; the top countries are listed below.';
  else{try{renderMiniMap(canvas,raw);}catch(e){console.warn('mini map',e);why='The map could not be drawn; the top countries are listed below.';}}
  if(why){canvas.innerHTML='<p class="unk-note" id="ov-map-state" data-state="no-map">'+why+'</p>';canvas.classList.add('is-off');}
  else canvas.setAttribute('data-state','map');
}

// System status from the monitoring report the System view already loaded (SENTRY_VIEW,
// set in system.js). Read-only: the staleness rule mirrors renderSentryView (server age
// plus time since arrival, latched; missing age is stale), so this tile never shows a
// report as current when the System view would not.
function _ovAgo(ms){
  const m=Math.round(ms/60000);
  return m<1?'under a minute':m<60?m+' min':m<1440?Math.round(m/60)+' h':Math.round(m/1440)+' d';
}
function _ovSentry(){
  const V=typeof SENTRY_VIEW!=='undefined'?SENTRY_VIEW:null;
  if(!V||!V.data||typeof V.data!=='object')return null;
  const d=V.data,num=v=>typeof v==='number'&&isFinite(v);
  const limit=num(d.staleAfterMs)&&d.staleAfterMs>0?d.staleAfterMs:15*60000;
  const ageKnown=!!d.report&&num(d.reportAgeMs)&&d.reportAgeMs>=0;
  const elapsed=Math.max(V.maxElapsed||0,performance.now()-V.perf,Date.now()-V.wall);
  const age=ageKnown?d.reportAgeMs+elapsed:null;
  return {report:d.report&&typeof d.report==='object'?d.report:null,age,stale:!!V.staleLatched||!ageKnown||!!d.stale||age>limit,limit};
}
var _OV_SYS_KEY='',_OV_SYS_SEEN=false;
function renderOverviewSystem(){
  const el=document.getElementById('ov-sys');
  if(!el)return;
  const s=_ovSentry();
  // Loading until a refresh has been seen running and has finished (app.js _refreshing).
  let busy=typeof _refreshing!=='undefined'&&_refreshing;
  if(busy)_OV_SYS_SEEN=true;else if(!_OV_SYS_SEEN)busy=true;
  const names=typeof SENTRY_FRIENDLY==='object'&&SENTRY_FRIENDLY?SENTRY_FRIENDLY:{};
  let state,title,body='';
  if(!s){
    state=busy?'loading':'unavailable';
    title=busy?'Checking monitoring...':'Monitoring unavailable';
    body=busy?'':'<p>The latest health report could not be loaded. Open System to retry.</p>';
  }else if(!s.report){
    state='none';title='No health check yet';body='<p>No health check has been recorded yet.</p>';
  }else if(s.stale){
    state='unknown';title='Status unknown';
    body='<p>'+(s.age!=null?'The last report is '+_ovAgo(s.age)+' old, too old to show current status':'Report age unknown, so current status is not shown')+' (checks run every 5 min).</p>';
  }else{
    const r=s.report,checks=Array.isArray(r.checks)?r.checks.filter(c=>c&&typeof c==='object'):[];
    const known={ok:['ok','All systems go'],degraded:['warn','Degraded'],down:['fail','Outage detected']};
    const k=known[r.overallStatus];
    state=k?k[0]:'unknown';title=k?k[1]:'Status not recognized';
    const n=st=>checks.filter(c=>c.status===st).length;
    const parts=[[n('ok'),'healthy'],[n('warn'),'degraded'],[n('fail'),'down'],[n('unconfigured'),'not configured']].filter(p=>p[0]).map(p=>p[0]+' '+p[1]);
    const other=checks.length-n('ok')-n('warn')-n('fail')-n('unconfigured');
    if(other)parts.push(other+' unknown');
    const issues=checks.filter(c=>c.status==='fail'||c.status==='warn').slice(0,3).map(c=>'<li><i style="--dot:'+(c.status==='fail'?'#ef4444':'#eab308')+'"></i>'+esc(names[c.name]||c.name)+'<span class="value">'+(c.status==='fail'?'down':'degraded')+'</span></li>').join('');
    body='<p class="ov-sys-counts">'+(checks.length?checks.length+' services: '+parts.join(', '):'No service checks in this report')+'</p>'
      +(issues?'<ul class="ov-sys-issues">'+issues+'</ul>':'')
      +'<p class="src-note">Last check '+_ovAgo(s.age)+' ago; checks run every 5 min.</p>';
  }
  const html='<div class="row"><h2 id="ov-sys-h">System status</h2></div><p class="ov-sys-state" data-state="'+state+'"><i aria-hidden="true"></i><b>'+title+'</b></p>'+body+_ovGo('#system','System');
  if(html===_OV_SYS_KEY)return;   // unchanged: leave the DOM (and focus) alone
  _OV_SYS_KEY=html;
  el.innerHTML=html;
}
// The monitoring request settles independently of analytics; re-read it on a light
// heartbeat (the tile only rewrites when its text changes) and when the tab returns.
setInterval(renderOverviewSystem,3000);
document.addEventListener('visibilitychange',function(){if(!document.hidden)renderOverviewSystem();});

// A hidden view measures 0 wide. When Overview is shown again, redraw the width-measured
// charts from the latest data (app.js only redraws when the width changed, which misses
// data that arrived while another view was open).
window.addEventListener('admin:view',function(e){
  if(e.detail!=='overview'||!LAST_ANALYTICS)return;
  renderUserGrowth(LAST_ANALYTICS);
  renderTraffic(LAST_ANALYTICS);
  renderOverviewSystem();
});

function renderBento(d){
  renderKpiStrip(d);
  renderUserGrowth(d);
  renderActivation(d);
  renderMomentum(d);
  renderTopAI(d);
  renderTraffic(d);
  renderFeatureAdoption(d);
  renderExportBars(d);
  renderOverviewMap(d);
  renderOverviewSystem();
  // Trigger entrance animation
  requestAnimationFrame(function(){var g=document.getElementById('bento-grid');if(g){g.classList.add('in');g.querySelectorAll('.card').forEach(function(c,i){c.style.transitionDelay=(i*60)+'ms';});}});
}

async function loadAnalytics(){
  var d=await apiGet('/admin/analytics');
  document.getElementById('bento-grid').hidden=false;
  document.getElementById('kpi-strip').hidden=false;   // a first-load failure hides both
  renderBento(d);
  renderGeoMap(d.geoCountry, d.total);
  renderOnboarding(d.onboarding);
  renderProfileOnboarding(d.onboarding);
  renderRetention(d);
  renderAiBars(d.aiByAction||{},d.usersByFeature||{},d);
  renderFeatureBars(d.featureUsage||{},d.usersByNonAiFeature||{},d.featureLast7||{},d);
  renderExports(d);
  renderOutcomes(d);
  renderTemplateBars(d.templatePicks||{});
  renderDailyBreakdown(d.dailyBreakdown||[]);
  _renderHBars('channel-bars',d.channels||{},'#6d9dfc');
  _renderHBars('attribution-bars',d.attribution||{},'#8a73f8');

  LAST_ANALYTICS=d;
  try{renderQuality(d.quality);}catch(e){console.warn('quality',e);}
  // Populate acquisition hero chips
  var chCh=document.getElementById('acq-channel-chip');
  if(chCh){var chTotal=Object.values(d.channels||{}).reduce(function(s,v){return s+v;},0);chCh.textContent=chTotal.toLocaleString()+' total';}
  var srcCh=document.getElementById('acq-source-chip');
  if(srcCh){var srcTotal=Object.values(d.attribution||{}).reduce(function(s,v){return s+v;},0);srcCh.textContent=srcTotal.toLocaleString()+' responses';}

}

