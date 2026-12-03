// Module 22 — By-product & Scrap Sales. Generation of slag, mill scale, EAF dust, refractory waste, used oil, drums…
// with norms per MT of liquid steel (core heats) or rolled steel (core rolling_shifts) and abnormal-generation alerts;
// auctions with bidder registration, EMD and bid comparison; sale orders, weighbridge delivery with VAT invoice
// (credit 4200 By-product & scrap sales), EMD adjustment/refund and collection.
import { addDemoUser, type ModuleDef } from '../modules.ts';
import { all, one, insert, update, tx, audit, nextNo, nowIso, today, setClock, AppError, type Row } from '../db.ts';
import { allow } from '../auth.ts';
import { postJournal } from '../gl.ts';
import { setting } from '../services.ts';
import { r2, r3, who, pid, numIn, str, isoDate, oneOf, addDays, must, type CUser } from './commercial-common.ts';

export const BASIS = { liquid: 'MT liquid steel', rolled: 'MT rolled steel' } as const;

export const stockOf = (itemId: number) => one('SELECT COALESCE(SUM(qty_in - qty_out),0) q FROM byp_ledger WHERE item_id = ?', itemId)!.q as number;
const productionMt = (basis: string, from: string, to: string) =>
  basis === 'liquid' ? one('SELECT COALESCE(SUM(liquid_kg),0)/1000.0 m FROM heats WHERE date BETWEEN ? AND ?', from, to)!.m as number
    : basis === 'rolled' ? one('SELECT COALESCE(SUM(fg_kg),0)/1000.0 m FROM rolling_shifts WHERE date BETWEEN ? AND ?', from, to)!.m as number : 0;

/** Actual vs norm generation: expected = norm × production; abnormal when the deviation exceeds the item's tolerance. */
export function normCheck(actual: number, normPerMt: number, productionMtVal: number, tolerancePct: number) {
  const expected = r3(normPerMt * productionMtVal);
  const dev = expected ? r2(((actual - expected) / expected) * 100) : null;
  return { expected, actual: r3(actual), deviation_pct: dev, per_mt: productionMtVal ? r3(actual / productionMtVal) : null, abnormal: dev != null && Math.abs(dev) > tolerancePct };
}
export function norms(from: string, to: string) {
  return all('SELECT * FROM byp_items WHERE norm_basis IS NOT NULL ORDER BY id').map((i) => {
    const prod = productionMt(i.norm_basis, from, to);
    const act = one("SELECT COALESCE(SUM(qty_in),0) q FROM byp_ledger WHERE item_id = ? AND doc_type = 'GEN' AND date BETWEEN ? AND ?", i.id, from, to)!.q;
    return { item_id: i.id, code: i.code, name: i.name, uom: i.uom, basis: BASIS[i.norm_basis as keyof typeof BASIS], norm_per_mt: i.norm_per_mt, tolerance_pct: i.tolerance_pct, production_mt: r2(prod), ...normCheck(act, i.norm_per_mt, prod, i.tolerance_pct) };
  });
}

export function recordGeneration(d: Row, user: CUser) {
  const item = must(one('SELECT * FROM byp_items WHERE id = ?', d.item_id), 'By-product');
  const row = { date: isoDate(d.date ?? today(), 'Date'), item_id: item.id, qty_in: numIn(d.qty, `Quantity (${item.uom})`, { gt: 0 }), qty_out: 0, doc_type: 'GEN', doc_no: nextNo('BYG'),
    source: str(d.source ?? (item.norm_basis === 'rolled' ? 'Rolling mill' : 'Melt shop'), 'Source'), created_by: user.username, created_at: nowIso() };
  const id = insert('byp_ledger', row);
  audit(user.username, 'byp_ledger', id, 'generation', undefined, row);
  return row;
}

