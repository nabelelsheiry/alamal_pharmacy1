import { api } from './api.js';
import { Async, fmtDateTime, money, useAsync } from './ui.jsx';

/** Printable invoice. window.print() shows only .print-area (see print styles). */
export default function Invoice({ sale }) {
  const settings = useAsync(() => api.get('/settings'), []);
  return (
    <Async state={settings}>
      {(s) => (
        <div className="invoice print-area">
          <h3>{s.pharmacy_name}</h3>
          {s.pharmacy_address && <div className="center">{s.pharmacy_address}</div>}
          {s.pharmacy_phone && <div className="center">{s.pharmacy_phone}</div>}
          <hr />
          <div>فاتورة رقم: <b>{sale.invoice_no}</b></div>
          <div>التاريخ: {fmtDateTime(sale.created_at)}</div>
          <div>الكاشير: {sale.cashier_name}</div>
          {sale.customer_name && <div>العميل: {sale.customer_name}</div>}
          <hr />
          <table>
            <thead><tr><th>الصنف</th><th>الكمية</th><th>السعر</th><th>الإجمالي</th></tr></thead>
            <tbody>
              {sale.items.map((i) => (
                <tr key={i.id}>
                  <td>{i.name} {i.strength}</td><td className="num">{i.quantity}</td>
                  <td className="num">{Number(i.unit_price).toFixed(2)}</td><td className="num">{Number(i.line_total).toFixed(2)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <hr />
          <div className="row" style={{ justifyContent: 'space-between' }}><span>الإجمالي</span><span>{money(sale.subtotal)}</span></div>
          {Number(sale.discount) > 0 && <div className="row" style={{ justifyContent: 'space-between' }}><span>الخصم</span><span>- {money(sale.discount)}</span></div>}
          <div className="row bold" style={{ justifyContent: 'space-between', fontSize: '1.1rem' }}><span>المطلوب</span><span>{money(sale.total)}</span></div>
          <div>طريقة الدفع: {sale.payment_method === 'cash' ? 'نقدي' : 'بطاقة'}</div>
          <hr />
          <div className="center">{s.invoice_footer}</div>
        </div>
      )}
    </Async>
  );
}
