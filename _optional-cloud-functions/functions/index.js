'use strict';
/* התראות אוטומטיות ל-MZ Nails Studio.
   רץ בשרתים של Firebase (Cloud Functions), לוקח את הנתונים מ-Firestore ושולח התראות Push דרך FCM.

   מה זה עושה:
   - לקוחה: תזכורת יום לפני התור, התראה כשהגיע הזמן לתור חדש (לפי הממוצע שלה),
            אישור/ביטול תור, שעות השבוע (כל יום ראשון), הודעות שמעיין כותבת.
   - מעיין (הבעלים): תור חדש / שונה / בוטל, ביקורת חדשה. */

const admin = require('firebase-admin');
const { setGlobalOptions } = require('firebase-functions/v2');
const { onDocumentCreated, onDocumentUpdated, onDocumentWritten } = require('firebase-functions/v2/firestore');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const L = require('./lib');

/* ===== הגדרות. אם משהו מזה שונה אצלך, זה המקום לשנות ===== */
const OWNER_EMAIL = 'maayanzibell123@gmail.com';
const SITE_URL = 'https://mz-nails.web.app';
/* חייב להתאים למיקום של Firestore (Firebase Console > Firestore Database, ליד שם המסד). me-west1 = תל אביב */
const REGION = 'me-west1';
/* שעות השליחה (שעון ישראל). אפשר לשנות ולהריץ firebase deploy --only functions */
const CRON_DAY_BEFORE = '0 13 * * *';   // כל יום ב-13:00: תזכורת לתורים של מחר
const CRON_AVG = '0 11 * * *';          // כל יום ב-11:00: "הגיע הזמן לקבוע תור"
const CRON_WEEKLY = '0 9 * * 0';        // כל יום ראשון ב-09:00: שעות השבוע
/* ============================================================ */

admin.initializeApp();
setGlobalOptions({ region: REGION, maxInstances: 5 });
const db = admin.firestore();

let ownerUidCache = null;
async function ownerUids() {
  if (ownerUidCache) return ownerUidCache;
  try { ownerUidCache = [(await admin.auth().getUserByEmail(OWNER_EMAIL)).uid]; }
  catch (e) { console.warn('owner user not found yet (they have not signed in to the site):', e.code); return []; }
  return ownerUidCache;
}

/* ===== שליחה ===== */
const BAD_TOKEN = ['messaging/registration-token-not-registered', 'messaging/invalid-registration-token', 'messaging/invalid-argument'];

async function tokensForUids(uids) {
  uids = Array.from(new Set((uids || []).filter(Boolean)));
  const out = new Set();
  for (const part of L.chunk(uids, 10)) {
    const s = await db.collection('devices').where('uid', 'in', part).get();
    s.forEach((d) => out.add(d.id));
  }
  return Array.from(out);
}
async function allCustomerTokens() {
  const owners = new Set(await ownerUids());
  const s = await db.collection('devices').get();
  return s.docs.filter((d) => !owners.has(d.get('uid'))).map((d) => d.id);
}

