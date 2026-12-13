import { useState } from 'react';
import { api } from '../api.js';
import { Async, Field, Modal, PageHeader, Table, fmtDate, today, useAction, useAsync } from '../ui.jsx';

export function PrescriptionForm({ customer, onSaved }) {
  const [form, setForm] = useState({ patient_name: customer?.name || '', doctor_name: '', doctor_license: '', issued_date: today(), notes: '' });
  const [run, busy] = useAction();
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  async function submit(e) {
    e.preventDefault();
    const body = { ...form, doctor_license: form.doctor_license || null, customer_id: customer?.id ?? null };
    const { ok, result } = await run(() => api.post('/prescriptions', body), 'تم تسجيل الروشتة');
    if (ok) onSaved(result);
  }
  return (
    <form onSubmit={submit}>
      <Field label="اسم المريض"><input value={form.patient_name} onChange={set('patient_name')} required autoFocus /></Field>
      <div className="grid-2">
        <Field label="اسم الطبيب"><input value={form.doctor_name} onChange={set('doctor_name')} required /></Field>
        <Field label="رقم ترخيص الطبيب"><input value={form.doctor_license} onChange={set('doctor_license')} /></Field>
      </div>
      <Field label="تاريخ الروشتة"><input type="date" max={today()} value={form.issued_date} onChange={set('issued_date')} required /></Field>
      <Field label="ملاحظات"><textarea value={form.notes} onChange={set('notes')} /></Field>
      <button className="btn" disabled={busy}>حفظ الروشتة</button>
    </form>
  );
}

export default function Prescriptions() {
  const [q, setQ] = useState('');
  const [creating, setCreating] = useState(false);
  const list = useAsync(() => api.get(`/prescriptions?q=${encodeURIComponent(q)}&limit=100`), [q]);
  return (
    <>
      <PageHeader title="الروشتات">
        <input placeholder="بحث باسم المريض أو الطبيب" value={q} onChange={(e) => setQ(e.target.value)} />
        <button className="btn" onClick={() => setCreating(true)}>+ روشتة جديدة</button>
      </PageHeader>
      <Async state={list}>
        {(d) => <Table rows={d.rows} columns={[
          { header: '#', key: 'id' }, { header: 'المريض', key: 'patient_name' },
          { header: 'الطبيب', key: 'doctor_name' }, { header: 'تاريخ الروشتة', render: (r) => fmtDate(r.issued_date) },
          { header: 'سجّلها', key: 'pharmacist_name' },
        ]} />}
      </Async>
      {creating && <Modal title="روشتة جديدة" onClose={() => setCreating(false)}><PrescriptionForm onSaved={() => { setCreating(false); list.reload(); }} /></Modal>}
    </>
  );
}
