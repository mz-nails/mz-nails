'use strict';
/* בדיקות למנוע עם "מחסן" מדומה בזיכרון. לא צריך רשת:  node engine.test.js */
const assert = require('assert');
const { tick } = require('./engine');
const L = require('./lib');

function world() {
  const w = {
    state: null, docs: {}, bookings: [], reviews: [], outbox: [], sent: [],
    devices: { T_owner: 'OWNER', T_dana: 'dana', T_noa: 'noa', T_guest: 'guest' },
  };
  const toks = (uids) => Object.keys(w.devices).filter((t) => uids.includes(w.devices[t]));
  w.S = {
    loadState: async () => (w.state ? JSON.parse(JSON.stringify(w.state)) : null),
    saveState: async (s) => { w.state = JSON.parse(JSON.stringify(s)); },
    getDoc: async (p) => w.docs[p] || null,
    updateDoc: async (p, d) => { const id = p.split('/')[1]; Object.assign(w.outbox.find((o) => o.id === id), d); },
    bookingsFrom: async (d) => w.bookings.filter((b) => b.date >= d).map((b) => Object.assign({}, b)),
    bookingsOn: async (d) => w.bookings.filter((b) => b.date === d).map((b) => Object.assign({}, b)),
    allBookings: async () => w.bookings.map((b) => Object.assign({}, b)),
    reviewsSince: async (iso) => w.reviews.filter((r) => r.created >= iso),
    pendingOutbox: async () => w.outbox.filter((o) => o.status === 'pending'),
    ownerTokens: async () => toks(['OWNER']),
    tokensForUids: async (u) => toks(u),
    allCustomerTokens: async () => Object.keys(w.devices).filter((t) => w.devices[t] !== 'OWNER'),
    sendTo: async (tokens, n) => { tokens.forEach((t) => w.sent.push({ to: w.devices[t], title: n.title, body: n.body, url: n.url })); return { sent: tokens.length, failed: 0 }; },
  };
  w.titles = (to) => w.sent.filter((m) => m.to === to).map((m) => m.title);
  w.clear = () => { w.sent = []; };
  return w;
}
/* שעון ישראל בחורף = UTC+2 */
const at = (date, hm) => new Date(date + 'T' + hm + ':00+02:00');
const bk = (o) => Object.assign({ id: 'b1', name: 'דנה כהן', phone: '0501234567', svcName: 'לק ג׳ל', uid: 'dana', status: 'pending', date: '2026-12-22', time: '10:00', created: '2026-12-10T08:00:00Z' }, o);
(async () => {
  let w, r;

  /* שעות שקט */
  w = world(); r = await tick(w.S, at('2026-12-18', '03:00')); assert.strictEqual(r.skipped, 'quiet hours'); assert.strictEqual(w.state, null);
  r = await tick(w.S, at('2026-12-18', '23:30')); assert.strictEqual(r.skipped, 'quiet hours');

  /* הרצה ראשונה: רק תיעוד, בלי התראות על מה שכבר קיים */
  w = world(); w.bookings = [bk({})]; w.reviews = [{ id: 'dana', name: 'דנה', stars: 5, text: 'מושלם', created: '2026-12-17T10:00:00Z' }];
  r = await tick(w.S, at('2026-12-18', '08:00')); assert.strictEqual(r.first, true); assert.strictEqual(w.sent.length, 0);
  assert.strictEqual(w.state.init, true);

  /* תור חדש: מעיין מקבלת, פעם אחת בלבד */
  w.bookings.push(bk({ id: 'b2', name: 'נועה', uid: 'noa', phone: '0527654321', date: '2026-12-23' }));
  await tick(w.S, at('2026-12-18', '08:10')); assert.deepStrictEqual(w.titles('OWNER'), ['בקשת תור חדשה 💅']);
  w.clear(); await tick(w.S, at('2026-12-18', '08:20')); assert.strictEqual(w.sent.length, 0);

  /* תור שמעיין הוסיפה ידנית (מאושר, בלי uid) לא מתריע */
  w.bookings.push(bk({ id: 'b3', uid: undefined, status: 'confirmed', date: '2026-12-24' }));
  await tick(w.S, at('2026-12-18', '08:30')); assert.strictEqual(w.sent.length, 0);

  /* אישור: הלקוחה מקבלת. ואז ביטול של מעיין: הלקוחה מקבלת */
  w.bookings[0].status = 'confirmed'; await tick(w.S, at('2026-12-18', '08:40'));
  assert.deepStrictEqual(w.titles('dana'), ['התור שלך אושר ✅']); assert.strictEqual(w.titles('OWNER').length, 0);
  w.clear(); w.bookings[0].status = 'cancelled'; await tick(w.S, at('2026-12-18', '08:50'));
  assert.deepStrictEqual(w.titles('dana'), ['התור שלך בוטל']); assert.strictEqual(w.titles('OWNER').length, 0);

  /* ביטול של הלקוחה (עם cancelledAt): מעיין מקבלת */
  w.clear(); w.bookings[1].status = 'cancelled'; w.bookings[1].cancelledAt = '2026-12-18T07:00:00Z'; await tick(w.S, at('2026-12-18', '09:00'));
  assert.deepStrictEqual(w.titles('OWNER'), ['תור בוטל']); assert.strictEqual(w.titles('noa').length, 0);

  /* הלקוחה מעבירה תור: מעיין מקבלת */
  w.clear(); w.bookings[2].date = '2026-12-25'; await tick(w.S, at('2026-12-18', '09:10'));
  assert.deepStrictEqual(w.titles('OWNER'), ['תור שונה']);

  /* ביקורת חדשה */
  w.clear(); w.reviews.push({ id: 'noa', name: 'נועה', stars: 4, text: 'יפה מאוד', created: '2026-12-18T07:00:00Z' });
  await tick(w.S, at('2026-12-18', '09:20')); assert.deepStrictEqual(w.titles('OWNER'), ['ביקורת חדשה ⭐⭐⭐⭐']);
  w.clear(); await tick(w.S, at('2026-12-18', '09:30')); assert.strictEqual(w.sent.length, 0);

  /* הודעה מהלשונית "הודעה": נשלחת לכל הלקוחות (לא למעיין), פעם אחת. הודעה מתוזמנת לעתיד מחכה */
  w.clear(); w.docs['settings/announcement'] = { text: 'סגור ביום שלישי', from: '', to: '' };
  await tick(w.S, at('2026-12-18', '09:40')); assert.strictEqual(w.sent.length, 3); assert.ok(!w.sent.some((m) => m.to === 'OWNER'));
  w.clear(); await tick(w.S, at('2026-12-18', '09:50')); assert.strictEqual(w.sent.length, 0);
  w.docs['settings/announcement'] = { text: 'חופשה', from: '2026-12-20', to: '' };
  await tick(w.S, at('2026-12-18', '10:00')); assert.strictEqual(w.sent.length, 0);
  await tick(w.S, at('2026-12-20', '10:00')); assert.strictEqual(w.sent.filter((m) => m.title === 'עדכון מהסטודיו 💅').length, 3); /* ביום ראשון גם רצה משימת השעות, ולכן לא סופרים את כל ההודעות */

  /* התראה מותאמת: לכולן ולאחת */
  w = world(); await tick(w.S, at('2026-12-18', '08:00')); w.clear();
  w.outbox = [{ id: 'o1', title: 'מקום פנוי', body: 'היום ב-17:00', audience: 'all', status: 'pending' }, { id: 'o2', title: 'היי דנה', body: 'רק לך', audience: 'client', uids: ['dana'], status: 'pending' }, { id: 'o3', title: '', body: 'x', audience: 'all', status: 'pending' }];
  await tick(w.S, at('2026-12-18', '08:10'));
  assert.strictEqual(w.sent.filter((m) => m.title === 'מקום פנוי').length, 3); assert.deepStrictEqual(w.titles('dana').sort(), ['היי דנה', 'מקום פנוי']);
  assert.strictEqual(w.outbox[0].status, 'done'); assert.strictEqual(w.outbox[0].sent, 3); assert.strictEqual(w.outbox[1].sent, 1); assert.strictEqual(w.outbox[2].status, 'error');
  w.clear(); await tick(w.S, at('2026-12-18', '08:20')); assert.strictEqual(w.sent.length, 0);

  /* תזכורת יום לפני: רק מאושרות של מחר, לא לפני 13:00, פעם אחת, כבוי בהגדרות, לא בשבת */
  w = world(); await tick(w.S, at('2026-12-18', '08:00'));
  w.bookings = [bk({ id: 'a', status: 'confirmed', date: '2026-12-19', time: '10:30' }), bk({ id: 'b', uid: 'noa', status: 'pending', date: '2026-12-19' }), bk({ id: 'c', uid: 'noa', status: 'confirmed', date: '2026-12-20' })];
  await tick(w.S, at('2026-12-18', '12:00')); assert.strictEqual(w.titles('dana').filter((t) => /מחר/.test(t)).length, 0);
  w.clear(); await tick(w.S, at('2026-12-18', '13:05'));
  assert.deepStrictEqual(w.titles('dana').filter((t) => /מחר/.test(t)), ['תזכורת לתור מחר 💅']);
  const m = w.sent.find((x) => /מחר/.test(x.title)); assert.ok(m.body.includes('דנה') && m.body.includes('10:30') && m.body.includes('לק ג׳ל'), m.body);
  assert.strictEqual(w.titles('noa').filter((t) => /מחר/.test(t)).length, 0);
  w.clear(); await tick(w.S, at('2026-12-18', '13:15')); await tick(w.S, at('2026-12-18', '18:00')); assert.strictEqual(w.sent.filter((x) => /מחר/.test(x.title)).length, 0);
  w.state.sent = {}; w.state.init = true; w.docs['settings/push'] = { dayBeforeOn: false };
  await tick(w.S, at('2026-12-18', '13:30')); assert.strictEqual(w.sent.filter((x) => /מחר/.test(x.title)).length, 0);
  w.docs['settings/push'] = { dayBeforeText: 'תזכורת {שם} {שעה}' }; w.state.sent = {};
  await tick(w.S, at('2026-12-19', '13:30')); /* שבת: שום משימה */ assert.strictEqual(w.sent.filter((x) => /מחר/.test(x.title)).length, 0);
  /* הגיעה מאוחר (GitHub התעכב) אבל בתוך החלון: עדיין נשלחת */
  w.state.sent = {}; w.clear(); await tick(w.S, at('2026-12-18', '16:40')); assert.strictEqual(w.sent.filter((x) => x.body === 'תזכורת דנה 10:30').length, 1);
  /* אחרי החלון: לא נשלחת */
  w.state.sent = {}; w.clear(); await tick(w.S, at('2026-12-18', '21:00')); assert.strictEqual(w.sent.length, 0);

  /* תזכורת יום לפני לבעלת העסק: סיכום התורים של מחר, ב-17:00 ואילך, פעם אחת, רק אם יש תורים, כבוי בהגדרות */
  w = world(); await tick(w.S, at('2026-12-17', '08:00'));
  w.bookings = [bk({ id: 'o1', status: 'confirmed', date: '2026-12-18', time: '14:00' }), bk({ id: 'o2', uid: 'noa', name: 'נועה', status: 'pending', date: '2026-12-18', time: '10:00' }), bk({ id: 'o3', status: 'cancelled', date: '2026-12-18', time: '12:00' })];
  await tick(w.S, at('2026-12-17', '08:30')); w.clear(); await tick(w.S, at('2026-12-17', '16:50')); assert.strictEqual(w.titles('OWNER').length, 0);
  await tick(w.S, at('2026-12-17', '17:05'));
  const od = w.sent.filter((x) => x.to === 'OWNER'); assert.strictEqual(od.length, 1, JSON.stringify(od));
  assert.ok(/2 תורים/.test(od[0].title), od[0].title);
  assert.strictEqual(od[0].body.split('\n').length, 2, od[0].body);
  assert.ok(od[0].body.startsWith('10:00 · נועה') && od[0].body.includes('ממתין לאישור') && od[0].body.includes('14:00 · דנה כהן') && !od[0].body.includes('12:00'), od[0].body);
  w.clear(); await tick(w.S, at('2026-12-17', '17:20')); await tick(w.S, at('2026-12-17', '19:00')); assert.strictEqual(w.titles('OWNER').length, 0); /* פעם אחת */
  w = world(); await tick(w.S, at('2026-12-17', '08:00')); w.bookings = [bk({ id: 'o1', status: 'confirmed', date: '2026-12-18' })]; w.docs['settings/push'] = { ownerDayOn: false };
  await tick(w.S, at('2026-12-17', '08:30')); w.clear(); await tick(w.S, at('2026-12-17', '17:05')); assert.strictEqual(w.titles('OWNER').length, 0);
  w = world(); await tick(w.S, at('2026-12-17', '08:00')); w.clear(); await tick(w.S, at('2026-12-17', '17:05')); assert.strictEqual(w.titles('OWNER').length, 0); /* אין תורים מחר: לא שולחים */

  /* ממוצע ימים: תורים כל 20 יום, האחרון לפני 19 יום. נשלחת פעם אחת למחזור, ולא ללקוחה עם תור עתידי */
  w = world(); await tick(w.S, at('2026-12-18', '08:00'));
  w.bookings = ['2026-10-20', '2026-11-09', '2026-11-29'].map((d, i) => bk({ id: 'v' + i, status: 'confirmed', date: d }))
    .concat(['2026-11-01', '2026-11-20'].map((d, i) => bk({ id: 'n' + i, uid: 'noa', phone: '0527654321', name: 'נועה', status: 'confirmed', date: d })))
    .concat([bk({ id: 'nf', uid: 'noa', phone: '0527654321', name: 'נועה', status: 'confirmed', date: '2027-01-05' })]);
  await tick(w.S, at('2026-12-18', '10:00')); assert.strictEqual(w.sent.length, 0); /* לפני 11:00 */
  await tick(w.S, at('2026-12-18', '11:10'));
  const av = w.sent.filter((x) => x.title === 'MZ Nails 💅'); assert.strictEqual(av.length, 1); assert.strictEqual(av[0].to, 'dana');
  assert.ok(av[0].body.includes('19 ימים') && av[0].body.includes('כל 20 ימים'), av[0].body);
  w.state.sent = Object.fromEntries(Object.entries(w.state.sent).filter(([k]) => !k.startsWith('job_'))); w.clear();
  await tick(w.S, at('2026-12-19', '11:10')); /* שבת */ assert.strictEqual(w.sent.length, 0);
  await tick(w.S, at('2026-12-20', '11:10')); /* שוב אותו מחזור: לא שוב */ assert.strictEqual(w.sent.filter((x) => x.title === 'MZ Nails 💅').length, 0);
  w.docs['settings/reminder'] = { enabled: false }; w.state.sent = {}; w.clear(); await tick(w.S, at('2026-12-21', '11:10')); assert.strictEqual(w.sent.filter((x) => x.title === 'MZ Nails 💅').length, 0);

  /* לקוחה בלי מכשיר רשום: לא מסומן, ותקבל כשתאשר */
  w = world(); await tick(w.S, at('2026-12-18', '08:00')); delete w.devices.T_dana;
  w.bookings = ['2026-10-20', '2026-11-09', '2026-11-29'].map((d, i) => bk({ id: 'v' + i, status: 'confirmed', date: d }));
  await tick(w.S, at('2026-12-18', '11:10')); assert.strictEqual(w.sent.length, 0);
  w.devices.T_dana = 'dana'; w.state.sent = Object.fromEntries(Object.entries(w.state.sent).filter(([k]) => !k.startsWith('job_')));
  await tick(w.S, at('2026-12-18', '12:00')); assert.strictEqual(w.sent.filter((x) => x.to === 'dana').length, 1);

  /* שעות השבוע: יום ראשון, פעם אחת. ואם לא פורסמו: מעיין מקבלת */
  w = world(); await tick(w.S, at('2026-12-13', '08:00'));
  await tick(w.S, at('2026-12-13', '09:05')); assert.deepStrictEqual(w.titles('OWNER'), ['שעות השבוע לא פורסמו']); assert.strictEqual(w.sent.length, 1);
  w.clear(); w.docs['weeks/2026-12-13'] = { d0: { on: true, open: '13:00', close: '20:00' }, d1: { on: false } };
  w.state.sent = {}; await tick(w.S, at('2026-12-13', '09:15'));
  const wk = w.sent.filter((x) => x.title.startsWith('שעות הפעילות')); assert.strictEqual(wk.length, 3);
  assert.ok(wk[0].body.startsWith('א׳ 13:00–20:00\nב׳ סגור'), wk[0].body);
  w.clear(); await tick(w.S, at('2026-12-13', '15:00')); assert.strictEqual(w.sent.length, 0);
  w.clear(); await tick(w.S, at('2026-12-14', '09:15')); assert.strictEqual(w.sent.length, 0); /* לא ביום שני */

  /* כשל חלקי: שגיאה באחד לא עוצרת את השאר, וסופרת שגיאה */
  w = world(); await tick(w.S, at('2026-12-18', '08:00'));
  w.S.reviewsSince = async () => { throw new Error('boom'); };
  w.bookings.push(bk({ id: 'z' })); const origErr = console.error; console.error = () => {};
  r = await tick(w.S, at('2026-12-18', '08:10')); console.error = origErr;
  assert.strictEqual(r.errors, 1); assert.deepStrictEqual(w.titles('OWNER'), ['בקשת תור חדשה 💅']);

  /* ניקוי מפתחות ישנים */
  w = world(); await tick(w.S, at('2026-10-01', '08:00')); w.state.sent.old = 1; await tick(w.S, at('2026-12-18', '08:00')); assert.strictEqual(w.state.sent.old, undefined);

  console.log('בדיקות המנוע עברו');
})().catch((e) => { console.error(e); process.exit(1); });
