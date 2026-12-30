var _Q=null;
function _pct(v){return v==null?'<span class="unk">unknown</span>':v+'%';}
function _qRows(id,rows){var tb=document.querySelector('#'+id+' tbody');if(!tb)return;var cols=document.querySelectorAll('#'+id+' thead th').length||1;tb.innerHTML=rows.join('')||'<tr><td colspan="'+cols+'" class="unk">No data</td></tr>';}
function _dl(id,items){var el=document.getElementById(id);if(!el)return;el.innerHTML=items.map(function(it){
  if(it.h)return'<div class="q-h">'+esc(it.h)+'</div>';
  return'<dt>'+esc(it[0])+'</dt><dd>'+(it[2]?it[1]:esc(it[1]))+'</dd>';}).join('');}
// Outcome responses. Coverage = answered / exporters in the same cohort; win share is
// among respondents only and is never shown as 0% when nobody answered.
function _outcomeRows(o){
  var amongExp=_isCount(o.respondentsAmongExporters)?o.respondentsAmongExporters:null;
  var unk='<span class="unk">unknown in this response</span>';
  // A rate is shown only when both counts are valid and the denominator is positive; the
  // worker's rate is preferred, else derived from those same two counts. Never from absent values.
  var den=_isCount(o.exportersSince)?o.exportersSince:null, cov;
  if(den==null)cov=unk;
  else if(den===0)cov='<span class="unk">none in the cohort yet</span>';
  else if(amongExp==null||amongExp>den)cov=unk;
  else cov=amongExp+' of '+den+' ('+_pct(_isNum(o.responseRateProxy)?o.responseRateProxy:Math.round(amongExp/den*1000)/10)+')';
  var win=!_isCount(o.respondents)?unk:!o.respondents?'<span class="unk">no responses yet</span>':!_isCount(o.respondentsWithWin)||o.respondentsWithWin>o.respondents?unk:o.respondentsWithWin+' of '+o.respondents+' ('+_pct(_isNum(o.winShareOfRespondents)?o.winShareOfRespondents:Math.round(o.respondentsWithWin/o.respondents*1000)/10)+')';
  var n=function(label,v){return [label,_isCount(v)?String(v):unk,true];};
  return [{h:'Cohort'},n('Cohort size: '+_cohortDef(o),o.exportersSince),['Cohort coverage: of those, answered',cov,true],
    {h:'All respondents, any signup date'},n('Users who answered, all time',o.respondents),
    {h:'Answers logged, all time ('+(_isCount(o.responses)?o.responses:'unknown')+')'},n('Interview',o.interview),n('Offer',o.offer),n('No result yet',o.no),
    {h:'Among all respondents'},['Reported an interview or offer',win,true]];
}
// Outcome cohort: accounts created (New York date) on or after o.since that have ever exported.
// Export dates are not stored per user, so this is a signup cohort, not an export-date window.
function _cohortDef(o){return 'accounts created on or after '+(o.since||'an unknown date')+' that have ever exported';}
function _cohortCoverage(o){
  var n=o.exportersSince,a=o.respondentsAmongExporters,c=' (signed up from '+esc(o.since||'an unknown date')+', ever exported)';
  if(!_isCount(n)||(n&&(!_isCount(a)||a>n)))return 'Cohort coverage unknown.';
  return 'Cohort coverage: '+(n?a+' of '+n+' answered':'none yet')+c+'.';
}
function _isNum(v){return typeof v==='number'&&isFinite(v);}
function _sorted(o){return Object.keys(o||{}).sort(function(a,b){return o[b]-o[a];});}
var CATEGORY_LABEL={not_asked:'"Other" sent by a hidden form default (2026-12-06 onward): not asked',other_or_default:'"Other" or server default (cannot tell apart)',not_provided:'No answer stored (not asked, Google sign-in, or no default)'};
// Absolute time in the reporting timezone, labelled, so viewers elsewhere read the same instant.
function _fmtTz(ts,tz){
  try{return new Date(ts).toLocaleString('en-US',{timeZone:tz||'UTC',year:'numeric',month:'short',day:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short'})+' ('+(tz||'UTC')+')';}
  catch(e){return new Date(ts).toISOString().replace('.000','')+' (UTC)';}
}
function renderQuality(q){
  _Q=q;if(!q)return;
  var defs=document.getElementById('q-defs');
  if(defs)defs.textContent='Last 30 days: '+q.windows.last30[0]+' to '+q.windows.last30[1]+' ('+q.timezone+', today partial). Generated '+new Date(q.generatedAt).toLocaleString()+'.';
  _qRows('q-coverage',q.coverage.map(function(c){
    // Short per-row tags; their meaning is in the section Details (#cov-details).
    var tag=function(t,title){return'<br><span class="q-tag"'+(title?' title="'+esc(title)+'"':'')+'>'+t+'</span>';};
    var dep=c.deployVerified?tag('verified deploy '+esc(c.deployVerified))
      :tag('code date'+(c.deployDateInvalid?'; set deploy date "'+esc(c.deployDateInvalid)+'" ignored (invalid)':''));
    var caveats=[];
    if(c.rolloutLowerBound)caveats.push('rollout');
    if(c.writeLossPossible)caveats.push('write loss');
    var rate=c.rate==null?'<span class="unk">unknown</span>':(c.lowerBound?'at least ':'')+_pct(c.rate)+(caveats.length?tag(caveats.join(', ')):'');
    return'<tr><th scope="row">'+esc(c.metric)+'</th><td>'+esc(c.cohortStart||c.since)+dep+'</td><td class="num">'+c.eligible+'</td><td class="num">'+c.withData+'</td><td class="num">'+rate+'</td></tr>';}));
  var cvn=document.getElementById('cov-notes');
  if(cvn)cvn.innerHTML=q.coverage.filter(function(c){return c.note;}).map(function(c){return'<dt>'+esc(c.metric)+'</dt><dd>'+esc(c.note)+'</dd>';}).join('');
  var oc=q.onboardingSameCohort,onb=document.getElementById('q-onb-cohort');
  if(onb)onb.textContent='Same cohort (created since '+oc.since+', '+oc.eligible+' users): '+oc.answered+' saved onboarding answers, '+oc.eventRecorded+' have the Onboarding Done event'
    +(oc.lowerBound?' (event deploy not verified, so the event count is a lower bound).':' (event deploy verified; cohort starts the day after it).')+(q.usersMissingCreatedAt?' '+q.usersMissingCreatedAt+' user record(s) without a signup date are excluded.':'');
  _qRows('q-cohorts',q.cohorts.map(function(c){
    var r=function(n,rate){return n+' <span style="color:var(--t3)">('+_pct(rate)+')</span>';};
    var sub=function(t){return'<br><span style="color:var(--t3);font-size:12px">'+t+'</span>';};
    var young=c.signups-c.mature;
    var act;
    if(!c.mature)act='<span class="unk">pending</span>';
    else if(!c.d7TimedEligible)act='<span class="unk">unknown</span>'+sub((q.cohortMeta||{}).firstObservedTimestamp?'no mature signups after the earliest first-use timestamp':'no first-use timestamp observed yet');
    else act=c.activatedD7+' of '+c.d7TimedEligible+' <span style="color:var(--t3)">(at least '+_pct(c.recordedActivationD7Share)+')</span>'
      +sub((c.activationUnknownD7?c.activationUnknownD7+' timing unknown, ':'')+c.noRecordedEventD7+' no record'+(c.mature>c.d7TimedEligible?', '+(c.mature-c.d7TimedEligible)+' before timestamps':''));
    var ret;
    if(!c.mature)ret='<span class="unk">pending</span>';
    else if(!c.d7Eligible)ret='<span class="unk">unknown</span>';
    else ret=(c.returnApproximate?'about ':'')+r(c.returnedD7,c.returnD7Rate)+sub('of '+c.d7Eligible+(c.returnUnknown?', '+c.returnUnknown+' unknown':'')+(c.returnApproximate?', approx.':''));
    if(young&&c.mature){act+=sub(young+' still pending');ret+=sub(young+' still pending');}
    return'<tr><th scope="row">'+esc(c.week)+'</th><td class="num">'+c.signups+'</td><td class="num">'+r(c.activated,c.activationRate)+'</td><td class="num">'+r(c.exported,c.exportRate)+'</td><td class="num">'+act+'</td><td class="num">'+ret+'</td></tr>';}));
  var cn=document.getElementById('q-cohort-note'),cm=q.cohortMeta||{};
  if(cn)cn.innerHTML=_cav(esc('Day 0 = signup day ('+q.timezone+'). Day-based columns include only users past day 7. Activation is a lower bound'+(cm.dayBucketsInNY?'; returns are approximate':'')+(cm.firstObservedTimestamp?'':'; activation timing unknown')+'.'),esc(''+'Any-time columns have no window, so older weeks have had longer. Day 0 is the signup day ('+q.timezone+'); day-based columns count only users whose day 7 has passed. '
    +'Recorded activation uses first-use timestamps, which only exist going forward: '
    +(cm.firstObservedTimestamp?'the earliest one observed in the data is '+_fmtTz(cm.firstObservedTimestamp,q.timezone)+'. Only users created after it are counted; that is an observed boundary, not a deploy date, and does not prove every later event was recorded. ':'none has been observed yet, so this column is unknown. ')
    +'"No record" is not proof of no activity (a lost write leaves no trace), so the share is a lower bound.'
    +(cm.invalidTimestamps?' '+cm.invalidTimestamps+' invalid timestamp(s) ignored.':'')
    +(function(b){if(!b)return'';
      var base=' Activity days switched from UTC to '+q.timezone+' in code on '+b.codeDate+' (earlier weeks are unknown). ';
      return b.deployVerified
        ?base+'The switch was verified deployed on '+b.deployVerified+'; returns for signups on or before that day are approximate (activity near midnight may be one day off).'
        :base+'The deploy date is not verified, so every return shown is approximate: activity near midnight may be one day off.';})(cm.dayBucketsInNY)));
  var a=q.acquisition;
  var acqSub=document.getElementById('q-acq-sub');if(acqSub)acqSub.textContent='Users created since '+a.since+' ('+a.eligible+')';
  _qRows('q-acq',[['Both first-touch and self-report','both'],['First-touch only','firstTouchOnly'],['Self-report only','selfReportOnly'],['Neither (unknown)','neither']].map(function(r){
    return'<tr><th scope="row">'+r[0]+'</th><td class="num">'+a[r[1]]+'</td><td class="num">'+a.last30[r[1]]+'</td></tr>';}));
  var o=q.outcomes;
  _dl('q-out',_outcomeRows(o));
  var on=document.getElementById('q-out-note');if(on)on.innerHTML=_cav(esc('Coverage: signup cohort ('+_cohortDef(o)+', New York date). Respondents: all time. ')
      +(!_isCount(o.respondents)?'Response counts missing: coverage and win share unknown.':o.respondents?'No response is unknown, not a loss.':'No responses yet: no win share, not evidence of zero wins.'),
    esc('The cohort is set by account creation date, not export date: export dates are not stored per user, so an older account that exported recently is outside it, while still counted among all respondents. '+(o.note||'')+' Zero reported wins is not evidence of zero wins.'));
  var tax=[{h:'Signup category'}];
  _sorted(q.categories).forEach(function(k){tax.push([CATEGORY_LABEL[k]||k,q.categories[k]]);});
  tax.push({h:'Search stage (normalized)'});
  _sorted(q.stages).forEach(function(k){tax.push([k,q.stages[k]]);});
  _dl('q-tax',tax);
  var c=q.consent,d=LAST_ANALYTICS||{},pp=d.pdfPath||{},te=d.templateExports||{};
  var exp=[{h:'PDF path (since '+(q.since.exportVariants||'')+')'}];
  if(Object.keys(pp).length){exp.push(['Server PDF',pp.server||0]);exp.push(['Print dialog (save not confirmed)',pp.print_fallback||0]);}
  else exp.push(['Not recorded yet','<span class="unk">unknown</span>',true]);
  exp.push({h:'Exports by template'});
  if(Object.keys(te).length)_sorted(te).slice(0,8).forEach(function(k){exp.push([k+' (picked '+((d.templatePicks||{})[k]||0)+')',te[k]]);});
  else exp.push(['Not recorded yet','<span class="unk">unknown</span>',true]);
  exp.push({h:'Consent records'});
  exp.push(['Users with a consent record',c.docs]);exp.push(['Testimonial contact: yes',c.testimonial_contact]);exp.push(['Research: yes',c.research]);exp.push(['Marketing: yes',c.marketing]);
  exp.push(['Profile follow-up toggle on',c.profileFollowupFlag]);
  exp.push(['...without a consent record',c.flagWithoutConsent]);
  _dl('q-exp',exp);
}
function _csv(rows){return rows.map(function(r){return r.map(function(v){v=v==null?'':String(v);return /[",\n]/.test(v)?'"'+v.replace(/"/g,'""')+'"':v;}).join(',');}).join('\n');}
function downloadQualityCsv(kind){
  if(!_Q)return;
  var rows;
  if(kind==='coverage')rows=[['field','cohort_start','writer_code_date','deploy_date_verified','deploy_date_invalid','eligible_users','with_data','coverage_pct','coverage_is_lower_bound','rollout_lower_bound','write_loss_possible','note']].concat(_Q.coverage.map(function(c){return[c.metric,c.cohortStart||c.since,c.codeDate||c.since,c.deployVerified||'',c.deployDateInvalid||'',c.eligible,c.withData,c.rate,c.lowerBound?'yes':'no',c.rolloutLowerBound?'yes':'no',c.writeLossPossible?'yes':'no',c.note];}));
  else rows=[['week_start','signups','used_ai_or_exported_any_time','exported_any_time','mature','timed_eligible','recorded_activation_d7','activation_timing_unknown_d7','no_recorded_event_d7','recorded_activation_d7_share_lower_bound_pct','return_known','returned_d7','return_unknown','return_approximate']].concat(_Q.cohorts.map(function(c){return[c.week,c.signups,c.activated,c.exported,c.mature,c.d7TimedEligible,c.mature&&c.d7TimedEligible?c.activatedD7:'',c.mature&&c.d7TimedEligible?c.activationUnknownD7:'',c.mature&&c.d7TimedEligible?c.noRecordedEventD7:'',c.recordedActivationD7Share,c.mature?c.d7Eligible:'',c.mature&&c.d7Eligible?c.returnedD7:'',c.mature?c.returnUnknown:'',c.mature&&c.d7Eligible?c.returnApproximate||0:''];}));
  var url=URL.createObjectURL(new Blob([_csv(rows)+'\n'],{type:'text/csv'}));
  var a=document.createElement('a');a.href=url;a.download='applio-'+kind+'-'+_Q.windows.last30[1]+'.csv';document.body.appendChild(a);a.click();a.remove();
  setTimeout(function(){URL.revokeObjectURL(url);},1000);
}
document.addEventListener('click',function(e){var b=e.target.closest&&e.target.closest('.q-csv');if(b)downloadQualityCsv(b.dataset.csv);});

/* ================================================================
   NAV + INIT + REFRESH
   ================================================================ */
