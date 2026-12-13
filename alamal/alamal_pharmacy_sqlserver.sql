/* =====================================================================
   Al-Amal Pharmacy Management System - SQL Server schema (T-SQL)
   Equivalent of backend/migrations/001_init.sql (PostgreSQL). Same tables, same columns.
   Target: SQL Server 2017+ (uses SEQUENCE, THROW, filtered indexes, ISJSON).

   Translation notes
   - PostgreSQL ENUM types     -> NVARCHAR + CHECK (... IN (...))
   - SERIAL                    -> INT IDENTITY(1,1)
   - TEXT                      -> NVARCHAR(n) / NVARCHAR(MAX)   (Arabic-safe Unicode)
   - BOOLEAN                   -> BIT
   - TIMESTAMPTZ               -> DATETIMEOFFSET   (default SYSDATETIMEOFFSET())
   - NUMERIC(12,2)             -> DECIMAL(12,2)
   - JSONB                     -> NVARCHAR(MAX) + CHECK (ISJSON(..) = 1)
   - UNIQUE on nullable cols   -> filtered unique index (SQL Server allows only one NULL in a UNIQUE constraint)
   - GIN trigram indexes       -> no equivalent (plain indexes instead; see note at the bottom)
   - Append-only trigger       -> INSTEAD OF UPDATE, DELETE trigger that throws
   Not tested on a live SQL Server instance: run it on an empty test database first.
   ===================================================================== */

SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
GO

IF DB_ID(N'AlAmalPharmacy') IS NULL
    CREATE DATABASE [AlAmalPharmacy] COLLATE Arabic_100_CI_AS;
GO
USE [AlAmalPharmacy];
GO

/* ------------------------------ users ------------------------------ */
CREATE TABLE users (
    id            INT IDENTITY(1,1) CONSTRAINT pk_users PRIMARY KEY,
    username      NVARCHAR(40)  NOT NULL CONSTRAINT uq_users_username UNIQUE,
    full_name     NVARCHAR(150) NOT NULL,
    password_hash NVARCHAR(100) NOT NULL,
    role          NVARCHAR(20)  NOT NULL,
    active        BIT           NOT NULL CONSTRAINT df_users_active DEFAULT 1,
    created_at    DATETIMEOFFSET NOT NULL CONSTRAINT df_users_created DEFAULT SYSDATETIMEOFFSET(),
    CONSTRAINT ck_users_role     CHECK (role IN (N'cashier', N'pharmacist', N'manager')),
    -- usernames must be lowercase; compare with a binary collation because the database is case-insensitive
    CONSTRAINT ck_users_username CHECK (username COLLATE Latin1_General_BIN2 = LOWER(username) COLLATE Latin1_General_BIN2 AND LEN(username) >= 3)
);

/* ---------------------------- suppliers ---------------------------- */
CREATE TABLE suppliers (
    id         INT IDENTITY(1,1) CONSTRAINT pk_suppliers PRIMARY KEY,
    name       NVARCHAR(150) NOT NULL CONSTRAINT uq_suppliers_name UNIQUE,
    phone      NVARCHAR(40)  NULL,
    email      NVARCHAR(150) NULL,
    address    NVARCHAR(300) NULL,
    active     BIT NOT NULL CONSTRAINT df_suppliers_active DEFAULT 1,
    created_at DATETIMEOFFSET NOT NULL CONSTRAINT df_suppliers_created DEFAULT SYSDATETIMEOFFSET()
);

/* ---------------------------- customers ---------------------------- */
CREATE TABLE customers (
    id         INT IDENTITY(1,1) CONSTRAINT pk_customers PRIMARY KEY,
    name       NVARCHAR(150) NOT NULL,
    phone      NVARCHAR(40)  NULL,
    allergies  NVARCHAR(500) NOT NULL CONSTRAINT df_customers_allergies DEFAULT N'',  -- comma separated ingredients / drug names
    notes      NVARCHAR(1000) NOT NULL CONSTRAINT df_customers_notes DEFAULT N'',
    created_at DATETIMEOFFSET NOT NULL CONSTRAINT df_customers_created DEFAULT SYSDATETIMEOFFSET()
);
CREATE UNIQUE INDEX uq_customers_phone ON customers (phone) WHERE phone IS NOT NULL;

