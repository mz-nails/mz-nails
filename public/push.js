/* התראות Push באתר: בקשת אישור שנראית כמו התראה, שמירת המכשיר ב-Firestore, והצגת הודעות כשהאתר פתוח.
   מקבל את פונקציות ה-SDK (F) ואת ההגדרות (cfg). אם משהו חסר או לא נתמך, לא עושה כלום ולא שובר את האתר. */
export function makePush(F, cfg, claude) {
  var LS = {
    get: function (k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } },
    set: function (k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} },
    del: function (k) { try { localStorage.removeItem(k); } catch (e) {} }
  };
  var VAPID = (cfg && cfg.vapidKey) || '';
  var DAY = 864e5;
  var ua = navigator.userAgent || '';
  var isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  var standalone = (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
  var capable = 'Notification' in window && 'serviceWorker' in navigator && 'PushManager' in window;
  var app = null, messaging = null, fs = null;

  function init() {
    if (messaging) return Promise.resolve(true);
    if (!capable || !VAPID || !F.isSupported) return Promise.resolve(false);
    return F.isSupported().then(function (ok) {
      if (!ok) return false;
      app = F.getApp(); messaging = F.getMessaging(app); fs = F.getFirestore(app);
      F.onMessage(messaging, function (p) { var d = (p && p.data) || {}; banner({ title: d.title, body: d.body, url: d.url, kind: "msg", buttons: [{ label: "סגירה", fn: hide }], auto: 9000 }); });
      return true;
    }).catch(function () { return false; });
  }

  /* מקבל טוקן למכשיר הזה ושומר אותו ב-devices/{טוקן} עם המזהה של המשתמשת */
  function sync() {
    return init().then(function (ok) {
      if (!ok || Notification.permission !== 'granted') return null;
      return navigator.serviceWorker.register('firebase-messaging-sw.js').then(function (reg) {
        return navigator.serviceWorker.ready.then(function () { return F.getToken(messaging, { vapidKey: VAPID, serviceWorkerRegistration: reg }); });
      }).then(function (token) {
        if (!token) return null;
        return claude.use('user').then(function (u) { return u && u.info ? u.info() : null; }).then(function (info) {
          if (!info || !info.uid) return null;
          var last = LS.get('mz-push');
          if (last && last.token === token && last.uid === info.uid && Date.now() - last.t < 7 * DAY) return token;
          return F.setDoc(F.doc(fs, 'devices/' + token), { uid: info.uid, updated: new Date().toISOString(), ua: ua.slice(0, 120) })
            .then(function () { LS.set('mz-push', { token: token, uid: info.uid, t: Date.now() }); return token; });
        });
      });
    }).catch(function (e) { console.warn('push sync', e); return null; });
  }

  /* בקשת האישור האמיתית של הדפדפן. חייבת לקרות אחרי לחיצה של המשתמשת */
  function enable() {
    if (!capable) return Promise.resolve('unsupported');
    return Notification.requestPermission().then(function (p) {
      if (p !== 'granted') return p;
      return sync().then(function (t) { return t ? 'granted' : 'error'; });
    }).catch(function () { return 'error'; });
  }

  /* בהתנתקות: מנתקים את המכשיר מהחשבון כדי שהתראות אישיות לא ימשיכו להגיע לטלפון משותף */
  function unlink() {
    var last = LS.get('mz-push');
    LS.del('mz-push');
    if (!last || !last.token) return Promise.resolve();
    return init().then(function (ok) { return ok ? F.deleteDoc(F.doc(fs, 'devices/' + last.token)) : null; }).catch(function () {});
  }

  /* ===== הממשק: כרטיס שנראה כמו התראה, בראש המסך ===== */
  var css = '.mzpn{box-sizing:border-box;position:fixed;top:calc(10px + env(safe-area-inset-top,0px));left:50%;width:min(94vw,440px);transform:translate(-50%,-140%);transition:transform .45s cubic-bezier(.2,.9,.3,1.1);z-index:100;background:var(--surface,#fff);color:var(--fg,#3b2b2e);border:1px solid var(--line,#ecd6d2);border-radius:20px;box-shadow:0 14px 40px rgba(60,30,35,.28);padding:14px 16px;direction:rtl;font-family:inherit}' +
    '.mzpn.on{transform:translate(-50%,0)}' +
    '.mzpn .hd{display:flex;align-items:center;gap:10px;margin-bottom:6px}.mzpn img{width:34px;height:34px;border-radius:9px}' +
    '.mzpn .app{font-size:12px;color:var(--muted,#7a666a)}.mzpn .tt{font-weight:700;font-size:16px;line-height:1.3}' +
    '.mzpn p{margin:4px 0 12px;line-height:1.55;font-size:15px;white-space:pre-line}' +
    '.mzpn .bt{display:flex;gap:8px}.mzpn button{flex:1;min-height:44px;border-radius:999px;border:1px solid var(--line,#ecd6d2);background:transparent;color:inherit;font:inherit;font-weight:600;cursor:pointer}' +
    '.mzpn button.go{background:var(--accent,#a65560);color:var(--accent-fg,#fff);border-color:transparent}';
  var st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
  var el = null, timer = null;
  function hide() { clearTimeout(timer); if (el) { el.classList.remove('on'); var x = el; setTimeout(function () { if (x.parentNode) x.parentNode.removeChild(x); }, 500); el = null; } }
  function esc(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function banner(o) {
    hide();
    el = document.createElement('div'); el.className = 'mzpn'; el.setAttribute('role', 'alertdialog'); el.setAttribute('aria-label', o.title || 'MZ Nails');
    el.innerHTML = '<div class="hd"><img src="icon-192.png" alt=""><div><div class="app">MZ Nails · עכשיו</div><div class="tt">' + esc(o.title) + '</div></div></div>' +
      '<p>' + esc(o.body) + '</p><div class="bt">' + (o.buttons || []).map(function (b, i) { return '<button type="button" data-i="' + i + '" class="' + (b.go ? 'go' : '') + '">' + esc(b.label) + '</button>'; }).join('') + '</div>';
    el.addEventListener('click', function (e) {
      var b = e.target.closest && e.target.closest('button'); if (!b) { if (o.kind === 'msg' && o.url) { try { var h = new URL(o.url, location.href).hash; if (h) location.hash = h; } catch (x) {} hide(); } return; }
      var f = (o.buttons || [])[+b.getAttribute('data-i')]; if (f && f.fn) f.fn();
    });
    document.body.appendChild(el);
    requestAnimationFrame(function () { requestAnimationFrame(function () { if (el) el.classList.add('on'); }); });
    if (o.auto) timer = setTimeout(hide, o.auto);
  }

  var TITLE = '💅 רוצה להישאר מעודכנת?';
  var BODY = 'רוצה להישאר מעודכנת על תורים ועדכונים מבלי לפתוח את האפליקציה כל שנייה? אשרי והישארי מעודכנת תמיד';
  function snoozed(k, days) { var t = LS.get(k); return !!(t && Date.now() - t < days * DAY); }

  function prompt() {
    banner({
      title: TITLE, body: BODY,
      buttons: [
        { label: 'אשרי', go: true, fn: function () {
          hide(); LS.del('mz-push-snooze');
          enable().then(function (r) {
            if (r === 'granted') banner({ title: 'מעולה! 💅', body: 'מעכשיו תקבלי עדכונים על התורים שלך.', buttons: [], auto: 3500 });
            else if (r === 'denied') banner({ title: 'ההתראות חסומות', body: 'כדי להפעיל, אפשרי התראות לאתר בהגדרות הדפדפן.', buttons: [{ label: 'סגירה', fn: hide }], auto: 6000 });
          });
        } },
        { label: 'לא עכשיו', fn: function () { LS.set('mz-push-snooze', Date.now()); hide(); } }
      ]
    });
  }
  /* באייפון, התראות עובדות רק אחרי "הוספה למסך הבית" */
  function iosTip() {
    banner({
      title: '💅 התראות באייפון', body: 'כדי לקבל התראות על התורים שלך: לחצי על שיתוף ואז "הוספה למסך הבית", ופתחי את האפליקציה משם.',
      buttons: [{ label: 'הבנתי', go: true, fn: function () { LS.set('mz-push-ios', Date.now()); hide(); } }, { label: 'הוראות מלאות', fn: function () { LS.set('mz-push-ios', Date.now()); hide(); location.hash = 'contact'; } }]
    });
  }

  function start() {
    if (!VAPID) return;
    if (isIOS && !standalone) { if (!snoozed('mz-push-ios', 14)) setTimeout(iosTip, 1800); return; }
    if (!capable) return;
    if (Notification.permission === 'granted') { sync(); return; }
    if (Notification.permission === 'default' && !snoozed('mz-push-snooze', 7)) setTimeout(prompt, 1500);
  }

  return {
    start: start, enable: enable, unlink: unlink, sync: sync,
    status: function () { return !capable ? (isIOS && !standalone ? 'ios-install' : 'unsupported') : !VAPID ? 'no-key' : Notification.permission; }
  };
}
