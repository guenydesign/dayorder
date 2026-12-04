(()=>{
'use strict';
// Isolated preview only: no Google credentials or network data storage.
const db = new Promise((resolve,reject)=>{const req=indexedDB.open('dayorder-v6-preview-only',1);req.onupgradeneeded=()=>req.result.createObjectStore('kv');req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error)});
async function read(key){const d=await db;return new Promise((ok,no)=>{const tx=d.transaction('kv','readonly');const req=tx.objectStore('kv').get(key);req.onsuccess=()=>ok(req.result);req.onerror=()=>no(req.error)})}
async function write(key,value){const d=await db;return new Promise((ok,no)=>{const tx=d.transaction('kv','readwrite');tx.objectStore('kv').put(value,key);tx.oncomplete=()=>ok(true);tx.onabort=()=>no(tx.error);tx.onerror=()=>no(tx.error)})}
async function save(expected,json){const state=JSON.parse(json);if(state.version!==1||!Array.isArray(state.tasks)||!Array.isArray(state.blocks)||!Array.isArray(state.categories))throw Error('Invalid state');const d=await db;return new Promise((ok,no)=>{const tx=d.transaction('kv','readwrite'),store=tx.objectStore('kv'),q=store.get('planner');let result;q.onsuccess=()=>{const old=q.result||{revision:0};if(old.revision!==expected){result={conflict:true,revision:old.revision};return}const next={revision:old.revision+1,state,updated:new Date().toISOString()};store.put(next,'planner');result={revision:next.revision,updated:next.updated}};tx.oncomplete=()=>ok(result);tx.onabort=()=>no(tx.error);tx.onerror=()=>no(tx.error)})}
const handlers={loadPlanner:async()=>await read('planner')||{revision:0,state:null},plannerRevision:async()=> (await read('planner'))?.revision||0,savePlanner:save,putMedia:(key,data)=>write('media:'+key,data),getMedia:async key=>{const data=await read('media:'+key);if(typeof data!=='string')throw Error('Preview attachment missing');return data},calendarList:async()=>[],calendarWeek:async()=>({events:[],errors:[]})};
function chain(success,failure){return new Proxy({}, {get(_,name){if(name==='withSuccessHandler')return fn=>chain(fn,failure);if(name==='withFailureHandler')return fn=>chain(success,fn);return (...args)=>Promise.resolve().then(()=>{if(!Object.hasOwn(handlers,name))throw Error('Unsupported preview operation');return handlers[name](...args)}).then(success,failure)}})}
window.google={script:{run:chain(()=>{},console.error)}};
(async()=>{try{
 const r=await fetch('./preview/assets.b64');if(!r.ok)throw Error('Interface download failed');
 const raw=(await r.text()).trim();const bytes=Uint8Array.from(atob(raw),c=>c.charCodeAt(0));
 const decompressed=await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
 const a=JSON.parse(decompressed);if(typeof a.css!=='string'||typeof a.body!=='string'||typeof a.js!=='string')throw Error('Invalid assets');
 const style=document.createElement('style');style.textContent=a.css;document.head.append(style);
 document.body.innerHTML=a.body.replaceAll('v5.8.7','v6.0 Preview').replaceAll('CLOUD','PREVIEW').replaceAll('日序 · 雲端版','日序 · 本機測試版').replaceAll('正在讀取私人雲端資料…','正在讀取本機測試資料…');
 const note=document.createElement('div');note.id='previewNotice';note.textContent='v6.0 Preview · 僅本機測試，未連線 Google · 請勿匯入正式資料';document.body.prepend(note);
 const code=a.js.replaceAll('v5.8.7','v6.0 Preview').replaceAll('正在讀取私人雲端資料與附件…','正在讀取本機測試資料…').replaceAll('正在儲存至 Drive…','正在儲存本機測試資料…').replaceAll('已儲存至 Drive','已儲存至本機').replaceAll('已載入雲端資料','已載入本機測試資料').replaceAll('新網站 · 可從備份匯入舊資料','本機測試版 · 未連線 Google').replaceAll('已載入其他裝置的更新','已載入本機其他分頁的更新').replaceAll('請確認 Apps Script 授權及設定','請確認瀏覽器允許本機儲存').replaceAll('未連線至 Drive','本機資料讀取失敗').replace('async function sync(){','async function sync(){info("測試版未連線 Google 行事曆");return;').replace('async function accounts(){','async function accounts(){modal("Google 行事曆",[el("div","notice","PWA 測試版尚未連線 Google。正式授權完成前無法讀取行事曆。")],[button("完成",close,"primary")]);return;');
 const script=document.createElement('script');script.textContent=code;let startupError=null;const onError=e=>{startupError=e.error||new Error(e.message)};window.addEventListener('error',onError);try{document.body.append(script)}finally{window.removeEventListener('error',onError)}if(startupError){const b=document.getElementById('bootMessage');if(b)b.textContent='啟動失敗：'+startupError.message;throw startupError;}
 if('serviceWorker' in navigator)navigator.serviceWorker.register('./sw.js').catch(console.warn);
 }catch(e){console.error(e);const msg=document.getElementById('loading')||document.createElement('p');msg.textContent='載入失敗：'+e.message;if(!msg.isConnected)document.body.prepend(msg)}})();

})();
