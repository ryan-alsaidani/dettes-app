import assert from 'node:assert/strict';
import { b32encode, b32decode, encodeDeviceCode, parseDeviceCode, extractCode, crc8, licensePayload, parseLicense, signingBytes, encodeLicense, toHex } from '../app/src/main/assets/www/js/license-codec.js';
import { checkKey, statusFromState, applyKeyToState, normalizeState, DAY_MS, GRACE_DAYS, isLicenseRecord, LicenseError, formatRemaining, formatGrace } from '../app/src/main/assets/www/js/license.js';
import { signLicense } from '../tools/license-sign.js';

const subtle = globalThis.crypto.subtle;
const rnd = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n));

// ---- Base32 ----
for (let n = 0; n <= 60; n++) { const b = rnd(n); assert.deepEqual(Array.from(b32decode(b32encode(b))), Array.from(b), 'len ' + n); }
assert.deepEqual(Array.from(b32decode('0o1il')), Array.from(b32decode('00111')));
assert.deepEqual(Array.from(b32decode('ab-cd ef')), Array.from(b32decode('ABCDEF')));
assert.throws(() => b32decode('AB$CD'), e => e.code === 'chars');
assert.equal(crc8(new Uint8Array([])), 0);
assert.notEqual(crc8(new Uint8Array([1, 2, 3])), crc8(new Uint8Array([1, 2, 4])));

// ---- رمز الجهاز ----
const nonce = rnd(10);
const code = encodeDeviceCode({ nonce, name: 'مكتبة النور', phone: '71 000 000' });
const dev = parseDeviceCode(code);
assert.deepEqual([dev.name, dev.phone, dev.nonceHex], ['مكتبة النور', '71 000 000', toHex(nonce)]);
const bare = parseDeviceCode(encodeDeviceCode({ nonce, name: '', phone: '' }));
assert.deepEqual([bare.name, bare.phone], ['', '']);
const long = parseDeviceCode(encodeDeviceCode({ nonce, name: 'ا'.repeat(100) + '\nx', phone: '9'.repeat(50) }));
assert.equal(Array.from(long.name).length, 40); assert.equal(long.phone.length, 20);
assert.equal(parseDeviceCode('رمز جهازي:\n' + code + '\nشكرًا').nonceHex, toHex(nonce));
assert.throws(() => extractCode('لا رمز هنا'), e => e.code === 'empty');
{
  const chars = code.replace(/-/g, '');
  for (let i = 0; i < chars.length; i++) {
    const bad = chars.slice(0, i) + (chars[i] === 'A' ? 'B' : 'A') + chars.slice(i + 1);
    try { const p = parseDeviceCode(bad); assert.deepEqual([p.nonceHex, p.name, p.phone], [dev.nonceHex, dev.name, dev.phone]); }
    catch (e) { assert.ok(['crc', 'chars', 'short', 'version'].includes(e.code)); }
  }
}

// ---- مفاتيح v2 (تجربة/اشتراك) ----
const kp = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const toJwk = async (k, priv) => { const j = await subtle.exportKey('jwk', k); const o = { kty: j.kty, crv: j.crv, x: j.x, y: j.y }; if (priv) o.d = j.d; return o; };
const PRIV = await toJwk(kp.privateKey, true), PUB = await toJwk(kp.publicKey, false);
const kp2 = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const PRIV2 = await toJwk(kp2.privateKey, true);

const NOW = Date.UTC(2026, 5, 1, 12);
const baseState = (over = {}) => ({ nonce: toHex(nonce), regime: 'none', expiresAt: 0, lastSeen: NOW, ...over });
const issue = async (days, kind = 'paid', priv = PRIV, text = code) => (await signLicense(priv, text, days, kind)).key;
const expectCode = async (p, c) => { try { await p; assert.fail('كان يجب أن يفشل'); } catch (e) { assert.ok(e instanceof LicenseError, String(e)); assert.equal(e.code, c); } };

