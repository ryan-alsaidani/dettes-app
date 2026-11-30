// الترخيص بمفاتيح موقَّعة (ECDSA P-256) لا يمكن تزويرها دون المفتاح الخاص.
//
// الأنظمة (regime):
//   none  : تطبيق جديد/محذوف وأُعيد تنزيله. مقفل حتى يُدخَل أول مفتاح.
//   trial : فترة تجريبية. عند انتهائها يُقفل التطبيق بشاشة التفعيل.
//   paid  : اشتراك. عند انتهائه تبدأ «مهلة تجديد» (GRACE_DAYS يومًا): يعمل التطبيق وتتعطّل الطباعة فقط مع إنذار،
//           ثم يُقفل بعد المهلة كالتجربة. وفي كل مرة ينتهي فيها اشتراك فعلي تبدأ مهلة جديدة.
// مفتاح «اشتراك» يُضاف إلى ما بقي من التجربة (أو الاشتراك)، فإن انتهى كله فتبدأ المدة من الآن (أيام المهلة لا تُحتسب).
// الحالة تُحفظ في settings تحت lic_state (ولا تدخل النسخ الاحتياطية ولا يغيّرها الاسترجاع).
import * as db from './db.js';
import { PUBLIC_JWK } from './license-key.js';
import { parseLicense, signingBytes, encodeDeviceCode, toHex, fromHex, NONCE_BYTES } from './license-codec.js';

export const DAY_MS = 86400000;
export const GRACE_DAYS = 14;
export const LICENSE_PREFIX = 'lic_';
const STATE_KEY = 'lic_state';

export class LicenseError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

export const LOCKED_MESSAGE = 'التطبيق مقفل. فعّله بمفتاح من المسؤول.';
export const EXPIRED_MESSAGE = 'انتهى الاشتراك: طباعة الفواتير وكشوف الحساب متوقفة حتى التجديد. وبقية الميزات تعمل خلال مهلة التجديد، ثم يُقفل التطبيق.';

const KEY_MESSAGES = {
  format: 'المفتاح غير مفهوم. تأكد من نسخه كاملًا كما وصلك.',
  signature: 'المفتاح غير صالح.',
  device: 'هذا المفتاح لا يخص رمز هذا الجهاز الحالي، أو سبق استعماله.',
  nocrypto: 'هذا الجهاز لا يدعم التحقق من المفاتيح.',
  trialAfterPaid: 'هذا مفتاح فترة تجريبية ولا يصلح بعد الاشتراك.',
};
const keyError = (code) => new LicenseError(code, KEY_MESSAGES[code]);

export const newNonceHex = () => toHex(globalThis.crypto.getRandomValues(new Uint8Array(NONCE_BYTES)));

/** المدة المتبقية للعرض: أيام حتى سنة، وما فوقها بالسنوات (مثل 100 سنة). */
export function formatRemaining(daysLeft) {
  if (daysLeft > 365) {
    const years = Math.round((daysLeft / 365.25) * 10) / 10;
    return { num: String(years).replace(/\.0$/, ''), unit: 'سنة متبقية' };
  }
  return { num: String(daysLeft), unit: daysLeft === 1 ? 'يوم متبقٍ' : 'أيام متبقية' };
}

/** يقبل الحالة بصيغتها الحالية أو القديمة ({nonce, expiresAt, lastSeen, trial}) فلا يُفقد ترخيص قائم عند التحديث. */
export function normalizeState(raw) {
  if (!raw || typeof raw.nonce !== 'string') return null;
  const lastSeen = Number(raw.lastSeen) || 0;
  if (raw.regime === 'none' || raw.regime === 'trial' || raw.regime === 'paid') {
    return { nonce: raw.nonce, regime: raw.regime, expiresAt: Number(raw.expiresAt) || 0, lastSeen };
  }
  if (Number.isFinite(raw.expiresAt)) {
    return { nonce: raw.nonce, regime: raw.trial ? 'trial' : 'paid', expiresAt: raw.expiresAt, lastSeen };
  }
  return null;
}

/**
 * حالة نقية. الزمن لا يرجع للوراء: now الفعلي = الأكبر بين الآن وآخر زمن رُئي.
 * lockReason: none (لا مفتاح بعد) | trial (انتهت التجربة) | grace (انتهت مهلة التجديد) | null (غير مقفل).
 */
export function statusFromState(state, now = Date.now()) {
  const eff = Math.max(now, state.lastSeen || 0);
  const regime = state.regime;
  const periodActive = regime !== 'none' && state.expiresAt > eff;
  const graceEndsAt = regime === 'paid' ? state.expiresAt + GRACE_DAYS * DAY_MS : 0;
  const inGrace = regime === 'paid' && !periodActive && eff < graceEndsAt;
  let lockReason = null;
  if (regime === 'none') lockReason = 'none';
  else if (regime === 'trial' && !periodActive) lockReason = 'trial';
  else if (regime === 'paid' && !periodActive && !inGrace) lockReason = 'grace';
  const locked = lockReason !== null;
  const msLeft = periodActive ? state.expiresAt - eff : 0;
  const graceMsLeft = inGrace ? graceEndsAt - eff : 0;
  return {
    regime,
    locked,
    unlocked: !locked,
    lockReason,
    periodActive,                 // الفترة الحالية (تجربة أو اشتراك) لم تنتهِ
    inGrace,                      // اشتراك انتهى ومهلة التجديد جارية
    canPrint: periodActive,       // الطباعة تحتاج فترة سارية (تتوقف في المهلة)
    trial: regime === 'trial',
    paid: regime === 'paid',
    expiresAt: state.expiresAt,
    graceEndsAt,
    msLeft,
    daysLeft: periodActive ? Math.ceil(msLeft / DAY_MS) : 0,
    graceMsLeft,
    graceDaysLeft: inGrace ? Math.ceil(graceMsLeft / DAY_MS) : 0,
  };
}

