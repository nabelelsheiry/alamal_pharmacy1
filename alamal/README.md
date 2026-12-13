# صيدلية الأمل — Al-Amal Pharmacy Management System

Full system built from `Project_IS_Updated.pdf`: React (Arabic/RTL) front end, Node.js/Express API, PostgreSQL database.

```
backend/    Express API, business rules, migrations, seed script, 115 tests
frontend/   React + Vite single-page app (Arabic, RTL, printable invoices)
docs/       ANALYSIS_AND_DESIGN.md  — requirements, use cases, class/ER/sequence diagrams, architecture, UI/UX
ops/        backup.sh
docker-compose.yml   db + backend + web (nginx)
```

Read **docs/ANALYSIS_AND_DESIGN.md** first for the full design, requirement traceability and AI-feature status.

## Run it (Docker, recommended for the pharmacy server)

```bash
cp .env.example .env            # then edit DB_PASSWORD and JWT_SECRET
docker compose up -d --build    # open http://SERVER-IP:8080
# optional demo data (development/training only):
docker compose run --rm -e ALLOW_SEED=1 backend npm run seed
```

Demo logins created by the seed (**change or delete them before real use**): `manager / manager123`, `pharmacist / pharmacist123`, `cashier / cashier123`.
For a real installation, skip the seed and create the first manager directly:

```bash
docker compose exec backend node -e "const b=require('bcryptjs'),{pool}=require('./src/db');(async()=>{await pool.query(\"INSERT INTO users(username,full_name,password_hash,role) VALUES('admin','Administrator',\$1,'manager')\",[await b.hash(process.argv[1],10)]);await pool.end()})()" 'YourStrongPassword'
```

## Run it for development

```bash
# PostgreSQL 14+ with the pg_trgm extension available
createdb alamal_dev
cd backend && npm install && npm run migrate && npm run seed && npm run dev      # API on :4000
cd frontend && npm install && npm run dev                                         # app on :5173 (proxies /api)
```

Config via environment: `DATABASE_URL`, `JWT_SECRET` (≥ 32 chars in production), `PORT`, `CORS_ORIGIN`.

## Tests

```bash
createdb alamal_test
cd backend && TEST_DATABASE_URL=postgres://user:pass@localhost:5432/alamal_test npm test
```
The suite **drops and recreates the `public` schema of the test database** — never point it at real data.

## Deploying on the internet (Render / Railway / VPS)

* **VPS** (cheapest, full control): install Docker, clone the project, `docker compose up -d --build`, put a TLS reverse proxy (Caddy or nginx + Let's Encrypt) in front of port 8080. Without HTTPS, passwords travel in clear text.
* **Render/Railway**: create a managed PostgreSQL, deploy `backend/` as a Node service (`npm start`, env vars above) and `frontend/` as a static site (build `npm run build`, publish `dist`, rewrite `/*` → `/index.html`, and either proxy `/api` to the backend or set `VITE_API_URL=https://your-api/api` at build time and `CORS_ORIGIN` on the API).
* The pharmacy-counter scenario in the vision (counter PCs + central DB) maps to: one small server on the shop network, counters open the app in a browser.

## Backups (required)

Schedule `ops/backup.sh` nightly (cron) **and copy the files off the machine**. Restore:
`gunzip -c backups/FILE.sql.gz | docker compose exec -T db psql -U alamal -d alamal` (into an empty database).
Test a restore at least once before relying on it.

## Roles at a glance

| | Cashier | Pharmacist | Manager |
|---|:-:|:-:|:-:|
| Sell OTC, search, alerts | ✓ | ✓ | ✓ |
| Sell Rx / controlled, discounts, returns, adjustments, prescriptions, interaction check | | ✓ | ✓ |
| Drugs & prices, suppliers, purchasing, reports, users, settings, anomaly alerts | | | ✓ |

## Known limitations (honest list)

* **AI-06 (prescription OCR) is not built**; AI-01/02/04/05 are transparent statistical/rule-based models, AI-03 uses a small seed interaction table that **must be reviewed/extended by a pharmacist or replaced by a licensed drug database** before clinical reliance. Forecasting has no seasonality until ≥ 1 year of sales exists.
* The UI is verified to build but has **not been click-tested in a browser or on real hardware** (receipt printer, barcode scanner). Docker files are untested in this environment. Run through the main flows on your own machine first.
* No offline mode: counters need the server. Controlled-drug and prescription rules are generic; confirm them against Egyptian Ministry of Health / Drug Authority requirements.
* Single-branch, single-currency (EGP), no tax/VAT lines and no insurance claims; add if needed.
