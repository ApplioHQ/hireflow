
/* ---- Testimonials ---- */
// Shows only what the user approved for display: quote, and name/title/company unless
// they chose anonymous. The response also carries the account email; it is never rendered.
function _tstStatus(t){
  if(t.publishable)return{cls:'ok',label:'Approved'};
  if(t.status==='approved')return{cls:'warn',label:'Approved, no channel cleared'};
  if(!t.status)return{cls:'',label:'Status not recorded'};
  if(t.status==='submitted'||t.status==='draft')return{cls:'',label:'Pending'};
  return{cls:'',label:String(t.status)};
}
function _tstCard(t){
  var anon=t.attribution==='anonymous';
  var who=anon?'Anonymous':(t.name?esc(t.name):'<span class="unk">Name not given</span>');
  var role=anon?'':[t.title,t.company].filter(Boolean).map(esc).join(' at ');
  var d=t.updatedAt?new Date(t.updatedAt):null;
  var when=d&&isFinite(d)?d.toLocaleDateString(undefined,{month:'short',day:'numeric',year:'numeric'}):'';
  var st=_tstStatus(t);
  var ch=t.publishable?(t.channels||[]).map(function(c){return'<span class="tst-ch">'+esc(c)+'</span>';}).join(''):'';
  return'<figure class="tst-card'+(t.publishable?' is-ok':'')+'">'
    +'<blockquote>'+esc(String(t.quote).trim())+'</blockquote>'
    +'<figcaption><span class="tst-who"><b>'+who+'</b>'+(role?'<span>'+role+'</span>':'')+'</span>'
    +'<span class="tst-tags"><span class="tst-st '+st.cls+'">'+esc(st.label)+'</span>'+ch+'</span>'
    +(when?'<time>'+when+'</time>':'')+'</figcaption></figure>';
}
async function renderTestimonials(){
  var body=document.getElementById('testimonials-body');
  var cnt=document.getElementById('tst-count');
  if(!body)return;
  var data;
  try{data=await apiGet('/admin/testimonials');}catch(e){
    if(cnt)cnt.textContent='Unavailable';
    body.innerHTML='<div class="oc-err" role="alert">Could not load testimonials ('+esc(e.message)+'). Nothing is shown rather than an empty list.</div>';throw e;}
  var all=Array.isArray(data&&data.testimonials)?data.testimonials:[];
  var list=all.filter(function(t){return t&&t.quote&&String(t.quote).trim();});
  var ok=list.filter(function(t){return t.publishable;});
  var rest=list.filter(function(t){return!t.publishable;});
  var noQuote=all.length-list.length;
  if(cnt)cnt.textContent=list.length+' with a quote, '+ok.length+' approved to publish'+(noQuote?'; '+noQuote+' record(s) without a quote':'');
  if(!list.length){body.innerHTML='<div class="oc-empty">'+(all.length?'No testimonial has a quote yet ('+all.length+' record(s) without one).':'No testimonial records.')+'</div>';return;}
  var chans={};ok.forEach(function(t){(t.channels||[]).forEach(function(c){chans[c]=(chans[c]||0)+1;});});
  var chKeys=Object.keys(chans).sort(function(a,b){return chans[b]-chans[a];});
  body.innerHTML='<div class="tst-sum">'
      +'<div class="tst-stat ok"><span class="n">'+ok.length+'</span><span class="l">Approved to publish</span></div>'
      +'<div class="tst-stat"><span class="n">'+rest.length+'</span><span class="l">Not cleared</span></div>'
    +'</div>'
    +'<div class="tst-chans"><span class="l">Cleared channels</span>'+(chKeys.length?chKeys.map(function(c){return'<span class="tst-ch">'+esc(c)+' <b>'+chans[c]+'</b></span>';}).join(''):'<span class="unk">none yet</span>')+'</div>'
    +'<p class="oc-note">Publish by hand, only on the channels each person cleared. Anonymous stays anonymous.</p>'
    +(ok.length?'<h3 class="oc-h3">Approved to publish</h3>'+ok.map(_tstCard).join(''):'')
    +(rest.length?'<h3 class="oc-h3">Not cleared to publish</h3>'+rest.map(_tstCard).join(''):'');
}

