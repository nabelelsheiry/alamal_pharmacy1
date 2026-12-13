import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';
import { Badge, Field, Modal, PageHeader, money, useAction, useAsync, useToast } from '../ui.jsx';
import Invoice from '../Invoice.jsx';
import { CustomerForm } from './Customers.jsx';
import { PrescriptionForm } from './Prescriptions.jsx';

const cents = (v) => Math.round(Number(v) * 100);
const SEVERITY_LABEL = { major: 'خطير', moderate: 'متوسط', minor: 'بسيط' };
const WARNING_LABEL = { interaction: 'تداخل دوائي', duplicate_therapy: 'تكرار علاجي', allergy: 'حساسية', unusual_quantity: 'كمية غير معتادة' };
const MATCH_LABEL = { barcode: 'باركود', name: 'اسم', active_ingredient: 'مادة فعالة', similar_spelling: 'تشابه في الإملاء' };

function CustomerPicker({ customer, onChange }) {
  const [q, setQ] = useState('');
  const [rows, setRows] = useState([]);
  const [creating, setCreating] = useState(false);
  useEffect(() => {
    if (q.trim().length < 2) { setRows([]); return; }
    const t = setTimeout(() => api.get(`/customers?q=${encodeURIComponent(q)}&limit=6`).then((r) => setRows(r.rows)).catch(() => {}), 250);
    return () => clearTimeout(t);
  }, [q]);

  if (customer) {
    return (
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <div><span className="bold">{customer.name}</span> {customer.allergies && <Badge kind="bad">حساسية: {customer.allergies}</Badge>}</div>
        <button className="btn secondary small" onClick={() => onChange(null)}>إزالة</button>
      </div>
    );
  }
  return (
    <div>
      <div className="row"><input placeholder="عميل (اسم أو تليفون) - اختياري" value={q} onChange={(e) => setQ(e.target.value)} style={{ flex: 1 }} />
        <button className="btn secondary small" onClick={() => setCreating(true)}>+ جديد</button></div>
      {rows.map((c) => <button key={c.id} className="result" style={{ marginTop: 4 }} onClick={() => { onChange(c); setQ(''); }}><span>{c.name} <span className="muted small">{c.phone}</span></span></button>)}
      {creating && <Modal title="عميل جديد" onClose={() => setCreating(false)}><CustomerForm onSaved={(c) => { setCreating(false); onChange(c); }} /></Modal>}
    </div>
  );
}

