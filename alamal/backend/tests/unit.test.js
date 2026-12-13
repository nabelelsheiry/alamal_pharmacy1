const test = require('node:test');
const assert = require('node:assert/strict');
const { toCents, fromCents } = require('../src/money');
const { mergeLines, allocateFefo } = require('../src/services/sales');
const { splitIngredients, evaluateWarnings, parseAllergies, pairKey } = require('../src/services/interactions');
const ai = require('../src/services/ai');
const { toCsv } = require('../src/csv');

test('money: converts strings to exact cents and back', () => {
  assert.equal(toCents('12.50'), 1250);
  assert.equal(toCents('0.1'), 10);
  assert.equal(toCents('7'), 700);
  assert.equal(toCents('-3.05'), -305);
  assert.equal(fromCents(1250), '12.50');
  assert.equal(fromCents(5), '0.05');
  assert.equal(fromCents(-305), '-3.05');
  assert.equal(fromCents(0), '0.00');
});

test('money: avoids floating point drift', () => {
  const total = 3 * toCents('0.10') + toCents('0.20');
  assert.equal(fromCents(total), '0.50');
});

test('money: rejects malformed values', () => {
  for (const bad of ['abc', '1.234', '', '1,5', '--1']) assert.throws(() => toCents(bad), TypeError, bad);
  assert.throws(() => fromCents(1.5), TypeError);
});

test('mergeLines: sums duplicates and sorts by key', () => {
  const merged = mergeLines([{ drug_id: 5, quantity: 1 }, { drug_id: 2, quantity: 3 }, { drug_id: 5, quantity: 4 }], 'drug_id');
  assert.deepEqual(merged, [{ drug_id: 2, quantity: 3 }, { drug_id: 5, quantity: 5 }]);
});

test('allocateFefo: takes earliest batches first and splits across batches', () => {
  const batches = [{ id: 1, quantity: 3 }, { id: 2, quantity: 5 }, { id: 3, quantity: 10 }];
  assert.deepEqual(allocateFefo(batches, 2), [{ batch_id: 1, quantity: 2 }]);
  assert.deepEqual(allocateFefo(batches, 3), [{ batch_id: 1, quantity: 3 }]);
  assert.deepEqual(allocateFefo(batches, 9), [{ batch_id: 1, quantity: 3 }, { batch_id: 2, quantity: 5 }, { batch_id: 3, quantity: 1 }]);
});

test('allocateFefo: returns null when stock is insufficient or empty', () => {
  assert.equal(allocateFefo([{ id: 1, quantity: 3 }], 4), null);
  assert.equal(allocateFefo([], 1), null);
});

test('forecastFromWeekly: weights recent weeks more and reports trend', () => {
  const flat = ai.forecastFromWeekly([10, 10, 10, 10, 10, 10, 10, 10]);
  assert.equal(flat.expected_weekly, 10);
  assert.equal(flat.trend_pct, 0);
  const rising = ai.forecastFromWeekly([10, 10, 10, 10, 20, 20, 20, 20]);
  assert.ok(rising.expected_weekly > 15, 'recent weeks dominate');
  assert.equal(rising.trend_pct, 100);
  const falling = ai.forecastFromWeekly([20, 20, 20, 20, 10, 10, 10, 10]);
  assert.equal(falling.trend_pct, -50);
});

test('forecastFromWeekly: handles no history and brand-new products', () => {
  assert.deepEqual(ai.forecastFromWeekly([0, 0, 0, 0]), { expected_weekly: 0, trend_pct: 0 });
  assert.equal(ai.forecastFromWeekly([0, 0, 0, 0, 5, 5, 5, 5]).trend_pct, null);
});

test('suggestOrderQuantity: covers target weeks minus stock and open orders', () => {
  const s = ai.suggestOrderQuantity({ expectedWeekly: 10, targetWeeks: 4, reorderLevel: 5, stock: 12, onOrder: 8 });
  assert.equal(s.suggested_qty, 20);
  assert.equal(s.weeks_of_cover, 1.2);
});

test('suggestOrderQuantity: never negative, falls back to reorder level without history', () => {
  assert.equal(ai.suggestOrderQuantity({ expectedWeekly: 1, targetWeeks: 4, reorderLevel: 2, stock: 50, onOrder: 0 }).suggested_qty, 0);
  const none = ai.suggestOrderQuantity({ expectedWeekly: 0, targetWeeks: 4, reorderLevel: 10, stock: 3, onOrder: 0 });
  assert.equal(none.suggested_qty, 7);
  assert.equal(none.weeks_of_cover, null);
});