/* ---- Feedback ---- */
// /feedback/list sends `who` (already masked) and `uid` (a one-way id for grouping one
// person's notes). An older worker sent the raw `email`: mask it here, never show it raw.
var ALL_FEEDBACK=[];var FB_FILTER='all';var FB_QUERY='';var FB_GROUP='none';
var FB_STATE='loading',FB_LOADED_AT=0,FB_ERR='';
function _rk(f){return f.rating==='up'?'up':f.rating==='down'?'down':'none';}
var _RATING={up:'Positive',down:'Negative',none:'No rating'};
function _fbDate(ts){var d=ts?new Date(ts):null;if(!d||!isFinite(d))return'<span class="unk">Date not recorded</span>';return d.toLocaleDateString(undefined,{month:'short',day:'numeric',year:'numeric'})+' '+d.toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'});}
function _fbWho(f){
  var w=typeof f.who==='string'&&f.who?f.who:(f.email?(typeof _maskEmail==='function'?_maskEmail(f.email):'-----'):'');
  return!w||w==='-----'?'<span class="unk">No email on record</span>':esc(w);
}
function _fbWhere(f){return[f.context,f.page].filter(function(x){return typeof x==='string'&&x.trim();}).join(' - ');}
function _fbMsg(f){return typeof f.message==='string'?f.message.trim():'';}
function _fbMark(text,q){
  if(!q)return esc(text);
  var lo=text.toLowerCase(),out='',i=0,j;
  while((j=lo.indexOf(q,i))>-1){out+=esc(text.slice(i,j))+'<mark>'+esc(text.slice(j,j+q.length))+'</mark>';i=j+q.length;}
  return out+esc(text.slice(i));
}
function setFbFilter(f){remember('feedback',f);FB_FILTER=f;document.querySelectorAll('#fb-filters [data-f]').forEach(function(b){b.setAttribute('aria-pressed',b.dataset.f===f);});renderFeedback();}
function setFbGroup(g){remember('feedbackGroup',g);FB_GROUP=g;document.querySelectorAll('#fb-group [data-g]').forEach(function(b){b.setAttribute('aria-pressed',b.dataset.g===g);});renderFeedback();}
function setFbSearch(q){FB_QUERY=String(q||'').trim().toLowerCase();renderFeedback();}
async function loadFeedback(){
  try{var data=await apiGet('/feedback/list');
    if(!data||!Array.isArray(data.feedback))throw new Error('malformed response');
    ALL_FEEDBACK=data.feedback.filter(function(f){return f&&typeof f==='object';});
    FB_STATE='ok';FB_LOADED_AT=Date.now();FB_ERR='';
  }catch(e){FB_STATE='failed';FB_ERR=e.message||'failed';renderFeedback();throw e;}
  FB_GROUP=preference('feedbackGroup','none')==='page'?'page':'none';
  document.querySelectorAll('#fb-group [data-g]').forEach(function(b){b.setAttribute('aria-pressed',b.dataset.g===FB_GROUP);});
  setFbFilter(preference('feedback','all'));
}
function renderFeedback(){
  var body=document.getElementById('fb-body'),cnt=document.getElementById('fb-count'),shown=document.getElementById('fb-shown');
  if(!body)return;
  if(FB_STATE==='failed'&&!FB_LOADED_AT){
    cnt.textContent='Unavailable';if(shown)shown.textContent='';
    body.innerHTML='<div class="oc-err" role="alert">Could not load feedback: '+esc(FB_ERR)+'. Nothing is shown rather than an empty list.</div>';return;}
  var up=0,down=0,none=0,withMsg=0,byUid={};
  ALL_FEEDBACK.forEach(function(f){var k=_rk(f);if(k==='up')up++;else if(k==='down')down++;else none++;if(_fbMsg(f))withMsg++;if(f.uid)byUid[f.uid]=(byUid[f.uid]||0)+1;});
  var rated=up+down,share=rated?Math.round(up/rated*100):null;
  cnt.innerHTML='<span class="fb-stats">'
      +'<span class="fb-stat"><b>'+ALL_FEEDBACK.length+'</b> total</span>'
      +'<span class="fb-stat up"><b>'+up+'</b> positive</span>'
      +'<span class="fb-stat down"><b>'+down+'</b> negative</span>'
      +(none?'<span class="fb-stat"><b>'+none+'</b> no rating</span>':'')
      +'<span class="fb-stat"><b>'+withMsg+'</b> with message</span>'
    +'</span>'
    +'<span class="fb-share">'+(share==null?'<span class="unk">No thumbs ratings yet, so no positive share</span>'
      :'<span class="fb-bar" role="img" aria-label="'+share+'% positive of '+rated+' rated"><i style="width:'+share+'%"></i></span><span><b>'+share+'%</b> positive of '+rated+' rated</span>')+'</span>';
  var q=FB_QUERY;
  var list=ALL_FEEDBACK.filter(function(f){
    if(FB_FILTER==='msg'?!_fbMsg(f):FB_FILTER!=='all'&&_rk(f)!==FB_FILTER)return false;
    return!q||(_fbMsg(f)+' '+_fbWhere(f)).toLowerCase().indexOf(q)>-1;
  });
  var stale=FB_STATE==='failed'?'<div class="oc-stale" role="status">Refresh failed ('+esc(FB_ERR)+'). Showing feedback loaded '+new Date(FB_LOADED_AT).toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'})+'.</div>':'';
  if(shown)shown.textContent=ALL_FEEDBACK.length?'Showing '+list.length+' of '+ALL_FEEDBACK.length+(q?' matching "'+FB_QUERY+'"':''):'';
  if(!ALL_FEEDBACK.length){body.innerHTML=stale+'<div class="oc-empty">No feedback yet.</div>';return;}
  if(!list.length){body.innerHTML=stale+'<div class="oc-empty">No feedback matches '+(q?'this search':'this filter')+'.</div>';return;}
  var card=function(f){var k=_rk(f),m=_fbMsg(f),where=_fbWhere(f),n=f.uid?byUid[f.uid]:0;
    return'<article class="fb-card fb-'+k+'">'
      +'<span class="fb-rate"><i aria-hidden="true"></i>'+_RATING[k]+'</span>'
      +(m?'<p class="fb-msg">'+_fbMark(m,q)+'</p>':'<p class="fb-msg fb-empty">Rating only, no message</p>')
      +'<div class="fb-meta"><span>'+_fbWho(f)+'</span>'
      +(FB_GROUP==='page'?'':'<span>'+(where?_fbMark(where,q):'<span class="unk">Page not recorded</span>')+'</span>')
      +'<span>'+_fbDate(f.ts)+'</span>'
      +(n>1?'<span class="fb-rep">'+n+' notes from this person</span>':'')
      +'</div></article>';};
  if(FB_GROUP!=='page'){body.innerHTML=stale+list.map(card).join('');return;}
  var groups={},order=[];
  list.forEach(function(f){var g=_fbWhere(f)||'';if(!groups[g]){groups[g]=[];order.push(g);}groups[g].push(f);});
  order.sort(function(a,b){return groups[b].length-groups[a].length;});
  body.innerHTML=stale+order.map(function(g){var items=groups[g];
    var gu=items.filter(function(f){return _rk(f)==='up';}).length,gd=items.filter(function(f){return _rk(f)==='down';}).length;
    return'<section class="fb-group"><h3>'+(g?_fbMark(g,q):'<span class="unk">Page not recorded</span>')
      +'<span class="fb-gcount">'+items.length+'</span><span class="fb-gsplit"><span class="up">'+gu+' positive</span><span class="down">'+gd+' negative</span></span></h3>'
      +items.map(card).join('')+'</section>';}).join('');
}
