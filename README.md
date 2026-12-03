# IspatOne ERP

An end-to-end ERP for Bangladeshi steel manufacturers, built by **TechBeez Technology, USA**. It implements all 39
modules of `IspatOne_ERP_Product_Specification_v2.md`, from the gate and weighbridge to the melt shop, rolling mill,
dealer sales, LC imports, finance, Mushak VAT and HR. It ships preloaded with a fictional demo company,
**Meghna Demo Steel Mills Ltd.**, with 30 days of history.

## Run it

```bash
npm run setup      # install server + web dependencies
npm run build      # build the Vue app into web/dist
npm start          # http://localhost:8080 — creates and seeds the database on first start (~20 s)
```

Every demo login uses password `demo123`. The login page has quick buttons for six key roles and a dropdown with all
37 demo accounts. Useful ones:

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
- Reset demo data: stop the server, run `npm run reset-demo`, then `npm start`.
- Tests: `npm test` runs 69 tests covering the core flows, each module group, and a whole-system integration test
  (books balance, portal users can't see company data, no endpoint crashes).

Requires Node.js 22.13+ (built-in `node:sqlite`, native TypeScript). No database server needed.

## Spec coverage

| Spec module | Where |
|---|---|
| 00 Core, 01 Masters | Roles & permissions, approvals with segregation of duties, FY numbering, hash-chained audit log, Ctrl+K search, compliance calendar (`/compliance`) |
| 02 Procurement, 04 Gate & weighbridge, 05 Scrap yard, 06 Inventory | Indicator-only weighing, grading & deductions → MRR, stock ledger, bundle traceability |
| 03 LC & import | `/lc` — PI, LC opening & limits, shipments Kanban, bill of entry duties, landed cost/MT, maturities |
| 07 PPC | `/ppc` — MPS, rolling campaigns, plan vs actual, least-cost charge-mix optimiser (exact simplex) |
| 08–11 Melt, CCM, rolling, QC | Heat log, bundles with QR tags, UTM release, SPC, mill test certificates |
| 12 Maintenance, 13 Energy | `/maint` (PM, breakdowns, MTBF/MTTR, roll shop), `/energy` (meters, kWh/MT, bills) |
| 14 Sales, 15 Dispatch | DO desk with credit check, bundle-scan loading, Mushak 6.3 / challan / MTC / gate pass |
| 16 Fleet, 22 By-products, 32 Tenders & BG, 33 Depot POS, 34 Export | `/fleet`, `/byproducts`, `/tenders`, `/depot`, `/export` |
| 17 Finance (GL), 18 Costing, 19 VAT, 24 Fixed assets | `/gl` (auto-posting, JV maker-checker, TB/P&L/BS/cash flow, bank rec, budgets, loans), `/costing`, `/vat` (Mushak 6.1–6.8, 9.1), `/fixed-assets` |
| 20 HR & payroll, 21 HSE, 37 ESG | `/hr`, `/ess`, `/hse`, `/esg` (Scope 1/2, tCO₂/MT, CBAM-style shipment statement) |
| 23 CRM, 26 Portals | `/crm`; dealer, vendor and driver portals, portal desk, mobile cockpit `/m` |
| 25 Documents, 35 Legal, 36 Internal audit | `/documents`, `/legal`, `/internal-audit`, `/speak-up`, fraud radar `/audit` |
| 28 Flat products, 29 Ship-breaking, 30 Cut & bend, 31 Toll conversion | `/flat`, `/shipbreak`, `/cutbend` (BBS + cutting optimiser), `/toll` |
| 27 MIS, 38 AI & IoT | Executive cockpit `/` with alerts from every module; `/ai` (Ask IspatOne, demand forecast, anomalies), `/ai/live` (simulated plant feed) |

## User interface

- **TechBeez branding.** Navy (`#0F1E36`) with the logo's blue → indigo gradient (`#2F6BFF` → `#4F46E5`). The logo
  artwork lives in `web/public/brand/techbeez-logo.jpg`; the copyright footer appears on every screen except print pages.
- **Login page** (`web/src/views/Login.vue`): brand panel with the scrap-to-rebar process flow, a sign-in card with
  show/hide password, Caps Lock warning and inline errors, plus demo access. English only.
- **Left menu** (`web/src/components/SideNav.vue`): ten sections organised by business process (Overview, Buy & receive,
  Plan & produce, Value-added lines, Upkeep & energy, Sell & deliver, Finance & tax, People & ESG, Governance, Portals).
  Collapsible sections that remember their state, a "Find a screen" filter, an icon-only mode, smooth animations, and
  Lucide icons. Section placement is set by route in `web/src/nav.ts`; icons in `web/src/navIcons.ts`.
- **Pagination on every table** (`web/src/tablePager.ts`): 5 rows by default with a rows-per-page choice (5–100),
  applied automatically to every `table.tbl`. Printable documents and data-entry grids stay whole; any table can opt out
  with `data-no-paginate`.
- **Role-based home pages.** Dealers, vendors, drivers and employees land on their own portal or self-service page and
  never see company-wide screens.
- **Languages.** The app has an English / বাংলা switch in the top bar; the login page is English only.

## Demo data

Thirty days of operations are replayed through the real business rules, so stock, ledgers and documents agree:
182 heats, about 3,200 QR-tagged bundles, 365 scrap receipts, about 480 DOs and dispatches, over 1,600 journals, and
150 employees with two months of attendance. November shows a gross margin of about 15% and a modest profit; the
balance sheet balances.

## Deliberate deviations and known gaps

- **Stack:** the spec names Laravel + PostgreSQL. PHP wasn't available, so the API is Node/TypeScript on SQLite. The
  frontend follows the spec (Vue 3 + TypeScript + Tailwind).
- **Simulated hardware:** weighbridge indicator, bundle scale, camera and PLC/SCADA feed. Spectrometer and UTM results are typed in.
- **Statutory values are placeholders** (VAT and duty rates, grade limits, emission factors, labour-law rates, Mushak 9.1
  field layout). They live in configuration tables; confirm them with the client's VAT consultant, QC and HR teams.
- **Ask IspatOne** uses a rule-based parser (11 question types, English and Bangla); an LLM can be plugged in later.
- **Depot and export sales don't pick specific bundles yet.** They book revenue and cost at average finished-goods cost
  but leave the bundle register untouched, so factory finished-goods stock is overstated by what depots and exports hold.
- **Not built:** multi-company consolidation, recurring journals, recruitment and appraisal, condition monitoring, live
  bank / NBR / SMS / bKash-Nagad integrations, native mobile apps (portals are responsive web pages), offline plant edge
  server, single sign-on and two-factor login.

## Architecture

```
server/src/db.ts, auth.ts, services.ts, routes.ts   core schema, roles, business rules, API
server/src/gl.ts                                     chart of accounts + postJournal() shared by all modules
server/src/registers.ts                              generic register engine (table + workflow + audit + screen)
server/src/modules.ts, modules/*.ts                  plug-in modules (one file per module)
server/test/                                         flow, module-group and whole-system tests
web/src/plugins.ts, modules/*.ts, views/<group>/      frontend plug-ins: routes, menu entries, screens
web/src/nav.ts, navIcons.ts, components/SideNav.vue  menu sections, icons and sidebar
web/src/tablePager.ts                                automatic table pagination
docs/MODULE_GUIDE.md                                 how to add a module
```

Frontend dependencies beyond Vue: `vue-router`, `qrcode` (bundle tags) and `lucide` (icons).

---

© 2026 TechBeez Technology, USA. All rights reserved.
