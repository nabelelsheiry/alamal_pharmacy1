import { useState } from 'react';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';
import { Async, Badge, Field, Modal, PageHeader, Table, money, useAction, useAsync } from '../ui.jsx';

function DrugForm({ drug, onSaved }) {
  const [f, setF] = useState({
    barcode: drug?.barcode || '', name: drug?.name || '', active_ingredient: drug?.active_ingredient || '', form: drug?.form || 'Tablet',
    strength: drug?.strength || '', unit_price: drug?.unit_price || '', reorder_level: drug?.reorder_level ?? 10,
    max_qty_per_sale: drug?.max_qty_per_sale || '', is_controlled: drug?.is_controlled || false, requires_prescription: drug?.requires_prescription || false,
    active: drug?.active ?? true,
  });
  const [run, busy] = useAction();
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });

  async function submit(e) {
    e.preventDefault();
    const body = { ...f, barcode: f.barcode || null, reorder_level: Number(f.reorder_level), max_qty_per_sale: f.max_qty_per_sale ? Number(f.max_qty_per_sale) : null,
      requires_prescription: f.requires_prescription || f.is_controlled };
    const { ok } = await run(() => (drug ? api.patch(`/drugs/${drug.id}`, body) : api.post('/drugs', body)), 'تم حفظ الدواء');
    if (ok) onSaved();
  }
  return (
    <form onSubmit={submit}>
      <div className="grid-2">
        <Field label="الاسم التجاري"><input value={f.name} onChange={set('name')} required autoFocus /></Field>
        <Field label="المادة الفعالة"><input value={f.active_ingredient} onChange={set('active_ingredient')} required /></Field>
        <Field label="الشكل الدوائي"><input value={f.form} onChange={set('form')} required /></Field>
        <Field label="التركيز"><input value={f.strength} onChange={set('strength')} required /></Field>
        <Field label="السعر (ج.م)"><input inputMode="decimal" value={f.unit_price} onChange={set('unit_price')} required pattern="\d+(\.\d{1,2})?" /></Field>
        <Field label="الباركود"><input value={f.barcode} onChange={set('barcode')} /></Field>
        <Field label="حد إعادة الطلب"><input type="number" min="0" value={f.reorder_level} onChange={set('reorder_level')} /></Field>
        <Field label="أقصى كمية معتادة في الفاتورة"><input type="number" min="1" value={f.max_qty_per_sale} onChange={set('max_qty_per_sale')} /></Field>
      </div>
      <label className="check"><input type="checkbox" checked={f.requires_prescription || f.is_controlled} disabled={f.is_controlled} onChange={set('requires_prescription')} /> يُصرف بروشتة</label>
      <label className="check"><input type="checkbox" checked={f.is_controlled} onChange={set('is_controlled')} /> دواء مخدر / خاضع للرقابة (يُسجل في سجل المخدرات)</label>
      {drug && <label className="check"><input type="checkbox" checked={f.active} onChange={set('active')} /> نشط (يظهر في البيع)</label>}
      <button className="btn" disabled={busy}>حفظ</button>
    </form>
  );
}

export default function Drugs() {
  const { can } = useAuth();
  const isManager = can('manager');
  const [q, setQ] = useState('');
  const [showAll, setShowAll] = useState(false);
  const [editing, setEditing] = useState(null);
  const list = useAsync(() => api.get(`/drugs?q=${encodeURIComponent(q)}&limit=200&active=${showAll ? 'all' : 'true'}`), [q, showAll]);
  return (
    <>
      <PageHeader title="الأدوية">
        <input placeholder="بحث بالاسم / المادة الفعالة / الباركود" value={q} onChange={(e) => setQ(e.target.value)} />
        {isManager && <label className="check" style={{ margin: 0 }}><input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> إظهار غير النشطة</label>}
        {isManager && <button className="btn" onClick={() => setEditing('new')}>+ دواء جديد</button>}
      </PageHeader>
      <Async state={list}>
        {(d) => <Table rows={d.rows} columns={[
          { header: 'الاسم', render: (r) => <span className="bold">{r.name}</span> },
          { header: 'المادة الفعالة', key: 'active_ingredient' },
          { header: 'الشكل / التركيز', render: (r) => `${r.form} ${r.strength}` },
          { header: 'السعر', num: true, render: (r) => money(r.unit_price) },
          { header: 'المتاح', num: true, render: (r) => <Badge kind={r.stock === 0 ? 'bad' : r.stock <= r.reorder_level ? 'warn' : 'ok'}>{r.stock}</Badge> },
          { header: 'ملاحظات', render: (r) => <span className="row" style={{ gap: 4 }}>{r.is_controlled && <Badge kind="bad">مخدر</Badge>}{r.requires_prescription && !r.is_controlled && <Badge kind="info">بروشتة</Badge>}{!r.active && <Badge>غير نشط</Badge>}</span> },
          ...(isManager ? [{ header: '', render: (r) => <button className="btn secondary small" onClick={() => setEditing(r)}>تعديل</button> }] : []),
        ]} />}
      </Async>
      {editing && (
        <Modal title={editing === 'new' ? 'دواء جديد' : `تعديل ${editing.name}`} wide onClose={() => setEditing(null)}>
          <DrugForm drug={editing === 'new' ? null : editing} onSaved={() => { setEditing(null); list.reload(); }} />
        </Modal>
      )}
    </>
  );
}
