'use strict';
/* לוגיקה טהורה (בלי Firebase), כדי שאפשר לבדוק אותה בלי רשת.
   החישובים כאן זהים לאלה שבאתר (visitStats / remDue / remMsg) כדי שההתראה והאיזור האישי יסכימו. */

const TZ = 'Asia/Jerusalem';
const DOW = ['א׳', 'ב׳', 'ג׳', 'ד׳', 'ה׳', 'ו׳', 'ש׳'];

const DEF_REM = 'היי {שם} 💅\nעברו {ימים} ימים מהתור האחרון שלך, ובדרך כלל את מגיעה כל {ממוצע} ימים. רוצה לקבוע תור חדש?';
const DEF_REM1 = 'היי {שם} 💅\nעברו {ימים} ימים מהתור האחרון שלך. רוצה לקבוע תור חדש?';
const DEF_DAYBEFORE = '{שם}, מחר בשעה {שעה} יש לך תור ({טיפול}). מחכה לך! מעיין';

/* תאריכים כמחרוזת YYYY-MM-DD, בלי תלות באזור הזמן של השרת */
function utc(ds) { const p = String(ds).split('-').map(Number); return Date.UTC(p[0], p[1] - 1, p[2]); }
function addDays(ds, n) { return new Date(utc(ds) + n * 864e5).toISOString().slice(0, 10); }
function dayOfWeek(ds) { return new Date(utc(ds)).getUTCDay(); }
function weekStart(ds) { return addDays(ds, -dayOfWeek(ds)); }
function daysBetween(a, b) { return Math.round((utc(b) - utc(a)) / 864e5); }
function todayIL(now) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now || new Date());
}
/* התאריך והשעה (בדקות מחצות) עכשיו בישראל */
function nowIL(now) {
  const d = now || new Date();
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d);
  const h = +parts.find((p) => p.type === 'hour').value, m = +parts.find((p) => p.type === 'minute').value;
  return { date: todayIL(d), minutes: h * 60 + m };
}
function fmtDate(ds) {
  return new Date(utc(ds)).toLocaleDateString('he-IL', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
}
function waNum(p) { let d = String(p || '').replace(/\D/g, ''); if (d.charAt(0) === '0') d = '972' + d.slice(1); return d; }
function firstName(n) { return String(n || '').trim().split(/\s+/)[0] || ''; }
function fill(tpl, vars) {
  let s = String(tpl);
  Object.keys(vars).forEach((k) => { s = s.split('{' + k + '}').join(vars[k] == null ? '' : String(vars[k])); });
  return s;
}

/* סטטיסטיקה של לקוחה לפי התורים המאושרים שלה שכבר היו (זהה ל-visitStats באתר) */
function visitStats(list, today) {
  const seen = {}, ds = [], gaps = [];
  list.forEach((b) => { if (b.status === 'confirmed' && b.date <= today && !seen[b.date]) { seen[b.date] = 1; ds.push(b.date); } });
  ds.sort();
  for (let i = 1; i < ds.length; i++) gaps.push(daysBetween(ds[i - 1], ds[i]));
  const last = ds.length ? ds[ds.length - 1] : null;
  return {
    n: ds.length,
    last,
    avg: gaps.length ? Math.round(gaps.reduce((x, y) => x + y, 0) / gaps.length) : null,
    since: last ? daysBetween(last, today) : null,
    upcoming: list.some((b) => b.status !== 'cancelled' && b.date >= today),
  };
}
function remCfg(c) {
  c = c || {};
  return {
    enabled: c.enabled !== false,
    defaultDays: +c.defaultDays || 21,
    lead: c.lead == null ? 2 : +c.lead,
    text: c.text || DEF_REM,
    textFirst: c.textFirst || DEF_REM1,
  };
}
function remDue(st, cfg) {
  if (!cfg.enabled || !st.n || st.upcoming) return false;
  return st.since >= Math.max(7, st.avg || cfg.defaultDays) - cfg.lead;
}
function remMsg(name, st, cfg) {
  return fill(st.avg ? cfg.text : cfg.textFirst, {
    'שם': firstName(name), 'ימים': st.since, 'ממוצע': st.avg || cfg.defaultDays, 'תאריך': st.last ? fmtDate(st.last) : '',
  });
}

/* שעות השבוע מתוך מסמך weeks/{יום ראשון}. מחזיר null אם השבוע לא פורסם */
function weekLines(w) {
  if (!w) return null;
  const out = [];
  for (let i = 0; i < 7; i++) {
    const d = w['d' + i];
    out.push(DOW[i] + ' ' + (d && d.on ? d.open + '–' + d.close : 'סגור'));
  }
  return out;
}

/* מחלקת מערך לחתיכות */
function chunk(a, n) { const r = []; for (let i = 0; i < a.length; i += n) r.push(a.slice(i, i + n)); return r; }

module.exports = {
  TZ, DOW, DEF_REM, DEF_REM1, DEF_DAYBEFORE,
  addDays, dayOfWeek, weekStart, daysBetween, todayIL, nowIL, fmtDate, waNum, firstName, fill,
  visitStats, remCfg, remDue, remMsg, weekLines, chunk,
};