export function createAuction(d: Row, user: CUser) {
  const item = must(one('SELECT * FROM byp_items WHERE id = ?', d.item_id), 'By-product');
  const qty = numIn(d.qty, `Lot quantity (${item.uom})`, { gt: 0 });
  const committed = one("SELECT COALESCE(SUM(qty),0) q FROM byp_auctions WHERE item_id = ? AND status IN ('open','evaluated')", item.id)!.q;
  if (qty + committed > stockOf(item.id) * 1.2) throw new AppError(`Lot exceeds available stock (${r2(stockOf(item.id))} ${item.uom}, ${r2(committed)} already on auction)`);
  const row = { no: nextNo('AUC'), title: str(d.title ?? `${item.name} — ${qty} ${item.uom}`, 'Title'), item_id: item.id, qty, reserve_price: numIn(d.reserve_price, 'Reserve price / unit', { gt: 0 }),
    emd_pct: numIn(d.emd_pct ?? 10, 'EMD %', { min: 0, max: 50 }), closing_date: isoDate(d.closing_date, 'Closing date'), status: 'open', created_by: user.username, created_at: nowIso() };
  const id = insert('byp_auctions', row);
  audit(user.username, 'byp_auctions', id, 'created', undefined, row);
  return one('SELECT * FROM byp_auctions WHERE id = ?', id)!;
}

/** Register a bidder and their bid; the EMD (earnest money) is received into the security-deposit account. */
export function placeBid(auctionId: number, d: Row, user: CUser) {
  return tx(() => {
    const a = must(one('SELECT * FROM byp_auctions WHERE id = ?', auctionId), 'Auction');
    if (a.status !== 'open') throw new AppError('Auction is closed for bids');
    if (today() > a.closing_date) throw new AppError('Bid closing date has passed');
    const bidder = str(d.bidder, 'Bidder')!;
    if (one('SELECT id FROM byp_bids WHERE auction_id = ? AND lower(bidder) = lower(?)', a.id, bidder)) throw new AppError('This bidder has already bid in this auction');
    const rate = numIn(d.rate, 'Bid rate / unit', { gt: 0 });
    const emdNeeded = r2((a.qty * rate * a.emd_pct) / 100);
    const emd = numIn(d.emd_amount ?? emdNeeded, 'EMD amount', { min: 0 });
    if (emd + 0.01 < emdNeeded) throw new AppError(`EMD must be at least ${a.emd_pct}% of bid value (৳${emdNeeded.toLocaleString('en-IN')})`);
    const row = { auction_id: a.id, bidder, phone: str(d.phone, 'Mobile'), tin: str(d.tin, 'TIN', false), bin: str(d.bin, 'BIN', false), rate, emd_amount: emd,
      emd_mode: oneOf(d.emd_mode ?? 'Pay order', 'EMD mode', ['Pay order', 'Bank draft', 'Cash'] as const), emd_ref: str(d.emd_ref, 'EMD reference', false), status: 'submitted', created_by: user.username, created_at: nowIso() };
    const id = insert('byp_bids', row);
    if (emd > 0) postJournal({ ref_type: 'BYP-EMD', ref_no: String(id), user: user.username, narration: `EMD from ${bidder} for ${a.no}`, lines: [{ account: '1120', debit: emd }, { account: '2110', credit: emd, memo: 'Bid EMD held' }] });
    audit(user.username, 'byp_bids', id, 'created', undefined, row);
    return one('SELECT * FROM byp_bids WHERE id = ?', id)!;
  });
}

/** Evaluate: rank bids; the highest at or above reserve wins and a sale order is created; losers' EMD is refunded. */
export function awardAuction(auctionId: number, user: CUser) {
  return tx(() => {
    const a = must(one('SELECT * FROM byp_auctions WHERE id = ?', auctionId), 'Auction');
    if (a.status !== 'open') throw new AppError('Auction already evaluated');
    const bids = all('SELECT * FROM byp_bids WHERE auction_id = ? ORDER BY rate DESC, id', a.id);
    if (!bids.length) throw new AppError('No bids received');
    if (bids[0].rate < a.reserve_price) throw new AppError(`Highest bid ৳${bids[0].rate} is below the reserve price ৳${a.reserve_price} — re-auction or cancel`);
    const win = bids[0];
    for (const b of bids.slice(1)) {
      update('byp_bids', b.id, { status: 'refunded' });
      if (b.emd_amount > 0) postJournal({ ref_type: 'BYP-EMDR', ref_no: String(b.id), user: user.username, narration: `EMD refund to ${b.bidder} (${a.no})`, lines: [{ account: '2110', debit: b.emd_amount }, { account: '1120', credit: b.emd_amount }] });
    }
    update('byp_bids', win.id, { status: 'won' });
    const so = createSale({ auction_id: a.id, item_id: a.item_id, buyer: win.bidder, buyer_phone: win.phone, buyer_bin: win.bin, qty: a.qty, rate: win.rate, emd_held: win.emd_amount }, user);
    update('byp_auctions', a.id, { status: 'awarded', winner_bid_id: win.id, awarded_by: user.username, awarded_on: today() });
    audit(user.username, 'byp_auctions', a.id, 'awarded', undefined, { winner: win.bidder, rate: win.rate, sale: so.no });
    return so;
  });
}