/* הודעת data בלבד: ה-Service Worker באתר מציג אותה, כך שאנחנו שולטים בכותרת, בטקסט ובלחיצה */
async function send(tokens, n) {
  tokens = Array.from(new Set(tokens));
  let sent = 0, failed = 0;
  for (const part of L.chunk(tokens, 500)) {
    const res = await admin.messaging().sendEachForMulticast({
      tokens: part,
      data: { title: String(n.title).slice(0, 80), body: String(n.body).slice(0, 400), url: n.url || (SITE_URL + '/'), tag: n.tag || 'mz' },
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
}
async function toOwner(n) {
  const t = await tokensForUids(await ownerUids());
  if (!t.length) return { sent: 0, failed: 0 };
  return send(t, Object.assign({ url: SITE_URL + '/#admin' }, n));
}
async function toUids(uids, n) {
  const t = await tokensForUids(uids);
  if (!t.length) return { sent: 0, failed: 0 };
  return send(t, Object.assign({ url: SITE_URL + '/#me' }, n));
}

/* מונע שליחה כפולה: מסמך בלוג שנוצר רק פעם אחת לכל מפתח */
async function once(key) {
  try { await db.doc('pushLog/' + key.replace(/\//g, '_')).create({ at: admin.firestore.FieldValue.serverTimestamp() }); return true; }
  catch (e) { if (e.code === 6 || /ALREADY_EXISTS/.test(String(e.message))) return false; throw e; }
}
async function pushSettings() {
  const s = await db.doc('settings/push').get();
  const c = s.exists ? s.data() : {};
  return { dayBeforeOn: c.dayBeforeOn !== false, dayBeforeText: c.dayBeforeText || L.DEF_DAYBEFORE, weeklyOn: c.weeklyOn !== false, ownerOn: c.ownerOn !== false };
}
const when = (b) => L.fmtDate(b.date) + ' בשעה ' + b.time;

/* ===== התראות למעיין: תורים וביקורות ===== */
exports.onBookingCreated = onDocumentCreated('bookings/{id}', async (event) => {
  const b = event.data.data();
  if (b.status !== 'pending') return; // תור שמעיין הוסיפה בעצמה לא צריך להתריע לה
  if (!(await once('evt_' + event.id))) return;
  if (!(await pushSettings()).ownerOn) return;
  await toOwner({ title: 'בקשת תור חדשה 💅', body: `${b.name} · ${b.svcName}\n${when(b)}`, tag: 'owner-booking' });
});

exports.onBookingUpdated = onDocumentUpdated('bookings/{id}', async (event) => {
  const a = event.data.before.data(), b = event.data.after.data();
  const moved = a.date !== b.date || a.time !== b.time;
  const cancelled = a.status !== 'cancelled' && b.status === 'cancelled';
  const confirmed = a.status !== 'confirmed' && b.status === 'confirmed';
  if (!moved && !cancelled && !confirmed) return;
  if (!(await once('evt_' + event.id))) return;
  const cfg = await pushSettings();

  if (cancelled) {
    if (b.cancelledAt) { // הלקוחה ביטלה בעצמה (רק הביטול שלה כותב cancelledAt)
      if (cfg.ownerOn) await toOwner({ title: 'תור בוטל', body: `${b.name} · ${b.svcName}\n${when(a)}`, tag: 'owner-booking' });
    } else { // מעיין ביטלה: מודיעים ללקוחה
      await toUids([b.uid], { title: 'התור שלך בוטל', body: `התור ב${when(a)} בוטל. אפשר לקבוע תור חדש באתר.`, tag: 'booking-' + event.params.id });
    }
    return;
  }
  if (moved && b.status !== 'cancelled') {
    if (cfg.ownerOn) await toOwner({ title: 'תור שונה', body: `${b.name} · ${b.svcName}\nמ-${when(a)}\nל-${when(b)}`, tag: 'owner-booking' });
  }
  if (confirmed) {
    await toUids([b.uid], { title: 'התור שלך אושר ✅', body: `${b.svcName}\n${when(b)}`, tag: 'booking-' + event.params.id });
  }
});

exports.onReviewCreated = onDocumentCreated('reviews/{id}', async (event) => {
  const r = event.data.data();
  if (!(await once('evt_' + event.id))) return;
  if (!(await pushSettings()).ownerOn) return;
  await toOwner({ title: 'ביקורת חדשה ' + '⭐'.repeat(Math.max(1, Math.min(5, r.stars | 0))), body: `${r.name}: ${r.text}`, tag: 'owner-review' });
});

/* ===== הודעה שמעיין מפרסמת באתר (לשונית "הודעה") נשלחת גם כהתראה לכל הלקוחות ===== */
exports.onAnnouncement = onDocumentWritten('settings/announcement', async (event) => {
  const after = event.data.after.exists ? event.data.after.data() : null;
  const before = event.data.before.exists ? event.data.before.data() : null;
  if (!after || !after.text || (before && before.text === after.text)) return;
  if (after.from && after.from > L.todayIL()) return; // הודעה מתוזמנת לעתיד: לא שולחים עכשיו
  if (!(await once('evt_' + event.id))) return;
  await send(await allCustomerTokens(), { title: 'עדכון מהסטודיו 💅', body: after.text, tag: 'announcement' });
});

/* ===== התראה מותאמת אישית שמעיין כותבת (לשונית "התראות" באתר) ===== */
exports.onOutbox = onDocumentCreated('outbox/{id}', async (event) => {
  const m = event.data.data();
  const title = String(m.title || '').trim().slice(0, 60), body = String(m.body || '').trim().slice(0, 300);
  if (!title || !body) { await event.data.ref.update({ status: 'error', error: 'חסר כותרת או טקסט' }); return; }
  let tokens = [];
  if (m.audience === 'client') tokens = await tokensForUids(Array.isArray(m.uids) ? m.uids.slice(0, 20) : []);
  else tokens = await allCustomerTokens();
  const r = tokens.length ? await send(tokens, { title, body, tag: 'custom-' + event.params.id }) : { sent: 0, failed: 0 };
  await event.data.ref.update({ status: 'done', sent: r.sent, failed: r.failed, devices: tokens.length, doneAt: admin.firestore.FieldValue.serverTimestamp() });
});

/* ===== תזכורת יום לפני התור ===== */
exports.dayBeforeReminders = onSchedule({ schedule: CRON_DAY_BEFORE, timeZone: L.TZ }, async () => {
  const today = L.todayIL();
  if (L.dayOfWeek(today) === 6) return; // שבת
  const cfg = await pushSettings();
  if (!cfg.dayBeforeOn) return;
  const tomorrow = L.addDays(today, 1);
  const s = await db.collection('bookings').where('date', '==', tomorrow).get();
  let n = 0;
  for (const d of s.docs) {
    const b = d.data();
    if (b.status !== 'confirmed' || !b.uid) continue;
    if (!(await once(`daybefore_${d.id}_${b.date}_${b.time}`))) continue; // אותו תור לא יקבל פעמיים (אם הועבר, יקבל שוב לתאריך החדש)
    const r = await toUids([b.uid], {
      title: 'תזכורת לתור מחר 💅',
      body: L.fill(cfg.dayBeforeText, { 'שם': L.firstName(b.name), 'שעה': b.time, 'טיפול': b.svcName, 'תאריך': L.fmtDate(b.date) }),
      tag: 'daybefore-' + d.id,
    });
    n += r.sent;
  }
  console.log('day-before reminders sent:', n, 'for', tomorrow);
});

/* ===== "הגיע הזמן לקבוע תור": לפי ממוצע הימים של כל לקוחה (אותו חישוב כמו בלשונית "תזכורות" באתר) ===== */
exports.averageReminders = onSchedule({ schedule: CRON_AVG, timeZone: L.TZ }, async () => {
  const today = L.todayIL();
  if (L.dayOfWeek(today) === 6) return;
  const rs = await db.doc('settings/reminder').get();
  const cfg = L.remCfg(rs.exists ? rs.data() : null);
  if (!cfg.enabled) return;
  const all = await db.collection('bookings').get();
  const groups = {};
  all.forEach((d) => {
    const b = d.data(), k = L.waNum(b.phone);
    if (!k) return;
    const g = groups[k] || (groups[k] = { name: b.name, list: [], uids: new Set(), newest: '' });
    g.list.push(b);
    if (b.uid) g.uids.add(b.uid);
    if ((b.created || '') >= g.newest) { g.newest = b.created || ''; g.name = b.name; }
  });
  let n = 0;
  for (const k of Object.keys(groups)) {
    const g = groups[k], st = L.visitStats(g.list, today);
    if (!L.remDue(st, cfg)) continue;
    const tokens = await tokensForUids(Array.from(g.uids));
    if (!tokens.length) continue; // אין לה מכשיר רשום להתראות. תיבדק שוב מחר, ואם תאשר בינתיים תקבל
    if (!(await once(`avg_${k}_${st.last}`))) continue; // פעם אחת לכל מחזור (עד התור הבא שלה)
    const r = await send(tokens, { title: 'MZ Nails 💅', body: L.remMsg(g.name, st, cfg), url: SITE_URL + '/#book', tag: 'avg-reminder' });
    n += r.sent;
  }
  console.log('average-days reminders sent:', n);
});

/* ===== שעות השבוע, כל יום ראשון בבוקר ===== */
exports.weeklyHours = onSchedule({ schedule: CRON_WEEKLY, timeZone: L.TZ }, async () => {
  const today = L.todayIL(), ws = L.weekStart(today);
  const cfg = await pushSettings();
  if (!cfg.weeklyOn) return;
  const w = await db.doc('weeks/' + ws).get();
  if (!w.exists) { // אם לא פרסמת שעות לשבוע הזה, מעיין מקבלת תזכורת במקום הלקוחות
    if (await once('weekly_missing_' + ws)) await toOwner({ title: 'שעות השבוע לא פורסמו', body: 'עוד לא פרסמת שעות פעילות לשבוע הזה, ולקוחות לא יכולות לקבוע תור. לניהול > שעות.', tag: 'owner-weekly' });
    return;
  }
  if (!(await once('weekly_' + ws))) return;
  const lines = L.weekLines(w.data());
  await send(await allCustomerTokens(), { title: 'שעות הפעילות לשבוע הזה 💅', body: lines.join('\n'), url: SITE_URL + '/#book', tag: 'weekly-hours' });
});
