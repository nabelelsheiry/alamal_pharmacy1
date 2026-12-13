// CSV output for reports. A BOM is added so Excel opens Arabic text correctly.
function cell(value) {
  if (value === null || value === undefined) return '';
  let text = String(value);
  // Neutralise spreadsheet formula injection in free-text cells (numbers are left untouched).
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function toCsv(rows) {
  if (!rows.length) return '\uFEFF';
  const headers = Object.keys(rows[0]);
  const lines = [headers.join(','), ...rows.map((r) => headers.map((h) => cell(r[h])).join(','))];
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

/** Sends rows as JSON or as a downloadable CSV, depending on ?format=. */
function sendRows(res, rows, format, filename) {
  if (format === 'csv') {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}.csv"`);
    return res.send(toCsv(rows));
  }
  return res.json({ rows });
}

module.exports = { toCsv, sendRows };
