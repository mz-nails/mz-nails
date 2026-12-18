'use strict';
/* בדיקות ללוגיקה (node test.js). לא צריך רשת */
const L = require('./lib');
const assert = require('assert');
const b = (date, status = 'confirmed') => ({ date, status });

// ימים ושבועות
assert.strictEqual(L.addDays('2026-12-31', 1), '2027-01-01');
assert.strictEqual(L.weekStart('2026-12-18'), '2026-12-13'); // שישי -> ראשון
assert.strictEqual(L.weekStart('2026-12-13'), '2026-12-13');
assert.strictEqual(L.weekStart('2026-12-19'), '2026-12-13'); // שבת
assert.strictEqual(L.dayOfWeek('2026-12-19'), 6);
assert.strictEqual(L.daysBetween('2026-11-01', '2026-12-01'), 30);
// תאריך בשעון ישראל, גם כשב-UTC עדיין יום קודם
assert.strictEqual(L.todayIL(new Date('2026-12-17T22:30:00Z')), '2026-12-18');

// ממוצע: תורים כל 20 יום, האחרון לפני 18 יום, lead 2 -> 19 >= 20-2 -> מגיעה תזכורת
const today = '2026-12-18';
let st = L.visitStats([b('2026-10-20'), b('2026-11-09'), b('2026-11-29')], today);
assert.strictEqual(st.n, 3); assert.strictEqual(st.avg, 20); assert.strictEqual(st.since, 19);
const cfg = L.remCfg(null);
assert.strictEqual(L.remDue(st, cfg), true);
// יום קודם (17) עדיין לא
assert.strictEqual(L.remDue(L.visitStats([b('2026-10-20'), b('2026-11-09'), b('2026-12-02')], today), cfg), false);
// תור עתידי חוסם
st = L.visitStats([b('2026-10-20'), b('2026-11-09'), b('2026-11-29'), b('2026-12-25', 'pending')], today);
assert.strictEqual(L.remDue(st, cfg), false);
// ביקור אחד: ברירת מחדל 21, lead 2 -> אחרי 19 ימים
st = L.visitStats([b('2026-11-29')], today); assert.strictEqual(st.avg, null); assert.strictEqual(st.since, 19);
assert.strictEqual(L.remDue(st, cfg), true);
// תורים שבוטלו/ממתינים לא נספרים; כבויה
assert.strictEqual(L.visitStats([b('2026-11-01', 'cancelled'), b('2026-11-02', 'pending')], today).n, 0);
assert.strictEqual(L.remDue(L.visitStats([b('2026-11-29')], today), L.remCfg({ enabled: false })), false);
// נוסח
const msg = L.remMsg('דנה כהן', L.visitStats([b('2026-10-20'), b('2026-11-09'), b('2026-11-29')], today), cfg);
assert.ok(msg.includes('היי דנה') && msg.includes('19 ימים') && msg.includes('כל 20 ימים'), msg);
// שעות שבוע
const w = { d0: { on: true, open: '13:00', close: '20:00' }, d6: { on: false } };
const lines = L.weekLines(w);
assert.strictEqual(lines.length, 7); assert.strictEqual(lines[0], 'א׳ 13:00–20:00'); assert.strictEqual(lines[1], 'ב׳ סגור');
assert.strictEqual(L.weekLines(null), null);
// טלפון, חלוקה
assert.strictEqual(L.waNum('050-123 4567'), '972501234567');
assert.deepStrictEqual(L.chunk([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
console.log('כל הבדיקות עברו');
