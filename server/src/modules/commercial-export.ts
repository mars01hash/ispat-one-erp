// Module 34 — Export Sales. Export buyers, export PI → export LC (with scrutiny checklist) → shipment with EXP form
// and bill of export → document negotiation (submission, discrepancies, acceptance) → realisation within the
// Bangladesh Bank deadline (overdue alerts) → export cash incentive claim. Shipments and realisation post to the GL.
import { addDemoUser, type ModuleDef } from '../modules.ts';
import { defineRegister, regCreate } from '../registers.ts';
import { all, one, insert, update, tx, audit, nextNo, nowIso, today, setClock, AppError, type Row } from '../db.ts';
import { allow } from '../auth.ts';
import { postJournal } from '../gl.ts';
import { setting, avgRate } from '../services.ts';
import { r2, who, pid, numIn, str, isoDate, oneOf, addDays, daysBetween, must, json, type CUser } from './commercial-common.ts';

export const PORTS = ['Chattogram sea port', 'Mongla sea port', 'Benapole land port', 'Burimari land port', 'Tamabil land port', 'Akhaura land port', 'Sonamasjid land port'] as const;
export const SCRUTINY = ['Beneficiary name & address as per our records', 'Amount and quantity match the PI (± tolerance)', 'Expiry allows at least 15 days for presentation after last shipment',
  'Port of loading / land port is correct', 'Required documents are obtainable (CoO, MTC, inspection certificate)', 'No unworkable or restrictive clauses', 'Confirming / advising bank acceptable'];
export const EXPORT_DOCS = ['Commercial invoice', 'Packing list', 'Bill of lading / truck receipt', 'Certificate of origin', 'Mill test certificate', 'Bill of export', 'EXP form copy'];
/** Bangladesh Bank: export proceeds must be repatriated within 120 days of shipment. */
export const REALISATION_DAYS = 120;

/** Realisation due date = earlier of (acceptance + tenor, if accepted) and the BB deadline (shipment + 120 days). */
export function realisationDue(shipDate: string, tenor: number, acceptedOn?: string | null) {
  const bb = addDays(shipDate, REALISATION_DAYS);
  const bill = acceptedOn ? addDays(acceptedOn, tenor) : addDays(shipDate, tenor + 21);
  return bill < bb ? bill : bb;
}
export function realisationStatus(s: Row, asOf = today()) {
  if (s.realised_on) return 'realised';
  const days = daysBetween(asOf, s.due_date);
  if (days < 0) return 'overdue';
  if (days <= 15) return 'due_soon';
  return 'open';
}

const orderRow = (id: number) => must(one(`SELECT o.*, b.name buyer, b.country FROM export_orders o JOIN reg_export_buyers b ON b.id = o.buyer_id WHERE o.id = ?`, id), 'Export order');
const shipRow = (id: number) => must(one('SELECT * FROM export_shipments WHERE id = ?', id), 'Export shipment');

export function createOrder(d: Row, user: CUser) {
  const buyer = must(one('SELECT * FROM reg_export_buyers WHERE id = ?', d.buyer_id), 'Buyer');
  if (buyer.status === 'blocked') throw new AppError(`${buyer.name} is blocked`);
  const row = {
    no: nextNo('EPI'), buyer_id: buyer.id, pi_date: isoDate(d.pi_date ?? today(), 'PI date'), product: str(d.product, 'Product'), standard: str(d.standard ?? 'BDS ISO 6935-2 B500DWR', 'Standard'),
    qty_mt: numIn(d.qty_mt, 'Quantity (MT)', { gt: 0 }), price_usd: numIn(d.price_usd, 'Price (USD/MT)', { gt: 0 }), incoterm: oneOf(d.incoterm ?? 'FOB', 'Incoterm', ['FOB', 'CFR', 'CIF', 'FCA', 'DAP'] as const),
    port: oneOf(d.port ?? PORTS[0], 'Port', PORTS), tenor_days: numIn(d.tenor_days ?? 0, 'Payment tenor (days)', { min: 0, max: 180 }), tolerance_pct: numIn(d.tolerance_pct ?? 5, 'Tolerance %', { min: 0, max: 10 }),
    status: 'pi_issued', created_by: user.username, created_at: nowIso(),
  };
  const id = insert('export_orders', row);
  audit(user.username, 'export_orders', id, 'created', undefined, row);
  return orderRow(id);
}