{
  const { shop, key } = await signLicense(PRIV, code, 30, 'trial');
  assert.deepEqual(shop, { name: 'مكتبة النور', phone: '71 000 000' });
  const parsed = parseLicense(key);
  assert.deepEqual([parsed.days, parsed.kind, parsed.version, parsed.nonceHex], [30, 'trial', 2, toHex(nonce)]);
  assert.equal(parsed.sig.length, 64);
  assert.equal(key.replace(/-/g, '').length, 125);                  // 78 بايتًا
  assert.equal(parseLicense(await issue(5)).kind, 'paid');          // الافتراضي: اشتراك
  await assert.rejects(signLicense(PRIV, code, 30, 'weird'));
  await assert.rejects(signLicense(PRIV, code, 0, 'paid'));
  await assert.rejects(signLicense(PRIV, code, 65536, 'paid'));
}

// ---- توافق المفاتيح القديمة (v1: 13 بايتًا بلا نوع) ----
{
  const p1 = new Uint8Array(13); p1[0] = 1; p1.set(nonce, 1); p1[11] = 0; p1[12] = 30;
  const k = await subtle.importKey('jwk', PRIV, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = new Uint8Array(await subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, k, signingBytes(p1)));
  const old = encodeLicense(p1, sig);
  assert.equal(old.replace(/-/g, '').length, 124);                  // 77 بايتًا
  const parsed = parseLicense(old);
  assert.deepEqual([parsed.kind, parsed.days, parsed.version], ['paid', 30, 1]);
  const r = await checkKey({ text: old, state: baseState({ regime: 'paid', expiresAt: NOW + DAY_MS }), publicJwk: PUB, subtle, now: NOW });
  assert.equal(r.state.regime, 'paid');
  assert.equal(r.state.expiresAt, NOW + DAY_MS + 30 * DAY_MS);
}

// ---- آلة الحالات ----
{
  // أول مفتاح على تطبيق جديد (none): تجربة
  const t = await checkKey({ text: await issue(14, 'trial'), state: baseState(), publicJwk: PUB, subtle, now: NOW });
  assert.deepEqual([t.state.regime, t.state.expiresAt, t.kind], ['trial', NOW + 14 * DAY_MS, 'trial']);
  assert.notEqual(t.state.nonce, toHex(nonce));                     // تبدّل رمز الجهاز
  assert.equal(statusFromState(t.state, NOW).locked, false);
  // التجربة تقفل عند انتهائها
  const endTrial = statusFromState(t.state, NOW + 14 * DAY_MS);
  assert.deepEqual([endTrial.locked, endTrial.lockReason, endTrial.canPrint], [true, 'trial', false]);
  // اشتراك قبل انتهاء التجربة (5 أيام باقية + 30): يُضاف على الباقي، وينتهي موضوع قفل التجربة
  const st5 = { ...t.state, nonce: toHex(nonce), expiresAt: NOW + 5 * DAY_MS };
  const p = await checkKey({ text: await issue(30, 'paid'), state: st5, publicJwk: PUB, subtle, now: NOW });
  assert.deepEqual([p.state.regime, p.state.expiresAt], ['paid', NOW + 35 * DAY_MS]);
  // بعد انتهاء التجربة وقفل التطبيق: اشتراك يبدأ من الآن
  const lockedTrial = baseState({ regime: 'trial', expiresAt: NOW - 3 * DAY_MS });
  assert.equal(statusFromState(lockedTrial, NOW).lockReason, 'trial');
  const p2 = await checkKey({ text: await issue(30, 'paid'), state: lockedTrial, publicJwk: PUB, subtle, now: NOW });
  assert.deepEqual([p2.state.regime, p2.state.expiresAt], ['paid', NOW + 30 * DAY_MS]);
  // مفتاح تجربة بعد الاشتراك مرفوض
  await expectCode(checkKey({ text: await issue(14, 'trial'), state: baseState({ regime: 'paid', expiresAt: NOW + DAY_MS }), publicJwk: PUB, subtle, now: NOW }), 'trialAfterPaid');
  // تجربة ثانية على تجربة قائمة تُضاف
  const t2 = await checkKey({ text: await issue(7, 'trial'), state: baseState({ regime: 'trial', expiresAt: NOW + 2 * DAY_MS }), publicJwk: PUB, subtle, now: NOW });
  assert.equal(t2.state.expiresAt, NOW + 9 * DAY_MS);
}

