import { useState } from 'react';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';
import { Async, Badge, Field, Modal, PageHeader, Table, useAction, useAsync } from '../ui.jsx';

export function CustomerForm({ customer, onSaved }) {
  const { can } = useAuth();
  const [form, setForm] = useState({ name: customer?.name || '', phone: customer?.phone || '', allergies: customer?.allergies || '', notes: customer?.notes || '' });
  const [run, busy] = useAction();
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  async function submit(e) {
    e.preventDefault();
    const body = { name: form.name, phone: form.phone || null, notes: form.notes, ...(can('pharmacist', 'manager') ? { allergies: form.allergies } : {}) };
    const { ok, result } = await run(() => (customer ? api.patch(`/customers/${customer.id}`, body) : api.post('/customers', body)), 'تم الحفظ');
    if (ok) onSaved(result);
  }
  return (
    <form onSubmit={submit}>
      <Field label="الاسم"><input value={form.name} onChange={set('name')} required autoFocus /></Field>
      <Field label="التليفون"><input value={form.phone} onChange={set('phone')} inputMode="tel" /></Field>
      {can('pharmacist', 'manager') && <Field label="حساسية (مواد فعالة مفصولة بفاصلة)" hint="مثال: Penicillin, Sulfa"><input value={form.allergies} onChange={set('allergies')} /></Field>}
      <Field label="ملاحظات"><textarea value={form.notes} onChange={set('notes')} /></Field>
      <button className="btn" disabled={busy}>حفظ</button>
    </form>
  );
}

export default function Customers() {
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState(null); // null | 'new' | customer
  const list = useAsync(() => api.get(`/customers?q=${encodeURIComponent(q)}&limit=100`), [q]);
  return (
    <>
      <PageHeader title="العملاء">
        <input placeholder="بحث بالاسم أو التليفون" value={q} onChange={(e) => setQ(e.target.value)} />
        <button className="btn" onClick={() => setEditing('new')}>+ عميل جديد</button>
      </PageHeader>
      <Async state={list}>
        {(d) => <Table rows={d.rows} columns={[
          { header: 'الاسم', key: 'name' }, { header: 'التليفون', render: (r) => r.phone || '—' },
          { header: 'حساسية', render: (r) => (r.allergies ? <Badge kind="bad">{r.allergies}</Badge> : '—') },
          { header: '', render: (r) => <button className="btn secondary small" onClick={() => setEditing(r)}>تعديل</button> },
        ]} />}
      </Async>
      {editing && (
        <Modal title={editing === 'new' ? 'عميل جديد' : 'تعديل عميل'} onClose={() => setEditing(null)}>
          <CustomerForm customer={editing === 'new' ? null : editing} onSaved={() => { setEditing(null); list.reload(); }} />
        </Modal>
      )}
    </>
  );
}