export function receiveLC(id: number, d: Row, user: CUser) {
  const o = orderRow(id);
  if (o.status !== 'pi_issued') throw new AppError('Export LC already recorded for this PI');
  const scrutiny = json(d.scrutiny, {});
  const failed = SCRUTINY.filter((k) => !scrutiny[k]);
  if (failed.length) throw new AppError(`LC scrutiny not passed — seek amendment for: ${failed.join('; ')}`);
  const amount = numIn(d.lc_amount_usd, 'LC amount (USD)', { gt: 0 });
  const pi = o.qty_mt * o.price_usd;
  if (amount < pi * (1 - o.tolerance_pct / 100) - 0.01) throw new AppError(`LC amount is below the PI value less ${o.tolerance_pct}% tolerance (USD ${r2(pi * (1 - o.tolerance_pct / 100))})`);
  const lastShip = isoDate(d.last_ship_date, 'Last shipment date'), expiry = isoDate(d.lc_expiry, 'LC expiry');
  if (daysBetween(lastShip, expiry) < 15) throw new AppError('LC expiry must allow at least 15 days for document presentation after the last shipment date');
  const patch = { lc_no: str(d.lc_no, 'Export LC no'), lc_bank: str(d.lc_bank, 'Issuing bank'), lc_date: isoDate(d.lc_date ?? today(), 'LC date'), lc_expiry: expiry, last_ship_date: lastShip,
    lc_amount_usd: amount, tenor_days: d.tenor_days != null && d.tenor_days !== '' ? numIn(d.tenor_days, 'Tenor', { min: 0, max: 180 }) : o.tenor_days, scrutiny: JSON.stringify(scrutiny), status: 'lc_received' };
  update('export_orders', o.id, patch);
  audit(user.username, 'export_orders', o.id, 'lc_received', undefined, patch);
  return orderRow(o.id);
}

export function shipExport(orderId: number, d: Row, user: CUser) {
  return tx(() => {
    const o = orderRow(orderId);
    if (!['lc_received', 'partly_shipped'].includes(o.status)) throw new AppError('Ship only against a scrutinised export LC');
    const qty = numIn(d.qty_mt, 'Quantity (MT)', { gt: 0 });
    const shipDate = isoDate(d.ship_date ?? today(), 'Shipment date');
    if (shipDate > o.last_ship_date) throw new AppError(`Shipment date is after the LC's last shipment date (${o.last_ship_date})`);
    const shipped = one('SELECT COALESCE(SUM(qty_mt),0) q, COALESCE(SUM(invoice_usd),0) u FROM export_shipments WHERE order_id = ?', o.id)!;
    if (shipped.q + qty > o.qty_mt * (1 + o.tolerance_pct / 100) + 0.001) throw new AppError(`Exceeds order quantity + ${o.tolerance_pct}% (${r2(o.qty_mt * (1 + o.tolerance_pct / 100) - shipped.q)} MT left)`);
    const inv = numIn(d.invoice_usd ?? qty * o.price_usd, 'Invoice value (USD)', { gt: 0 });
    if (shipped.u + inv > o.lc_amount_usd + 0.01) throw new AppError('Cumulative invoices exceed the export LC amount');
    const exp = str(d.exp_no, 'EXP form number (Bangladesh Bank)')!;
    if (one('SELECT id FROM export_shipments WHERE exp_no = ?', exp)) throw new AppError('This EXP number is already used');
    const fx = numIn(d.fx, 'Exchange rate (BDT/USD)', { min: 80, max: 200 });
    const row = {
      no: nextNo('EXS'), order_id: o.id, exp_no: exp, exp_date: isoDate(d.exp_date ?? shipDate, 'EXP date'), bill_of_export: str(d.bill_of_export, 'Bill of export no'), ship_date: shipDate,
      mode: o.port.includes('land') ? 'Land' : 'Sea', carrier: str(d.carrier, o.port.includes('land') ? 'Truck / carrier' : 'Vessel', false), qty_mt: qty, invoice_usd: r2(inv), fx,
      docs: JSON.stringify(json(d.docs, {})), due_date: realisationDue(shipDate, o.tenor_days), status: 'shipped', created_by: user.username, created_at: nowIso(),
    };
    const id = insert('export_shipments', row);
    const bdt = r2(inv * fx);
    // Cost of goods sold at the weighted-average finished-goods cost of that size (falls back to the standard rebar cost).
    const size = Number(/(\d+)\s*mm/.exec(o.product ?? '')?.[1] ?? 0);
    const unitCost = avgRate('fg', `TMT-B500DWR-${size}`, setting('export_std_cost_per_mt', 85000));
    const cogs = r2(qty * unitCost);
    postJournal({ date: shipDate, ref_type: 'EXP-SHIP', ref_no: row.no, user: user.username, narration: `Export ${row.no} to ${o.buyer} (${o.country}) — EXP ${exp}`,
      lines: [
        { account: '1200', debit: bdt, party_type: 'export_buyer', party_id: o.buyer_id, memo: `USD ${inv} @ ${fx}` }, { account: '4100', credit: bdt, memo: 'Export sales (zero-rated)' },
        { account: '5100', debit: cogs, memo: `COGS ${qty} MT @ ${Math.round(unitCost)}` }, { account: '1320', credit: cogs, memo: 'Finished goods exported' },
      ] });
    const total = shipped.q + qty;
    update('export_orders', o.id, { status: total >= o.qty_mt * (1 - o.tolerance_pct / 100) ? 'shipped' : 'partly_shipped' });
    audit(user.username, 'export_shipments', id, 'created', undefined, row);
    return shipRow(id);
  });
}

