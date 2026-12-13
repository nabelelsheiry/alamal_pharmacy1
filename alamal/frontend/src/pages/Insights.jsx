import { useState } from 'react';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';
import { Async, Badge, PageHeader, Table, Tabs, fmtDate, fmtDateTime, useAsync, useToast } from '../ui.jsx';

const ACTION = { sell_first: ['بيع هذه الدفعة أولاً / روّج لها', 'info'], discount: ['قدّم خصماً', 'warn'], return_to_supplier: ['رتّب مرتجعاً للمورد', 'bad'] };
const ANOMALY_LABEL = { controlled_sale: 'بيع مخدر غير معتاد', frequent_returns: 'مرتجعات كثيرة', price_change: 'تغيير سعر كبير', stock_adjustment: 'تسوية مخزون مشبوهة' };
const SEVERITY = { high: ['عالية', 'bad'], medium: ['متوسطة', 'warn'] };
const DECISION = { accepted: ['قبول', 'ok'], rejected: ['رفض', 'bad'], ignored: ['تجاهل', 'neutral'] };

/** Accept / reject buttons: every decision on an AI suggestion is stored for traceability. */
function Decide({ feature, subject, suggestion }) {
  const toast = useToast();
  const [done, setDone] = useState(null);
  const send = (decision) => api.post('/ai/decisions', { feature, subject_ref: subject, suggestion, decision }).then(() => { setDone(decision); toast('تم تسجيل القرار'); }).catch(() => toast('تعذر تسجيل القرار', 'error'));
  if (done) return <Badge kind={DECISION[done][1]}>{DECISION[done][0]}</Badge>;
  return <span className="row" style={{ gap: 4 }}><button className="btn small" onClick={() => send('accepted')}>تم التنفيذ</button><button className="btn secondary small" onClick={() => send('rejected')}>غير مناسب</button></span>;
}

export default function Insights() {
  const { can } = useAuth();
  const manager = can('manager');
  const [tab, setTab] = useState('expiry');
  const risk = useAsync(() => api.get('/ai/expiry-risk'), []);
  const anomalies = useAsync(() => (manager ? api.get('/ai/anomalies?days=30') : Promise.resolve({ rows: [] })), [manager]);
  const log = useAsync(() => (manager ? api.get('/ai/decisions') : Promise.resolve({ rows: [] })), [manager]);
  return (
    <>
      <PageHeader title="التحليلات الذكية" />
      <p className="muted">اقتراحات مبنية على بيانات المبيعات والمخزون، مع توضيح سبب كل اقتراح. لا يتم أي إجراء تلقائياً: القرار النهائي للصيدلي أو المدير، ويُسجل كل قرار.</p>
      <Tabs value={tab} onChange={setTab} tabs={[['expiry', 'خطر انتهاء الصلاحية', risk.data?.rows.length], ...(manager ? [['anomalies', 'تنبيهات غير معتادة', anomalies.data?.rows.length], ['log', 'سجل القرارات']] : [])]} />
      {tab === 'expiry' && <Async state={risk}>{(d) => <Table rows={d.rows} rowKey="batch_id" empty="لا توجد دفعات معرضة لانتهاء الصلاحية دون بيع" columns={[
        { header: 'الدواء', render: (r) => <><div className="bold">{r.name} {r.strength}</div><div className="small muted">{r.reason}</div></> },
        { header: 'التشغيلة', key: 'batch_number' }, { header: 'الصلاحية', render: (r) => fmtDate(r.expiry_date) },
        { header: 'وحدات معرضة', num: true, key: 'units_at_risk' },
        { header: 'الإجراء المقترح', render: (r) => <Badge kind={ACTION[r.action][1]}>{ACTION[r.action][0]}</Badge> },
        { header: 'قرارك', render: (r) => <Decide feature="expiry_risk" subject={`batch:${r.batch_id}`} suggestion={r} /> },
      ]} />}</Async>}
      {tab === 'anomalies' && <Async state={anomalies}>{(d) => <Table rows={d.rows} rowKey="subject_ref" empty="لا توجد حالات غير معتادة خلال آخر 30 يوم" columns={[
        { header: 'النوع', render: (r) => ANOMALY_LABEL[r.type] }, { header: 'الخطورة', render: (r) => <Badge kind={SEVERITY[r.severity][1]}>{SEVERITY[r.severity][0]}</Badge> },
        { header: 'التفاصيل', key: 'message' }, { header: 'الوقت', render: (r) => fmtDateTime(r.occurred_at) },
        { header: 'قرارك', render: (r) => <Decide feature="anomaly" subject={r.subject_ref} suggestion={r} /> },
      ]} />}</Async>}
      {tab === 'log' && <Async state={log}>{(d) => <Table rows={d.rows} columns={[
        { header: 'الوقت', render: (r) => fmtDateTime(r.created_at) }, { header: 'الميزة', key: 'feature' }, { header: 'المرجع', key: 'subject_ref' },
        { header: 'القرار', render: (r) => <Badge kind={DECISION[r.decision][1]}>{DECISION[r.decision][0]}</Badge> }, { header: 'بواسطة', key: 'user_name' },
      ]} />}</Async>}
    </>
  );
}
