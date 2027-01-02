/* Users view: summary tiles, directory (search, filters, sort, paging), account detail drawer, delete. */
var USR_DAY=86400000;
// Dotted digits, same glyphs as the Overview growth card.
var USR_GLYPHS=[[14,17,19,21,25,17,14],[4,12,4,4,4,4,14],[14,17,1,2,4,8,31],[30,1,1,14,1,1,30],[2,6,10,18,31,2,2],
  [31,16,16,30,1,1,30],[14,16,16,30,17,17,14],[31,1,2,4,8,8,8],[14,17,17,14,17,17,14],[14,17,17,15,1,1,14]];
function _usrDigits(n){
  var d=String(n);
  return '<svg class="usr-digits" viewBox="0 0 '+(d.length*42-6)+' 49" aria-hidden="true">'+[].map.call(d,function(ch,i){
    return USR_GLYPHS[ch].map(function(bits,y){var out='';for(var x=0;x<5;x++){var on=bits&(16>>x);
      out+='<circle cx="'+(4+i*42+x*7)+'" cy="'+(4+y*7)+'" r="'+(on?2.55:1.35)+'" fill="'+(on?'#fff':'#292a35')+'"/>';}return out;}).join('');
  }).join('')+'</svg>';
}
function _usrCountry(u){var c=u&&u.geo&&u.geo.country;return typeof c==='string'&&c&&c!=='--'?c:null;}
function _usrPct(n,d){return d?Math.round(n/d*100)+'%':'';}

