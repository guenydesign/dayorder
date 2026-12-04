(()=>{
'use strict';
// Preserve the existing local database and cloud snapshot format.
const db = new Promise((resolve,reject)=>{const req=indexedDB.open('dayorder-v6-preview-only',1);req.onupgradeneeded=()=>req.result.createObjectStore('kv');req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error)});
async function read(key){const d=await db;return new Promise((ok,no)=>{const tx=d.transaction('kv','readonly');const req=tx.objectStore('kv').get(key);req.onsuccess=()=>ok(req.result);req.onerror=()=>no(req.error)})}
async function write(key,value){const d=await db;return new Promise((ok,no)=>{const tx=d.transaction('kv','readwrite');tx.objectStore('kv').put(value,key);tx.oncomplete=()=>ok(true);tx.onabort=()=>no(tx.error);tx.onerror=()=>no(tx.error)})}
async function save(expected,json){const state=JSON.parse(json);if(state.version!==1||!Array.isArray(state.tasks)||!Array.isArray(state.blocks)||!Array.isArray(state.categories))throw Error('Invalid state');const d=await db;return new Promise((ok,no)=>{const tx=d.transaction('kv','readwrite'),store=tx.objectStore('kv'),q=store.get('planner');let result;q.onsuccess=()=>{const old=q.result||{revision:0};if(old.revision!==expected){result={conflict:true,revision:old.revision};return}const next={revision:old.revision+1,state,updated:new Date().toISOString()};store.put(next,'planner');result={revision:next.revision,updated:next.updated}};tx.oncomplete=()=>ok(result);tx.onabort=()=>no(tx.error);tx.onerror=()=>no(tx.error)})}
async function adoptCloud(expected,data,marker,backup){
 const d=await db;return new Promise((ok,no)=>{const tx=d.transaction('kv','readwrite'),store=tx.objectStore('kv'),q=store.get('planner');let adopted=false;q.onsuccess=()=>{const old=q.result||{revision:0,state:null};if(old.revision!==expected||window.dayorderCanReload?.()!==true)return;if(backup&&old.state){store.put(old,'cloud-sync-backup');store.put(old,'cloud-sync-backup:'+Date.now()+':'+old.revision)}for(const [key,value] of Object.entries(data.media))if(/^[a-f0-9]{64}$/.test(key)&&typeof value==='string')store.put(value,'media:'+key);store.put({revision:expected+1,state:data.state,updated:new Date().toISOString()},'planner');store.put(marker,'cloud-sync-meta');adopted=true};tx.oncomplete=()=>ok(adopted);tx.onabort=()=>no(tx.error);tx.onerror=()=>no(tx.error)})
}
const handlers={loadPlanner:async()=>await read('planner')||{revision:0,state:null},plannerRevision:async()=> (await read('planner'))?.revision||0,savePlanner:async(expected,json)=>{const r=await save(expected,json);if(!r.conflict)setTimeout(()=>window.DayorderCloud?.kick(),1100);return r},putMedia:(key,data)=>write('media:'+key,data),getMedia:async key=>{const data=await read('media:'+key);if(typeof data!=='string')throw Error('Attachment missing');return data},calendarList:()=>window.DayorderGoogle.calendarList(),calendarWeek:(w,ids)=>window.DayorderGoogle.calendarWeek(w,ids)};
function chain(success,failure){return new Proxy({}, {get(_,name){if(name==='withSuccessHandler')return fn=>chain(fn,failure);if(name==='withFailureHandler')return fn=>chain(success,fn);return (...args)=>Promise.resolve().then(()=>{if(!Object.hasOwn(handlers,name))throw Error('Unsupported operation');return handlers[name](...args)}).then(success,failure)}})}
window.google={script:{run:chain(()=>{},console.error)}};

const BUILD='6.0.16';
function addUpdateUI(note){
 const menu=document.getElementById('settingsMenu');
 const check=document.createElement('button');check.type='button';check.textContent='Check for Updates';menu?.insertBefore(check,menu.querySelector('.build-label'));
 const status=document.createElement('span');status.setAttribute('role','status');status.style.marginLeft='8px';note.append(status);
 const apply=document.createElement('button');apply.type='button';apply.textContent='更新新版';apply.hidden=true;apply.style.marginLeft='8px';note.append(apply);
 let checking=false,newVersion=null;
 async function checkUpdate(manual=false){
  if(checking)return;checking=true;
  try{
   const response=await fetch('./version.json',{cache:'no-store'});
   if(!response.ok)throw Error('版本查詢失敗');
   const data=await response.json();if(!/^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/.test(data.version))throw Error('版本格式錯誤');
   newVersion=data.version!==BUILD?data.version:null;
   apply.hidden=!newVersion;check.textContent=newVersion?'更新至 '+newVersion:'Check for Updates';
   status.textContent=newVersion?'已有新版 '+newVersion:manual?'已是最新版本':'';
   if(manual||newVersion){const registration=await navigator.serviceWorker?.getRegistration();registration?.update().catch(()=>{});}
  }catch(e){if(manual)status.textContent='目前無法檢查更新，可稍後重試';}
  finally{checking=false}
 }
 check.onclick=()=>{window.DayorderGoogle?.openPanel();checkUpdate(true)};
 apply.onclick=()=>{
  if(!newVersion)return;
  if(window.dayorderCanReload?.()!==true){status.textContent='請先關閉編輯視窗，並確認資料已儲存，再更新。';return}
  const url=new URL(location.href);url.searchParams.set('v',newVersion);location.replace(url.href)
 };
 window.addEventListener('online',()=>checkUpdate());
 document.addEventListener('visibilitychange',()=>{if(!document.hidden)checkUpdate()});
 window.addEventListener('focus',()=>checkUpdate());
 setInterval(()=>{if(!document.hidden)checkUpdate()},300000);
 checkUpdate();
}

function patchDailyNotes(source){const changes=[["function dailyNote(d){","function fitDailyNote(area){if(!area.isConnected)return;area.style.height='auto';const border=area.offsetHeight-area.clientHeight;area.style.height=Math.max(28,Math.ceil(area.scrollHeight+border))+'px';}function resizeDailyNotes(){document.querySelectorAll('.daily-note textarea').forEach(fitDailyNote);scheduleWeekHeader()}window.addEventListener('resize',resizeDailyNotes,{passive:true});\nfunction dailyNote(d){"],["area.oninput=()=>{if(area.value)state.dailyNotes[d]=area.value;else delete state.dailyNotes[d];persist()};wrap.append(area);return wrap","area.wrap='soft';area.oninput=()=>{fitDailyNote(area);scheduleWeekHeader();if(area.value)state.dailyNotes[d]=area.value;else delete state.dailyNotes[d];persist()};area.addEventListener('focus',()=>requestAnimationFrame(()=>{fitDailyNote(area);scheduleWeekHeader()}));area.addEventListener('blur',()=>requestAnimationFrame(()=>{fitDailyNote(area);scheduleWeekHeader()}));wrap.append(area);return wrap"],["sc.scrollLeft=old;updateMultiUI();scheduleWeekHeader();","sc.scrollLeft=old;updateMultiUI();resizeDailyNotes();"]];for(const [before,after] of changes){if(source.split(before).length!==2)throw Error('Daily note patch mismatch');source=source.replace(before,after)}return source;}
function patchArrangementFocus(source){
 const changes=[["function quickGridBlock(seed){","function focusNewArrangement(input){if(document.activeElement===input&&(matchMedia('(pointer:coarse)').matches||matchMedia('(max-width:780px)').matches))input.blur();input.focus({preventScroll:true});}\nfunction quickGridBlock(seed){"],["if(!matchMedia('(pointer:coarse)').matches)name.focus();","focusNewArrangement(name);"],["if(!matchMedia('(pointer:coarse)').matches&&!matchMedia('(max-width:780px)').matches)title.focus({preventScroll:true});else if(document.activeElement===title)title.blur();","if(!b&&!sourceGoogle)focusNewArrangement(title);else if(!matchMedia('(pointer:coarse)').matches&&!matchMedia('(max-width:780px)').matches)title.focus({preventScroll:true});else if(document.activeElement===title)title.blur();"]];
 for(const [before,after] of changes){if(source.split(before).length!==2)throw Error('Arrangement focus patch mismatch');source=source.replace(before,after)}
 const start=source.indexOf('function quickGridBlock(seed){'),end=source.indexOf("\nwindow.addEventListener('pointermove',gridPointerMove",start);
 if(start<0||end<0)throw Error('Quick arrangement editor not found');
 let quick=source.slice(start,end);
 const multiline=[["const name=inp('text','','要做什麼？'),category=","const name=el('textarea','event-title-input'),category="],["name.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();save();}};","name.rows=1;name.placeholder='要做什麼？';name.oninput=()=>fitTextArea(name);"],[";focusNewArrangement(name);",";$('modal').classList.add('event-editor');fitTextArea(name);focusNewArrangement(name);"]];
 for(const [before,after] of multiline){if(quick.split(before).length!==2)throw Error('Quick arrangement multiline patch mismatch');quick=quick.replace(before,after)}
 return source.slice(0,start)+quick+source.slice(end);
}

(async()=>{try{
 const r=await fetch('./preview/assets.b64?v=6.0.16',{cache:'no-store'});if(!r.ok)throw Error('Interface download failed');
 const raw=(await r.text()).trim();const bytes=Uint8Array.from(atob(raw),c=>c.charCodeAt(0));
 const decompressed=await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
 const a=JSON.parse(decompressed);if(typeof a.css!=='string'||typeof a.body!=='string'||typeof a.js!=='string')throw Error('Invalid assets');
 const style=document.createElement('style');style.textContent=a.css+"\n/* Compact, expanding daily notes. Keep the same note font size while editing. */\n.daily-note textarea{font-size:11px!important;line-height:1.45;min-height:28px;height:28px;padding:4px 5px;resize:none;overflow:hidden;white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;display:block;width:100%;box-sizing:border-box}\n@media (pointer:coarse){.daily-note textarea,.daily-note textarea:focus{font-size:11px!important}}\n";style.textContent+="\n#mobileSyncToggle[data-cloud-state='synced']{color:#486b58}#mobileSyncToggle[data-cloud-state='offline']{color:#8c9690}#mobileSyncToggle[data-cloud-state='working']{color:#728575}#mobileSyncToggle[data-cloud-state='issue']{color:#a73a38}#mobileSyncToggle[data-cloud-state='issue']:before{content:'⚠'}\n#syncDetails #googleConnectionPanel{padding:4px 8px;border-top:1px solid #e1e7e1}#syncDetails>span[role='status']{font-size:12px}\n";style.textContent+="\n/* Use a monochrome SVG instead of platform emoji. */\n.topbar #mobileSyncToggle::before,.topbar #mobileSyncToggle.has-error::before,#mobileSyncToggle[data-cloud-state='issue']::before{content:none!important;display:none!important}\n#mobileSyncToggle[data-cloud-state] svg{display:block;width:21px;height:21px;stroke:currentColor;flex-shrink:0}\n#mobileSyncToggle[data-cloud-state='synced']{color:#39754c!important}#mobileSyncToggle[data-cloud-state='offline']{color:#9aa39c!important}#mobileSyncToggle[data-cloud-state='working']{color:#ad7b2e!important}#mobileSyncToggle[data-cloud-state='issue']{color:#b13c38!important}\n";document.head.append(style);
 document.body.innerHTML=a.body.replaceAll('v5.8.7','v6.0.16').replaceAll('日序 · 雲端版','日序 · Dayorder').replaceAll('正在讀取私人雲端資料…','正在讀取本機資料…');
 const note=document.getElementById('syncDetails');if(!note)throw Error('Sync controls missing');addUpdateUI(note);
 const code=patchDailyNotes(patchArrangementFocus(a.js)).replace("if(forceOpen||error)setSyncDetails(true);}","if(forceOpen||error)setSyncDetails(true);window.DayorderGoogle?.refreshBadge?.();}").replace("if(!document.hidden){pullCloud();sync()}","if(!document.hidden){if(!window.DayorderCloud.connected())pullCloud();sync()}").replace("if(!document.hidden){pullCloud()}","if(!document.hidden&&!window.DayorderCloud.connected()){pullCloud()}").replaceAll('v5.8.7','v6.0.16').replaceAll('正在讀取私人雲端資料與附件…','正在讀取本機資料…').replaceAll('正在儲存至 Drive…','正在儲存本機資料…').replaceAll('已儲存至 Drive','已儲存至本機').replaceAll('已載入雲端資料','已載入本機資料').replaceAll('新網站 · 可從備份匯入舊資料','尚未連接 Google').replaceAll('已載入其他裝置的更新','已載入本機其他分頁的更新').replaceAll('請確認 Apps Script 授權及設定','請確認瀏覽器允許本機儲存').replaceAll('未連線至 Drive','本機資料讀取失敗').replace('async function sync(){','async function sync(){if(!window.DayorderGoogle.active("calendar")){return;}').replace('async function accounts(){','async function accounts(){if(!window.DayorderGoogle.active("calendar")){window.DayorderGoogle.openPanel();return;}');
 const script=document.createElement('script');script.textContent=code+"\n;window.dayorderPullLocal=()=>pullCloud();window.dayorderVisibleRevision=()=>revision;window.dayorderSyncReason=()=>!ready?'正在啟動':conflict?'本機版本衝突，請先備份':dirty||saving?'正在儲存本機變更':loading?'正在更新畫面':gridGesture?'正在拖曳':document.getElementById('modal')?.open||document.getElementById('mediaViewer')?.open?'請先關閉編輯視窗':document.activeElement?.dataset?.noteDate?'正在編輯每日筆記':'等待本機資料';window.dayorderGoogleRefresh=(clear)=>{if(clear){calendarListCache=[];remote=[];loadedWeek=null;if(ready)render();}else if(ready)sync();};window.dayorderCanReload=()=>ready&&!dirty&&!saving&&!loading&&!conflict&&!gridGesture&&!document.getElementById('modal')?.open&&!document.getElementById('mediaViewer')?.open&&!document.activeElement?.dataset?.noteDate;";let startupError=null;const onError=e=>{startupError=e.error||new Error(e.message)};window.addEventListener('error',onError);try{document.body.append(script)}finally{window.removeEventListener('error',onError)}if(startupError){const b=document.getElementById('bootMessage');if(b)b.textContent='啟動失敗：'+startupError.message;throw startupError;}
 window.DayorderCloud.install({read,write,adopt:adoptCloud,safe:()=>window.dayorderCanReload?.()===true,reason:()=>window.dayorderSyncReason?.()||'等待本機資料',visibleRevision:()=>window.dayorderVisibleRevision?.(),refresh:()=>window.dayorderPullLocal?.()});
 window.DayorderGoogle.install(note,clear=>window.dayorderGoogleRefresh?.(clear));
 if('serviceWorker' in navigator)navigator.serviceWorker.register('./sw.js',{updateViaCache:'none'}).then(r=>r.update()).catch(console.warn);
 }catch(e){console.error(e);const msg=document.getElementById('loading')||document.createElement('p');msg.textContent='載入失敗：'+e.message;if(!msg.isConnected)document.body.prepend(msg)}})();

})();
