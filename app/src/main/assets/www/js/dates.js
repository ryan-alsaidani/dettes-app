// التواريخ تُخزَّن نصًّا YYYY-MM-DD (التاريخ المحاسبي) وتُعرض DD/MM/YYYY بأرقام لاتينية.
// المعاملات الجديدة تحمل أيضًا at (لحظة التسجيل بالثواني مع فرق التوقيت، مثل 2026-11-28T14:05:09+01:00)
// وtz (اسم المنطقة الزمنية، مثل Africa/Tunis). السجلات القديمة بلا at/tz وتبقى صالحة كما هي.

const p2 = (n) => String(n).padStart(2, '0');

export function todayISO(d = new Date()) {
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
}

export function formatDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
  return m ? `${m[3]}/${m[2]}/${m[1]}` : '';
}

/** ختم زمني (نقي) من لحظة بالمللي ثانية وفرق التوقيت بالدقائق (شرق UTC موجب) واسم المنطقة. */
export function buildStamp(ms, offsetMin, tz = '') {
  const l = new Date(ms + offsetMin * 60000);
  const date = `${l.getUTCFullYear()}-${p2(l.getUTCMonth() + 1)}-${p2(l.getUTCDate())}`;
  const time = `${p2(l.getUTCHours())}:${p2(l.getUTCMinutes())}:${p2(l.getUTCSeconds())}`;
  const a = Math.abs(offsetMin);
  const off = `${offsetMin < 0 ? '-' : '+'}${p2(Math.floor(a / 60))}:${p2(a % 60)}`;
  return { date, at: `${date}T${time}${off}`, tz, ts: ms };
}

/** ختم اللحظة الحالية بتوقيت الجهاز ومنطقته. */
export function nowStamp(ms = Date.now()) {
  let tz = '';
  try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) { /* اختياري */ }
  return buildStamp(ms, -new Date(ms).getTimezoneOffset(), tz);
}

const AT_RE = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})([+-]\d{2}:\d{2})$/;

export function parseAt(at) {
  const m = AT_RE.exec(at || '');
  return m ? { date: m[1], time: m[2], offset: m[3] } : null;
}

// ============================================================ الوقت عبر المناطق
// المبدأ: اللحظة الحقيقية (UTC) هي المرجع الوحيد للترتيب والمقارنة، فلا يتأثر شيء بتغيّر الدولة أو توقيت الجهاز.
//  • at يحمل لحظة التسجيل مع فرق منطقة التسجيل، فيُستخرج منه UTC بدقة (atToMs).
//  • للعرض والتصفية: تُترجَم اللحظة إلى توقيت الجهاز الحالي، فيرى المستخدم وقته المحلي.
//  • التاريخ المحاسبي date يبقى كما كتبه المستخدم إن سجّل بتاريخ سابق (لا يتحرك بتغيّر المنطقة).
//  • السجلات القديمة (date فقط، بلا at) تُعامَل بتاريخها كما هو، ولا يضيع منها شيء.

const deviceOffsetAt = (ms) => -new Date(ms).getTimezoneOffset();

/** «+01:00» → 60 ، «-05:30» → -330 */
export function offsetMinutes(off) {
  const m = /^([+-])(\d{2}):(\d{2})$/.exec(off || '');
  return m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0;
}

/** لحظة UTC (مللي ثانية) من at. null إن لم يوجد. */
export function atToMs(at) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})([+-]\d{2}:\d{2})$/.exec(at || '');
  if (!m) return null;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) - offsetMinutes(m[7]) * 60000;
}

const dayStartUtc = (iso) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : 0;
};

/** سُجّلت بتاريخها الفعلي (لا بتاريخ سابق اختاره المستخدم)؟ */
const recordedOnOwnDate = (rec) => { const p = parseAt(rec && rec.at); return !!p && p.date === rec.date; };

/** لحظة UTC المعتمدة للترتيب: اللحظة الفعلية، أو بداية اليوم المحاسبي (بتوقيت التسجيل) للمُسجَّل بتاريخ سابق، أو منتصف ليل UTC للقديم. */
export function effTs(rec) {
  if (!rec) return 0;
  const p = parseAt(rec.at);
  if (p) {
    if (p.date === rec.date) return atToMs(rec.at);
    return dayStartUtc(rec.date) - offsetMinutes(p.offset) * 60000;
  }
  return dayStartUtc(rec.date) || rec.createdAt || 0;
}

const fmtLocal = (ms, off) => {
  const l = new Date(ms + off * 60000);
  return {
    date: `${l.getUTCFullYear()}-${p2(l.getUTCMonth() + 1)}-${p2(l.getUTCDate())}`,
    time: `${p2(l.getUTCHours())}:${p2(l.getUTCMinutes())}:${p2(l.getUTCSeconds())}`,
  };
};

/** تاريخ المعاملة كما يراه الجهاز الحالي (للعرض والتصفية). المُسجَّل بتاريخ سابق والقديم يبقيان بتاريخهما. */
export function localDateOf(rec, offsetFn = deviceOffsetAt) {
  if (!rec) return '';
  if (recordedOnOwnDate(rec)) {
    const ms = atToMs(rec.at);
    return fmtLocal(ms, offsetFn(ms)).date;
  }
  return rec.date;
}

/**
 * تاريخ المعاملة للعرض بتوقيت الجهاز الحالي: «28/11/2026 14:05:09».
 * إن اختلفت منطقة التسجيل عن منطقة الجهاز يُذكر وقت التسجيل الأصلي. المُسجَّل بتاريخ سابق: «25/11/2026 (سُجّل ...)».
 * السجلات القديمة (بلا at): التاريخ فقط.
 */
export function formatStamp(rec, offsetFn = deviceOffsetAt) {
  if (!rec) return '';
  const p = parseAt(rec.at);
  if (!p) return formatDate(rec.date);
  const ms = atToMs(rec.at);
  const here = fmtLocal(ms, offsetFn(ms));
  if (p.date !== rec.date) return formatDate(rec.date) + ' (سُجّل ' + formatDate(here.date) + ' ' + here.time + ')';
  const base = formatDate(here.date) + ' ' + here.time;
  return offsetFn(ms) === offsetMinutes(p.offset) ? base : base + ' (سُجّل ' + formatDate(p.date) + ' ' + p.time + ' UTC' + p.offset + ')';
}

/** المنطقة الزمنية للمعاملة: «Africa/Tunis (UTC+01:00)» أو «» للسجلات القديمة. */
export function tzText(rec) {
  const p = parseAt(rec && rec.at);
  if (!p) return '';
  return (rec.tz ? rec.tz + ' ' : '') + '(UTC' + p.offset + ')';
}

/** منطقة الجهاز الحالية للعرض: «Africa/Tunis (UTC+01:00)». */
export function deviceZoneText(ms = Date.now()) {
  const st = nowStamp(ms);
  return (st.tz ? st.tz + ' ' : '') + '(UTC' + parseAt(st.at).offset + ')';
}
