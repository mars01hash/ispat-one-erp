# Building an IspatOne module

Every module beyond the core is a plug-in: **one server file + one web registry file + its views**. Nothing in
the core needs editing. The reference implementation is HSE:

- `server/src/modules/hse.ts` — schema via registers, a KPI endpoint, dashboard alert, demo seed
- `web/src/modules/hse.ts` — routes + sidebar entry
- `web/src/views/hse/Hse.vue` — screen built from `<Register>` + KPI tiles

Read those three files first.

## Server

`server/src/modules/<name>.ts` default-exports a `ModuleDef` (or an array). See `server/src/modules.ts`.
Then add the file to `server/src/moduleRegistry.ts` (a static import list, so deployment bundlers include it);
`test/integration.test.ts` fails if a file in `src/modules/` is missing from the registry.

| Field | Purpose |
|---|---|
| `id` | Permission key (e.g. `lc`). Users need `access[id]` = `'r'`/`'w'`. admin gets `w`; md, plant_head, auditor get `r`. |
| `roles` | New roles `{ commercial: 'Commercial / LC Officer' }`. Existing roles: admin md plant_head sales_head gate weighbridge grader procurement melt mill qc sales_admin accounts dispatch auditor hse |
| `access` | `{ role: 'r' \| 'w' }` for this module key |
| `approvers` | New approval types `{ jv_approval: ['admin','md'] }`. Effects: `approvalEffects[type] = (approval, approved, user) => …` from `services.ts`. Request with `requestApproval(type, refTable, refId, title, reason, payload, user)`. Requester can never decide. |
| `schema` | `CREATE TABLE IF NOT EXISTS …` (prefix tables with the module id, e.g. `lc_shipments`) |
| `init()` | `defineRegister(...)` calls, `approvalEffects` registration |
| `routes(api)` | Express router already behind auth, mounted at `/api`. Check access with `allow(moduleId, 'r'\|'w')` from `auth.ts`. Use URL prefix `/<id>/…` |
| `seed()` | Demo data, runs once after the core seed on an empty DB. Create persona logins with `addDemoUser(username, name, role, links)` (password `demo123`). Backdate with `setClock(date)` and always `setClock(null)` at the end. |
| `dashboard()` | `{ alerts: [{ level: 'danger'\|'warning'\|'info', text, link }] }` merged into the executive cockpit |
| `order` | Seed/init order (default 50) |

### Registers (`server/src/registers.ts`)

Most paperwork is a register: `defineRegister({ key, title, module, numbering, fields, statuses, transitions, dueField, hooks })`
gives you a table (`reg_<key>`), numbering (`PREFIX/2026-27/000001`), status workflow, audit trail, REST
(`/api/reg/<key>`) and a ready screen (`<Register reg="key" />` or the generic page `/r/<key>`). Field types:
text number money date datetime select ref textarea bool. `ref` points to a core table (customers vendors products
scrap_grades users vehicles heats zones delivery_orders dispatches bundles purchase_orders) or another register key.
`dueField` feeds the compliance calendar (`/compliance`) and dashboard alerts. Server code can call
`regCreate / regUpdate / regStatus / regList`.

Use custom tables + endpoints when you need line items, calculations or real logic; use registers for the rest.

### Core helpers you may use (do not modify these files)

- `db.ts`: `all one run insert update tx audit nextNo(series) today nowIso localDate setClock fiscalYear AppError ensureColumns`
  — `nextNo('ANYPREFIX')` gives `ANYPREFIX/2026-27/000001`. Wrap multi-step writes in `tx(() => …)`. Call `audit()` on every business write not done through registers.
- `services.ts`: `stockMove stockBalance avgRate requestApproval approvalEffects createDO createReceipt priceFor creditPosition customerBalance bundleTrace setting`
- `gl.ts`: `postJournal({ date, ref_type, ref_no, narration, lines: [{ account, debit, credit, cost_center, party_type, party_id }] })` — idempotent per (ref_type, ref_no), must balance, accounts from the default chart (see `COA` in gl.ts). `accountBalance`, `trialBalance`.
- `auth.ts`: `allow`, `can`, `type AuthedRequest` (`req.user` has username, role, customer_id, vendor_id, employee_id)

Core tables worth knowing: `heats rolling_shifts bundles qc_tests delivery_orders do_lines dispatches receipts ar_ledger ap_ledger
scrap_receipts scrap_grading_lines gate_entries weighments stock_ledger customers vendors products scrap_grades zones vehicles users settings`.
Dates are `YYYY-MM-DD` strings (Asia/Dhaka), timestamps ISO UTC. Money in BDT. Weights in kg unless the column says `_mt`.

## Web

`web/src/modules/<name>.ts` default-exports a `WebModule` (`web/src/plugins.ts`): `routes`, `nav` (group + items with
`mod` = permission key), `i18n` (Bangla labels). Icons: `import { ICONS } from '../icons'`. New nav groups are inserted before
"Control". Views live in `web/src/views/<name>/`. Reuse `PageHead Kpi Chip Modal BarChart QrCode Register` from
`components/`, `api` from `api.ts`, `store can toast` from `store.ts`, formatters from `fmt.ts` (`num tk tkShort date dateTime pct kgToMt human`),
`t` from `i18n.ts`. Styling: Tailwind utilities plus `card card-h btn-primary btn-navy btn-ghost btn-ok btn-bad btn-sm input label tbl num chip tabs tab`
and theme colours `navy molten ok warn bad surface`. Print pages: add `meta: { bare: true }` and use `.print-page`/`.no-print`.

Every `<table class="tbl">` is paginated automatically (5 rows by default, rows-per-page selector) by `web/src/tablePager.ts` —
don't build your own pager. Tables inside `.print-page`, tables with inputs in the body (data-entry grids) and tables marked
`data-no-paginate` are left whole. A single-cell `colspan` row is treated as the "no records" placeholder.

## Testing

- Server tests: `server/test/<name>.test.ts` — copy the setup in `test/flows.test.ts`, then `await loadModules()` from `modules.ts`, `seed()`, `seedModules()`. Run with
  `cd server && node --disable-warning=ExperimentalWarning --test test/<name>.test.ts` (`ISPAT_DB=:memory:` is set at the top of the test).
- Types: `cd web && npx vue-tsc --noEmit`.
