# Al-Amal Pharmacy Management System — Analysis & Design

Source: *Project_IS_Updated.pdf* (Vision, Analysis & Design, FURPS+, AI requirements). This document extends it into a buildable design and states exactly what the delivered code implements.

## 1. Scope and actors

| Actor | Can do |
|---|---|
| **Cashier** | Sell OTC drugs, print invoices, register customers (not allergy data), view own invoices, see alerts |
| **Pharmacist** | Everything a cashier does + sell prescription/controlled drugs, record prescriptions, discounts, returns, stock adjustments, interaction checks, expiry-risk insights, controlled-drug register |
| **Manager** | Everything + drugs/prices, suppliers, purchase orders and receiving, batches, all reports, users, settings, anomaly alerts, AI decision log |
| **Supplier / Health authority** | External: receive printed purchase orders / inspect the controlled-drug register export |

## 2. Functional requirements (traceable to the Vision document)

| ID | Requirement | Vision capability | Implemented in |
|---|---|---|---|
| FR-01 | Store drug data: name, active ingredient, form, strength, price, barcode, reorder level, flags | Drug information | `drugs` table, `/api/drugs`, *Drugs* screen |
| FR-02 | Track stock per batch number and expiry date | Batch/expiry tracking | `batches`, `/api/inventory/batches` |
| FR-03 | Alert on low stock and near-expiry/expired batches (window configurable) | Alerts | `/api/inventory/alerts`, *Inventory* screen, `settings.near_expiry_days` |
| FR-04 | Process OTC and prescription sales; sell earliest-expiring batch first (FEFO); never sell expired stock; print invoice | Sales | `salesService.createSale`, *Counter* screen |
| FR-05 | Record prescriptions; require one for Rx/controlled drugs; keep a permanent controlled-drug register | Prescriptions & controlled drugs | `prescriptions`, `controlled_drug_register` (append-only trigger) |
| FR-06 | Store customers incl. allergies | Customers | `customers`, *Customers* screen |
| FR-07 | Returns (proportional refund, restock rules) and stock adjustments (audited) | Returns & adjustments | `processReturn`, `adjustBatch` |
| FR-08 | Purchase orders: draft → sent → partially/fully received; receiving creates batches | Purchasing | `purchasing.js`, *Purchasing* screen |
| FR-09 | Sales, inventory valuation, expiry, top-selling and controlled-drug reports; CSV export and print | Reports | `/api/reports/*` |
| FR-10 | Role-based access (cashier / pharmacist / manager) | Access control | `authorize()` middleware + UI route table |
| FR-11 | User, settings and password management | Supportability | `/api/users`, `/api/settings`, `/api/auth` |

### AI-enabled requirements — status

| ID | Feature | Status | How it works |
|---|---|---|---|
| AI-01 | Demand forecasting + suggested PO quantities | **Implemented (statistical)** | Linear-weighted moving average over the last N weeks (default 8), trend %, target cover weeks (default 4), minus stock and open orders. Seasonality is **not** modelled: it needs ≥ 1 year of history |
| AI-02 | Expiry-risk prediction | **Implemented** | Projects sales until expiry from recent daily rate, counting stock ahead in FEFO order; suggests sell first / discount / return to supplier |
| AI-03 | Interaction, duplicate-therapy, allergy and unusual-quantity check | **Implemented (rule-based)** | Checks against the `drug_interactions` table + customer allergies + `max_qty_per_sale`. **The interaction table is seed data only: it must be reviewed and extended by a pharmacist or loaded from a licensed drug database before clinical use** |
| AI-04 | Smart search + alternatives | **Implemented** | `pg_trgm` similarity (typos), active-ingredient search, barcode; alternatives = same ingredient + strength, in stock, cheapest first |
| AI-05 | Anomaly detection | **Implemented (rules + z-score)** | Large controlled sales, many returns per user, big price changes, large/theft stock write-offs |
| AI-06 | Prescription reading (OCR) | **Not implemented** | Needs an OCR/vision service and image storage. Planned as phase 2; the pharmacist would always confirm the pre-filled form |