/* ------------------------------ drugs ------------------------------ */
CREATE TABLE drugs (
    id                    INT IDENTITY(1,1) CONSTRAINT pk_drugs PRIMARY KEY,
    barcode               NVARCHAR(64)  NULL,
    name                  NVARCHAR(200) NOT NULL,
    active_ingredient     NVARCHAR(200) NOT NULL,
    form                  NVARCHAR(60)  NOT NULL,
    strength              NVARCHAR(60)  NOT NULL,
    unit_price            DECIMAL(12,2) NOT NULL,
    reorder_level         INT NOT NULL CONSTRAINT df_drugs_reorder DEFAULT 10,
    max_qty_per_sale      INT NULL,
    is_controlled         BIT NOT NULL CONSTRAINT df_drugs_controlled DEFAULT 0,
    requires_prescription BIT NOT NULL CONSTRAINT df_drugs_rx DEFAULT 0,
    active                BIT NOT NULL CONSTRAINT df_drugs_active DEFAULT 1,
    created_at            DATETIMEOFFSET NOT NULL CONSTRAINT df_drugs_created DEFAULT SYSDATETIMEOFFSET(),
    updated_at            DATETIMEOFFSET NOT NULL CONSTRAINT df_drugs_updated DEFAULT SYSDATETIMEOFFSET(),
    CONSTRAINT uq_drugs_name_form_strength UNIQUE (name, form, strength),
    CONSTRAINT ck_drugs_price     CHECK (unit_price >= 0),
    CONSTRAINT ck_drugs_reorder   CHECK (reorder_level >= 0),
    CONSTRAINT ck_drugs_maxqty    CHECK (max_qty_per_sale > 0),
    CONSTRAINT ck_drugs_controlled_rx CHECK (is_controlled = 0 OR requires_prescription = 1)
);
CREATE UNIQUE INDEX uq_drugs_barcode ON drugs (barcode) WHERE barcode IS NOT NULL;
CREATE INDEX ix_drugs_name ON drugs (name);
CREATE INDEX ix_drugs_ingredient ON drugs (active_ingredient);

/* ----------------------------- batches ----------------------------- */
CREATE TABLE batches (
    id           INT IDENTITY(1,1) CONSTRAINT pk_batches PRIMARY KEY,
    drug_id      INT NOT NULL CONSTRAINT fk_batches_drug REFERENCES drugs(id),
    batch_number NVARCHAR(60) NOT NULL,
    expiry_date  DATE NOT NULL,
    quantity     INT NOT NULL,
    cost_price   DECIMAL(12,2) NOT NULL CONSTRAINT df_batches_cost DEFAULT 0,
    supplier_id  INT NULL CONSTRAINT fk_batches_supplier REFERENCES suppliers(id),
    received_at  DATETIMEOFFSET NOT NULL CONSTRAINT df_batches_received DEFAULT SYSDATETIMEOFFSET(),
    CONSTRAINT uq_batches_drug_batch UNIQUE (drug_id, batch_number),
    CONSTRAINT ck_batches_qty  CHECK (quantity >= 0),
    CONSTRAINT ck_batches_cost CHECK (cost_price >= 0)
);
-- speeds up FEFO (earliest expiry first) lookups for batches that still have stock
CREATE INDEX ix_batches_fefo ON batches (drug_id, expiry_date) WHERE quantity > 0;

/* -------------------------- prescriptions -------------------------- */
CREATE TABLE prescriptions (
    id             INT IDENTITY(1,1) CONSTRAINT pk_prescriptions PRIMARY KEY,
    patient_name   NVARCHAR(150) NOT NULL,
    customer_id    INT NULL CONSTRAINT fk_presc_customer REFERENCES customers(id),
    doctor_name    NVARCHAR(150) NOT NULL,
    doctor_license NVARCHAR(60)  NULL,
    issued_date    DATE NOT NULL,
    notes          NVARCHAR(1000) NOT NULL CONSTRAINT df_presc_notes DEFAULT N'',
    pharmacist_id  INT NOT NULL CONSTRAINT fk_presc_pharmacist REFERENCES users(id),
    created_at     DATETIMEOFFSET NOT NULL CONSTRAINT df_presc_created DEFAULT SYSDATETIMEOFFSET()
);

