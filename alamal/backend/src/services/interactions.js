const { pool } = require('../db');
const { notFound } = require('../errors');

const SEVERITY_RANK = { major: 3, moderate: 2, minor: 1 };

/** "Amoxicillin + Clavulanic acid" -> ['amoxicillin', 'clavulanic acid'] */
function splitIngredients(text) {
  return String(text).toLowerCase().split(/\s*(?:\+|\/|,|&)\s*/).map((s) => s.trim()).filter(Boolean);
}

const pairKey = (a, b) => [a, b].sort().join('|');

/**
 * Pure rule engine (AI-03). `interactions` maps pairKey -> { severity, description }.
 * Returns warnings sorted most-severe first. It only advises; a human always decides.
 */
function evaluateWarnings({ items, interactions, allergies }) {
  const warnings = [];
  const parsed = items.map((i) => ({ ...i, ingredients: splitIngredients(i.drug.active_ingredient) }));

  for (let i = 0; i < parsed.length; i++) {
    for (let j = i + 1; j < parsed.length; j++) {
      const [x, y] = [parsed[i], parsed[j]];
      const shared = x.ingredients.filter((ing) => y.ingredients.includes(ing));
      if (shared.length) {
        warnings.push({ type: 'duplicate_therapy', severity: 'moderate', drugs: [x.drug.name, y.drug.name],
          message: `Both contain ${shared.join(', ')}`, factors: { shared_ingredients: shared } });
      }
      for (const a of x.ingredients) {
        for (const b of y.ingredients) {
          if (a === b) continue;
          const hit = interactions.get(pairKey(a, b));
          if (hit) {
            warnings.push({ type: 'interaction', severity: hit.severity, drugs: [x.drug.name, y.drug.name],
              message: hit.description, factors: { ingredients: [a, b] } });
          }
        }
      }
    }
  }

  for (const p of parsed) {
    for (const allergy of allergies) {
      const hit = p.drug.name.toLowerCase().includes(allergy) ||
        p.ingredients.some((ing) => ing.includes(allergy) || allergy.includes(ing));
      if (hit) {
        warnings.push({ type: 'allergy', severity: 'major', drugs: [p.drug.name],
          message: `Customer has a recorded allergy: ${allergy}`, factors: { allergy } });
      }
    }
    if (p.drug.max_qty_per_sale && p.quantity > p.drug.max_qty_per_sale) {
      warnings.push({ type: 'unusual_quantity', severity: 'moderate', drugs: [p.drug.name],
        message: `Quantity ${p.quantity} is above the usual maximum of ${p.drug.max_qty_per_sale}`,
        factors: { quantity: p.quantity, usual_max: p.drug.max_qty_per_sale } });
    }
  }
  return warnings.sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity]);
}

const parseAllergies = (text) =>
  String(text || '').toLowerCase().split(',').map((s) => s.trim()).filter((s) => s.length >= 3);

async function checkInteractions({ items, customer_id }) {
  const ids = [...new Set(items.map((i) => i.drug_id))];
  const { rows: drugs } = await pool.query('SELECT * FROM drugs WHERE id = ANY($1::int[])', [ids]);
  const byId = new Map(drugs.map((d) => [d.id, d]));
  for (const id of ids) if (!byId.has(id)) throw notFound(`Drug ${id}`);

  let allergies = [];
  if (customer_id) {
    const { rows: [customer] } = await pool.query('SELECT allergies FROM customers WHERE id = $1', [customer_id]);
    if (!customer) throw notFound('Customer');
    allergies = parseAllergies(customer.allergies);
  }
  const { rows } = await pool.query('SELECT ingredient_a, ingredient_b, severity, description FROM drug_interactions');
  const interactions = new Map(rows.map((r) => [pairKey(r.ingredient_a, r.ingredient_b), r]));

  const warnings = evaluateWarnings({
    items: items.map((i) => ({ drug: byId.get(i.drug_id), quantity: i.quantity })),
    interactions,
    allergies,
  });
  return { warnings };
}

module.exports = { splitIngredients, pairKey, evaluateWarnings, parseAllergies, checkInteractions };
