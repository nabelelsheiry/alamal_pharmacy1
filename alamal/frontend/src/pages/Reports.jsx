import { useState } from 'react';
import { api, errorText } from '../api.js';
import { Async, PageHeader, Table, Tabs, fmtDate, fmtDateTime, money, today, useAsync, useToast } from '../ui.jsx';

const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
const m = (k) => (r) => money(r[k]);

const REPORTS = {
  sales: { label: 'المبيعات', path: '/reports/sales', dates: true, columns: [
    { header: 'اليوم', render: (r) => fmtDate(r.day) }, { header: 'عدد الفواتير', num: true, key: 'invoices' }, { header: 'الإجمالي', num: true, render: m('subtotal') },
    { header: 'الخصومات', num: true, render: m('discount') }, { header: 'المبيعات', num: true, render: m('total') }, { header: 'المرتجعات', num: true, render: m('refunds') }, { header: 'الصافي', num: true, render: m('net') }] },
  top: { label: 'الأكثر مبيعاً', path: '/reports/top-selling', dates: true, columns: [
    { header: 'الدواء', render: (r) => `${r.name} ${r.strength}` }, { header: 'الوحدات المباعة', num: true, key: 'units' }, { header: 'الإيراد', num: true, render: m('revenue') }] },
  inventory: { label: 'قيمة المخزون', path: '/reports/inventory', columns: [
    { header: 'الدواء', render: (r) => `${r.name} ${r.strength}` }, { header: 'المتاح', num: true, key: 'stock' }, { header: 'منتهي', num: true, key: 'expired_qty' },
    { header: 'قيمة التكلفة', num: true, render: m('cost_value') }, { header: 'قيمة البيع', num: true, render: m('retail_value') }] },
  expiry: { label: 'الصلاحية', path: '/reports/expiry', columns: [
    { header: 'الدواء', render: (r) => `${r.name} ${r.strength}` }, { header: 'التشغيلة', key: 'batch_number' }, { header: 'الصلاحية', render: (r) => fmtDate(r.expiry_date) },
    { header: 'المتبقي (يوم)', num: true, key: 'days_left' }, { header: 'الكمية', num: true, key: 'quantity' }] },
  controlled: { label: 'سجل المخدرات', path: '/reports/controlled-register', dates: true, columns: [
    { header: 'التاريخ', render: (r) => fmtDateTime(r.created_at) }, { header: 'النوع', render: (r) => (r.entry_type === 'dispense' ? 'صرف' : 'مرتجع') },
    { header: 'الدواء', render: (r) => `${r.drug} ${r.strength}` }, { header: 'التشغيلة', key: 'batch_number' }, { header: 'الكمية', num: true, key: 'quantity' },
    { header: 'المريض', key: 'patient_name' }, { header: 'الطبيب', key: 'doctor_name' }, { header: 'الفاتورة', key: 'invoice_no' }, { header: 'الصيدلي', key: 'dispensed_by' }] },
};

export default function Reports() {
  const toast = useToast();
  const [tab, setTab] = useState('sales');
  const [from, setFrom] = useState(daysAgo(29));
  const [to, setTo] = useState(today());
  const r = REPORTS[tab];
  const query = r.dates ? `?from=${from}&to=${to}` : '';
  const state = useAsync(() => api.get(`${r.path}${query}`), [tab, from, to]);
  const exportCsv = () => api.download(`${r.path}${query}${query ? '&' : '?'}format=csv`, `${tab}-report.csv`).catch((e) => toast(errorText(e), 'error'));
  return (
    <>
      <PageHeader title="التقارير">
        {r.dates && <><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="من" /><input type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label="إلى" /></>}
        <button className="btn secondary" onClick={exportCsv}>تصدير Excel/CSV</button>
        <button className="btn secondary no-print" onClick={() => window.print()}>طباعة</button>
      </PageHeader>
      <Tabs value={tab} onChange={setTab} tabs={Object.entries(REPORTS).map(([k, v]) => [k, v.label])} />
      <div className="print-area"><Async state={state}>{(d) => <Table rows={d.rows} rowKey="__none" columns={r.columns} />}</Async></div>
    </>
  );
}