/* ------------------------------ sales ------------------------------ */
-- invoice number = N'INV-' + CAST(NEXT VALUE FOR invoice_seq AS NVARCHAR(20))
CREATE SEQUENCE invoice_seq AS INT START WITH 1001 INCREMENT BY 1;
GO
CREATE TABLE sales (
    id              INT IDENTITY(1,1) CONSTRAINT pk_sales PRIMARY KEY,
    invoice_no      NVARCHAR(30) NOT NULL CONSTRAINT uq_sales_invoice UNIQUE,
    customer_id     INT NULL CONSTRAINT fk_sales_customer REFERENCES customers(id),
    prescription_id INT NULL CONSTRAINT fk_sales_prescription REFERENCES prescriptions(id),
    cashier_id      INT NOT NULL CONSTRAINT fk_sales_cashier REFERENCES users(id),
    payment_method  NVARCHAR(10) NOT NULL CONSTRAINT df_sales_payment DEFAULT N'cash',
    subtotal        DECIMAL(12,2) NOT NULL,
    discount        DECIMAL(12,2) NOT NULL CONSTRAINT df_sales_discount DEFAULT 0,
    total           DECIMAL(12,2) NOT NULL,
    status          NVARCHAR(20) NOT NULL CONSTRAINT df_sales_status DEFAULT N'completed',
    created_at      DATETIMEOFFSET NOT NULL CONSTRAINT df_sales_created DEFAULT SYSDATETIMEOFFSET(),
    CONSTRAINT ck_sales_payment  CHECK (payment_method IN (N'cash', N'card')),
    CONSTRAINT ck_sales_status   CHECK (status IN (N'completed', N'partially_returned', N'fully_returned')),
    CONSTRAINT ck_sales_subtotal CHECK (subtotal >= 0),
    CONSTRAINT ck_sales_discount CHECK (discount >= 0 AND discount <= subtotal),
    CONSTRAINT ck_sales_total    CHECK (total >= 0 AND total = subtotal - discount)
);
CREATE INDEX ix_sales_created ON sales (created_at);

CREATE TABLE sale_items (
    id           INT IDENTITY(1,1) CONSTRAINT pk_sale_items PRIMARY KEY,
    sale_id      INT NOT NULL CONSTRAINT fk_items_sale  REFERENCES sales(id),
    drug_id      INT NOT NULL CONSTRAINT fk_items_drug  REFERENCES drugs(id),
    batch_id     INT NOT NULL CONSTRAINT fk_items_batch REFERENCES batches(id),
    quantity     INT NOT NULL,
    unit_price   DECIMAL(12,2) NOT NULL,
    line_total   DECIMAL(12,2) NOT NULL,
    returned_qty INT NOT NULL CONSTRAINT df_items_returned DEFAULT 0,
    CONSTRAINT ck_items_qty      CHECK (quantity > 0),
    CONSTRAINT ck_items_price    CHECK (unit_price >= 0),
    CONSTRAINT ck_items_returned CHECK (returned_qty BETWEEN 0 AND quantity),
    CONSTRAINT ck_items_line     CHECK (line_total = unit_price * quantity)
);
CREATE INDEX ix_sale_items_sale ON sale_items (sale_id);
CREATE INDEX ix_sale_items_drug ON sale_items (drug_id);

/* ----------------------------- returns ----------------------------- */
CREATE TABLE [returns] (
    id            INT IDENTITY(1,1) CONSTRAINT pk_returns PRIMARY KEY,
    sale_id       INT NOT NULL CONSTRAINT fk_returns_sale REFERENCES sales(id),
    sale_item_id  INT NOT NULL CONSTRAINT fk_returns_item REFERENCES sale_items(id),
    quantity      INT NOT NULL,
    refund_amount DECIMAL(12,2) NOT NULL,
    restocked     BIT NOT NULL,
    reason        NVARCHAR(300) NOT NULL,
    user_id       INT NOT NULL CONSTRAINT fk_returns_user REFERENCES users(id),
    created_at    DATETIMEOFFSET NOT NULL CONSTRAINT df_returns_created DEFAULT SYSDATETIMEOFFSET(),
    CONSTRAINT ck_returns_qty    CHECK (quantity > 0),
    CONSTRAINT ck_returns_refund CHECK (refund_amount >= 0)
);

