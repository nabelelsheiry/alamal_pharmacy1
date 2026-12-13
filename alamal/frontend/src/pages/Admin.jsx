import { useState } from 'react';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';
import { Async, Badge, Field, Modal, PageHeader, ROLE_LABEL, Table, Tabs, useAction, useAsync } from '../ui.jsx';

function UserForm({ user, onSaved }) {
  const [f, setF] = useState({ username: user?.username || '', full_name: user?.full_name || '', role: user?.role || 'cashier', password: '', active: user?.active ?? true });
  const [run, busy] = useAction();
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  async function submit(e) {
    e.preventDefault();
    const call = user
      ? () => api.patch(`/users/${user.id}`, { full_name: f.full_name, role: f.role, active: f.active, ...(f.password ? { password: f.password } : {}) })
      : () => api.post('/users', { username: f.username, full_name: f.full_name, role: f.role, password: f.password });
    const { ok } = await run(call, 'تم الحفظ');
    if (ok) onSaved();
  }
  return (
    <form onSubmit={submit}>
      {!user && <Field label="اسم المستخدم" hint="حروف إنجليزية صغيرة وأرقام"><input value={f.username} onChange={set('username')} required autoFocus /></Field>}
      <Field label="الاسم"><input value={f.full_name} onChange={set('full_name')} required /></Field>
      <Field label="الصلاحية"><select value={f.role} onChange={set('role')}>{Object.entries(ROLE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
      <Field label={user ? 'كلمة مرور جديدة (اتركها فارغة لعدم التغيير)' : 'كلمة المرور (8 أحرف على الأقل)'}><input type="password" minLength={8} value={f.password} onChange={set('password')} required={!user} autoComplete="new-password" /></Field>
      {user && <label className="check"><input type="checkbox" checked={f.active} onChange={set('active')} /> الحساب نشط</label>}
      <button className="btn" disabled={busy}>حفظ</button>
    </form>
  );
}

function Users() {
  const list = useAsync(() => api.get('/users'), []);
  const [editing, setEditing] = useState(null);
  return (
    <>
      <div className="row" style={{ marginBottom: '1rem' }}><button className="btn" onClick={() => setEditing('new')}>+ مستخدم جديد</button></div>
      <Async state={list}>{(d) => <Table rows={d.rows} columns={[
        { header: 'المستخدم', key: 'username' }, { header: 'الاسم', key: 'full_name' }, { header: 'الصلاحية', render: (r) => ROLE_LABEL[r.role] },
        { header: 'الحالة', render: (r) => <Badge kind={r.active ? 'ok' : 'bad'}>{r.active ? 'نشط' : 'معطل'}</Badge> },
        { header: '', render: (r) => <button className="btn secondary small" onClick={() => setEditing(r)}>تعديل</button> },
      ]} />}</Async>
      {editing && <Modal title={editing === 'new' ? 'مستخدم جديد' : 'تعديل مستخدم'} onClose={() => setEditing(null)}><UserForm user={editing === 'new' ? null : editing} onSaved={() => { setEditing(null); list.reload(); }} /></Modal>}
    </>
  );
}

function Settings() {
  const settings = useAsync(() => api.get('/settings'), []);
  const [form, setForm] = useState(null);
  const [run, busy] = useAction();
  const f = form || settings.data;
  const set = (k, num) => (e) => setForm({ ...f, [k]: num ? Number(e.target.value) : e.target.value });
  return (
    <Async state={settings}>{() => (
      <form className="card" style={{ maxWidth: 640 }} onSubmit={async (e) => { e.preventDefault(); const { ok } = await run(() => api.put('/settings', f), 'تم حفظ الإعدادات'); if (ok) { setForm(null); settings.reload(); } }}>
        <h2>بيانات الصيدلية (تظهر على الفاتورة)</h2>
        <Field label="اسم الصيدلية"><input value={f.pharmacy_name} onChange={set('pharmacy_name')} required /></Field>
        <div className="grid-2">
          <Field label="التليفون"><input value={f.pharmacy_phone} onChange={set('pharmacy_phone')} /></Field>
          <Field label="العنوان"><input value={f.pharmacy_address} onChange={set('pharmacy_address')} /></Field>
        </div>
        <Field label="نص أسفل الفاتورة"><input value={f.invoice_footer} onChange={set('invoice_footer')} /></Field>
        <h2>قواعد التنبيه والتوقع (بدون برمجة)</h2>
        <div className="grid-3">
          <Field label="تنبيه الصلاحية قبل (يوم)"><input type="number" min="1" max="365" value={f.near_expiry_days} onChange={set('near_expiry_days', true)} /></Field>
          <Field label="أسابيع تحليل المبيعات"><input type="number" min="4" max="52" value={f.forecast_weeks} onChange={set('forecast_weeks', true)} /></Field>
          <Field label="أسابيع التغطية المستهدفة"><input type="number" min="1" max="26" value={f.target_cover_weeks} onChange={set('target_cover_weeks', true)} /></Field>
        </div>
        <button className="btn" disabled={busy || !form}>حفظ الإعدادات</button>
      </form>
    )}</Async>
  );
}

function Password() {
  const [f, setF] = useState({ current_password: '', new_password: '' });
  const [run, busy] = useAction();
  return (
    <form className="card" style={{ maxWidth: 420 }} onSubmit={async (e) => { e.preventDefault(); const { ok } = await run(() => api.post('/auth/change-password', f), 'تم تغيير كلمة المرور'); if (ok) setF({ current_password: '', new_password: '' }); }}>
      <h2>تغيير كلمة مروري</h2>
      <Field label="كلمة المرور الحالية"><input type="password" value={f.current_password} onChange={(e) => setF({ ...f, current_password: e.target.value })} autoComplete="current-password" required /></Field>
      <Field label="كلمة المرور الجديدة (8 أحرف على الأقل)"><input type="password" minLength={8} value={f.new_password} onChange={(e) => setF({ ...f, new_password: e.target.value })} autoComplete="new-password" required /></Field>
      <button className="btn" disabled={busy}>تغيير</button>
    </form>
  );
}

export default function Admin() {
  const { user } = useAuth();
  const [tab, setTab] = useState('users');
  return (
    <>
      <PageHeader title={`المستخدمون والإعدادات — ${user.full_name}`} />
      <Tabs value={tab} onChange={setTab} tabs={[['users', 'المستخدمون'], ['settings', 'الإعدادات'], ['password', 'كلمة المرور']]} />
      {tab === 'users' && <Users />}{tab === 'settings' && <Settings />}{tab === 'password' && <Password />}
    </>
  );
}
