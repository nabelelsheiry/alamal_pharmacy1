import { useState } from 'react';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';
import { Async, Badge, Field, Modal, PageHeader, Table, Tabs, fmtDate, fmtDateTime, money, today, useAction, useAsync } from '../ui.jsx';

const REASONS = { damage: 'تلف', expired_writeoff: 'إعدام منتهي الصلاحية', count_correction: 'تصحيح جرد', theft_loss: 'فقد / سرقة', other: 'أخرى' };

function AdjustForm({ batch, onSaved }) {
  const [delta, setDelta] = useState('');
  const [reason, setReason] = useState('count_correction');
  const [note, setNote] = useState('');
  const [run, busy] = useAction();
  async function submit(e) {
    e.preventDefault();
    const { ok } = await run(() => api.post('/inventory/adjustments', { batch_id: batch.id ?? batch.batch_id, delta: Number(delta), reason, note }), 'تم تسجيل التسوية');
    if (ok) onSaved();
  }
  return (
    <form onSubmit={submit}>
      <p>{batch.name} — دفعة <b>{batch.batch_number}</b> — الكمية الحالية <b>{batch.quantity}</b></p>
      <Field label="التغيير في الكمية" hint="سالب للنقص (مثال -3)، موجب للزيادة"><input type="number" step="1" value={delta} onChange={(e) => setDelta(e.target.value)} required autoFocus /></Field>
      <Field label="السبب"><select value={reason} onChange={(e) => setReason(e.target.value)}>{Object.entries(REASONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
      <Field label="ملاحظة"><input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      <button className="btn" disabled={busy || !Number(delta)}>حفظ التسوية</button>
    </form>
  );
}

function BatchForm({ onSaved }) {
  const drugs = useAsync(() => api.get('/drugs?limit=200'), []);
  const [f, setF] = useState({ drug_id: '', batch_number: '', expiry_date: '', quantity: '', cost_price: '' });
  const [run, busy] = useAction();
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  async function submit(e) {
    e.preventDefault();
    const { ok } = await run(() => api.post('/inventory/batches', { ...f, drug_id: Number(f.drug_id), quantity: Number(f.quantity) }), 'تمت إضافة الدفعة');
    if (ok) onSaved();
  }
  return (
    <form onSubmit={submit}>
      <Field label="الدواء"><select value={f.drug_id} onChange={set('drug_id')} required><option value="">— اختر —</option>{(drugs.data?.rows || []).map((d) => <option key={d.id} value={d.id}>{d.name} {d.strength}</option>)}</select></Field>
      <div className="grid-2">
        <Field label="رقم التشغيلة"><input value={f.batch_number} onChange={set('batch_number')} required /></Field>
        <Field label="تاريخ الصلاحية"><input type="date" min={today()} value={f.expiry_date} onChange={set('expiry_date')} required /></Field>
        <Field label="الكمية"><input type="number" min="1" value={f.quantity} onChange={set('quantity')} required /></Field>
        <Field label="سعر التكلفة"><input inputMode="decimal" value={f.cost_price} onChange={set('cost_price')} required /></Field>
      </div>
      <button className="btn" disabled={busy}>إضافة</button>
    </form>
  );
}

const daysBadge = (d) => <Badge kind={d < 0 ? 'bad' : d <= 30 ? 'warn' : 'neutral'}>{d < 0 ? `منتهي منذ ${-d} يوم` : `${d} يوم`}</Badge>;

export default function Inventory() {
  const { can } = useAuth();
  const clinical = can('pharmacist', 'manager');
  const [tab, setTab] = useState('low');
  const [adjusting, setAdjusting] = useState(null);
  const [addingBatch, setAddingBatch] = useState(false);
  const alerts = useAsync(() => api.get('/inventory/alerts'), []);
  const batches = useAsync(() => (clinical ? api.get('/inventory/batches') : Promise.resolve({ rows: [] })), [clinical]);
  const adjustments = useAsync(() => (clinical ? api.get('/inventory/adjustments') : Promise.resolve({ rows: [] })), [clinical]);
  const refresh = () => { alerts.reload(); batches.reload(); adjustments.reload(); };
  const adjustBtn = (r) => clinical && <button className="btn secondary small" onClick={() => setAdjusting({ ...r, quantity: r.quantity })}>تسوية</button>;
  const batchCols = [
    { header: 'الدواء', render: (r) => `${r.name} ${r.strength}` }, { header: 'التشغيلة', key: 'batch_number' },
    { header: 'الصلاحية', render: (r) => fmtDate(r.expiry_date) }, { header: 'المتبقي', render: (r) => daysBadge(r.days_left) },
    { header: 'الكمية', num: true, key: 'quantity' }, { header: '', render: adjustBtn },
  ];
  const a = alerts.data;
  return (
    <>
      <PageHeader title="المخزون والتنبيهات">{can('manager') && <button className="btn" onClick={() => setAddingBatch(true)}>+ إضافة دفعة</button>}</PageHeader>
      <Tabs value={tab} onChange={setTab} tabs={[
        ['low', 'نقص المخزون', a?.low_stock.length], ['near', 'قريب الانتهاء', a?.near_expiry.length], ['expired', 'منتهي الصلاحية', a?.expired.length],
        ...(clinical ? [['batches', 'كل الدفعات'], ['adjustments', 'سجل التسويات']] : []),
      ]} />
      {tab === 'low' && <Async state={alerts}>{(d) => <Table rows={d.low_stock} empty="لا يوجد نقص 👌" columns={[
        { header: 'الدواء', render: (r) => `${r.name} ${r.strength} (${r.form})` }, { header: 'المتاح', num: true, render: (r) => <Badge kind={r.stock === 0 ? 'bad' : 'warn'}>{r.stock}</Badge> }, { header: 'حد إعادة الطلب', num: true, key: 'reorder_level' },
      ]} />}</Async>}
      {tab === 'near' && <Async state={alerts}>{(d) => <><p className="muted">الدفعات التي تنتهي خلال {d.near_expiry_days} يوم (يمكن تغيير المدة من الإعدادات). تُباع الأقدم صلاحية أولاً تلقائياً.</p>
        <Table rows={d.near_expiry} rowKey="batch_id" empty="لا توجد دفعات قريبة الانتهاء" columns={batchCols.map((c) => (c.header === '' ? { ...c, render: (r) => adjustBtn({ ...r, id: r.batch_id }) } : c))} /></>}</Async>}
      {tab === 'expired' && <Async state={alerts}>{(d) => <Table rows={d.expired} rowKey="batch_id" empty="لا توجد دفعات منتهية" columns={batchCols.map((c) => (c.header === '' ? { ...c, render: (r) => adjustBtn({ ...r, id: r.batch_id }) } : c))} />}</Async>}
      {tab === 'batches' && <Async state={batches}>{(d) => <Table rows={d.rows} columns={batchCols} />}</Async>}
      {tab === 'adjustments' && <Async state={adjustments}>{(d) => <Table rows={d.rows} columns={[
        { header: 'التاريخ', render: (r) => fmtDateTime(r.created_at) }, { header: 'الدواء', render: (r) => `${r.name} (${r.batch_number})` },
        { header: 'التغيير', num: true, render: (r) => <Badge kind={r.delta < 0 ? 'bad' : 'ok'}>{r.delta > 0 ? `+${r.delta}` : r.delta}</Badge> },
        { header: 'السبب', render: (r) => REASONS[r.reason] }, { header: 'ملاحظة', key: 'note' }, { header: 'بواسطة', key: 'user_name' },
      ]} />}</Async>}
      {adjusting && <Modal title="تسوية مخزون" onClose={() => setAdjusting(null)}><AdjustForm batch={adjusting} onSaved={() => { setAdjusting(null); refresh(); }} /></Modal>}
      {addingBatch && <Modal title="إضافة دفعة" onClose={() => setAddingBatch(false)}><BatchForm onSaved={() => { setAddingBatch(false); refresh(); }} /></Modal>}
    </>
  );
}