/* ------------------- controlled drug register (legal) ------------------- */
CREATE TABLE controlled_drug_register (
    id              INT IDENTITY(1,1) CONSTRAINT pk_cdr PRIMARY KEY,
    entry_type      NVARCHAR(10) NOT NULL,
    drug_id         INT NOT NULL CONSTRAINT fk_cdr_drug  REFERENCES drugs(id),
    batch_id        INT NOT NULL CONSTRAINT fk_cdr_batch REFERENCES batches(id),
    sale_id         INT NOT NULL CONSTRAINT fk_cdr_sale  REFERENCES sales(id),
    prescription_id INT NULL CONSTRAINT fk_cdr_presc REFERENCES prescriptions(id),
    quantity        INT NOT NULL,                       -- positive = dispensed, negative = returned
    patient_name    NVARCHAR(150) NOT NULL,
    doctor_name     NVARCHAR(150) NOT NULL,
    user_id         INT NOT NULL CONSTRAINT fk_cdr_user REFERENCES users(id),
    created_at      DATETIMEOFFSET NOT NULL CONSTRAINT df_cdr_created DEFAULT SYSDATETIMEOFFSET(),
    CONSTRAINT ck_cdr_type CHECK (entry_type IN (N'dispense', N'return')),
    CONSTRAINT ck_cdr_qty  CHECK (quantity <> 0)
);
GO
-- Append-only: rows can be inserted but never changed or removed.
CREATE TRIGGER trg_controlled_register_immutable ON controlled_drug_register
INSTEAD OF UPDATE, DELETE
AS
BEGIN
    THROW 50001, N'controlled_drug_register is append-only', 1;
END;
GO

/* ------------------------ stock adjustments ------------------------ */
CREATE TABLE stock_adjustments (
    id              INT IDENTITY(1,1) CONSTRAINT pk_adjustments PRIMARY KEY,
    batch_id        INT NOT NULL CONSTRAINT fk_adj_batch REFERENCES batches(id),
    delta           INT NOT NULL,
    quantity_before INT NOT NULL,
    reason          NVARCHAR(30) NOT NULL,
    note            NVARCHAR(500) NOT NULL CONSTRAINT df_adj_note DEFAULT N'',
    user_id         INT NOT NULL CONSTRAINT fk_adj_user REFERENCES users(id),
    created_at      DATETIMEOFFSET NOT NULL CONSTRAINT df_adj_created DEFAULT SYSDATETIMEOFFSET(),
    CONSTRAINT ck_adj_delta  CHECK (delta <> 0),
    CONSTRAINT ck_adj_reason CHECK (reason IN (N'damage', N'expired_writeoff', N'count_correction', N'theft_loss', N'other'))
);

/* --------------------------- purchasing --------------------------- */
-- PO number = N'PO-' + CAST(NEXT VALUE FOR po_seq AS NVARCHAR(20))
CREATE SEQUENCE po_seq AS INT START WITH 1001 INCREMENT BY 1;
GO
CREATE TABLE purchase_orders (
    id          INT IDENTITY(1,1) CONSTRAINT pk_po PRIMARY KEY,
    po_number   NVARCHAR(30) NOT NULL CONSTRAINT uq_po_number UNIQUE,
    supplier_id INT NOT NULL CONSTRAINT fk_po_supplier REFERENCES suppliers(id),
    status      NVARCHAR(20) NOT NULL CONSTRAINT df_po_status DEFAULT N'draft',
    notes       NVARCHAR(500) NOT NULL CONSTRAINT df_po_notes DEFAULT N'',
    created_by  INT NOT NULL CONSTRAINT fk_po_user REFERENCES users(id),
    created_at  DATETIMEOFFSET NOT NULL CONSTRAINT df_po_created DEFAULT SYSDATETIMEOFFSET(),
    sent_at     DATETIMEOFFSET NULL,
    CONSTRAINT ck_po_status CHECK (status IN (N'draft', N'sent', N'partially_received', N'received', N'cancelled'))
);

CREATE TABLE purchase_order_items (
    id                INT IDENTITY(1,1) CONSTRAINT pk_po_items PRIMARY KEY,
    po_id             INT NOT NULL CONSTRAINT fk_poi_po   REFERENCES purchase_orders(id),
    drug_id           INT NOT NULL CONSTRAINT fk_poi_drug REFERENCES drugs(id),
    quantity_ordered  INT NOT NULL,
    quantity_received INT NOT NULL CONSTRAINT df_poi_received DEFAULT 0,
    unit_cost         DECIMAL(12,2) NOT NULL,
    CONSTRAINT uq_poi_po_drug UNIQUE (po_id, drug_id),
    CONSTRAINT ck_poi_ordered  CHECK (quantity_ordered > 0),
    CONSTRAINT ck_poi_received CHECK (quantity_received >= 0 AND quantity_received <= quantity_ordered),
    CONSTRAINT ck_poi_cost     CHECK (unit_cost >= 0)
);

