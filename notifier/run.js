'use strict';
/* נקודת ההרצה: מתחבר ל-Firebase עם מפתח שירות, מריץ את המנוע פעם אחת ומסיים.
   מורצת כל 10 דקות על ידי GitHub Actions (.github/workflows/notify.yml).
   אפשר גם ידנית:  FIREBASE_SERVICE_ACCOUNT='{...}' node run.js --force */
const admin = require('firebase-admin');
const L = require('./lib');
const { tick } = require('./engine');

const OWNER_EMAIL = 'maayanzibell123@gmail.com';

const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
if (!raw) { console.error('חסר FIREBASE_SERVICE_ACCOUNT (הסוד ב-GitHub).'); process.exit(2); }
let key;
try { key = JSON.parse(raw); } catch (e) { console.error('FIREBASE_SERVICE_ACCOUNT אינו JSON תקין. יש להדביק את כל תוכן הקובץ.'); process.exit(2); }
admin.initializeApp({ credential: admin.credential.cert(key) });
const db = admin.firestore();

const BAD_TOKEN = ['messaging/registration-token-not-registered', 'messaging/invalid-registration-token', 'messaging/invalid-argument'];
const rows = (s) => s.docs.map((d) => Object.assign({ id: d.id }, d.data()));

let ownerCache = null;
async function ownerUids() {
  if (ownerCache) return ownerCache;
  try { ownerCache = [(await admin.auth().getUserByEmail(OWNER_EMAIL)).uid]; }
  catch (e) { console.warn('לא נמצא משתמש לכתובת הבעלים. צריך להיכנס לניהול באתר פעם אחת.', e.code); return []; }
  return ownerCache;
}
async function tokensForUids(uids) {
  uids = Array.from(new Set((uids || []).filter(Boolean)));
  const out = new Set();
  for (const part of L.chunk(uids, 10)) (await db.collection('devices').where('uid', 'in', part).get()).forEach((d) => out.add(d.id));
  return Array.from(out);
}

const S = {
  async loadState() { const d = await db.doc('pushState/main').get(); return d.exists ? d.data() : null; },
  saveState(st) { return db.doc('pushState/main').set(st); },
  async getDoc(path) { const d = await db.doc(path).get(); return d.exists ? d.data() : null; },
  async updateDoc(path, data) { await db.doc(path).update(data); },
  async bookingsFrom(date) { return rows(await db.collection('bookings').where('date', '>=', date).get()); },
  async bookingsOn(date) { return rows(await db.collection('bookings').where('date', '==', date).get()); },
  async allBookings() { return rows(await db.collection('bookings').get()); },
  async reviewsSince(iso) { return rows(await db.collection('reviews').where('created', '>=', iso).get()); },
  async pendingOutbox() { return rows(await db.collection('outbox').where('status', '==', 'pending').limit(20).get()); },
  async ownerTokens() { return tokensForUids(await ownerUids()); },
  tokensForUids,
  async allCustomerTokens() {
    const owners = new Set(await ownerUids());
    return (await db.collection('devices').get()).docs.filter((d) => !owners.has(d.get('uid'))).map((d) => d.id);
  },
  /* הודעת data בלבד: ה-Service Worker באתר מציג אותה */
  async sendTo(tokens, n) {
    tokens = Array.from(new Set(tokens || []));
    let sent = 0, failed = 0;
    for (const part of L.chunk(tokens, 500)) {
      const res = await admin.messaging().sendEachForMulticast({
        tokens: part,
        data: { title: String(n.title).slice(0, 80), body: String(n.body).slice(0, 400), url: n.url, tag: n.tag || 'mz' },
        webpush: { headers: { Urgency: 'high', TTL: '86400' } },
      });
      const dead = [];
      res.responses.forEach((r, i) => {
        if (r.success) sent++;
        else { failed++; if (r.error && BAD_TOKEN.includes(r.error.code)) dead.push(part[i]); }
      });
      await Promise.all(dead.map((t) => db.doc('devices/' + t).delete().catch(() => {})));
    }
    return { sent, failed };
  },
};

tick(S, new Date(), { force: process.argv.includes('--force') }).then((r) => {
  console.log(JSON.stringify(r));
  if (r && r.errors) process.exitCode = 1; // GitHub ישלח מייל כשל
}).catch((e) => { console.error(e); process.exit(1); });
