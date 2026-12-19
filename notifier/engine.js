'use strict';
/* מנוע ההתראות. לא תלוי ב-Firebase: מקבל "מחסן" (S) שמביא נתונים ושולח, ולכן אפשר לבדוק אותו בלי רשת.
   כל הרצה (כל 10 דקות) בודקת מה השתנה מאז הפעם הקודמת, שולחת מה שצריך, ושומרת מצב ב-pushState/main כדי לא לשלוח פעמיים. */
const L = require('./lib');

const SITE = 'https://mz-nails.web.app';
const QUIET_FROM = 7 * 60, QUIET_TO = 23 * 60; // לא שולחים בלילה (שעון ישראל)
/* משימות לפי שעון. רצות בפעם הראשונה שההרצה נופלת בחלון, גם אם GitHub התעכב */
const JOBS = [
  { name: 'daybefore', from: 13 * 60, to: 20 * 60 },          // תזכורת לתורים של מחר, מ-13:00
  { name: 'avg', from: 11 * 60, to: 20 * 60 },                // "הגיע הזמן לקבוע תור", מ-11:00
  { name: 'weekly', from: 9 * 60, to: 20 * 60, dow: 0 },      // שעות השבוע, יום ראשון מ-09:00
];

function hash(s) { let h = 5381; for (const c of String(s)) h = ((h << 5) + h + c.charCodeAt(0)) >>> 0; return h.toString(36); }
const when = (date, time) => L.fmtDate(date) + ' בשעה ' + time;

