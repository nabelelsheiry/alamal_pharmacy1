-- Al-Amal Pharmacy Management System: initial schema (PostgreSQL 14+)
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE TYPE user_role         AS ENUM ('cashier', 'pharmacist', 'manager');
CREATE TYPE payment_method    AS ENUM ('cash', 'card');
CREATE TYPE sale_status       AS ENUM ('completed', 'partially_returned', 'fully_returned');
CREATE TYPE po_status         AS ENUM ('draft', 'sent', 'partially_received', 'received', 'cancelled');
CREATE TYPE adjustment_reason AS ENUM ('damage', 'expired_writeoff', 'count_correction', 'theft_loss', 'other');

CREATE TABLE users (
  id            SERIAL PRIMARY KEY,
  username      TEXT NOT NULL UNIQUE CHECK (username = lower(username) AND length(username) >= 3),
  full_name     TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role          user_role NOT NULL,
  active        BOOLEAN NOT NULL DEFAULT TRUE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE suppliers (
  id         SERIAL PRIMARY KEY,
  name       TEXT NOT NULL UNIQUE,
  phone      TEXT,
  email      TEXT,
  address    TEXT,
  active     BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE customers (
  id         SERIAL PRIMARY KEY,
  name       TEXT NOT NULL,
  phone      TEXT UNIQUE,
  allergies  TEXT NOT NULL DEFAULT '',   -- comma separated active ingredients / drug names
  notes      TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE drugs (
  id                    SERIAL PRIMARY KEY,
  barcode               TEXT UNIQUE,
  name                  TEXT NOT NULL,
  active_ingredient     TEXT NOT NULL,
  form                  TEXT NOT NULL,
  strength              TEXT NOT NULL,
  unit_price            NUMERIC(12,2) NOT NULL CHECK (unit_price >= 0),
  reorder_level         INTEGER NOT NULL DEFAULT 10 CHECK (reorder_level >= 0),
  max_qty_per_sale      INTEGER CHECK (max_qty_per_sale > 0),
  is_controlled         BOOLEAN NOT NULL DEFAULT FALSE,
  requires_prescription BOOLEAN NOT NULL DEFAULT FALSE,
  active                BOOLEAN NOT NULL DEFAULT TRUE,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (name, form, strength),
  CHECK (NOT is_controlled OR requires_prescription)
);
CREATE INDEX drugs_name_trgm_idx ON drugs USING gin (lower(name) gin_trgm_ops);
CREATE INDEX drugs_ingredient_trgm_idx ON drugs USING gin (lower(active_ingredient) gin_trgm_ops);

CREATE TABLE batches (
  id           SERIAL PRIMARY KEY,
  drug_id      INTEGER NOT NULL REFERENCES drugs(id),
  batch_number TEXT NOT NULL,
  expiry_date  DATE NOT NULL,
  quantity     INTEGER NOT NULL CHECK (quantity >= 0),
  cost_price   NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (cost_price >= 0),
  supplier_id  INTEGER REFERENCES suppliers(id),
  received_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (drug_id, batch_number)
);
CREATE INDEX batches_fefo_idx ON batches (drug_id, expiry_date) WHERE quantity > 0;

CREATE TABLE prescriptions (
  id             SERIAL PRIMARY KEY,
  patient_name   TEXT NOT NULL,
  customer_id    INTEGER REFERENCES customers(id),
  doctor_name    TEXT NOT NULL,
  doctor_license TEXT,
  issued_date    DATE NOT NULL,
  notes          TEXT NOT NULL DEFAULT '',
  pharmacist_id  INTEGER NOT NULL REFERENCES users(id),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE SEQUENCE invoice_seq START 1001;
CREATE TABLE sales (
  id              SERIAL PRIMARY KEY,
  invoice_no      TEXT NOT NULL UNIQUE,
  customer_id     INTEGER REFERENCES customers(id),
  prescription_id INTEGER REFERENCES prescriptions(id),
  cashier_id      INTEGER NOT NULL REFERENCES users(id),
  payment_method  payment_method NOT NULL DEFAULT 'cash',
  subtotal        NUMERIC(12,2) NOT NULL CHECK (subtotal >= 0),
  discount        NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (discount >= 0),
  total           NUMERIC(12,2) NOT NULL CHECK (total >= 0),
  status          sale_status NOT NULL DEFAULT 'completed',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (discount <= subtotal),
  CHECK (total = subtotal - discount)
);
CREATE INDEX sales_created_idx ON sales (created_at);

CREATE TABLE sale_items (
  id           SERIAL PRIMARY KEY,
  sale_id      INTEGER NOT NULL REFERENCES sales(id),
  drug_id      INTEGER NOT NULL REFERENCES drugs(id),
  batch_id     INTEGER NOT NULL REFERENCES batches(id),
  quantity     INTEGER NOT NULL CHECK (quantity > 0),
  unit_price   NUMERIC(12,2) NOT NULL CHECK (unit_price >= 0),
  line_total   NUMERIC(12,2) NOT NULL,
  returned_qty INTEGER NOT NULL DEFAULT 0,
  CHECK (returned_qty BETWEEN 0 AND quantity),
  CHECK (line_total = unit_price * quantity)
);
CREATE INDEX sale_items_sale_idx ON sale_items (sale_id);
CREATE INDEX sale_items_drug_idx ON sale_items (drug_id);

CREATE TABLE returns (
  id            SERIAL PRIMARY KEY,
  sale_id       INTEGER NOT NULL REFERENCES sales(id),
  sale_item_id  INTEGER NOT NULL REFERENCES sale_items(id),
  quantity      INTEGER NOT NULL CHECK (quantity > 0),
  refund_amount NUMERIC(12,2) NOT NULL CHECK (refund_amount >= 0),
  restocked     BOOLEAN NOT NULL,
  reason        TEXT NOT NULL,
  user_id       INTEGER NOT NULL REFERENCES users(id),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Legal register of controlled drugs: append-only (enforced by trigger below).
CREATE TABLE controlled_drug_register (
  id              SERIAL PRIMARY KEY,
  entry_type      TEXT NOT NULL CHECK (entry_type IN ('dispense', 'return')),
  drug_id         INTEGER NOT NULL REFERENCES drugs(id),
  batch_id        INTEGER NOT NULL REFERENCES batches(id),
  sale_id         INTEGER NOT NULL REFERENCES sales(id),
  prescription_id INTEGER REFERENCES prescriptions(id),
  quantity        INTEGER NOT NULL CHECK (quantity <> 0),
  patient_name    TEXT NOT NULL,
  doctor_name     TEXT NOT NULL,
  user_id         INTEGER NOT NULL REFERENCES users(id),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE FUNCTION forbid_register_changes() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'controlled_drug_register is append-only';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER controlled_register_immutable
  BEFORE UPDATE OR DELETE ON controlled_drug_register
  FOR EACH ROW EXECUTE FUNCTION forbid_register_changes();

CREATE TABLE stock_adjustments (
  id              SERIAL PRIMARY KEY,
  batch_id        INTEGER NOT NULL REFERENCES batches(id),
  delta           INTEGER NOT NULL CHECK (delta <> 0),
  quantity_before INTEGER NOT NULL,
  reason          adjustment_reason NOT NULL,
  note            TEXT NOT NULL DEFAULT '',
  user_id         INTEGER NOT NULL REFERENCES users(id),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE SEQUENCE po_seq START 1001;
CREATE TABLE purchase_orders (
  id          SERIAL PRIMARY KEY,
  po_number   TEXT NOT NULL UNIQUE,
  supplier_id INTEGER NOT NULL REFERENCES suppliers(id),
  status      po_status NOT NULL DEFAULT 'draft',
  notes       TEXT NOT NULL DEFAULT '',
  created_by  INTEGER NOT NULL REFERENCES users(id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at     TIMESTAMPTZ
);

CREATE TABLE purchase_order_items (
  id                SERIAL PRIMARY KEY,
  po_id             INTEGER NOT NULL REFERENCES purchase_orders(id),
  drug_id           INTEGER NOT NULL REFERENCES drugs(id),
  quantity_ordered  INTEGER NOT NULL CHECK (quantity_ordered > 0),
  quantity_received INTEGER NOT NULL DEFAULT 0 CHECK (quantity_received >= 0),
  unit_cost         NUMERIC(12,2) NOT NULL CHECK (unit_cost >= 0),
  UNIQUE (po_id, drug_id),
  CHECK (quantity_received <= quantity_ordered)
);

CREATE TABLE settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
INSERT INTO settings (key, value) VALUES
  ('pharmacy_name', 'صيدلية الأمل'),
  ('pharmacy_phone', ''),
  ('pharmacy_address', ''),
  ('invoice_footer', 'شكراً لزيارتكم - مع تمنياتنا بالشفاء العاجل'),
  ('near_expiry_days', '90'),
  ('forecast_weeks', '8'),
  ('target_cover_weeks', '4');

CREATE TABLE audit_log (
  id         SERIAL PRIMARY KEY,
  user_id    INTEGER REFERENCES users(id),
  action     TEXT NOT NULL,
  entity     TEXT NOT NULL,
  entity_id  INTEGER,
  details    JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX audit_action_idx ON audit_log (action, created_at);

-- Known interactions between active ingredients (lowercase; ingredient_a < ingredient_b).
CREATE TABLE drug_interactions (
  id           SERIAL PRIMARY KEY,
  ingredient_a TEXT NOT NULL,
  ingredient_b TEXT NOT NULL,
  severity     TEXT NOT NULL CHECK (severity IN ('minor', 'moderate', 'major')),
  description  TEXT NOT NULL,
  UNIQUE (ingredient_a, ingredient_b),
  CHECK (ingredient_a < ingredient_b)
);

-- Every AI suggestion decision (accepted / rejected / ignored) for traceability.
CREATE TABLE ai_decision_log (
  id          SERIAL PRIMARY KEY,
  feature     TEXT NOT NULL CHECK (feature IN ('forecast', 'expiry_risk', 'interaction', 'search', 'anomaly')),
  subject_ref TEXT NOT NULL,
  suggestion  JSONB NOT NULL,
  decision    TEXT NOT NULL CHECK (decision IN ('accepted', 'rejected', 'ignored')),
  user_id     INTEGER NOT NULL REFERENCES users(id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
