import assert from 'node:assert/strict';
import { buildStatementHtml, esc } from '../app/src/main/assets/www/js/invoice.js';

assert.equal(esc('<a href="x">&\'</a>'), '&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;');
assert.equal(esc(null), '');

const D = (id, orderId, date, unitPrice, qty, paid, name) =>
  ({ id, orderId, date, unitPrice, qty, paid, remaining: unitPrice * qty - paid, nameSnapshot: name });
const debts = [
  D(2, 1, '2026-03-05', 1500, 2, 0, 'قلم <b>حبر</b>'),
  D(1, 1, '2026-03-05', 500, 1, 500, 'ممحاة'),
];
const html = buildStatementHtml({
  title: 'كشف حساب',
  shop: { name: 'مكتبة النور', phone: '71 000 000' },
  customer: { name: 'أحمد <script>', note: 'ابن الجيران', phone: '55 123 456' },
  debts, orders: new Map([[1, { id: 1, date: '2026-03-05', note: 'دخول مدرسي' }]]),
  payments: [{ id: 1, date: '2026-03-06', amount: 500, change: 250 }],
  overallRemaining: 3000, today: '2026-04-01',
});
assert.ok(html.includes('dir="rtl"'));
assert.ok(html.includes('مكتبة النور') && html.includes('71 000 000'));
assert.ok(html.includes('أحمد &lt;script&gt;') && !html.includes('<script>'));  // لا حقن
assert.ok(html.includes('قلم &lt;b&gt;حبر&lt;/b&gt;'));
assert.ok(html.includes('ابن الجيران') && html.includes('دخول مدرسي'));
assert.ok(html.includes('05/03/2026') && html.includes('01/04/2026'));
assert.ok(html.includes('3.000 د'));
assert.ok(html.includes('مسدَّد'));
assert.ok(html.includes('أُرجع للزبون 0.250 د'));
assert.ok(html.indexOf('ممحاة') < html.indexOf('قلم'));   // ترتيب بالتاريخ ثم المعرّف
assert.ok(buildStatementHtml({ customer: { name: 'س' }, debts: [], overallRemaining: 0 }).includes('المكتبة'));
// ---- الأوقات بالثواني والمناطق والفترة ----
{
  const dts = [
    { id: 1, orderId: 1, date: '2026-11-28', at: '2026-11-28T14:05:09+01:00', tz: 'Africa/Tunis', nameSnapshot: 'جديد', unitPrice: 1000, qty: 1, paid: 0, remaining: 1000 },
    { id: 2, orderId: 1, date: '2026-03-05', nameSnapshot: 'قديم', unitPrice: 500, qty: 1, paid: 500, remaining: 0 },
  ];
  const h2 = buildStatementHtml({
    title: 'فاتورة', customer: { name: 'س' }, debts: dts, orders: new Map(),
    period: { from: '2026-03-01', to: '2026-11-30' }, overallRemaining: 1000,
    printedAt: { date: '2026-12-01', at: '2026-12-01T09:00:00+01:00', tz: 'Africa/Tunis' },
  });
  assert.ok(h2.includes('05/03/2026'));                            // القديم: التاريخ فقط
  assert.ok(/28\/11\/2026 \d{2}:\d{2}:\d{2}/.test(h2));            // الجديد: بالثواني
  assert.ok(h2.includes('الفترة:') && h2.includes('من 01/03/2026') && h2.includes('إلى 30/11/2026'));
  assert.ok(h2.includes('مناطق التسجيل') && h2.includes('Africa/Tunis (UTC+01:00)'));
  assert.ok(h2.includes('الأوقات بتوقيت هذا الجهاز'));
  assert.ok(/01\/12\/2026 \d{2}:\d{2}:\d{2}/.test(h2));            // وقت الطباعة بالثواني
  // بلا فترة وبلا أوقات (بيانات قديمة فقط): لا سطر فترة ولا ملاحظة مناطق
  const h3 = buildStatementHtml({ customer: { name: 'س' }, debts: [dts[1]], orders: new Map(), overallRemaining: 0, today: '2026-04-01' });
  assert.ok(!h3.includes('الفترة:') && !h3.includes('مناطق التسجيل') && !h3.includes('الأوقات بتوقيت'));
  // فترة بنهاية مفتوحة
  assert.ok(buildStatementHtml({ customer: { name: 'س' }, debts: [], orders: new Map(), period: { from: '2026-03-01', to: null } }).includes('حتى اليوم'));
}

console.log('invoice tests OK');
