// Ajudante de notificações do Número da sorte (precisa ficar na mesma pasta do sorte.html)
self.addEventListener("install",()=>self.skipWaiting());
self.addEventListener("activate",e=>e.waitUntil(self.clients.claim()));
self.addEventListener("notificationclick",e=>{
  e.notification.close();
  const url=(e.notification.data&&e.notification.data.url)||"./sorte.html";
  e.waitUntil(self.clients.matchAll({type:"window",includeUncontrolled:true}).then(cs=>{
    for(const c of cs){ if(c.url.indexOf("sorte")>=0&&"focus" in c) return c.focus(); }
    return self.clients.openWindow(url);
  }));
});