// ---- الاشتراك الفعلي ومهلة التجديد ----
{
  const exp = NOW + 10 * DAY_MS;
  const paid = { regime: 'paid', expiresAt: exp, lastSeen: 0 };
  const active = statusFromState(paid, NOW);
  assert.deepEqual([active.locked, active.periodActive, active.inGrace, active.canPrint, active.daysLeft], [false, true, false, true, 10]);
  // لحظة الانتهاء: تبدأ المهلة، الطباعة تتعطّل، التطبيق يعمل
  const g0 = statusFromState(paid, exp);
  assert.deepEqual([g0.locked, g0.periodActive, g0.inGrace, g0.canPrint, g0.graceDaysLeft, g0.lockReason], [false, false, true, false, GRACE_DAYS, null]);
  assert.equal(GRACE_DAYS, 14);
  const g1 = statusFromState(paid, exp + 13 * DAY_MS + 23 * 3600000);
  assert.deepEqual([g1.locked, g1.inGrace, g1.graceDaysLeft], [false, true, 1]);
  // بعد أسبوعين: مقفل
  const done = statusFromState(paid, exp + GRACE_DAYS * DAY_MS);
  assert.deepEqual([done.locked, done.inGrace, done.lockReason, done.canPrint], [true, false, 'grace', false]);
  // التجديد في المهلة: يبدأ من الآن (أيام المهلة لا تُحتسب) وتعود الطباعة
  const inGrace = baseState({ regime: 'paid', expiresAt: exp, lastSeen: exp + 5 * DAY_MS });
  const r = await checkKey({ text: await issue(30), state: inGrace, publicJwk: PUB, subtle, now: exp + 5 * DAY_MS });
  assert.equal(r.state.expiresAt, exp + 5 * DAY_MS + 30 * DAY_MS);
  assert.equal(statusFromState(r.state, exp + 6 * DAY_MS).canPrint, true);
  // وبعد القفل: تجديد يبدأ من الآن
  const lockedGrace = baseState({ regime: 'paid', expiresAt: exp, lastSeen: exp + 20 * DAY_MS });
  const r2 = await checkKey({ text: await issue(30), state: lockedGrace, publicJwk: PUB, subtle, now: exp + 20 * DAY_MS });
  assert.equal(r2.state.expiresAt, exp + 50 * DAY_MS);
  // كل انتهاء جديد = مهلة جديدة
  const again = statusFromState(r2.state, r2.state.expiresAt);
  assert.deepEqual([again.inGrace, again.graceDaysLeft, again.locked], [true, 14, false]);
}

// إرجاع ساعة الهاتف لا يفيد (lastSeen)، لا في القفل ولا في المهلة
{
  const s = { regime: 'trial', expiresAt: NOW + DAY_MS, lastSeen: NOW + 3 * DAY_MS };
  assert.equal(statusFromState(s, NOW).locked, true);
  const g = { regime: 'paid', expiresAt: NOW, lastSeen: NOW + 20 * DAY_MS };
  assert.equal(statusFromState(g, NOW).locked, true);
}

