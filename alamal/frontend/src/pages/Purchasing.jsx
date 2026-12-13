import { useState } from 'react';
import { api } from '../api.js';
import { Async, Badge, Field, Modal, PageHeader, Table, Tabs, fmtDate, fmtDateTime, money, today, useAction, useAsync, useToast } from '../ui.jsx';

const PO_STATUS = { draft: ['مسودة', 'neutral'], sent: ['مرسل', 'info'], partially_received: ['استلام جزئي', 'warn'], received: ['مستلم', 'ok'], cancelled: ['ملغي', 'bad'] };
const poBadge = (s) => <Badge kind={PO_STATUS[s][1]}>{PO_STATUS[s][0]}</Badge>;
const logDecision = (r, decision) => api.post('/ai/decisions', { feature: 'forecast', subject_ref: `drug:${r.drug_id}`, suggestion: r, decision }).catch(() => {});

function SupplierForm({ onSaved }) {
  const [f, setF] = useState({ name: '', phone: '' });
  const [run, busy] = useAction();
  const submit = async (e) => { e.preventDefault(); const { ok, result } = await run(() => api.post('/suppliers', { name: f.name, phone: f.phone || null }), 'تمت إضافة المورد'); if (ok) onSaved(result); };
  return <form onSubmit={submit}>
    <Field label="اسم المورد"><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required autoFocus /></Field>
    <Field label="التليفون"><input value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
    <button className="btn" disabled={busy}>حفظ</button></form>;
}

