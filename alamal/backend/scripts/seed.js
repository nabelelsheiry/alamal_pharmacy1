// Demo data for development/training. Refuses to run in production unless ALLOW_SEED=1.
const bcrypt = require('bcryptjs');
const config = require('../src/config');
const { pool } = require('../src/db');
const { migrate } = require('../src/migrate');

// [name, ingredient, form, strength, price, reorder, controlled, rx, maxQty]
const DRUGS = [
  ['Panadol', 'Paracetamol', 'Tablet', '500mg', '32.00', 30, false, false, 6],
  ['Cetamol', 'Paracetamol', 'Tablet', '500mg', '24.00', 20, false, false, 6],
  ['Brufen', 'Ibuprofen', 'Tablet', '400mg', '38.00', 20, false, false, 6],
  ['Cataflam', 'Diclofenac', 'Tablet', '50mg', '45.00', 15, false, false, 4],
  ['Augmentin', 'Amoxicillin + Clavulanic acid', 'Tablet', '1g', '135.00', 15, false, true, 3],
  ['Amoxil', 'Amoxicillin', 'Capsule', '500mg', '60.00', 15, false, true, 3],
  ['Zithromax', 'Azithromycin', 'Tablet', '500mg', '98.00', 10, false, true, 2],
  ['Coumadin', 'Warfarin', 'Tablet', '5mg', '55.00', 10, false, true, 2],
  ['Concor', 'Bisoprolol', 'Tablet', '5mg', '88.00', 10, false, true, 3],
  ['Glucophage', 'Metformin', 'Tablet', '500mg', '42.00', 20, false, true, 4],
  ['Lantus', 'Insulin glargine', 'Injection', '100IU/ml', '650.00', 5, false, true, 2],
  ['Nexium', 'Esomeprazole', 'Tablet', '40mg', '120.00', 10, false, false, 3],
  ['Voltaren', 'Diclofenac', 'Gel', '1%', '52.00', 10, false, false, 3],
  ['Otrivin', 'Xylometazoline', 'Nasal spray', '0.1%', '36.00', 10, false, false, 3],
  ['Ventolin', 'Salbutamol', 'Inhaler', '100mcg', '48.00', 10, false, false, 2],
  ['Claritine', 'Loratadine', 'Tablet', '10mg', '40.00', 15, false, false, 4],
  ['Congestal', 'Paracetamol + Pseudoephedrine', 'Tablet', '500mg', '30.00', 15, false, false, 4],
  ['Vitamin C Redoxon', 'Ascorbic acid', 'Effervescent', '1000mg', '85.00', 10, false, false, 4],
  ['Rivotril', 'Clonazepam', 'Tablet', '2mg', '70.00', 5, true, true, 2],
  ['Tramal', 'Tramadol', 'Capsule', '50mg', '75.00', 5, true, true, 2],
  ['Xanax', 'Alprazolam', 'Tablet', '0.5mg', '65.00', 5, true, true, 2],
  ['Dettol Antiseptic', 'Chloroxylenol', 'Liquid', '250ml', '58.00', 8, false, false, 3],
];
const INTERACTIONS = [
  ['ibuprofen', 'warfarin', 'major', 'NSAIDs with warfarin increase the risk of serious bleeding'],
  ['diclofenac', 'warfarin', 'major', 'NSAIDs with warfarin increase the risk of serious bleeding'],
  ['clonazepam', 'tramadol', 'major', 'Opioid with benzodiazepine: risk of profound sedation and respiratory depression'],
  ['alprazolam', 'tramadol', 'major', 'Opioid with benzodiazepine: risk of profound sedation and respiratory depression'],
  ['azithromycin', 'warfarin', 'moderate', 'May increase the anticoagulant effect of warfarin'],
  ['bisoprolol', 'salbutamol', 'moderate', 'Beta-blocker may reduce the effect of salbutamol'],
  ['ibuprofen', 'diclofenac', 'moderate', 'Two NSAIDs together raise the risk of stomach bleeding'],
];

