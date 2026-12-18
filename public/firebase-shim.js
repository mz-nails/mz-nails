/* מחבר את האתר ל-Firebase: משתמש באותו ממשק db / assets / user שהאתר כבר מכיר.
   makeShim מקבל את פונקציות ה-SDK, כדי שאפשר יהיה לבדוק אותו בלי רשת. */
export function makeShim(F, cfg) {
  var app = F.initializeApp(cfg.firebase);
  var auth = F.getAuth(app);
  var fs = F.getFirestore(app);
  var OWNER = String(cfg.ownerEmail || '').trim().toLowerCase();
  /* כניסת לקוחות עם טלפון + קוד אישי: מאחורי הקלעים זה משתמש אימייל/סיסמה של Firebase (חינם, בלי SMS) */
  var PHONE_DOMAIN = 'users.mz-nails.web.app';
  function phoneKey(p) { var d = String(p || '').replace(/\D/g, ''); if (d.charAt(0) === '0') d = '972' + d.slice(1); return d; }
  function phoneEmail(p) { return phoneKey(p) + '@' + PHONE_DOMAIN; }
  function phoneOfUser(u) {
    var e = u && !u.isAnonymous && u.email ? String(u.email).toLowerCase() : '';
    var suffix = '@' + PHONE_DOMAIN;
    return e && e.length > suffix.length && e.slice(-suffix.length) === suffix ? e.slice(0, -suffix.length) : '';
  }

  var firstUser = new Promise(function (res) {
    var first = true;
    F.onAuthStateChanged(auth, function (u) { if (first) { first = false; res(u); } });
  });
  var userP = firstUser.then(function (u) {
    if (u) return u;
    return F.signInAnonymously(auth).then(function (c) { return c.user; }, function () { return null; });
  });
  function isOwnerUser(u) {
    return !!(u && !u.isAnonymous && u.email && OWNER && u.email.toLowerCase() === OWNER);
  }

  function wrapDoc(d) { return { id: d.id, data: function () { return d.data(); }, metadata: d.metadata || { hasPendingWrites: false } }; }
  function wrapQ(s) {
    return {
      docs: s.docs.map(wrapDoc),
      docChanges: function () { return s.docChanges().map(function (c) { return { type: c.type, doc: wrapDoc(c.doc) }; }); }
    };
  }
  function wrapD(s) { return { exists: s.exists(), id: s.id, data: function () { return s.data() || {}; } }; }

  function buildDb(user) {
    var owner = isOwnerUser(user), uid = user ? user.uid : null;
    function query(n) {
      var q = F.collection(fs, n);
      if (n === 'bookings' && !owner) q = F.query(q, F.where('uid', '==', uid || '-'));
      if (n === 'reviews' && !owner) q = F.query(q, F.where('approved', '==', true));
      return q;
    }
    return {
      collection: function (n) {
        return {
          onSnapshot: function (cb, err) { return F.onSnapshot(query(n), function (s) { cb(wrapQ(s)); }, function (e) { if (err) err(e); }); },
          get: function () { return F.getDocs(query(n)).then(wrapQ); },
          add: function (data) {
            var d = (n === 'bookings' && !owner) ? Object.assign({}, data, { uid: uid }) : data;
            return F.addDoc(F.collection(fs, n), d).then(function (r) { return { id: r.id }; });
          }
        };
      },
      doc: function (p) {
        function r() { return F.doc(fs, p); }
        return {
          onSnapshot: function (cb, err) { return F.onSnapshot(r(), function (s) { cb(wrapD(s)); }, function (e) { if (err) err(e); }); },
          get: function () { return F.getDoc(r()).then(wrapD); },
          set: function (d) { return F.setDoc(r(), d); },
          update: function (d) { return F.updateDoc(r(), d); },
          'delete': function () { return F.deleteDoc(r()); }
        };
      }
    };
  }

  /* תמונות נשמרות כקובץ קטן בתוך מסד הנתונים (בלי Storage, כדי להישאר בתוכנית החינמית) */
  var assets = {
    upload: function (blob) {
      return new Promise(function (res, rej) {
        var fr = new FileReader();
        fr.onload = function () {
          var url = String(fr.result);
          if (url.length > 700000) return rej(new Error('התמונה גדולה מדי'));
          res({ id: 'img' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7), url: url });
        };
        fr.onerror = function () { rej(new Error('קריאת הקובץ נכשלה')); };
        fr.readAsDataURL(blob);
      });
    },
    'delete': function () { return Promise.resolve(); }
  };

  var api = {
    use: function (name) {
      return userP.then(function (u) {
        if (name === 'db') return buildDb(u);
        if (name === 'assets') return isOwnerUser(u) ? assets : null;
        if (name === 'user') return {
          isOwner: function () { return Promise.resolve(isOwnerUser(u)); },
          canEdit: function () { return Promise.resolve(isOwnerUser(u)); },
          info: function () {
            return Promise.resolve({ uid: u ? u.uid : null, anon: !u || !!u.isAnonymous, owner: isOwnerUser(u), phone: phoneOfUser(u) });
          }
        };
        return null;
      });
    }
  };

  function login() {
    var provider = new F.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    return F.signInWithPopup(auth, provider).catch(function (e) {
      if (e && (e.code === 'auth/popup-blocked' || e.code === 'auth/operation-not-supported-in-this-environment' || e.code === 'auth/cancelled-popup-request')) return F.signInWithRedirect(auth, provider);
      throw e;
    });
  }
  function logout() { return F.signOut(auth); }

  /* הרשמה: אם הלקוחה כבר קבעה תור במכשיר הזה, החשבון החדש נשאר עם אותו מזהה והתורים שלה נשמרים */
  function phoneRegister(phone, code) {
    var email = phoneEmail(phone);
    return userP.then(function (u) {
      if (u && u.isAnonymous) {
        return F.linkWithCredential(u, F.EmailAuthProvider.credential(email, code)).then(function (r) { return r.user; });
      }
      return F.createUserWithEmailAndPassword(auth, email, code).then(function (r) { return r.user; });
    }).then(function (user) {
      return (user && typeof user.getIdToken === 'function' ? user.getIdToken(true) : Promise.resolve()).then(function () { return user; });
    });
  }
  function phoneLogin(phone, code) {
    return F.signInWithEmailAndPassword(auth, phoneEmail(phone), code).then(function (r) { return r.user; });
  }
  return { claude: api, login: login, logout: logout, phoneRegister: phoneRegister, phoneLogin: phoneLogin };
}
