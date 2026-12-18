/* מציג התראות גם כשהאתר סגור. חייב לשבת בשורש האתר (ליד index.html). */
self.window = self; /* config.js כותב ל-window, וב-Service Worker אין window */
importScripts('config.js');
importScripts('https://www.gstatic.com/firebasejs/10.14.1/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/10.14.1/firebase-messaging-compat.js');

firebase.initializeApp(self.MZ_CONFIG.firebase);
var messaging = firebase.messaging();

/* השרת שולח הודעות data בלבד, ופה אנחנו מציגים אותן */
messaging.onBackgroundMessage(function (payload) {
  var d = (payload && payload.data) || {};
  return self.registration.showNotification(d.title || 'MZ Nails', {
    body: d.body || '',
    icon: 'icon-192.png',
    badge: 'icon-192.png',
    tag: d.tag || 'mz',
    lang: 'he',
    dir: 'rtl',
    data: { url: d.url || './' }
  });
});

self.addEventListener('notificationclick', function (e) {
  e.notification.close();
  var url = (e.notification.data && e.notification.data.url) || './';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
    for (var i = 0; i < list.length; i++) {
      var c = list[i];
      if (c.url.indexOf(self.location.origin) === 0 && 'focus' in c) {
        return c.focus().then(function () { return 'navigate' in c ? c.navigate(url).catch(function () {}) : null; });
      }
    }
    return self.clients.openWindow(url);
  }));
});
