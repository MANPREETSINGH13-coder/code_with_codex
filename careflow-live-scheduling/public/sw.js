self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('push', event => {
  let message={title:'CareFlow update',body:'Open CareFlow to view your latest update.'};
  try { if(event.data) message=event.data.json(); } catch {}
  event.waitUntil(self.registration.showNotification(message.title || 'CareFlow update',{
    body:message.body || 'Open CareFlow for details.', tag:'careflow-update'
  }));
});
self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil(self.clients.matchAll({type:'window',includeUncontrolled:true}).then(async clients => {
    const client=clients.find(c=>new URL(c.url).origin===self.location.origin);
    if(client) return client.focus();
    return self.clients.openWindow('/');
  }));
});
