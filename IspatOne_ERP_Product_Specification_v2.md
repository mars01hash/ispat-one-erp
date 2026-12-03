<div align="center">

# IspatOne ERP
### The Integrated ERP Platform for Steel Manufacturers

**Scrap to Rebar. Port to Project. One Platform.**

*Melt Shop · Rolling Mill · Flat Products · Quality · Dealer Distribution · LC & Import · Finance · VAT (Mushak) · HR & Payroll · AI & IoT*

</div>

---

| | |
|---|---|
| **Document** | Product & Functional Specification |
| **Version** | 2.0 |
| **Prepared for** | [Client Name] |
| **Prepared by** | [Your Company Name] |
| **Date** | December 2026 |
| **Classification** | Confidential — for client evaluation only |

> Replace `IspatOne`, `[Client Name]` and `[Your Company Name]` with your own product and company names before sharing.

---

## Executive Summary

Steel makers in Bangladesh run on thin margins and very large volumes. Scrap prices move with world markets, power and gas supply is unpredictable, most raw material comes in on LCs, and most rebar is sold through hundreds of dealers on the Delivery Order (DO) system. Losing a few kilograms per truck, a percentage point of yield or a few kWh per tonne adds up to crores of taka a year.

**IspatOne** is an end-to-end ERP built specifically for this business. It covers every step from the scrap ship at Chattogram port to the rebar bundle on a construction site:

| Industry Challenge | How IspatOne Solves It |
|---|---|
| Weight leakage at gates and weighbridges | Direct weighbridge integration, camera snapshots and tamper-proof weights. Every manual override is logged and needs approval. |
| Subjective scrap grading and deductions | Structured grading with photos, deduction rules by supplier and grade, grader-wise variance analytics and AI-assisted grade suggestions |
| No real-time visibility of yield, power and cost | Heat-wise and shift-wise capture from furnace, CCM and mill, with cost per MT calculated at every stage |
| Weak traceability for quality claims | Full chain from supplier → heat → billet → bundle QR → DO → customer, with an online Mill Test Certificate for every bundle |
| Counterfeit and look-alike rebar in the market | Bundle-level QR codes that any customer or engineer can scan to check authenticity |
| Manual DO, payment verification and dealer ledgers | Dealer app, payment-slip OCR, automated credit checks, instant DOs and dealer statements on SMS/WhatsApp |
| LC maturities and cash-flow surprises | LC/UPAS lifecycle, landed cost per MT and a treasury calendar with alerts |
| Heavy VAT (Mushak) compliance workload | Mushak 6.1–6.8 and 9.1 generated directly from transactions. Rates are held in a configurable rule engine. |
| Disconnected Excel, Tally and island systems | One database, one version of the truth and a live executive dashboard on mobile |

### Why IspatOne
- **Built for Bangladeshi steel, not adapted from a generic ERP.** DO-based dealer selling, LC/UPAS, Mushak forms, Labour Act payroll, the July–June fiscal year and a full বাংলা interface come standard.
- **Shop-floor native.** Heat logs, casting and rolling reports run on tablets and connect to the weighbridge, spectrometer, UTM, energy meters and PLC/SCADA.
- **Traceability by design.** Every bundle has an identity.
- **Works when the grid doesn't.** The gate, weighbridge and shop-floor screens keep running offline and sync when the connection returns.
- **Mobile-first.** There are apps for directors, sales officers, dealers, drivers and operators.
- **Intelligent.** It includes charge-mix optimisation, demand and scrap-price forecasting, predictive maintenance, fraud analytics and "Ask IspatOne" conversational reporting in English and Bangla.
- **Modular.** Start with the highest-ROI modules and add the rest in phases.

### Value Levers IspatOne Is Designed to Improve
| Lever | Measured By |
|---|---|
| Weight & material leakage | Supplier vs plant weight variance, deduction consistency, FG book-vs-physical variance |
| Metallic and rolling yield | Yield % by heat, shift, size and crew |
| Energy efficiency | kWh/MT, Nm³/MT, hot-charge ratio |
| Working capital | Scrap stock days, FG ageing, DSO, LC cost |
| Price realisation | Realisation/MT by zone and dealer, scheme leakage |
| Truck turnaround | In-gate to out-gate time |
| Closing & compliance effort | Days to month-end close, VAT return preparation time |

> A baseline study during implementation records the current values. Improvement targets are then agreed jointly with [Client Name].