export function negotiate(id: number, step: 'submit' | 'accept', d: Row, user: CUser) {
  const s = shipRow(id);
  const o = orderRow(s.order_id);
  if (step === 'submit') {
    if (s.status !== 'shipped') throw new AppError('Documents already submitted');
    const docs = json(d.docs, json(s.docs));
    const missing = EXPORT_DOCS.filter((k) => !docs[k]);
    if (missing.length) throw new AppError(`Document set incomplete: ${missing.join(', ')}`);
    const on = isoDate(d.submitted_on ?? today(), 'Submission date');
    if (on > o.lc_expiry) throw new AppError('Documents presented after LC expiry — obtain buyer’s acceptance of the discrepancy first');
    const patch = { docs: JSON.stringify(docs), submitted_on: on, discrepancies: str(d.discrepancies, 'Discrepancies', false), status: 'docs_submitted' };
    update('export_shipments', s.id, patch);
    audit(user.username, 'export_shipments', s.id, 'docs_submitted', undefined, patch);
  } else {
    if (s.status !== 'docs_submitted') throw new AppError('Submit the documents to the bank first');
    const on = isoDate(d.accepted_on ?? today(), 'Acceptance date');
    const patch = { accepted_on: on, due_date: realisationDue(s.ship_date, o.tenor_days, on), status: 'accepted' };
    update('export_shipments', s.id, patch);
    audit(user.username, 'export_shipments', s.id, 'accepted', undefined, patch);
  }
  return shipRow(s.id);
}

/** Realise export proceeds: bank charges to finance cost, short realisation written off, FX difference to 4400/5900. */
export function realise(id: number, d: Row, user: CUser) {
  return tx(() => {
    const s = shipRow(id);
    if (!['docs_submitted', 'accepted'].includes(s.status)) throw new AppError('Proceeds are realised against submitted/accepted documents');
    const usd = numIn(d.realised_usd, 'Realised amount (USD)', { gt: 0, max: s.invoice_usd + 0.01 });
    const charges = numIn(d.bank_charges_usd ?? 0, 'Foreign bank charges (USD)', { min: 0, max: usd });
    const rfx = numIn(d.realised_fx, 'Realisation rate (BDT/USD)', { min: 80, max: 200 });
    const on = isoDate(d.realised_on ?? today(), 'Realisation date');
    const booked = r2(s.invoice_usd * s.fx);
    const net = r2((usd - charges) * rfx), chg = r2(charges * rfx), shortfall = r2((s.invoice_usd - usd) * s.fx);
    const exch = r2(usd * rfx - usd * s.fx); // positive = gain
    postJournal({ date: on, ref_type: 'EXP-REAL', ref_no: s.no, user: user.username, narration: `Realisation of export ${s.no} (EXP ${s.exp_no})`,
      lines: [
        { account: '1120', debit: net, memo: `USD ${r2(usd - charges)} @ ${rfx}` },
        { account: '5700', debit: chg, memo: chg ? 'Foreign bank charges' : undefined },
        { account: '5810', debit: shortfall, memo: shortfall ? 'Short realisation (buyer discount/claim)' : undefined },
        exch >= 0 ? { account: '4400', credit: exch } : { account: '5900', debit: -exch },
        { account: '1200', credit: booked, party_type: 'export_buyer', party_id: one('SELECT buyer_id FROM export_orders WHERE id = ?', s.order_id)!.buyer_id },
      ] });
    const patch = { realised_on: on, realised_usd: usd, bank_charges_usd: charges, realised_fx: rfx, status: 'realised', late_days: Math.max(0, daysBetween(s.due_date, on)) };
    update('export_shipments', s.id, patch);
    audit(user.username, 'export_shipments', s.id, 'realised', undefined, patch);
    return shipRow(s.id);
  });
}

