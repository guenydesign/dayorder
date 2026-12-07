const CACHE='dayorder-pwa-preview-6.2.21-mobile-icon-v3-float-half-float-lower13';
const STATIC=['./','./index.html','./privacy.html','./terms.html','./about.html','./guide.html','./demo.html','./preview/tutorial.js','./preview/tutorial-cloud.js','./preview/boot.js?v=6.2.21','./preview/assets.b64?v=6.2.21','./preview/google-bridge.js?v=6.2.21','./preview/cloud-sync.js?v=6.2.21','./manifest.webmanifest','./dayorder-mobile-v3-180.png','./dayorder-mobile-v3-192.png','./dayorder-mobile-v3-512.png','./apple-touch-icon.png','./dayorder-mobile-v2-180.png','./dayorder-mobile-v2-192.png','./dayorder-mobile-v2-512.png','./manifest-mac.webmanifest','./dayorder-mac-180.png','./dayorder-mac-192.png','./dayorder-mac-512.png','./dayorder-flat-180.png','./dayorder-flat-192.png','./dayorder-flat-512.png'];
const root=new URL('./',self.registration.scope);
const index=new URL('./index.html',root).href;
const assets=new Set(STATIC.map(p=>new URL(p,root).href));
self.addEventListener('install',event=>event.waitUntil((async()=>{const cache=await caches.open(CACHE);await cache.addAll(STATIC.map(p=>new Request(new URL(p,root),{cache:'reload'})));await self.skipWaiting()})()));
self.addEventListener('activate',event=>event.waitUntil((async()=>{for(const key of await caches.keys()){if(key.startsWith('dayorder-pwa-preview-')&&key!==CACHE)await caches.delete(key)}await self.clients.claim()})()));
self.addEventListener('fetch',event=>{
 const req=event.request;if(req.method!=='GET')return;
 const url=new URL(req.url);const nav=req.mode==='navigate'&&url.origin===root.origin&&(url.pathname===root.pathname||url.pathname===new URL(index).pathname);
 if(!nav&&!assets.has(url.href))return;
 const cacheKey=nav?index:req.url;
 event.respondWith((async()=>{const cache=await caches.open(CACHE);try{const response=await fetch(req,{cache:'no-store'});if(response.ok){try{await cache.put(cacheKey,response.clone())}catch(e){}return response}if(response.status<500)return response;return (await cache.match(cacheKey))||response}catch(e){return (await cache.match(cacheKey))||Response.error()}})())
});