/** مدة المهلة للعرض: «5 أيام» أو «7 ساعات». */
export function formatGrace(ms) {
  const h = Math.ceil(ms / 3600000);
  if (h <= 36) return h + (h === 1 ? ' ساعة' : ' ساعات');
  const d = Math.ceil(ms / DAY_MS);
  return d + ' يومًا';
}

/** يطبّق مفتاحًا على الحالة (نقي) ويعيد الحالة الجديدة مع رمز جهاز جديد. المدة تُضاف إلى ما بقي. */
export function applyKeyToState(state, { kind, days }, now = Date.now()) {
  const eff = Math.max(now, state.lastSeen || 0);
  const remainingBase = state.regime === 'none' ? eff : Math.max(eff, state.expiresAt);
  if (kind === 'trial') {
    if (state.regime === 'paid') throw keyError('trialAfterPaid');
    return { nonce: newNonceHex(), regime: 'trial', expiresAt: remainingBase + days * DAY_MS, lastSeen: eff };
  }
  // اشتراك: يُضاف إلى ما بقي من التجربة (أو الاشتراك)، وينتقل النظام إلى paid
  return { nonce: newNonceHex(), regime: 'paid', expiresAt: remainingBase + days * DAY_MS, lastSeen: eff };
}

export async function verifyToken(parsed, publicJwk, subtle) {
  const key = await subtle.importKey('jwk', publicJwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  return subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, parsed.sig, signingBytes(parsed.payload));
}

/** يفحص مفتاحًا ويحسب الحالة الجديدة (دون كتابة). يرمي LicenseError عند الفشل. */
export async function checkKey({ text, state, publicJwk = PUBLIC_JWK, subtle = globalThis.crypto && globalThis.crypto.subtle, now = Date.now() }) {
  if (!subtle) throw keyError('nocrypto');
  let parsed;
  try { parsed = parseLicense(text); } catch (e) { throw keyError('format'); }
  let ok = false;
  try { ok = await verifyToken(parsed, publicJwk, subtle); } catch (e) { ok = false; }
  if (!ok) throw keyError('signature');
  if (parsed.nonceHex !== state.nonce) throw keyError('device');
  return { days: parsed.days, kind: parsed.kind, state: applyKeyToState(state, parsed, now) };
}

// ---------- الحالة في قاعدة البيانات ----------
let cache = null;
let loading = null;

export function loadLicense() {
  if (!loading) {
    loading = (async () => {
      const rec = await db.get('settings', STATE_KEY);
      const now = Date.now();
      let st = normalizeState(rec && rec.value);
      if (!st) {
        // تطبيق جديد: مقفل حتى يُدخَل أول مفتاح (لا تجربة تلقائية، فلا تُجدَّد بمسح البيانات)
        st = { nonce: newNonceHex(), regime: 'none', expiresAt: 0, lastSeen: now };
        await db.put('settings', { key: STATE_KEY, value: st });
      } else if (!rec.value.regime) {
        await db.put('settings', { key: STATE_KEY, value: st }); // ترحيل الصيغة القديمة مرة واحدة
      }
      cache = st;
      return statusFromState(st, now);
    })();
  }
  return loading;
}

/** حالة متزامنة من الذاكرة (تُحسب مع الزمن الحالي، فينتهي الاشتراك فورًا عند حلول موعده). */
export function licenseStatus() {
  if (!cache) return statusFromState({ regime: 'none', expiresAt: 0, lastSeen: 0 }, Date.now());
  return statusFromState(cache, Date.now());
}

/** يحدّث «آخر زمن رُئي» (لمنع الغش بإرجاع ساعة الهاتف) ويعيد الحالة. */
export async function refreshLicense() {
  await loadLicense();
  const now = Date.now();
  if (now - (cache.lastSeen || 0) > 60000) {
    cache = { ...cache, lastSeen: now };
    await db.put('settings', { key: STATE_KEY, value: cache });
  }
  return licenseStatus();
}

/** يرمي إن كان التطبيق مقفلًا (لا مفتاح، أو انتهت التجربة). */
export function requireActive() {
  if (licenseStatus().locked) throw new LicenseError('locked', LOCKED_MESSAGE);
}

/** يرمي إن لم تكن الطباعة متاحة (لا فترة سارية). */
export function requirePrint() {
  const st = licenseStatus();
  if (!st.canPrint) throw st.locked ? new LicenseError('locked', LOCKED_MESSAGE) : new LicenseError('expired', EXPIRED_MESSAGE);
}

/** رمز الجهاز الحالي (يحمل اسم المكتبة وهاتفها من الإعدادات وقت العرض). */
export async function getDeviceCode() {
  await loadLicense();
  const [name, phone] = await Promise.all([db.get('settings', 'shopName'), db.get('settings', 'shopPhone')]);
  return encodeDeviceCode({
    nonce: fromHex(cache.nonce),
    name: (name && name.value) || '',
    phone: (phone && phone.value) || '',
  });
}

/** يفعّل مفتاحًا: يتحقق، يمدّد، ويبدّل رمز الجهاز. يعيد {days, kind, status}. */
export async function applyKey(text) {
  await loadLicense();
  const res = await checkKey({ text, state: cache });
  await db.put('settings', { key: STATE_KEY, value: res.state });
  cache = res.state;
  return { days: res.days, kind: res.kind, status: licenseStatus() };
}

export const isLicenseRecord = (rec) => !!rec && typeof rec.key === 'string' && rec.key.startsWith(LICENSE_PREFIX);
