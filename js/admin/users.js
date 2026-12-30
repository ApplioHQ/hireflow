
function renderUsers(){
  var el=document.getElementById('user-summary');
  if(!el)return;
  var n=ALL_USERS.length;
  el.innerHTML='<div style="display:flex;align-items:baseline;gap:12px"><span style="font-size:40px;font-weight:200;letter-spacing:-.04em;line-height:1;font-variant-numeric:tabular-nums;font-family:Geist,sans-serif">'+n.toLocaleString()+'</span><span class="cap" style="font-size:12px">accounts listed</span></div>';
  var row=document.getElementById('user-stats-row');
  if(row&&LAST_ANALYTICS){var d=LAST_ANALYTICS;row.style.display='grid';row.style.gridTemplateColumns='repeat(auto-fit,minmax(120px,1fr))';row.style.gap='10px';
    var c=function(v){return _isCount(v)?v.toLocaleString():'unknown';};
    // 7-day signups and activation are in the Overview key figures; not repeated here.
    var today=c(d.signupsToday),mo=c(d.last30Signups);
    row.innerHTML=[['Signups today',today,'#6d4dfc'],['Signups, 30 days',mo,'#A9B2FF']].map(function(r){
      return'<div style="display:flex;align-items:center;gap:8px;padding:8px 0"><i style="width:4px;height:24px;border-radius:2px;background:'+r[2]+';flex:0 0 4px"></i><div><div style="font-size:12.5px;color:var(--t3);font-weight:700;text-transform:uppercase;letter-spacing:.06em">'+r[0]+'</div><div class="mono" style="font-size:16px;font-weight:700;margin-top:2px">'+r[1]+'</div></div></div>';}).join('')
      +'<p class="src-note" id="user-stats-note" style="grid-column:1/-1;margin:0">Calendar days in '+esc(_tzName(d))+', today partial. '+esc(_signupScope(d))+'</p>';}
}