async function seed() {
  if (config.isProd && process.env.ALLOW_SEED !== '1') throw new Error('Refusing to seed in production (set ALLOW_SEED=1 to override)');
  await migrate(pool);
  const { rows: [{ n }] } = await pool.query('SELECT COUNT(*)::int AS n FROM users');
  if (n > 0) { console.log('Database already has users; skipping seed.'); return; }

  const users = [['manager', 'مدير الصيدلية', 'manager'], ['pharmacist', 'د. سارة', 'pharmacist'], ['cashier', 'أحمد الكاشير', 'cashier']];
  const ids = {};
  for (const [username, full, role] of users) {
    const { rows: [u] } = await pool.query('INSERT INTO users (username, full_name, password_hash, role) VALUES ($1, $2, $3, $4) RETURNING id',
      [username, full, await bcrypt.hash(`${username}123`, 10), role]);
    ids[username] = u.id;
  }
  for (const [name, phone] of [['المتحدة للأدوية', '0223456789'], ['العربية للتوزيع الدوائي', '0233344455']]) {
    await pool.query('INSERT INTO suppliers (name, phone) VALUES ($1, $2)', [name, phone]);
  }
  await pool.query(`INSERT INTO customers (name, phone, allergies) VALUES ('محمد حسن', '01012345678', 'Penicillin'), ('منى عادل', '01198765432', '')`);
  for (const [x, y, sev, desc] of INTERACTIONS) {
    const [a, b] = [x, y].sort(); // table requires ingredient_a < ingredient_b
    await pool.query('INSERT INTO drug_interactions (ingredient_a, ingredient_b, severity, description) VALUES ($1, $2, $3, $4)', [a, b, sev, desc]);
  }

  const drugIds = [];
  let i = 0;
  for (const [name, ing, form, strength, price, reorder, ctrl, rx, maxQty] of DRUGS) {
    i++;
    const { rows: [d] } = await pool.query(
      `INSERT INTO drugs (barcode, name, active_ingredient, form, strength, unit_price, reorder_level, is_controlled, requires_prescription, max_qty_per_sale)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id, unit_price`,
      [`62200000${String(i).padStart(5, '0')}`, name, ing, form, strength, price, reorder, ctrl, rx, maxQty]);
    drugIds.push(d);
    // Two batches per drug: an early-expiring one and a later one. A few are deliberately low / near expiry.
    const early = i % 7 === 0 ? 25 : 120, qtyEarly = i % 5 === 0 ? 3 : 18, qtyLate = i % 6 === 0 ? 0 : 40;
    await pool.query(`INSERT INTO batches (drug_id, batch_number, expiry_date, quantity, cost_price) VALUES
      ($1, $2, CURRENT_DATE + $3::int, $4, $5), ($1, $6, CURRENT_DATE + 420, $7, $5)`,
      [d.id, `A${i}-24`, early, qtyEarly, (Number(price) * 0.7).toFixed(2), `B${i}-25`, qtyLate]);
  }

  // Eight weeks of OTC sales so forecasting has something to learn from (deterministic pattern).
  const otc = drugIds.slice(0, 3).concat(drugIds.slice(11, 18));
  for (let day = 1; day <= 56; day++) {
    for (const [k, d] of otc.entries()) {
      const qty = 1 + ((day * (k + 3)) % 4) + (day > 28 ? 1 : 0);
      const total = (Number(d.unit_price) * qty).toFixed(2);
      const { rows: [s] } = await pool.query(
        `INSERT INTO sales (invoice_no, cashier_id, subtotal, discount, total, created_at) VALUES ($1, $2, $3, 0, $3, now() - ($4::int * interval '1 day')) RETURNING id`,
        [`SEED-${day}-${k}`, ids.cashier, total, day]);
      const { rows: [b] } = await pool.query('SELECT id FROM batches WHERE drug_id = $1 ORDER BY expiry_date LIMIT 1', [d.id]);
      await pool.query('INSERT INTO sale_items (sale_id, drug_id, batch_id, quantity, unit_price, line_total) VALUES ($1, $2, $3, $4, $5, $6)', [s.id, d.id, b.id, qty, d.unit_price, total]);
    }
  }
  console.log('Seeded demo data. Logins (change them!): manager/manager123, pharmacist/pharmacist123, cashier/cashier123');
}

seed().catch((e) => { console.error(e.message); process.exitCode = 1; }).finally(() => pool.end());