AI quality rules from the document: **human control** (suggestions only; nothing is dispensed or ordered automatically), **explainability** (`reason` + `factors` on every suggestion), **privacy** (all data stays in the pharmacy database; role-gated), **fallback** (alerts and manual flows work without any AI endpoint), **traceability** (`ai_decision_log` stores each suggestion with the user's decision). *Accuracy monitoring* (comparing forecasts with actual sales over time) is not automated yet.

## 3. Non-functional requirements (FURPS+)

| Category | Requirement | How it is met |
|---|---|---|
| Reliability | A sale and its stock deduction are saved together or not at all | One DB transaction with row locks (`FOR UPDATE`); concurrent last-unit test proves no overselling |
| Reliability | Exact prices and totals | Integer-cent arithmetic; DB `CHECK (total = subtotal - discount)` etc. |
| Reliability | Permanent controlled-drug record | Append-only trigger; returns are new negative entries |
| Reliability | Daily backup/recovery | `ops/backup.sh` (pg_dump) — must be scheduled (see README) |
| Performance | Search ≈ 2 s, invoice ≈ 3 s, reports < 10 s | Trigram GIN indexes, FEFO partial index, date indexes; designed for a single pharmacy |
| Usability | Fast counter flow, clear warnings | Barcode-Enter-to-add, debounced search, colour + text badges, Arabic RTL UI |
| Supportability | Reorder level, expiry window, forecast parameters, prices without programming | `settings` table + Settings screen; drug screen |
| Design | Role-limited access; regulation-friendly records | RBAC; audit log; register |
| Interface | Receipt printer, barcode scanner, printable POs/reports | Browser print CSS; scanners work as keyboards (type digits + Enter); CSV export |
| Physical | Counter PCs, central DB | Docker Compose: one server runs DB + API + web; counters use a browser |

## 4. Use case diagram

```mermaid
flowchart LR
  Cashier([Cashier]):::actor
  Pharmacist([Pharmacist]):::actor
  Manager([Manager]):::actor
  subgraph System[Pharmacy Management System]
    UC1((Search drug / alternatives))
    UC2((Sell OTC & print invoice))
    UC3((Sell Rx / controlled drug))
    UC4((Check interactions & allergies))
    UC5((Process return))
    UC6((Adjust stock))
    UC7((Manage drugs & prices))
    UC8((Create PO & receive stock))
    UC9((View reports))
    UC10((Review AI insights))
    UC11((Manage users & settings))
    UC12((Record prescription))
  end
  Cashier --- UC1
  Cashier --- UC2
  Pharmacist --- UC1
  Pharmacist --- UC2
  Pharmacist --- UC3
  Pharmacist --- UC4
  Pharmacist --- UC5
  Pharmacist --- UC6
  Pharmacist --- UC12
  Pharmacist --- UC10
  Manager --- UC7
  Manager --- UC8
  Manager --- UC9
  Manager --- UC10
  Manager --- UC11
  Manager -. includes pharmacist rights .-> Pharmacist
  UC3 -. include .-> UC12
  UC3 -. include .-> UC4
  classDef actor fill:#dff0ea,stroke:#0e6b57
```

## 5. Class diagram (domain)

```mermaid
classDiagram
  class User { id; username; fullName; role; active }
  class Drug { id; barcode; name; activeIngredient; form; strength; unitPrice; reorderLevel; maxQtyPerSale; isControlled; requiresPrescription; active }
  class Batch { id; batchNumber; expiryDate; quantity; costPrice }
  class Supplier { id; name; phone; email }
  class Customer { id; name; phone; allergies; notes }
  class Prescription { id; patientName; doctorName; doctorLicense; issuedDate }
  class Sale { id; invoiceNo; paymentMethod; subtotal; discount; total; status }
  class SaleItem { id; quantity; unitPrice; lineTotal; returnedQty }
  class Return { id; quantity; refundAmount; restocked; reason }
  class ControlledDrugEntry { id; entryType; quantity; patientName; doctorName }
  class StockAdjustment { id; delta; quantityBefore; reason; note }
  class PurchaseOrder { id; poNumber; status; notes }
  class PurchaseOrderItem { id; quantityOrdered; quantityReceived; unitCost }
  class DrugInteraction { ingredientA; ingredientB; severity; description }
  class AiDecision { id; feature; subjectRef; suggestion; decision }
  Drug "1" --> "*" Batch
  Supplier "1" --> "*" PurchaseOrder
  Supplier "0..1" --> "*" Batch
  PurchaseOrder "1" *-- "*" PurchaseOrderItem
  PurchaseOrderItem "*" --> "1" Drug
  Sale "1" *-- "*" SaleItem
  SaleItem "*" --> "1" Batch
  SaleItem "*" --> "1" Drug
  Sale "*" --> "0..1" Customer
  Sale "*" --> "0..1" Prescription
  Sale "*" --> "1" User : cashier
  Sale "1" --> "*" Return
  Return "*" --> "1" SaleItem
  Sale "1" --> "*" ControlledDrugEntry
  Batch "1" --> "*" StockAdjustment
  Prescription "*" --> "1" User : pharmacist
  User "1" --> "*" AiDecision
```

## 6. Entity-relationship diagram

```mermaid
erDiagram
  users ||--o{ sales : "cashier_id"
  users ||--o{ prescriptions : "pharmacist_id"
  users ||--o{ stock_adjustments : "user_id"
  users ||--o{ purchase_orders : "created_by"
  users ||--o{ ai_decision_log : "user_id"
  users ||--o{ audit_log : "user_id"
  drugs ||--o{ batches : "drug_id"
  drugs ||--o{ sale_items : "drug_id"
  drugs ||--o{ purchase_order_items : "drug_id"
  suppliers ||--o{ purchase_orders : "supplier_id"
  suppliers ||--o{ batches : "supplier_id"
  purchase_orders ||--|{ purchase_order_items : "po_id"
  batches ||--o{ sale_items : "batch_id"
  batches ||--o{ stock_adjustments : "batch_id"
  customers ||--o{ sales : "customer_id"
  customers ||--o{ prescriptions : "customer_id"
  prescriptions ||--o{ sales : "prescription_id"
  sales ||--|{ sale_items : "sale_id"
  sales ||--o{ returns : "sale_id"
  sale_items ||--o{ returns : "sale_item_id"
  sales ||--o{ controlled_drug_register : "sale_id"
  drugs ||--o{ controlled_drug_register : "drug_id"
  users { int id PK
    text username UK
    text password_hash
    enum role
    bool active }
  drugs { int id PK
    text barcode UK
    text name
    text active_ingredient
    numeric unit_price
    int reorder_level
    bool is_controlled
    bool requires_prescription }
  batches { int id PK
    int drug_id FK
    text batch_number
    date expiry_date
    int quantity
    numeric cost_price }
  sales { int id PK
    text invoice_no UK
    numeric subtotal
    numeric discount
    numeric total
    enum status }
  sale_items { int id PK
    int sale_id FK
    int batch_id FK
    int quantity
    int returned_qty }
```

Integrity rules enforced by the database itself: `batches.quantity >= 0`; `UNIQUE(drug_id, batch_number)`; `total = subtotal - discount`; `0 <= returned_qty <= quantity`; `is_controlled ⇒ requires_prescription`; `quantity_received <= quantity_ordered`; controlled register rows can never be updated or deleted.

## 7. Sequence diagrams

### 7.1 Sale with FEFO and controlled drug

```mermaid
sequenceDiagram
  actor P as Pharmacist
  participant UI as React UI
  participant API as Express API
  participant DB as PostgreSQL
  P->>UI: scan/search drug, add to basket
  UI->>API: POST /ai/interaction-check (items, customer)
  API->>DB: drugs, allergies, drug_interactions
  API-->>UI: warnings (interaction / allergy / duplicate / quantity)
  P->>UI: choose prescription, acknowledge major warnings, Complete sale
  UI->>API: POST /sales
  API->>DB: BEGIN
  API->>DB: load drugs, check role + prescription
  loop each drug (sorted by id)
    API->>DB: SELECT unexpired batches ORDER BY expiry FOR UPDATE
    API->>API: allocateFefo()
  end
  API->>DB: INSERT sale, sale_items; UPDATE batches
  API->>DB: INSERT controlled_drug_register (controlled lines)
  API->>DB: COMMIT
  API-->>UI: invoice
  UI->>API: POST /ai/decisions (warnings overridden)
  UI-->>P: print invoice
```

### 7.2 Purchasing with AI suggestion

```mermaid
sequenceDiagram
  actor M as Manager
  participant UI as React UI
  participant API as Express API
  participant DB as PostgreSQL
  M->>UI: open Purchasing
  UI->>API: GET /purchase-orders/suggestions
  API->>DB: 8 weeks of sales, stock, open orders
  API-->>UI: suggestions with reasons
  M->>UI: select lines, supplier, unit costs
  UI->>API: POST /purchase-orders (draft)
  UI->>API: POST /ai/decisions (accepted / rejected)
  M->>UI: Confirm and send, print for supplier
  UI->>API: PATCH /purchase-orders/:id/status = sent
  Note over M,API: Goods arrive
  M->>UI: enter batch number, expiry, quantity
  UI->>API: POST /purchase-orders/:id/receive
  API->>DB: BEGIN; create or top-up batches; update received qty; set status; COMMIT
```

### 7.3 Return

```mermaid
sequenceDiagram
  actor P as Pharmacist
  participant API as Express API
  participant DB as PostgreSQL
  P->>API: POST /sales/:id/return (items, reason, restock)
  API->>DB: BEGIN; lock sale and sale_items
  API->>API: quantity <= sold - returned ?
  API->>API: refund = line x total/subtotal (discount-aware)
  API->>DB: restock only if not controlled and batch not expired
  API->>DB: INSERT returns; controlled → negative register entry
  API->>DB: update sale status; COMMIT
  API-->>P: refund total
```

## 8. Architecture

```mermaid
flowchart LR
  subgraph Counter PCs
    B1[Browser] 
    B2[Browser]
  end
  B1 & B2 -->|HTTPS| N[nginx: static React app + /api proxy]
  N --> A[Node.js / Express API\nauth · RBAC · services]
  A --> D[(PostgreSQL 16\npg_trgm)]
  A -. nightly .-> K[pg_dump backup]
```

* **Frontend**: React 18 + Vite + React Router; Arabic, RTL; no UI framework (one small CSS file, tokens at the top). Route table drives both the sidebar and guarded routes.
* **Backend**: Node 20+, Express 4, `pg` (parameterised SQL only), `zod` validation at every boundary, `bcryptjs`, JWT (8 h), `helmet`, login rate-limit. Layers: routes (HTTP + validation + authz) → services (business rules, transactions) → SQL. Shared SQL fragments in `src/sql.js`; all money maths in `src/money.js`.
* **Database**: single PostgreSQL schema, versioned SQL migrations (`backend/migrations`), applied automatically at start.
* **Security**: every `/api` route except login/health requires a valid token **and** an active account (re-checked per request, so disabling a user takes effect immediately); roles enforced server-side; CSV export neutralises formula injection; errors never leak SQL.
* **Single points of failure / scale**: one server and one DB — adequate for one pharmacy; resilience comes from backups, not clustering. Counter PCs lose service if the server is down (no offline mode).

## 9. API summary

All paths under `/api`; JSON in snake_case; errors `{ error: { code, message, details? } }`.

| Area | Endpoints | Roles |
|---|---|---|
| Auth | `POST /auth/login`, `GET /auth/me`, `POST /auth/change-password` | all |
| Drugs | `GET /drugs`, `GET /drugs/search?q=`, `GET /drugs/:id`, `GET /drugs/:id/alternatives`; `POST/PATCH /drugs` | read: all · write: manager |
| Customers | `GET/POST/PATCH /customers`, `GET /customers/:id` | all (allergy field: clinical) |
| Sales | `POST /sales`, `GET /sales`, `GET /sales/:id`, `POST /sales/:id/return` | sell: all (Rx: clinical; discount: clinical) · return: clinical |
| Prescriptions | `GET/POST /prescriptions`, `GET /prescriptions/:id` | clinical |
| Inventory | `GET /inventory/alerts` (all), `GET/POST /inventory/batches`, `GET/POST /inventory/adjustments` | batches POST: manager · others clinical |
| Purchasing | `GET/POST /purchase-orders`, `GET /purchase-orders/suggestions`, `PATCH /:id/status`, `POST /:id/receive`; `GET/POST/PATCH /suppliers` | manager (suppliers read: clinical) |
| Reports | `/reports/sales`, `/top-selling`, `/inventory` (manager); `/expiry`, `/controlled-register` (clinical); `?format=csv` | see left |
| AI | `/ai/forecast`, `/ai/anomalies`, `GET /ai/decisions` (manager); `/ai/expiry-risk`, `POST /ai/interaction-check`, `POST /ai/decisions` (clinical) | see left |
| Admin | `/users` (manager), `GET/PUT /settings` (PUT: manager) | |

## 10. UI / UX

**Design intent.** A counter tool used all day under time pressure: calm paper-grey surfaces, one pharmacy-green accent, amber for "look at this", red only for danger. Typeface: IBM Plex Sans Arabic (system Tahoma fallback). Status is never colour-only: badges always carry text ("غير متوفر", "مخدر", "بروشتة").

**Screens**

1. **Login**.
2. **Counter (hero screen)**: large always-focused search; barcode + Enter adds the drug straight away; results show stock, price and Rx/controlled badges; out-of-stock items offer *Show alternatives*; the basket (right in RTL) holds customer picker, prescription picker (when needed), live interaction warnings, discount (pharmacist), payment, big total and *Complete sale*; success opens a printable invoice.
3. **Invoices & returns**: date-filtered list, invoice view, partial returns.
4. **Drugs**, **Inventory & alerts** (low stock / near expiry / expired / all batches / adjustment log), **Customers**, **Prescriptions**.
5. **Purchasing**: AI suggestions → draft PO; PO list; send; receive; print.
6. **Reports** with CSV export and print; **Smart insights** (expiry risk, anomalies, decision log); **Users & settings**.

**Main flow (sale):** search → add → (customer) → (prescription) → review warnings → Complete → print. Typical OTC sale: type/scan, Enter, Complete — three actions.

**Navigation by role** is generated from one table in `App.jsx`, so a cashier never sees manager screens and cannot reach them by URL.

## 11. Testing strategy

115 automated tests run against a real PostgreSQL database (`npm test` in `backend/`):

* **Unit** — money maths, FEFO allocation, forecast, order-quantity, expiry-risk, outlier test, interaction rules, CSV escaping.
* **Integration** — authentication and disabled-account handling, RBAC matrix, user administration, sales (FEFO split across batches, expired stock never sold, atomic rollback, concurrency on the last unit, discounts, Rx/controlled rules, prescription reuse, append-only register), returns (proportional refund, restock rules, controlled), catalogue, smart search (typos, wildcard safety), alternatives, customers/allergy guard, prescriptions, settings, alerts, adjustments, purchase-order lifecycle and receiving, reports and CSV, forecast, expiry-risk, anomalies, interaction check, decision log.

**Not covered**: browser UI tests (the React app is build-verified only), load testing, backup/restore drills, Docker packaging.
