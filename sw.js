/* Network first, so recruiters and riders always get the latest pages; cached copy is used only when offline.
   Supabase / Meta calls are cross-origin and never cached. The cache key ignores ?src=&ad= so ad links do not fill the cache. */
var V="dh-v2";
self.addEventListener("install",function(e){e.waitUntil(caches.open(V).then(function(c){return c.addAll(["./","index.html","style.css","manifest.json","icon-192.png"])}));self.skipWaiting()});
self.addEventListener("activate",function(e){e.waitUntil(caches.keys().then(function(k){return Promise.all(k.filter(function(x){return x!==V}).map(function(x){return caches.delete(x)}))}));self.clients.claim()});
self.addEventListener("fetch",function(e){
  var r=e.request,u=new URL(r.url);
  if(r.method!=="GET"||u.origin!==location.origin)return;
  var key=u.origin+u.pathname;
  e.respondWith(fetch(r).then(function(res){if(res.ok){var cp=res.clone();caches.open(V).then(function(c){c.put(key,cp)})}return res}).catch(function(){return caches.match(key).then(function(m){return m||caches.match("index.html")})}));
});