/** Cash incentive on net FOB realised (rate configurable: setting export_cash_incentive_pct). */
export function claimIncentive(shipmentId: number, d: Row, user: CUser) {
  const s = shipRow(shipmentId);
  if (s.status !== 'realised') throw new AppError('Cash incentive can be claimed only after export proceeds are realised');
  if (one('SELECT id FROM export_incentives WHERE shipment_id = ?', s.id)) throw new AppError('Incentive already claimed for this shipment');
  const rate = numIn(d.rate_pct ?? setting('export_cash_incentive_pct', 4), 'Incentive rate %', { min: 0, max: 20 });
  const freight = numIn(d.freight_usd ?? 0, 'Freight & insurance in invoice (USD)', { min: 0 });
  const netFob = r2((s.realised_usd - s.bank_charges_usd - freight) * s.realised_fx);
  const row = { shipment_id: s.id, rate_pct: rate, net_fob_bdt: netFob, claim_amount: r2((netFob * rate) / 100), filed_on: isoDate(d.filed_on ?? today(), 'Filed on'), status: 'filed', created_by: user.username };
  const id = insert('export_incentives', row);
  audit(user.username, 'export_incentives', id, 'filed', undefined, row);
  return one('SELECT * FROM export_incentives WHERE id = ?', id)!;
}
export function incentiveStep(id: number, to: string, d: Row, user: CUser) {
  const c = must(one('SELECT * FROM export_incentives WHERE id = ?', id), 'Claim');
  const flow: Record<string, string> = { filed: 'audited', audited: 'received' };
  if (flow[c.status] !== to) throw new AppError(`Claim is ${c.status}; next step is ${flow[c.status] ?? 'none'}`);
  const patch: Row = { status: to };
  if (to === 'received') {
    patch.received_amount = numIn(d.received_amount ?? c.claim_amount, 'Amount received', { gt: 0, max: c.claim_amount });
    patch.received_on = isoDate(d.received_on ?? today(), 'Received on');
    postJournal({ date: patch.received_on, ref_type: 'EXP-INC', ref_no: String(c.id), user: user.username, narration: 'Export cash incentive received',
      lines: [{ account: '1120', debit: patch.received_amount }, { account: '4500', credit: patch.received_amount, memo: 'Export cash incentive' }] });
  } else patch.audited_on = isoDate(d.audited_on ?? today(), 'Audit date');
  update('export_incentives', c.id, patch);
  audit(user.username, 'export_incentives', c.id, to, { status: c.status }, patch);
  return one('SELECT * FROM export_incentives WHERE id = ?', c.id)!;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS export_orders (id INTEGER PRIMARY KEY, no TEXT, buyer_id INTEGER, pi_date TEXT, product TEXT, standard TEXT, qty_mt REAL, price_usd REAL, incoterm TEXT, port TEXT,
  tenor_days INTEGER DEFAULT 0, tolerance_pct REAL DEFAULT 5, lc_no TEXT, lc_bank TEXT, lc_date TEXT, lc_expiry TEXT, last_ship_date TEXT, lc_amount_usd REAL, scrutiny TEXT,
  status TEXT, created_by TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS export_shipments (id INTEGER PRIMARY KEY, no TEXT, order_id INTEGER, exp_no TEXT, exp_date TEXT, bill_of_export TEXT, ship_date TEXT, mode TEXT, carrier TEXT,
  qty_mt REAL, invoice_usd REAL, fx REAL, docs TEXT, submitted_on TEXT, discrepancies TEXT, accepted_on TEXT, due_date TEXT, realised_on TEXT, realised_usd REAL,
  bank_charges_usd REAL DEFAULT 0, realised_fx REAL, late_days INTEGER, status TEXT, created_by TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS export_incentives (id INTEGER PRIMARY KEY, shipment_id INTEGER UNIQUE, rate_pct REAL, net_fob_bdt REAL, claim_amount REAL, filed_on TEXT, audited_on TEXT,
  received_on TEXT, received_amount REAL, status TEXT, created_by TEXT);
`;

export default {
  id: 'export',
  title: 'Export Sales',
  order: 61,
  roles: { commercial: 'Commercial / LC Officer' },
  access: { commercial: 'w', sales_head: 'r', accounts: 'r' },
  schema: SCHEMA,
  init() {
    defineRegister({
      key: 'export_buyers', title: 'Export buyers', module: 'export', numbering: 'EXB',
      description: 'Overseas and cross-border buyers (India north-east, Nepal, Bhutan via land ports; overseas via sea port).',
      statuses: ['active', 'blocked'],
      fields: [
        { k: 'name', label: 'Buyer', required: true }, { k: 'country', label: 'Country', type: 'select', options: ['India', 'Nepal', 'Bhutan', 'Myanmar', 'Sri Lanka', 'Maldives', 'UAE', 'Other'], required: true },
        { k: 'city', label: 'City' }, { k: 'entry_port', label: 'Usual route', type: 'select', options: [...PORTS] }, { k: 'standard', label: 'Standard required', type: 'select', options: ['ASTM A615 Gr 60', 'BS 4449 B500B', 'IS 1786 Fe500D', 'BDS ISO 6935-2 B500DWR'] },
        { k: 'contact', label: 'Contact person' }, { k: 'email', label: 'Email', list: false }, { k: 'bank', label: 'Buyer’s bank', list: false },
        { k: 'credit_limit_usd', label: 'Credit limit (USD)', type: 'number', list: false },
      ],
    });
  },
  routes(api) {
    const R = allow('export', 'r'), W = allow('export', 'w');
    api.get('/export/meta', R, (_req, res) => res.json({ ports: PORTS, scrutiny: SCRUTINY, docs: EXPORT_DOCS, incentive_pct: setting('export_cash_incentive_pct', 4), realisation_days: REALISATION_DAYS,
      buyers: all("SELECT id, no, name, country, entry_port, standard FROM reg_export_buyers WHERE status != 'blocked' ORDER BY name") }));
    api.get('/export/summary', R, (_req, res) => {
      const ships = all('SELECT * FROM export_shipments');
      const open = ships.filter((s) => !s.realised_on);
      const st = open.map((s) => realisationStatus(s));
      const ytdFrom = today().slice(0, 4) + '-01-01';
      res.json({
        orders_open: one("SELECT COUNT(*) n FROM export_orders WHERE status IN ('pi_issued','lc_received','partly_shipped')")!.n,
        shipped_ytd_mt: r2(ships.filter((s) => s.ship_date >= ytdFrom).reduce((a, s) => a + s.qty_mt, 0)),
        shipped_ytd_usd: r2(ships.filter((s) => s.ship_date >= ytdFrom).reduce((a, s) => a + s.invoice_usd, 0)),
        outstanding_usd: r2(open.reduce((a, s) => a + s.invoice_usd, 0)), overdue: st.filter((x) => x === 'overdue').length, due_soon: st.filter((x) => x === 'due_soon').length,
        overdue_usd: r2(open.filter((s) => realisationStatus(s) === 'overdue').reduce((a, s) => a + s.invoice_usd, 0)),
        incentive_pending: one("SELECT COALESCE(SUM(claim_amount),0) a FROM export_incentives WHERE status != 'received'")!.a,
      });
    });
    api.get('/export/orders', R, (_req, res) => res.json(all(`SELECT o.*, b.name buyer, b.country, (SELECT COALESCE(SUM(qty_mt),0) FROM export_shipments s WHERE s.order_id = o.id) shipped_mt
      FROM export_orders o JOIN reg_export_buyers b ON b.id = o.buyer_id ORDER BY o.id DESC`)));
    api.post('/export/orders', W, (req, res) => res.json(createOrder(req.body ?? {}, who(req))));
    api.post('/export/orders/:id/lc', W, (req, res) => res.json(receiveLC(pid(req), req.body ?? {}, who(req))));
    api.post('/export/orders/:id/ship', W, (req, res) => res.json(shipExport(pid(req), req.body ?? {}, who(req))));
    api.get('/export/shipments', R, (_req, res) => res.json(all(`SELECT s.*, o.no order_no, o.lc_no, o.port, o.tenor_days, b.name buyer, b.country, i.status incentive_status, i.claim_amount
      FROM export_shipments s JOIN export_orders o ON o.id = s.order_id JOIN reg_export_buyers b ON b.id = o.buyer_id LEFT JOIN export_incentives i ON i.shipment_id = s.id
      ORDER BY s.id DESC`).map((s) => ({ ...s, docs: json(s.docs), realisation: realisationStatus(s), days_to_due: s.realised_on ? null : daysBetween(today(), s.due_date) }))));
    api.post('/export/shipments/:id/submit', W, (req, res) => res.json(negotiate(pid(req), 'submit', req.body ?? {}, who(req))));
    api.post('/export/shipments/:id/accept', W, (req, res) => res.json(negotiate(pid(req), 'accept', req.body ?? {}, who(req))));
    api.post('/export/shipments/:id/realise', W, (req, res) => res.json(realise(pid(req), req.body ?? {}, who(req))));
    api.post('/export/shipments/:id/incentive', W, (req, res) => res.json(claimIncentive(pid(req), req.body ?? {}, who(req))));
    api.get('/export/incentives', R, (_req, res) => res.json(all(`SELECT i.*, s.no shipment_no, s.exp_no, b.name buyer FROM export_incentives i JOIN export_shipments s ON s.id = i.shipment_id
      JOIN export_orders o ON o.id = s.order_id JOIN reg_export_buyers b ON b.id = o.buyer_id ORDER BY i.id DESC`)));
    api.post('/export/incentives/:id/step', W, (req, res) => res.json(incentiveStep(pid(req), String(req.body?.to), req.body ?? {}, who(req))));
  },
  dashboard() {
    const open = all('SELECT * FROM export_shipments WHERE realised_on IS NULL');
    const over = open.filter((s) => realisationStatus(s) === 'overdue');
    const soon = open.filter((s) => realisationStatus(s) === 'due_soon');
    const alerts: { level: string; text: string; link: string }[] = [];
    if (over.length) alerts.push({ level: 'danger', text: `${over.length} export bill(s) overdue for realisation (USD ${Math.round(over.reduce((a, s) => a + s.invoice_usd, 0)).toLocaleString('en-IN')}) — Bangladesh Bank reporting risk`, link: '/export' });
    if (soon.length) alerts.push({ level: 'warning', text: `${soon.length} export bill(s) due for realisation within 15 days`, link: '/export' });
    return { alerts };
  },
  seed() {
    const u = { username: 'lcofficer', role: 'commercial' };
    addDemoUser('lcofficer', 'Commercial / LC Officer', 'commercial');
    const buyers: [string, string, string, string, string][] = [
      ['Purbanchal Infra Projects Pvt Ltd', 'India', 'Agartala', 'Akhaura land port', 'IS 1786 Fe500D'], ['Assam Build Mart LLP', 'India', 'Guwahati', 'Tamabil land port', 'IS 1786 Fe500D'],
      ['Himalaya Steel Suppliers Pvt Ltd', 'Nepal', 'Biratnagar', 'Burimari land port', 'IS 1786 Fe500D'], ['Druk Construction Supplies', 'Bhutan', 'Phuentsholing', 'Burimari land port', 'BS 4449 B500B'],
      ['Lanka Rebar Traders (Pvt) Ltd', 'Sri Lanka', 'Colombo', 'Chattogram sea port', 'BS 4449 B500B'],
    ];
    const ids = buyers.map(([name, country, city, entry_port, standard]) => regCreate('export_buyers', { name, country, city, entry_port, standard, contact: 'Purchase Manager', credit_limit_usd: 500000 }, u).id);
    const at = (ago: number, fn: () => void) => { setClock(new Date(Date.now() - ago * 86400_000)); try { fn(); } finally { setClock(null); } };
    const all7 = (list: string[]) => Object.fromEntries(list.map((k) => [k, true]));
    type P = { b: number; ago: number; size: number; qty: number; price: number; tenor: number; ships: { ago: number; qty: number; submit?: number; accept?: number; realise?: number }[] };
    const plan: P[] = [
      { b: 0, ago: 200, size: 16, qty: 50, price: 655, tenor: 60, ships: [{ ago: 175, qty: 25, submit: 170, accept: 165, realise: 110 }, { ago: 160, qty: 25, submit: 155, accept: 150 }] },
      { b: 2, ago: 120, size: 12, qty: 30, price: 660, tenor: 30, ships: [{ ago: 100, qty: 30, submit: 96, accept: 92, realise: 55 }] },
      { b: 1, ago: 80, size: 20, qty: 40, price: 648, tenor: 45, ships: [{ ago: 62, qty: 20, submit: 58, accept: 55 }, { ago: 30, qty: 19, submit: 26 }] },
      { b: 4, ago: 45, size: 25, qty: 80, price: 640, tenor: 90, ships: [{ ago: 20, qty: 80 }] },
      { b: 3, ago: 12, size: 10, qty: 40, price: 668, tenor: 30, ships: [] },
    ];
    let seq = 0;
    for (const p of plan) {
      let oid = 0;
      const port = buyers[p.b][3] as typeof PORTS[number];
      at(p.ago, () => {
        const o = createOrder({ buyer_id: ids[p.b], product: `${p.size} mm TMT rebar (${buyers[p.b][4]})`, standard: buyers[p.b][4], qty_mt: p.qty, price_usd: p.price, incoterm: port.includes('land') ? 'FCA' : 'CFR', port, tenor_days: p.tenor }, u);
        oid = o.id;
      });
      if (p.ago < 15) continue;
      at(p.ago - 6, () => receiveLC(oid, { lc_no: `${p.b === 4 ? 'CBC' : 'SBI'}/ILC/${today().slice(2, 4)}/${4100 + oid}`, lc_bank: p.b === 4 ? 'Commercial Bank of Ceylon' : p.b === 2 ? 'Nepal SBI Bank' : 'State Bank of India',
        lc_date: today(), last_ship_date: addDays(today(), 60), lc_expiry: addDays(today(), 80), lc_amount_usd: p.qty * p.price, scrutiny: all7(SCRUTINY) }, u));
      for (const s of p.ships) {
        let sid = 0;
        at(s.ago, () => (sid = shipExport(oid, { qty_mt: s.qty, exp_no: `0151-${String(52000 + ++seq).padStart(6, '0')}-${today().slice(0, 4)}`, bill_of_export: `C-${70000 + seq * 37}`,
          carrier: port.includes('land') ? 'Trucks (12 nos)' : 'MV Kota Bahagia', fx: 121.8 + (200 - s.ago) / 100, docs: all7(EXPORT_DOCS) }, u).id));
        if (s.submit) at(s.submit, () => negotiate(sid, 'submit', { docs: all7(EXPORT_DOCS), discrepancies: s.ago === 30 ? 'Late presentation by 2 days — buyer to waive' : null }, u));
        if (s.accept) at(s.accept, () => negotiate(sid, 'accept', {}, u));
        if (s.realise) at(s.realise, () => {
          const sh = shipRow(sid);
          realise(sid, { realised_usd: sh.invoice_usd, bank_charges_usd: 85, realised_fx: r2(sh.fx + 0.6) }, u);
          claimIncentive(sid, {}, u);
        });
      }
    }
    const first = one("SELECT id FROM export_incentives ORDER BY id LIMIT 1");
    if (first) at(40, () => { incentiveStep(first.id, 'audited', {}, u); });
  },
} satisfies ModuleDef;
