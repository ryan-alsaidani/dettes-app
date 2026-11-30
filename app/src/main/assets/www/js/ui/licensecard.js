import { h, toast, sheet, fill } from './dom.js';
import { licenseStatus, getDeviceCode, applyKey, EXPIRED_MESSAGE, LicenseError, formatRemaining, formatGrace, GRACE_DAYS } from '../license.js';
import { hasShare, shareText } from '../bridge.js';
import { formatDate, todayISO } from '../dates.js';
import { getSetting, setSetting } from '../settings.js';

/** التطبيق غير مقفل (فترة سارية أو في مهلة التجديد). */
export const licenseActive = () => licenseStatus().unlocked;
/** الطباعة (الفواتير وكشوف الحساب) متاحة: فترة تجربة أو اشتراك سارية. */
export const printAllowed = () => licenseStatus().canPrint;

/** يعيد رسم الشاشة الحالية. */
export const refreshView = () => window.dispatchEvent(new Event('hashchange'));

export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch (e) { /* احتياط أدناه */ }
  try {
    const ta = h('textarea', { style: 'position:fixed;opacity:0' });
    ta.value = text;
    document.body.append(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch (e) { return false; }
}

const activatedText = (r) => (r.kind === 'trial' ? 'تم تفعيل الفترة التجريبية: ' : 'تم تفعيل الاشتراك: ') + r.days + ' يومًا';

/** نافذة التجديد/التفعيل: رمز الجهاز (إرسال/نسخ) ثم إدخال المفتاح. */
export async function openRenew(onDone = refreshView) {
  let code;
  try { code = await getDeviceCode(); } catch (e) { toast('تعذّر توليد رمز الجهاز'); return; }
  const keyInput = h('textarea', { class: 'input area', dir: 'ltr', placeholder: 'ألصق المفتاح هنا', spellcheck: 'false' });
  const err = h('p', { class: 'err' });
  const s = sheet([
    h('h2', { class: 'sheet-title' }, 'تجديد الاشتراك'),
    h('p', { class: 'dim small' }, '١) أرسل رمز جهازك إلى المسؤول:'),
    h('div', { class: 'codebox' }, code),
    h('div', { class: 'btn-row' },
      hasShare() ? h('button', { class: 'btn', onClick: () => shareText('رمز جهازي لتجديد دفتر الديون:\n' + code) }, 'إرسال الرمز') : null,
      h('button', { class: 'btn ghost', onClick: async () => toast((await copyText(code)) ? 'تم نسخ الرمز' : 'تعذّر النسخ') }, 'نسخ')),
    h('p', { class: 'dim small' }, '٢) ألصق المفتاح الذي وصلك:'),
    keyInput, err,
    h('div', { class: 'btn-row' },
      h('button', { class: 'btn ok', onClick: async () => {
        err.textContent = '';
        if (!keyInput.value.trim()) { err.textContent = 'ألصق المفتاح أولًا.'; return; }
        try {
          const r = await applyKey(keyInput.value);
          s.close();
          toast(activatedText(r));
          onDone();
        } catch (e) {
          err.textContent = e instanceof LicenseError ? e.message : 'تعذّر التفعيل.';
        }
      } }, 'تفعيل'),
      h('button', { class: 'btn ghost', onClick: () => s.close() }, 'إغلاق')),
  ]);
}

/** مقفل؟ (لا تُستعمل عمليًا: الشاشة المغلقة تحجب كل شيء) */
export function needActive() {
  if (licenseActive()) return Promise.resolve(true);
  refreshView();
  return Promise.resolve(false);
}

/** الطباعة تحتاج فترة سارية. وإلا نافذة تشرح الوضع (والمهلة المتبقية) مع زر التجديد. */
export function needPrint() {
  if (printAllowed()) return Promise.resolve(true);
  const st = licenseStatus();
  return new Promise(resolve => {
    const s = sheet([
      h('p', { class: 'sheet-text' }, EXPIRED_MESSAGE + (st.inGrace ? ' المتبقي من مهلة التجديد: ' + formatGrace(st.graceMsLeft) + '.' : '')),
      h('button', { class: 'btn', onClick: () => { s.close(); resolve(false); openRenew(); } }, 'التجديد'),
      h('button', { class: 'btn ghost', onClick: () => { s.close(); resolve(false); } }, 'حسنًا'),
    ]);
  });
}

/** بطاقة الاشتراك: المدة المتبقية، أو إنذار المهلة بعد انتهاء الاشتراك، مع زر «التجديد». */
export function licenseCard() {
  const st = licenseStatus();
  let cls, title, sub, num, unit;
  if (st.periodActive) {
    cls = st.daysLeft <= 7 ? 'low' : 'okay';
    title = st.trial ? 'فترة تجريبية' : 'الاشتراك';
    sub = 'ينتهي في ' + formatDate(todayISO(new Date(st.expiresAt)));
    ({ num, unit } = formatRemaining(st.daysLeft));
  } else if (st.inGrace) {
    cls = 'expired';
    title = 'انتهى الاشتراك';
    sub = 'لقد انتهى الاشتراك. لديك مهلة ' + formatGrace(st.graceMsLeft) + ' لتجديده قبل إغلاق التطبيق. الطباعة متوقفة حتى التجديد.';
    num = String(st.graceDaysLeft);
    unit = st.graceDaysLeft === 1 ? 'يوم مهلة' : 'أيام مهلة';
  } else {
    cls = 'expired'; title = 'التطبيق مقفل'; sub = 'فعّله بمفتاح من المسؤول.'; num = null; unit = '';
  }
  return h('div', { class: 'card lic ' + cls },
    h('div', { class: 'lic-main' },
      h('div', null,
        h('div', { class: 'lic-title' }, title),
        h('div', { class: 'dim small', style: 'line-height:1.8' }, sub)),
      num !== null ? h('div', { class: 'lic-days' },
        h('span', { class: 'lic-num' }, num),
        h('span', { class: 'dim small' }, unit)) : null),
    h('button', { class: 'btn lic-btn', onClick: () => openRenew() }, 'التجديد'));
}

/**
 * الشاشة المغلقة: لا يمرّ منها المستخدم إلى التطبيق إلا بمفتاح.
 * تظهر عند أول تشغيل (أو بعد حذف التطبيق وإعادة تنزيله)، وعند انتهاء التجربة، وعند انتهاء مهلة تجديد الاشتراك.
 */
export async function renderLock(root) {
  const st = licenseStatus();
  const texts = {
    none: ['تفعيل التطبيق', 'مرحبًا! لا يعمل هذا التطبيق إلا بمفتاح تفعيل. اكتب اسم مكتبتك ثم أرسل رمز جهازك إلى المسؤول ليرسل لك مفتاح الفترة التجريبية.'],
    trial: ['انتهت الفترة التجريبية', 'لمتابعة استعمال التطبيق أرسل رمز جهازك إلى المسؤول لتحصل على مفتاح الاشتراك. بياناتك محفوظة كما هي.'],
    grace: ['انتهت مهلة التجديد', 'انتهى الاشتراك وانقضت مهلة التجديد (' + GRACE_DAYS + ' يومًا). أرسل رمز جهازك إلى المسؤول لتحصل على مفتاح الاشتراك. بياناتك محفوظة كما هي وستجدها بعد التفعيل.'],
  };
  const [title, body] = texts[st.lockReason] || texts.none;

  const nameIn = h('input', { class: 'input', placeholder: 'اسم المكتبة', value: await getSetting('shopName', '') });
  const phoneIn = h('input', { class: 'input', inputmode: 'tel', placeholder: 'هاتف المكتبة (اختياري)', value: await getSetting('shopPhone', '') });
  const codeBox = h('div', { class: 'codebox' });
  const keyInput = h('textarea', { class: 'input area', dir: 'ltr', placeholder: 'ألصق مفتاح التفعيل هنا', spellcheck: 'false' });
  const err = h('p', { class: 'err' });

  async function saveShop() {
    await setSetting('shopName', nameIn.value.trim());
    await setSetting('shopPhone', phoneIn.value.trim());
    codeBox.textContent = await getDeviceCode(); // الرمز يحمل اسم المكتبة وهاتفها ليعرفك المسؤول
    return codeBox.textContent;
  }
  nameIn.addEventListener('change', saveShop);
  phoneIn.addEventListener('change', saveShop);

  fill(root, h('div', { class: 'lockwrap', id: 'lockscreen' },
    h('div', { class: 'lock-icon' }, '🔒'),
    h('h1', { class: 'title center' }, title),
    h('p', { class: 'dim center', style: 'line-height:1.9' }, body),
    h('div', { class: 'card' },
      h('label', { class: 'lbl' }, 'اسم المكتبة'), nameIn,
      h('label', { class: 'lbl' }, 'هاتف المكتبة'), phoneIn,
      h('p', { class: 'dim small' }, 'رمز جهازك (يحمل اسم مكتبتك وهاتفها ليعرفك المسؤول):'),
      codeBox,
      h('div', { class: 'btn-row' },
        hasShare() ? h('button', { class: 'btn', onClick: async () => shareText('رمز جهازي لتفعيل دفتر الديون:\n' + await saveShop()) }, 'إرسال الرمز') : null,
        h('button', { class: 'btn ghost', onClick: async () => toast((await copyText(await saveShop())) ? 'تم نسخ الرمز' : 'تعذّر النسخ') }, 'نسخ'))),
    h('div', { class: 'card' },
      h('p', { class: 'dim small' }, 'بعد أن يصلك المفتاح ألصقه هنا:'),
      keyInput, err,
      h('button', { class: 'btn ok', onClick: async () => {
        err.textContent = '';
        if (!keyInput.value.trim()) { err.textContent = 'ألصق المفتاح أولًا.'; return; }
        try {
          const r = await applyKey(keyInput.value);
          toast(activatedText(r));
          refreshView();
        } catch (e) { err.textContent = e instanceof LicenseError ? e.message : 'تعذّر التفعيل.'; }
      } }, 'تفعيل'))));
  codeBox.textContent = await getDeviceCode();
}
