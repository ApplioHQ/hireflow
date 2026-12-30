function setupNav(){
  // View router. Each top-level view is a [data-view] section; one is shown at a time.
  // A hash names a view, or any element inside one (older section links such as #acquisition
  // or #sentry open the view that holds them and scroll to it). No hash, or one that names
  // nothing inside a view, shows the first view (Overview).
  var nav=document.getElementById('admin-nav');if(!nav)return;
  var links=Array.prototype.slice.call(nav.querySelectorAll('a'));
  if(typeof ICON==='function')links.forEach(function(a){if(a.dataset.ico&&!a.querySelector('.nav-ico'))a.insertAdjacentHTML('afterbegin',ICON(a.dataset.ico,'nav-ico'));});
  var views=Array.prototype.slice.call(document.querySelectorAll('[data-view]'));
  var current=null,holdTimer=0;
  function targetFor(hash){
    var id=null;try{id=hash.length>1?decodeURIComponent(hash.slice(1)):null;}catch(_){id=null;}
    var el=id&&document.getElementById(id);
    var view=el&&el.closest('[data-view]');
    return view?{view:view,el:el}:null;
  }
  function show(view){
    if(view===current)return;
    current=view;
    views.forEach(function(v){v.hidden=v!==view;});
    links.forEach(function(link){
      var on=link.hash==='#'+view.id;
      link.classList.toggle('active',on);
      if(on)link.setAttribute('aria-current','page');else link.removeAttribute('aria-current');
    });
    // Charts measure their container, and a hidden view measured 0 wide.
    window.dispatchEvent(new CustomEvent('admin:view',{detail:view.id}));
  }
  function place(t){
    if(t.el===t.view)window.scrollTo(0,0);
    else t.el.scrollIntoView({block:'start',behavior:'instant'});
  }
  function release(){clearInterval(holdTimer);holdTimer=0;}
  // Sections fill in after loading, which moves a deep-linked section down; keep it in place
  // until loading settles or the user scrolls.
  function hold(t){
    release();
    if(t.el===t.view)return;
    var quiet=0;
    holdTimer=setInterval(function(){place(t);if(_refreshing)quiet=0;else if(++quiet>4)release();},250);
  }
  function land(t,focus){
    show(t.view);place(t);hold(t);
    if(focus)t.el.focus({preventScroll:true});
  }
  function landHash(focus){
    var t=targetFor(location.hash);
    if(t)land(t,focus);
    else{release();show(views[0]);if(location.hash.length<=1)window.scrollTo(0,0);}
  }
  ['wheel','touchstart','keydown','pointerdown'].forEach(function(type){window.addEventListener(type,release,{capture:true,passive:true});});
  links.forEach(function(link){link.addEventListener('click',function(e){
    if(e.button!==0||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;
    var t=targetFor(link.hash);if(!t)return;
    e.preventDefault();
    if(location.hash!==link.hash)history.pushState(null,'',link.hash);
    land(t,true);
  });});
  window.addEventListener('hashchange',function(){landHash(true);});
  window.addEventListener('popstate',function(){landHash(false);});
  views.forEach(function(v){v.tabIndex=-1;});
  var start=targetFor(location.hash);
  if(start&&'scrollRestoration' in history)history.scrollRestoration='manual';
  landHash(false);
}

/* ================================================================
   SENTRY
   ================================================================ */

var _refreshing=false,_refreshPending=false,LAST_OK={};
var SECTION_LABEL={users:'Users',status:'Status',analytics:'Overview, growth, profile and data quality',feedback:'Feedback','IP exclusions':'IP exclusions',testimonials:'Testimonials',Sentry:'Monitoring'};
async function refresh(){
  if(_refreshing){_refreshPending=true;return;}
  _refreshing=true;
  document.getElementById('bento-grid').setAttribute('aria-busy','true');
  var btn=document.getElementById('refresh-btn');var label=btn?btn.querySelector('.refresh-label'):null;var ico=btn?btn.querySelector('.refresh-ico'):null;var prev=label?label.textContent:null;
  if(btn){btn.disabled=true;btn.classList.add('is-refreshing');}if(label)label.textContent='Refreshing...';if(ico)ico.classList.add('spin');

  var upd=document.getElementById('asof');
  var error=document.getElementById('refresh-error');
  error.textContent='';
  upd.textContent='Refreshing…';
  var started=Date.now(),pending={};
  var ticker=setInterval(function(){
    var waiting=Object.keys(pending).filter(function(k){return pending[k];});
    if(waiting.length)upd.textContent='Refreshing… '+Math.round((Date.now()-started)/1000)+'s, waiting on '+waiting.map(function(k){return SECTION_LABEL[k]||k;}).join(', ');
  },1000);
  if(!LAST_ANALYTICS)_profilePending('-');
  try{
    var jobs={
      users:apiGet('/admin/users').then(function(data){
        // A non-array users field is a failed refresh, not an empty directory.
        if(!data||!Array.isArray(data.users))throw new Error('malformed response');
        ALL_USERS=data.users;
        USERS_UNREADABLE=_isCount(data.unreadable)?data.unreadable:data.unreadable===undefined?'unreported':'invalid';
        filterUsers();
      }),
      status:apiGet('/status').then(function(data){renderStatus(data);LAST_STATUS=data;}),
      analytics:loadAnalytics(),
      feedback:loadFeedback(),
      'IP exclusions':loadExcludedIps(),
      testimonials:renderTestimonials(),
      Sentry:loadSentry()
    };
    Object.keys(jobs).forEach(function(k){pending[k]=true;jobs[k]=jobs[k].then(function(v){pending[k]=false;LAST_OK[k]=Date.now();return v;},function(e){pending[k]=false;throw e;});});
    var results=await Promise.allSettled(Object.values(jobs));
    var failed=Object.keys(jobs).filter(function(key,i){return results[i].status==='rejected';});
    var reasons={};Object.keys(jobs).forEach(function(k,i){if(results[i].status==='rejected')reasons[k]=results[i].reason&&results[i].reason.message||'failed';});
    if(failed.includes('analytics')&&!LAST_ANALYTICS)_profilePending('unavailable');
    if(failed.includes('users')){
      document.getElementById('user-summary').textContent='Directory unavailable';
      document.getElementById('user-dir-count').textContent='Could not refresh users';
      _usrMarkUnavailable();
    }else renderUsers();
    if(failed.includes('status'))document.getElementById('status-readout').textContent='Status unavailable';
    if(failed.includes('analytics')&&!LAST_ANALYTICS){
      document.getElementById('bento-grid').hidden=true;
      document.getElementById('kpi-strip').hidden=true;
      document.getElementById('daily-sub').textContent='Analytics unavailable';
      document.getElementById('daily-tbody').innerHTML='<tr><td colspan="5">Refresh to retry</td></tr>';
      ['outcomes-grid','jobtracker-grid'].forEach(function(id){var el=document.getElementById(id);if(el)el.innerHTML='<p class="muted">Analytics unavailable. Refresh to retry.</p>';});
    }
    if(failed.length){
      upd.textContent='Refresh incomplete';
      error.textContent=failed.map(function(k){
        return (SECTION_LABEL[k]||k)+': '+reasons[k]+(LAST_OK[k]?' (showing data from '+new Date(LAST_OK[k]).toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})+')':' (no data loaded)');
      }).join('. ')+'. ';
      var retry=document.createElement('button');
      retry.className='btn btn-ghost btn-sm';
      retry.textContent='Retry';
      retry.onclick=refresh;
      error.appendChild(retry);
    }else upd.textContent='Updated '+new Date().toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'});
  }finally{
    clearInterval(ticker);
    document.getElementById('bento-grid').setAttribute('aria-busy','false');
    if(btn){btn.disabled=false;btn.classList.remove('is-refreshing');}if(label)label.textContent=prev||'Refresh';if(ico)ico.classList.remove('spin');
    _refreshing=false;
    if(_refreshPending){_refreshPending=false;await refresh();}
  }
}