function Suggestions({ onCreated }) {
  const toast = useToast();
  const sugg = useAsync(() => api.get('/purchase-orders/suggestions'), []);
  const suppliers = useAsync(() => api.get('/suppliers'), []);
  const [lines, setLines] = useState({}); // drug_id -> { selected, quantity, unit_cost }
  const [supplierId, setSupplierId] = useState('');
  const [addingSupplier, setAddingSupplier] = useState(false);
  const [dismissed, setDismissed] = useState(new Set());
  const [run, busy] = useAction();
  const get = (r) => lines[r.drug_id] || { selected: false, quantity: r.suggested_qty, unit_cost: '' };
  const patch = (r, p) => setLines({ ...lines, [r.drug_id]: { ...get(r), ...p } });

  return (
    <Async state={sugg}>
      {(d) => {
        const rows = d.rows.filter((r) => !dismissed.has(r.drug_id));
        const chosen = rows.filter((r) => get(r).selected);
        const ready = chosen.length && supplierId && chosen.every((r) => get(r).unit_cost !== '' && Number(get(r).quantity) > 0);
        async function create() {
          const { ok } = await run(() => api.post('/purchase-orders', {
            supplier_id: Number(supplierId), items: chosen.map((r) => ({ drug_id: r.drug_id, quantity: Number(get(r).quantity), unit_cost: get(r).unit_cost })),
          }), 'تم إنشاء أمر الشراء (مسودة)');
          if (ok) { chosen.forEach((r) => logDecision(r, 'accepted')); setLines({}); sugg.reload(); onCreated(); }
        }
        return (
          <>
            <p className="muted">اقتراحات مبنية على متوسط المبيعات الأخيرة مع إعطاء وزن أكبر للأسابيع الأحدث. هي مجرد اقتراح؛ القرار لك ولا يُرسل أي طلب تلقائياً.</p>
            <Table rows={rows} rowKey="drug_id" empty="لا توجد اقتراحات: المخزون يغطي الاحتياج 👌" columns={[
              { header: '', render: (r) => <input type="checkbox" checked={get(r).selected} onChange={(e) => patch(r, { selected: e.target.checked })} aria-label="تحديد" /> },
              { header: 'الدواء', render: (r) => <><div className="bold">{r.name} {r.strength}</div><div className="small muted">{r.reason}</div></> },
              { header: 'المتاح', num: true, key: 'stock' },
              { header: 'الكمية', render: (r) => <input type="number" min="1" style={{ width: 80 }} value={get(r).quantity} onChange={(e) => patch(r, { quantity: e.target.value })} /> },
              { header: 'سعر الوحدة', render: (r) => <input inputMode="decimal" style={{ width: 90 }} value={get(r).unit_cost} onChange={(e) => patch(r, { unit_cost: e.target.value })} /> },
              { header: '', render: (r) => <button className="btn secondary small" onClick={() => { logDecision(r, 'rejected'); setDismissed(new Set([...dismissed, r.drug_id])); toast('تم تجاهل الاقتراح'); }}>تجاهل</button> },
            ]} />
            <div className="row" style={{ marginTop: '1rem' }}>
              <select value={supplierId} onChange={(e) => setSupplierId(e.target.value)} style={{ maxWidth: 260 }}>
                <option value="">— اختر المورد —</option>{(suppliers.data?.rows || []).filter((s) => s.active).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
              <button className="btn secondary" onClick={() => setAddingSupplier(true)}>+ مورد</button>
              <button className="btn" disabled={!ready || busy} onClick={create}>إنشاء أمر شراء من المحدد ({chosen.length})</button>
            </div>
            {addingSupplier && <Modal title="مورد جديد" onClose={() => setAddingSupplier(false)}><SupplierForm onSaved={(s) => { setAddingSupplier(false); suppliers.reload(); setSupplierId(String(s.id)); }} /></Modal>}
          </>
        );
      }}
    </Async>
  );
}

function ReceiveForm({ po, onDone }) {
  const [rows, setRows] = useState({});
  const [run, busy] = useAction();
  const open = po.items.filter((i) => i.quantity_ordered > i.quantity_received);
  const get = (i) => rows[i.id] || { batch_number: '', expiry_date: '', quantity: '' };
  const patch = (i, p) => setRows({ ...rows, [i.id]: { ...get(i), ...p } });
  const filled = open.filter((i) => Number(get(i).quantity) > 0);
  const valid = filled.length && filled.every((i) => get(i).batch_number && get(i).expiry_date);
  async function submit() {
    const { ok } = await run(() => api.post(`/purchase-orders/${po.id}/receive`, { items: filled.map((i) => ({ po_item_id: i.id, ...get(i), quantity: Number(get(i).quantity) })) }), 'تم استلام الأصناف وإضافتها للمخزون');
    if (ok) onDone();
  }
  return (
    <div className="card" style={{ marginTop: '1rem' }}>
      <h3>استلام بضاعة</h3>
      <Table rows={open} columns={[
        { header: 'الصنف', render: (i) => `${i.name} (متبقي ${i.quantity_ordered - i.quantity_received})` },
        { header: 'رقم التشغيلة', render: (i) => <input value={get(i).batch_number} onChange={(e) => patch(i, { batch_number: e.target.value })} /> },
        { header: 'الصلاحية', render: (i) => <input type="date" min={today()} value={get(i).expiry_date} onChange={(e) => patch(i, { expiry_date: e.target.value })} /> },
        { header: 'الكمية', render: (i) => <input type="number" min="0" max={i.quantity_ordered - i.quantity_received} style={{ width: 80 }} value={get(i).quantity} onChange={(e) => patch(i, { quantity: e.target.value })} /> },
      ]} />
      <button className="btn" style={{ marginTop: '.75rem' }} disabled={!valid || busy} onClick={submit}>تأكيد الاستلام</button>
    </div>
  );
}

function PoDetail({ id, onChanged }) {
  const po = useAsync(() => api.get(`/purchase-orders/${id}`), [id]);
  const [run, busy] = useAction();
  const setStatus = async (status) => { const { ok } = await run(() => api.patch(`/purchase-orders/${id}/status`, { status }), 'تم تحديث الحالة'); if (ok) { po.reload(); onChanged(); } };
  return (
    <Async state={po}>
      {(p) => (
        <>
          <div className="print-area">
            <h2>أمر شراء {p.po_number}</h2>
            <p>المورد: <b>{p.supplier_name}</b> {p.supplier_phone} · التاريخ: {fmtDateTime(p.created_at)} · {poBadge(p.status)}</p>
            <Table rows={p.items} columns={[
              { header: 'الصنف', render: (i) => `${i.name} ${i.strength} (${i.form})` }, { header: 'المطلوب', num: true, key: 'quantity_ordered' },
              { header: 'المستلم', num: true, key: 'quantity_received' }, { header: 'سعر الوحدة', num: true, render: (i) => money(i.unit_cost) },
              { header: 'الإجمالي', num: true, render: (i) => money(i.quantity_ordered * Number(i.unit_cost)) },
            ]} />
            {p.notes && <p>ملاحظات: {p.notes}</p>}
          </div>
          <div className="row no-print" style={{ marginTop: '1rem' }}>
            <button className="btn secondary" onClick={() => window.print()}>طباعة</button>
            {p.status === 'draft' && <button className="btn" disabled={busy} onClick={() => setStatus('sent')}>تأكيد وإرسال للمورد</button>}
            {['draft', 'sent'].includes(p.status) && <button className="btn danger" disabled={busy} onClick={() => setStatus('cancelled')}>إلغاء الأمر</button>}
          </div>
          {['sent', 'partially_received'].includes(p.status) && <div className="no-print"><ReceiveForm po={p} onDone={() => { po.reload(); onChanged(); }} /></div>}
        </>
      )}
    </Async>
  );
}

export default function Purchasing() {
  const [tab, setTab] = useState('suggestions');
  const [open, setOpen] = useState(null);
  const orders = useAsync(() => api.get('/purchase-orders'), []);
  return (
    <>
      <PageHeader title="المشتريات" />
      <Tabs value={tab} onChange={setTab} tabs={[['suggestions', 'اقتراحات الطلب'], ['orders', 'أوامر الشراء']]} />
      {tab === 'suggestions' && <Suggestions onCreated={orders.reload} />}
      {tab === 'orders' && <Async state={orders}>{(d) => <Table rows={d.rows} columns={[
        { header: 'الرقم', render: (r) => <button className="btn secondary small" onClick={() => setOpen(r.id)}>{r.po_number}</button> },
        { header: 'المورد', key: 'supplier_name' }, { header: 'البنود', num: true, key: 'line_count' },
        { header: 'التاريخ', render: (r) => fmtDate(r.created_at) }, { header: 'الحالة', render: (r) => poBadge(r.status) },
      ]} />}</Async>}
      {open && <Modal title="أمر شراء" wide onClose={() => setOpen(null)}><PoDetail id={open} onChanged={orders.reload} /></Modal>}
    </>
  );
}
