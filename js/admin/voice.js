
async function renderTestimonials(){
  var body=document.getElementById('testimonials-body');
  var cnt=document.getElementById('tst-count');
  if(!body)return;
  var data;
  try{data=await apiGet('/admin/testimonials');}catch(e){
    if(cnt)cnt.textContent='Unavailable';
    body.innerHTML='<div style="padding:16px 20px;color:var(--c-danger);font-size:13px;">Could not load testimonials ('+esc(e.message)+'). Nothing is shown rather than an empty list.</div>';throw e;}
  var all=data.testimonials||[];
  var list=all.filter(function(t){return t.quote&&String(t.quote).trim();});
  var publishable=list.filter(function(t){return t.publishable;}).length;
  if(cnt)cnt.textContent=list.length+' with a quote, '+publishable+' approved to publish'+(all.length>list.length?'; '+(all.length-list.length)+' record(s) without a quote':'');
  if(!list.length){body.innerHTML='<div style="padding:16px 20px;color:var(--t3);font-size:13px;">'+(all.length?'No testimonial has a quote yet ('+all.length+' record(s) without one).':'No testimonial records.')+'</div>';return;}
  body.innerHTML='<div style="padding:12px 16px;display:flex;flex-direction:column;gap:12px;">'+list.map(function(t,i){
    var anon=t.attribution==='anonymous';
    var who=anon?'Anonymous':[esc(t.name||'Someone'),t.title?esc(t.title):'',t.company?esc(t.company):''].filter(Boolean).join(' - ');
    var when=t.updatedAt?new Date(t.updatedAt).toLocaleDateString():'';
    var feature=t.publishable?'<span class="pill success">Cleared: '+esc((t.channels||[]).join(', '))+'</span>':'<span class="pill">Pending</span>';
    return'<div style="background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.1);border-left:3px solid var(--acc);border-radius:16px;padding:14px 16px;transition:all .3s;opacity:0;transform:translateY(8px);animation:fadeUp .5s '+(i*60)+'ms forwards">'
      +'<div style="font-size:14px;line-height:1.6;font-weight:500;font-style:italic;color:rgba(255,255,255,.85);">"'+esc(t.quote)+'"</div>'
      +'<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:10px;font-size:12.5px;color:var(--t3);">'
      +'<strong style="color:#fff;font-weight:700;">'+who+'</strong> '+feature
      +(when?'<span style="margin-left:auto;">'+when+'</span>':'')
      +'</div></div>';
  }).join('')+'</div>';
}

/* ================================================================
   CONTROLS
   ================================================================ */

/* ---- Feedback ---- */
var ALL_FEEDBACK=[];var FB_FILTER='all';
var _RATING={up:{icon:'👍',color:'#22c55e'},down:{icon:'👎',color:'#ef4444'},none:{icon:'💬',color:'#64748b'}};
function _rk(f){return f.rating==='up'?'up':f.rating==='down'?'down':'none';}
function _fbDate(ts){if(!ts)return'';var d=new Date(ts);return d.toLocaleDateString(undefined,{month:'short',day:'numeric',year:'numeric'})+' '+d.toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'});}
function setFbFilter(f){remember('feedback',f);FB_FILTER=f;document.querySelectorAll('#fb-filters [data-f]').forEach(function(b){b.setAttribute('aria-pressed',b.dataset.f===f);});renderFeedback();}
async function loadFeedback(){
  try{var data=await apiGet('/feedback/list');ALL_FEEDBACK=Array.isArray(data.feedback)?data.feedback:[];setFbFilter(preference('feedback','all'));}
  catch(e){document.getElementById('fb-count').textContent='';document.getElementById('fb-body').innerHTML='<div style="color:var(--c-danger);font-size:13px;">Could not load feedback: '+esc(e.message)+'</div>';throw e;}
}
function renderFeedback(){
  var body=document.getElementById('fb-body');
  var up=ALL_FEEDBACK.filter(function(f){return f.rating==='up';}).length;
  var down=ALL_FEEDBACK.filter(function(f){return f.rating==='down';}).length;
  var withMsg=ALL_FEEDBACK.filter(function(f){return(f.message||'').trim();}).length;
  document.getElementById('fb-count').innerHTML='<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap"><span class="chip" style="background:rgba(255,255,255,.1);font-size:12px">'+ALL_FEEDBACK.length+' total</span><span class="chip" style="background:rgba(34,197,94,.15);color:#86efac;font-size:12px">'+up+' positive</span><span class="chip" style="background:rgba(239,68,68,.15);color:#fca5a5;font-size:12px">'+down+' negative</span><span class="chip" style="background:rgba(255,255,255,.08);font-size:12px">'+withMsg+' with message</span></div>';
  var list=ALL_FEEDBACK.filter(function(f){if(FB_FILTER==='all')return true;if(FB_FILTER==='msg')return(f.message||'').trim();return _rk(f)===FB_FILTER;});
  if(!list.length){body.innerHTML='<div style="text-align:center;color:var(--t3);font-size:13px;padding:28px;">No feedback in this view.</div>';return;}
  body.innerHTML=list.map(function(f,i){var r=_RATING[_rk(f)];var where=[f.context,f.page].filter(Boolean).map(esc).join(' · ');
    return'<div style="border-left:3px solid '+r.color+';background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.1);border-radius:16px;padding:14px 16px;margin-bottom:12px;transition:all .3s" onmouseenter="this.style.borderColor=\'rgba(255,255,255,.2)\'" onmouseleave="this.style.borderColor=\'rgba(255,255,255,.1)\'">'
      +'<div style="display:flex;align-items:flex-start;gap:12px;"><span style="font-size:22px;line-height:1.2;">'+r.icon+'</span><div style="flex:1;min-width:0;">'
      +(f.message&&f.message.trim()?'<p style="font-size:13.5px;line-height:1.6;margin:0;word-break:break-word;color:rgba(255,255,255,.85);">'+esc(f.message)+'</p>':'<p style="font-size:13px;color:var(--t3);font-style:italic;margin:0;">(rating only)</p>')
      +'<div style="display:flex;flex-wrap:wrap;gap:5px 14px;font-size:12px;color:var(--t3);margin-top:8px;">'
      +'<span>'+esc(_maskEmail(f.email))+'</span>'
      +(where?'<span>'+where+'</span>':'')
      +'<span>'+_fbDate(f.ts)+'</span>'
      +'</div></div></div></div>';
  }).join('');
}

/* ================================================================
   PERIOD SELECTOR + ANALYTICS LOADING
   ================================================================ */