async function init(){
  var me;
  try{me=await apiGet('/me');}catch(e){
    if(e.status===401||e.status===403){
      localStorage.removeItem('hf_token');
      location.href='login';
      return;
    }
    document.getElementById('asof').textContent='Could not verify admin access';
    document.getElementById('refresh-error').textContent='Check your connection and retry.';
    var retry=document.getElementById('refresh-btn');
    retry.querySelector('.refresh-label').textContent='Retry';
    retry.onclick=function(){location.reload();};
    return;
  }
  ROLE=me.role;
  if(ROLE!=='admin'&&ROLE!=='super'){
    document.body.innerHTML='<div style="padding:60px 24px;max-width:480px;margin:0 auto;text-align:center;color:#fff;"><h1>Access denied</h1><p style="color:var(--t3);margin-top:8px;">Admin accounts only.</p><p style="margin-top:20px;"><a href="editor" class="btn btn-primary">Back to Editor</a></p></div>';return;}
  var rp=document.getElementById('role-pill');
  if(rp)rp.innerHTML='<span class="pill '+(ROLE==='super'?'error':'')+'">'+(typeof ICON==='function'?ICON('crown','ico ico-sm'):'')+' '+(ROLE==='super'?'SUPER ADMIN':'ADMIN')+'</span>';
  document.getElementById('banner-role').textContent=ROLE==='super'?'SUPER ADMIN ACCESS':'ADMIN ACCESS';
  document.getElementById('banner-msg').textContent=ROLE==='super'?'Full control: analytics, disable AI, take site offline.':'Analytics access. System controls are super-admin only.';
  if(ROLE==='super')document.getElementById('super-controls').style.display='';
  setupPeriod();
  setupNav();
  initSectionBento();
  setupTables();
  setupStackTables();
  setupScrollCues();
  var chartWidth=document.getElementById('nw').clientWidth;
  var resizeTimer;
  window.addEventListener('resize',function(){
    clearTimeout(resizeTimer);
    resizeTimer=setTimeout(function(){
      var width=document.getElementById('nw').clientWidth;
      if(!width)return;
      if(!LAST_ANALYTICS||width===chartWidth)return;
      chartWidth=width;
      renderUserGrowth(LAST_ANALYTICS);
      renderTraffic(LAST_ANALYTICS);
    },150);
  });
  window.addEventListener('admin:view',function(){window.dispatchEvent(new Event('resize'));});
  // Entrance observer for section cards
  var sio=new IntersectionObserver(function(entries){entries.forEach(function(e){if(e.isIntersecting){e.target.classList.add('vis');sio.unobserve(e.target);}});},{threshold:0,rootMargin:'0px 0px -40px 0px'});   // threshold 0: a ratio can never be met by cards taller than the viewport
  document.querySelectorAll('.section-card').forEach(function(el){sio.observe(el);});
  await refresh();
}

// Load Geist font
(function(){var l=document.createElement('link');l.rel='stylesheet';l.href='https://fonts.googleapis.com/css2?family=Geist:wght@200;300;400;500;600;700;800&family=Geist+Mono:wght@400;500;600&display=swap';document.head.appendChild(l);})();

init();
