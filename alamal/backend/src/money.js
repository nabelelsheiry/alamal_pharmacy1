// All money arithmetic is done in integer cents. NUMERIC columns arrive as strings ("12.50").

function toCents(value) {
  const s = String(value).trim();
  if (!/^-?\d+(\.\d{1,2})?$/.test(s)) throw new TypeError(`Invalid money value: ${value}`);
  const negative = s.startsWith('-');
  const [whole, frac = ''] = s.replace('-', '').split('.');
  const cents = parseInt(whole, 10) * 100 + parseInt((frac + '00').slice(0, 2), 10);
  return negative ? -cents : cents;
}

function fromCents(cents) {
  if (!Number.isInteger(cents)) throw new TypeError(`Cents must be an integer: ${cents}`);
  const abs = Math.abs(cents);
  const text = `${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
  return cents < 0 ? `-${text}` : text;
}

module.exports = { toCents, fromCents };