export function createSale(d: Row, user: CUser) {
  const item = must(one('SELECT * FROM byp_items WHERE id = ?', d.item_id), 'By-product');
  const rate = numIn(d.rate, 'Rate / unit', { gt: 0 });
  if (!d.auction_id && item.ref_price && rate < item.ref_price * 0.9) throw new AppError(`Direct sale rate is more than 10% below the reference price (৳${item.ref_price}) — sell by auction`);
  const row = { no: nextNo('BSO'), date: today(), auction_id: d.auction_id ?? null, item_id: item.id, buyer: str(d.buyer, 'Buyer'), buyer_phone: str(d.buyer_phone, 'Buyer mobile', false), buyer_bin: str(d.buyer_bin, 'Buyer BIN', false),
    qty: numIn(d.qty, 'Quantity', { gt: 0 }), rate, delivered_qty: 0, invoiced: 0, collected: 0, emd_held: d.emd_held ?? 0, status: 'open', created_by: user.username, created_at: nowIso() };
  const id = insert('byp_sales', row);
  audit(user.username, 'byp_sales', id, 'created', undefined, row);
  return one('SELECT * FROM byp_sales WHERE id = ?', id)!;
}

/** Weighbridge-out delivery with a VAT invoice: stock out, receivable, by-product revenue and output VAT. */
export function deliver(saleId: number, d: Row, user: CUser) {
  return tx(() => {
    const s = must(one('SELECT * FROM byp_sales WHERE id = ?', saleId), 'Sale order');
    if (!['open', 'partly_delivered'].includes(s.status)) throw new AppError('Sale order is not open for delivery');
    const item = one('SELECT * FROM byp_items WHERE id = ?', s.item_id)!;
    const qty = numIn(d.qty, `Delivered quantity (${item.uom}, weighbridge net)`, { gt: 0 });
    if (s.delivered_qty + qty > s.qty * 1.05 + 1e-9) throw new AppError(`Exceeds order quantity + 5% (${r3(s.qty * 1.05 - s.delivered_qty)} ${item.uom} left)`);
    if (qty > stockOf(item.id) + 1e-9) throw new AppError(`Only ${r3(stockOf(item.id))} ${item.uom} of ${item.name} in stock`);
    const amount = r2(qty * s.rate), vat = r2((amount * setting('vat_rate_pct', 15)) / 100);
    const inv = nextNo('BYI');
    const row = { sale_id: s.id, date: isoDate(d.date ?? today(), 'Date'), invoice_no: inv, qty, amount, vat, total: r2(amount + vat), vehicle_no: str(d.vehicle_no, 'Vehicle no'), weighment_no: str(d.weighment_no, 'Weighment no', false), created_by: user.username, created_at: nowIso() };
    const id = insert('byp_deliveries', row);
    insert('byp_ledger', { date: row.date, item_id: item.id, qty_in: 0, qty_out: qty, doc_type: 'SALE', doc_no: inv, source: s.buyer, created_by: user.username, created_at: nowIso() });
    postJournal({ date: row.date, ref_type: 'BYP-INV', ref_no: inv, user: user.username, narration: `${item.name} ${qty} ${item.uom} to ${s.buyer}`,
      lines: [{ account: '1200', debit: row.total, party_type: 'byp_buyer', memo: s.buyer }, { account: '4200', credit: amount, memo: item.name }, { account: '2200', credit: vat, memo: 'Output VAT (Mushak 6.3)' }] });
    const delivered = r3(s.delivered_qty + qty);
    update('byp_sales', s.id, { delivered_qty: delivered, invoiced: r2(s.invoiced + row.total), status: delivered >= s.qty * 0.98 ? 'delivered' : 'partly_delivered' });
    audit(user.username, 'byp_deliveries', id, 'invoiced', undefined, row);
    return row;
  });
}