// Directory-wide figures, computed from the loaded list (not a separate counter).
function _usrStats(){
  var now=Date.now(),s={total:ALL_USERS.length,google:0,email:0,a7:0,a30:0,noSeen:0,badSeen:0,
    buckets:[['Under 1 day',0],['1-7 days',0],['7-30 days',0],['30-90 days',0],['Over 90 days',0]],countries:{},noCountry:0};
  ALL_USERS.forEach(function(u){
    if(u&&u.oauth)s.google++;else s.email++;
    var ls=u&&u.lastSeen;
    if(ls==null||ls===0)s.noSeen++;
    else if(!_dirMs(ls))s.badSeen++;
    else{var age=now-ls;
      if(age<7*USR_DAY)s.a7++;
      if(age<30*USR_DAY)s.a30++;
      s.buckets[age<USR_DAY?0:age<7*USR_DAY?1:age<30*USR_DAY?2:age<90*USR_DAY?3:4][1]++;}
    var c=_usrCountry(u);if(c)s.countries[c]=(s.countries[c]||0)+1;else s.noCountry++;
  });
  return s;
}
var USR_SHADES=['#c4b5fd','#8a73f8','#6d4dfc','#4c35c4','#2f2470','rgba(255,255,255,.12)'];
function _usrSeg(parts){
  var total=parts.reduce(function(a,p){return a+p[1];},0);if(!total)return '';
  return '<div class="usr-seg" aria-hidden="true">'+parts.filter(function(p){return p[1];}).map(function(p){
    return '<i style="flex:'+p[1]+' 1 0;background:'+p[2]+'"></i>';}).join('')+'</div>';
}
function _renderUserTiles(){
  var s=_usrStats(),act=document.getElementById('usr-active-body'),sig=document.getElementById('usr-signin-body'),geo=document.getElementById('usr-countries-body');
  if(!act||!sig||!geo)return;
  if(!s.total){act.innerHTML=sig.innerHTML=geo.innerHTML='<p class="usr-empty">No accounts yet.</p>';return;}
  // Recency
  var missing=s.noSeen+s.badSeen,lb=missing?'<span class="usr-lb">at least</span>':'';
  var parts=s.buckets.map(function(b,i){return [b[0],b[1],USR_SHADES[i]];}).concat([['Not recorded',missing,USR_SHADES[5]]]);
  act.innerHTML='<div class="usr-pair">'
    +'<div class="usr-fig"><div class="usr-fig-v">'+lb+'<b>'+s.a7.toLocaleString()+'</b></div><div class="usr-fig-l">active in the last 7 days</div></div>'
    +'<div class="usr-fig"><div class="usr-fig-v">'+lb+'<b>'+s.a30.toLocaleString()+'</b></div><div class="usr-fig-l">active in the last 30 days</div></div></div>'
    +_usrSeg(parts)
    +'<ul class="usr-legend" aria-label="Accounts by time since last seen">'+parts.map(function(p){
      return '<li><i style="background:'+p[2]+'"></i><span>'+p[0]+'</span><b>'+p[1].toLocaleString()+'</b></li>';}).join('')+'</ul>'
    +_cav(missing?missing.toLocaleString()+' of '+s.total.toLocaleString()+' accounts have no usable last-seen time, so these are lower bounds.':'Every listed account has a last-seen time.',
      'Rolling windows counted back from now using each account\'s last-seen time, which sign-in, opening the app and AI use update. '
      +(s.noSeen?s.noSeen.toLocaleString()+' account'+(s.noSeen===1?' has':'s have')+' no last-seen time recorded (older accounts, or never signed in since tracking began); they may have been active. ':'')
      +(s.badSeen?s.badSeen.toLocaleString()+' hold'+(s.badSeen===1?'s':'')+' a value that is not a usable time. ':'')
      +'A missing time is never counted as inactive.','How recency is counted');
  // Sign-in
  sig.innerHTML='<div class="usr-pair">'
    +'<div class="usr-fig"><div class="usr-fig-v"><b>'+s.google.toLocaleString()+'</b><span class="usr-share">'+_usrPct(s.google,s.total)+'</span></div><div class="usr-fig-l"><i class="usr-dot usr-dot-g"></i>Google</div></div>'
    +'<div class="usr-fig"><div class="usr-fig-v"><b>'+s.email.toLocaleString()+'</b><span class="usr-share">'+_usrPct(s.email,s.total)+'</span></div><div class="usr-fig-l"><i class="usr-dot usr-dot-e"></i>Email</div></div></div>'
    +_usrSeg([['Google',s.google,'#8ab4ff'],['Email',s.email,'#8a73f8']])
    +_cav('Share of '+s.total.toLocaleString()+' listed accounts.','<b>Google</b>: the account record has a Google sign-in link. <b>Email</b>: no Google link is recorded, which is normally an email and password account. An account that linked Google later counts as Google.','Definitions');
  // Countries
  var codes=Object.keys(s.countries).sort(function(a,b){return s.countries[b]-s.countries[a]||countryName(a).localeCompare(countryName(b));});
  var known=s.total-s.noCountry,top=codes.slice(0,5),max=top.length?s.countries[top[0]]:1;
  geo.innerHTML=(top.length?'<ol class="usr-geo">'+top.map(function(c){var n=s.countries[c];
      return '<li><button type="button" class="usr-geo-btn" data-country="'+esc(c)+'" aria-label="Filter the directory to '+esc(countryName(c))+', '+n.toLocaleString()+' account'+(n===1?'':'s')+'">'
        +'<span class="usr-geo-n">'+esc(countryName(c))+'</span><span class="usr-geo-bar" aria-hidden="true"><i style="width:'+Math.max(4,Math.round(n/max*100))+'%"></i></span>'
        +'<b>'+n.toLocaleString()+'</b><span class="usr-share">'+_usrPct(n,known)+'</span></button></li>';}).join('')+'</ol>'
      :'<p class="usr-empty">No account has a recorded country.</p>')
    +'<p class="src-note">'+(codes.length>5?(codes.length-5).toLocaleString()+' more countr'+(codes.length-5===1?'y':'ies')+' in the directory filter. ':'')
    +'Shares are of the '+known.toLocaleString()+' accounts with a recorded country; '+s.noCountry.toLocaleString()+(s.noCountry===1?' has':' have')+' none recorded.</p>';
}
// The users request failed (refresh() in app.js calls this): label the tiles instead of leaving stale or loading copy.
var _usrLoadedAt=null;
function _usrMarkUnavailable(){
  ['usr-active-body','usr-signin-body','usr-countries-body'].forEach(function(id){
    var el=document.getElementById(id);if(!el)return;
    var msg=_usrLoadedAt?'Could not refresh the directory. Showing figures from '+new Date(_usrLoadedAt).toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'})+'.':'Directory unavailable, so this tile has no data.';
    var old=el.querySelector('.usr-stale');if(old)old.textContent=msg;
    else if(_usrLoadedAt)el.insertAdjacentHTML('afterbegin','<p class="usr-stale">'+esc(msg)+'</p>');
    else el.innerHTML='<p class="usr-stale">'+esc(msg)+'</p>';
  });
}