function PrescriptionPicker({ customer, value, onChange }) {
  const list = useAsync(() => api.get('/prescriptions?limit=20'), []);
  const [creating, setCreating] = useState(false);
  return (
    <div className="alert-box warn">
      <Field label="الروشتة (مطلوبة لهذه الأصناف)">
        <div className="row">
          <select value={value} onChange={(e) => onChange(e.target.value)} style={{ flex: 1 }}>
            <option value="">— اختر روشتة —</option>
            {(list.data?.rows || []).map((p) => <option key={p.id} value={p.id}>#{p.id} {p.patient_name} - د. {p.doctor_name}</option>)}
          </select>
          <button className="btn secondary small" onClick={() => setCreating(true)}>+ روشتة جديدة</button>
        </div>
      </Field>
      {creating && (
        <Modal title="روشتة جديدة" onClose={() => setCreating(false)}>
          <PrescriptionForm customer={customer} onSaved={(p) => { setCreating(false); list.reload(); onChange(String(p.id)); }} />
        </Modal>
      )}
    </div>
  );
}

export default function Counter() {
  const { can } = useAuth();
  const toast = useToast();
  const clinical = can('pharmacist', 'manager');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [resultsTitle, setResultsTitle] = useState('');
  const [cart, setCart] = useState([]);
  const [customer, setCustomer] = useState(null);
  const [prescriptionId, setPrescriptionId] = useState('');
  const [payment, setPayment] = useState('cash');
  const [discount, setDiscount] = useState('');
  const [warnings, setWarnings] = useState([]);
  const [acknowledged, setAcknowledged] = useState(false);
  const [invoice, setInvoice] = useState(null);
  const [run, busy] = useAction();

  const search = (q) => api.get(`/drugs/search?q=${encodeURIComponent(q)}`).then((r) => r.rows);

  useEffect(() => {
    if (!query.trim()) { setResults([]); setResultsTitle(''); return; }
    const t = setTimeout(() => search(query.trim()).then((r) => { setResults(r); setResultsTitle(''); }).catch(() => {}), 250);
    return () => clearTimeout(t);
  }, [query]);

  const items = cart.map((l) => ({ drug_id: l.drug.id, quantity: l.quantity }));
  const restricted = cart.some((l) => l.drug.requires_prescription || l.drug.is_controlled);
  const blockedForCashier = restricted && !clinical;
  const subtotal = cart.reduce((s, l) => s + l.quantity * cents(l.drug.unit_price), 0);
  const discountCents = discount ? cents(discount) : 0;

  // AI-03: re-check interactions/allergies whenever the basket or customer changes.
  useEffect(() => {
    setAcknowledged(false);
    if (!clinical || !cart.length) { setWarnings([]); return; }
    const t = setTimeout(() => api.post('/ai/interaction-check', { items, customer_id: customer?.id }).then((r) => setWarnings(r.warnings)).catch(() => setWarnings([])), 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(items), customer?.id, clinical]);

  function addToCart(drug) {
    if (drug.stock <= 0) { toast('هذا الصنف غير متوفر حالياً', 'error'); return; }
    setCart((c) => {
      const existing = c.find((l) => l.drug.id === drug.id);
      if (!existing) return [...c, { drug, quantity: 1 }];
      return c.map((l) => (l.drug.id === drug.id ? { ...l, quantity: Math.min(l.quantity + 1, drug.stock) } : l));
    });
  }
  const setQty = (id, q) => setCart((c) => c.map((l) => (l.drug.id === id ? { ...l, quantity: Math.max(1, Math.min(Number(q) || 1, l.drug.stock)) } : l)));
  const removeLine = (id) => setCart((c) => c.filter((l) => l.drug.id !== id));

  async function onEnter(e) {
    if (e.key !== 'Enter' || !query.trim()) return;
    const rows = await search(query.trim()).catch(() => []);
    if (rows[0]?.match_reason === 'barcode') { addToCart(rows[0]); setQuery(''); setResults([]); } else setResults(rows);
  }

  async function showAlternatives(drug) {
    const rows = await api.get(`/drugs/${drug.id}/alternatives`).then((r) => r.rows).catch(() => []);
    setResults(rows.map((r) => ({ ...r, active_ingredient: drug.active_ingredient })));
    setResultsTitle(rows.length ? `بدائل ${drug.name} (نفس المادة الفعالة والتركيز)` : `لا توجد بدائل متاحة لـ ${drug.name}`);
  }

  const majorWarning = warnings.some((w) => w.severity === 'major');
  const needsRx = restricted && clinical && !prescriptionId;
  const canCheckout = cart.length && !blockedForCashier && !needsRx && (!majorWarning || acknowledged) && discountCents <= subtotal;

  async function checkout() {
    const { ok, result } = await run(() => api.post('/sales', {
      items, customer_id: customer?.id, prescription_id: restricted && prescriptionId ? Number(prescriptionId) : undefined,
      payment_method: payment, discount: discount || undefined,
    }));
    if (!ok) return;
    // Traceability: the pharmacist went ahead despite these AI warnings.
    warnings.forEach((w) => api.post('/ai/decisions', { feature: 'interaction', subject_ref: `invoice:${result.invoice_no}`, suggestion: w, decision: 'ignored' }).catch(() => {}));
    setInvoice(result);
    setCart([]); setCustomer(null); setPrescriptionId(''); setDiscount(''); setQuery(''); setResults([]);
  }

  return (
    <>
      <PageHeader title="الكاشير" />
      <div className="pos">
        <section>
          <div className="search-box">
            <input autoFocus placeholder="ابحث بالاسم أو المادة الفعالة أو امسح الباركود…" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={onEnter} aria-label="بحث عن دواء" />
          </div>
          {resultsTitle && <p className="bold" style={{ marginTop: '.75rem' }}>{resultsTitle}</p>}
          <div className="results">
            {results.map((d) => (
              <div key={d.id} className="result" role="button" tabIndex={0} aria-disabled={d.stock <= 0}
                onClick={() => addToCart(d)} onKeyDown={(e) => e.key === 'Enter' && addToCart(d)} style={d.stock <= 0 ? { opacity: 0.7 } : undefined}>
                <div>
                  <div className="bold">{d.name} <span className="muted">{d.strength} · {d.form}</span></div>
                  <div className="small muted">{d.active_ingredient}</div>
                  <div className="row" style={{ gap: '.35rem', marginTop: 4 }}>
                    {d.stock <= 0 ? <Badge kind="bad">غير متوفر</Badge> : <Badge kind={d.stock <= 5 ? 'warn' : 'ok'}>المتاح {d.stock}</Badge>}
                    {d.is_controlled && <Badge kind="bad">مخدر</Badge>}
                    {d.requires_prescription && !d.is_controlled && <Badge kind="info">بروشتة</Badge>}
                    {d.match_reason === 'similar_spelling' && <Badge>{MATCH_LABEL[d.match_reason]}</Badge>}
                    {d.stock <= 0 && <button className="btn secondary small" onClick={(e) => { e.stopPropagation(); showAlternatives(d); }}>عرض البدائل</button>}
                  </div>
                </div>
                <div className="price">{money(d.unit_price)}</div>
              </div>
            ))}
            {query.trim() && !results.length && <p className="empty">لا توجد نتائج لـ «{query}»</p>}
          </div>
        </section>

        <aside className="card cart">
          <h2>الفاتورة الحالية</h2>
          {!cart.length && <p className="empty">أضف أصنافاً من نتائج البحث</p>}
          {cart.map((l) => (
            <div key={l.drug.id} className="cart-line">
              <div><div className="bold">{l.drug.name} <span className="muted small">{l.drug.strength}</span></div><div className="small muted">{money(l.drug.unit_price)}</div></div>
              <div className="qty">
                <button onClick={() => setQty(l.drug.id, l.quantity - 1)} aria-label="تقليل">−</button>
                <input type="number" min="1" max={l.drug.stock} value={l.quantity} onChange={(e) => setQty(l.drug.id, e.target.value)} aria-label="الكمية" />
                <button onClick={() => setQty(l.drug.id, l.quantity + 1)} aria-label="زيادة">+</button>
              </div>
              <button className="icon" onClick={() => removeLine(l.drug.id)} aria-label="حذف">×</button>
            </div>
          ))}

          {cart.length > 0 && (
            <>
              <div style={{ marginTop: '.75rem' }}><CustomerPicker customer={customer} onChange={setCustomer} /></div>
              {blockedForCashier && <div className="alert-box bad">الفاتورة تحتوي على أصناف بروشتة أو مخدرة، يجب أن يصرفها الصيدلي.</div>}
              {restricted && clinical && <PrescriptionPicker customer={customer} value={prescriptionId} onChange={setPrescriptionId} />}
              {warnings.map((w, i) => (
                <div key={i} className={`alert-box ${w.severity}`} role="alert">
                  <b>{WARNING_LABEL[w.type]} ({SEVERITY_LABEL[w.severity]}):</b> {w.drugs.join(' + ')} — {w.message}
                </div>
              ))}
              {majorWarning && <label className="check"><input type="checkbox" checked={acknowledged} onChange={(e) => setAcknowledged(e.target.checked)} /> اطلعت على التحذيرات الخطيرة وقرار الصرف مسؤوليتي</label>}
              <div className="grid-2" style={{ marginTop: '.5rem' }}>
                <Field label="طريقة الدفع"><select value={payment} onChange={(e) => setPayment(e.target.value)}><option value="cash">نقدي</option><option value="card">بطاقة</option></select></Field>
                {clinical && <Field label="خصم (ج.م)"><input inputMode="decimal" value={discount} onChange={(e) => setDiscount(e.target.value.replace(/[^\d.]/g, ''))} /></Field>}
              </div>
              <div className="totals">
                <div className="row" style={{ justifyContent: 'space-between' }}><span>الإجمالي</span><span>{money(subtotal / 100)}</span></div>
                {discountCents > 0 && <div className="row" style={{ justifyContent: 'space-between' }}><span>الخصم</span><span>- {money(discountCents / 100)}</span></div>}
                <div className="grand"><span>المطلوب</span><span>{money(Math.max(0, subtotal - discountCents) / 100)}</span></div>
              </div>
              <button className="btn big" style={{ marginTop: '.75rem' }} disabled={!canCheckout || busy} onClick={checkout}>{busy ? 'جارٍ الحفظ…' : 'إتمام البيع'}</button>
            </>
          )}
        </aside>
      </div>

      {invoice && (
        <Modal title="تم البيع بنجاح" onClose={() => setInvoice(null)}>
          <Invoice sale={invoice} />
          <div className="row no-print" style={{ marginTop: '1rem' }}>
            <button className="btn" onClick={() => window.print()}>طباعة الفاتورة</button>
            <button className="btn secondary" onClick={() => setInvoice(null)}>بيع جديد</button>
          </div>
        </Modal>
      )}
    </>
  );
}