async function tick(S, now, opts) {
  now = now || new Date(); opts = opts || {};
  const il = L.nowIL(now), today = il.date, dayNum = Math.floor(now.getTime() / 864e5);
  if (!opts.force && (il.minutes < QUIET_FROM || il.minutes >= QUIET_TO)) return { skipped: 'quiet hours' };

  const st = (await S.loadState()) || {};
  st.sent = st.sent || {}; st.bk = st.bk || {};
  const first = !st.init; // הרצה ראשונה: רק מתעדים מה שקיים, בלי להציף התראות על תורים ישנים
  const snapshot = JSON.stringify(st);
  const sp = (await S.getDoc('settings/push')) || {};
  const cfg = { dayBeforeOn: sp.dayBeforeOn !== false, dayBeforeText: sp.dayBeforeText || L.DEF_DAYBEFORE, weeklyOn: sp.weeklyOn !== false, ownerOn: sp.ownerOn !== false, ownerDigestOn: sp.ownerDigestOn !== false };
  const out = { owner: 0, customers: 0, errors: 0, first };
  const has = (k) => st.sent[k] != null, mark = (k) => { st.sent[k] = dayNum; };

  const toOwner = async (n) => { const r = await S.sendTo(await S.ownerTokens(), Object.assign({ url: SITE + '/#admin' }, n)); out.owner += r.sent; return r; };
  const toUids = async (uids, n) => { const r = await S.sendTo(await S.tokensForUids(uids), Object.assign({ url: SITE + '/#me' }, n)); out.customers += r.sent; return r; };
  const toAll = async (n) => { const r = await S.sendTo(await S.allCustomerTokens(), Object.assign({ url: SITE + '/' }, n)); out.customers += r.sent; return r; };
  const guard = async (name, fn) => { try { await fn(); } catch (e) { out.errors++; console.error('[' + name + ']', e && e.stack || e); } };

  try {
    /* ---- תורים: חדש / אושר / בוטל / הועבר ---- */
    await guard('bookings', async () => {
      const list = await S.bookingsFrom(L.addDays(today, -1));
      const seen = {};
      for (const b of list) {
        seen[b.id] = 1;
        const cur = [b.status || '', b.date, b.time, b.cancelledAt ? 1 : 0];
        const prev = st.bk[b.id];
        if (!prev) {
          if (!first && b.status === 'pending' && cfg.ownerOn) await toOwner({ title: 'בקשת תור חדשה 💅', body: `${b.name} · ${b.svcName}\n${when(b.date, b.time)}`, tag: 'owner-booking' });
        } else if (prev.join('|') !== cur.join('|')) {
          const was = when(prev[1], prev[2]);
          if (prev[0] !== 'cancelled' && cur[0] === 'cancelled') {
            if (cur[3]) { if (cfg.ownerOn) await toOwner({ title: 'תור בוטל', body: `${b.name} · ${b.svcName}\n${was}`, tag: 'owner-booking' }); } // הלקוחה ביטלה (רק היא כותבת cancelledAt)
            else if (b.uid) await toUids([b.uid], { title: 'התור שלך בוטל', body: `התור ב${was} בוטל. אפשר לקבוע תור חדש באתר.`, tag: 'booking-' + b.id });
          } else if (prev[0] !== 'confirmed' && cur[0] === 'confirmed') {
            if (b.uid) await toUids([b.uid], { title: 'התור שלך אושר ✅', body: `${b.svcName}\n${when(b.date, b.time)}`, tag: 'booking-' + b.id });
          }
          if ((prev[1] !== cur[1] || prev[2] !== cur[2]) && cur[0] !== 'cancelled' && cfg.ownerOn)
            await toOwner({ title: 'תור שונה', body: `${b.name} · ${b.svcName}\nמ-${was}\nל-${when(b.date, b.time)}`, tag: 'owner-booking' });
        }
        st.bk[b.id] = cur;
      }
      Object.keys(st.bk).forEach((id) => { if (!seen[id]) delete st.bk[id]; });
    });

    /* ---- ביקורת חדשה ---- */
    await guard('reviews', async () => {
      const since = new Date(now.getTime() - 3 * 864e5).toISOString();
      for (const r of await S.reviewsSince(since)) {
        const k = 'rev_' + r.id + '_' + r.created;
        if (has(k)) continue;
        if (!first && cfg.ownerOn) await toOwner({ title: 'ביקורת חדשה ' + '⭐'.repeat(Math.max(1, Math.min(5, r.stars | 0))), body: `${r.name}: ${r.text}`, tag: 'owner-review' });
        mark(k);
      }
    });

    /* ---- הודעה שפורסמה בלשונית "הודעה" ---- */
    await guard('announcement', async () => {
      const a = await S.getDoc('settings/announcement');
      if (!a || !a.text) return;
      const k = 'ann_' + hash(a.text + '|' + (a.from || ''));
      if (has(k)) return;
      if (a.from && a.from > today) return; // מתוזמנת לעתיד: תישלח כשהיום יגיע
      if (!first && !(a.to && a.to < today)) await toAll({ title: 'עדכון מהסטודיו 💅', body: a.text, tag: 'announcement' });
      mark(k);
    });

    /* ---- התראות מותאמות שנכתבו בלשונית "התראות" ---- */
    await guard('outbox', async () => {
      for (const m of await S.pendingOutbox()) {
        const title = String(m.title || '').trim().slice(0, 60), body = String(m.body || '').trim().slice(0, 300);
        if (!title || !body) { await S.updateDoc('outbox/' + m.id, { status: 'error', error: 'חסר כותרת או טקסט' }); continue; }
        const tokens = m.audience === 'client' ? await S.tokensForUids(Array.isArray(m.uids) ? m.uids.slice(0, 20) : []) : await S.allCustomerTokens();
        const r = tokens.length ? await S.sendTo(tokens, { title, body, url: SITE + '/', tag: 'custom-' + m.id }) : { sent: 0, failed: 0 };
        out.customers += r.sent;
        await S.updateDoc('outbox/' + m.id, { status: 'done', sent: r.sent, failed: r.failed, devices: tokens.length, doneAt: new Date().toISOString() });
      }
    });

    /* ---- משימות לפי שעון ---- */
    const dow = L.dayOfWeek(today);
    for (const job of JOBS) {
      if (dow === 6 || (job.dow != null && job.dow !== dow)) continue; // לא בשבת
      if (il.minutes < job.from || il.minutes >= job.to) continue;
      const jk = 'job_' + job.name + '_' + today;
      if (has(jk)) continue;
      await guard(job.name, async () => {
        if (job.name === 'daybefore') {
          const tomorrow = L.addDays(today, 1), list = await S.bookingsOn(tomorrow);
          /* תזכורת ללקוחות */
          if (cfg.dayBeforeOn) for (const b of list) {
            const k = `db_${b.id}_${b.date}_${b.time}`;
            if (b.status !== 'confirmed' || !b.uid || has(k)) continue;
            const r = await toUids([b.uid], { title: 'תזכורת לתור מחר 💅', body: L.fill(cfg.dayBeforeText, { 'שם': L.firstName(b.name), 'שעה': b.time, 'טיפול': b.svcName, 'תאריך': L.fmtDate(b.date) }), tag: 'daybefore-' + b.id });
            if (r.sent) mark(k);
          }
          /* סיכום יומי למעיין: התורים של מחר. בשישי גם של יום ראשון */
          if (cfg.ownerDigestOn) {
            const days = [[tomorrow, list, 'מחר']];
            if (dow === 5) days.push([L.addDays(today, 2), await S.bookingsOn(L.addDays(today, 2)), 'ביום ראשון']);
            for (const [date, bs, label] of days) {
              const k = 'digest_' + date;
              const act = bs.filter((b) => b.status !== 'cancelled').sort((x, y) => (x.time < y.time ? -1 : 1));
              if (has(k) || !act.length) continue;
              await toOwner({
                title: `${label} יש לך ${act.length === 1 ? 'תור אחד' : act.length + ' תורים'} 💅`,
                body: act.map((b) => `${b.time} ${b.name} · ${b.svcName}${b.status === 'pending' ? ' (ממתין לאישור)' : ''}`).join('\n'),
                tag: 'owner-digest',
              });
              mark(k);
            }
          }
        } else if (job.name === 'avg') {
          const rc = L.remCfg(await S.getDoc('settings/reminder'));
          if (rc.enabled) {
            const groups = {};
            for (const b of await S.allBookings()) {
              const k = L.waNum(b.phone); if (!k) continue;
              const g = groups[k] || (groups[k] = { name: b.name, list: [], uids: new Set(), newest: '' });
              g.list.push(b); if (b.uid) g.uids.add(b.uid);
              if ((b.created || '') >= g.newest) { g.newest = b.created || ''; g.name = b.name; }
            }
            for (const k of Object.keys(groups)) {
              const g = groups[k], s = L.visitStats(g.list, today);
              if (!L.remDue(s, rc)) continue;
              const key = `avg_${k}_${s.last}`; if (has(key)) continue; // פעם אחת לכל מחזור
              const tokens = await S.tokensForUids(Array.from(g.uids));
              if (!tokens.length) continue; // אין מכשיר רשום, ייבדק שוב מחר
              const r = await S.sendTo(tokens, { title: 'MZ Nails 💅', body: L.remMsg(g.name, s, rc), url: SITE + '/#book', tag: 'avg-reminder' });
              out.customers += r.sent; if (r.sent) mark(key);
            }
          }
        } else if (job.name === 'weekly' && cfg.weeklyOn) {
          const ws = L.weekStart(today), w = await S.getDoc('weeks/' + ws);
          if (!w) { if (!has('wkmiss_' + ws)) { await toOwner({ title: 'שעות השבוע לא פורסמו', body: 'עוד לא פרסמת שעות פעילות לשבוע הזה, ולקוחות לא יכולות לקבוע תור. לניהול > שעות.', tag: 'owner-weekly' }); mark('wkmiss_' + ws); } }
          else if (!has('wk_' + ws)) { await toAll({ title: 'שעות הפעילות לשבוע הזה 💅', body: L.weekLines(w).join('\n'), url: SITE + '/#book', tag: 'weekly-hours' }); mark('wk_' + ws); }
        }
        mark(jk);
      });
    }
  } finally {
    st.init = true;
    Object.keys(st.sent).forEach((k) => { if (dayNum - st.sent[k] > 60) delete st.sent[k]; });
    if (JSON.stringify(st) !== snapshot) await S.saveState(st);
  }
  return out;
}

module.exports = { tick, JOBS };
