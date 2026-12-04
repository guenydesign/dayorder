(()=>{
'use strict';
const ROLE='dayorder-v6-snapshot',ROOT='ROOT',MAX=80*1024*1024,KEEP=30;
let io=null,conn=null,working=false,stopped=false,lastChange='',lastCheck='',pending=false,initialPending=false,retention='';
const status=s=>{conn?.status(s);};
const stamp=()=>new Date().toLocaleTimeString('zh-TW',{hour12:false});
function healthy(label){lastCheck=stamp();status(label+' · 檢查 '+lastCheck+(lastChange?' · 最近傳輸 '+lastChange:'')+(retention?' · '+retention:''))}
const validState=s=>s&&s.version===1&&Array.isArray(s.tasks)&&Array.isArray(s.blocks)&&Array.isArray(s.categories)&&s.categories.length>0;
function refs(state){
 const set=new Set(),stack=[state];
 while(stack.length){const o=stack.pop();if(!o||typeof o!=='object')continue;if(Array.isArray(o)){for(const v of o)stack.push(v);continue}
 if(typeof o.ref==='string'&&/^[a-f0-9]{64}$/.test(o.ref))set.add(o.ref);
 for(const v of Object.values(o))if(typeof v==='object'&&v!==null)stack.push(v);
 }return [...set].sort()
}
async function digest(s){return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s))),b=>b.toString(16).padStart(2,'0')).join('')}
async function content(local,parent){
 if(!validState(local.state))throw Error('本機資料尚未準備完成');
 const media={};for(const key of refs(local.state)){const data=await io.read('media:'+key);if(typeof data!=='string'||await digest(data)!==key)throw Error('本機附件缺失或驗證失敗');media[key]=data}
 return {format:'dayorder-v6-snapshot-1',parent,state:local.state,media,created:new Date().toISOString()}
}
async function validate(data,parent){
 if(data?.format!=='dayorder-v6-snapshot-1'||data.parent!==parent||!validState(data.state)||!data.media||typeof data.media!=='object'||Array.isArray(data.media))throw Error('雲端版本格式不符');
 for(const key of refs(data.state)){const d=data.media[key];if(typeof d!=='string'||!/^data:(image|video)\/[a-z0-9.+-]+;base64,/i.test(d)||await digest(d)!==key)throw Error('雲端附件缺失或驗證失敗')}
 return data
}
function check(c){if(conn!==c||!c.active())throw Error('雲端授權已過期或中斷，請重新連線')}
async function fetchDrive(c,url,options={}){
 check(c);const u=new URL(url);if(u.protocol!=='https:'||!['www.googleapis.com','content.googleapis.com','drive.google.com'].includes(u.hostname))throw Error('不安全的 Google API 網址');
 const r=await fetch(u,{...options,headers:{...options.headers,Authorization:'Bearer '+c.token},cache:'no-store',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer'});check(c);
 if(!r.ok)throw Error('Drive HTTP '+r.status+(r.status===401?'：請重新授權':r.status===403?'：請確認權限及儲存空間':''));
 return r
}
async function list(c){
 const rows=[];let page;do{const u=new URL('https://www.googleapis.com/drive/v3/files');const q="'"+c.folderId+"' in parents and trashed = false and appProperties has { key='dayorderRole' and value='"+ROLE+"' }";for(const [k,v] of Object.entries({q,fields:'nextPageToken,files(id,name,createdTime,appProperties,size,shared,parents,ownedByMe,mimeType)',pageSize:'1000',spaces:'drive'}))u.searchParams.set(k,v);if(page)u.searchParams.set('pageToken',page);
 const data=await (await fetchDrive(c,u)).json();rows.push(...(data.files||[]));page=data.nextPageToken}while(page);
 if(!rows.length){retention='備份 0/30 份';return {head:null,rows,chain:[],cutoff:null}}
 const ids=new Set(rows.map(r=>r.id)),parents=new Set();
 if(ids.size!==rows.length||rows.some(r=>r.shared||!r.appProperties?.parent||r.appProperties.parent===r.id))throw Error('雲端版本清單異常，已停止同步');
 const roots=[];
 for(const r of rows){
  const p=r.appProperties.parent;
  if(p===ROOT)roots.push(r);
  else if(!ids.has(p)){if(r.appProperties.prunedParent!==p)throw Error('雲端版本鏈不完整，已停止同步');roots.push(r)}
  parents.add(p)
 }
 const heads=rows.filter(r=>!parents.has(r.id));
 if(roots.length!==1||heads.length!==1)throw Error('偵測到版本分歧，所有資料均保留；請先匯出本機備份，不會覆寫');
 let n=heads[0],seen=new Set(),chain=[];const byId=new Map(rows.map(r=>[r.id,r]));
 while(n){if(seen.has(n.id))throw Error('版本鏈循環');seen.add(n.id);chain.push(n);n=byId.get(n.appProperties.parent)}
 if(seen.size!==rows.length)throw Error('版本鏈不完整，已停止同步');
 const root=chain[chain.length-1];
 retention='備份 '+rows.length+'/'+KEEP+' 份';
 return {head:heads[0],rows,chain,cutoff:root.appProperties.parent===ROOT?null:root.appProperties.parent}
}
function ownedSnapshot(c,f){
 return f?.ownedByMe===true&&f.shared===false&&f.mimeType==='application/json'&&f.parents?.includes(c.folderId)&&f.appProperties?.dayorderRole===ROLE
}
async function patchFile(c,id,body){
 const u=new URL('https://www.googleapis.com/drive/v3/files/'+encodeURIComponent(id));
 u.searchParams.set('fields','id,trashed,appProperties');
 return (await (await fetchDrive(c,u,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})).json())
}
async function retiredBase(c,m,cloud){
 if(!cloud.cutoff)return false;
 if(m.head===cloud.cutoff)return true;
 const u=new URL('https://www.googleapis.com/drive/v3/files/'+encodeURIComponent(m.head));
 u.searchParams.set('fields','id,trashed,appProperties,parents,shared,ownedByMe,mimeType');
 try{const f=await (await fetchDrive(c,u)).json();return ownedSnapshot(c,f)&&f.trashed===true&&f.appProperties.retiredBy==='retention-v1'}
 catch(e){if(/HTTP 404/.test(e.message))throw Error('找不到此裝置的舊同步基準，可能已超出保留範圍；請確認後採用雲端版本（保留本機備份）');throw e}
}
async function prune(c,cloud,l,m){
 if(cloud.chain.length<=KEEP||m.head!==cloud.head?.id||m.localRevision!==l.revision||!io.safe())return;
 try{
  await download(c,cloud.head);
  for(let step=0;step<3;step++){
   check(c);if(!io.safe()||(await local()).revision!==l.revision)return;
   const current=await list(c);
   if(current.head?.id!==m.head||current.chain.length<=KEEP)return;
   const oldest=current.chain.at(-1),next=current.chain.at(-2);
   if(!ownedSnapshot(c,oldest)||!ownedSnapshot(c,next)||next.appProperties.parent!==oldest.id)throw Error('無法確認備份所有權');
   if(next.appProperties.prunedParent!==oldest.id){
    const marked=await patchFile(c,next.id,{appProperties:{prunedParent:oldest.id}});
    if(marked.id!==next.id||marked.appProperties?.prunedParent!==oldest.id||marked.appProperties?.parent!==oldest.id||marked.appProperties?.dayorderRole!==ROLE)throw Error('未確認保留邊界');
   }
   const verified=await list(c);
   if(verified.head?.id!==m.head||verified.chain.length<=KEEP||verified.chain.at(-1)?.id!==oldest.id||verified.chain.at(-2)?.appProperties?.prunedParent!==oldest.id||!ownedSnapshot(c,verified.chain.at(-1))||!io.safe()||(await local()).revision!==l.revision)return;
   const removed=await patchFile(c,oldest.id,{trashed:true,appProperties:{retiredBy:'retention-v1'}});
   if(removed.id!==oldest.id||removed.trashed!==true)throw Error('未確認垃圾桶狀態');
   const after=await list(c);
   if(after.rows.some(f=>f.id===oldest.id)){retention+='（等待 Drive 確認）';return}
   if(after.head?.id!==m.head||after.chain.length<=KEEP)return;
  }
 }catch(e){
  if(/分歧|版本鏈|清單異常|格式不符|附件缺失/.test(e.message))throw e;
  retention+='（整理暫候：'+e.message+'）';
 }
}
async function download(c,file){
 if(Number(file.size||0)>MAX)throw Error('雲端備份超過本版 80 MiB 上限，請保留原檔');
 const u=new URL('https://www.googleapis.com/drive/v3/files/'+encodeURIComponent(file.id));u.searchParams.set('alt','media');
 return validate(await (await fetchDrive(c,u)).json(),file.appProperties.parent)
}
async function upload(c,parent,local){
 const data=await content(local,parent),blob=new Blob([JSON.stringify(data)],{type:'application/json'});
 if(blob.size>MAX)throw Error('完整資料超過本版 80 MiB 上限；本機資料已保留，未上傳');
 const meta={name:'日序-'+new Date().toISOString().replaceAll(':','-')+'.json',mimeType:'application/json',parents:[c.folderId],appProperties:{dayorderRole:ROLE,parent}};
 const base='https://www.googleapis.com/upload/drive/v3/files';
 let response;
 if(blob.size<=5*1024*1024){const boundary='dayorder_'+crypto.randomUUID().replaceAll('-','');const body=new Blob(['--'+boundary+'\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n',JSON.stringify(meta),'\r\n--'+boundary+'\r\nContent-Type: application/json\r\n\r\n',blob,'\r\n--'+boundary+'--\r\n']);response=await fetchDrive(c,base+'?uploadType=multipart&fields=id',{method:'POST',headers:{'Content-Type':'multipart/related; boundary='+boundary},body})}
 else{const init=await fetchDrive(c,base+'?uploadType=resumable&fields=id',{method:'POST',headers:{'Content-Type':'application/json; charset=UTF-8','X-Upload-Content-Type':'application/json','X-Upload-Content-Length':String(blob.size)},body:JSON.stringify(meta)});const location=init.headers.get('Location');if(!location)throw Error('無法取得大型備份上傳位置');response=await fetchDrive(c,location,{method:'PUT',headers:{'Content-Type':'application/json','Content-Range':'bytes 0-'+(blob.size-1)+'/'+blob.size},body:blob})}
 const result=await response.json();if(!result.id)throw Error('未取得雲端版本編號');return result.id
}
async function local(){return await io.read('planner')||{revision:0,state:null}}
async function meta(){return await io.read('cloud-sync-meta')}
function matching(m,c){return m?.folderId===c.folderId&&m?.account===c.account}
function marker(c,id,rev){return {folderId:c.folderId,account:c.account,head:id,localRevision:rev}}
async function pull(c,head,l,backup){
 if(!io.safe())throw Error('請先關閉編輯視窗並儲存本機變更，再重新連線');
 const data=await download(c,head);check(c);if(!io.safe())throw Error('正在編輯，已暫停下載');
 const ok=await io.adopt(l.revision,data,marker(c,head.id,l.revision+1),backup);
 if(!ok)throw Error('本機已有新的變更，未取代任何資料');
 await io.refresh();if(io.visibleRevision()!==l.revision+1){status('雲端資料已下載至本機，等待編輯結束後更新畫面');return}lastChange=stamp();healthy('已下載其他裝置更新')
}

function equalValue(a,b){
 if(a===b)return true;
 if(a===null||b===null||typeof a!=='object'||typeof b!=='object')return false;
 if(Array.isArray(a)!==Array.isArray(b))return false;
 const ak=Object.keys(a).sort(),bk=Object.keys(b).sort();
 return ak.length===bk.length&&ak.every((k,i)=>k===bk[i]&&equalValue(a[k],b[k]))
}
function additionPlan(base,local,remote){
 if(!validState(base)||!validState(local)||!validState(remote))return null;
 const ignore=new Set(['blocks','tasks','lastBlockCategory']);
 for(const k of new Set([...Object.keys(base),...Object.keys(local)]))if(!ignore.has(k)&&!equalValue(base[k],local[k]))return null;
 const additions={blocks:[],tasks:[]};
 for(const f of ['blocks','tasks']){
  const map=a=>{const m=new Map();for(const x of a){if(!x||typeof x.id!=='string'||!x.id||m.has(x.id))return null;m.set(x.id,x)}return m};
  const bm=map(base[f]),lm=map(local[f]),rm=map(remote[f]);if(!bm||!lm||!rm)return null;
  for(const [id,x] of bm)if(!lm.has(id)||!equalValue(x,lm.get(id)))return null;
  for(const [id,x] of lm){
   if(bm.has(id))continue;
   if(x.seriesId||x.blockSeriesId||x.occurrenceWeek||x.taskId||x.sourceGoogleKey||x.skipped)return null;
   if(!remote.categories.some(c=>c.id===x.category))return null;
   if(rm.has(id)){if(!equalValue(rm.get(id),x))return null;continue}
   additions[f].push(x)
  }
 }
 return additions
}
async function mergeIndependent(c,cloud,m,l){
 const baseFile=cloud.chain.find(f=>f.id===m.head);if(!baseFile)return false;
 const base=await download(c,baseFile),remote=await download(c,cloud.head);
 const additions=additionPlan(base.state,l.state,remote.state);if(!additions)return false;
 const count=additions.blocks.length+additions.tasks.length;
 const localData=await content(l,ROOT);
 const next={...remote,state:{...remote.state,blocks:[...remote.state.blocks,...additions.blocks],tasks:[...remote.state.tasks,...additions.tasks]},media:{...remote.media,...localData.media}};
 await validate(next,cloud.head.appProperties.parent);
 const verified=await list(c);check(c);
 const fresh=await local(),mark=await meta();
 if(verified.head?.id!==cloud.head.id||!io.safe()||fresh.revision!==l.revision||io.visibleRevision()!==l.revision||!matching(mark,c)||mark.head!==m.head||mark.localRevision!==m.localRevision)return false;
 const ok=await io.adopt(l.revision,next,marker(c,cloud.head.id,count?l.revision:l.revision+1),true);if(!ok)return false;
 await io.refresh();lastChange=stamp();
 if(count){status('已合併 '+count+' 個離線新增項目，等待上傳新版本');pending=true}
 else healthy('雲端同步已開啟');
 return true
}

async function cycle(initial=false){
 const c=conn;if(!c||stopped)return;if(initial)initialPending=true;if(working){pending=true;return}if(!c.active()){status('Google 授權已過期，請重新連線；本機資料仍保留');return}
 if(!io.safe()){status('暫候同步：'+io.reason()+'，完成後自動重試');return}
 working=true;
 try{
  const m=await meta(),l=await local();if(io.visibleRevision()!==l.revision){await io.refresh();if(io.visibleRevision()!==l.revision){status('本機已收到資料，等待畫面更新');return}}if(m&&!matching(m,c))throw Error('此裝置已綁定另一個日序雲端資料夾；請使用原帳號');
  const cloud=await list(c),head=cloud.head;
  check(c);if(!io.safe())return;
  if(!m){
   if(!initialPending){status('尚未建立同步基準，請按立即同步並確認使用哪份資料');return;}
   initialPending=false;
   if(head){
    if(l.state&&!confirm('已找到雲端日序資料。下載將取代目前此裝置的本機時間表，但會保留一份本機備份；請先確認你希望以雲端版本為主。是否繼續？')){status('尚未啟用同步：未選擇使用雲端資料');return}
    await pull(c,head,l,!!l.state);return
   }
   if(!l.state){status('雲端目前沒有資料。請先匯入 Apps Script 舊版備份，再按啟用雲端同步。');return}
   if(!confirm('雲端尚無日序資料。將以此裝置目前的資料（含附件）建立第一個雲端版本；若尚未匯入 Apps Script 備份，請取消並先匯入。是否繼續？')){status('尚未啟用同步：等待舊版備份匯入');return}
   if(!io.safe())return;
   status('正在建立第一份雲端資料…');const id=await upload(c,ROOT,l);check(c);await io.write('cloud-sync-meta',marker(c,id,l.revision));lastChange=stamp();healthy('第一份雲端資料已建立');return
  }
  initialPending=false;
  if(!head){status('暫候 Drive 顯示已上傳的版本；未覆寫資料，稍後自動重試');return}
  if(!cloud.rows.some(r=>r.id===m.head)&&!(await retiredBase(c,m,cloud))){status('暫候 Drive 顯示已上傳的版本；未覆寫資料，稍後自動重試');return}
  const changed=l.revision!==m.localRevision,remoteChanged=head.id!==m.head;
  if(changed&&remoteChanged){if(await mergeIndependent(c,cloud,m,l))return;throw Error('本機與另一裝置都有新變更，無法安全自動合併。請匯出本機備份，再選擇雲端版本並補匯所需項目；不會覆寫任何雲端版本')}
  if(remoteChanged){await pull(c,head,l,false);return}
  if(changed){
   status('正在上傳新版本…');const id=await upload(c,head.id,l);check(c);await io.write('cloud-sync-meta',marker(c,id,l.revision));lastChange=stamp();healthy('已上傳至 Drive');return
  }
  await prune(c,cloud,l,m);check(c);healthy('雲端同步已開啟')
 }catch(e){if(conn===c){const msg=e.message||String(e);if(/分歧|都有新變更|找不到此裝置|另一個日序|版本鏈|清單異常|格式不符|附件缺失/.test(msg))stopped=true;status('同步暫停：'+msg)}}finally{working=false;if(pending){pending=false;setTimeout(()=>cycle(),500)}}
}
function install(adapter){io=adapter;window.addEventListener('online',()=>cycle());window.addEventListener('focus',()=>cycle());document.addEventListener('visibilitychange',()=>{if(!document.hidden)cycle()});setInterval(()=>{if(!document.hidden)cycle()},5000)}
async function connect(c){if(working){c.status('目前正在同步，請稍後重試');return}conn=c;stopped=false;initialPending=true;lastChange='';lastCheck='';retention='';await cycle(true)}
function disconnect(){conn=null;stopped=false;initialPending=false;pending=false}
function connected(){return !!conn&&conn.active()}
function kick(){if(conn&&!stopped)queueMicrotask(()=>cycle())}
function syncNow(){if(!conn||!conn.active())return false;if(stopped){status('同步已暫停以保護資料；請先匯出備份並確認衝突原因');return true}if(working){status('正在同步，完成後將再次檢查');pending=true;return true}status('正在檢查雲端資料…');cycle(true);return true}
async function useCloud(){
 const c=conn;if(!c||!c.active()){alert('請先啟用雲端同步並選擇原本帳號');return}
 if(working||!io.safe()){alert('請先關閉編輯視窗，等待本機儲存及同步完成，再試一次');return}
 working=true;
 try{
  const m=await meta(),l=await local();if(m&&!matching(m,c))throw Error('此裝置綁定其他帳號或資料夾');
  if(io.visibleRevision()!==l.revision)throw Error('本機畫面尚未更新，請先等待更新完成');
  const result=await list(c);if(!result.head)throw Error('雲端目前沒有可採用的資料');
  const latest=await download(c,result.head);check(c);
  const count=x=>(x?.blocks?.length||0)+' 個時間安排、'+(x?.tasks?.length||0)+' 個待辦';
  if(!confirm('採用目前 Drive 的雲端版本？\n本機：'+count(l.state)+'\n雲端：'+count(latest.state)+'\n\n本機完整資料將先保留在此裝置的備份中，然後替換目前畫面。不會修改或刪除任何雲端檔案。請確認雲端是你要的版本。'))return;
  if(l.state)await content(l,ROOT);
  const verify=await list(c);check(c);if(verify.head?.id!==result.head.id)throw Error('雲端在確認期間又有變更，請重新確認');
  if(!io.safe()||io.visibleRevision()!==l.revision)throw Error('本機正在編輯，未取代資料');
  const ok=await io.adopt(l.revision,latest,marker(c,result.head.id,l.revision+1),!!l.state);if(!ok)throw Error('本機已有新變更，未取代資料');
  stopped=false;initialPending=false;await io.refresh();lastChange=stamp();healthy(io.visibleRevision()===l.revision+1?'已採用雲端版本，本機備份已保留':'已下載雲端版本，等待畫面更新');
 }catch(e){if(conn===c)status('未採用雲端：'+e.message)}finally{working=false}
}

function historyConnection(){
 const c=conn;
 if(!c||!c.active())throw Error('請先連接原本的 Google Drive 帳號');
 if(working)throw Error('正在同步，請稍後再試');
 return c
}
async function historyList(){
 const c=historyConnection();working=true;
 try{
  const m=await meta();if(m&&!matching(m,c))throw Error('此裝置已綁定其他帳號或資料夾');
  const cloud=await list(c);check(c);
  return cloud.chain.map((f,i)=>({id:f.id,created:f.createdTime||f.name||'',size:Number(f.size)||0,current:i===0}))
 }finally{working=false}
}
async function withHistory(id,fn){
 const c=historyConnection();working=true;
 try{
  const m=await meta();if(m&&!matching(m,c))throw Error('此裝置已綁定其他帳號或資料夾');
  const cloud=await list(c),file=cloud.chain.find(f=>f.id===id);
  if(!file||!ownedSnapshot(c,file))throw Error('找不到私人備份，可能已超出保留範圍；請重新整理版本紀錄');
  const data=await download(c,file);check(c);
  return await fn(c,cloud,file,data,m)
 }finally{working=false}
}
function summarizeHistory(data){
 const s=data.state;
 return {blocks:s.blocks.length,tasks:s.tasks.length,media:refs(s).length,created:data.created||'',samples:s.blocks.slice(0,5).map(b=>String(b.title||b.name||'未命名安排').slice(0,100))}
}
async function historyPreview(id){return withHistory(id,(_c,_cloud,_file,data)=>summarizeHistory(data))}
function portableBackup(data,name){
 const stack=[data.state];while(stack.length){const o=stack.pop();if(!o||typeof o!=='object')continue;if(Array.isArray(o)){stack.push(...o);continue}if(o.ref&&data.media[o.ref])o.data=data.media[o.ref];for(const v of Object.values(o))if(v&&typeof v==='object')stack.push(v)}
 const u=URL.createObjectURL(new Blob([JSON.stringify(data.state)],{type:'application/json'}));const a=document.createElement('a');a.href=u;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(u),1000)
}
async function historyExport(id){return withHistory(id,(_c,_cloud,_file,data)=>portableBackup(data,'日序-歷史備份-'+String(data.created||new Date().toISOString()).replace(/[^0-9TZ-]/g,'-')+'.json'))}
async function historyRestore(id){
 let restored=false;
 await withHistory(id,async(c,cloud,file,data,m)=>{
  if(!io.safe())throw Error('請先關閉行程編輯並完成本機儲存');
  const l=await local();
  if(!m||!matching(m,c)||m.head!==cloud.head?.id||m.localRevision!==l.revision||io.visibleRevision()!==l.revision||stopped)throw Error('請先完成目前版本同步並處理衝突，再還原歷史版本；不會覆蓋未同步的資料');
  if(file.id===cloud.head.id)throw Error('選擇的已是最新雲端版本');
  await content(l,ROOT);
  const info=summarizeHistory(data),current=summarizeHistory({state:l.state,media:{}});
  const date=new Date(data.created||file.createdTime||'');
  if(!confirm(['確定還原整份日序資料？', '選擇版本：'+(Number.isFinite(date.getTime())?date.toLocaleString('zh-TW'):file.name||'歷史版本'), '目前：'+current.blocks+' 個行程、'+current.tasks+' 個待辦', '還原：'+info.blocks+' 個行程、'+info.tasks+' 個待辦、'+info.media+' 個附件', '', '這會取代目前所有日序資料（不修改 Google Calendar 原始事件）。目前版本仍在 Drive，且會先保存本機備份。還原結果將作為新版本同步。'].join('\n')))return;
  const verify=await list(c);check(c);
  if(verify.head?.id!==cloud.head.id||!verify.chain.some(f=>f.id===file.id))throw Error('確認期間雲端版本已變動，請重新選擇');
  const now=await local(),mark=await meta();
  if(!io.safe()||now.revision!==l.revision||io.visibleRevision()!==l.revision||!matching(mark,c)||mark.head!==m.head||mark.localRevision!==m.localRevision)throw Error('確認期間本機版本已變動，未還原任何資料');
  // Adopt the selected data and backup the prior local state atomically.
  // Retain the current head and its old revision as the sync baseline.
  // The restored state is a local change, so cycle uploads a new child, never rewrites a historical file.
  const ok=await io.adopt(l.revision,data,marker(c,cloud.head.id,l.revision),true);
  if(!ok)throw Error('本機已有新變更，未還原資料');
  restored=true;stopped=false;initialPending=false;
  await io.refresh();status('已還原歷史版本，本機備份已保留；等待上傳新版本');
 });
 if(restored&&conn?.active())kick();
 return restored
}

async function exportPrevious(){
 const b=await io.read('cloud-sync-backup');if(!b?.state){alert('沒有啟用同步前的本機備份');return}
 const data=await content(b,ROOT);const stack=[data.state];while(stack.length){const o=stack.pop();if(!o||typeof o!=='object')continue;if(Array.isArray(o)){stack.push(...o);continue}if(o.ref&&data.media[o.ref])o.data=data.media[o.ref];for(const v of Object.values(o))if(v&&typeof v==='object')stack.push(v)}
 const u=URL.createObjectURL(new Blob([JSON.stringify(data.state)],{type:'application/json'}));const a=document.createElement('a');a.href=u;a.download='日序-同步前本機備份.json';a.click();setTimeout(()=>URL.revokeObjectURL(u),1000)
}
window.DayorderCloud={install,connect,disconnect,kick,syncNow,exportPrevious,connected,useCloud,historyList,historyPreview,historyExport,historyRestore};
})();
