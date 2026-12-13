import { useState } from 'react';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';
import { Async, Badge, Field, Modal, PageHeader, Table, fmtDateTime, money, today, useAction, useAsync } from '../ui.jsx';
import Invoice from '../Invoice.jsx';

const STATUS = { completed: ['مكتملة', 'ok'], partially_returned: ['مرتجع جزئي', 'warn'], fully_returned: ['مرتجع كلي', 'bad'] };

function ReturnForm({ sale, onDone }) {
  const [qty, setQty] = useState({});
  const [reason, setReason] = useState('');
  const [restock, setRestock] = useState(true);
  const [run, busy] = useAction();
  const lines = sale.items.map((i) => ({ item: i, max: i.quantity - i.returned_qty })).filter((l) => l.max > 0);
  const chosen = lines.filter((l) => Number(qty[l.item.id]) > 0);

  async function submit() {
    const { ok, result } = await run(() => api.post(`/sales/${sale.id}/return`, {
      items: chosen.map((l) => ({ sale_item_id: l.item.id, quantity: Number(qty[l.item.id]) })), reason, restock,
    }), 'تم تسجيل المرتجع');
    if (ok) onDone(result);
  }
  if (!lines.length) return <p className="empty">تم إرجاع كل أصناف هذه الفاتورة</p>;
  return (
    <div>
      <Table rows={lines.map((l) => ({ id: l.item.id, ...l }))} columns={[
        { header: 'الصنف', render: (l) => `${l.item.name} ${l.item.strength} (دفعة ${l.item.batch_number})` },
        { header: 'القابل للإرجاع', num: true, render: (l) => l.max },
        { header: 'كمية المرتجع', render: (l) => <input type="number" min="0" max={l.max} style={{ width: 80 }} value={qty[l.item.id] ?? ''} onChange={(e) => setQty({ ...qty, [l.item.id]: Math.min(l.max, Math.max(0, Number(e.target.value))) })} /> },
      ]} />
      <Field label="سبب الإرجاع"><input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      <label className="check"><input type="checkbox" checked={restock} onChange={(e) => setRestock(e.target.checked)} /> إعادة الكمية للمخزون (لا تُعاد الأدوية المخدرة أو منتهية الصلاحية)</label>
      <button className="btn" disabled={busy || !chosen.length || reason.trim().length < 3} onClick={submit}>تأكيد المرتجع</button>
    </div>
  );
}

function SaleDetail({ id, onChanged }) {
  const { can } = useAuth();
  const sale = useAsync(() => api.get(`/sales/${id}`), [id]);
  const [returning, setReturning] = useState(false);
  return (
    <Async state={sale}>
      {(s) => (
        <>
          <Invoice sale={s} />
          {Number(s.refunded_total) > 0 && <div className="alert-box warn">إجمالي المرتجع: {money(s.refunded_total)}</div>}
          <div className="row no-print" style={{ marginTop: '1rem' }}>
            <button className="btn" onClick={() => window.print()}>طباعة</button>
            {can('pharmacist', 'manager') && s.status !== 'fully_returned' && <button className="btn secondary" onClick={() => setReturning(!returning)}>إرجاع أصناف</button>}
          </div>
          {returning && <div className="no-print" style={{ marginTop: '1rem' }}><ReturnForm sale={s} onDone={() => { setReturning(false); sale.reload(); onChanged(); }} /></div>}
        </>
      )}
    </Async>
  );
}

export default function Sales() {
  const [from, setFrom] = useState(today());
  const [to, setTo] = useState(today());
  const [open, setOpen] = useState(null);
  const list = useAsync(() => api.get(`/sales?from=${from}&to=${to}&limit=200`), [from, to]);
  return (
    <>
      <PageHeader title="الفواتير والمرتجعات">
        <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="من" />
        <input type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label="إلى" />
      </PageHeader>
      <Async state={list}>
        {(d) => (
          <Table rows={d.rows} columns={[
            { header: 'رقم الفاتورة', render: (r) => <button className="btn secondary small" onClick={() => setOpen(r.id)}>{r.invoice_no}</button> },
            { header: 'التاريخ', render: (r) => fmtDateTime(r.created_at) },
            { header: 'الكاشير', key: 'cashier_name' },
            { header: 'العميل', render: (r) => r.customer_name || '—' },
            { header: 'الإجمالي', num: true, render: (r) => money(r.total) },
            { header: 'الحالة', render: (r) => <Badge kind={STATUS[r.status][1]}>{STATUS[r.status][0]}</Badge> },
          ]} />
        )}
      </Async>
      {open && <Modal title="تفاصيل الفاتورة" wide onClose={() => setOpen(null)}><SaleDetail id={open} onChanged={list.reload} /></Modal>}
    </>
  );
}