/* ----------------------- settings and logging ----------------------- */
CREATE TABLE settings (
    [key]   NVARCHAR(100) NOT NULL CONSTRAINT pk_settings PRIMARY KEY,
    [value] NVARCHAR(500) NOT NULL
);
INSERT INTO settings ([key], [value]) VALUES
    (N'pharmacy_name',      N'صيدلية الأمل'),
    (N'pharmacy_phone',     N''),
    (N'pharmacy_address',   N''),
    (N'invoice_footer',     N'شكراً لزيارتكم - مع تمنياتنا بالشفاء العاجل'),
    (N'near_expiry_days',   N'90'),
    (N'forecast_weeks',     N'8'),
    (N'target_cover_weeks', N'4');

CREATE TABLE audit_log (
    id         INT IDENTITY(1,1) CONSTRAINT pk_audit PRIMARY KEY,
    user_id    INT NULL CONSTRAINT fk_audit_user REFERENCES users(id),
    action     NVARCHAR(60) NOT NULL,
    entity     NVARCHAR(60) NOT NULL,
    entity_id  INT NULL,
    details    NVARCHAR(MAX) NOT NULL CONSTRAINT df_audit_details DEFAULT N'{}',
    created_at DATETIMEOFFSET NOT NULL CONSTRAINT df_audit_created DEFAULT SYSDATETIMEOFFSET(),
    CONSTRAINT ck_audit_json CHECK (ISJSON(details) = 1)
);
CREATE INDEX ix_audit_action ON audit_log (action, created_at);

/* ---------- AI support tables: interactions + decision log ---------- */
-- ingredient_a < ingredient_b (both lowercase) so each pair is stored once
CREATE TABLE drug_interactions (
    id           INT IDENTITY(1,1) CONSTRAINT pk_interactions PRIMARY KEY,
    ingredient_a NVARCHAR(200) NOT NULL,
    ingredient_b NVARCHAR(200) NOT NULL,
    severity     NVARCHAR(10)  NOT NULL,
    description  NVARCHAR(500) NOT NULL,
    CONSTRAINT uq_interactions_pair UNIQUE (ingredient_a, ingredient_b),
    CONSTRAINT ck_interactions_severity CHECK (severity IN (N'minor', N'moderate', N'major')),
    CONSTRAINT ck_interactions_order CHECK (ingredient_a < ingredient_b)
);

CREATE TABLE ai_decision_log (
    id          INT IDENTITY(1,1) CONSTRAINT pk_ai_log PRIMARY KEY,
    feature     NVARCHAR(30)  NOT NULL,
    subject_ref NVARCHAR(100) NOT NULL,
    suggestion  NVARCHAR(MAX) NOT NULL,
    decision    NVARCHAR(10)  NOT NULL,
    user_id     INT NOT NULL CONSTRAINT fk_ai_user REFERENCES users(id),
    created_at  DATETIMEOFFSET NOT NULL CONSTRAINT df_ai_created DEFAULT SYSDATETIMEOFFSET(),
    CONSTRAINT ck_ai_feature  CHECK (feature IN (N'forecast', N'expiry_risk', N'interaction', N'search', N'anomaly')),
    CONSTRAINT ck_ai_decision CHECK (decision IN (N'accepted', N'rejected', N'ignored')),
    CONSTRAINT ck_ai_json     CHECK (ISJSON(suggestion) = 1)
);
GO

/* =====================================================================
   Notes
   1) Typo-tolerant drug search: the PostgreSQL version uses pg_trgm. SQL Server has no built-in trigram
      index; use DIFFERENCE()/SOUNDEX() or Full-Text Search (with CONTAINS / FREETEXT) for a similar feature.
   2) The first manager account is NOT created here: passwords are stored as bcrypt hashes, which T-SQL cannot generate.
   3) Stock is the sum of batches.quantity where expiry_date >= CAST(GETDATE() AS DATE) (expired batches never sell).
   ===================================================================== */