test('assessBatchRisk: no risk when demand will clear the batch', () => {
  assert.equal(ai.assessBatchRisk({ qty: 10, aheadQty: 0, dailyRate: 1, daysToExpiry: 60 }), null);
});

test('assessBatchRisk: recommends action by urgency', () => {
  assert.equal(ai.assessBatchRisk({ qty: 10, aheadQty: 0, dailyRate: 0, daysToExpiry: 90 }).action, 'return_to_supplier');
  assert.equal(ai.assessBatchRisk({ qty: 10, aheadQty: 0, dailyRate: 0.1, daysToExpiry: 20 }).action, 'discount');
  const mild = ai.assessBatchRisk({ qty: 10, aheadQty: 0, dailyRate: 0.1, daysToExpiry: 60 });
  assert.equal(mild.units_at_risk, 4);
  assert.equal(mild.action, 'sell_first');
});

test('assessBatchRisk: stock ahead in FEFO order raises the risk', () => {
  assert.equal(ai.assessBatchRisk({ qty: 5, aheadQty: 20, dailyRate: 0.25, daysToExpiry: 60 }).units_at_risk, 5);
});

test('isOutlier: needs enough history and a real deviation', () => {
  assert.equal(ai.isOutlier(100, [1, 2, 3]), false);
  const history = [2, 3, 2, 3, 2, 3, 2, 3];
  assert.equal(ai.isOutlier(3, history), false);
  assert.equal(ai.isOutlier(10, history), true);
  assert.equal(ai.isOutlier(5, [2, 2, 2, 2, 2]), true, 'zero variance history');
});

test('splitIngredients: handles combinations and case', () => {
  assert.deepEqual(splitIngredients('Amoxicillin + Clavulanic Acid'), ['amoxicillin', 'clavulanic acid']);
  assert.deepEqual(splitIngredients('Paracetamol'), ['paracetamol']);
  assert.deepEqual(splitIngredients(' a / b , c '), ['a', 'b', 'c']);
});

test('parseAllergies: ignores blanks and too-short tokens', () => {
  assert.deepEqual(parseAllergies('Penicillin, , NSAID,x'), ['penicillin', 'nsaid']);
  assert.deepEqual(parseAllergies(null), []);
});

const drug = (name, ingredient, extra = {}) => ({ name, active_ingredient: ingredient, max_qty_per_sale: null, ...extra });

test('evaluateWarnings: interaction, duplicate therapy, allergy, unusual quantity', () => {
  const interactions = new Map([[pairKey('warfarin', 'ibuprofen'), { severity: 'major', description: 'Bleeding risk' }]]);
  const w = evaluateWarnings({
    items: [
      { drug: drug('Coumadin', 'Warfarin'), quantity: 1 },
      { drug: drug('Brufen', 'Ibuprofen'), quantity: 1 },
      { drug: drug('Advil', 'Ibuprofen'), quantity: 1 },
      { drug: drug('Zolpidem', 'Zolpidem', { max_qty_per_sale: 2 }), quantity: 5 },
    ],
    interactions, allergies: ['zolpidem'],
  });
  const types = w.map((x) => x.type);
  assert.ok(types.includes('interaction'));
  assert.ok(types.includes('duplicate_therapy'));
  assert.ok(types.includes('allergy'));
  assert.ok(types.includes('unusual_quantity'));
  assert.equal(w[0].severity, 'major');
});

test('evaluateWarnings: clean basket produces no warnings', () => {
  assert.deepEqual(evaluateWarnings({ items: [{ drug: drug('Panadol', 'Paracetamol'), quantity: 2 }], interactions: new Map(), allergies: [] }), []);
});

test('toCsv: escapes, adds BOM and neutralises formula injection', () => {
  const csv = toCsv([{ name: 'A, "B"', note: '=SUM(A1)', n: -5 }]);
  assert.ok(csv.startsWith('\uFEFFname,note,n'));
  assert.ok(csv.includes('"A, ""B"""'));
  assert.ok(csv.includes("'=SUM(A1)"));
  assert.ok(csv.includes(',-5'));
  assert.equal(toCsv([]), '\uFEFF');
});