// New accounts per rolling 7-day block (12 blocks back from now), from createdAt; undated accounts are named, not dropped silently.
function _usrWeeks(){
  var now=Date.now(),W=7*USR_DAY,b=[0,0,0,0,0,0,0,0,0,0,0,0],undated=0;
  ALL_USERS.forEach(function(u){var c=u&&u.createdAt;if(!_dirMs(c)){undated++;return;}var k=Math.floor((now-c)/W);if(k>=0&&k<12)b[11-k]++;});
  var max=Math.max.apply(null,b)||1,fd=function(ms){return new Date(ms).toLocaleDateString(undefined,{month:'short',day:'numeric'});};
  return '<div class="usr-weeks"><div class="usr-weeks-hd"><span>New accounts per week</span><b>'+b[11].toLocaleString()+' <small>last 7 days</small></b></div>'
    +'<div class="usr-weeks-bars" aria-hidden="true">'+b.map(function(n,i){return '<i class="'+(i===11?'now':'')+'" style="height:'+(n?Math.max(6,Math.round(n/max*100)):2)+'%" title="'+n+'"></i>';}).join('')+'</div>'
    +'<div class="usr-weeks-ax" aria-hidden="true"><span>12 weeks ago</span><span>This week</span></div>'
    +'<ul class="sr-only">'+b.map(function(n,i){var end=now-(11-i)*W;return '<li>'+fd(end-W)+' to '+fd(end)+': '+n+' new account'+(n===1?'':'s')+'</li>';}).join('')+'</ul>'
    +(undated?'<p class="usr-total-note">'+undated.toLocaleString()+' account'+(undated===1?' has':'s have')+' no usable creation date and '+(undated===1?'is':'are')+' not in these bars.</p>':'')+'</div>';
}
function renderUsers(){
  var el=document.getElementById('user-summary');
  if(!el)return;
  var n=ALL_USERS.length;
  _usrLoadedAt=Date.now();delete el.dataset.usrSeen;
  el.innerHTML=_usrDigits(n)+'<p class="usr-total-cap"><span class="sr-only">'+n.toLocaleString()+' </span>accounts listed</p>'
    +(_isCount(USERS_UNREADABLE)&&USERS_UNREADABLE?'<p class="usr-total-note">'+USERS_UNREADABLE.toLocaleString()+' unreadable record'+(USERS_UNREADABLE===1?'':'s')+' not listed</p>':'')+_usrWeeks();
  var row=document.getElementById('user-stats-row');
  if(row&&LAST_ANALYTICS){var d=LAST_ANALYTICS;row.style.display='';
    var c=function(v){return _isCount(v)?v.toLocaleString():'<span class="unk">unknown</span>';};
    // 7-day signups and activation are in the Overview key figures; not repeated here.
    row.innerHTML=[['Signups today',c(d.signupsToday)],['Signups, 30 days',c(d.last30Signups)]].map(function(r){
      return '<div class="usr-stat"><div class="usr-stat-l">'+r[0]+'</div><div class="usr-stat-v">'+r[1]+'</div></div>';}).join('')
      +'<p class="src-note" id="user-stats-note">Calendar days in '+esc(_tzName(d))+', today partial. '+esc(_signupScope(d))+'</p>';}
  _renderUserTiles();
}

