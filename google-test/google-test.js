(()=>{
'use strict';
const CLIENT_ID='673233004732-sj69u7ddosrgvmtok4n7tdrc6psbgtt8.apps.googleusercontent.com';
const config={
 calendar:{scope:'https://www.googleapis.com/auth/calendar.readonly',base:'https://www.googleapis.com/calendar/v3/users/me/calendarList',field:'items',params:{maxResults:'250',fields:'nextPageToken,items(summary,summaryOverride,primary,accessRole)'}},
 drive:{scope:'https://www.googleapis.com/auth/drive.file',base:'https://www.googleapis.com/drive/v3/files',field:'files',params:{pageSize:'100',q:'trashed = false',fields:'nextPageToken,files(id)'}}
};
const $=id=>document.getElementById(id);
const keys=Object.keys(config);let busy=false,attempt=0,controller=null;
function buttons(){for(const k of keys)$(k).disabled=busy||!window.google?.accounts?.oauth2}
function say(k,s){$(k+'Status').textContent=s}
function clear(){++attempt;controller?.abort();controller=null;busy=false;for(const k of keys){say(k,'尚未授權');$(k+'Result').textContent=''}buttons()}
async function list(k,token,signal){const c=config[k],items=[];let page;
 do{const u=new URL(c.base);for(const [key,val] of Object.entries(c.params))u.searchParams.set(key,val);if(page)u.searchParams.set('pageToken',page);
 const r=await fetch(u,{headers:{Authorization:'Bearer '+token},cache:'no-store',credentials:'omit',redirect:'error',signal});
 if(!r.ok)throw Error('Google API HTTP '+r.status+(r.status===403?'，請確認 API 已啟用及帳號權限。':r.status===401?'，請重新授權。':''));
 const data=await r.json();if(!Array.isArray(data[c.field])&&data[c.field]!==undefined)throw Error('Google API 回傳格式不符');
 items.push(...(data[c.field]||[]));page=data.nextPageToken;
 }while(page);return items}
function authorize(k){
 if(busy||!window.google?.accounts?.oauth2)return;
 busy=true;const id=++attempt;buttons();say(k,'請在 Google 彈出視窗選擇帳號並授權');$(k+'Result').textContent='';
 const done=()=>{if(id===attempt){busy=false;controller=null;buttons()}};
 try{const client=google.accounts.oauth2.initTokenClient({client_id:CLIENT_ID,scope:config[k].scope,include_granted_scopes:false,error_callback:e=>{if(id===attempt){say(k,'未完成授權：'+(e.type||'請重試'));done()}},callback:async r=>{
 if(id!==attempt)return;
 if(r.error||!r.access_token||!google.accounts.oauth2.hasGrantedAllScopes(r,config[k].scope)){say(k,'未取得必要權限：'+(r.error||'請勾選授權項目'));done();return}
 try{controller=new AbortController();say(k,'授權成功，正在測試 API…');const rows=await list(k,r.access_token,controller.signal);if(id!==attempt)return;
 if(k==='calendar'){const allowed=rows.filter(c=>['owner','writer','reader'].includes(c.accessRole));say(k,'✓ Calendar API 連線成功');$(k+'Result').textContent='可讀取 '+allowed.length+' 個行事曆：\n'+allowed.map(c=>(c.summaryOverride||c.summary||'未命名')+(c.primary?'（主要）':'')).join('\n')}
 else{say(k,'✓ Drive API 連線成功');$(k+'Result').textContent='目前可存取 '+rows.length+' 份已授權給此應用程式的檔案。0 份也屬正常；尚未遷移舊版資料。'}
 }catch(e){if(id===attempt)say(k,'API 測試失敗：'+e.message)}finally{done()}
 }});client.requestAccessToken({prompt:'select_account'})}catch(e){say(k,'無法開啟授權：'+e.message);done()}
}
for(const k of keys)$(k).onclick=()=>authorize(k);$('disconnect').onclick=clear;
const script=document.createElement('script');script.src='https://accounts.google.com/gsi/client';script.async=true;script.onload=()=>{$('gis').textContent=window.google?.accounts?.oauth2?'Google 授權元件已就緒':'授權元件初始化失敗';buttons()};script.onerror=()=>$('gis').textContent='無法載入 Google 授權元件，請確認網路或瀏覽器設定。';document.head.append(script)
})();
