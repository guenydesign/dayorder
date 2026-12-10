(()=>{
'use strict';
const DEMO=location.pathname.endsWith('/demo.html');
const CLIENT_ID='673233004732-sj69u7ddosrgvmtok4n7tdrc6psbgtt8.apps.googleusercontent.com';
const scopes={calendar:'https://www.googleapis.com/auth/calendar.readonly',drive:'https://www.googleapis.com/auth/drive.file'};
const bases={calendar:'https://www.googleapis.com/calendar/v3/',drive:'https://www.googleapis.com/drive/v3/'};
const sessions={},setupPending=new Map();let calendars=[],busy=false,attempt=0,ui=null,refresh=()=>{};
const ACCOUNT_KEY='dayorder-google-account-hint';
function hint(){if(DEMO)return '';try{return localStorage.getItem(ACCOUNT_KEY)||''}catch(e){return ''}}
function remember(email){if(DEMO)return;if(email&&email.includes('@'))try{localStorage.setItem(ACCOUNT_KEY,email)}catch(e){}}

function syncAction(){
 if(window.DayorderCloud?.needsMerge()&&active('drive')){window.DayorderCloud.useCloud();return}
 if(!active('drive')||!active('calendar')){reconnect();return}
 if(setupPending.size){retryPending(true);return}
 if(ui.floatSync.dataset.state==='issue'){
  openPanel();document.getElementById('googleConnectionPanel')?.scrollIntoView({block:'nearest',behavior:'smooth'});return
 }
 window.DayorderCloud.syncNow()
}
function updateFloatingSync(){
 if(!ui?.floatSync)return;
 const vv=window.visualViewport,viewTop=vv?.offsetTop||0,viewBottom=Math.min(window.innerHeight,vv?viewTop+vv.height:window.innerHeight);
 const top=document.querySelector('.topbar')?.getBoundingClientRect();
 const footer=ui.bottomSync,r=footer?.getClientRects().length?footer.getBoundingClientRect():null;
 const atBottom=!!r&&r.top>=viewTop-1&&r.bottom<=viewBottom+1;
 const urgent=ui.floatSync.dataset.state==='issue'||!!window.DayorderCloud?.syncState?.()?.pending;
 const hide=atBottom||!!top&&top.bottom>viewTop&&!urgent;
 if(ui.floatSync.hidden!==hide)ui.floatSync.hidden=hide;
}

const syncError=/暫停|失敗|逾時|過期|衝突|未採用|未合併|未取得|未完成授權|無法開啟 Google 授權|無法載入 Google 登入|無法初始化|HTTP 401|HTTP 403/;
const authError=/授權|登入|HTTP 401|HTTP 403|連線失敗/;
function syncPresentation({drive,cal,localReason,localError,eventError,driveActive,calendarActive,driveSession,calendarSession,busy,needsMerge,revisionConfirmed,revisionPending,revisionChecking,operationAge=0}){
 const driveExpired=driveSession&&!driveActive,calendarExpired=calendarSession&&!calendarActive;
 const driveIssue=driveExpired||syncError.test(drive),calendarIssue=calendarExpired||syncError.test(cal)||eventError;
 const slow=operationAge>45000;const issue=needsMerge||driveIssue||calendarIssue||localError||syncError.test(localReason)||slow;
 const good=/^(雲端同步已開啟|已上傳至 Drive|已下載其他裝置更新|第一份雲端資料已建立|已採用雲端版本|已啟用增量同步)/.test(drive)&&driveActive;
 const state=issue?'issue':good&&revisionConfirmed&&!revisionChecking&&!busy?'synced':driveActive||busy?'working':'offline';
 const label=needsMerge&&driveActive?'需要合併資料':driveExpired||calendarExpired?'Google 授權已過期':slow?'同步耗時較長':issue?'同步需要確認':state==='synced'?'已同步':state==='working'?(revisionPending?'尚未上傳 · 同步中…':'確認最新版本中…'):revisionPending?'尚未上傳':'尚未連線';
 const recent=drive.match(/最近傳輸\s+(\d{1,2}:\d{2}(?::\d{2})?)/)?.[1],checked=drive.match(/檢查\s+(\d{1,2}:\d{2}(?::\d{2})?)/)?.[1];
 const hint=slow&&!needsMerge?'雲端作業尚未完成；請保留本機備份，不會同時啟動第二次上傳':state==='synced'?(recent?'最近同步：'+recent:checked?'最近確認：'+checked:'本機與雲端資料一致'):state==='offline'?(revisionPending?'本機變更仍保留，重新連線後補傳':'本機資料仍會正常儲存'):state==='working'?(drive|| (revisionPending?'等待最後一次編輯上傳確認':'正在確認最新雲端版本')):needsMerge&&driveActive?'本機與雲端的修改需要確認':localError?'本機儲存需要確認，請查看詳細資訊':driveExpired||calendarExpired?'請重新連接 Google，資料仍保留':driveIssue?drive:calendarIssue?'Google 行事曆需要確認':'請查看詳細資訊';
 const driveRepair=!busy&&calendarActive&&(!driveActive||driveIssue&&authError.test(drive));
 const calendarRepair=!busy&&driveActive&&(!calendarActive||calendarIssue&&authError.test(cal));
 return {state,label,hint,needsMerge,driveRepair,calendarRepair,
  connect:!busy&&(!driveActive||!calendarActive)&&!driveRepair&&!calendarRepair,
  actionLabel:needsMerge&&driveActive?'處理同步衝突':driveExpired||calendarExpired||state==='offline'?'重新連線':state==='issue'?'同步需確認':state==='working'?'同步中…':'已同步'
 }
}

function compact(){
 if(!ui)return;
 const drive=ui.driveStatus.textContent,cal=ui.calendarStatus.textContent,localReason=window.dayorderSyncReason?.()||'';
 const rev=window.DayorderCloud?.syncState?.()||{};
 const p=syncPresentation({drive,cal,localReason,revisionConfirmed:rev.confirmed,revisionPending:rev.pending,revisionChecking:rev.checking,operationAge:rev.operationAge,localError:document.getElementById('cloudStatus')?.classList.contains('error'),eventError:document.getElementById('status')?.classList.contains('error'),driveActive:active('drive'),calendarActive:active('calendar'),driveSession:!!sessions.drive,calendarSession:!!sessions.calendar,busy,needsMerge:!!window.DayorderCloud?.needsMerge()});
 const {state,label,hint,needsMerge}=p,available=DEMO||!!window.google?.accounts?.oauth2;
 ui.syncSummary.textContent=label;ui.syncSummary.dataset.state=state;ui.syncSummary.title=drive+' · '+cal;
 ui.syncHint.textContent=hint;
 const mark=state==='synced'?'<path d="m11 18 4 4 7-8" stroke-width="2.5"/>':state==='issue'?'<path d="M16 12v6" stroke-width="2.5"/><circle cx="16" cy="22" r="1.3" fill="currentColor" stroke="none"/>':state==='working'?'<path d="M16 22V13m-4 4 4-4 4 4"/>':'';
 const svg='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 25a6 6 0 0 1-1-12 9 9 0 0 1 17 1 5.5 5.5 0 0 1 0 11Z"/>'+mark+'</svg>';
 if(ui.syncGlyph.dataset.state!==state){ui.syncGlyph.dataset.state=state;ui.syncGlyph.innerHTML=svg}
 ui.incrementalButton.hidden=!!window.DayorderCloud?.incrementalActive();ui.incrementalButton.disabled=!active('drive');
 const f=ui.floatSync;f.dataset.state=state;if(f.querySelector('span').textContent!==p.actionLabel)f.querySelector('span').textContent=p.actionLabel;f.title=p.actionLabel+' · '+drive+' · '+cal;f.setAttribute('aria-label',f.title);
 const bottom=ui.bottomSync;if(bottom.dataset.state!==state||!bottom.querySelector('svg')){bottom.dataset.state=state;bottom.querySelector('.do-bottom-cloud-icon').innerHTML=svg}
 const bottomLabel=bottom.querySelector('.do-bottom-cloud-label');if(bottomLabel.textContent!==p.actionLabel)bottomLabel.textContent=p.actionLabel;
 bottom.title=label+' · '+drive+' · '+cal;bottom.setAttribute('aria-label','Google 連線與同步：'+label);
 ui.quickMerge.hidden=!(needsMerge&&active('drive'));ui.quickMerge.disabled=busy;
 ui.connectButton.textContent=!!(sessions.drive||sessions.calendar)?'重新連接 Google':'連接 Google';
 ui.connectButton.hidden=!p.connect;ui.connectButton.disabled=!available||busy;
 ui.driveButton.hidden=!p.driveRepair;ui.calendarButton.hidden=!p.calendarRepair;
 ui.driveButton.disabled=ui.calendarButton.disabled=!available||busy;
 ui.panelSync.hidden=!active('drive')||needsMerge;ui.panelSync.disabled=busy;
 ui.calendarSync.hidden=!active('calendar');ui.calendarSync.disabled=busy;
 ui.localRetry.hidden=!document.getElementById('cloudStatus')?.classList.contains('error');
 ui.primary.hidden=Array.from(ui.primary.children).every(x=>x.hidden);
 ui.quickConnect.hidden=active('drive')&&active('calendar');ui.quickConnect.disabled=busy||!available;
 ui.changeAccount.disabled=busy||!available;
 ui.disconnectButton.disabled=!sessions.drive&&!sessions.calendar&&!busy;
 ui.menuSync.disabled=busy;
 ui.folderButton.disabled=ui.driveLink.hidden||!active('drive');
 const icon=document.getElementById('mobileSyncToggle');
 if(icon){
  icon.dataset.cloudState=state;
  if(icon.dataset.drawnCloudState!==state||!icon.querySelector('svg')){icon.innerHTML=svg;icon.dataset.drawnCloudState=state}
  icon.title=label+' · '+drive+' · '+cal;icon.setAttribute('aria-label','Google 連線與同步：'+label)
 }
 updateFloatingSync();
}
const active=k=>!!sessions[k]&&Date.now()<sessions[k].expires;
function show(k,s){if(ui){ui[k+'Status'].textContent=s;compact()}}
function buttons(){if(ui)compact()}
function clearCalendar(){calendars=[];refresh(true)}
async function req(k,path,params={},body,expected=sessions[k]){
 if(!active(k)||!expected||sessions[k]!==expected)throw Error('Google 授權已過期或連線已變更，請重新連線');
 const u=new URL(path,bases[k]);if(!u.href.startsWith(bases[k]))throw Error('Invalid Google API path');
 for(const [key,val] of Object.entries(params))if(val!==undefined&&val!==null)u.searchParams.set(key,String(val));
 const headers={Authorization:'Bearer '+expected.token};if(body!==undefined)headers['Content-Type']='application/json';
 const controller=body===undefined?new AbortController():null,timer=controller?setTimeout(()=>controller.abort(),30000):null;
 try{
 const r=await fetch(u,{method:body===undefined?'GET':'POST',headers,body:body===undefined?undefined:JSON.stringify(body),...(controller?{signal:controller.signal}:{}),cache:'no-store',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer'});
 if(sessions[k]!==expected)throw Error('Google 連線已變更');
 if(r.status===401){delete sessions[k];show(k,'授權已過期，請重新連線');if(k==='calendar')clearCalendar();throw Error('Google 授權已過期')}
 if(!r.ok)throw Error('Google API HTTP '+r.status+(r.status===403?'：請確認 API 已啟用，並允許所需權限。':''));
 return await r.json();
 }catch(e){if(controller?.signal.aborted)throw Error('Google API 讀取逾時，請稍後重試');throw e}finally{if(timer!==null)clearTimeout(timer)}
}
async function all(k,path,params,field,session=sessions[k]){const out=[];let pageToken;do{const data=await req(k,path,{...params,pageToken},undefined,session);out.push(...(data[field]||[]));pageToken=data.nextPageToken}while(pageToken);return out}
async function calendarList(){
 if(!active('calendar'))return [];
 const session=sessions.calendar;
 const rows=await all('calendar','users/me/calendarList',{maxResults:250},'items',session);
 if(session!==sessions.calendar)return [];
 calendars=rows.filter(c=>['owner','writer','reader'].includes(c.accessRole)).map(c=>({id:c.id,name:c.summaryOverride||c.summary||c.id,color:c.backgroundColor||'#91a99c',primary:!!c.primary,selected:!!c.selected,role:c.accessRole}));
 return calendars;
}
async function calendarWeek(w,ids){
 if(!active('calendar'))return {events:[],errors:[]};
 if(!/^\d{4}-\d{2}-\d{2}$/.test(w)||!Array.isArray(ids)||ids.length>100)throw Error('日期或行事曆參數錯誤');
 const session=sessions.calendar,anchor=Date.parse(w+'T00:00:00Z'),account=calendars.find(c=>c.primary)?.id||'primary';
 const colors={'1':'#7986cb','2':'#33b679','3':'#8e24aa','4':'#e67c73','5':'#f6bf26','6':'#f4511e','7':'#039be5','8':'#616161','9':'#3f51b5','10':'#0b8043','11':'#d50000'};
 const events=[],errors=[],start=new Date(anchor-2*86400000).toISOString(),end=new Date(anchor+9*86400000).toISOString();
 for(const c of calendars.filter(c=>ids.includes(c.id))){
  try{const rows=await all('calendar','calendars/'+encodeURIComponent(c.id)+'/events',{timeMin:start,timeMax:end,singleEvents:true,orderBy:'startTime',timeZone:'UTC',maxResults:2500},'items',session);
   for(const e of rows){if(e.status==='cancelled'||!e.start||!e.end||(e.attendees||[]).some(a=>a.self&&a.responseStatus==='declined'))continue;
    const allDay=!!e.start.date,o={id:account+'|'+c.id+'|'+e.id,uid:e.iCalUID||e.id,key:JSON.stringify([e.iCalUID||account+'|'+c.id+'|'+(e.recurringEventId||e.id),e.originalStartTime?(e.originalStartTime.date||(e.originalStartTime.dateTime?String(Date.parse(e.originalStartTime.dateTime)):'')):'']),title:e.summary||'忙碌',allDay,calendar:c.name,calendarId:c.id,account,color:colors[e.colorId]||c.color,location:e.location||'',url:e.htmlLink||''};
    if(e.recurringEventId){o.seriesKey=e.iCalUID||account+'|'+c.id+'|'+e.recurringEventId;const original=e.originalStartTime||{};o.originalOrder=original.date?Date.parse(original.date+'T00:00:00Z'):original.dateTime?Date.parse(original.dateTime):null;if(!Number.isFinite(o.originalOrder)){o.originalOrder=null;o.key=JSON.stringify([o.seriesKey,'instance:'+e.id])}}
    if(allDay){o.startDate=e.start.date;o.endDate=e.end.date}else{o.start=Date.parse(e.start.dateTime);o.end=Date.parse(e.end.dateTime);if(!Number.isFinite(o.start)||!Number.isFinite(o.end))continue}events.push(o)
   }
  }catch(e){errors.push({id:c.id,message:c.name+'：'+e.message})}
  if(sessions.calendar!==session)return {events:[],errors:[]}
 }
 return {events,errors}
}
async function prepareDrive(session,allowCreate=true){
 const about=await req('drive','about',{fields:'user(emailAddress)'},undefined,session);
 const email=about.user?.emailAddress;if(!email)throw Error('無法確認 Google Drive 帳號');
 const primary=calendars.find(c=>c.primary)?.id;
 if(primary&&about.user?.emailAddress&&primary.toLowerCase()!==email.toLowerCase())throw Error('請使用和 Google 行事曆相同的主要帳號');
 const query={q:"trashed = false and mimeType = 'application/vnd.google-apps.folder' and appProperties has { key='dayorderRole' and value='v6-root' } and 'me' in owners",fields:'nextPageToken,files(id,name,webViewLink,shared)',pageSize:100,spaces:'drive'};
 let folders=await all('drive','files',query,'files',session);
 if(folders.length>1)throw Error('找到多個日序專用資料夾，為避免選錯，停止設定。');
 if(!folders.length){
  if(!allowCreate){show('drive','已授權，尚未建立資料夾；請使用立即同步完成設定');return}
  if(!confirm('將在 '+email+' 的私人 Google Drive 建立「日序 Dayorder v6」專用資料夾。先建立私人資料夾，是否上傳本機資料會另外詢問。確定建立？')){show('drive','已授權，尚未建立資料夾');return}
  const f=await req('drive','files',{fields:'id,name,webViewLink,shared'},{name:'日序 Dayorder v6',mimeType:'application/vnd.google-apps.folder',appProperties:{dayorderRole:'v6-root'}},session);
  folders=await all('drive','files',query,'files',session);
  if(folders.length>1)throw Error('發現多個新資料夾，未選擇任何資料夾。');
  if(!folders.length)folders=[f];
 }
 const folder=folders[0];if(!folder?.id||folder.shared)throw Error('無法確認私人專用資料夾，或資料夾已共用；停止同步');
 show('drive','專用資料夾已就緒：'+folder.name+'（'+email+'）。正在準備雲端同步。');
 remember(email);
 const link=ui.driveLink;link.href='https://drive.google.com/drive/folders/'+encodeURIComponent(folder.id);link.hidden=false;
 await window.DayorderCloud.connect({folderId:folder.id,account:email,token:session.token,active:()=>sessions.drive===session&&active('drive'),status:s=>show('drive',s)});
 if(sessions.drive===session&&active('drive')&&!window.DayorderCloud.connected())throw Error('同步仍在進行，稍後自動重試');
}
// Keep valid access tokens in memory only. Never prompt automatically.
function transientSetupError(e){return e instanceof TypeError||/Failed to fetch|Load failed|NetworkError|network connection|HTTP (?:408|429|5\d\d)|同步仍在進行/i.test(e?.message||'')}
function reconnect(){
 const keys=['calendar','drive'].filter(k=>!active(k));
 if(keys.length){authorize(keys.length===2?'both':keys[0]);return}
 if(setupPending.size){retryPending(true);return}
 if(!window.DayorderCloud.connected()){setupPending.set('drive',{session:sessions.drive,next:0});retryPending(true);return}
 window.DayorderCloud.syncNow()
}
async function initializeConnection(k,session,manual=true){
 if(sessions[k]!==session||!active(k))return;
 try{
  if(k==='calendar'){
   const list=await calendarList();if(sessions[k]!==session||!active(k))return;
   const email=list.find(c=>c.primary)?.id,previous=hint();
   if(active('drive')&&sessions.drive!==session&&previous&&email&&email.toLowerCase()!==previous.toLowerCase())throw Error('請使用和 Google Drive 相同的主要帳號');
   if(email&&!active('drive'))remember(email);
   show('calendar','已連接 '+(email||'Google 帳號')+' · '+list.length+' 個行事曆');refresh(false)
  }else await prepareDrive(session,manual);
  if(sessions[k]===session)setupPending.delete(k);
 }catch(e){
  if(sessions[k]!==session)return;
  if(active(k)&&transientSetupError(e)){
   const previous=setupPending.get(k),delay=Math.min(60000,10000*2**Math.min(3,previous?.tries||0));
   setupPending.set(k,{session,next:Date.now()+delay,tries:(previous?.tries||0)+1});
   show(k,'暫時連線失敗，網路恢復後自動重試；不需重新授權');
  }else{
   setupPending.delete(k);delete sessions[k];
   if(k==='calendar')clearCalendar();else{window.DayorderCloud.disconnect();ui.driveLink.hidden=true}
   show(k,'連線失敗：'+(e.message||String(e)));openPanelOnError()
  }
 }
}
async function retryPending(manual=false){
 if(DEMO||busy||(!manual&&(document.hidden||navigator.onLine===false)))return;
 for(const [k,p] of setupPending){if(sessions[k]!==p.session||!active(k))setupPending.delete(k)}
 const due=['calendar','drive'].filter(k=>setupPending.has(k)&&(manual||setupPending.get(k).next<=Date.now()));
 if(!due.length)return;
 const id=attempt;busy=true;buttons();
 try{for(const k of due){if(id!==attempt)break;const p=setupPending.get(k);if(p){if(k==='drive'&&setupPending.has('calendar'))continue;if(k==='drive'&&sessions.calendar!==p.session&&!active('calendar')&&p.requiresCalendar){setupPending.delete(k);delete sessions.drive;show('drive','請先確認 Google 帳號');continue}await initializeConnection(k,p.session,manual)}}}finally{if(id===attempt){busy=false;buttons()}}
}
function authorize(k='both',choose=false){if(DEMO){alert('教學模式不連接 Google。請返回正式 App 使用同步功能。');return;}
 if(busy||!window.google?.accounts?.oauth2)return;
 const keys=k==='both'?['calendar','drive']:[k],requested=keys.map(x=>scopes[x]).join(' ');
 const id=++attempt;busy=true;buttons();for(const x of keys)show(x,'請完成 Google 授權');
 const finish=()=>{if(id===attempt){busy=false;buttons()}};
 const fail=message=>{if(id===attempt){for(const x of keys)show(x,message);openPanelOnError();finish()}};
 const last=choose?'':hint();
 try{const client=google.accounts.oauth2.initTokenClient({client_id:CLIENT_ID,scope:requested,include_granted_scopes:false,error_callback:e=>fail('未完成授權：'+(e.type||'請重試')),callback:async r=>{
  if(id!==attempt)return;
  if(r.error||!r.access_token||!google.accounts.oauth2.hasGrantedAllScopes(r,...keys.map(x=>scopes[x]))){fail('未取得全部所需權限：'+(r.error||'請勾選所需權限，也可分別連線'));return}
  const session={token:r.access_token,expires:Date.now()+Math.max(0,Number(r.expires_in||3600)-30)*1000};
  if(keys.includes('drive')){window.DayorderCloud.disconnect();ui.driveLink.hidden=true}
  for(const x of keys){setupPending.delete(x);sessions[x]=session;}
  try{
   if(keys.includes('calendar')){clearCalendar();await initializeConnection('calendar',session,true)}
   if(id===attempt&&keys.includes('drive')){
    if(keys.includes('calendar')&&setupPending.has('calendar')){setupPending.set('drive',{session,next:Date.now()+10000,requiresCalendar:true});show('drive','等待行事曆連線確認，自動重試')}
    else if(keys.includes('calendar')&&!active('calendar')){delete sessions.drive;show('drive','請先確認 Google 帳號')}
    else await initializeConnection('drive',session,true)
   }
  }finally{finish()}
 }});client.requestAccessToken(last?{login_hint:last,prompt:''}:{prompt:'select_account'})}catch(e){fail('無法開啟 Google 授權：'+e.message)}
}
function disconnect(){window.DayorderCloud.disconnect();++attempt;busy=false;setupPending.clear();delete sessions.calendar;delete sessions.drive;clearCalendar();ui.driveLink.hidden=true;show('calendar','本次連線已中斷');show('drive','尚未連線');buttons()}

function showVersionHistory(){
 const existing=document.getElementById('dayorderVersionHistory');
 if(existing?.open)return;
 if(existing)existing.remove();
 const cloud=window.DayorderCloud;
 const dlg=document.createElement('dialog');dlg.id='dayorderVersionHistory';dlg.setAttribute('aria-labelledby','dayorderHistoryTitle');
 const head=document.createElement('div');head.className='do-history-head';const title=document.createElement('strong');title.id='dayorderHistoryTitle';title.textContent='雲端版本紀錄';const close=document.createElement('button');close.type='button';close.textContent='關閉';close.onclick=()=>dlg.close();head.append(title,close);
 const desc=document.createElement('p');desc.textContent='選擇最近保留的備份。還原會取代整份日序資料，原版本會先保留。Google 行事曆原始事件不會被修改。';
 const message=document.createElement('p');message.setAttribute('role','status');message.className='do-history-message';
 const select=document.createElement('select');select.setAttribute('aria-label','雲端備份版本');select.size=1;
 const preview=document.createElement('div');preview.className='do-history-preview';
 const actions=document.createElement('div');actions.className='do-history-actions';
 const button=(label,fn)=>{const b=document.createElement('button');b.type='button';b.textContent=label;b.onclick=fn;return b};
 let busy=false,rows=[],selected=null;
 const refreshBtn=button('重新整理',load),exportBtn=button('下載此版本',()=>run(async()=>{await cloud.historyExport(selected);message.textContent='已要求下載選擇的備份。'})),restoreBtn=button('還原此版本',()=>run(async()=>{if(await cloud.historyRestore(selected)){dlg.close();alert('已還原至本機，並保留還原前備份。請確認雲朵狀態，等待新版本同步完成。')}else message.textContent='已取消還原，沒有變更資料。'}));restoreBtn.className='primary';
 function controls(){select.disabled=busy||!rows.length;close.disabled=busy;refreshBtn.disabled=busy;exportBtn.disabled=busy||!selected;restoreBtn.disabled=busy||!selected||rows.find(x=>x.id===selected)?.current!==false}
 async function run(fn){if(busy)return;busy=true;controls();message.textContent='處理中…';try{await fn()}catch(e){message.textContent=e.message||String(e)}finally{busy=false;controls()}}
 function dateLabel(x){const d=new Date(x.created);return Number.isFinite(d.getTime())?d.toLocaleString('zh-TW'):x.created||'未標示時間'}
 async function inspect(){selected=select.value||null;preview.textContent='';if(!selected){message.textContent='尚無可用版本。';return}const info=await cloud.historyPreview(selected);const line=document.createElement('strong');line.textContent=info.blocks+' 個行程 · '+info.tasks+' 個待辦 · '+info.media+' 個附件';preview.append(line);if(info.samples.length){const sample=document.createElement('p');sample.textContent='部分行程：'+info.samples.join('、');preview.append(sample)}message.textContent=rows.find(x=>x.id===selected)?.current?'此為目前最新雲端版本。':'確認內容後，即可下載或還原。'}
 function load(){return run(async()=>{rows=await cloud.historyList();select.replaceChildren();for(const x of rows){const option=document.createElement('option');option.value=x.id;option.textContent=dateLabel(x)+(x.kind==='delta'?' · 增量':x.kind==='checkpoint'?' · 完整':'')+(x.current?'（最新版本）':'');select.append(option)}if(rows.length)select.value=rows[Math.min(1,rows.length-1)].id;await inspect()})}
 select.onchange=()=>run(inspect);actions.append(refreshBtn,exportBtn,restoreBtn);dlg.append(head,desc,select,preview,message,actions);
 dlg.addEventListener('cancel',e=>{if(busy)e.preventDefault()});dlg.addEventListener('close',()=>dlg.remove());document.body.append(dlg);dlg.showModal();load()
}

function install(note,callback){
 refresh=callback;
 const localStatus=document.getElementById('cloudStatus'),eventStatus=document.getElementById('status');
 const localLine=localStatus?.parentElement,localRetry=document.getElementById('retryCloud'),calendarSync=document.getElementById('syncBtn');
 if(!localLine||!eventStatus||!localRetry||!calendarSync)throw Error('Sync status controls missing');
 localRetry.hidden=!localStatus.classList.contains('error');calendarSync.classList.add('do-sync-secondary');calendarSync.classList.remove('small');
 const make=(label,fn)=>{const b=document.createElement('button');b.type='button';b.textContent=label;b.onclick=fn;return b};
 const status=()=>{const s=document.createElement('span');s.className='do-sync-message';s.setAttribute('role','status');return s};
 const details=document.createElement('section');details.id='googleConnectionPanel';details.className='do-sync-panel do-sync-compact';
 const heading=document.createElement('div');heading.className='do-sync-hero';
 const syncGlyph=document.createElement('span');syncGlyph.className='do-sync-glyph';
 const syncSummary=status();syncSummary.classList.add('do-sync-summary');
 const syncHint=document.createElement('span');syncHint.className='do-sync-hint';
 heading.append(syncGlyph,syncSummary,syncHint);details.append(heading);
 const more=document.createElement('details');more.className='do-sync-more';const summary=document.createElement('summary');summary.textContent='更多資訊';more.append(summary);
 function section(label,...items){const r=document.createElement('div');r.className='do-sync-row';const l=document.createElement('strong');l.textContent=label;const content=document.createElement('div');content.className='do-sync-content';content.append(...items);r.append(l,content);more.append(r)}
 const calendarButton=make('重新連接行事曆',()=>authorize('calendar')),driveButton=make('重新連接 Drive',()=>authorize('drive')),calendarStatus=status(),driveStatus=status(),driveLink=document.createElement('a');driveLink.textContent='開啟專用資料夾';driveLink.target='_blank';driveLink.rel='noopener noreferrer';driveLink.hidden=true;
 const syncNow=()=>{if(document.activeElement?.dataset?.noteDate)document.activeElement.blur();if(setupPending.size||!window.DayorderCloud.syncNow())reconnect()};
 const connectButton=make('連接 Google',reconnect),changeAccount=make('切換 Google 帳號',()=>authorize('both',true));
 const panelSync=make('立即同步',syncNow),menuSync=make('立即同步',syncNow);panelSync.className='do-sync-secondary';
 const disconnectButton=make('中斷本次連線',disconnect);
 const folderButton=make('開啟雲端資料夾',()=>{if(!driveLink.hidden&&driveLink.href)window.open(driveLink.href,'_blank','noopener,noreferrer')});
 const incrementalButton=make('啟用增量同步',()=>window.DayorderCloud.enableIncremental());
 const quickConnect=make('連線',reconnect);quickConnect.id='quickGoogleConnect';quickConnect.title='一鍵連接 Google Calendar 與 Drive';quickConnect.setAttribute('aria-label',quickConnect.title);const cloudIcon=document.getElementById('mobileSyncToggle');if(cloudIcon)cloudIcon.after(quickConnect);
 const floatSync=make('',syncAction);floatSync.id='dayorderFloatingSync';floatSync.hidden=true;floatSync.innerHTML='<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 18a5 5 0 0 1-.7-9.9A6 6 0 0 1 18 9a4.5 4.5 0 0 1-.5 9Z"/></svg><span></span>';document.body.append(floatSync);
 const bottomSync=make('',syncAction);
 bottomSync.id='dayorderBottomSync';bottomSync.innerHTML='<span class="do-bottom-cloud-icon"></span><span class="do-bottom-cloud-label"></span>';bottomSync.setAttribute('aria-label','Google 連線與同步');document.querySelector('.bottom-nav')?.append(bottomSync);
 const quickMerge=make('合併本機與雲端',()=>window.DayorderCloud.useCloud());quickMerge.className='primary';quickMerge.hidden=true;
 connectButton.className='primary';
 const primary=document.createElement('div');primary.className='do-sync-primary';primary.append(quickMerge,connectButton,driveButton,calendarButton,panelSync,calendarSync);details.append(primary);
 ui={calendarButton,driveButton,calendarStatus,driveStatus,driveLink,syncSummary,syncGlyph,syncHint,connectButton,changeAccount,quickConnect,floatSync,bottomSync,quickMerge,incrementalButton,primary,panelSync,menuSync,disconnectButton,folderButton,calendarSync,localRetry};
 window.addEventListener('scroll',updateFloatingSync,{passive:true});window.addEventListener('resize',updateFloatingSync,{passive:true});
 window.visualViewport?.addEventListener('resize',updateFloatingSync,{passive:true});window.visualViewport?.addEventListener('scroll',updateFloatingSync,{passive:true});
 if(typeof ResizeObserver==='function'){const ro=new ResizeObserver(updateFloatingSync);const footer=document.querySelector('.bottom-nav'),layout=document.querySelector('.layout');if(footer)ro.observe(footer);if(layout)ro.observe(layout);ro.observe(bottomSync)}
 section('本機資料',localLine);section('Google Drive',driveStatus);section('Google Calendar',calendarStatus,eventStatus);
 const retentionNote=document.createElement('p');retentionNote.className='do-sync-message do-sync-retention';retentionNote.textContent='保留最近 30 個可還原版本；增量同步會定期建立完整快照並保留必要的基準檔。';more.append(retentionNote);
 details.append(more);note.prepend(details);
 const menu=document.getElementById('settingsMenu');
 if(menu){
  // Keep the original menu intact; expose the additional utilities through one visible expandable row.
  const wrap=document.createElement('details');wrap.className='do-google-menu-group';wrap.id='dayorderGoogleMenuGroup';
  const label=document.createElement('summary');label.className='do-google-menu-label';label.textContent='Google 與資料管理';
  const children=document.createElement('div');children.className='do-google-menu-items';
  children.append(make('Google 連線與同步',openPanel),menuSync,make('雲端版本紀錄',showVersionHistory),folderButton,incrementalButton,make('下載本機救援備份',()=>window.DayorderCloud.exportPrevious().catch(e=>alert(e.message))),changeAccount,disconnectButton);
  wrap.append(label,children);
  // Organize existing controls without replacing their listeners.
  const hiddenEntry=document.getElementById('hiddenBtn');
  if(hiddenEntry){hiddenEntry.textContent='已隱藏事件';hiddenEntry.title='查看及恢復僅在日序隱藏的 Google 行事曆事件'}
  menu.append(wrap);
  const groups=[
   ['menuNew','menuSelect','blockRecurringBtn','catBtn','recoveryBtn'],
   ['accountBtn','hiddenBtn','dayorderGoogleMenuGroup'],
   ['hoursSettingsBtn','zoneBtn','weekStartBtn'],
   ['sheetImportBtn','backupBtn','dayorderCheckUpdate']
  ];
  const known=new Set(groups.flat());
  const ordered=groups.flat().map(id=>document.getElementById(id)).filter(n=>n?.parentElement===menu);
  const unlisted=Array.from(menu.children).filter(n=>!known.has(n.id)&&!n.classList.contains('build-label'));
  for(const n of [...ordered,...unlisted])menu.append(n);
  const menuIcons={"menuNew":"plus","menuSelect":"select","blockRecurringBtn":"repeat","catBtn":"palette","recoveryBtn":"history","accountBtn":"calendar","hiddenBtn":"eyeoff","hoursBtn":"clock","hoursSettingsBtn":"clock","zoneBtn":"globe","weekStartBtn":"week","sheetImportBtn":"sheet","backupBtn":"archive","dayorderCheckUpdate":"refresh"};
  const headings=['事件管理','Google 管理','時間表設定','資料與系統'];
  groups.forEach((ids,index)=>{
   const first=ids.map(id=>document.getElementById(id)).find(n=>n?.parentElement===menu);
   if(!first)return;
   const title=document.createElement('div');title.className='do-menu-section-title';title.textContent=headings[index];title.setAttribute('aria-hidden','true');menu.insertBefore(title,first);
   for(const id of ids){const node=document.getElementById(id);if(node&&menuIcons[id])node.dataset.menuIcon=menuIcons[id]}
  });
  // Remove legacy decorative text glyphs once; dynamic labels retain their CSS icons.
  for(const id of ['menuNew','blockRecurringBtn','catBtn','recoveryBtn','accountBtn']){
   const node=document.getElementById(id);if(node)node.textContent=node.textContent.replace(/^[＋+↻◉↶◎]\s*/,'')
  }
  label.dataset.menuIcon='cloud';
  const subIcons=['cloud','refresh','history','folder','zap','download','user','logout'];
  Array.from(children.children).forEach((node,index)=>{node.dataset.menuIcon=subIcons[index]||'cloud'});
  // Give every device the same menu, even when it also has shortcuts on the toolbar.
  // Keep update access visible at the end even on short phone screens.
  const buildLabel=menu.querySelector('.build-label'),updateEntry=document.getElementById('dayorderCheckUpdate');
  const footer=document.createElement('div');footer.className='do-menu-sticky-footer';
  if(updateEntry)footer.append(updateEntry);
  if(buildLabel)footer.append(buildLabel);
  const keepFooterLast=()=>{if(menu.lastElementChild!==footer)menu.append(footer)};
  keepFooterLast();
  let wasOpen=menu.classList.contains('open');
  const fitMenu=()=>{
   if(!menu.classList.contains('open'))return;
   const r=menu.getBoundingClientRect(),vv=window.visualViewport;
   const bottom=vv?Math.min(window.innerHeight,vv.offsetTop+vv.height):window.innerHeight;
   menu.style.maxHeight=Math.max(80,Math.floor(bottom-Math.max(0,r.top)-16))+'px';
  };
  const resetMenu=()=>{const open=menu.classList.contains('open');if(open&&!wasOpen){wrap.open=false;menu.scrollTop=0}wasOpen=open;if(open)fitMenu();keepFooterLast()};
  new MutationObserver(resetMenu).observe(menu,{attributes:true,attributeFilter:['class'],childList:true});
  window.addEventListener('resize',fitMenu,{passive:true});
  window.addEventListener('scroll',fitMenu,{passive:true});
  window.visualViewport?.addEventListener('resize',fitMenu,{passive:true});
  window.visualViewport?.addEventListener('scroll',fitMenu,{passive:true});
  wrap.addEventListener('toggle',fitMenu);
  label.addEventListener('click',e=>e.stopPropagation());
  children.addEventListener('click',e=>{if(e.target.closest('button')){wrap.open=false;menu.classList.remove('open');document.getElementById('mobileMenuToggle')?.setAttribute('aria-expanded','false')}});
 }else{
  const fallback=document.createElement('div');fallback.className='do-sync-actions';fallback.append(menuSync,make('雲端版本紀錄',showVersionHistory),folderButton,incrementalButton,make('下載本機救援備份',()=>window.DayorderCloud.exportPrevious().catch(e=>alert(e.message))),changeAccount,disconnectButton);more.append(fallback)
 }
 buttons();show('calendar','正在載入 Google 登入元件…');show('drive','雲端未連線 · 目前僅本機儲存');
 if(DEMO){show('calendar','教學模式 · 不連接 Google');show('drive','練習資料僅保留於記憶體');return;}
 const script=document.createElement('script');script.src='https://accounts.google.com/gsi/client';script.async=true;script.onload=()=>{buttons();show('calendar',window.google?.accounts?.oauth2?'尚未連線':'Google 登入元件無法初始化')};script.onerror=()=>show('calendar','無法載入 Google 登入元件，請重新開啟日序');document.head.append(script);
 setInterval(()=>{if(ui){compact();retryPending()}},3000);
 window.addEventListener('online',()=>retryPending());window.addEventListener('focus',()=>retryPending());document.addEventListener('visibilitychange',()=>{if(!document.hidden)retryPending()})
}
function openPanelOnError(){if(!matchMedia('(max-width:780px)').matches)openPanel();else compact()}
 function openPanel(){const d=document.getElementById('syncDetails'),toggle=document.getElementById('mobileSyncToggle');if(d){d.classList.add('open');toggle?.setAttribute('aria-expanded','true')}}
window.DayorderGoogle={calendarList,calendarWeek,install,active,openPanel,refreshBadge:compact};
})();
