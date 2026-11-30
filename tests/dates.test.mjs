import assert from 'node:assert/strict';
import { todayISO, formatDate, buildStamp, nowStamp, parseAt, formatStamp, tzText, offsetMinutes, atToMs, effTs, localDateOf } from '../app/src/main/assets/www/js/dates.js';

const TUNIS = () => 60;   // جهاز في تونس (UTC+1)

// ختم بتوقيت تونس (UTC+1): 2026-11-28 13:05:09 UTC = 14:05:09 محليًا
const ms = Date.UTC(2026, 10, 28, 13, 5, 9);
const s = buildStamp(ms, 60, 'Africa/Tunis');
assert.deepEqual(s, { date: '2026-11-28', at: '2026-11-28T14:05:09+01:00', tz: 'Africa/Tunis', ts: ms });
// منطقة أخرى (شرق آسيا +05:30): اليوم يتغيّر
assert.equal(buildStamp(Date.UTC(2026, 0, 31, 20, 0, 0), 330, 'Asia/Kolkata').at, '2026-02-01T01:30:00+05:30');
// غرب UTC (نيويورك -05:00): الليل يرجع لليوم السابق
assert.equal(buildStamp(Date.UTC(2026, 0, 1, 2, 3, 4), -300, 'America/New_York').at, '2025-12-31T21:03:04-05:00');
assert.equal(buildStamp(ms, 0, 'UTC').at, '2026-11-28T13:05:09+00:00');

// تحليل
assert.deepEqual(parseAt(s.at), { date: '2026-11-28', time: '14:05:09', offset: '+01:00' });
assert.equal(parseAt('2026-11-28'), null);
assert.equal(parseAt(undefined), null);
assert.equal(parseAt('2026-11-28T14:05:09'), null);          // بلا فرق توقيت: غير صالح

// العرض: السجل القديم (يوم فقط) يبقى كما كان
assert.equal(formatStamp({ date: '2026-03-05' }, TUNIS), '05/03/2026');
assert.equal(formatStamp({ date: '2026-11-28', at: s.at, tz: s.tz }, TUNIS), '28/11/2026 14:05:09');
assert.equal(formatStamp({ date: '2026-11-25', at: s.at }, TUNIS), '25/11/2026 (سُجّل 28/11/2026 14:05:09)');   // بتاريخ سابق
assert.equal(formatStamp(null), '');
assert.equal(tzText({ date: '2026-11-28', at: s.at, tz: 'Africa/Tunis' }), 'Africa/Tunis (UTC+01:00)');
assert.equal(tzText({ date: '2026-11-28', at: s.at }), '(UTC+01:00)');
assert.equal(tzText({ date: '2026-03-05' }), '');

// اللحظة الحالية: صيغة سليمة وتاريخها يطابق todayISO محليًا
const n = nowStamp();
assert.match(n.at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/);
assert.equal(n.date, todayISO(new Date(n.ts)));
assert.equal(parseAt(n.at).date, n.date);
assert.equal(formatDate('2026-11-05'), '05/11/2026');

// ---- عبر المناطق الزمنية ----
assert.equal(offsetMinutes('+01:00'), 60);
assert.equal(offsetMinutes('-05:30'), -330);
assert.equal(offsetMinutes('xx'), 0);
assert.equal(atToMs('2026-11-28T14:05:09+01:00'), ms);                       // أي منطقة ← نفس لحظة UTC
assert.equal(atToMs('2026-11-28T08:05:09-05:00'), ms);
assert.equal(atToMs('2026-11-28T13:05:09+00:00'), ms);
assert.equal(atToMs('2026-11-28'), null);
const NY = () => -300;
const rec = { date: '2026-11-28', at: s.at, tz: 'Africa/Tunis' };               // سُجّلت في تونس 14:05:09
assert.equal(formatStamp(rec, TUNIS), '28/11/2026 14:05:09');
assert.equal(formatStamp(rec, NY), '28/11/2026 08:05:09 (سُجّل 28/11/2026 14:05:09 UTC+01:00)');   // تُترجَم لتوقيت الجهاز
// عبور منتصف الليل: سُجّلت 00:30 يوم 29 في تونس = 18:30 يوم 28 في نيويورك
const late = buildStamp(Date.UTC(2026, 10, 28, 23, 30, 0), 60, 'Africa/Tunis');
assert.equal(late.date, '2026-11-29');
const lateRec = { date: late.date, at: late.at, tz: late.tz };
assert.equal(localDateOf(lateRec, TUNIS), '2026-11-29');
assert.equal(localDateOf(lateRec, NY), '2026-11-28');                          // ما يراه المستخدم هو ما يُصفّى به
assert.equal(formatStamp(lateRec, NY), '28/11/2026 18:30:00 (سُجّل 29/11/2026 00:30:00 UTC+01:00)');
// المُسجَّل بتاريخ سابق والقديم لا يتحركان بتغيّر المنطقة
assert.equal(localDateOf({ date: '2026-11-25', at: s.at }, NY), '2026-11-25');
assert.equal(localDateOf({ date: '2026-03-05' }, NY), '2026-03-05');
// الترتيب بلحظة UTC لا بنصوص التاريخ: ما سُجّل 00:30 يوم 29 بتونس أسبق من 19:00 يوم 28 بنيويورك
const A = { date: '2026-11-29', at: '2026-11-29T00:30:00+01:00' };               // 23:30Z يوم 28
const B = { date: '2026-11-28', at: '2026-11-28T19:00:00-05:00' };               // 00:00Z يوم 29
assert.ok(effTs(A) < effTs(B));
assert.ok(A.date > B.date);                                                      // لو قورنت النصوص لانعكس الترتيب
// المُسجَّل بتاريخ سابق: بداية ذلك اليوم بتوقيت منطقة التسجيل
assert.equal(effTs({ date: '2026-11-25', at: s.at }), Date.UTC(2026, 10, 25) - 60 * 60000);
// القديم: منتصف ليل UTC لتاريخه
assert.equal(effTs({ date: '2026-03-05' }), Date.UTC(2026, 2, 5));
assert.equal(effTs(null), 0);
// تغيير منطقة الجهاز لا يغيّر الترتيب أبدًا
const rows = [A, B, { date: '2026-03-05' }, { date: '2026-11-28', at: '2026-11-28T10:00:00+01:00' }];
const order = (arr) => arr.map(effTs).sort((x, y) => x - y).join();
assert.equal(order(rows), order([...rows].reverse()));

console.log('dates tests OK');