/** Collection; the winning bidder's EMD is adjusted first. */
export function collect(saleId: number, d: Row, user: CUser) {
  return tx(() => {
    const s = must(one('SELECT * FROM byp_sales WHERE id = ?', saleId), 'Sale order');
    const due = r2(s.invoiced - s.collected);
    if (due <= 0) throw new AppError('Nothing due on this order');
    const emd = r2(Math.min(s.emd_held ?? 0, due));
    const amount = numIn(d.amount ?? due - emd, 'Amount received', { min: 0, max: due - emd + 0.01 });
    const mode = oneOf(d.mode ?? 'Bank', 'Mode', ['Cash', 'Bank', 'Pay order'] as const);
    const ref = `${s.no}-${one('SELECT COUNT(*) n FROM gl_journals WHERE ref_type = ? AND ref_no LIKE ?', 'BYP-COL', s.no + '-%')!.n + 1}`;
    postJournal({ ref_type: 'BYP-COL', ref_no: ref, user: user.username, narration: `Collection from ${s.buyer} (${s.no})`,
      lines: [{ account: mode === 'Cash' ? '1110' : '1120', debit: amount }, { account: '2110', debit: emd, memo: emd ? 'EMD adjusted' : undefined }, { account: '1200', credit: r2(amount + emd), party_type: 'byp_buyer', memo: s.buyer }] });
    const collected = r2(s.collected + amount + emd);
    update('byp_sales', s.id, { collected, emd_held: r2((s.emd_held ?? 0) - emd), status: s.status === 'delivered' && collected >= s.invoiced - 0.5 ? 'paid' : s.status });
    audit(user.username, 'byp_sales', s.id, 'collected', undefined, { amount, emd, mode });
    return one('SELECT * FROM byp_sales WHERE id = ?', s.id)!;
  });
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS byp_items (id INTEGER PRIMARY KEY, code TEXT UNIQUE, name TEXT, uom TEXT, norm_basis TEXT, norm_per_mt REAL, tolerance_pct REAL DEFAULT 20, ref_price REAL, use_note TEXT);
CREATE TABLE IF NOT EXISTS byp_ledger (id INTEGER PRIMARY KEY, date TEXT, item_id INTEGER, qty_in REAL DEFAULT 0, qty_out REAL DEFAULT 0, doc_type TEXT, doc_no TEXT, source TEXT, created_by TEXT, created_at TEXT);
CREATE INDEX IF NOT EXISTS ix_byp_ledger ON byp_ledger(item_id, date);
CREATE TABLE IF NOT EXISTS byp_auctions (id INTEGER PRIMARY KEY, no TEXT, title TEXT, item_id INTEGER, qty REAL, reserve_price REAL, emd_pct REAL, closing_date TEXT, status TEXT,
  winner_bid_id INTEGER, awarded_by TEXT, awarded_on TEXT, created_by TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS byp_bids (id INTEGER PRIMARY KEY, auction_id INTEGER, bidder TEXT, phone TEXT, tin TEXT, bin TEXT, rate REAL, emd_amount REAL, emd_mode TEXT, emd_ref TEXT, status TEXT, created_by TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS byp_sales (id INTEGER PRIMARY KEY, no TEXT, date TEXT, auction_id INTEGER, item_id INTEGER, buyer TEXT, buyer_phone TEXT, buyer_bin TEXT, qty REAL, rate REAL,
  delivered_qty REAL DEFAULT 0, invoiced REAL DEFAULT 0, collected REAL DEFAULT 0, emd_held REAL DEFAULT 0, status TEXT, created_by TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS byp_deliveries (id INTEGER PRIMARY KEY, sale_id INTEGER, date TEXT, invoice_no TEXT, qty REAL, amount REAL, vat REAL, total REAL, vehicle_no TEXT, weighment_no TEXT, created_by TEXT, created_at TEXT);
`;

export default {
  id: 'byproduct',
  title: 'By-product & Scrap Sales',
  order: 64,
  roles: { commercial: 'Commercial / LC Officer' },
  access: { commercial: 'w', sales_head: 'w', accounts: 'r', melt: 'r', mill: 'r' },
  schema: SCHEMA,
  routes(api) {
    const R = allow('byproduct', 'r'), W = allow('byproduct', 'w');
    api.get('/byproduct/items', R, (_req, res) => res.json(all('SELECT * FROM byp_items ORDER BY id').map((i) => ({ ...i, stock: r3(stockOf(i.id)), stock_value: r2(stockOf(i.id) * (i.ref_price ?? 0)) }))));
    api.post('/byproduct/items/:id', W, (req, res) => {
      const i = must(one('SELECT * FROM byp_items WHERE id = ?', pid(req)), 'By-product');
      const patch = { norm_per_mt: numIn(req.body?.norm_per_mt ?? i.norm_per_mt, 'Norm', { min: 0 }), tolerance_pct: numIn(req.body?.tolerance_pct ?? i.tolerance_pct, 'Tolerance %', { min: 0, max: 100 }), ref_price: numIn(req.body?.ref_price ?? i.ref_price, 'Reference price', { min: 0 }) };
      update('byp_items', i.id, patch);
      audit(who(req).username, 'byp_items', i.id, 'updated', i, patch);
      res.json(one('SELECT * FROM byp_items WHERE id = ?', i.id));
    });
    api.get('/byproduct/summary', R, (_req, res) => {
      const t = today(), from = addDays(t, -30);
      const rev = one("SELECT COALESCE(SUM(amount),0) a FROM byp_deliveries WHERE date >= ?", from)!.a;
      const liquid = productionMt('liquid', from, t);
      const n = norms(from, t);
      res.json({ revenue_30: r2(rev), per_mt_liquid: liquid ? r2(rev / liquid) : null, liquid_mt_30: r2(liquid), abnormal: n.filter((x) => x.abnormal).length,
        stock_value: r2(all('SELECT * FROM byp_items').reduce((a, i) => a + stockOf(i.id) * (i.ref_price ?? 0), 0)),
        open_auctions: one("SELECT COUNT(*) n FROM byp_auctions WHERE status = 'open'")!.n, receivable: r2(one("SELECT COALESCE(SUM(invoiced - collected),0) d FROM byp_sales")!.d) });
    });
    api.get('/byproduct/norms', R, (req, res) => res.json(norms(isoDate(req.query.from ?? addDays(today(), -30), 'From'), isoDate(req.query.to ?? today(), 'To'))));
    api.get('/byproduct/generation', R, (_req, res) => res.json(all("SELECT l.*, i.name, i.uom FROM byp_ledger l JOIN byp_items i ON i.id = l.item_id ORDER BY l.date DESC, l.id DESC LIMIT 200")));
    api.post('/byproduct/generation', W, (req, res) => res.json(recordGeneration(req.body ?? {}, who(req))));
    api.get('/byproduct/auctions', R, (_req, res) => res.json(all(`SELECT a.*, i.name item, i.uom, (SELECT COUNT(*) FROM byp_bids b WHERE b.auction_id = a.id) bids,
      (SELECT MAX(rate) FROM byp_bids b WHERE b.auction_id = a.id) top_rate FROM byp_auctions a JOIN byp_items i ON i.id = a.item_id ORDER BY a.id DESC`)));
    api.post('/byproduct/auctions', W, (req, res) => res.json(createAuction(req.body ?? {}, who(req))));
    api.get('/byproduct/auctions/:id', R, (req, res) => {
      const a = must(one('SELECT a.*, i.name item, i.uom FROM byp_auctions a JOIN byp_items i ON i.id = a.item_id WHERE a.id = ?', pid(req)), 'Auction');
      const bids = all('SELECT * FROM byp_bids WHERE auction_id = ? ORDER BY rate DESC', a.id).map((b, i) => ({ ...b, rank: i + 1, value: r2(b.rate * a.qty), vs_reserve_pct: r2(((b.rate - a.reserve_price) / a.reserve_price) * 100) }));
      res.json({ ...a, bids });
    });
    api.post('/byproduct/auctions/:id/bids', W, (req, res) => res.json(placeBid(pid(req), req.body ?? {}, who(req))));
    api.post('/byproduct/auctions/:id/award', W, (req, res) => res.json(awardAuction(pid(req), who(req))));
    api.post('/byproduct/auctions/:id/cancel', W, (req, res) => {
      const a = must(one('SELECT * FROM byp_auctions WHERE id = ?', pid(req)), 'Auction');
      if (a.status !== 'open') throw new AppError('Only an open auction can be cancelled');
      tx(() => {
        for (const b of all('SELECT * FROM byp_bids WHERE auction_id = ?', a.id)) {
          update('byp_bids', b.id, { status: 'refunded' });
          if (b.emd_amount > 0) postJournal({ ref_type: 'BYP-EMDR', ref_no: String(b.id), user: who(req).username, narration: `EMD refund to ${b.bidder} (${a.no} cancelled)`, lines: [{ account: '2110', debit: b.emd_amount }, { account: '1120', credit: b.emd_amount }] });
        }
        update('byp_auctions', a.id, { status: 'cancelled' });
        audit(who(req).username, 'byp_auctions', a.id, 'cancelled');
      });
      res.json({ ok: true });
    });
    api.get('/byproduct/sales', R, (_req, res) => res.json(all(`SELECT s.*, i.name item, i.uom, a.no auction_no FROM byp_sales s JOIN byp_items i ON i.id = s.item_id LEFT JOIN byp_auctions a ON a.id = s.auction_id ORDER BY s.id DESC`)
      .map((s) => ({ ...s, deliveries: all('SELECT * FROM byp_deliveries WHERE sale_id = ? ORDER BY id', s.id) }))));
    api.post('/byproduct/sales', W, (req, res) => res.json(createSale(req.body ?? {}, who(req))));
    api.post('/byproduct/sales/:id/deliver', W, (req, res) => res.json(deliver(pid(req), req.body ?? {}, who(req))));
    api.post('/byproduct/sales/:id/collect', W, (req, res) => res.json(collect(pid(req), req.body ?? {}, who(req))));
  },
  dashboard() {
    const t = today();
    const ab = norms(addDays(t, -7), t).filter((x) => x.abnormal && x.production_mt > 0);
    return { alerts: ab.length ? [{ level: 'warning', text: `Abnormal by-product generation this week: ${ab.map((x) => `${x.name} ${x.deviation_pct! > 0 ? '+' : ''}${x.deviation_pct}% vs norm`).join('; ')}`, link: '/byproducts' }] : [] };
  },
  seed() {
    addDemoUser('lcofficer', 'Commercial / LC Officer', 'commercial');
    const u = { username: 'lcofficer', role: 'commercial' };
    const items: [string, string, string, string | null, number | null, number, number, string][] = [
      ['SLAG', 'EAF slag', 'MT', 'liquid', 0.12, 20, 1150, 'Road base / cement plants'], ['SCALE', 'Mill scale', 'MT', 'rolled', 0.018, 25, 8200, 'Sinter, cement, ferro-alloy plants'],
      ['DUST', 'EAF dust (bag filter)', 'MT', 'liquid', 0.014, 20, 4200, 'Zinc recovery (hazardous — DoE manifest)'], ['REFR', 'Refractory waste', 'MT', 'liquid', 0.008, 30, 2600, 'Ramming mass recyclers'],
      ['ELEC', 'Scrap electrode stubs', 'MT', null, null, 0, 95000, 'Carbon raisers'], ['OIL', 'Used lubricating oil', 'Litre', null, null, 0, 38, 'Licensed re-refiners'],
      ['DRUM', 'Empty MS drums', 'Nos', null, null, 0, 650, ''], ['PALLET', 'Wooden pallets', 'Nos', null, null, 0, 180, ''], ['PAPER', 'Waste paper & cartons', 'MT', null, null, 0, 14000, ''],
    ];
    for (const [code, name, uom, norm_basis, norm_per_mt, tolerance_pct, ref_price, use_note] of items) insert('byp_items', { code, name, uom, norm_basis, norm_per_mt, tolerance_pct, ref_price, use_note });
    const id = (c: string) => one('SELECT id FROM byp_items WHERE code = ?', c)!.id;
    const at = (ago: number, fn: () => void) => { setClock(new Date(Date.now() - ago * 86400_000)); try { fn(); } finally { setClock(null); } };
    // Opening stock 60 days ago.
    at(60, () => {
      for (const [c, q] of [['SLAG', 1800], ['SCALE', 240], ['DUST', 120], ['REFR', 60], ['ELEC', 6.5], ['OIL', 4200], ['DRUM', 380], ['PALLET', 520], ['PAPER', 8]] as const)
        insert('byp_ledger', { date: today(), item_id: id(c), qty_in: q, qty_out: 0, doc_type: 'OPEN', doc_no: 'Opening balance', source: 'Physical count', created_by: 'lcofficer', created_at: nowIso() });
    });
    // Daily generation from core production; EAF dust runs ~35% above norm in the last week (bag-filter leak).
    for (let ago = 30; ago >= 1; ago--) {
      const d = addDays(today(), -ago);
      const liquid = productionMt('liquid', d, d), rolled = productionMt('rolled', d, d);
      const wob = 1 + (((ago * 37) % 11) - 5) / 100;
      at(ago, () => {
        if (liquid > 0) {
          recordGeneration({ item_id: id('SLAG'), qty: r2(liquid * 0.12 * wob), source: 'Melt shop' }, u);
          recordGeneration({ item_id: id('DUST'), qty: r3(liquid * 0.014 * (ago <= 7 ? 1.35 : wob)), source: 'Fume treatment plant' }, u);
          if (ago % 3 === 0) recordGeneration({ item_id: id('REFR'), qty: r2(liquid * 0.008 * 3 * wob), source: 'Ladle / EAF relining' }, u);
        }
        if (rolled > 0) recordGeneration({ item_id: id('SCALE'), qty: r2(rolled * 0.018 * wob), source: 'Rolling mill' }, u);
        if (ago % 10 === 0) recordGeneration({ item_id: id('OIL'), qty: 420, source: 'Maintenance' }, u);
      });
    }
    // Slag auction awarded, partly delivered and collected.
    at(26, () => {
      const a = createAuction({ item_id: id('SLAG'), qty: 1500, reserve_price: 1100, emd_pct: 10, closing_date: addDays(today(), 7) }, u);
      placeBid(a.id, { bidder: 'Shah Cement Industries', phone: '01711000101', bin: '000456789-0101', rate: 1240, emd_mode: 'Pay order', emd_ref: 'PO-778812' }, u);
      placeBid(a.id, { bidder: 'Karim Road Builders', phone: '01819000202', rate: 1185, emd_mode: 'Pay order', emd_ref: 'PO-445510' }, u);
      placeBid(a.id, { bidder: 'Sitakunda Earth Movers', phone: '01552000303', rate: 1120, emd_mode: 'Bank draft', emd_ref: 'DD-91001' }, u);
    });
    at(18, () => {
      const so = awardAuction(one("SELECT id FROM byp_auctions WHERE status = 'open' ORDER BY id LIMIT 1")!.id, u);
      for (const [ago, q] of [[17, 420], [12, 455], [6, 380]] as const) at(ago, () => deliver(so.id, { qty: q, vehicle_no: `CHATTA METRO-TA 14-${3300 + q}`, weighment_no: `WB/CTG/${ago}/0${q % 9}` }, u));
      at(10, () => collect(so.id, { mode: 'Bank' }, u));
    });
    // Mill scale auction open with bids; empty drums & used oil sold directly.
    at(5, () => {
      const a = createAuction({ item_id: id('SCALE'), qty: 300, reserve_price: 7800, emd_pct: 10, closing_date: addDays(today(), 9) }, u);
      placeBid(a.id, { bidder: 'Bengal Sinter & Alloys', phone: '01713000404', bin: '000998877-0101', rate: 8450, emd_ref: 'PO-330019' }, u);
      placeBid(a.id, { bidder: 'Abul Khair Cement (procurement)', phone: '01714000505', rate: 8320, emd_ref: 'PO-330101' }, u);
    });
    at(14, () => {
      const s = createSale({ item_id: id('DRUM'), buyer: 'Bhai Bhai Drum Store, Kadamtali', buyer_phone: '01815000606', qty: 300, rate: 680 }, u);
      deliver(s.id, { qty: 300, vehicle_no: 'CHATTA METRO-NA 11-2201' }, u);
      collect(s.id, { mode: 'Cash' }, u);
      const o = createSale({ item_id: id('OIL'), buyer: 'Eastern Re-Refinery Ltd (DoE licensed)', buyer_phone: '01816000707', qty: 3500, rate: 40 }, u);
      deliver(o.id, { qty: 3400, vehicle_no: 'CHATTA METRO-TA 11-9081' }, u);
    });
  },
} satisfies ModuleDef;
