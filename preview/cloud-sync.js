(()=>{
'use strict';
const ROLE='dayorder-v6-snapshot',ROOT='ROOT',MAX=80*1024*1024,KEEP=30;
let io=null,conn=null,working=false,mergeRequested=false,mergeAttention=false,incrementalActive=false,stopped=false,lastChange='',lastCheck='',pending=false,initialPending=false,retention='',confirmedRevision=null,ackRevision=null,gateTimer=null,gateEpoch=0,cycleStartedAt=0,retryAfter=0,missingBase=null;
function clearGate(){clearTimeout(gateTimer);gateTimer=null;io?.gate?.(false)}
function startGate(){if(!io?.safe()||!conn?.active()||stopped||mergeRequested)return;const epoch=++gateEpoch;io.gate?.(true);clearTimeout(gateTimer);gateTimer=setTimeout(()=>{if(epoch===gateEpoch)clearGate()},8000)}
function syncState(){const revision=io?.visibleRevision?.(),local=io?.localState?.()||{};return {confirmed:!!conn?.active()&&!stopped&&!mergeRequested&&confirmedRevision!==null&&revision===confirmedRevision&&!local.dirty&&!local.saving&&!local.conflict,pending:!!local.dirty||!!local.saving||!!local.conflict||(Number.isInteger(revision)&&revision>0&&(ackRevision===null||revision!==ackRevision)),checking:gateTimer!==null,operationAge:cycleStartedAt?Date.now()-cycleStartedAt:0}}
function markEdited(){confirmedRevision=null;window.DayorderGoogle?.refreshBadge?.()}
function resume(){confirmedRevision=null;startGate();window.DayorderGoogle?.refreshBadge?.();Promise.resolve(io?.flush?.()).catch(()=>{}).finally(()=>cycle())}
const status=s=>{conn?.status(s);};
const stamp=()=>new Date().toLocaleTimeString('zh-TW',{hour12:false});
function healthy(label,revision){if(Number.isInteger(revision)){ackRevision=revision;confirmedRevision=revision}lastCheck=stamp();status(label+' · 檢查 '+lastCheck+(lastChange?' · 最近傳輸 '+lastChange:'')+(retention?' · '+retention:''))}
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
 const media={};for(const key of refs(local.state)){const data=await io.read('media:'+key);if(!(await verifyMedia(key,data)))throw Error('本機附件缺失或驗證失敗');media[key]=data}
 return {format:'dayorder-v6-snapshot-1',parent,state:local.state,media,created:new Date().toISOString()}
}
async function validate(data,parent){
 if(data?.format!=='dayorder-v6-snapshot-1'||data.parent!==parent||!validState(data.state)||!data.media||typeof data.media!=='object'||Array.isArray(data.media))throw Error('雲端版本格式不符');
 for(const key of refs(data.state)){const d=data.media[key];if(!(await verifyMedia(key,d)))throw Error('雲端附件缺失或驗證失敗')}
 return data
}
function check(c){if(conn!==c||!c.active())throw Error('雲端授權已過期或中斷，請重新連線')}
async function fetchDrive(c,url,options={}){
 check(c);const u=new URL(url);if(u.protocol!=='https:'||!['www.googleapis.com','content.googleapis.com','drive.google.com'].includes(u.hostname))throw Error('不安全的 Google API 網址');
 const reading=!options.method||options.method==='GET';
 const controller=reading?new AbortController():null;
 const timer=controller?setTimeout(()=>controller.abort(),u.searchParams.get('alt')==='media'?90000:30000):null;
 try{
  const r=await fetch(u,{...options,...(controller?{signal:controller.signal}:{}),headers:{...options.headers,Authorization:'Bearer '+c.token},cache:'no-store',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer'});check(c);
  if(!r.ok)throw Error('Drive HTTP '+r.status+(r.status===401?'：請重新授權':r.status===403?'：請確認權限及儲存空間':''));
  // Include response body in read deadline. Never abort/reissue an ambiguous mutation.
  if(reading){const data=await r.json();check(c);return {headers:r.headers,json:async()=>data}}
  return r
 }catch(e){if(controller?.signal.aborted)throw Error('Google Drive 讀取逾時；本機資料保留，稍後可重試');throw e}
 finally{if(timer!==null)clearTimeout(timer)}
}
async function list(c){
 const rows=[];let page;do{const u=new URL('https://www.googleapis.com/drive/v3/files');const q="'"+c.folderId+"' in parents and trashed = false and appProperties has { key='dayorderRole' and value='"+ROLE+"' }";for(const [k,v] of Object.entries({q,fields:'nextPageToken,files(id,name,createdTime,appProperties,size,shared,parents,ownedByMe,mimeType)',pageSize:'1000',spaces:'drive'}))u.searchParams.set(k,v);if(page)u.searchParams.set('pageToken',page);
 const data=await (await fetchDrive(c,u)).json();rows.push(...(data.files||[]));page=data.nextPageToken}while(page);
 if(!rows.length){incrementalActive=false;retention='備份 0/30 份';return {head:null,rows,chain:[],cutoff:null}}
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
 retainedCount(chain);listed.clear();for(const f of rows)listed.set(cacheKey(c,f.id),f);
 incrementalActive=isV2(heads[0]);retention='備份 '+Math.min(rows.length,KEEP)+'/'+KEEP+' 份'+(incrementalActive?' · 增量同步':'');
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
 catch(e){if(/HTTP 404/.test(e.message))throw Error('找不到此裝置的舊同步基準，可能已超出保留範圍；請使用合併本機與雲端');throw e}
}
async function prune(c,cloud,l,m){
 if(cloud.chain.length<=retainedCount(cloud.chain)||m.head!==cloud.head?.id||m.localRevision!==l.revision||!io.safe())return;
 try{
  await download(c,cloud.head,new Set(),true);
  if(isV2(cloud.chain[Math.min(KEEP,cloud.chain.length)-1]))await download(c,cloud.chain[Math.min(KEEP,cloud.chain.length)-1],new Set(),true);
  for(let step=0;step<3;step++){
   check(c);if(!io.safe()||(await local()).revision!==l.revision)return;
   const current=await list(c);
   if(current.head?.id!==m.head||current.chain.length<=retainedCount(current.chain))return;
   const oldest=current.chain.at(-1),next=current.chain.at(-2);
   if(!ownedSnapshot(c,oldest)||!ownedSnapshot(c,next)||next.appProperties.parent!==oldest.id)throw Error('無法確認備份所有權');
   if(next.appProperties.prunedParent!==oldest.id){
    const marked=await patchFile(c,next.id,{appProperties:{prunedParent:oldest.id}});
    if(marked.id!==next.id||marked.appProperties?.prunedParent!==oldest.id||marked.appProperties?.parent!==oldest.id||marked.appProperties?.dayorderRole!==ROLE)throw Error('未確認保留邊界');
   }
   const verified=await list(c);
   if(verified.head?.id!==m.head||verified.chain.length<=retainedCount(verified.chain)||verified.chain.at(-1)?.id!==oldest.id||verified.chain.at(-2)?.appProperties?.prunedParent!==oldest.id||!ownedSnapshot(c,verified.chain.at(-1))||!io.safe()||(await local()).revision!==l.revision)return;
   const removed=await patchFile(c,oldest.id,{trashed:true,appProperties:{retiredBy:'retention-v1'}});
   if(removed.id!==oldest.id||removed.trashed!==true)throw Error('未確認垃圾桶狀態');
   const after=await list(c);
   if(after.rows.some(f=>f.id===oldest.id)){retention+='（等待 Drive 確認）';return}
   if(after.head?.id!==m.head||after.chain.length<=retainedCount(after.chain))return;
  }
 }catch(e){
  if(/分歧|版本鏈|清單異常|格式不符|附件缺失/.test(e.message))throw e;
  retention+='（整理暫候：'+e.message+'）';
 }
}

// V2: immutable deltas with bounded checkpoint chains. Old clients reject V2 rather than overwrite it.
const DELTA_MODE='delta2',CHECKPOINT='dayorder-v6-checkpoint-2',DELTA='dayorder-v6-delta-2',MAX_DEPTH=7;
const isV2=f=>f?.appProperties?.syncFormat===DELTA_MODE;
const depthOf=f=>{const p=f?.appProperties;if(!isV2(f)||!/^[0-7]$/.test(p.depth||'')||p.kind!==(p.depth==='0'?'checkpoint':'delta'))throw Error('增量版本格式不符');return Number(p.depth)};
const sortedValue=x=>Array.isArray(x)?x.map(sortedValue):object(x)?Object.fromEntries(Object.keys(x).sort().map(k=>[k,sortedValue(x[k])])):x;
const stateHash=s=>digest(JSON.stringify(sortedValue(s)));
function diffState(base,next){
 const ops=[];
 for(const field of new Set([...Object.keys(base),...Object.keys(next)])){
  const a=base[field],b=next[field];if(equalValue(a,b))continue;
  if(!Object.hasOwn(next,field)){ops.push({field,kind:'remove'});continue}
  if(Object.hasOwn(collections,field)&&Array.isArray(a)&&Array.isArray(b)){
   let am,bm;try{am=indexMerge(field,a);bm=indexMerge(field,b)}catch(e){/* legacy records: exact replacement */}
   if(am&&bm){
    const remove=[...am.keys()].filter(k=>!bm.has(k)),upsert=[...bm].filter(([k,x])=>!equalValue(am.get(k),x)),order=[...bm.keys()];
    const natural=[...am.keys()].filter(k=>bm.has(k)).concat([...bm.keys()].filter(k=>!am.has(k)));
    ops.push({field,kind:'list',remove,upsert,...(equalValue(natural,order)?{}:{order})});continue
   }
  }
  if(maps.has(field)&&object(a)&&object(b)){
   ops.push({field,kind:'map',remove:Object.keys(a).filter(k=>!Object.hasOwn(b,k)),upsert:Object.entries(b).filter(([k,x])=>!Object.hasOwn(a,k)||!equalValue(a[k],x))});continue
  }
  ops.push({field,kind:'set',value:b})
 }return ops
}
function applyDelta(base,ops){
 if(!Array.isArray(ops))throw Error('增量格式不符');
 const fields=new Map(Object.entries(base)),seen=new Set();
 for(const op of ops){
  if(!object(op)||typeof op.field!=='string'||seen.has(op.field))throw Error('增量欄位格式不符');
  const f=op.field;seen.add(f);
  if(op.kind==='remove'){if(!fields.has(f))throw Error('增量刪除基準不符');fields.delete(f);continue}
  if(op.kind==='set'){if(!Object.hasOwn(op,'value'))throw Error('增量內容缺失');fields.set(f,op.value);continue}
  let m;
  if(op.kind==='list'&&Object.hasOwn(collections,f))m=indexMerge(f,fields.get(f));
  else if(op.kind==='map'&&maps.has(f)&&object(fields.get(f)))m=new Map(Object.entries(fields.get(f)));
  else throw Error('增量類型格式不符');
  if(!Array.isArray(op.remove)||!Array.isArray(op.upsert))throw Error('增量操作格式不符');
  const used=new Set();
  for(const k of op.remove){if(typeof k!=='string'||used.has(k)||!m.has(k))throw Error('增量刪除基準不符');used.add(k);m.delete(k)}
  for(const row of op.upsert){if(!Array.isArray(row)||row.length!==2||typeof row[0]!=='string'||used.has(row[0]))throw Error('增量識別碼格式不符');const [k,x]=row;used.add(k);if(op.kind==='list'&&!indexMerge(f,[x]).has(k))throw Error('增量識別碼不符');m.set(k,x)}
  if(op.kind==='map')fields.set(f,Object.fromEntries(m));
  else{const order=op.order??[...m.keys()];if(!Array.isArray(order)||order.length!==m.size||new Set(order).size!==m.size||order.some(k=>!m.has(k)))throw Error('增量排序格式不符');fields.set(f,order.map(k=>m.get(k)))}
 }
 const next=Object.fromEntries(fields);if(!validState(next))throw Error('增量重建格式不符');return next
}
function retainedCount(chain){
 // Validate all visible chains before retiring any dependency.
 const visible=Math.min(KEEP,chain.length);let retained=visible;
 for(let j=0;j<visible;j++){
  if(!isV2(chain[j]))continue;
  let f=chain[j],depth=depthOf(f),index=j;
  while(depth>0){
   const parent=chain[++index];
   if(!parent||parent.id!==f.appProperties.parent||!isV2(parent)||depthOf(parent)!==depth-1)throw Error('增量備份版本鏈不完整');
   f=parent;depth--
  }
  retained=Math.max(retained,index+1)
 }
 return retained
}
const snapshots=new Map(),listed=new Map(),verifiedMedia=new Map();
const cacheKey=(c,id)=>JSON.stringify([c.account,c.folderId,id]);
function remember(c,id,data){
 const key=cacheKey(c,id);snapshots.delete(key);snapshots.set(key,{...data,state:structuredClone(data.state),media:{...data.media}});
 while(snapshots.size>2)snapshots.delete(snapshots.keys().next().value)
}
function cloneSnapshot(x){return {...x,state:structuredClone(x.state),media:{...x.media}}}
async function verifyMedia(key,data){
 if(typeof data!=='string'||!/^data:(image|video)\/[a-z0-9.+-]+;base64,/i.test(data))return false;
 if(verifiedMedia.get(key)===data)return true;
 if(await digest(data)!==key)return false;
 verifiedMedia.set(key,data);let chars=[...verifiedMedia.values()].reduce((n,s)=>n+s.length,0);while(verifiedMedia.size>64||chars>32*1024*1024){const k=verifiedMedia.keys().next().value;chars-=verifiedMedia.get(k).length;verifiedMedia.delete(k)}return true
}
async function saveBase(c,id,data){
 remember(c,id,data);
 try{await io.write('cloud-sync-base-v2',{account:c.account,folderId:c.folderId,id,parent:data.parent,state:data.state,created:data.created,hash:await stateHash(data.state)})}catch(e){/* optional cache only */}
}
async function cached(c,file){
 const hit=snapshots.get(cacheKey(c,file.id));if(hit&&hit.parent===file.appProperties.parent)return cloneSnapshot(hit);
 try{
  const b=await io.read('cloud-sync-base-v2');
  if(b?.id===file.id&&b.account===c.account&&b.folderId===c.folderId&&b.parent===file.appProperties.parent&&await stateHash(b.state)===b.hash){
   const data=await content({state:b.state},b.parent);data.created=b.created;
   remember(c,file.id,data);return cloneSnapshot(data)
  }
 }catch(e){/* fetch authoritative version if cache unavailable */}
 return null
}
async function parentFile(c,id){
 const row=listed.get(cacheKey(c,id));if(row&&ownedSnapshot(c,row))return row;
 const u=new URL('https://www.googleapis.com/drive/v3/files/'+encodeURIComponent(id));u.searchParams.set('fields','id,createdTime,appProperties,size,shared,parents,ownedByMe,mimeType,trashed');
 const f=await (await fetchDrive(c,u)).json();
 if(!ownedSnapshot(c,f)||(f.trashed&&f.appProperties.retiredBy!=='retention-v1'))throw Error('增量備份版本鏈不完整或無法確認所有權');return f
}
async function decodeSnapshot(c,file,raw,seen,force=false){
 const parent=file.appProperties.parent;
 if(!isV2(file))return validate(raw,parent);
 const depth=depthOf(file);
 if(raw?.parent!==parent||raw.depth!==depth||typeof raw.stateHash!=='string'||!object(raw.media))throw Error('增量版本格式不符');
 let state,media;
 if(depth===0){
  if(raw.format!==CHECKPOINT)throw Error('完整快照格式不符');state=raw.state;media=raw.media
 }else{
  if(raw.format!==DELTA||parent===ROOT||seen.has(parent))throw Error('增量版本鏈不完整');
  const f=await parentFile(c,parent);
  if(!isV2(f)||depthOf(f)!==depth-1)throw Error('增量基準版本格式不符');
  const base=await download(c,f,seen,force);state=applyDelta(base.state,raw.ops);media={};
  const all={...base.media,...raw.media};for(const key of refs(state))media[key]=all[key]
 }
 if(await stateHash(state)!==raw.stateHash)throw Error('增量重建資料驗證失敗');
 return validate({format:'dayorder-v6-snapshot-1',parent,state,media,created:raw.created},parent)
}
async function encodeVersion(c,parent,data,head,enable){
 if(!enable&&!isV2(head))return {payload:data,props:{}};
 const hash=await stateHash(data.state),checkpoint={...data,format:CHECKPOINT,depth:0,stateHash:hash};
 if(!enable&&isV2(head)&&depthOf(head)<MAX_DEPTH){
  const old=await download(c,head),ops=diffState(old.state,data.state);
  const reconstructed=applyDelta(old.state,ops);if(!equalValue(reconstructed,data.state))throw Error('增量重建驗證失敗，未上傳');
  const prior=new Set(refs(old.state)),media=Object.fromEntries(Object.entries(data.media).filter(([key])=>!prior.has(key)));
  const depth=depthOf(head)+1,payload={format:DELTA,parent,depth,created:data.created,stateHash:hash,ops,media};
  // Large edits are safer and cheaper to serve as a new complete checkpoint.
  if(JSON.stringify(payload).length<JSON.stringify(checkpoint).length*.85)return {payload,props:{syncFormat:DELTA_MODE,kind:'delta',depth:String(depth)}}
 }
 return {payload:checkpoint,props:{syncFormat:DELTA_MODE,kind:'checkpoint',depth:'0'}}
}
async function download(c,file,seen=new Set(),force=false){
 if(!ownedSnapshot(c,file))throw Error('無法確認私人備份所有權');
 if(seen.has(file.id)||seen.size>MAX_DEPTH)throw Error('增量版本鏈不完整');
 if(Number(file.size||0)>MAX)throw Error('雲端備份超過本版 80 MiB 上限，請保留原檔');
 if(isV2(file))depthOf(file);
 const hit=force?null:await cached(c,file);if(hit)return hit;
 const u=new URL('https://www.googleapis.com/drive/v3/files/'+encodeURIComponent(file.id));u.searchParams.set('alt','media');
 let raw;try{raw=await (await fetchDrive(c,u)).json()}catch(e){throw Error((isV2(file)?'增量版本':'完整快照')+'（'+(Number(file.size||0)/1048576).toFixed(1)+' MiB）讀取失敗：'+(e.message||String(e)))}
 const data=await decodeSnapshot(c,file,raw,new Set([...seen,file.id]),force);
 remember(c,file.id,data);return cloneSnapshot(data)
}
async function upload(c,parent,local,head=null,enable=false){
 const data=await content(local,parent),full=new Blob([JSON.stringify(data)],{type:'application/json'});
 if(full.size>MAX)throw Error('完整資料超過本版 80 MiB 上限；本機資料已保留，未上傳');
 const {payload,props}=await encodeVersion(c,parent,data,head,enable),blob=new Blob([JSON.stringify(payload)],{type:'application/json'});
 if(blob.size>MAX)throw Error('版本檔案超過 80 MiB 上限');
 const meta={name:'日序-'+(props.kind?props.kind==='delta'?'增量-':'完整-':'')+new Date().toISOString().replaceAll(':','-')+'.json',mimeType:'application/json',parents:[c.folderId],appProperties:{dayorderRole:ROLE,parent,...props}};
 const base='https://www.googleapis.com/upload/drive/v3/files';
 let response;
 if(blob.size<=5*1024*1024){const boundary='dayorder_'+crypto.randomUUID().replaceAll('-','');const body=new Blob(['--'+boundary+'\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n',JSON.stringify(meta),'\r\n--'+boundary+'\r\nContent-Type: application/json\r\n\r\n',blob,'\r\n--'+boundary+'--\r\n']);response=await fetchDrive(c,base+'?uploadType=multipart&fields=id',{method:'POST',headers:{'Content-Type':'multipart/related; boundary='+boundary},body})}
 else{const init=await fetchDrive(c,base+'?uploadType=resumable&fields=id',{method:'POST',headers:{'Content-Type':'application/json; charset=UTF-8','X-Upload-Content-Type':'application/json','X-Upload-Content-Length':String(blob.size)},body:JSON.stringify(meta)});const location=init.headers.get('Location');if(!location)throw Error('無法取得大型備份上傳位置');response=await fetchDrive(c,location,{method:'PUT',headers:{'Content-Type':'application/json','Content-Range':'bytes 0-'+(blob.size-1)+'/'+blob.size},body:blob})}
 const result=await response.json();if(!result.id)throw Error('未取得雲端版本編號');await saveBase(c,result.id,data);return result.id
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
 await saveBase(c,head.id,data);await io.refresh();if(io.visibleRevision()!==l.revision+1){status('雲端資料已下載至本機，等待編輯結束後更新畫面');return}lastChange=stamp();healthy('已下載其他裝置更新',l.revision+1)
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
 // Auto-merge only when a common ancestor is available, or snapshots are identical.
 let stage='讀取手機及其他裝置的最新雲端版本';
 const step=label=>{stage=label;status('合併：'+label+'…')};
 try{
 step(stage);
 const remote=await download(c,cloud.head);
 step('確認共同的舊同步基準');
 const base=equalValue(l.state,remote.state)?remote:await mergeBase(c,cloud,m);
 if(!base)return {manual:'找不到共同同步版本'};
 step('比對雙方新增、修改及刪除');
 const plan=buildMerge(base.state,l.state,remote.state);
 if(plan.conflicts.length)return {manual:'有 '+plan.conflicts.length+' 個欄位需要選擇'};
 try{verifyMerged(plan.state)}catch(e){return {manual:e.message}}
 if(!io.safe())return {retry:true};
 step('驗證本機及雲端附件');
 const localData=await content(l,ROOT),allMedia={...remote.media,...localData.media},media={};
 for(const key of refs(plan.state)){if(typeof allMedia[key]!=='string')throw Error('合併結果附件缺失');media[key]=allMedia[key]}
 const next={...remote,state:plan.state,media};
 await validate(next,cloud.head.appProperties.parent);
 if(new Blob([JSON.stringify(next)]).size>MAX)return {manual:'合併資料超過 80 MiB 上限'};
 step('再次確認雲端版本未變動');
 const verified=await list(c);check(c);
 const fresh=await local(),mark=await meta();
 if(verified.head?.id!==cloud.head.id||!io.safe()||fresh.revision!==l.revision||io.visibleRevision()!==l.revision||!equalValue(mark,m))return {retry:true};
 const changed=!equalValue(next.state,remote.state);
 step('安全合併並保留原本的本機備份');
 const ok=await io.adopt(l.revision,next,marker(c,cloud.head.id,changed?l.revision:l.revision+1),true);
 if(!ok)return {retry:true};
 await saveBase(c,cloud.head.id,remote);await io.refresh();lastChange=stamp();
 if(changed){status('已自動合併本機與雲端 · 正在同步新版本');pending=true}
 else healthy('雲端同步已開啟',l.revision+1);
 return {merged:true}
 }catch(e){throw Error('合併／'+stage+'：'+(e.message||String(e)))}
}

async function cycle(initial=false){
 const c=conn;if(!c||stopped||mergeRequested){clearGate();return}if(initial){initialPending=true;retryAfter=0}if(Date.now()<retryAfter){clearGate();return}if(working){pending=true;return}if(!c.active()){clearGate();status('Google 授權已過期，請重新連線；本機資料仍保留');return}
 if(!io.safe()){clearGate();status('暫候同步：'+io.reason()+'，完成後自動重試');return}
 working=true;cycleStartedAt=Date.now();
 try{
  const m=await meta(),l=await local();ackRevision=m?.localRevision??null;if(io.visibleRevision()!==l.revision){await io.refresh();if(io.visibleRevision()!==l.revision){status('本機已收到資料，等待畫面更新');return}}if(m&&!matching(m,c))throw Error('此裝置已綁定另一個日序雲端資料夾；請使用原帳號');
  if(confirmedRevision===null)status('正在讀取 Google Drive 版本清單…');
  const cloud=await list(c),head=cloud.head;
  check(c);if(!io.safe()){status('暫候同步：'+io.reason()+'，完成後自動重試');return}
  if(!m){
   if(!initialPending){status('尚未建立同步基準，請按立即同步並確認使用哪份資料');return;}
   initialPending=false;
   if(head){
    if(l.state&&!equalValue(l.state,(await download(c,head)).state)){stopped=true;mergeAttention=true;status('本機與雲端皆有資料，請使用「合併本機與雲端」；未取代本機資料');return}
    await pull(c,head,l,!!l.state);return
   }
   if(!l.state){status('雲端目前沒有資料。請先匯入 Apps Script 舊版備份，再按啟用雲端同步。');return}
   if(!confirm('雲端尚無日序資料。將以此裝置目前的資料（含附件）建立第一個雲端版本；若尚未匯入 Apps Script 備份，請取消並先匯入。是否繼續？')){status('尚未啟用同步：等待舊版備份匯入');return}
   if(!io.safe())return;
   status('正在建立第一份雲端資料…');const id=await upload(c,ROOT,l);check(c);await io.write('cloud-sync-meta',marker(c,id,l.revision));lastChange=stamp();healthy('第一份雲端資料已建立',l.revision);return
  }
  initialPending=false;
  if(!head){status('同步暫候：Drive 尚未顯示既有備份；本機資料保留，請確認原帳號及資料夾');retryAfter=Date.now()+15000;return}
  if(!cloud.rows.some(r=>r.id===m.head)&&!(await retiredBase(c,m,cloud))){
   const key=JSON.stringify([c.folderId,m.head,head.id]);if(missingBase?.key!==key)missingBase={key,since:Date.now()};
   if(Date.now()-missingBase.since>=20000){mergeAttention=true;stopped=true;status('同步暫停：雲端清單持續找不到此裝置的舊同步基準；請先匯出本機備份，再確認合併本機與雲端');return}
   status('暫候同步：Drive 尚未顯示此裝置的舊版本，未覆寫資料');return
  }
  missingBase=null;
  const changed=l.revision!==m.localRevision,remoteChanged=head.id!==m.head;
  if(changed&&remoteChanged){status('正在比較本機與雲端變更…');const result=await mergeIndependent(c,cloud,m,l);if(result.merged)return;if(result.retry){status('資料剛有更新，稍後自動重試');return}mergeAttention=true;throw Error('本機與另一裝置都有新變更：'+result.manual+'。請使用「合併本機與雲端」；原資料仍保留')}
  if(remoteChanged){status('正在下載並驗證其他裝置的更新…');await pull(c,head,l,false);return}
  if(changed){
   status('正在上傳新版本…');const id=await upload(c,head.id,l,head);check(c);await io.write('cloud-sync-meta',marker(c,id,l.revision));lastChange=stamp();healthy('已上傳至 Drive',l.revision);return
  }
  await prune(c,cloud,l,m);check(c);healthy('雲端同步已開啟',l.revision)
 }catch(e){if(conn===c){const msg=e.message||String(e);if(/逾時|Failed to fetch|NetworkError|Load failed/i.test(msg))retryAfter=Date.now()+15000;if(/找不到此裝置的舊同步基準/.test(msg))mergeAttention=true;if(/分歧|都有新變更|找不到此裝置|另一個日序|版本鏈|清單異常|格式不符|附件缺失/.test(msg))stopped=true;status('同步暫停：'+msg)}}finally{working=false;cycleStartedAt=0;clearGate();window.DayorderGoogle?.refreshBadge?.();if(pending){pending=false;setTimeout(()=>cycle(),500)}}
}
function install(adapter){io=adapter;meta().then(m=>{if(!conn){ackRevision=m?.localRevision??null;window.DayorderGoogle?.refreshBadge?.()}}).catch(()=>{});window.addEventListener('online',resume);window.addEventListener('focus',()=>{if(!document.hidden)resume()});document.addEventListener('visibilitychange',()=>{if(!document.hidden)resume()});setInterval(()=>{if(!document.hidden&&!working&&!mergeRequested)cycle()},3000)}
async function connect(c){if(working){c.status('目前正在同步，請稍後重試');return}conn=c;stopped=false;mergeAttention=false;incrementalActive=false;initialPending=true;lastChange='';lastCheck='';retention='';confirmedRevision=null;startGate();await cycle(true)}
function disconnect(){clearGate();confirmedRevision=null;retryAfter=0;missingBase=null;conn=null;stopped=false;mergeAttention=false;incrementalActive=false;initialPending=false;pending=false;snapshots.clear();listed.clear();verifiedMedia.clear()}
function connected(){return !!conn&&conn.active()}
function kick(){if(conn&&!stopped)queueMicrotask(()=>cycle())}
function syncNow(){if(!conn||!conn.active())return false;retryAfter=0;confirmedRevision=null;if(stopped){if(mergeAttention)useCloud();else status('同步已暫停以保護資料；請先匯出備份並確認衝突原因');return true}if(working){status(cycleStartedAt&&Date.now()-cycleStartedAt>45000?'同步作業耗時較長；請先保留本機備份，未開始第二次作業':'正在同步，完成後將再次檢查');pending=true;return true}status('正在檢查雲端資料…');cycle(true);return true}

// Explicit three-way merge; never infer deletions without a common ancestor.
const collections={blocks:'id',tasks:'id',categories:'id',series:'id',blockSeries:'id',hiddenGoogle:'key',googleSeriesColors:'seriesTime',blockSkips:'value',recovery:'id'};
const maps=new Set(['dailyNotes','googleColors','cloudCalendars','weeklyCalendars']);
const labels={blocks:'事件',tasks:'待辦',categories:'分類',series:'重複待辦',blockSeries:'固定安排',hiddenGoogle:'隱藏事件',googleSeriesColors:'系列顏色',blockSkips:'略過紀錄',recovery:'復原紀錄',dailyNotes:'每日筆記',googleColors:'Google 顏色',cloudCalendars:'行事曆顯示',weeklyCalendars:'每週行事曆顯示',title:'名稱',notes:'備註',media:'附件',time:'日期與時間',links:'連結',recurrence:'重複規則',source:'來源關聯',zone:'待辦位置',done:'完成狀態',category:'分類'};
const object=x=>!!x&&typeof x==='object'&&!Array.isArray(x);
function indexMerge(field,list){
 const result=new Map(),kind=collections[field];
 if(list===undefined)return result;
 if(!Array.isArray(list))throw Error('資料格式不符：'+field);
 for(const x of list){
  const k=kind==='value'?x:kind==='seriesTime'?x&&typeof x.seriesKey==='string'&&Number.isFinite(x.from)?JSON.stringify([x.seriesKey,x.from]):null:x?.[kind];
  if(typeof k!=='string'||!k||result.has(k))throw Error('資料識別碼重複或不完整：'+field);
  result.set(k,x)
 }return result
}
function buildMerge(base,l,r,choices=[]){
 if(!validState(l)||!validState(r)||(base&&!validState(base)))throw Error('合併資料格式不符');
 const known=!!base,conflicts=[],copy=x=>x===undefined?undefined:structuredClone(x);
 function pick(a,b,c,label){
  if(equalValue(b,c))return copy(b);
  if(known){if(equalValue(b,a))return copy(c);if(equalValue(c,a))return copy(b)}
  else{if(b===undefined)return copy(c);if(c===undefined)return copy(b)}
  const i=conflicts.length;conflicts.push({label,local:b,remote:c});return copy(choices[i]==='local'?b:c)
 }
 function mapMerge(a,b,c,label,deep=false){
  if(equalValue(b,c)||(known&&(equalValue(a,b)||equalValue(a,c))))return pick(a,b,c,label);
  if(!object(b)||!object(c)||(a!==undefined&&!object(a)))return pick(a,b,c,label);
  const entries=[];
  for(const k of new Set([...Object.keys(c),...Object.keys(b),...Object.keys(a||{})])){
   const path=label+' / '+k,v=deep?mapMerge(a?.[k],b[k],c[k],path):pick(a?.[k],b[k],c[k],path);
   if(v!==undefined)entries.push([k,v])
  }return Object.fromEntries(entries)
 }
 function record(field,a,b,c,label){
  if(equalValue(b,c)||(known&&(equalValue(a,b)||equalValue(a,c)))||!known||!object(a)||!object(b)||!object(c)||!['blocks','tasks'].includes(field))return pick(a,b,c,label);
  const groups=field==='blocks'?{time:['date','start','endDate','end','allDay','recordTimeZone','clockTimeZone'],links:['link','links'],recurrence:['blockSeriesId','occurrenceWeek','seriesTouched'],source:['sourceGoogleKey','sourceGoogleWeek','taskId']}:{zone:['zone','recordTimeZone'],recurrence:['seriesId','occurrenceWeek','skipped','touched']};
  const used=new Set(Object.values(groups).flat()),entries=[],extract=(x,ks)=>Object.fromEntries(ks.filter(k=>Object.hasOwn(x,k)).map(k=>[k,x[k]]));
  for(const [g,ks] of Object.entries(groups))entries.push(...Object.entries(pick(extract(a,ks),extract(b,ks),extract(c,ks),label+' / '+labels[g])));
  for(const k of new Set([...Object.keys(c),...Object.keys(b),...Object.keys(a)])){
   if(used.has(k))continue;const v=pick(a[k],b[k],c[k],label+' / '+(labels[k]||k));if(v!==undefined)entries.push([k,v])
  }return Object.fromEntries(entries)
 }
 const entries=[];
 for(const field of new Set([...Object.keys(r),...Object.keys(l),...Object.keys(base||{})])){
  const a=base?.[field],b=l[field],c=r[field],label=labels[field]||field;let v;
  if(Object.hasOwn(collections,field)){
   const am=indexMerge(field,a),bm=indexMerge(field,b),cm=indexMerge(field,c);v=[];
   const order=known&&equalValue(a,c)?[...bm.keys(),...cm.keys(),...am.keys()]:[...cm.keys(),...bm.keys(),...am.keys()];
   for(const k of new Set(order)){
    const row=bm.get(k)||cm.get(k)||am.get(k),name=row?.title||row?.name||row?.label||row?.date||row?.zone||String(k).slice(0,100);
    const item=record(field,am.get(k),bm.get(k),cm.get(k),label+'：'+name);
    if(item!==undefined)v.push(item)
   }
   if(field==='recovery')v=v.sort((x,y)=>String(y.at||'').localeCompare(String(x.at||''))).slice(0,30)
  }else if(maps.has(field))v=mapMerge(a,b,c,label,field==='weeklyCalendars');
  else if(field==='lastBlockCategory')v=copy(b===undefined?c:b);
  else v=pick(a,b,c,label);
  if(v!==undefined)entries.push([field,v])
 }return {state:Object.fromEntries(entries),conflicts}
}
function verifyMerged(s){
 if(!validState(s))throw Error('合併結果格式不符');
 for(const field of Object.keys(collections))indexMerge(field,s[field]);
 const cats=indexMerge('categories',s.categories),tasks=indexMerge('tasks',s.tasks),series=indexMerge('series',s.series),rules=indexMerge('blockSeries',s.blockSeries);
 const fail=x=>{throw Error(x+'，未合併；兩邊資料仍保留。請先整理相關項目再試')};
 const date=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x+'T00:00:00Z'))&&new Date(x+'T00:00:00Z').toISOString().slice(0,10)===x;
 for(const field of ['blocks','tasks','series','blockSeries'])for(const x of s[field]||[])if(typeof x.title!=='string'||!cats.has(x.category))fail('名稱格式或分類關聯不完整');
 const occurrences=new Set(),sources=new Set();
 for(const t of s.tasks)if(t.seriesId){const k=JSON.stringify(['task',t.seriesId,t.occurrenceWeek]);if(!series.has(t.seriesId)||!date(t.occurrenceWeek)||occurrences.has(k))fail('重複待辦關聯異常');occurrences.add(k)}
 for(const b of s.blocks){
  if(!date(b.date)||!Number.isInteger(b.start)||!Number.isInteger(b.end)||b.start<0||b.start>=1440||b.end<0||b.end>1440||(b.endDate!=null&&(!date(b.endDate)||b.endDate<b.date))||((!b.endDate||b.endDate===b.date)&&b.start>=b.end))fail('事件時間不完整');
  if(b.taskId&&!tasks.has(b.taskId))fail('事件連結的待辦已不存在');
  if(b.blockSeriesId){const k=JSON.stringify(['block',b.blockSeriesId,b.occurrenceWeek]);if(!rules.has(b.blockSeriesId)||!date(b.occurrenceWeek)||occurrences.has(k))fail('固定安排關聯異常');occurrences.add(k)}
  if(b.sourceGoogleKey){const k=JSON.stringify([b.sourceGoogleKey,b.sourceGoogleWeek||b.date]);if(sources.has(k))fail('同一 Google 事件被重複記錄');sources.add(k)}
 }
 if(s.lastBlockCategory&&!cats.has(s.lastBlockCategory))s.lastBlockCategory=null
}
function reviewMerge(plan,known){
 return new Promise((resolve,reject)=>{
  const d=document.createElement('dialog');d.id='dayorderMergeReview';d.setAttribute('aria-label','合併本機與雲端');d.style.cssText='width:min(600px,calc(100vw - 20px));max-width:calc(100vw - 20px);max-height:85dvh;overflow:auto;padding:16px;box-sizing:border-box';
  const el=(tag,txt)=>{const n=document.createElement(tag);if(txt!==undefined)n.textContent=txt;return n};
  const choices=Array(plan.conflicts.length).fill(null),head=el('h3','合併本機與雲端'),list=el('div'),actions=el('div'),cancel=el('button','取消'),apply=el('button','確認合併');
  apply.className='primary';apply.disabled=choices.some(x=>!x);cancel.type=apply.type='button';actions.style.cssText='display:flex;gap:8px;justify-content:flex-end;position:sticky;bottom:0;background:white;padding:10px 0';
  const format=x=>x===undefined?'（已刪除／不存在）':typeof x==='string'?x||'（空白）':JSON.stringify(x,(k,v)=>k==='data'&&typeof v==='string'?'[原始附件保留]':v,2);
  for(const [i,c] of plan.conflicts.entries()){
   const group=el('fieldset');group.style.cssText='border:1px solid #dce5dd;border-radius:8px;margin:8px 0;padding:8px;min-width:0';group.append(el('legend',c.label));
   for(const [value,name,data] of [['local','保留本機',c.local],['remote','保留雲端',c.remote]]){
    const label=el('label'),radio=el('input'),pre=el('pre',format(data));radio.type='radio';radio.name='merge-'+i;radio.value=value;label.style.display='block';pre.style.cssText='white-space:pre-wrap;overflow-wrap:anywhere;max-height:150px;overflow:auto;font:12px/1.4 system-ui;background:#f5f7f5;padding:6px';
    radio.onchange=()=>{choices[i]=value;apply.disabled=choices.some(x=>!x)};label.append(radio,document.createTextNode(' '+name),pre);group.append(label)
   }list.append(group)
  }
  let done=false;const finish=v=>{if(done)return;done=true;if(d.open)d.close();d.remove();resolve(v)};
  cancel.onclick=()=>finish(null);apply.onclick=()=>{if(!choices.some(x=>!x))finish(choices.slice())};d.addEventListener('cancel',e=>{e.preventDefault();finish(null)});d.addEventListener('close',()=>finish(null));
  actions.append(cancel,apply);d.append(head,el('p',known?'依共同版本合併兩邊獨立的新增、編輯與刪除。':'找不到共同版本：保留不同識別碼的項目，不推測刪除。'),el('p',plan.conflicts.length?'請逐一選擇 '+plan.conflicts.length+' 個衝突項目。':'沒有需要手動選擇的衝突。'),list,el('p','合併前保留本機完整備份，雲端原版本不會改寫。'),actions);document.body.append(d);try{d.showModal()}catch(e){d.remove();reject(e)}
 })
}
async function mergeBase(c,cloud,m){
 if(!m?.head||!matching(m,c))return null;
 const f=cloud.chain.find(x=>x.id===m.head);
 if(f&&!ownedSnapshot(c,f))throw Error('無法確認共同備份所有權');
 // Three-way merging needs only the ancestor's state, not its historical attachment payload.
 // This record was saved only after a verified download or successful upload; bind it to
 // the current account, folder and precise sync marker, and verify its stored state hash.
 try{
  const saved=await io.read('cloud-sync-base-v2');
  if(saved?.id===m.head&&saved.account===c.account&&saved.folderId===c.folderId&&
    (!f||saved.parent===f.appProperties.parent)&&validState(saved.state)&&await stateHash(saved.state)===saved.hash){
   check(c);return {state:structuredClone(saved.state)};
  }
 }catch(e){check(c)}
 if(f)return download(c,f);
 if(!cloud.cutoff)return null;
 const u=new URL('https://www.googleapis.com/drive/v3/files/'+encodeURIComponent(m.head));u.searchParams.set('fields','id,trashed,appProperties,parents,shared,ownedByMe,mimeType,size');
 let old;try{old=await (await fetchDrive(c,u)).json()}catch(e){if(/HTTP 404/.test(e.message))return null;throw e}
 return ownedSnapshot(c,old)&&old.trashed===true&&old.appProperties.retiredBy==='retention-v1'&&old.appProperties.parent?download(c,old):null
}
async function useCloud(){
 const c=conn;if(!c||!c.active()){alert('請先連接原 Google Drive 帳號');return}
 if(mergeRequested){return}
 mergeRequested=true;let adopted=false,ownsWorking=false;
 try{
  // A stopped cloud sync is exactly when explicit merging is needed.
  // Pause further automatic cycles and let any in-flight request settle first.
  const deadline=Date.now()+10000;
  while(working){
   check(c);
   if(Date.now()>=deadline)throw Error('目前有其他雲端作業尚未完成，請結束該作業後再次按合併');
   await new Promise(resolve=>setTimeout(resolve,150));
  }
  check(c);working=true;ownsWorking=true;
  await io.prepareMerge();check(c);
  if(!io.safe())throw Error('本機尚未準備完成：'+io.reason());
  const m=await meta(),l=await local();if(m&&!matching(m,c))throw Error('此裝置綁定其他帳號或資料夾');
  if(io.visibleRevision()!==l.revision)throw Error('本機畫面尚未更新');
  const result=await list(c);if(!result.head||!ownedSnapshot(c,result.head))throw Error('沒有可確認的雲端版本');
  const remote=await download(c,result.head);check(c);
  if(!l.state){await pull(c,result.head,l,false);stopped=false;mergeAttention=false;initialPending=false;return}
  const localData=await content(l,ROOT),ancestor=m&&m.localRevision===l.revision?localData:await mergeBase(c,result,m);
  const plan=buildMerge(ancestor?.state||null,l.state,remote.state),choices=await reviewMerge(plan,!!ancestor);
  if(choices===null){status('已取消合併，本機與雲端資料未變更');return}
  check(c);const merged=buildMerge(ancestor?.state||null,l.state,remote.state,choices);verifyMerged(merged.state);
  const allMedia={...remote.media,...localData.media},media={};
  for(const key of refs(merged.state)){if(typeof allMedia[key]!=='string')throw Error('合併結果缺少附件');media[key]=allMedia[key]}
  const next={...remote,state:merged.state,media};await validate(next,result.head.appProperties.parent);
  if(new Blob([JSON.stringify(next)]).size>MAX)throw Error('合併資料超過 80 MiB 上限，未寫入');
  const checked=await list(c);check(c);const fresh=await local(),mark=await meta();
  if(!io.safe())throw Error('確認後本機尚未準備完成：'+io.reason()+'；未合併');
  if(checked.head?.id!==result.head.id||fresh.revision!==l.revision||io.visibleRevision()!==l.revision||!equalValue(mark,m))throw Error('確認期間資料已變更，請重新合併');
  const changed=!equalValue(merged.state,remote.state);
  const ok=await io.adopt(l.revision,next,marker(c,result.head.id,changed?l.revision:l.revision+1),true);if(!ok)throw Error('本機已變更，未寫入');
  adopted=true;stopped=false;mergeAttention=false;initialPending=false;await saveBase(c,result.head.id,remote);await io.refresh();lastChange=stamp();
  if(changed)status('已合併本機與雲端，備份已保留；等待上傳新版本');else healthy('雲端同步已開啟',l.revision+1)
 }catch(e){if(conn===c){status((adopted?'合併已儲存本機：':'未合併：')+e.message);if(!adopted)alert(e.message)}}
 finally{if(ownsWorking)working=false;mergeRequested=false;if(adopted&&conn===c&&!stopped)kick()}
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
  return cloud.chain.slice(0,KEEP).map((f,i)=>({id:f.id,created:f.createdTime||f.name||'',size:Number(f.size)||0,kind:isV2(f)?f.appProperties.kind:'legacy',current:i===0}))
 }finally{working=false}
}
async function withHistory(id,fn){
 const c=historyConnection();working=true;
 try{
  const m=await meta();if(m&&!matching(m,c))throw Error('此裝置已綁定其他帳號或資料夾');
  const cloud=await list(c),file=cloud.chain.slice(0,KEEP).find(f=>f.id===id);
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

async function enableIncremental(){
 const c=conn;if(!c?.active()){alert('請先連接 Google Drive');return}
 if(mergeRequested){return}
 mergeRequested=true;let locked=false;
 try{
  const deadline=Date.now()+10000;while(working){check(c);if(Date.now()>deadline)throw Error('同步作業尚未完成，請稍後重試');await new Promise(resolve=>setTimeout(resolve,150))}
  working=true;locked=true;check(c);await io.prepareMerge();check(c);
  const m=await meta(),l=await local(),cloud=await list(c);
  if(isV2(cloud.head)){alert('此雲端資料夾已啟用增量同步');return}
  if(stopped||!matching(m,c)||m.head!==cloud.head?.id||m.localRevision!==l.revision||io.visibleRevision()!==l.revision||!io.safe())throw Error('請先完成同步及處理衝突，再啟用增量同步');
  if(!confirm('請先確認所有會使用日序的手機、平板與電腦都已更新至 v6.1.0 或以上，並已儲存資料。啟用後舊版無法讀取新版本。將新增一份完整快照，不改寫原有備份。確定啟用？'))return;
  const original=await download(c,cloud.head);if(!equalValue(original.state,l.state))throw Error('本機與雲端內容不同，請先完成合併');
  const verify=await list(c),fresh=await local(),mark=await meta();check(c);
  if(verify.head?.id!==cloud.head.id||!equalValue(m,mark)||fresh.revision!==l.revision||io.visibleRevision()!==l.revision||!io.safe())throw Error('資料已變更，未啟用；請重新同步');
  status('正在建立增量同步的完整快照…');
  const id=await upload(c,cloud.head.id,l,cloud.head,true);check(c);
  await io.write('cloud-sync-meta',marker(c,id,l.revision));lastChange=stamp();incrementalActive=true;healthy('已啟用增量同步 · 已建立完整快照',l.revision);
 }catch(e){if(conn===c){status('未啟用增量同步：'+e.message);alert(e.message)}}
 finally{if(locked)working=false;mergeRequested=false;if(conn===c&&!stopped)kick()}
}

function mergeLocal(base,local,remote){if(!validState(base))return null;const plan=buildMerge(base,local,remote);if(plan.conflicts.length)return null;verifyMerged(plan.state);return plan.state}
window.DayorderCloud={syncState,markEdited,mergeLocal,enableIncremental,incrementalActive:()=>incrementalActive,install,connect,disconnect,kick,syncNow,needsMerge:()=>mergeAttention,exportPrevious,connected,useCloud,historyList,historyPreview,historyExport,historyRestore};
})();
