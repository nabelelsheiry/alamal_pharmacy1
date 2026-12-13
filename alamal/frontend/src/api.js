const BASE = import.meta.env.VITE_API_URL || '/api';
let token = localStorage.getItem('token');
let onUnauthorized = () => {};

export const setToken = (t) => { token = t; t ? localStorage.setItem('token', t) : localStorage.removeItem('token'); };
export const getToken = () => token;
export const setUnauthorizedHandler = (fn) => { onUnauthorized = fn; };

export class ApiError extends Error {
  constructor(status, code, message, details) { super(message); this.status = status; this.code = code; this.details = details; }
}

async function request(method, path, body, { raw = false } = {}) {
  let res;
  try {
    res = await fetch(`${BASE}${path}`, {
      method,
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, 'NETWORK', 'تعذر الاتصال بالخادم');
  }
  if (res.status === 401 && !path.startsWith('/auth/login')) onUnauthorized();
  if (res.status === 204) return null;
  if (raw && res.ok) return res.blob();
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error?.code, data.error?.message || 'حدث خطأ غير متوقع', data.error?.details);
  return data;
}

export const api = {
  get: (p) => request('GET', p),
  post: (p, b) => request('POST', p, b ?? {}),
  patch: (p, b) => request('PATCH', p, b),
  put: (p, b) => request('PUT', p, b),
  async download(path, filename) {
    const blob = await request('GET', path, undefined, { raw: true });
    const url = URL.createObjectURL(blob);
    const a = Object.assign(document.createElement('a'), { href: url, download: filename });
    a.click();
    URL.revokeObjectURL(url);
  },
};

const MESSAGES = {
  INVALID_CREDENTIALS: 'اسم المستخدم أو كلمة المرور غير صحيحة',
  TOO_MANY_ATTEMPTS: 'محاولات كثيرة، حاول لاحقاً',
  INSUFFICIENT_STOCK: 'الكمية المتاحة غير كافية (الدفعات منتهية الصلاحية لا تُباع)',
  PHARMACIST_REQUIRED: 'هذه الأصناف يصرفها الصيدلي فقط',
  PRESCRIPTION_REQUIRED: 'يجب اختيار روشتة لهذه الأصناف',
  PRESCRIPTION_ALREADY_USED: 'هذه الروشتة صُرف بها دواء مخدر من قبل',
  DISCOUNT_TOO_LARGE: 'الخصم أكبر من إجمالي الفاتورة',
  RETURN_EXCEEDS_SOLD: 'الكمية المرتجعة أكبر من المباعة',
  NEGATIVE_STOCK: 'التسوية تجعل الكمية سالبة',
  DUPLICATE: 'القيمة مسجلة من قبل',
  EXPIRED_STOCK: 'لا يمكن إدخال دفعة منتهية الصلاحية',
  OVER_RECEIPT: 'الكمية المستلمة أكبر من المطلوبة',
  BATCH_EXPIRY_MISMATCH: 'رقم التشغيلة موجود بتاريخ صلاحية مختلف',
  FORBIDDEN: 'ليست لديك صلاحية لهذا الإجراء',
  SELF_LOCKOUT: 'لا يمكنك تعطيل حسابك أو تخفيض صلاحيتك',
  VALIDATION_ERROR: 'بيانات غير صحيحة، راجع الحقول',
};
export const errorText = (e) => MESSAGES[e.code] || e.message || 'حدث خطأ غير متوقع';