var USER_PAGE_SIZE=50,_userPage=1,_filteredUsers=[];
function _usrRadio(name){var r=document.querySelector('input[name="'+name+'"]:checked');return r?r.value:'all';}
function _usrFilters(){var c=document.getElementById('user-f-country');return {signin:_usrRadio('user-f-signin'),seen:_usrRadio('user-f-seen'),country:c?c.value:''};}
function _usrFiltered(f){return f.signin!=='all'||f.seen!=='all'||f.country!=='';}
var _usrCountriesFor=null;
function _usrSyncCountries(){
  var sel=document.getElementById('user-f-country');if(!sel||_usrCountriesFor===ALL_USERS)return;
  _usrCountriesFor=ALL_USERS;
  var keep=sel.value,counts={},none=0;
  ALL_USERS.forEach(function(u){var c=_usrCountry(u);if(c)counts[c]=(counts[c]||0)+1;else none++;});
  var codes=Object.keys(counts).sort(function(a,b){return countryName(a).localeCompare(countryName(b));});
  if(keep&&keep!=='--'&&!counts[keep])codes.push(keep);   // a selected country stays selectable after a refresh
  sel.innerHTML='<option value="">All countries</option>'+codes.map(function(c){return '<option value="'+esc(c)+'">'+esc(countryName(c))+' ('+(counts[c]||0).toLocaleString()+')</option>';}).join('')
    +'<option value="--">Not recorded ('+none.toLocaleString()+')</option>';
  sel.value=keep;
}
function clearUserFilters(){
  ['user-f-signin','user-f-seen'].forEach(function(n){var r=document.querySelector('input[name="'+n+'"][value="all"]');if(r)r.checked=true;});
  document.getElementById('user-f-country').value='';
  filterUsers();
  document.getElementById('user-search').focus();
}
function filterUsers(){
  _usrSyncCountries();
  var q=(document.getElementById('user-search').value||'').toLowerCase().trim();
  var sort=document.getElementById('user-sort').value;
  var f=_usrFilters(),now=Date.now();
  _filteredUsers=ALL_USERS.filter(function(u){
    if(f.signin==='google'&&!u.oauth||f.signin==='email'&&u.oauth)return false;
    if(f.country){var c=_usrCountry(u);if(f.country==='--'?c:c!==f.country)return false;}
    if(f.seen!=='all'){var ok=_dirMs(u.lastSeen),age=ok?now-u.lastSeen:0;
      if(f.seen==='none'?ok:!ok)return false;
      if(f.seen==='7d'&&age>=7*USR_DAY||f.seen==='30d'&&age>=30*USR_DAY||f.seen==='stale'&&age<30*USR_DAY)return false;}
    if(!q)return true;
    return (u.email||'').toLowerCase().indexOf(q)!==-1
      ||(u.name||'').toLowerCase().indexOf(q)!==-1
      ||(u.category||'').toLowerCase().indexOf(q)!==-1
      ||(u.attribution||'').toLowerCase().indexOf(q)!==-1
      ||countryName(u.geo&&u.geo.country||'').toLowerCase().indexOf(q)!==-1;
  });
  var clear=document.getElementById('user-f-clear');if(clear)clear.hidden=!_usrFiltered(f);
  remember('sort',sort);
  var column=Object.keys(userOrders).find(function(i){return userOrders[i].includes(sort);});
  var ascending=userOrders[column][1]===sort;
  var key={2:'createdAt',3:'lastSeen',6:'downloadsUsed'}[column];
  markSort('user-dir-table',Number(column),ascending);
  // Writers store numeric ms; anything else (including numbers outside the Date range)
  // sorts as missing (0), matching how renderUserDir displays it.
  var sv=function(u){var v=u[key];return key==='downloadsUsed'?(_isCount(v)?v:null):(_dirMs(v)?v:0);};
  _filteredUsers.sort(function(a,b){
    var x=sv(a),y=sv(b);
    if(x===null||y===null)return (x===null)-(y===null);
    return (x-y)*(ascending?1:-1);
  });
  _userPage=1;
  renderUserDir();
}
var _countryNames=new Intl.DisplayNames(['en'],{type:'region'});
function countryName(code){if(!code||code==='--')return'--';try{return _countryNames.of(code);}catch(e){return code;}}
// Directory timestamps: numeric ms within the JS Date range, else unknown (display and sort agree).
// Writers store Date.now(), so pre-epoch (<= 0) values are unsupported and unknown too.
function _dirMs(v){return typeof v==='number'&&isFinite(v)&&v>0&&v<=8.64e15;}
// The worker's deleteRef shape: 16 lowercase hex characters.
function _refOk(r){return typeof r==='string'&&/^[0-9a-f]{16}$/.test(r);}
function maskEmail(e){
  if(typeof e!=='string')return '(no email)';
  var parts=e.split('@');if(parts.length<2)return'***';
  var local=parts[0],domain=parts[1];
  return local.charAt(0)+'***@'+domain;
}
function _usrMasked(){var m=document.getElementById('user-hide-emails');return !!(m&&m.checked);}
function _usrHasEmail(u){return !!u&&typeof u.email==='string'&&u.email!=='';}
// Detail is bound to the row by the same ref the delete endpoint checks.
function _usrCanOpen(u){return _usrHasEmail(u)&&_refOk(u.deleteRef);}
function _usrCanDelete(u){return _usrHasEmail(u)&&u.deletable===true&&_refOk(u.deleteRef);}
function renderUserDir(){
  var tbody=document.getElementById('user-dir-body');if(!tbody)return;
  var countEl=document.getElementById('user-dir-count');
  var moreBtn=document.getElementById('user-more-btn');
  var lessBtn=document.getElementById('user-less-btn');
  var moreWrap=document.getElementById('user-dir-more');
  var hideEmails=_usrMasked();
  var start=(_userPage-1)*USER_PAGE_SIZE;
  var slice=_filteredUsers.slice(start,start+USER_PAGE_SIZE);
  if(countEl)countEl.textContent=(slice.length?(start+1)+'–'+(start+slice.length)+' of '+_filteredUsers.length+' users':'0 users')
    +(function(u){var all=_filteredUsers.length!==ALL_USERS.length?' (across all users)':'';
      return u==='unreported'?' · unreadable records not reported in this response':u==='invalid'?' · unreadable record count invalid':_isCount(u)&&u?' · '+u.toLocaleString()+' unreadable record'+(u===1?'':'s')+' not listed'+all:'';})(USERS_UNREADABLE);
  tbody.closest('.table-scroll').scrollTop=0;
  tbody.innerHTML=slice.map(function(u,index){
    var source=u.oauth?'Google':'Email';
    // Country only: the list API no longer sends city (data minimization).
    var loc=countryName((u.geo&&u.geo.country)||'--');
    // Writers store numeric ms; anything else is unknown here, matching the sort (filterUsers).
    // Missing, null or 0 lastSeen (the API sends 0 as null) means no last-seen timestamp is
    // recorded; it does not show the user was never active.
    var ago=u.lastSeen==null||u.lastSeen===0?'Not recorded':_dirMs(u.lastSeen)?timeAgo(u.lastSeen):'-';
    var hasEmail=_usrHasEmail(u);
    var displayEmail=hideEmails?maskEmail(u.email):(hasEmail?u.email:'(no email)');
    var open=_usrCanOpen(u);
    return '<tr'+(open?' class="usr-openable"':'')+'>'
      +'<td class="usr-email" title="'+(hideEmails?'Hidden':esc(u.email))+'">'+(open?'<button type="button" class="usr-open" data-detail-index="'+(start+index)+'" aria-haspopup="dialog" aria-describedby="usr-open-hint">'+esc(displayEmail)+'</button>':esc(displayEmail))+'</td>'
      +'<td class="usr-name">'+esc(u.name||'--')+'</td>'
      +'<td class="usr-dim">'+(_dirMs(u.createdAt)?fmtDate(u.createdAt):'-')+'</td>'
      +'<td class="usr-dim">'+esc(ago)+'</td>'
      +'<td><span class="usr-pill usr-pill-'+(u.oauth?'g':'e')+'">'+source+'</span></td>'
      +'<td class="usr-loc" title="'+esc(loc)+'">'+esc(loc)+'</td>'
      +'<td class="mono usr-num">'+(_isCount(u.downloadsUsed)?u.downloadsUsed.toLocaleString():'-')+'</td>'
      +'<td class="usr-cat">'+esc(u.category||'--')+'</td>'
      +'<td>'+(_usrCanDelete(u)?'<button class="btn btn-ghost btn-sm usr-del" data-delete-index="'+(start+index)+'" aria-label="Delete account for '+esc(displayEmail)+'" title="Delete user">Delete</button>'
        :'<span class="src-note" style="margin:0">'+(!hasEmail?'No email on record':u.deletable===false?'Record does not match its storage key':u.deletable===true||'deleteRef' in u?'Delete check malformed in this response':'Delete check not reported in this response')+'; delete unavailable</span>')+'</td>'
      +'</tr>';
  }).join('');
  if(!slice.length)tbody.innerHTML='<tr><td colspan="9">'+(ALL_USERS.length?(_usrFiltered(_usrFilters())?'No matches. Try a different search or clear the filters.':'No matches. Try a different search.'):'No users yet.')+'</td></tr>';
  var pages=Math.ceil(_filteredUsers.length/USER_PAGE_SIZE);
  moreBtn.disabled=_userPage>=pages;
  lessBtn.disabled=_userPage<=1;
  lessBtn.style.display='';
  moreWrap.style.display=pages>1?'flex':'none';
  document.getElementById('user-page').textContent='Page '+_userPage+' of '+pages;
}
function changeUserPage(delta){
  _userPage+=delta;
  renderUserDir();
  var table=document.getElementById('user-dir-table').parentElement;
  table.focus({preventScroll:true});
  // The table may not scroll internally (page-level sticky header): start the new page at its top.
  table.scrollIntoView({block:table.getBoundingClientRect().top<0?'start':'nearest'});
}
function timeAgo(ts){
  if(!ts)return'Never';
  var s=Math.floor((Date.now()-ts)/1000);
  if(s<60)return'Just now';if(s<3600)return Math.floor(s/60)+'m ago';
  if(s<86400)return Math.floor(s/3600)+'h ago';
  var d=Math.floor(s/86400);if(d<30)return d+'d ago';
  if(d<365)return Math.floor(d/30)+'mo ago';return Math.floor(d/365)+'y ago';
}

