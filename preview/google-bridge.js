(()=>{
'use strict';
const CLIENT_ID='673233004732-sj69u7ddosrgvmtok4n7tdrc6psbgtt8.apps.googleusercontent.com';
const scopes={calendar:'https://www.googleapis.com/auth/calendar.readonly',drive:'https://www.googleapis.com/auth/drive.file'};
const bases={calendar:'https://www.googleapis.com/calendar/v3/',drive:'https://www.googleapis.com/drive/v3/'};
const sessions={};let calendars=[],busy=false,attempt=0,ui=null,refresh=()=>{};
const active=k=>!!sessions[k]&&Date.now()<sessions[k].expires;
function show(k,s){if(ui){ui[k+'Status'].textContent=s;if(k==='drive')ui.syncSummary.textContent=s}}
function buttons(){if(ui)for(const k of Object.keys(scopes))ui[k+'Button'].disabled=busy||!window.google?.accounts?.oauth2}
function clearCalendar(){calendars=[];refresh(true)}
async function req(k,path,params={},body,expected=sessions[k]){
 if(!active(k)||!expected||sessions[k]!==expected)throw Error('Google 授權已過期或連線已變更，請重新連線');
 const u=new URL(path,bases[k]);if(!u.href.startsWith(bases[k]))throw Error('Invalid Google API path');
 for(const [key,val] of Object.entries(params))if(val!==undefined&&val!==null)u.searchParams.set(key,String(val));
 const headers={Authorization:'Bearer '+expected.token};if(body!==undefined)headers['Content-Type']='application/json';
 const r=await fetch(u,{method:body===undefined?'GET':'POST',headers,body:body===undefined?undefined:JSON.stringify(body),cache:'no-store',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer'});
 if(sessions[k]!==expected)throw Error('Google 連線已變更');
 if(r.status===401){delete sessions[k];show(k,'授權已過期，請重新連線');if(k==='calendar')clearCalendar();throw Error('Google 授權已過期')}
 if(!r.ok)throw Error('Google API HTTP '+r.status+(r.status===403?'：請確認 API 已啟用，並允許所需權限。':''));
 return r.json();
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
async function prepareDrive(session){
 const about=await req('drive','about',{fields:'user(emailAddress)'},undefined,session);
 const email=about.user?.emailAddress||'Google 帳號';
 const primary=calendars.find(c=>c.primary)?.id;
 if(primary&&about.user?.emailAddress&&primary.toLowerCase()!==email.toLowerCase())throw Error('請使用和 Google 行事曆相同的主要帳號');
 const query={q:"trashed = false and mimeType = 'application/vnd.google-apps.folder' and appProperties has { key='dayorderRole' and value='v6-root' } and 'me' in owners",fields:'nextPageToken,files(id,name,webViewLink,shared)',pageSize:100,spaces:'drive'};
 let folders=await all('drive','files',query,'files',session);
 if(folders.length>1)throw Error('找到多個日序專用資料夾，為避免選錯，停止設定。');
 if(!folders.length){
  if(!confirm('將在 '+email+' 的私人 Google Drive 建立「日序 Dayorder v6」專用資料夾。先建立私人資料夾，是否上傳本機資料會另外詢問。確定建立？')){show('drive','已授權，尚未建立資料夾');return}
  const f=await req('drive','files',{fields:'id,name,webViewLink,shared'},{name:'日序 Dayorder v6',mimeType:'application/vnd.google-apps.folder',appProperties:{dayorderRole:'v6-root'}},session);
  folders=await all('drive','files',query,'files',session);
  if(folders.length>1)throw Error('發現多個新資料夾，未選擇任何資料夾。');
  if(!folders.length)folders=[f];
 }
 const folder=folders[0];if(!folder?.id||folder.shared)throw Error('無法確認私人專用資料夾，或資料夾已共用；停止同步');
 show('drive','專用資料夾已就緒：'+folder.name+'（'+email+'）。正在準備雲端同步。');
 const link=ui.driveLink;link.href='https://drive.google.com/drive/folders/'+encodeURIComponent(folder.id);link.hidden=false;
 await window.DayorderCloud.connect({folderId:folder.id,account:email,token:session.token,active:()=>sessions.drive===session&&active('drive'),status:s=>show('drive',s)});
}
function authorize(k){
 if(busy||!window.google?.accounts?.oauth2)return;
 const id=++attempt;busy=true;buttons();show(k,'請在 Google 視窗選擇主要帳號');
 const finish=()=>{if(id===attempt){busy=false;buttons()}};
 try{const client=google.accounts.oauth2.initTokenClient({client_id:CLIENT_ID,scope:scopes[k],include_granted_scopes:false,error_callback:e=>{if(id===attempt){show(k,'未完成授權：'+(e.type||'請重試'));finish()}},callback:async r=>{
  if(id!==attempt)return;
  if(r.error||!r.access_token||!google.accounts.oauth2.hasGrantedAllScopes(r,scopes[k])){show(k,'未取得所需權限：'+(r.error||'請勾選必要權限'));finish();return}
  const session={token:r.access_token,expires:Date.now()+Math.max(0,Number(r.expires_in||3600)-30)*1000};sessions[k]=session;
  try{
   if(k==='calendar'){clearCalendar();const list=await calendarList();if(id!==attempt)return;show(k,'已連接 '+(list.find(c=>c.primary)?.id||'Google 帳號')+' · '+list.length+' 個行事曆');refresh(false)}
   else{ui.driveLink.hidden=true;await prepareDrive(session)}
  }catch(e){if(id===attempt){show(k,'連線失敗：'+e.message);delete sessions[k];if(k==='calendar')clearCalendar()}}finally{finish()}
 }});client.requestAccessToken({prompt:'select_account'})}catch(e){show(k,'無法開啟 Google 授權：'+e.message);finish()}
}
function disconnect(){window.DayorderCloud.disconnect();++attempt;busy=false;delete sessions.calendar;delete sessions.drive;clearCalendar();ui.driveLink.hidden=true;show('calendar','本次連線已中斷');show('drive','尚未連線');buttons()}
function install(note,callback){
 refresh=callback;
 const details=document.createElement('details');details.id='googleConnectionPanel';details.style.cssText='display:block;text-align:center;margin:4px auto';
 const summary=document.createElement('summary');summary.textContent='Google 連線';summary.style.cssText='cursor:pointer;color:#486b58;font-weight:600';details.append(summary);
 const panel=document.createElement('div');panel.style.cssText='display:flex;flex-wrap:wrap;justify-content:center;align-items:center;gap:6px;padding:8px 0';
 const make=(label,fn)=>{const b=document.createElement('button');b.type='button';b.textContent=label;b.style.fontSize='13px';b.onclick=fn;return b};
 const status=()=>{const s=document.createElement('span');s.setAttribute('role','status');s.style.overflowWrap='anywhere';return s};
 const calendarButton=make('連接 Google 行事曆',()=>authorize('calendar')),driveButton=make('啟用雲端同步',()=>authorize('drive')),calendarStatus=status(),driveStatus=status(),driveLink=document.createElement('a');driveLink.textContent='開啟專用資料夾';driveLink.target='_blank';driveLink.rel='noopener noreferrer';driveLink.hidden=true;
 const syncSummary=document.createElement('span');syncSummary.setAttribute('role','status');syncSummary.style.cssText='display:block;overflow-wrap:anywhere;font-size:12px;padding:4px';note.append(syncSummary);const syncNow=make('立即同步',()=>{if(document.activeElement?.dataset?.noteDate)document.activeElement.blur();if(!window.DayorderCloud.syncNow())authorize('drive')});note.append(syncNow);
 ui={calendarButton,driveButton,calendarStatus,driveStatus,driveLink,syncSummary};panel.append(calendarButton,calendarStatus,driveButton,driveStatus,driveLink,make('採用雲端版本（保留本機備份）',()=>window.DayorderCloud.useCloud()),make('下載同步前本機備份',()=>window.DayorderCloud.exportPrevious().catch(e=>alert(e.message))),make('中斷本次連線',disconnect));details.append(panel);note.append(details);buttons();
 show('calendar','正在載入 Google 登入元件…');show('drive','雲端未連線 · 目前僅本機儲存');
 const script=document.createElement('script');script.src='https://accounts.google.com/gsi/client';script.async=true;script.onload=()=>{buttons();show('calendar',window.google?.accounts?.oauth2?'尚未連線':'Google 登入元件無法初始化')};script.onerror=()=>show('calendar','無法載入 Google 登入元件，請重新開啟日序');document.head.append(script)
}
function openPanel(){const d=document.getElementById('googleConnectionPanel');if(d)d.open=true}
window.DayorderGoogle={calendarList,calendarWeek,install,active,openPanel};
})();
