import { useState } from 'react';
import { useAuth } from '../auth.jsx';
import { errorText } from '../api.js';

export default function Login() {
  const { login } = useAuth();
  const [form, setForm] = useState({ username: '', password: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setBusy(true); setError('');
    try { await login(form.username, form.password); } catch (err) { setError(errorText(err)); } finally { setBusy(false); }
  }
  return (
    <div className="login">
      <form className="card" onSubmit={submit}>
        <h1 style={{ marginBottom: '1rem' }}>صيدلية الأمل</h1>
        <label className="field"><span>اسم المستخدم</span><input autoFocus autoComplete="username" value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} required /></label>
        <label className="field"><span>كلمة المرور</span><input type="password" autoComplete="current-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} required /></label>
        {error && <div className="alert-box bad" role="alert">{error}</div>}
        <button className="btn big" disabled={busy}>{busy ? 'جارٍ الدخول…' : 'تسجيل الدخول'}</button>
      </form>
    </div>
  );
}