var USER_PAGE_SIZE=50,_userPage=1,_filteredUsers=[];
function filterUsers(){
  var q=(document.getElementById('user-search').value||'').toLowerCase().trim();
  var sort=document.getElementById('user-sort').value;
  _filteredUsers=ALL_USERS.filter(function(u){
    if(!q)return true;
    return (u.email||'').toLowerCase().indexOf(q)!==-1
      ||(u.name||'').toLowerCase().indexOf(q)!==-1
      ||(u.category||'').toLowerCase().indexOf(q)!==-1
      ||(u.attribution||'').toLowerCase().indexOf(q)!==-1
      ||countryName(u.geo&&u.geo.country||'').toLowerCase().indexOf(q)!==-1;
  });
  remember('sort',sort);
  var column=Object.keys(userOrders).find(function(i){return userOrders[i].includes(sort);});
  var ascending=userOrders[column][1]===sort;
  var key={2:'createdAt',3:'lastSeen',6:'downloadsUsed'}[column];
  markSort('user-dir-table',Number(column),ascending);
  // Writers store numeric ms; anything else (including numbers outside the Date range)
  // sorts as missing (0), matching how renderUserDir displays it.
  var sv=function(u){var v=u[key];return key==='downloadsUsed'?(typeof v==='number'&&isFinite(v)?v:0):(_dirMs(v)?v:0);};
  _filteredUsers.sort(function(a,b){return (sv(a)-sv(b))*(ascending?1:-1);});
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
function renderUserDir(){
  var tbody=document.getElementById('user-dir-body');if(!tbody)return;
  var countEl=document.getElementById('user-dir-count');
  var moreBtn=document.getElementById('user-more-btn');
  var lessBtn=document.getElementById('user-less-btn');
  var moreWrap=document.getElementById('user-dir-more');
  var hideEmails=document.getElementById('user-hide-emails')&&document.getElementById('user-hide-emails').checked;
  var start=(_userPage-1)*USER_PAGE_SIZE;
  var slice=_filteredUsers.slice(start,start+USER_PAGE_SIZE);
  if(countEl)countEl.textContent=(slice.length?(start+1)+'–'+(start+slice.length)+' of '+_filteredUsers.length+' users':'0 users')
    +(function(u){var all=_filteredUsers.length!==ALL_USERS.length?' (across all users)':'';
      return u==='unreported'?' · unreadable records not reported in this response':u==='invalid'?' · unreadable record count invalid':_isCount(u)&&u?' · '+u.toLocaleString()+' unreadable record'+(u===1?'':'s')+' not listed'+all:'';})(USERS_UNREADABLE);
  tbody.closest('.table-scroll').scrollTop=0;
  tbody.innerHTML=slice.map(function(u,index){
    var source=u.oauth?'Google':'Email';
    var countryCode=(u.geo&&u.geo.country)||'--';
    var country=countryName(countryCode);
    // Country only: the list API no longer sends city (data minimization).
    var loc=country;
    // Writers store numeric ms; anything else is unknown here, matching the sort (filterUsers).
    // Missing, null or 0 lastSeen (the API sends 0 as null) means no last-seen timestamp is
    // recorded; it does not show the user was never active.
    var num=_dirMs;
    var ago=u.lastSeen==null||u.lastSeen===0?'Not recorded':num(u.lastSeen)?timeAgo(u.lastSeen):'-';
    var hasEmail=typeof u.email==='string'&&u.email!=='';
    var displayEmail=hideEmails?maskEmail(u.email):(hasEmail?u.email:'(no email)');
    return '<tr>'
      +'<td style="font-weight:600;max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="'+(hideEmails?'Hidden':esc(u.email))+'">'+esc(displayEmail)+'</td>'
      +'<td style="color:var(--t2)">'+esc(u.name||'--')+'</td>'
      +'<td style="color:var(--t3);white-space:nowrap">'+(num(u.createdAt)?fmtDate(u.createdAt):'-')+'</td>'
      +'<td style="color:var(--t3);white-space:nowrap">'+esc(ago)+'</td>'
      +'<td><span style="display:inline-block;padding:2px 8px;border-radius:6px;font-size:12px;font-weight:700;background:'+(u.oauth?'rgba(66,133,244,.15);color:#8ab4ff':'rgba(109,77,252,.14);color:#b9a9ff')+'">'+source+'</span></td>'
      +'<td style="color:var(--t2);white-space:nowrap" title="'+esc(loc)+'">'+esc(loc)+'</td>'
      +'<td class="mono" style="text-align:right">'+(u.downloadsUsed||0)+'</td>'
      +'<td style="color:var(--t3);font-size:12px">'+esc(u.category||'--')+'</td>'
      +'<td>'+(hasEmail&&u.deletable===true&&_refOk(u.deleteRef)?'<button class="btn btn-ghost btn-sm" data-delete-index="'+(start+index)+'" aria-label="Delete account for '+esc(displayEmail)+'" style="font-size:12px;padding:3px 8px;color:var(--t3);border:1px solid rgba(255,255,255,.08);border-radius:8px" title="Delete user">Delete</button>'
        :'<span class="src-note" style="margin:0">'+(!hasEmail?'No email on record':u.deletable===false?'Record does not match its storage key':u.deletable===true||'deleteRef' in u?'Delete check malformed in this response':'Delete check not reported in this response')+'; delete unavailable</span>')+'</td>'
      +'</tr>';
  }).join('');
  if(!slice.length)tbody.innerHTML='<tr><td colspan="9">'+(ALL_USERS.length?'No matches. Try a different search.':'No users yet.')+'</td></tr>';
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
// Typed confirmation; the server checks the same match and writes an audit row.
function deleteUserPrompt(email,ref){
  var dlg=document.getElementById('delete-dialog');
  var input=document.getElementById('delete-confirm');
  var go=document.getElementById('delete-go');
  document.getElementById('delete-email').textContent=email;
  input.value='';go.disabled=true;dlg.returnValue='';
  input.oninput=function(){go.disabled=input.value.trim().toLowerCase()!==String(email).toLowerCase();};
  dlg.onclose=async function(){
    var choice=dlg.returnValue;dlg.returnValue='';
    if(choice!=='delete')return;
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
