import { NavLink, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './auth.jsx';
import { ROLE_LABEL } from './ui.jsx';
import Login from './pages/Login.jsx';
import Counter from './pages/Counter.jsx';
import Sales from './pages/Sales.jsx';
import Drugs from './pages/Drugs.jsx';
import Inventory from './pages/Inventory.jsx';
import Customers from './pages/Customers.jsx';
import Prescriptions from './pages/Prescriptions.jsx';
import Purchasing from './pages/Purchasing.jsx';
import Reports from './pages/Reports.jsx';
import Insights from './pages/Insights.jsx';
import Admin from './pages/Admin.jsx';

const ALL = ['cashier', 'pharmacist', 'manager'];
const CLINICAL = ['pharmacist', 'manager'];
const MANAGER = ['manager'];

// One table drives both the sidebar and the routes, so a screen can never be routable but un-guarded.
const SCREENS = [
  { path: '/', label: 'الكاشير', roles: ALL, element: <Counter /> },
  { path: '/sales', label: 'الفواتير والمرتجعات', roles: ALL, element: <Sales /> },
  { path: '/drugs', label: 'الأدوية', roles: ALL, element: <Drugs /> },
  { path: '/inventory', label: 'المخزون والتنبيهات', roles: ALL, element: <Inventory /> },
  { path: '/customers', label: 'العملاء', roles: ALL, element: <Customers /> },
  { path: '/prescriptions', label: 'الروشتات', roles: CLINICAL, element: <Prescriptions /> },
  { path: '/purchasing', label: 'المشتريات', roles: MANAGER, element: <Purchasing /> },
  { path: '/reports', label: 'التقارير', roles: MANAGER, element: <Reports /> },
  { path: '/insights', label: 'التحليلات الذكية', roles: CLINICAL, element: <Insights /> },
  { path: '/admin', label: 'المستخدمون والإعدادات', roles: MANAGER, element: <Admin /> },
];

function Shell() {
  const { user, logout, can } = useAuth();
  const screens = SCREENS.filter((s) => can(...s.roles));
  return (
    <div className="shell">
      <nav className="sidebar no-print" aria-label="القائمة الرئيسية">
        <div className="brand"><span className="brand-mark" aria-hidden="true" /> صيدلية الأمل</div>
        {screens.map((s) => <NavLink key={s.path} to={s.path} end={s.path === '/'}>{s.label}</NavLink>)}
        <div className="spacer" />
        <div className="userbox">
          {user.full_name}<br />{ROLE_LABEL[user.role]}
          <button onClick={logout}>تسجيل الخروج</button>
        </div>
      </nav>
      <main>
        <Routes>
          {screens.map((s) => <Route key={s.path} path={s.path} element={s.element} />)}
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
    </div>
  );
}

function Gate() {
  const { user, ready } = useAuth();
  if (!ready) return <p className="empty">جارٍ التحميل…</p>;
  return user ? <Shell /> : <Login />;
}

export default function App() {
  return <AuthProvider><Gate /></AuthProvider>;
}