/* ---- Account detail drawer ---- */
var _usrD={row:null,opener:null,seq:0};
// Delegated: section cards are rebuilt once at startup (initSectionBento), so listeners bound to their children would be lost.
document.addEventListener('click',function(e){
  var t=e.target;if(!t.closest)return;
  var geoBtn=t.closest('#users .usr-geo-btn');
  if(geoBtn){var sel=document.getElementById('user-f-country');sel.value=geoBtn.dataset.country;filterUsers();sel.focus();return;}
  var body=t.closest('#user-dir-body');
  if(body){
    var btn=t.closest('button');
    if(btn&&btn.hasAttribute('data-detail-index')){openUserDetail(_filteredUsers[Number(btn.dataset.detailIndex)],btn);return;}
    // Pointer convenience: a click elsewhere on an openable row (not a control, not a text selection) opens it too.
    var tr=t.closest('tr.usr-openable');
    if(tr&&!btn&&!t.closest('a,input,select,textarea')&&!String(window.getSelection&&window.getSelection()||'')){
      var ob=tr.querySelector('button[data-detail-index]');if(ob)openUserDetail(_filteredUsers[Number(ob.dataset.detailIndex)],ob);}
    return;
  }
  var dlg=t.closest('#user-detail');
  if(dlg){
    if(t.closest('#usr-d-close'))dlg.close();
    else if(t.closest('[data-usr-act="retry"]'))_usrLoadDetail(true);
    else if(t.closest('[data-usr-act="reload"]')){dlg.close();refresh();}
    else if(t.closest('[data-usr-act="delete"]')&&_usrCanDelete(_usrD.row))deleteUserPrompt(_usrD.row.email,_usrD.row.deleteRef,true);
    else if(t===dlg)dlg.close();   // backdrop click
  }
});
window.addEventListener('admin:view',function(e){var d=document.getElementById('user-detail');if(d&&d.open&&e.detail!=='users')d.close();});
function _usrIdentity(email){return _usrMasked()?maskEmail(email):email;}
function openUserDetail(u,opener){
  var dlg=document.getElementById('user-detail');
  if(!dlg||!_usrCanOpen(u))return;
  _usrD.row=u;_usrD.opener=opener||document.activeElement;
  document.getElementById('usr-d-title').textContent=_usrIdentity(u.email);
  document.getElementById('usr-d-sub').innerHTML=u.name?esc(u.name):'<span class="unk">No name recorded</span>';
  document.getElementById('usr-d-ft').innerHTML=_usrCanDelete(u)
    ?'<button type="button" class="usr-d-del" data-usr-act="delete">Delete account</button><span class="usr-d-ftnote">Asks you to type the email first.</span>'
    :'<span class="usr-d-ftnote">Delete is unavailable for this row.</span>';
  dlg.onclose=function(){
    _usrD.seq++;   // drop any response still in flight
    var o=_usrD.opener;_usrD.row=null;_usrD.opener=null;
    // Restore focus to the row that opened the drawer; after a refresh it may have been replaced.
    // 'close' fires a task after the dialog shuts: if focus already moved on (native restore,
    // or the user tabbed or clicked elsewhere), leave it there.
    var a=document.activeElement;
    if(a&&a!==document.body&&!dlg.contains(a)&&a!==o)return;
    if(o&&o.isConnected)o.focus();
    else{var region=document.getElementById('user-dir-table');if(region)region.parentElement.focus({preventScroll:true});}
  };
  if(!dlg.open)dlg.showModal();
  document.getElementById('usr-d-close').focus();
  _usrLoadDetail(false);
}
async function _usrLoadDetail(fromRetry){
  var u=_usrD.row,seq=++_usrD.seq,body=document.getElementById('usr-d-body'),dlg=document.getElementById('user-detail');
  if(!u)return;
  body.setAttribute('aria-busy','true');
  body.innerHTML='<div class="usr-d-state" role="status" tabindex="-1"><span class="usr-spin" aria-hidden="true"></span>Loading details...</div>';
  if(fromRetry)body.firstChild.focus();
  var html;
  try{
    var r=await apiGet('/admin/users/detail',{email:u.email,ref:u.deleteRef});
    if(seq!==_usrD.seq)return;
    var d=r&&r.user;
    if(!d||typeof d!=='object'||Array.isArray(d))throw new Error('malformed response');
    if(typeof d.email==='string'&&d.email.trim().toLowerCase()!==u.email.trim().toLowerCase()){var mm=new Error('row mismatch');mm.status=409;throw mm;}
    html=_usrDetailHtml(d);
  }catch(e){
    if(seq!==_usrD.seq)return;
    html=e.status===404
      ?'<div class="usr-d-state usr-d-err" role="alert" tabindex="-1"><b>Account not found.</b> It may have been deleted after the directory loaded. Reload the directory to see current rows.<button type="button" class="usr-d-act" data-usr-act="reload">Reload directory</button></div>'
      :e.status===409
      ?'<div class="usr-d-state usr-d-err" role="alert" tabindex="-1"><b>This row no longer matches its account.</b> Reload the directory and open it again.<button type="button" class="usr-d-act" data-usr-act="reload">Reload directory</button></div>'
      :'<div class="usr-d-state usr-d-err" role="alert" tabindex="-1"><b>Could not load account details.</b> '+esc(e.message||'Request failed')+'.<button type="button" class="usr-d-act" data-usr-act="retry">Retry</button></div>';
  }
  body.innerHTML=html;
  body.removeAttribute('aria-busy');
  if(fromRetry||!dlg.contains(document.activeElement)){var st=body.querySelector('.usr-d-state');(st||document.getElementById('usr-d-close')).focus();}
}
var USR_NR='<span class="unk">not recorded</span>';
// The worker's first-use timestamp code dates from this day (ANALYTICS_SINCE.firstUseTimestamps); earlier values are not reliable.
var USR_FIRST_USE_SINCE=Date.parse('2026-12-28T00:00:00-05:00');
// Activity days switched from UTC to America/New_York buckets on this day.
var USR_TZ_DAYS_SINCE='2026-10-12';
function _usrT(v){return typeof v==='string'&&v.trim()?esc(v):USR_NR;}
function _usrN(v){return _isCount(v)?v.toLocaleString():v==null?USR_NR:'<span class="unk">invalid value</span>';}
function _usrB(v){return v===true?'Yes':v===false?'No':USR_NR;}
function _usrWhen(v,firstUse){
  if(v==null)return USR_NR;
  if(!_dirMs(v))return '<span class="unk">invalid value</span>';
  var out=esc(fmtDate(v))+' <span class="usr-ago">'+esc(timeAgo(v))+'</span>';
  return firstUse&&v<USR_FIRST_USE_SINCE?out+' <span class="usr-warn">unreliable: recorded before this timestamp existed</span>':out;
}
function _usrDl(rows){return '<dl class="usr-dl">'+rows.map(function(r){return '<div><dt>'+r[0]+'</dt><dd>'+r[1]+'</dd></div>';}).join('')+'</dl>';}
function _usrCounts(map,label,empty){
  if(map==null)return '<p class="usr-d-line">'+USR_NR+'</p>';
  if(typeof map!=='object'||Array.isArray(map))return '<p class="usr-d-line"><span class="unk">invalid value</span></p>';
  var keys=Object.keys(map).sort(function(a,b){return (_isCount(map[b])?map[b]:-1)-(_isCount(map[a])?map[a]:-1);});
  if(!keys.length)return '<p class="usr-d-line">'+empty+'</p>';
  var max=Math.max.apply(null,keys.map(function(k){return _isCount(map[k])?map[k]:0;}))||1;
  return '<ul class="usr-cnt">'+keys.map(function(k){var v=map[k];
    return '<li><span>'+esc(label(k))+'</span><i aria-hidden="true"><b style="width:'+(_isCount(v)?Math.max(4,Math.round(v/max*100)):0)+'%"></b></i><em>'+_usrN(v)+'</em></li>';}).join('')+'</ul>';
}
function _usrTile(title,inner,cls){return '<section class="usr-d-tile'+(cls?' '+cls:'')+'"><h4>'+title+'</h4>'+inner+'</section>';}
function _usrDayKey(ms,tz){try{return new Intl.DateTimeFormat('en-CA',{timeZone:tz,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(ms));}catch(e){return new Date(ms).toISOString().slice(0,10);}}
function _usrStrip(days,count){
  var tz=LAST_ANALYTICS&&typeof LAST_ANALYTICS.reportTimezone==='string'?LAST_ANALYTICS.reportTimezone:'America/New_York';
  if(!Array.isArray(days))return '<p class="usr-d-line">Active days: '+USR_NR+'</p>'+_usrDl([['Active days, all time',_usrN(count)]]);
  var set={};days.forEach(function(d){set[d]=1;});
  // 13 week columns ending today (report time zone), oldest first; each column is one week.
  var today=_usrDayKey(Date.now(),tz),base=Date.parse(today+'T00:00:00Z'),N=91,cells=[],hit=0;
  for(var i=N-1;i>=0;i--){var k=new Date(base-i*USR_DAY).toISOString().slice(0,10),on=!!set[k];if(on)hit++;
    cells.push('<i class="'+(on?'on':'')+'" title="'+k+(on?' active':'')+'"></i>');}
  var first=new Date(base-(N-1)*USR_DAY).toISOString().slice(0,10),sorted=days.slice().sort(),latest=sorted[sorted.length-1];
  var older=days.filter(function(d){return d<first;}).length,utc=days.some(function(d){return d<USR_TZ_DAYS_SINCE;});
  var fd=function(k){return new Date(k+'T00:00:00Z').toLocaleDateString(undefined,{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'});};
  return '<div class="usr-strip-wrap"><div class="usr-strip" role="img" aria-label="'+hit+' active day'+(hit===1?'':'s')+' in the 91 days from '+esc(fd(first))+' to '+esc(fd(today))+'">'+cells.join('')+'</div>'
    +'<div class="usr-strip-ax" aria-hidden="true"><span>'+esc(fd(first))+'</span><span>Today</span></div></div>'
    +_usrDl([['Active days shown',hit.toLocaleString()+' of 91'],['Active days, all time',_usrN(count)],['Latest active day',latest?esc(fd(latest)):'<span class="usr-none">None recorded</span>']])
    +_cav('',(days.length?'The record keeps the latest 60 active days ('+days.length+' listed'+(older?', '+older+' older than this grid':'')+'). ':'No active days are listed on the record. ')
      +'Days are calendar days in '+esc(tz)+'.'+(utc?' Days before Oct 12, 2026 may be UTC days, so they can be off by one.':''),'About these days');
}
function _usrOutcomes(list){
  if(list==null)return '<p class="usr-d-line">'+USR_NR+'</p>';
  if(!Array.isArray(list))return '<p class="usr-d-line"><span class="unk">invalid value</span></p>';
  if(!list.length)return '<p class="usr-d-line"><span class="usr-none">None reported</span></p>';
  var L={interview:'Interview',offer:'Offer',no:'Reported no result'};
  return '<ul class="usr-out">'+list.slice().reverse().map(function(o){
    var ts=o&&typeof o.ts==='number'?(o.ts<1e12?o.ts*1000:o.ts):null;   // the writer stores seconds
    var name=o&&typeof o.outcome==='string'?(L[o.outcome]||o.outcome):null;
    return '<li><b>'+(name?esc(name):USR_NR)+'</b><span>'+(_dirMs(ts)?esc(fmtDate(ts)):'date '+USR_NR)+'</span></li>';}).join('')+'</ul>';
}
function _usrDetailHtml(d){
  var onb=d.onboarding,con=d.consent;
  var o=function(k){return onb&&typeof onb==='object'?_usrT(onb[k]):USR_NR;};
  var c=function(k){return con&&typeof con==='object'?_usrB(con[k]):USR_NR;};
  var tst=d.testimonialStatus==='none'?'None submitted':_usrT(d.testimonialStatus);
  return '<div class="usr-d-grid">'
    +_usrTile('Account',_usrDl([['Joined',_usrWhen(d.createdAt)],['Last seen',_usrWhen(d.lastSeen)],['Country',typeof d.country==='string'&&d.country?esc(countryName(d.country)):USR_NR],
      ['Sign-in',d.signIn==='google'?'Google':d.signIn==='email'?'Email and password':USR_NR],['Category',_usrT(d.category)]]))
    +_usrTile('How they found Applio',_usrDl([['Self-reported source',_usrT(d.attribution)],['First-touch channel',_usrT(d.firstTouchChannel)]]))
    +_usrTile('Activity',_usrStrip(d.days,d.activeDayCount),'wide')
    +_usrTile('AI features',_usrDl([['AI uses',_usrN(d.aiUseCount)],['First AI use',_usrWhen(d.firstAiAt,true)]])+_usrCounts(d.aiFeatures,_aiLabel,'<span class="usr-none">No AI feature use recorded</span>'))
    +_usrTile('Exports and features',_usrDl([['Exports',_usrN(d.downloadsUsed)],['First export',_usrWhen(d.firstExportAt,true)]])
      +'<p class="src-note">PDF, Google Docs and print events. Older downloads may lack a format. Opening the print dialog counts even if the user cancels.</p>'
      +_usrCounts(d.features,_featureLabel,'<span class="usr-none">No feature events recorded</span>'))
    +_usrTile('Outcomes and referrals',_usrOutcomes(d.outcomes)+_usrDl([['Referrals',_usrN(d.referralCount)]]))
    +_usrTile('Onboarding answers',onb==null?'<p class="usr-d-line">'+USR_NR+'</p>':_usrDl([['Stage',o('stage')],['Target role',o('targetRole')],['Seniority',o('seniority')],['Challenge',o('challenge')],['Heard from',o('heardFrom')],['Template',o('template')]]))
    +_usrTile('Consent',_usrDl([['Marketing email',c('marketing')],['Research',c('research')],['Testimonial contact',c('testimonial_contact')]]))
    +_usrTile('Content',_usrDl([['Saved resume',_usrB(d.hasResume)],['Published site',_usrB(d.hasPublishedSite)],['Testimonial',tst]]))
    +'</div>';
}

// Typed confirmation; the server checks the same match and writes an audit row.
function deleteUserPrompt(email,ref,fromDetail){
  var dlg=document.getElementById('delete-dialog');
  var input=document.getElementById('delete-confirm');
  var go=document.getElementById('delete-go');
  document.getElementById('delete-email').textContent=email;
  input.value='';go.disabled=true;dlg.returnValue='';
  input.oninput=function(){go.disabled=input.value.trim().toLowerCase()!==String(email).toLowerCase();};
  dlg.onclose=async function(){
    var choice=dlg.returnValue;dlg.returnValue='';
    if(choice!=='delete')return;
    if(fromDetail){var dd=document.getElementById('user-detail');if(dd&&dd.open)dd.close();}
    try{
      var r=await apiPost('/admin/users/delete',{email:email,confirm:input.value.trim(),ref:ref});
      var kept=r.retained&&r.retained.length?'. Kept: '+r.retained.join(', '):'';
      if(r.auditRecorded===false)toast('Deleted account and resume'+kept+', but the outcome audit entry was not saved (the start entry was). Note this deletion manually.',{type:'error'});
      else toast('Deleted account and resume'+kept,{type:'success'});
      refresh();
    }catch(e){
      // The worker reports a partial delete as an error naming the failed step; retrying is safe.
      var b=e.body||{};
      toast((b.partial?'Delete partly done: ':'Delete failed: ')+e.message
        +(b.partial&&b.auditRecorded===false?' Note this attempt manually.':'')
        +(b.partial?' Retry is safe: it only deletes what is left.':''),{type:'error'});
      refresh();
    }
  };
  dlg.showModal();
}