// ---- الأمان ----
await expectCode(checkKey({ text: await issue(30), state: baseState({ nonce: toHex(rnd(10)) }), publicJwk: PUB, subtle, now: NOW }), 'device');
await expectCode(checkKey({ text: await issue(30, 'paid', PRIV2), state: baseState(), publicJwk: PUB, subtle, now: NOW }), 'signature');
{
  const t = (await t_issue());
  async function t_issue() { return issue(14, 'trial'); }
  const p = parseLicense(t);
  // تحويل مفتاح تجربة إلى اشتراك بتعديل بايت النوع يُبطل التوقيع
  const forged = new Uint8Array(p.payload); forged[13] = 2;
  const bytes = new Uint8Array(forged.length + 64); bytes.set(forged); bytes.set(p.sig, forged.length);
  await expectCode(checkKey({ text: b32encode(bytes), state: baseState(), publicJwk: PUB, subtle, now: NOW }), 'signature');
  // ورفع عدد الأيام
  const f2 = new Uint8Array(p.payload); f2[11] = 0x0F; f2[12] = 0xFF;
  const b2 = new Uint8Array(f2.length + 64); b2.set(f2); b2.set(p.sig, f2.length);
  await expectCode(checkKey({ text: b32encode(b2), state: baseState(), publicJwk: PUB, subtle, now: NOW }), 'signature');
  // نوع غير معروف
  const f3 = new Uint8Array(p.payload); f3[13] = 9;
  const b3 = new Uint8Array(f3.length + 64); b3.set(f3); b3.set(p.sig, f3.length);
  await expectCode(checkKey({ text: b32encode(b3), state: baseState(), publicJwk: PUB, subtle, now: NOW }), 'format');
}
{
  const k = (await issue(30)).replace(/-/g, '');
  await expectCode(checkKey({ text: k.slice(0, 80), state: baseState(), publicJwk: PUB, subtle, now: NOW }), 'format');
  await expectCode(checkKey({ text: 'مرحبا', state: baseState(), publicJwk: PUB, subtle, now: NOW }), 'format');
  const flip = k.slice(0, 40) + (k[40] === 'A' ? 'B' : 'A') + k.slice(41);
  await expectCode(checkKey({ text: flip, state: baseState(), publicJwk: PUB, subtle, now: NOW }), 'signature');
}
// إعادة الاستعمال بعد النجاح تفشل (الرمز تبدّل)
{
  const key = await issue(30, 'trial');
  const r = await checkKey({ text: key, state: baseState(), publicJwk: PUB, subtle, now: NOW });
  await expectCode(checkKey({ text: key, state: r.state, publicJwk: PUB, subtle, now: NOW }), 'device');
  assert.equal((await checkKey({ text: 'المفتاح:\n' + key.toLowerCase().replace(/-/g, ' ') + '\nمع الشكر', state: baseState(), publicJwk: PUB, subtle, now: NOW })).days, 30);
}
for (const d of [1, 36524, 65535]) assert.equal(parseLicense(await issue(d)).days, d);

// ---- ترحيل حالة محفوظة من الإصدارات السابقة ----
assert.deepEqual(normalizeState({ nonce: 'abc', expiresAt: 1000, lastSeen: 5, trial: true }), { nonce: 'abc', regime: 'trial', expiresAt: 1000, lastSeen: 5 });
assert.deepEqual(normalizeState({ nonce: 'abc', expiresAt: 1000, lastSeen: 5, trial: false }), { nonce: 'abc', regime: 'paid', expiresAt: 1000, lastSeen: 5 });
assert.deepEqual(normalizeState({ nonce: 'abc', regime: 'none', expiresAt: 0, lastSeen: 0 }), { nonce: 'abc', regime: 'none', expiresAt: 0, lastSeen: 0 });
assert.equal(normalizeState(null), null);
assert.equal(normalizeState({ expiresAt: 1 }), null);
assert.equal(normalizeState({ nonce: 'x' }), null);

// ---- عرض ----
assert.deepEqual(formatRemaining(1), { num: '1', unit: 'يوم متبقٍ' });
assert.deepEqual(formatRemaining(5), { num: '5', unit: 'أيام متبقية' });
assert.deepEqual(formatRemaining(365), { num: '365', unit: 'أيام متبقية' });
assert.deepEqual(formatRemaining(36524), { num: '100', unit: 'سنة متبقية' });
assert.deepEqual(formatRemaining(548), { num: '1.5', unit: 'سنة متبقية' });
assert.equal(formatGrace(3600000), '1 ساعة');
assert.equal(formatGrace(5 * 3600000), '5 ساعات');
assert.equal(formatGrace(5 * DAY_MS), '5 يومًا');
assert.equal(formatGrace(14 * DAY_MS), '14 يومًا');
assert.equal(isLicenseRecord({ key: 'lic_state', value: {} }), true);
assert.equal(isLicenseRecord({ key: 'shopName' }), false);
assert.equal(isLicenseRecord(null), false);

console.log('license tests OK');
