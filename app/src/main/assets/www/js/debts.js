import * as db from './db.js';
import { openDB } from './db.js';
import { todayISO, nowStamp } from './dates.js';
import { distributePaid, summarize } from './debtlogic.js';
import { requireActive } from './license.js';
import { newUid, ensureUid } from './uid.js';

function validateLine(it) {
  if (!String(it.nameSnapshot ?? '').trim()) throw new Error('اسم البند مطلوب');
  if (!Number.isInteger(it.unitPrice) || it.unitPrice <= 0) throw new Error('السعر يجب أن يكون أكبر من صفر');
  if (!Number.isInteger(it.qty) || it.qty < 1) throw new Error('الكمية غير صالحة');
}

/**
 * يسجّل «زيارة/فاتورة» وبنودها (وما دُفع منها الآن إن وُجد) في معاملة واحدة: إما الكل أو لا شيء.
 * paidNow: مبلغ دفعه الزبون الآن بالمليم (قد يزيد عن المجموع فيُسجَّل الباقي للزبون).
 * يعيد { orderId, debtIds, paymentId }.
 */
export async function createOrder({ customerId, date, note, items, paidNow = 0 }) {
  if (!items || !items.length) throw new Error('أضف بندًا واحدًا على الأقل');
  items.forEach(validateLine);
  if (!Number.isInteger(paidNow) || paidNow < 0) throw new Error('المبلغ المدفوع غير صالح');
  if (paidNow > 0) requireActive(); // التسديد يحتاج اشتراكًا فعّالًا، أما تسجيل الدين فمتاح دائمًا
  const { applied, change, pays } = distributePaid(items, paidNow);

  const dbx = await openDB();
  return new Promise((resolve, reject) => {
    const tx = dbx.transaction(['orders', 'debts', 'payments'], 'readwrite');
    const orders = tx.objectStore('orders');
    const debts = tx.objectStore('debts');
    const payments = tx.objectStore('payments');
    let orderId = null;
    let paymentId = null;
    const debtIds = [];

    const now = Date.now();
    const stamp = nowStamp(now); // لحظة التسجيل بالثواني مع منطقة الجهاز (date يبقى التاريخ المحاسبي)
    const req = orders.add({ uid: newUid(), customerId, date, at: stamp.at, tz: stamp.tz, note: String(note ?? '').trim() || null, createdAt: now, updatedAt: now });
    req.onsuccess = () => {
      orderId = req.result;
      let pending = items.length;
      items.forEach((it, i) => {
        const total = it.unitPrice * it.qty;
        const r = debts.add({
          uid: newUid(), orderId, customerId,
          productId: it.productId || null,
          nameSnapshot: String(it.nameSnapshot).trim(),
          unitPrice: it.unitPrice, qty: it.qty,
          date, at: stamp.at, tz: stamp.tz, paid: pays[i], remaining: total - pays[i],
          createdAt: now, updatedAt: now,
        });
        r.onsuccess = () => {
          debtIds[i] = r.result;
          if (--pending === 0 && applied > 0) {
            const pr = payments.add({
              uid: newUid(), customerId, amount: applied, change, date, at: stamp.at, tz: stamp.tz, createdAt: now, updatedAt: now,
              allocations: debtIds.map((id, k) => ({ debtId: id, amount: pays[k] })).filter(a => a.amount > 0),
            });
            pr.onsuccess = () => { paymentId = pr.result; };
          }
        };
      });
    };
    tx.oncomplete = () => resolve({ orderId, debtIds, paymentId });
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export const listAllDebts = () => db.getAll('debts');

/** مجاميع كل الديون: {total, paid, remaining, open}. */
export async function getGlobalStats() {
  return summarize(await db.getAll('debts'));
}

export async function loadCustomerData(customerId) {
  const [debts, orders] = await Promise.all([
    db.getAllByIndex('debts', 'customerId', customerId),
    db.getAllByIndex('orders', 'customerId', customerId),
  ]);
  return { debts, orders: new Map(orders.map(o => [o.id, o])) };
}

/** «تم دفع الثمن»: يسدّد ما بقي من الدين ويسجّل دفعة (ليظهر في السجل ويمكن التراجع عنها لاحقًا). */
export async function markPaid(debtId) {
  requireActive();
  const dbx = await openDB();
  return new Promise((resolve, reject) => {
    const tx = dbx.transaction(['debts', 'payments'], 'readwrite');
    const debts = tx.objectStore('debts');
    const pays = tx.objectStore('payments');
    const g = debts.get(debtId);
    g.onsuccess = () => {
      const d = g.result;
      if (!d || d.remaining <= 0) return;
      const amount = d.remaining;
      const now = Date.now();
      const st = nowStamp(now);
      pays.add({
        uid: newUid(), customerId: d.customerId, amount, date: st.date, at: st.at, tz: st.tz, createdAt: now, updatedAt: now,
        allocations: [{ debtId: d.id, amount }],
      });
      debts.put({ ...d, uid: ensureUid('debts', d), paid: d.paid + amount, remaining: 0, updatedAt: now });
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export async function updateDebt(id, { name, unitPrice, qty }) {
  requireActive();
  const d = await db.get('debts', id);
  if (!d) throw new Error('الدين غير موجود');
  validateLine({ nameSnapshot: name, unitPrice, qty });
  const total = unitPrice * qty;
  if (total < d.paid) throw new Error('الإجمالي الجديد أقل مما دُفع فعلًا (' + d.paid + ' مليم)');
  return db.put('debts', { ...d, uid: ensureUid('debts', d), nameSnapshot: String(name).trim(), unitPrice, qty, remaining: total - d.paid, updatedAt: Date.now() });
}

export async function deleteDebt(id) {
  requireActive();
  const d = await db.get('debts', id);
  if (!d) return;
  await db.del('debts', id);
  await db.putTombstone('debts', ensureUid('debts', d));
  const rest = await db.getAllByIndex('debts', 'orderId', d.orderId);
  if (!rest.length) {
    const o = await db.get('orders', d.orderId);
    await db.del('orders', d.orderId);
    if (o) await db.putTombstone('orders', ensureUid('orders', o));
  }
}