### Platform at a Glance
- **39 integrated modules** across procurement, production, quality, sales, finance, people and intelligence
- **8 portals and apps:** Dealer, Sales Force, Vendor, Employee, Management, Shop-floor, Driver, Public Verification
- **Standard report library** (see [Reports Catalogue](#reports-catalogue)) plus a self-service report builder
- **Bilingual:** English and বাংলা
- **Deployment:** on-premise, private cloud or hybrid (plant edge server plus cloud)

---

## Table of Contents

**Part A — Product Overview**
1. [Business Context & Value Chain](#1-business-context--value-chain)
2. [Platform Architecture & Module Map](#2-platform-architecture--module-map)

**Part B — Functional Modules**
3. [Module 00 — System Administration & Core Setup](#module-00--system-administration--core-setup)
4. [Module 01 — Master Data Management](#module-01--master-data-management)
5. [Module 02 — Procurement (Local & Import)](#module-02--procurement-local--import)
6. [Module 03 — Commercial / LC & Import Management](#module-03--commercial--lc--import-management)
7. [Module 04 — Gate, Security & Weighbridge](#module-04--gate-security--weighbridge)
8. [Module 05 — Scrap Yard Management](#module-05--scrap-yard-management)
9. [Module 06 — Inventory & Warehouse](#module-06--inventory--warehouse)
10. [Module 07 — Production Planning & Control (PPC)](#module-07--production-planning--control-ppc)
11. [Module 08 — Melt Shop (SMS: EAF / IF / LRF)](#module-08--melt-shop-sms-eaf--if--lrf)
12. [Module 09 — Continuous Casting (CCM) & Billet Yard](#module-09--continuous-casting-ccm--billet-yard)
13. [Module 10 — Rolling Mill (TMT / Wire Rod / Sections)](#module-10--rolling-mill-tmt--wire-rod--sections)
14. [Module 11 — Quality Control & Laboratory](#module-11--quality-control--laboratory)
15. [Module 12 — Maintenance (Plant & Roll Shop)](#module-12--maintenance-plant--roll-shop)
16. [Module 13 — Energy & Utilities](#module-13--energy--utilities)
17. [Module 14 — Sales & Dealer Distribution](#module-14--sales--dealer-distribution)
18. [Module 15 — Delivery, Dispatch & Logistics](#module-15--delivery-dispatch--logistics)
19. [Module 16 — Transport & Fleet Management](#module-16--transport--fleet-management)
20. [Module 17 — Finance & Accounts](#module-17--finance--accounts)
21. [Module 18 — Product Costing](#module-18--product-costing)
22. [Module 19 — VAT, Tax & Statutory Compliance (Bangladesh)](#module-19--vat-tax--statutory-compliance-bangladesh)
23. [Module 20 — Human Resources & Payroll](#module-20--human-resources--payroll)
24. [Module 21 — Health, Safety & Environment (HSE)](#module-21--health-safety--environment-hse)
25. [Module 22 — By-Product & Scrap Sales](#module-22--by-product--scrap-sales)
26. [Module 23 — CRM, Marketing & After-Sales](#module-23--crm-marketing--after-sales)
27. [Module 24 — Fixed Assets & Capex Projects](#module-24--fixed-assets--capex-projects)
28. [Module 25 — Document Management & Approval Workflow](#module-25--document-management--approval-workflow)
29. [Module 26 — Portals & Mobile Apps](#module-26--portals--mobile-apps)
30. [Module 27 — MIS, Dashboards & Analytics](#module-27--mis-dashboards--analytics)
31. [Module 28 — Flat Products: CR, GP, CI & Colour Sheet](#module-28--flat-products-cr-gp-ci--colour-sheet)
32. [Module 29 — Ship-Breaking Yard Integration](#module-29--ship-breaking-yard-integration)
33. [Module 30 — Cut & Bend and Fabrication Services](#module-30--cut--bend-and-fabrication-services)
34. [Module 31 — Toll Conversion & Job Work](#module-31--toll-conversion--job-work)
35. [Module 32 — Tenders, e-GP & Bank Guarantees](#module-32--tenders-e-gp--bank-guarantees)
36. [Module 33 — Depot & Counter Sales](#module-33--depot--counter-sales)
37. [Module 34 — Export Sales](#module-34--export-sales)
38. [Module 35 — Legal, Insurance & Admin Services](#module-35--legal-insurance--admin-services)
39. [Module 36 — Internal Audit, Controls & Fraud Prevention](#module-36--internal-audit-controls--fraud-prevention)
40. [Module 37 — ESG, Carbon & Sustainability](#module-37--esg-carbon--sustainability)
41. [Module 38 — IspatOne Intelligence: AI & IoT](#module-38--ispatone-intelligence-ai--iot)

**Part C — Technical, Security & Delivery**

42. [End-to-End Process Flows](#end-to-end-process-flows)
43. [Core Data Model (Key Entities)](#core-data-model-key-entities)
44. [KPI Dictionary with Formulas](#kpi-dictionary-with-formulas)
45. [Roles & Permission Matrix](#roles--permission-matrix)
46. [Integrations & Hardware](#integrations--hardware)
47. [Security, Performance & Reliability](#security-performance--reliability)
48. [Technology Platform](#technology-platform)
49. [UX & Design System](#ux--design-system)
50. [Screen Catalogue](#screen-catalogue)
51. [Reports Catalogue](#reports-catalogue)
52. [Deployment Options](#deployment-options)
53. [Implementation Methodology](#implementation-methodology)
54. [Data Migration](#data-migration)
55. [Training, Support & SLA](#training-support--sla)
56. [Guided Demo Script](#guided-demo-script)
57. [Product Roadmap](#product-roadmap)
58. [Assumptions & Next Steps](#assumptions--next-steps)
59. [Appendix: Reference Lists](#appendix-reference-lists)

---

# Part A — Product Overview

## 1. Business Context & Value Chain

### 1.1 Supported Business Profile
| Attribute | Supported Scope |
|---|---|
| Products | TMT rebar (B500DWR, B500CWR, 60 grade, 72.5 grade), MS billet, wire rod, angle, channel, flat bar, CR/GP/GI/CI and colour-coated sheet ([Module 28](#module-28--flat-products-cr-gp-ci--colour-sheet)), pipes, and cut & bend services |
| Sizes | 8, 10, 12, 16, 20, 22, 25, 28, 32, 40 mm rebar; 12 m standard length (custom lengths on order) |
| Melt shop | EAF (Electric Arc Furnace) or IF (Induction Furnace) + LRF (Ladle Refining Furnace) + CCM (Continuous Casting Machine) |
| Raw materials | Imported HMS 1/2, shredded scrap, ship-breaking plate scrap, local scrap, DRI/HBI/sponge iron, pig iron |
| Consumables | Ferro-alloys (FeSi, SiMn, FeMn), graphite electrodes, refractories, lime, dolomite, carburizer, oxygen, mould tubes, rolls, guides |
| Energy | Grid electricity (33 kV / 132 kV), captive power, natural gas for reheating furnace |
| Sales channel | Dealers / distributors → retailers → end users; direct project sales (govt, developers, mega projects); export (limited) |
| Locations | Head office (Dhaka/Chattogram), factory (one or more plants), depots/sales offices across divisions |
| Compliance | BSTI certification, BDS ISO 6935-2, ASTM A615/A706, VAT (Mushak), Income Tax, DoE environment clearance, DIFE (labour) |

### 1.2 Physical Process Flow
```
[Scrap Import / Local Scrap / Ship-break / DRI / Pig Iron]
        │  (LC, Port, C&F, Truck)
        ▼
[Gate & Weighbridge] ──► [Scrap Yard: grading, deduction, sorting, cutting/shredding/baling]
        ▼
[Melt Shop: Charge bucket → EAF/IF melting → Tapping → LRF (alloying, desulphurisation)]
        ▼
[CCM: Continuous casting → Billets (e.g., 130/150/160 mm sq × 6–12 m)] ──► [Billet Yard]
        │                                                      └─► Billet sales (merchant)
        ▼
[Reheating Furnace (gas-fired) or Hot Charging]
        ▼
[Rolling Mill: Roughing → Intermediate → Finishing → QT (Thermex/TempCore) → Cooling bed → Shear]
        ▼
[Bundling, tagging (heat no., size, grade, weight)] ──► [FG Yard]
        ▼
[Sales Order / DO → Loading → Weighbridge Out → Mushak 6.3 + Challan → Gate Pass → Customer]

By-products: Slag, mill scale, end cuts, miss-rolls/cobbles (recycled to melt shop), dust (EAF dust)
```

### 1.3 Business Process Families
| Code | Process | Main Modules |
|---|---|---|
| P2P | Procure-to-Pay (local + import) | 02, 03, 04, 05, 06, 17 |
| S2B | Scrap-to-Billet | 05, 07, 08, 09, 11, 13 |
| B2R | Billet-to-Rebar | 07, 10, 11, 13 |
| O2C | Order-to-Cash (dealer/project) | 14, 15, 16, 17, 19 |
| M2R | Maintain-to-Run | 12, 06 |
| H2R | Hire-to-Retire | 20, 21 |
| R2R | Record-to-Report | 17, 18, 19, 27 |
| A2R | Acquire-to-Retire (assets) | 24, 17 |

---

## 2. Platform Architecture & Module Map

```
┌──────────────────────────────────────────────────────────────────────────────┐
│  EXPERIENCE: Web (EN/বাংলা) │ Dealer · Sales · Vendor · Employee · Driver ·  │
│              Management · Shop-floor apps │ Public QR verification           │
├──────────────────────────────────────────────────────────────────────────────┤
│  INTELLIGENCE: Ask IspatOne │ Forecasting │ Charge-mix optimiser │ Anomaly   │
│                detection │ Predictive maintenance │ Document AI (OCR)        │
├──────────────────────────────────────────────────────────────────────────────┤
│  SALES & DISTRIBUTION │ DEPOT/POS │ EXPORT │ TENDERS & BG │ DISPATCH │ CRM   │
│  CUT & BEND │ BY-PRODUCT SALES                                               │
├──────────────────────────────────────────────────────────────────────────────┤
│  PPC │ MELT SHOP │ CCM │ ROLLING MILL │ FLAT PRODUCTS │ QC/LAB │ MAINTENANCE │
│  ENERGY │ TOLL CONVERSION │ SHIP-BREAKING                                    │
├──────────────────────────────────────────────────────────────────────────────┤
│  PROCUREMENT │ LC/COMMERCIAL │ GATE/WEIGHBRIDGE │ SCRAP YARD │ INVENTORY     │
├──────────────────────────────────────────────────────────────────────────────┤
│  FINANCE │ COSTING │ VAT/TAX │ FIXED ASSETS │ HR & PAYROLL │ HSE │ ESG       │
│  LEGAL & ADMIN │ INTERNAL AUDIT & FRAUD CONTROLS                             │
├──────────────────────────────────────────────────────────────────────────────┤
│  CORE: Users/RBAC │ Masters │ Workflow │ Notifications │ Audit │ Documents   │
├──────────────────────────────────────────────────────────────────────────────┤
│  INTEGRATION: Weighbridge │ Spectrometer │ UTM │ PLC/SCADA │ Energy meters │  │
│  Biometric │ SMS │ Bank │ NBR VAT online │ GPS │ Email │ Payment gateways    │
└──────────────────────────────────────────────────────────────────────────────┘
```

Every transaction carries: `company_id`, `plant_id`, `fiscal_year`, `document_no`, `status`, `created_by`, `approved_by`, timestamps, and a full audit trail.

---

# Part B — Functional Modules

## Module 00 — System Administration & Core Setup

### Features
- **Multi-company / multi-plant:** Group with several legal entities (e.g., steel mill, sheet mill, trading company, transport company), each with its own BIN (VAT), TIN, books; inter-company transactions.
- **Organization structure:** Company → Plant/Unit → Department → Section → Cost Center; Sales: Zone → Region → Area → Territory.
- **User management:** Users, roles, permissions (menu / action / field / data-scope by plant/zone), password policy, 2FA/OTP, session control, IP restriction.
- **Number series:** Configurable prefixes per document type, plant and fiscal year (e.g., `PO/CTG/2026-27/000123`).
- **Fiscal calendar:** July–June, period open/close lock per module.
- **Units of measure & conversion:** MT, KG, PCS, BUNDLE, BDL, LTR, kWh, Nm³, standard weight per meter per size (e.g., 10 mm = 0.617 kg/m).
- **Currencies & exchange rates:** BDT base, USD/EUR/CNY; daily rates (Bangladesh Bank / bank selling rate), revaluation.
- **Approval workflow engine:** Multi-level, amount-based, conditional (by department, value, item category), delegation, mobile approval, escalation SLA.
- **Notifications:** In-app, email, SMS, push; templated (Bangla/English).
- **Audit log:** Who, what, when, old value → new value; immutable log for financial and weight data.
- **Localization:** English/বাংলা toggle, Bangla number formatting (lakh/crore), date dd-mm-yyyy.
- **System settings:** Tolerances (weight variance %, price variance %), shift timings (A/B/C), working calendar, holidays.
- **Data import/export:** Excel templates for masters and opening balances.
- **Backup & restore, job scheduler, API key management.**

---

## Module 01 — Master Data Management

| Master | Key Fields |
|---|---|
| **Item / Material** | Code, name, category (raw material, ferro-alloy, consumable, spare, refractory, electrode, FG, semi-FG, by-product), UoM, alternate UoM, HS code, VAT rate, reorder level, min/max, lead time, shelf life, batch/heat tracking flag, store location, GL mapping |
| **Scrap grades** | HMS-1, HMS-2, HMS 80:20, shredded, P&S, bushelling, ship plate, re-rollable, local mixed, turning/boring, cast iron, DRI, HBI, pig iron; yield factor, standard deduction % |
| **Finished goods** | Product line (TMT, billet, wire rod, angle, channel), grade (B500DWR, 500W, 60/72.5 grade), size, length, kg/m, pieces per bundle, standard bundle weight, brand name |
| **Steel grade chemistry spec** | C, Mn, Si, S, P, Cu, Cr, Ni, Mo, V, N, CEV min/max per grade |
| **Mechanical spec** | YS, UTS, TS/YS ratio, elongation %, Agt %, bend/rebend mandrel per size and standard |
| **BOM / Recipe** | Charge mix recipes (scrap %, DRI %, pig iron %), alloy additions per grade, rolling recipe per size (billet size → pass schedule) |
| **Routing / Work centres** | EAF-1, IF-1..n, LRF-1, CCM-1 (strands), RHF-1, Mill-1, QT box, cooling bed, shears, bundling |
| **Vendor** | Local/foreign, category, TIN, BIN, bank, payment terms, rating, blacklisting, scrap supplier type (trader, ship-breaker, collector) |
| **Customer / Dealer** | Type (dealer, sub-dealer, retailer, project, corporate, govt, export), zone/territory, credit limit, credit days, security deposit, bank guarantee, BIN, TIN, trade license, price category, commission slab, assigned sales officer |
| **Employee** | See Module 20 |
| **Bank & accounts** | Bank, branch, account, LC limit, overdraft limit, signatories |
| **Port / C&F agent / Shipping line / Insurance company** | For import |
| **Transport** | Vehicles (own/hired), transporters, drivers, routes, distance matrix, freight rate per MT per route |
| **Warehouse / Location** | Store, yard, bay, bin; scrap yard bays by grade; FG yard bays by size |
| **Chart of accounts** | Multi-level GL, cost centers, profit centers |
| **Tax master** | VAT rates, SD, AT, AIT, TDS sections, VDS rates, HS-code duty rates (CD, RD, SD, VAT, AT, AIT) |
| **Price list** | By product, size, zone, customer category, effective date/time |
| **Shift & crew** | Shifts, crews, shift in-charges |
| **Downtime / delay codes** | Electrical, mechanical, process, power cut (grid), no material, roll change, size change, cobble |
| **Defect codes** | Billet: rhomboidity, cracks, pinholes, laps; Rebar: lap, seam, under/oversize, bend failure, rust, rib defect |

---

## Module 02 — Procurement (Local & Import)

### 2.1 Purchase Requisition (PR)
- Raised by department/store (manual or auto from reorder level / MRP / maintenance work orders).
- Item, qty, required date, purpose, cost center, budget check (warning or block).
- Multi-level approval (HOD → Plant Head → Procurement).

### 2.2 Sourcing
- **RFQ** to multiple vendors (email/vendor portal), quotation entry/upload.
- **Comparative Statement (CS):** side-by-side price, delivery, payment terms, last purchase price, technical compliance; auto-ranking; CS approval with justification for non-L1 selection.
- **Rate contracts / annual agreements** (e.g., lime, oxygen, refractories) with call-off orders.
- **Scrap purchase pricing:** daily scrap rate board by grade (local), per-supplier negotiated rates, rate approval by management.
- **Reverse e-auction:** suppliers bid down live for bulk scrap, ferro-alloys and refractories, with a full bid audit trail.
- **Cash / petty purchase:** small urgent buys at the plant against an imprest, with bill photo capture and approval.
- **Supplier price intelligence:** last price paid, average and trend by item, plus alerts when a quote deviates by more than X% from history.

### 2.3 Purchase Order (PO)
- Types: Local material, local scrap, service, import (linked to Proforma Invoice/LC), work order (contractors), job work.
- Terms: Delivery schedule, payment terms, quality terms (deduction rules for scrap: moisture, dust, oversize, non-ferrous), penalty, warranty.
- Taxes: VAT, VDS applicability, AIT/TDS.
- PO amendment with version history; short-close; PO tracking (ordered / received / pending).

### 2.4 Receipt & Inspection
- Gate entry → weighbridge (for bulk) → **GRN / MRR** (Material Receiving Report).
- QC inspection: accept / reject / accept with deduction.
- Scrap: weight gross/tare/net, visual grading, deduction % → **Accepted net weight** basis for billing.
- Return to vendor, debit note.

### 2.5 Vendor Bill & Payment
- 3-way match: PO ↔ GRN ↔ Invoice; tolerance check.
- Advance payments & adjustment; VDS deduction and **Mushak 6.6** certificate; TDS deduction.
- Payment scheduling, cheque/EFT/BEFTN/RTGS, payment approval.

### 2.6 Vendor Management
- Registration, documents (trade license, TIN, BIN, bank), evaluation (quality, delivery, price), rating, blacklist.
- Vendor ledger and statements; vendor portal for PO acknowledgement and invoice upload.

### Reports
PR status, PO pending, CS register, purchase register, price trend by item, scrap purchase by grade/supplier, vendor performance, lead time analysis, budget vs actual.

---

## Module 03 — Commercial / LC & Import Management

> Imported scrap, DRI/HBI, ferro-alloys, electrodes, refractories, rolls and machinery are typically bought via Letter of Credit.

### 3.1 Import Lifecycle
1. **Proforma Invoice (PI)** from foreign supplier (qty, price CFR/CIF Chattogram, tolerance ±10%, shipment window).
2. **Indent / LCA (LC Authorization)** form, IRC (Import Registration Certificate) validity check, HS code.
3. **Marine insurance** cover note & premium.
4. **LC opening:** bank, LC type (at sight / deferred / UPAS / usance 90–360 days), LC margin %, bank charges, commission; LC limit utilization per bank.
5. **LC amendment** tracking (qty, price, date, ports).
6. **Shipment tracking:** B/L, vessel, ETA, containers/bulk, shipping documents (commercial invoice, packing list, certificate of origin, pre-shipment inspection / radiation certificate for scrap, weight certificate).
7. **Document retirement / acceptance:** bank acceptance, maturity date, payment/UPAS settlement, PAD/LTR loans.
8. **Customs & C&F:** Bill of Entry, assessment, duties: CD, RD, SD, VAT, AT, AIT; port charges, demurrage, detention; C&F agent bill.
9. **Port → plant transport:** lighterage (if bulk vessel at outer anchorage), truck/rail; transit loss tracking.
10. **Receipt at plant** via weighbridge, comparison with B/L weight → shortage claim.
11. **Landed cost calculation:** FOB/CFR + freight + insurance + LC charges + bank interest + duties (non-creditable portion) + C&F + port + transport → per MT landed cost; allocation by weight/value.

### 3.2 Features
- LC register, LC limit dashboard by bank, maturity calendar & alerts (cash flow planning).
- Import cost sheet per LC and per shipment.
- Insurance claim management.
- Exchange gain/loss on LC payment.
- Duty input credit (VAT/AT) posted to VAT module.
- Export LC (if exporting billets/rebar): export LC receipt, EXP form, shipment, document negotiation, realization, cash incentive.

### Reports
Open LC position, LC maturity schedule, landed cost per MT by shipment/grade, duty paid register, demurrage report, shipment pipeline (ordered → on water → at port → received), shortage/excess vs B/L.

---

## Module 04 — Gate, Security & Weighbridge

### 4.1 Gate Management
- **Inward gate entry:** vehicle no., driver, transporter, PO/DO/LC reference, material, documents check, photo capture (ANPR camera optional), RFID/QR token.
- **Outward gate pass:** only issued if DO + challan + Mushak 6.3 + weighbridge out complete.
- Returnable gate pass (tools sent for repair), non-returnable gate pass.
- Visitor management, contractor labour entry.
- Vehicle turnaround time (TAT) tracking: in-gate → weigh-in → unload/load → weigh-out → out-gate.

### 4.2 Weighbridge Integration
- Direct serial/TCP integration with weighbridge indicator — **no manual weight entry** (manual override only with supervisor approval and reason, logged).
- First weight (gross/tare), second weight, net = gross − tare.
- Camera snapshot at each weighment; weighbridge slip print with QR.
- Multiple weighbridges (raw material in, FG out); calibration records.
- Tolerance alerts: supplier weight vs plant weight; DO qty vs loaded weight (e.g., ±0.5%).
- Fraud controls: duplicate tare check, vehicle tare history, time limits between weighments, blocked edit of posted weights.

### Reports
Weighbridge register, vehicle TAT, pending vehicles in premises, manual override log, variance report.

---

## Module 05 — Scrap Yard Management

### Features
- **Unloading & grading:** Inspector assigns grade(s) per truck (mixed loads split by %), photos, deductions:
  - Moisture/water, dust/soil, non-ferrous (copper, aluminium), rubber/wood/plastic, oversize/heavy (needs cutting), hollow/sealed containers (safety), radioactive check (radiation monitor result).
- **Accepted weight** = Net weight − deductions → basis for vendor bill.
- **Yard bays** by grade; stock in/out by bay; FIFO.
- **Scrap processing:** gas cutting, shearing, baling, shredding — processing orders with input/output and processing loss; contractor billing for cutting (per MT).
- **Charge bucket preparation:** issue to melt shop per heat as per charge mix (by crane/magnet; weighed via crane scale).
- **Internal scrap return:** end cuts, miss-rolls, cobbles, rejected billets from rolling mill/CCM back to scrap yard.
- **Stock reconciliation:** physical survey (volumetric estimate) vs book stock; adjustment approval.

### Reports
Scrap receipt by grade/supplier/day, deduction analysis per supplier, yard stock by bay/grade, processing loss, charge mix issued vs plan.

---

## Module 06 — Inventory & Warehouse

### 6.1 Stores (Raw materials, consumables, spares)
- Store receipt (from GRN), issue (against Material Issue Requisition — MIR/SR, by department/cost center/machine/work order), return to store, inter-store and inter-plant transfer (with **Mushak 6.5** for inter-unit transfer), stock adjustment.
- Batch/lot, heat number, serial no. (for critical spares/rolls), expiry.
- Reorder level, min/max, safety stock; auto-PR generation.
- ABC / VED / FSN analysis; slow & non-moving; insurance spares flag.
- Bin cards, barcode/QR labels, mobile stock count (cycle count & annual).
- Valuation: weighted average (default) / FIFO; per plant.

### 6.2 Semi-finished (Billet Yard)
- Billet stock by heat no., grade, section, length, pieces, weight; billet hot-charge vs cold-charge tracking.

### 6.3 Finished Goods Yard
- Bundle-level tracking: bundle ID/QR tag → heat no., grade, size, length, pieces, theoretical & actual weight, production date, shift.
- Location by bay/stack; stock status (QC hold / released / reserved for DO / blocked).
- **Theoretical vs actual weight** (sales may be by actual weighbridge weight or by theoretical/piece weight — configurable per customer/contract).
- Ageing and rust risk alerts (FIFO dispatch).
- Depot stock (sales depots across regions) with transfer from factory.

### Reports
Stock ledger, stock summary (qty/value), FG stock by size/grade/location, ageing, consumption analysis, store issue by cost center, inventory turnover, dead stock.

---

## Module 07 — Production Planning & Control (PPC)

### Features
- **Demand inputs:** Open sales orders/DOs by size, sales forecast, dealer stock norms, project schedules, billet sales demand.
- **Master Production Schedule (MPS):** monthly → weekly → daily by product/size.
- **Rolling campaign planning:** sequence sizes to minimize size changes (e.g., 10 → 12 → 16 → 20 → 25 mm), planned mill hours, expected output per hour by size, roll/pass availability.
- **Melt shop plan:** heats per day, grade per heat, billet section, required billet tonnage to feed mill + billet sales; power availability (load shedding/peak hour restrictions).
- **Charge mix optimization:** least-cost mix of scrap grades/DRI/pig iron given chemistry constraints (Cu, S, P residuals), yield and price — optimisation engine (see Module 38), with planner override.
- **Material requirement:** scrap, alloys, electrodes, refractories, gas — shortage alerts.
- **Capacity & bottleneck view:** EAF/IF, LRF, CCM, RHF, mill.
- **Plan vs actual** tracking per shift/day; schedule adherence.
- **Production orders** per heat/rolling campaign with status.

### Reports
Daily production plan, plan vs actual, size-wise backlog vs stock, campaign schedule Gantt, material availability.

---

## Module 08 — Melt Shop (SMS: EAF / IF / LRF)

### 8.1 Heat Log (core document)
| Section | Data captured |
|---|---|
| Header | Heat no. (unique, e.g., `E1-26-12345`), furnace, date, shift, crew, grade planned |
| Charge | Bucket no., scrap grade-wise weights, DRI/HBI, pig iron, return scrap, lime, dolomite, carbon; total metallic charge |
| Process | Power on time, power off time, tap-to-tap time, kWh consumed (meter integration), oxygen Nm³, carbon injection, electrode consumption (kg), delays with codes |
| Tapping | Tap temp, tap weight (liquid steel), ladle no., deoxidation additions |
| LRF | Arrival temp, alloy additions (FeSi, SiMn, FeMn, Al, CaSi wire), argon purging, LRF kWh, final temp, treatment time |
| Chemistry | Bath samples (preliminary, final) from spectrometer — auto import; out-of-spec alert; grade confirmation / downgrade |
| Output | Liquid steel weight, slag weight estimate, yield % |

### 8.2 Induction Furnace specifics
- Crucible/lining life (heats per lining), lining material consumption, relining record.
- Multiple small furnaces feeding one CCM — heat merging/sequence.
- Power per heat by furnace (kWh/MT liquid).

### 8.3 Refractory & Electrode Management
- Ladle lining life, tundish life, furnace roof/wall life; refractory consumption kg/MT.
- Electrode column tracking, breakage incidents.

### 8.4 Melt Shop Features
- Real-time shift dashboard: heats done, MT produced, kWh/MT, tap-to-tap avg, delays.
- Auto material consumption backflush to inventory (by actual heat data).
- Grade change/downgrade workflow with QC approval.
- Delay/downtime analysis by code, Pareto.

### KPIs
Liquid steel MT, heats/day, tap-to-tap (min), power kWh/MT, electrode kg/MT, oxygen Nm³/MT, metallic yield %, refractory kg/MT, alloy kg/MT, furnace availability %.

---

## Module 09 — Continuous Casting (CCM) & Billet Yard

### Features
- **Casting log per heat:** ladle open/close time, tundish no., strand-wise casting speed, superheat, mould tube life, cooling water parameters, sequence no. (heats per sequence).
- **Billet output:** section (e.g., 130/150/160 mm sq), cut length, pieces per strand, theoretical & weighed billet weight, billet tagging (heat no. stencil/QR).
- **Defects & rejections:** breakout, rhomboidity, internal cracks, pinholes, short billets; reject → scrap return.
- **Mould tube & tundish consumption** tracking.
- **Billet yard:** stock by heat/section/grade, hot charging direct to RHF (energy saving) vs cold stack, billet dispatch to rolling mill or sales.
- **Billet purchase** (outsourced billets) integration with procurement & QC.

### KPIs
Casting yield % (good billet / liquid steel), sequence length, breakout count, hot-charge %, billet rejection %.

---

## Module 10 — Rolling Mill (TMT / Wire Rod / Sections)

### 10.1 Rolling Shift Report
| Section | Data |
|---|---|
| Header | Mill, date, shift, crew, size rolled, grade, roll/pass setup |
| Input | Billets charged (count, heat nos., weight), hot vs cold charge |
| Reheating furnace | Gas consumption (Nm³ / meter integration), furnace temp zones, discharge temp, scale loss |
| Rolling | Start/stop times, mill speed, rolling rate (MT/hr), size change time, roll change time |
| QT (Quenching) | Water flow/pressure, quench time, self-temper temperature, finishing temp |
| Output | Bundles produced, pieces, actual weight (bundle weighing scale), theoretical weight, short length/non-standard pieces |
| Losses | Miss-roll/cobble (MT), end cuts (front/tail crop), scale loss, rejected bars |
| Delays | Coded downtime (mechanical, electrical, power, cobble, material shortage, roll change) |

### 10.2 Features
- **Bundle tagging & printing:** QR/barcode tag with brand, grade, size, length, heat no., bundle no., weight, date — links to Mill Test Certificate.
- **Weight-per-meter control:** actual kg/m vs standard; under/over-weight alerts (affects margin and compliance with tolerance limits).
- **Roll shop link:** roll and guide life per pass (tonnage rolled), regrooving records.
- **Auto backflush:** billet consumption, gas, power, consumables.
- **Production posting** to FG yard → QC hold → release.
- **Multiple mills:** TMT bar mill, wire rod mill (coils), section mill (angle/channel/flat).

### KPIs
Output MT/shift, mill utilization %, rolling yield % (FG / billet input), mill rate MT/hr, cobbles/shift, gas Nm³/MT, power kWh/MT, size change time, end-cut %, kg/m deviation %.

---

## Module 11 — Quality Control & Laboratory

### 11.1 Incoming QC
- Scrap inspection (grading, radiation check), ferro-alloy chemistry, lime/dolomite quality, refractories, electrodes, spares inspection per spec.

### 11.2 In-process QC
- Spectrometer integration (OES) — heat chemistry auto-import with sample ID.
- Billet inspection (dimension, surface, macro-etch tests).
- Rolling: dimension (diameter, rib height/spacing, ovality), weight per meter, surface defects.

### 11.3 Final Product Testing
- **Mechanical tests (UTM integration):** Yield strength, Ultimate tensile strength, TS/YS ratio, Elongation %, Agt (uniform elongation), bend and rebend tests; per heat/size sampling plan.
- Compare against standard: BDS ISO 6935-2 (B420DWR, B500CWR/DWR), ASTM A615 Gr 60/75, A706, BS 4449, and customer specs.
- **Release decision:** Pass / Fail / Downgrade / Re-test; QC hold on bundles until release.
- **Mill Test Certificate (MTC):** auto-generated per DO/heat; QR verification online for customers & engineers.
- Third-party test records (BUET, BSTI, CUET, etc.) attachment.

### 11.4 Quality Management
- Non-conformance report (NCR), root-cause, CAPA.
- Customer complaint linkage (from CRM).
- Instrument calibration schedule (UTM, spectrometer, weighbridge, gauges).
- BSTI license and certification renewals.
- SPC charts (YS, UTS, kg/m) — Cp/Cpk.

### Reports
Heat-wise chemistry, test results register, pass/fail rate, grade downgrade report, MTC register, NCR/CAPA tracker, SPC dashboards.

---

## Module 12 — Maintenance (Plant & Roll Shop)

### Features
- **Asset/equipment hierarchy:** Plant → Area (EAF, LRF, CCM, RHF, mill stands, QT, cooling bed, cranes, compressors, substation) → Equipment → Component.
- **Preventive maintenance (PM):** time-based, running-hour/tonnage-based, condition-based; PM calendar & auto work orders.
- **Breakdown maintenance:** breakdown request (from production), work order, assignment, spare issue, labour hours, root cause, close.
- **Predictive / condition monitoring:** vibration, temperature, oil analysis readings; thresholds & alerts.
- **Shutdown planning:** planned annual/monthly shutdowns, job list, resources.
- **Roll & guide shop:** roll inventory (serial no.), stand assignment, tonnage rolled per groove, regrooving, diameter tracking, scrap-out; guide/fitting life.
- **Crane & lifting equipment** inspections and certifications.
- **Spares linkage:** critical spares list, reserved spares for WO, repair & return of rotables.
- **Contractor work orders** and service entry sheets.

### KPIs
MTBF, MTTR, availability %, PM compliance %, breakdown hours by equipment, maintenance cost per MT, roll consumption kg/MT.

---

## Module 13 — Energy & Utilities

### Features
- **Electricity:** meter readings (auto via Modbus/SCADA) per feeder: EAF, LRF, IF, mill, auxiliaries, colony; demand (kVA), power factor, peak/off-peak units, grid interruptions log, captive generation (gas generator) output; monthly utility bill (REB/PDB/PBS/DESCO) reconciliation.
- **Natural gas:** RHF consumption, gas pressure issues, utility bill (Titas / Karnaphuli / Bakhrabad).
- **Water:** source, consumption, cooling tower treatment, recycling %.
- **Industrial gases:** oxygen plant production/purchase, nitrogen, argon, LPG.
- **Compressed air.**
- **Energy allocation** to cost centers for costing.
- **Load management:** peak-hour plan, load shedding impact on production.

### KPIs
kWh/MT (melt, rolling, total), Nm³ gas/MT, power factor, energy cost/MT, specific water consumption.

---

## Module 14 — Sales & Dealer Distribution

> Rebar in Bangladesh is mainly sold through dealers on a **Delivery Order (DO)** system with advance payment or credit, plus direct project sales.

### 14.1 Customer Management
- Dealer onboarding: application, KYC (trade license, TIN, BIN, NID, bank), security deposit/bank guarantee, agreement, territory assignment, approval.
- Customer categories: Dealer, Sub-dealer, Retailer, Project/Developer, Corporate, Government (tender), Export, Billet buyer.
- Credit limit, credit days, overdue blocking, cheque bounce history.
- **Dealer credit score:** calculated from payment behaviour, lifting consistency, overdue history and security cover. It suggests credit limits and flags risky dealers early.
- **Dealer 360° view:** ledger, DOs, liftings, schemes, complaints, visits, documents and location map on one screen.
- **Dealer self-service on WhatsApp/SMS:** price, balance, DO status and truck status on request.

### 14.2 Pricing
- **Daily/periodic price list** by product, size, grade, zone (ex-factory / delivered), customer category; effective date-time; price change notification to dealers (SMS/app).
- Size differentials (e.g., 8 mm premium over 12 mm+), length premium.
- Delivered price = ex-factory + freight by zone.
- Special price approval workflow (project quotes, volume deals).
- Price protection/booking: dealer books qty at current price with advance, lifts within X days.

### 14.3 Order Management
- **Inquiry / quotation** (projects, tenders) → **Sales Order (SO)**.
- **Delivery Order (DO):** generated against payment/credit; DO qty by size; DO validity; partial lifting; DO cancellation/transfer.
- Payment against DO: bank deposit slip, online transfer, cheque, PO from corporates; payment verification by accounts before DO release.
- Credit check & approval override workflow.
- Stock availability check (ATP) by size and location.
- Order priority & allocation when stock is short (fair-share by dealer target/advance).

### 14.4 Sales Force & Targets
- Hierarchy: Head of Sales → Zonal Manager → Regional Manager → Area Manager → Territory Officer.
- Monthly/annual targets by person, territory, dealer, product.
- Sales officer visit plan, attendance with GPS (mobile app), dealer visit report, market price survey (competitor brand prices by market, with photo and GPS).
- Achievement tracking, incentive calculation.

### 14.5 Dealer Schemes & Commission
- Slab-based commission/incentive (per MT), quarterly/annual target bonus, cash discount for advance payment, festival schemes, gift/tour programs.
- Scheme accrual and settlement (credit note or payment).
- Retailer and **mason/engineer loyalty programs** (points on bundle QR scan).

### 14.6 Secondary Sales (optional)
- Dealer stock and secondary sales to retailers/projects via dealer app; market coverage analytics.

### 14.7 Returns & Claims
- Sales return (quality claim, wrong size) with QC inspection, credit note, **Mushak 6.7**.
- Weight shortage claims, transit damage.

### Reports
Daily sales (MT & BDT) by size/zone/dealer, DO pending lifting, dealer ledger, outstanding & ageing, collection report, target vs achievement, price realization per MT, sales mix, top dealers, dormant dealers, project pipeline.

---

## Module 15 — Delivery, Dispatch & Logistics

### Features
- **Dispatch planning:** pending DOs by priority/zone, vehicle availability, consolidated loads.
- **Truck booking & allocation:** own fleet, contracted transporters, customer's own vehicle (ex-factory).
- **Loading slip / picking list** by bundle (FIFO), scanning bundle QR at loading.
- **Weighbridge out**; compare actual vs theoretical/DO qty; tolerance approval.
- **Documents:** Delivery Challan, **Mushak 6.3 (VAT invoice)**, MTC, gate pass — auto-generated after weigh-out.
- **In-transit tracking** (GPS/driver app), estimated delivery, proof of delivery (POD) with photo/signature/OTP.
- **Depot transfers** (factory → regional depot) with Mushak 6.5.
- **Freight management:** freight rate by route/vehicle type, transporter bills, freight vs delivered price recovery, demurrage/detention.
- **Loading bay management** and queue tokens (SMS to drivers).

### KPIs
Dispatch MT/day, truck TAT inside plant, on-time delivery %, freight cost/MT, loading accuracy, pending DO ageing.

---

## Module 16 — Transport & Fleet Management

- Vehicle master (trucks, trailers, prime movers, cranes, forklifts, pay loaders), registration, fitness, tax token, route permit, insurance — expiry alerts.
- Driver master, license expiry, trip allowance.
- Trip sheet: route, load, distance, fuel issued, toll/bridge fees, trip expenses.
- Fuel management: fuel card/pump issue, km/litre analysis, theft detection.
- Tyre management, battery, maintenance schedule, workshop job cards.
- Vehicle-wise P&L (revenue from freight vs cost).
- Accident/incident and fines records.

---

## Module 17 — Finance & Accounts

### 17.1 General Ledger
- Multi-company chart of accounts, journals (JV, payment, receipt, contra), recurring entries, reversal, period closing, inter-company eliminations, consolidation.
- Cost center / profit center / project dimensions.
- Automatic postings from all modules (GRN, issue, production, sales, payroll, depreciation).

### 17.2 Accounts Receivable
- Customer ledger, invoices from dispatch, receipts (cash, cheque, bank deposit, online), PDC management, cheque bounce handling, advances & DO adjustment, credit notes, ageing, interest on overdue, dealer statements (SMS/email/portal), balance confirmation.
- **Bank deposit reconciliation** (dealers deposit in multiple bank branches — match by reference/virtual account).

### 17.3 Accounts Payable
- Vendor invoices, 3-way match, advances, VDS/TDS deduction, payment run, ageing, vendor statements & reconciliation.

### 17.4 Cash & Bank
- Cash book per location, petty cash/imprest, bank book, cheque printing, BEFTN/RTGS file generation, bank reconciliation (statement import), fund transfer.
- **Treasury:** loans (term loan, working capital, OD, CC, LTR, UPAS), interest accruals, repayment schedule, bank covenant tracking, cash flow forecast (LC maturities + payroll + utilities + receivables).

### 17.5 Budgeting
- Annual budget by GL/cost center, production budget (MT), sales budget, capex budget; budget control at PR/PO; variance reporting.

### 17.6 Financial Statements
- Trial balance, P&L, balance sheet, cash flow (direct/indirect), notes, schedules; IFRS-aligned; segment reporting (TMT, billet, sheet).
- Audit support: drill-down from statement to source document.

---

## Module 18 — Product Costing

### Features
- **Cost stages:**
  1. Scrap/raw material landed cost per MT (by grade).
  2. **Liquid steel cost** per heat = metallics + alloys + power + electrodes + refractories + oxygen + labour + overhead − slag/by-product credit.
  3. **Billet cost** per MT = liquid steel cost ÷ casting yield + CCM conversion cost − reject credit.
  4. **Rebar cost** per MT by size = billet cost ÷ rolling yield + RHF gas + mill power + rolls + labour + overhead − end-cut/miss-roll credit (at scrap value).
- **Actual costing** (monthly, per heat/campaign) and **standard costing** with variance analysis (price, usage, yield, efficiency, overhead absorption).
- Overhead allocation bases: MT produced, power kWh, machine hours.
- **Size-wise costing:** smaller sizes have lower mill rate → higher conversion cost.
- Cost of goods sold, inventory valuation of WIP (billets) and FG.
- **Contribution margin** by size/zone/dealer (price realization − variable cost − freight − commission).
- Scenario simulator: impact of scrap price change, power tariff change, exchange rate.

### Reports
Cost sheet per MT (stage-wise), heat-wise cost, cost trend, variance report, profitability by product/zone/customer, break-even analysis.

---

## Module 19 — VAT, Tax & Statutory Compliance (Bangladesh)

> Based on the VAT and Supplementary Duty Act 2012 and Rules 2016; rates and form numbers must be verified with the company's VAT consultant before go-live, as they change via Finance Acts / SROs.

### 19.1 VAT (Mushak) Forms
| Form | Purpose | ERP Source |
|---|---|---|
| Mushak 4.3 | Input-output coefficient (price declaration) per product | Costing/BOM |
| Mushak 6.1 | Purchase register | Procurement / GRN / import |
| Mushak 6.2 | Sales register | Sales/dispatch |
| Mushak 6.2.1 | Combined purchase-sales register (where applicable) | Inventory |
| Mushak 6.3 | Tax invoice (with each delivery) | Dispatch |
| Mushak 6.4 | Contractual production (job work) challan | Job work |
| Mushak 6.5 | Inter-unit transfer challan | Stock transfer |
| Mushak 6.6 | VDS (VAT deducted at source) certificate | AP |
| Mushak 6.7 | Credit note | Sales return |
| Mushak 6.8 | Debit note | Purchase return |
| Mushak 9.1 | Monthly VAT return | VAT module |

- Input VAT tracking (import VAT, AT, local purchase), eligible vs non-eligible credit, adjustment.
- Fixed-rate/specific-duty regimes on certain steel products/raw materials where applicable (configurable rule engine — do not hard-code).
- VAT return preparation and e-filing export format (NBR online system).
- Treasury challan records.

### 19.2 Income Tax
- AIT at import, TDS on vendor payments and salaries (by section), tax deduction certificates, monthly/annual withholding returns, advance tax tracking, deferred tax (accounting).

### 19.3 Other Statutory
- Trade license, factory license, BSTI, DoE environment clearance, fire license, boiler certificates, explosives (gas cylinders), IRC/ERC renewal — expiry calendar.
- WPPF (Workers' Profit Participation Fund), Provident Fund, gratuity compliance.

---

## Module 20 — Human Resources & Payroll

### 20.1 HR Core
- Employee master (personal, NID, family, nominee, education, experience, bank/MFS account), grade/step, department, designation, worker vs staff vs management classification as per Bangladesh Labour Act 2006.
- Recruitment: requisition, job posting, applicant tracking, interview, offer, appointment letter, joining.
- Probation, confirmation, promotion, increment, transfer, disciplinary actions (show-cause, suspension), separation (resignation, termination, retirement), final settlement.
- Contract/casual labour via labour contractors (separate rosters & billing).

### 20.2 Time & Attendance
- Biometric/face-recognition device integration; shift rosters (A/B/C rotating), weekly off, holidays.
- Overtime (double rate as per law), night shift allowance, late/early, absenteeism.
- Leave: casual, sick, earned/annual, maternity (as per law), festival; leave encashment.

### 20.3 Payroll
- Salary structure: basic, house rent, medical, conveyance, food, special allowances; attendance bonus, production incentive (per MT bonus for melt shop/mill crews).
- Deductions: PF, income tax, advances/loans, canteen, absence.
- Festival bonus (Eid-ul-Fitr, Eid-ul-Adha), gratuity, WPPF distribution.
- Payment via bank/MFS (bKash/Nagad) or cash with pay slips; bank advice file.
- Payroll costing to cost centers.

### 20.4 Others
- Performance appraisal (KPIs), training & skill matrix (crane operators, furnace operators, safety), medical, canteen, housing/colony, uniform & PPE issue, employee self-service.

---

## Module 21 — Health, Safety & Environment (HSE)

- Incident/near-miss reporting (mobile), investigation, root cause, CAPA.
- Hazard identification & risk assessment (HIRA); permit-to-work (hot work, height, confined space, electrical isolation/LOTO).
- PPE issue and compliance; safety training records; toolbox talks.
- Safety KPIs: LTIFR, man-hours without LTI.
- Environment: emission monitoring (stack, fume extraction/bag filter), effluent (ETP), noise, EAF dust & slag disposal records; DoE reporting.
- Fire safety equipment inspections, emergency drills.
- Medical centre records, occupational health check-ups.

---

## Module 22 — By-Product & Scrap Sales

- By-products: slag (to road construction/cement), mill scale, EAF dust, refractory waste, used oil, empty drums, scrap electrodes, wooden pallets, waste paper.
- Auction/tender management, bidder registration, bid comparison, sales order, weighbridge out, VAT invoice, collection.
- Stock of by-products by type, generation norms per MT (alerts if abnormal).
- Revenue credit to costing.

---

## Module 23 — CRM, Marketing & After-Sales

- Lead management (projects, developers, contractors, govt tenders) with pipeline stages.
- Project tracking: project name, location, consultant, contractor, estimated rebar requirement, competitor supplying.
- Campaigns: engineer/mason meets, trade fairs, digital campaigns; campaign cost & ROI.
- Complaint management: logged via call center/app; categorization (quality, weight, delivery, behaviour); assignment, SLA, QC investigation, resolution, feedback.
- **Product authentication:** customers scan bundle QR to verify genuineness and view MTC (anti-counterfeit).
- Customer satisfaction surveys, NPS.
- Call center integration (IVR, call logs).

---

## Module 24 — Fixed Assets & Capex Projects

- Asset register: plant & machinery (furnaces, CCM, mill stands, cranes, substations), buildings, land, vehicles, IT; tag/QR; location; custodian.
- Capitalization from CWIP (capital work-in-progress) with project costs, import of machinery (LC) and installation costs.
- Depreciation: straight-line / reducing balance, multiple books (accounting vs tax), component accounting.
- Transfers, revaluation, impairment, disposal/sale, insurance tracking.
- **Capex projects:** budget, approvals, PRs/POs against project, milestones, cost vs budget, commissioning.

---

## Module 25 — Document Management & Approval Workflow

- Attach documents to any record (PI, LC, B/L, test certificates, contracts, KYC).
- Version control, document expiry alerts (licenses, insurance, BG, LC).
- Approval matrix designer: by document type, amount, department, plant; parallel/serial approvals; delegation during leave.
- E-signature / approval stamps on printed documents with QR verification.
- Policy & SOP library (ISO 9001/14001/45001 documents).

---

## Module 26 — Portals & Mobile Apps

| Portal / App | Users | Key Functions |
|---|---|---|
| **Dealer Portal & App** | Dealers | Today's price, place order, upload payment slip, DO status, truck tracking, ledger & statements, MTC download, schemes & points, complaints |
| **Sales Force App** | Sales officers | GPS attendance, visit plan, dealer orders, collection entry, market price survey with photo, target dashboard, offline mode |
| **Vendor Portal** | Suppliers | RFQ response, PO acknowledgement, delivery schedule, invoice upload, payment status, scrap rate board |
| **Employee Self-Service** | All staff | Pay slip, leave, attendance, loan requests, approvals |
| **Management App** | Directors / CXOs | Live dashboards, approvals, alerts |
| **Shop-floor tablets** | Furnace/mill operators | Heat log entry, shift report, downtime entry, breakdown request |
| **Driver App** | Drivers | Trip assignment, POD capture, live location |
| **Public verification page** | Customers/engineers | Scan bundle QR → authenticity + MTC |

---

## Module 27 — MIS, Dashboards & Analytics

### 27.1 Executive Dashboard (real-time)
- Today/MTD/YTD: liquid steel, billet, rebar production (MT); sales MT and BDT; collection; cash/bank position; LC liabilities due in 7/30 days.
- Inventory: scrap stock (days of cover), billet stock, FG stock by size.
- Key ratios: kWh/MT, yields, cost/MT, price realization/MT, contribution/MT.
- Alerts: overdue receivables, out-of-spec heats, major breakdowns, stock-outs of critical items.

### 27.2 Departmental Dashboards
Procurement, Commercial/LC, Melt shop, Rolling mill, QC, Maintenance, Sales (zone heatmap on Bangladesh map), Dispatch, Finance, HR.

### 27.3 Standard MIS Reports
- **Daily Production Report (DPR)** — auto emailed at 8 AM.
- Daily sales & collection report.
- Monthly management accounts pack.
- Board pack (quarterly).

### 27.4 Analytics
- Ad-hoc report builder, pivot, export to Excel/PDF.
- Trend analysis: scrap price vs rebar price spread, margin trends.
- Forecasting: demand by size/zone (seasonality — construction season Nov–May; monsoon slowdown), scrap price trends.

---

## Module 28 — Flat Products: CR, GP, CI & Colour Sheet

> For groups that run a cold rolling, galvanising and colour-coating complex alongside the long-products plant.

### Process Coverage
```
HR Coil (import / LC) → Coil yard → Pickling (HCl) → Cold Rolling Mill (reversing/tandem)
→ Annealing (BAF/continuous) → Skin pass → CR coil ─┬─► CR sales
                                                     ├─► Galvanising line (zinc pot) → GP/GI coil
                                                     │        └─► Colour coating line → PPGI/PPGL coil
                                                     └─► Slitting / cut-to-length
GP/PPGI coil → Corrugation line → CI sheet bundles (by thickness, length in ft, colour) → Dealers
```

### Features
- **Coil-level traceability:** each mother coil and child coil has an ID, linked to the supplier coil no., heat, thickness, width, weight and coating.
- **Line logs:** pickling acid consumption and acid regeneration, CRM pass schedule and reduction %, annealing cycle, zinc consumption (kg/MT), coating mass (e.g., Z80–Z275 g/m²), paint consumption (kg/MT), line speed and downtime.
- **Thickness & gauge management:** sales by mm/gauge, length (ft/m), colour code, sheets per bundle and weight per bundle; theoretical vs actual weight.
- **Quality:** thickness tolerance, coating mass test, adhesion/bend test, gloss and colour (ΔE), salt-spray records, and coil test certificates.
- **Yield & cost:** pickling loss, edge trim, cobble/scrap, zinc dross/ash recovery, cost per MT by product and gauge.
- **Dealer sales** use the same DO, dispatch and Mushak workflow as long products, with CI-specific price lists by gauge, length and colour.

### KPIs
Line yield %, zinc kg/MT, paint kg/MT, acid L/MT, line speed vs rated, coating mass compliance %, energy/MT.

---

## Module 29 — Ship-Breaking Yard Integration

> For groups that own ship-breaking yards (e.g., Sitakunda) supplying re-rollable plate and melting scrap to their own mills.

### Features
- **Vessel acquisition:** cash buyer offers, LDT (Light Displacement Tonnage), price per LDT, LC, required government permissions/NOCs and document checklist.
- **Compliance:** Inventory of Hazardous Materials (IHM), Hong Kong Convention-aligned ship recycling plan, yard certification records, asbestos/oil/hazmat removal logs.
- **Beaching & cutting:** cutting progress by block, worker deployment and permits, gas and oxygen consumption.
- **Segregation & recovery:** re-rollable plate, melting scrap (by grade), machinery, generators, furniture, non-ferrous metals and oil; recovery % vs LDT.
- **Sales & transfers:** sale of recovered items (auction/direct), transfer of scrap and plate to own mill (Mushak 6.5 for transfers between the group's own units), inter-company billing.
- **Vessel P&L:** acquisition cost + duties + yard cost vs recovery value.
- **Worker safety:** induction, PPE, incident log, medical, integrated with HSE.

---

## Module 30 — Cut & Bend and Fabrication Services

> A value-added service that sells processed, ready-to-fix rebar to large projects.

### Features
- **Bar Bending Schedule (BBS):** import from Excel/CAD exports or enter on screen; shape codes (e.g., BS 8666-style shape library with configurable shapes); member/element-wise lists.
- **Cutting optimisation:** nests cutting lengths across 12 m stock bars to minimise offcut; offcut stock is reused automatically.
- **Production orders** for CNC shear and bending machines, with machine-wise output, labels per member (QR tag: project, element, bar mark, shape, size, qty) and a link to the source heat for traceability.
- **Delivery by pour sequence:** schedule deliveries to match the site's concrete pour plan.
- **Pricing:** rebar price per MT plus processing charge (per MT, or by shape complexity), wastage policy and contract rates.
- **Site portal:** the project engineer uploads BBS, approves schedules, tracks deliveries and downloads MTCs.
- **Optional:** mechanical couplers and threading, and welded mesh.

---

## Module 31 — Toll Conversion & Job Work

### Features
- **Inward job work:** customer-owned scrap or billets received for conversion and kept in a separate customer material ledger (not on the company's own stock).
- **Conversion contract:** agreed yield %, conversion charge per MT and quality spec.
- **Production** tagged to the customer's job order; FG delivered against their material balance.
- **Outward job work:** own material sent to third-party mills or processors (e.g., billet re-rolling, galvanising) and tracked until return.
- **Statutory:** Mushak 6.4 (contractual production) challans and VAT on conversion charges.
- **Reconciliation:** input vs output vs process loss per customer, settlement of excess and short quantities.

---

## Module 32 — Tenders, e-GP & Bank Guarantees

### Features
- **Tender tracking:** government (e-GP) and private tenders, pre-bid meetings, submission deadlines with alerts, required documents checklist, BOQ pricing with approval.
- **Bid security / earnest money:** BG or pay order register, return tracking.
- **Award & contract:** Notification of Award, contract value, delivery schedule, price escalation/adjustment clauses, liquidated damages.
- **Performance security & retention:** BG and retention money tracking until release.
- **Bank Guarantee register:** BGs issued by the company (bid, performance, advance payment, customs) and BGs received from dealers/customers as security. Covers bank, amount, margin, commission, expiry, renewal alerts and claims.
- **Win/loss analysis** by customer type, competitor and price gap.

---

## Module 33 — Depot & Counter Sales

### Features
- **Depot network:** regional depots and sales centres with their own stock, cash, staff and P&L.
- **Counter (walk-in) sales:** quick POS screen for retail buyers; sale by bundle, piece or kg; cut-to-length service.
- **Payments:** cash, card, bKash/Nagad/Rocket, bank transfer; daily cash closing and bank deposit tracking.
- **Instant Mushak 6.3** printed at the depot, plus a customer SMS receipt.
- **Stock replenishment:** auto-suggested transfers from the factory based on depot sales velocity.
- **Depot performance:** sales, margin, stock turnover, cash variance.

---

## Module 34 — Export Sales

### Features
- **Export buyers & enquiries:** neighbouring markets (e.g., India's north-east, Nepal, Bhutan via land ports) and overseas.
- **Export PI and LC:** export LC receipt, scrutiny checklist, amendments, back-to-back arrangements where applicable.
- **Bangladesh Bank requirements:** EXP form, export proceeds realisation tracking, overdue realisation alerts.
- **Shipping:** booking, pre-shipment inspection, bill of export, land port/sea port documents, certificate of origin.
- **Document negotiation:** submission to bank, discrepancies, acceptance and realisation.
- **Incentives:** export cash incentive and duty drawback/bond claims tracking.
- **Export-grade MTC** and buyer-specific standards (ASTM/BS/IS).
- **Embedded emissions report per shipment** for buyers who require carbon data (from [Module 37](#module-37--esg-carbon--sustainability)).

---

## Module 35 — Legal, Insurance & Admin Services

### Features
- **Litigation:** case register (land, labour, customs, VAT, recovery suits, cheque dishonour cases), courts, hearing calendar, lawyers, fees and status.
- **Contracts repository:** supply, dealer, lease and service agreements, with renewal alerts.
- **Land & property:** deeds, mutation, khatian, land tax payments, lease agreements.
- **Insurance:** policies (fire/IAR, marine, motor, group life/health, machinery breakdown), premiums, renewals and claims with status and recovery.
- **Company secretarial:** board/AGM meetings, minutes, RJSC filings, shareholding register; BSEC disclosures for listed entities.
- **Admin services:** guest house booking, canteen meal counts and cost, colony/quarter allotment, pool vehicles, IT asset register and help desk tickets.

---

## Module 36 — Internal Audit, Controls & Fraud Prevention

### Continuous Control Monitoring (CCM) Rules — out of the box
| Area | Red-Flag Rule |
|---|---|
| Weighbridge | Repeated identical tare for the same vehicle, unusually long gaps between weighments, manual overrides, weighments outside shift hours |
| Scrap grading | Deduction % outliers by grader or supplier, grade mix drifting toward costlier grades |
| Procurement | Split POs to avoid approval limits, vendor bank account changes, duplicate invoices, purchases above historical price band |
| Sales | Price overrides, credit-limit overrides, DO edits after printing, scheme claims without matching lifting |
| Inventory | Frequent stock adjustments, negative stock, high book-vs-physical variance in yard surveys |
| Finance | Journal entries posted on weekends or after period close, round-sum payments, payments to new vendors within X days of creation |
| HR | Ghost employees (no attendance + salary paid), duplicate bank accounts across employees |

### Features
- Risk & Control Matrix (RCM), audit universe and annual audit plan.
- Audit engagements, working papers, findings, management responses and action tracking.
- Exception dashboards with drill-down to the source transaction.
- Whistle-blower channel (anonymous) with case management.
- Segregation-of-duties conflict checker on role assignment.

---

## Module 37 — ESG, Carbon & Sustainability

### Features
- **Carbon accounting:**
  - **Scope 1:** natural gas, electrode and carbon consumption, lime calcination, diesel.
  - **Scope 2:** grid electricity × configurable grid emission factor.
  - **Output:** tCO₂ per MT of liquid steel, billet and rebar, calculated from actual heat and shift data.
- **Recycled content:** % scrap-based metallics per heat and per product; available on bundle QR and MTC.
- **Export-ready emissions reports** in the format buyers ask for, including reports aligned with EU CBAM-style embedded-emission requirements.
- **Environment:** water intensity, effluent quality (ETP), stack emissions, slag and dust utilisation %, waste manifests.
- **Social:** safety (LTIFR), training hours, wage and overtime compliance, workforce diversity.
- **Governance:** policy registry, board ESG reporting.
- **Sustainable finance reporting** for banks' green banking requirements.
- **ESG dashboard and annual sustainability report data pack.**

---

## Module 38 — IspatOne Intelligence: AI & IoT

> AI features support decisions. A responsible person approves every recommendation before it takes effect.

| Capability | What it does |
|---|---|
| **Ask IspatOne** | Conversational reporting in English and বাংলা. Example: *"What was EAF-1 kWh per tonne last week vs last month?"* or *"কুমিল্লা জোনে কোন ডিলারের বকেয়া ৩০ দিনের বেশি?"* Answers include a chart and a link to the source report. Permissions are respected. |
| **Charge-mix optimiser** | Least-cost scrap/DRI/pig iron mix within chemistry and yield constraints, using live yard stock and landed prices |
| **Demand forecasting** | Size-wise and zone-wise rebar demand using history, seasonality (construction season, monsoon, Ramadan/Eid) and the order pipeline |
| **Scrap & price intelligence** | Tracks landed scrap cost vs rebar price spread; scenario simulation for scrap price, exchange rate and power tariff |
| **Predictive maintenance** | Uses vibration, temperature and current signals from critical drives, fans and pumps to warn of failures before breakdowns |
| **Anomaly detection** | ML scoring on weighments, deductions, consumption and costs feeds Internal Audit (Module 36) |
| **Document AI (OCR)** | Auto-reads PIs, B/Ls, commercial invoices, bank deposit slips and vendor bills into draft transactions for review |
| **Scrap grading assistant** | Suggests grade mix and deductions from truck-bed photos; the grader confirms |
| **Live Plant (IoT)** | Real-time dashboards from PLC/SCADA and meters: furnace power, casting speed, mill rate, OEE, and alarms pushed to mobile |
| **Smart alerts** | Threshold- and trend-based alerts (e.g., kWh/MT rising 3 heats in a row, dealer suddenly stops lifting) |

---

# Part C — Technical, Security & Delivery

## End-to-End Process Flows

### A. Import Scrap Procure-to-Pay
```
Need (PPC plan) → PR → Supplier offers → CS & approval → PI → LCA + insurance
→ LC opening (bank) → Shipment (B/L) → Docs arrive → Acceptance/UPAS
→ Vessel arrival Chattogram → Bill of Entry → Duty payment → C&F release
→ Lighterage/truck → Gate entry → Weighbridge → Radiation check → Grading & deductions
→ GRN (accepted qty) → Yard stock → Landed cost finalization
→ LC maturity payment → GL posting & exchange gain/loss → VAT input credit
```

### B. Local Scrap Purchase
```
Daily rate board → Supplier truck arrives → Gate entry → Weigh-in → Unloading & grading
→ Deductions → Weigh-out (tare) → Accepted weight → GRN → Bill auto-generated
→ VDS/TDS → Payment (same day/weekly) → Mushak 6.6 issued
```

### C. Scrap-to-Rebar Production
```
Daily plan → Charge mix → Bucket charging (issue from yard)
→ Heat log (EAF/IF) → Spectro → LRF alloying → Final chemistry OK
→ CCM casting → Billets tagged by heat → Billet yard / hot charge
→ RHF → Rolling (size campaign) → QT → Cooling bed → Shear → Bundling & tagging
→ Bundle weighing → FG yard (QC hold) → Mechanical tests → QC release
→ Backflush consumption → Production cost posting
```

### D. Dealer Order-to-Cash
```
Price published → Dealer deposits money in bank / places order via app
→ Accounts verifies payment / credit check → DO issued (size-wise qty)
→ Dispatch plans truck → Truck in → Tare weight → Loading (bundle scan, FIFO)
→ Gross weight → Qty reconciliation → Mushak 6.3 + Challan + MTC + Gate pass
→ Truck out (GPS tracking) → POD → AR posted / DO balance updated
→ Commission/scheme accrual → Month-end dealer statement
```

### E. Project/Tender Sale
```
Lead → Site visit → Quotation (special price approval) → Tender submission (bid security)
→ Work order/PO from client → SO with delivery schedule → Performance guarantee
→ Scheduled deliveries (with MTC, third-party testing support) → Bills with VDS deduction by client
→ Collection follow-up → Retention release
```

### F. Breakdown Maintenance
```
Operator raises breakdown (tablet) → Maintenance notified (SMS) → WO created
→ Spare issue → Repair → Production confirms → WO closed with root cause
→ Downtime posted to production delays → MTBF/MTTR updated → Cost to cost center
```

### G. Month-End Close
```
Stock count & yard survey → Production & consumption finalization → Costing run
→ Accruals (power, gas, freight, commission) → Depreciation → Bank reconciliation
→ VAT return (9.1) → Inter-company reconciliation → Financial statements → MIS pack
```

---

## Core Data Model (Key Entities)

```
company ─< plant ─< department ─< cost_center
item ─< item_uom_conversion ; item ─< item_stock (plant, location, batch/heat)
vendor ─< purchase_requisition ─< pr_line
vendor ─< purchase_order ─< po_line ─< grn_line >─ grn
proforma_invoice ─< lc ─< lc_amendment ; lc ─< shipment ─< bill_of_entry ─< duty_line
shipment ─< landed_cost_line
gate_entry ─< weighment (first, second) ─ vehicle, driver
scrap_receipt ─< scrap_grading_line (grade, %, deduction)
stock_ledger (item, location, batch, txn_type, qty_in, qty_out, rate, value, ref_doc)
production_plan ─< production_order
heat ─< heat_charge_line ─< heat_addition_line ─< heat_chemistry_sample ─< heat_delay
heat ─< casting_record ─< billet_lot
rolling_shift ─< rolling_input (billet_lot) ─< bundle (qr, heat_no, size, weight) ─< rolling_delay
qc_test (heat/bundle/sample) ─< qc_test_result ; mtc ─< mtc_heat
equipment ─< pm_schedule ; equipment ─< work_order ─< wo_spare ─< wo_labour
roll ─< roll_usage
energy_meter ─< meter_reading
customer ─< customer_credit ─< price_list_line
sales_order ─< so_line ; delivery_order ─< do_line
dispatch ─< dispatch_bundle ; dispatch ─ vat_invoice (mushak_6_3) ; dispatch ─ challan ─ gate_pass
receipt (customer payment) ─< receipt_allocation
scheme ─< scheme_accrual
gl_account ─< journal ─< journal_line (dimensions: cost_center, plant, project)
bank_account ─< bank_statement_line ─< reconciliation
asset ─< depreciation_line
employee ─< attendance ─< leave ─< payroll_line
vat_return ─< vat_register_line
approval_flow ─< approval_step ─< approval_action
audit_log
```

**Traceability chain (must be fully queryable both directions):**
`Supplier/LC/Scrap receipt → Charge bucket → Heat no. → Billet lot → Rolling shift → Bundle QR → DO → Customer → Complaint`

---

## KPI Dictionary with Formulas

| KPI | Formula | Typical Target (indicative) |
|---|---|---|
| Metallic yield (melt) | Liquid steel MT ÷ Total metallic charge MT × 100 | 85–92% (depends on scrap/DRI mix) |
| Casting yield | Good billet MT ÷ Liquid steel MT × 100 | 96–98% |
| Rolling yield | Good FG MT ÷ Billet charged MT × 100 | 95–97% |
| Overall yield | FG MT ÷ Metallic charge MT × 100 | — |
| Specific power (EAF) | kWh ÷ Liquid steel MT | Plant-specific baseline |
| Specific power (IF) | kWh ÷ Liquid steel MT | Plant-specific baseline |
| Electrode consumption | kg ÷ Liquid steel MT | Plant-specific baseline |
| Gas consumption (RHF) | Nm³ ÷ Billet charged MT | Lower with hot charging |
| Tap-to-tap time | Avg minutes between taps | Plant-specific |
| Mill utilization | Actual rolling hours ÷ Available hours × 100 | >85% |
| Mill rate | FG MT ÷ Rolling hours | Size-dependent |
| Hot charge ratio | Hot-charged billets ÷ Total billets × 100 | Maximize |
| kg/m deviation | (Actual kg/m − Standard kg/m) ÷ Standard × 100 | Within standard tolerance |
| First-pass QC rate | Heats passing first test ÷ Heats tested × 100 | >98% |
| Equipment availability | (Available − Breakdown hours) ÷ Available × 100 | >95% |
| MTBF / MTTR | Operating hours ÷ Failures / Repair hours ÷ Failures | ↑ / ↓ |
| Conversion cost/MT | (Total cost − raw material cost) ÷ FG MT | Trend ↓ |
| Price realization/MT | Net sales revenue (ex-VAT) ÷ MT sold | Trend vs market |
| Contribution/MT | Realization − variable cost − freight − commission | — |
| DSO | AR ÷ Credit sales × days | Policy-based |
| Inventory days (scrap) | Scrap stock MT ÷ Avg daily consumption | Policy-based (LC lead time) |
| Vehicle TAT | Out-gate time − In-gate time | < 2–3 hrs |
| OTIF delivery | Deliveries on time & in full ÷ Total × 100 | >95% |
| LTIFR | Lost-time injuries × 1,000,000 ÷ Man-hours | → 0 |

> Target values are indicative ranges. Plant-specific baselines and targets are set from the client's own historical data during the implementation baseline study.

---

## Roles & Permission Matrix

| Role | Key Access (C=Create, A=Approve, V=View) |
|---|---|
| Chairman / MD / Directors | V all; A high-value POs, LCs, price changes, credit overrides |
| CFO / Finance Head | A payments, journals, budgets; V all finance & costing |
| Accountant (AR/AP/GL) | C journals, receipts, vendor bills; V ledgers |
| Commercial / LC Officer | C PI, LC, shipment, BoE; V bank limits |
| Procurement Manager / Officer | C RFQ, CS, PO; A (within limit) |
| Store Keeper | C GRN, issue, transfer, stock count |
| Scrap Yard In-charge / Grader | C grading, deductions, charge issue |
| Gate Security | C gate entry, gate pass verification |
| Weighbridge Operator | C weighments (auto-captured); no edit |
| PPC Manager | C plans, production orders |
| Melt Shop Shift In-charge | C heat logs, delays |
| Rolling Mill Shift In-charge | C rolling reports, bundles |
| QC Chemist / Lab Engineer | C tests; A QC release/downgrade |
| Maintenance Engineer | C WO, PM; A spare issue |
| Sales Head / Zonal Manager | A special prices, credit limits; V sales of own zone |
| Sales Officer | C orders, visits, collections (own territory only) |
| Sales Admin / DO Desk | C DO after payment verification |
| Dispatch Officer | C dispatch, loading, invoices |
| VAT Officer | C/V VAT registers, returns |
| HR / Payroll Officer | C employee, attendance, payroll |
| HSE Officer | C incidents, permits |
| Auditor (internal/external) | V read-only, audit logs |
| Dealer (portal) | C orders, payment upload; V own ledger/DOs |
| Vendor (portal) | C quotes, invoices; V own POs/payments |

Segregation of duties: the person who creates a PO cannot approve it; weighbridge operator cannot edit posted weights; DO desk cannot verify its own payment entries.

---

## Integrations & Hardware

| System | Method | Data |
|---|---|---|
| Weighbridge indicators | RS-232/TCP middleware → API | Weights, timestamps |
| IP cameras / ANPR | RTSP snapshot / ANPR API | Vehicle images, plate no. |
| Crane scales / bundle scales | TCP/Modbus | Charge & bundle weights |
| Spectrometer (OES) | File drop / LIMS export | Heat chemistry |
| UTM (tensile machine) | File/serial export | YS, UTS, elongation |
| PLC / SCADA (furnace, CCM, mill) | OPC-UA / Modbus | Power, temps, speeds, counts |
| Energy meters | Modbus TCP | kWh, kVA, PF |
| Gas flow meters | Modbus / manual | Nm³ |
| Biometric devices | Vendor SDK/API | Punches |
| QR/barcode printers & scanners | ZPL printing, mobile scanning | Bundle tags, labels |
| SMS gateway (local aggregators) | HTTP API | Price alerts, DO/dispatch SMS, OTP |
| Email | SMTP | Reports, statements |
| Banks | Statement import (MT940/CSV), BEFTN/RTGS files, host-to-host API where offered | Reconciliation, payments |
| MFS (bKash/Nagad) | Merchant/disbursement APIs | Dealer payments, wage disbursement |
| NBR VAT online system | Export format / API when available | VAT returns |
| GPS trackers | Vendor API | Vehicle location |
| Maps | Google/OSM | Dealer locations, routes |
| Accounting export (if needed) | CSV/API | For auditors/legacy |

---

## Security, Performance & Reliability

### Security
- **Identity & access:** RBAC with menu, action, field and data-scope permissions (by company, plant, zone and territory). Includes SSO (SAML/OIDC), OTP-based 2FA for critical roles and approvals, session timeouts and IP/device restrictions.
- **Data protection:** TLS 1.2+ for data in transit, AES-256 encryption for sensitive data at rest, and masking of bank accounts, NID and salary data by role.
- **Integrity:**
  - Posted transactions are never deleted, only reversed.
  - Periods are locked after close.
  - Weighbridge, QC and heat data are tamper-evident with hash-chained audit logs.
- **Audit:** a full audit trail of old and new values, user, time, IP and device, with a read-only auditor role.
- **Application security:** OWASP Top-10 controls, regular vulnerability scans, penetration testing before go-live, and secure SDLC with code review.
- **Controls framework:** designed to align with ISO/IEC 27001 controls and the Bangladesh Digital Security / data protection requirements that apply to the client.
- **Backups:** automated daily full and frequent incremental backups, encrypted, with off-site/cloud copies and periodic restore drills.

### Performance & Scale (design targets)
| Area | Target |
|---|---|
| Weighbridge / gate / dispatch screens | < 2 s response |
| Standard reports (month range) | < 10 s |
| Concurrent users | 500+ |
| Truck movements | 1,000+ per day per plant |
| Executive dashboard refresh | ≤ 1 min (live plant tiles: near real-time) |

### Reliability
- **Offline-first edge:** gate, weighbridge, loading and shop-floor apps run on a plant edge server and keep working during internet or WAN outages, then sync automatically.
- **High availability:** clustered application servers, database replication, and UPS/generator-backed plant infrastructure (client-provided).
- **Disaster recovery targets:** RPO ≤ 15 minutes, RTO ≤ 4 hours (adjustable by deployment tier).
- **Monitoring:** 24×7 uptime, performance and error monitoring with alerting.

### Usability & Localisation
- Full English / বাংলা interface, Bangla numerals optional, lakh/crore formatting, dd-mm-yyyy.
- Printing: thermal and A4 formats for weighbridge slips, challans, Mushak 6.3, gate passes, MTCs and bundle tags.
- Data retention configured to the statutory record-keeping periods.

---

## Technology Platform

| Layer | Technology |
|---|---|
| Backend | PHP 8.3 / Laravel (modular monolith, REST + webhook APIs), Redis queues and cache |
| Frontend | Vue 3 / TypeScript SPA, Tailwind CSS design system, high-performance data grids |
| Database | PostgreSQL (primary + replica); TimescaleDB extension for plant time-series data |
| Analytics | Embedded BI (Apache Superset/Metabase) on a reporting replica; self-service report builder |
| Mobile | Flutter apps (Android & iOS) with offline storage and sync |
| Edge / hardware | Plant edge gateway service for weighbridges, scales, cameras, spectrometer, UTM, Modbus/OPC-UA |
| AI services | Python microservices for forecasting, optimisation, anomaly detection and OCR; LLM-based conversational reporting restricted to the user's permissions |
| Real-time | WebSockets for live dashboards and notifications |
| Integration | REST APIs, webhooks, file-based (CSV/MT940/BEFTN) and message-queue adapters |
| DevOps | Docker containers, CI/CD pipelines, infrastructure as code, blue-green deployments |

**Architecture principles:** API-first, modular (license and roll out module by module), multi-company/multi-plant from day one, configuration over customisation (rule engines for tax, pricing, approvals and schemes), and open standards with no lock-in on the client's data.

---

## UX & Design System

### Principles
1. **Role-based home pages.** Each user lands on what they act on: the gate officer sees the vehicle queue, the CFO sees cash and LC maturities, the sales officer sees today's visits and targets.
2. **Speed for high-volume desks.** Keyboard-first data entry, smart defaults, barcode/QR scan everywhere and a `Ctrl + K` command palette.
3. **Shop-floor ready.** Kiosk/tablet mode with large touch targets, high contrast, glove-friendly controls and a dark theme for control rooms.
4. **Explainable numbers.** Every KPI tile drills down to the transactions behind it.
5. **Bilingual by design.** Layouts are tested in both English and Bangla.

### Visual Language (default theme, client-brandable)
| Token | Value | Use |
|---|---|---|
| Primary — Steel Navy | `#0F2A44` | Navigation, headers |
| Accent — Molten Orange | `#F26B1D` | Primary actions, highlights |
| Success | `#1E9E5A` | Passed, released, on-target |
| Warning | `#E8A317` | Pending, near limit |
| Danger | `#D64545` | Failed, overdue, blocked |
| Neutral surface | `#F5F7FA` / dark `#121821` | Backgrounds |
| Typeface | Inter (Latin) + Hind Siliguri / Noto Sans Bengali (Bangla) | All UI |

- Status chips, timeline views for document lifecycles (PI → LC → shipment → GRN), Kanban for dispatch queues and maps for dealer and truck locations.
- Accessibility: built to WCAG 2.1 AA contrast and keyboard navigation guidelines.
- Client logo, colours and document templates are applied in configuration, not code.

---

## Screen Catalogue

| Area | Key Screens |
|---|---|
| Home | Executive cockpit, role-based home, notifications & approvals inbox, Ask IspatOne |
| Gate & Weighbridge | Vehicle queue board, gate entry (ANPR), weighment console (live weight + camera), gate pass verification, TAT tracker |
| Scrap Yard | Grading & deduction (photo capture), yard bay map, processing orders, charge bucket issue |
| Procurement | PR, RFQ, comparative statement, PO workbench, reverse auction room, vendor 360° |
| Commercial | PI register, LC workbench, shipment pipeline (Kanban), bill of entry & duties, landed cost sheet, LC maturity calendar |
| Inventory | Stock explorer (by heat/bundle/coil), MIR/issue, transfers, cycle count (mobile), FG yard map |
| Planning | MPS, rolling campaign Gantt, charge-mix optimiser, material availability |
| Melt Shop | Live heat board, heat log (tablet), LRF additions, chemistry viewer, delay entry |
| CCM | Sequence board, strand log, billet tagging, billet yard |
| Rolling Mill | Shift report, live mill rate, bundle tagging & print, cobble/delay entry |
| Flat Products | Coil genealogy, line logs, coating/thickness QC |
| Quality | Sample queue, spectro/UTM results, release console, MTC generator, SPC charts, NCR/CAPA |
| Maintenance | Equipment tree, PM calendar, breakdown board, work order (mobile), roll shop |
| Energy | Live load profile, kWh/MT trend, PF monitor, utility bill reconciliation |
| Sales | Price publisher, dealer 360°, order & DO desk, payment verification, credit control, scheme manager, targets |
| Dispatch | Pending DO board, truck allocation, loading (bundle scan), document print station, live truck map |
| Finance | GL journals, AR/AP workbench, bank reconciliation, treasury calendar, financial statements |
| Costing | Stage-wise cost sheet, heat cost, variance analysis, profitability explorer |
| VAT & Tax | Mushak registers, 9.1 return builder, VDS/TDS certificates |
| HR & Payroll | Employee 360°, roster, attendance, payroll run, payslips, final settlement |
| HSE & ESG | Incident reporting, permit-to-work, carbon dashboard |
| Audit | Exception dashboard, audit engagements, whistle-blower cases |
| Portals | Dealer app, sales app, vendor portal, ESS, driver app, public QR verification |

---

## Reports Catalogue

| Area | Standard Reports (selection) |
|---|---|
| Management | Daily Production Report (auto-email 8 AM), Daily Sales & Collection, Flash P&L, Monthly MIS pack, Board pack, KPI scorecard |
| Procurement | PR/PO status, CS register, purchase register, price trend, vendor performance, lead-time analysis, budget vs actual |
| Commercial | Open LC position, LC maturity schedule, landed cost per MT, duty register, shipment pipeline, demurrage, B/L vs received variance |
| Gate & Yard | Weighbridge register, vehicle TAT, manual override log, scrap receipt by grade/supplier, deduction analysis, yard stock |
| Inventory | Stock ledger, stock summary, FG by size/grade/location, ageing, slow/non-moving, ABC/VED, consumption by cost centre |
| Production | Heat register, melt shop daily, casting report, rolling shift report, yield analysis, delay Pareto, plan vs actual |
| Quality | Heat chemistry, mechanical test register, pass/fail and downgrade, MTC register, SPC, NCR/CAPA, complaint analysis |
| Maintenance | PM compliance, breakdown analysis, MTBF/MTTR, maintenance cost/MT, roll consumption, spare usage |
| Energy | kWh/MT by area, gas Nm³/MT, PF trend, peak demand, energy cost/MT |
| Sales | Sales by size/zone/dealer, DO pending lifting, target vs achievement, price realisation, dealer ledger, outstanding ageing, collection efficiency, scheme accrual, dormant dealers |
| Dispatch & Fleet | Dispatch register, OTIF, freight cost/MT, trip sheets, fuel efficiency, vehicle P&L |
| Finance | Trial balance, P&L, balance sheet, cash flow, AR/AP ageing, bank reconciliation, cash forecast, cost-centre P&L |
| Costing | Cost sheet per MT (stage-wise), heat cost, variance, profitability by product/zone/customer, break-even |
| VAT & Tax | Mushak 6.1, 6.2, 6.2.1, 9.1 working, VDS/TDS registers and certificates |
| HR | Headcount, attendance, overtime, payroll register, bank advice, PF/gratuity/WPPF, leave balance |
| HSE & ESG | Incident statistics, LTIFR, permit log, CO₂/MT, recycled content, water and waste |

All reports export to Excel/PDF, can be scheduled for email delivery, and drill down to source documents.

---

## Deployment Options

| Option | Description | Best for |
|---|---|---|
| **On-premise** | All components in the client's data centre at HO/plant | Clients with strict data residency policies and in-house IT |
| **Private cloud** | Dedicated cloud environment (local Tier-3 data centre or international cloud region as preferred) | Fast rollout, lower IT overhead |
| **Hybrid (recommended)** | Plant edge server for gate, weighbridge and shop floor (offline-capable) plus a central cloud/HO server for everything else | Multi-plant groups with unreliable connectivity |

Environments: Production, UAT/Training and DR (optional: Development for client-specific extensions).

---

## Implementation Methodology

### Phases
| Phase | Activities | Key Deliverables |
|---|---|---|
| **1. Discover** | Process walkthroughs at HO, plant, yard, depots; baseline KPI measurement; hardware survey | As-is process maps, baseline KPI report, hardware readiness checklist |
| **2. Design** | Fit-gap workshops, to-be processes, approval matrices, chart of accounts, numbering, report formats | Solution design document, configuration workbook |
| **3. Configure & Extend** | System configuration, client-specific extensions, integrations, print formats | Configured system in UAT |
| **4. Migrate** | Master data cleansing, opening balances, trial loads | Validated migration sign-off |
| **5. Test** | Integration testing, user acceptance testing with real scenarios, performance testing | UAT sign-off |
| **6. Train** | Role-based training, train-the-trainer, Bangla manuals and videos | Trained key users and end users |
| **7. Go-Live** | Cutover, parallel run where required, on-site support at plant and HO | Go-live sign-off |
| **8. Hypercare** | 4–8 weeks of intensive support and stabilisation, KPI tracking vs baseline | Stabilisation report, benefits tracking |

### Rollout Waves (indicative)
| Wave | Scope | Indicative Duration |
|---|---|---|
| Wave 1 — Control the Flow | Core, masters, gate & weighbridge, scrap yard, procurement, inventory, sales/DO, dispatch, Mushak 6.3, AR/AP, executive dashboard | 12–16 weeks |
| Wave 2 — Control the Cost | Melt shop, CCM, rolling mill, QC/MTC, costing, full finance, VAT returns, LC & landed cost | 10–14 weeks |
| Wave 3 — Optimise | PPC, maintenance, energy, HR & payroll, portals & apps, CRM | 10–12 weeks |
| Wave 4 — Differentiate | AI & IoT, ESG, internal audit analytics, flat products / ship-breaking / cut & bend as applicable | 8–12 weeks |

Durations depend on plant count, data readiness and the level of customisation. They are confirmed after the Discover phase.

### Governance
- **Steering committee:** monthly; client sponsor (MD/Director) plus vendor leadership.
- **Project management:** weekly status, RAID log (risks, assumptions, issues, dependencies), change control.
- **RACI:** the client provides process owners, key users, data and site hardware. The vendor provides solution, configuration, integration, training and support.

---

## Data Migration

| Data Set | Source (typical) | Approach |
|---|---|---|
| Masters (items, vendors, customers, employees, assets, COA) | Excel, Tally/legacy systems | Templates, cleansing, de-duplication, client validation |
| Opening stock (scrap by grade, stores, billets by heat, FG by bundle/size) | Physical count + yard survey | Count on cutover date; bundle re-tagging if required |
| AR/AP open items, advances, security deposits | Ledgers | Invoice-level import with ageing |
| GL trial balance | Accounting system | Period-end TB import with mapping |
| Open POs, LCs, DOs, sales orders | Registers | Import of open quantities and values |
| Fixed assets | Asset register | Cost, accumulated depreciation, remaining life |
| HR (employees, leave balances, loans, PF) | HR/payroll files | Import with payroll parallel run |

A cutover checklist, reconciliation reports and a sign-off for each data set are part of the standard deliverables.

---

## Training, Support & SLA

### Training
- Role-based curriculum (gate, yard, melt shop, mill, QC, sales, accounts, management).
- Train-the-trainer programme for client key users.
- Bangla and English user manuals, short video tutorials and in-app guided tours.
- Sandbox environment for practice.

### Support Model
| Level | Handled by | Scope |
|---|---|---|
| L1 | Client key users / help desk | How-to questions, password resets |
| L2 | Vendor functional support | Configuration, data issues, report requests |
| L3 | Vendor product engineering | Defects, integrations, performance |

### Service Levels (standard plan — adjustable by contract)
| Priority | Definition | Response | Target Resolution / Workaround |
|---|---|---|---|
| P1 — Critical | Gate/weighbridge/dispatch or the whole system down | 30 min (24×7) | 4 hours |
| P2 — High | A major function is blocked with no workaround | 2 hours | 1 business day |
| P3 — Medium | Function impaired, workaround available | 1 business day | 5 business days |
| P4 — Low | Questions, cosmetic issues, enhancement requests | 2 business days | Planned release |

Updates: regular product releases with release notes, a separate UAT window before production upgrades, and statutory updates (VAT/tax rule changes) delivered as configuration updates.

---

## Guided Demo Script

**Demo company:** *Meghna Demo Steel Mills Ltd.* (a fictional company with sample data). It has one EAF plus LRF, one CCM, one TMT mill, 120 dealers across 8 divisions and 6 months of transaction history.

**Duration:** 40–45 minutes, plus Q&A.

| # | Scene | Persona | What the client sees | Moment to highlight |
|---|---|---|---|---|
| 1 | Morning cockpit | MD (mobile) | Yesterday's production, sales, cash, LC maturities, alerts | "Your whole company on one screen before 9 AM" |
| 2 | Import pipeline | Commercial manager | LC → vessel → port → plant Kanban; landed cost per MT | Real landed cost before the scrap is even melted |
| 3 | Scrap truck arrives | Gate officer & grader | ANPR entry, live weighment with camera, grading with photos, 3% deduction, auto GRN and bill | No manual weight entry is possible |
| 4 | Heat in progress | Melt shop in-charge (tablet) | Heat log, live kWh, spectro chemistry arriving, LRF additions | kWh/MT and yield for this heat, live |
| 5 | Casting & rolling | Mill in-charge | Billets by heat, rolling shift, bundle QR printing | Each bundle is born with an identity |
| 6 | Quality release | QC engineer | UTM results, auto pass, MTC generated | One click from test to certificate |
| 7 | Dealer orders | Dealer (app) | Sees today's price, uploads deposit slip (OCR reads it), DO issued | From payment to DO in minutes |
| 8 | Dispatch | Dispatch officer | Truck loaded by scanning bundles; Mushak 6.3, challan, MTC and gate pass printed | Wrong size or excess load is blocked automatically |
| 9 | Customer verification | Site engineer (phone) | Scans bundle QR: authentic, heat, test results, CO₂/MT | Anti-counterfeit and trust |
| 10 | Cost & profitability | CFO | Stage-wise cost/MT, contribution by zone and dealer | Know which size and zone actually make money |
| 11 | Fraud radar | Internal audit | Weighbridge and deduction anomalies with drill-down | Leakage you can see |
| 12 | Ask IspatOne | Director | Asks a question in Bangla and gets a chart instantly | Insight without waiting for reports |

**Demo preparation checklist:**
- Load the demo dataset.
- Prepare a printed bundle tag with a live QR.
- Pair a tablet in kiosk mode.
- Connect a weighbridge simulator.
- Install the dealer app on a phone.
- Set up a projector at 1080p.
- Prepare a backup recorded video of each scene.

---

## Product Roadmap

| Horizon | Planned Capabilities |
|---|---|
| Near term | Deeper SCADA connectors for common furnace/mill control systems, WhatsApp Business ordering for dealers, enhanced Bangla voice queries |
| Mid term | Digital twin of the melt shop for scenario planning, automated scrap grading from fixed yard cameras, dealer credit-risk scoring with bank data |
| Long term | Supply-chain collaboration network (scrap suppliers, transporters, dealers), carbon-credit and green-steel certification workflows |

Roadmap items are indicative and prioritised together with the user community.

---

## Appendix: Reference Lists

### A. Standard Rebar Nominal Weights (kg/m ≈ d²/162)
| Size (mm) | kg/m | kg per 12 m bar |
|---|---|---|
| 8 | 0.395 | 4.74 |
| 10 | 0.617 | 7.40 |
| 12 | 0.888 | 10.66 |
| 16 | 1.580 | 18.96 |
| 20 | 2.470 | 29.64 |
| 22 | 2.980 | 35.76 |
| 25 | 3.850 | 46.20 |
| 28 | 4.830 | 57.96 |
| 32 | 6.310 | 75.72 |
| 40 | 9.860 | 118.32 |

### B. Sample Delay / Downtime Codes
`E` Electrical · `M` Mechanical · `P` Process · `PW` Grid power failure / load shedding · `RM` Raw material shortage · `RC` Roll change · `SC` Size change · `CB` Cobble · `BO` Breakout · `QC` Quality hold · `PL` Planned shutdown · `MN` Manpower · `UT` Utility (water/air/gas)

### C. Document Numbering Examples
| Document | Format |
|---|---|
| Purchase Order | `PO/{PLANT}/{FY}/{#####}` |
| GRN / MRR | `MRR/{PLANT}/{FY}/{#####}` |
| LC | Bank LC no. + internal `LC/{FY}/{###}` |
| Heat | `{FURNACE}-{YY}-{#####}` |
| Bundle | `{MILL}{YYMMDD}{SHIFT}{####}` |
| Delivery Order | `DO/{ZONE}/{FY}/{######}` |
| VAT Invoice | `M63/{PLANT}/{FY}/{######}` |
| Gate Pass | `GP/{PLANT}/{YYMMDD}/{####}` |

### D. Glossary
- **BIN / TIN:** Business Identification Number (VAT) / Taxpayer Identification Number
- **CCM:** Continuous Casting Machine
- **C&F:** Clearing & Forwarding agent
- **DO:** Delivery Order
- **DRI / HBI:** Direct Reduced Iron / Hot Briquetted Iron
- **EAF / IF / LRF:** Electric Arc Furnace / Induction Furnace / Ladle Refining Furnace
- **HMS:** Heavy Melting Scrap
- **IRC:** Import Registration Certificate
- **LCA:** Letter of Credit Authorization
- **MTC:** Mill Test Certificate
- **QT / TMT:** Quenching & Tempering / Thermo-Mechanically Treated
- **RHF:** Reheating Furnace
- **UPAS:** Usance Payable At Sight (LC)
- **VDS / TDS / AIT / AT:** VAT Deducted at Source / Tax Deducted at Source / Advance Income Tax / Advance Tax
- **WPPF:** Workers' Profit Participation Fund

---

## Assumptions & Next Steps

### Assumptions
- Statutory rules (VAT/SD rates, Mushak formats, AT/AIT/TDS rates, labour law provisions) are kept in configurable rule tables. They are validated with [Client Name]'s VAT and tax consultants during the Design phase and updated as Finance Acts and SROs change.
- Plant hardware (weighbridge indicators, cameras, scales, spectrometer, UTM, meters, network and edge server) is provided or upgraded by the client to the specifications in the hardware readiness checklist.
- Client process owners and key users are available for workshops, testing and training as planned.

### Proposed Next Steps
1. **Discovery workshop (1–2 days)** at the plant and head office to confirm scope and priorities.
2. **Baseline study** of key KPIs: weight variance, yield, kWh/MT, truck TAT, DSO.
3. **Tailored live demo** using [Client Name]'s own product list, sizes, zones and sample transactions.
4. **Proposal** with scope, rollout waves, timeline and commercials.

---

<div align="center">

**IspatOne ERP** — Scrap to Rebar. Port to Project. One Platform.

[Your Company Name] · [Address] · [Phone] · [Email] · [Website]

</div>
