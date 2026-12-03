# IspatOne ERP

A working implementation of `IspatOne_ERP_Product_Specification_v2.md`: the core steel-mill flows plus 31
plug-in modules, preloaded with the spec's fictional demo company **Meghna Demo Steel Mills Ltd.**

## Run it

```bash
npm run setup      # install server + web dependencies
npm run build      # build the Vue app into web/dist
npm start          # http://localhost:8080 — creates and seeds the database on first start (~20 s)
```

Every demo login uses password `demo123`; the login screen lists them all. Useful ones:

| Login | Persona | Login | Persona |
|---|---|---|---|
| `md` | Managing Director (sees everything, approves) | `cfo` | Finance Controller |
| `planthead` | Plant Head (approves weights, POs, payroll) | `accounts` | Accountant |
| `gate`, `wb`, `grader` | Gate, weighbridge, scrap yard | `vat` | VAT officer |
| `melt`, `mill`, `qc` | Melt shop, rolling mill, QC | `hr`, `emp` | HR officer, employee self-service |
| `dodesk`, `dispatch`, `saleshead` | Sales & dispatch | `ppc`, `maint`, `energy` | Planning, maintenance, energy |
| `lcofficer`, `fleet`, `depot` | Commercial / LC, fleet, depot POS | `hse`, `crm` | Safety, CRM |
| `dealer1`, `vendor1`, `driver1` | Portal users (see only their own data) | `cutbend`, `flat`, `shipyard`, `toll` | Value-added lines |
| `auditor` | Internal auditor (read-only + fraud radar) | `admin` | Everything |

- Development with hot reload: `npm run dev:api` and `npm run dev:web` (http://localhost:5173).
- Reset demo data: `npm run reset-demo`, then `npm start`.
- Tests: `npm test` (69 tests: core flows, each module group, and a whole-system integration test).

Requires Node.js 22.13+ (built-in `node:sqlite`, native TypeScript). No database server needed.

## Spec coverage

| Spec module | Where |
|---|---|
| 00 Core, 01 Masters | Roles & permissions, approvals with segregation of duties, FY numbering, hash-chained audit log, English/বাংলা, Ctrl+K, compliance calendar (`/compliance`) |
| 02 Procurement, 04 Gate & weighbridge, 05 Scrap yard, 06 Inventory | Core screens: indicator-only weighing, grading & deductions → MRR, stock ledger, bundle traceability |
| 03 LC & import | `/lc` — PI, LC opening & limits, shipments Kanban, bill of entry duties, landed cost/MT, maturities |
| 07 PPC | `/ppc` — MPS, rolling campaigns, plan vs actual, **least-cost charge-mix optimiser (exact simplex)** |
| 08–11 Melt, CCM, rolling, QC | Core screens: heat log, bundles with QR, UTM release, SPC, MTC |
| 12 Maintenance, 13 Energy | `/maint` (PM, breakdowns, MTBF/MTTR, roll shop), `/energy` (meters, kWh/MT, bills) |
| 14 Sales, 15 Dispatch | Core screens: DO desk with credit check, bundle-scan loading, Mushak 6.3/challan/MTC/gate pass |
| 16 Fleet, 22 By-products, 32 Tenders & BG, 33 Depot POS, 34 Export | `/fleet`, `/byproducts`, `/tenders`, `/depot`, `/export` |
| 17 Finance (GL), 19 VAT, 24 Fixed assets, 18 Costing | `/gl` (auto-posting, JV maker-checker, TB/P&L/BS/cash flow, bank rec, budgets, loans), `/vat` (Mushak 6.1–6.8, 9.1), `/fixed-assets`, `/costing` |
| 20 HR & payroll, 21 HSE, 37 ESG | `/hr`, `/ess`, `/hse`, `/esg` (Scope 1/2, tCO₂/MT, CBAM-style shipment statement) |
| 23 CRM, 26 Portals | `/crm`; dealer, vendor and driver portals, portal desk, mobile cockpit `/m` |
| 25 Documents, 35 Legal, 36 Internal audit | `/documents`, `/legal`, `/internal-audit`, `/speak-up`, core fraud radar `/audit` |
| 28 Flat products, 29 Ship-breaking, 30 Cut & bend, 31 Toll conversion | `/flat`, `/shipbreak`, `/cutbend` (BBS + cutting optimiser), `/toll` |
| 27 MIS, 38 AI & IoT | Executive cockpit `/` with alerts from all modules; `/ai` (Ask IspatOne in English & বাংলা, demand forecast, anomalies), `/ai/live` (simulated plant feed) |

## Deliberate deviations and known gaps

- **Stack:** the spec names Laravel + PostgreSQL; PHP isn't installed here, so the API is Node/TypeScript on SQLite.
  Frontend follows the spec (Vue 3 + TypeScript + Tailwind).
- **Simulated hardware:** weighbridge indicator, bundle scale, camera, PLC/SCADA feed. Spectrometer/UTM results are typed in.
- **Statutory values are placeholders** (VAT/duty rates, grade limits, emission factors, labour-law rates, Mushak 9.1 field layout)
  and live in configuration tables; confirm with the client's VAT consultant, QC and HR teams.
- **Ask IspatOne** uses a rule-based parser (11 question types, English and Bangla); an LLM can be plugged in later.
- **Depot and export sales don't pick specific bundles yet:** they book revenue and cost (at average finished-goods cost) but
  leave the core bundle register untouched, so factory FG stock is overstated by what depots/exports hold.
- Not built: multi-company consolidation, recurring journals, recruitment/appraisal, condition monitoring, real bank/NBR/SMS/MFS
  integrations, native mobile apps (portals are responsive web pages), offline edge sync, SSO/2FA.

## Architecture

```
server/src/db.ts, auth.ts, services.ts, routes.ts   core schema, roles, business rules, API
server/src/gl.ts                                     chart of accounts + postJournal() shared by all modules
server/src/registers.ts                              generic register engine (table + workflow + audit + screen)
server/src/modules.ts, modules/*.ts                  plug-in modules (one file per module)
web/src/plugins.ts, modules/*.ts, views/<group>/      frontend plug-ins: routes, menu, screens
docs/MODULE_GUIDE.md                                 how to add a module
```
