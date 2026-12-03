// Module 16 — Transport & Fleet. Uses the core `vehicles` master. Vehicle documents and driver licences feed the
// expiry calendar; trip sheets (route, load, odometer, fuel, tolls), a fuel log with km/L and theft flags, workshop
// job cards (tyres, batteries, repairs), accidents/fines, and vehicle-wise P&L. Trip and fuel expenses post to 5500.
import { addDemoUser, type ModuleDef } from '../modules.ts';
import { defineRegister, regCreate, regStatus } from '../registers.ts';
import { all, one, insert, update, run, tx, audit, nextNo, nowIso, today, setClock, AppError, type Row } from '../db.ts';
import { allow } from '../auth.ts';
import { postJournal } from '../gl.ts';
import { r2, who, pid, numIn, str, isoDate, addDays, must, type CUser } from './commercial-common.ts';

/** km per litre norms and tank sizes by vehicle type (laden, Bangladesh highway conditions). */
export const NORMS: Record<string, { kmpl: number; tank: number }> = {
  '10-wheel truck': { kmpl: 3.2, tank: 400 }, '6-wheel truck': { kmpl: 4.2, tank: 250 }, Trailer: { kmpl: 2.5, tank: 500 },
  'Prime mover': { kmpl: 2.4, tank: 400 }, 'Pay loader': { kmpl: 1.2, tank: 250 }, Forklift: { kmpl: 3, tank: 60 }, Crane: { kmpl: 1.1, tank: 300 }, 'Pickup': { kmpl: 8, tank: 70 },
};
export const ROUTES: Record<string, number> = {
  'Sitakunda → Chattogram port': 38, 'Sitakunda → Dhaka (Tejgaon)': 236, 'Sitakunda → Bogura depot': 430, 'Sitakunda → Cumilla': 135, 'Sitakunda → Sylhet': 345,
  'Sitakunda → Feni': 72, 'Sitakunda → Narayanganj': 222, 'Chattogram port → Sitakunda': 38, 'Sitakunda → Khulna': 470,
};
const norm = (type: string) => NORMS[type] ?? { kmpl: 3.2, tank: 300 };
const THEFT_TOLERANCE = 0.8; // flag below 80% of the km/L norm

/** Last known odometer for a vehicle across trips and fuel fills. */
export const lastOdometer = (vehicleId: number) =>
  Math.max(one('SELECT COALESCE(MAX(odo_in), 0) o FROM fleet_trips WHERE vehicle_id = ?', vehicleId)!.o, one('SELECT COALESCE(MAX(odo_out), 0) o FROM fleet_trips WHERE vehicle_id = ?', vehicleId)!.o,
    one('SELECT COALESCE(MAX(odometer), 0) o FROM fleet_fuel WHERE vehicle_id = ?', vehicleId)!.o);

/** Full-to-full fuel analysis: km since previous fill ÷ litres of this fill, with theft/misuse flags. */
export function analyseFill(v: Row, prev: Row | undefined, litres: number, odometer: number, date: string) {
  const n = norm(v.type);
  const flags: string[] = [];
  let km: number | null = null, kmpl: number | null = null;
  if (prev) {
    km = odometer - prev.odometer;
    if (km < 0) flags.push('odometer_rollback');
    else if (km > 0) {
      kmpl = r2(km / litres);
      if (kmpl < n.kmpl * THEFT_TOLERANCE) flags.push('low_kmpl');
    }
    if (prev.date === date) flags.push('repeat_fill_same_day');
  }
  if (litres > n.tank) flags.push('over_tank_capacity');
  return { km, kmpl, norm_kmpl: n.kmpl, flags, suspected_loss_l: kmpl && kmpl < n.kmpl * THEFT_TOLERANCE && km ? r2(litres - km / n.kmpl) : 0 };
}

export function recordFuel(d: Row, user: CUser) {
  return tx(() => {
    const v = must(one('SELECT * FROM vehicles WHERE id = ?', d.vehicle_id), 'Vehicle');
    if (v.ownership !== 'Own') throw new AppError('Fuel is issued only to company-owned vehicles');
    const litres = numIn(d.litres, 'Litres', { gt: 0 }), rate = numIn(d.rate ?? 114, 'Rate / litre', { gt: 0, max: 300 });
    const odometer = numIn(d.odometer, 'Odometer (km)', { gt: 0 });
    const date = isoDate(d.date ?? today(), 'Date');
    const prev = one('SELECT * FROM fleet_fuel WHERE vehicle_id = ? ORDER BY odometer DESC, id DESC LIMIT 1', v.id);
    const a = analyseFill(v, prev, litres, odometer, date);
    const row = { no: nextNo('FUEL'), date, vehicle_id: v.id, driver_id: d.driver_id || null, litres, rate, amount: r2(litres * rate), odometer, station: str(d.station ?? 'Own pump (Sitakunda)', 'Station'),
      card_no: str(d.card_no, 'Fuel card', false), km: a.km, kmpl: a.kmpl, norm_kmpl: a.norm_kmpl, flags: a.flags.join(',') || null, suspected_loss_l: a.suspected_loss_l, created_by: user.username, created_at: nowIso() };
    const id = insert('fleet_fuel', row);
    postJournal({ date, ref_type: 'FLT-FUEL', ref_no: row.no, user: user.username, narration: `Diesel ${litres} L for ${v.reg_no}`,
      lines: [{ account: '5500', debit: row.amount, cost_center: v.reg_no }, { account: '1110', credit: row.amount }] });
    audit(user.username, 'fleet_fuel', id, 'created', undefined, row);
    return one('SELECT * FROM fleet_fuel WHERE id = ?', id)!;
  });
}

export function openTrip(d: Row, user: CUser) {
  const v = must(one('SELECT * FROM vehicles WHERE id = ?', d.vehicle_id), 'Vehicle');
  if (v.ownership !== 'Own') throw new AppError('Trip sheets are kept for company-owned vehicles');
  if (one("SELECT id FROM fleet_trips WHERE vehicle_id = ? AND status = 'open'", v.id)) throw new AppError(`${v.reg_no} already has an open trip — close it first`);
  const drv = must(one("SELECT * FROM reg_fleet_drivers WHERE id = ? AND status = 'active'", d.driver_id), 'Active driver');
  if (drv.licence_expiry < today()) throw new AppError(`Driver ${drv.name}'s licence expired on ${drv.licence_expiry}`);
  const docs = all("SELECT doc_type, expiry_date FROM reg_fleet_documents WHERE vehicle_id = ? AND status = 'valid'", v.id);
  const expired = docs.filter((x) => x.expiry_date < today()).map((x) => x.doc_type);
  if (expired.length) throw new AppError(`${v.reg_no} cannot leave: ${expired.join(', ')} expired`);
  const odo = numIn(d.odo_out, 'Odometer out', { gt: 0 });
  const last = lastOdometer(v.id);
  if (odo < last) throw new AppError(`Odometer out (${odo}) is below the last recorded reading (${last})`);
  const load = numIn(d.load_mt ?? 0, 'Load (MT)', { min: 0 });
  if (v.capacity_mt && load > v.capacity_mt * 1.1) throw new AppError(`Overload: ${load} MT on a ${v.capacity_mt} MT vehicle (axle-load limit)`);
  const route = str(d.route, 'Route')!;
  const row = { no: nextNo('TRIP'), date: isoDate(d.date ?? today(), 'Date'), vehicle_id: v.id, driver_id: drv.id, route, purpose: str(d.purpose ?? 'Delivery', 'Purpose'), load_mt: load,
    ref_doc: str(d.ref_doc, 'Reference', false), std_km: ROUTES[route] ? ROUTES[route] * (d.round_trip === false ? 1 : 2) : null, odo_out: odo, fuel_l: numIn(d.fuel_l || 0, 'Fuel issued (L)', { min: 0 }),
    status: 'open', created_by: user.username, created_at: nowIso() };
  const id = insert('fleet_trips', row);
  audit(user.username, 'fleet_trips', id, 'opened', undefined, row);
  return one('SELECT * FROM fleet_trips WHERE id = ?', id)!;
}

/** Close a trip: distance from odometers, fuel vs norm, expenses to GL, notional freight revenue for P&L. */
export function closeTrip(id: number, d: Row, user: CUser) {
  return tx(() => {
    const t = must(one('SELECT * FROM fleet_trips WHERE id = ?', id), 'Trip');
    if (t.status !== 'open') throw new AppError('Trip already closed');
    const v = one('SELECT * FROM vehicles WHERE id = ?', t.vehicle_id)!;
    const odoIn = numIn(d.odo_in, 'Odometer in', { gt: t.odo_out });
    const km = odoIn - t.odo_out;
    const tolls = numIn(d.tolls ?? 0, 'Tolls & bridge fees', { min: 0 }), allowance = numIn(d.allowance ?? 0, 'Driver allowance', { min: 0 }), other = numIn(d.other_exp ?? 0, 'Other expenses', { min: 0 });
    const flags: string[] = [];
    if (t.std_km && km > t.std_km * 1.15) flags.push('route_deviation');
    const expectedFuel = r2(km / norm(v.type).kmpl);
    if (t.fuel_l && t.fuel_l > expectedFuel * 1.15) flags.push('excess_fuel');
    const revenue = d.freight_revenue != null && d.freight_revenue !== '' ? numIn(d.freight_revenue, 'Freight revenue', { min: 0 }) : r2(t.load_mt * (d.rate_per_mt ?? 0));
    const patch = { odo_in: odoIn, distance_km: km, tolls, allowance, other_exp: other, expected_fuel_l: expectedFuel, freight_revenue: revenue, flags: flags.join(',') || null, closed_on: isoDate(d.closed_on ?? today(), 'Closed on'), status: 'closed' };
    update('fleet_trips', t.id, patch);
    const exp = r2(tolls + allowance + other);
    if (exp > 0) postJournal({ date: patch.closed_on, ref_type: 'FLT-TRIP', ref_no: t.no, user: user.username, narration: `Trip ${t.no} ${t.route} (${v.reg_no}) — tolls, allowance, expenses`,
      lines: [{ account: '5500', debit: exp, cost_center: v.reg_no }, { account: '1110', credit: exp }] });
    audit(user.username, 'fleet_trips', t.id, 'closed', undefined, patch);
    return one('SELECT * FROM fleet_trips WHERE id = ?', t.id)!;
  });
}

/** Vehicle-wise P&L for a period: notional freight revenue vs fuel, trip expenses, workshop and fines. */
export function vehiclePnl(from: string, to: string) {
  return all("SELECT * FROM vehicles WHERE ownership = 'Own' ORDER BY reg_no").map((v) => {
    const t = one("SELECT COUNT(*) trips, COALESCE(SUM(distance_km),0) km, COALESCE(SUM(load_mt),0) mt, COALESCE(SUM(freight_revenue),0) rev, COALESCE(SUM(tolls + allowance + other_exp),0) exp FROM fleet_trips WHERE vehicle_id = ? AND status = 'closed' AND closed_on BETWEEN ? AND ?", v.id, from, to)!;
    const f = one('SELECT COALESCE(SUM(amount),0) a, COALESCE(SUM(litres),0) l, COUNT(CASE WHEN flags IS NOT NULL THEN 1 END) flagged FROM fleet_fuel WHERE vehicle_id = ? AND date BETWEEN ? AND ?', v.id, from, to)!;
    const w = one("SELECT COALESCE(SUM(parts_cost + labour_cost),0) a FROM reg_fleet_jobs WHERE vehicle_id = ? AND status = 'closed' AND date BETWEEN ? AND ?", v.id, from, to)!.a;
    const fines = one('SELECT COALESCE(SUM(amount),0) a FROM reg_fleet_incidents WHERE vehicle_id = ? AND date BETWEEN ? AND ?', v.id, from, to)!.a;
    const cost = r2(f.a + t.exp + w + fines);
    return { id: v.id, reg_no: v.reg_no, type: v.type, trips: t.trips, km: t.km, mt: r2(t.mt), revenue: r2(t.rev), fuel: r2(f.a), trip_exp: r2(t.exp), workshop: r2(w), fines: r2(fines),
      cost, profit: r2(t.rev - cost), cost_per_km: t.km ? r2(cost / t.km) : null, kmpl: f.l ? r2(t.km / f.l) : null, norm_kmpl: norm(v.type).kmpl, fuel_flags: f.flagged };
  });
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS fleet_trips (id INTEGER PRIMARY KEY, no TEXT, date TEXT, vehicle_id INTEGER, driver_id INTEGER, route TEXT, purpose TEXT, load_mt REAL, ref_doc TEXT, std_km REAL,
  odo_out REAL, odo_in REAL, distance_km REAL, fuel_l REAL DEFAULT 0, expected_fuel_l REAL, tolls REAL DEFAULT 0, allowance REAL DEFAULT 0, other_exp REAL DEFAULT 0, freight_revenue REAL DEFAULT 0,
  flags TEXT, status TEXT, closed_on TEXT, created_by TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS fleet_fuel (id INTEGER PRIMARY KEY, no TEXT, date TEXT, vehicle_id INTEGER, driver_id INTEGER, litres REAL, rate REAL, amount REAL, odometer REAL, station TEXT, card_no TEXT,
  km REAL, kmpl REAL, norm_kmpl REAL, flags TEXT, suspected_loss_l REAL DEFAULT 0, created_by TEXT, created_at TEXT);
`;

export default {
  id: 'fleet',
  title: 'Transport & Fleet',
  order: 63,
  roles: { fleet: 'Fleet Manager' },
  access: { fleet: 'w', dispatch: 'r', accounts: 'r' },
  schema: SCHEMA,
  init() {
    defineRegister({
      key: 'fleet_documents', title: 'Vehicle documents', module: 'fleet', numbering: 'VDOC',
      description: 'Registration, fitness, tax token, route permit and insurance. Recording a renewed document supersedes the old one.',
      statuses: ['valid', 'renewed'], transitions: { valid: ['renewed'] }, dueField: 'expiry_date', order: 'expiry_date',
      fields: [
        { k: 'title', label: 'Item', readonly: true },
        { k: 'vehicle_id', label: 'Vehicle', type: 'ref', ref: 'vehicles', required: true },
        { k: 'doc_type', label: 'Document', type: 'select', options: ['Fitness certificate', 'Tax token', 'Route permit', 'Insurance', 'Registration (blue book)'], required: true },
        { k: 'doc_no', label: 'Document no' }, { k: 'issued_on', label: 'Issued', type: 'date' }, { k: 'expiry_date', label: 'Expiry', type: 'date', required: true },
        { k: 'fee', label: 'Fee paid', type: 'money' }, { k: 'authority', label: 'Authority', type: 'select', options: ['BRTA', 'Insurer', 'RTC'], list: false },
      ],
      hooks: {
        beforeSave: (data, _u, ex) => {
          const m = { ...(ex ?? {}), ...data };
          if (m.vehicle_id && one("SELECT ownership FROM vehicles WHERE id = ?", m.vehicle_id)?.ownership !== 'Own') throw new AppError('Documents are tracked for company-owned vehicles');
          if (m.issued_on && m.expiry_date && m.expiry_date <= m.issued_on) throw new AppError('Expiry must be after issue date');
          data.title = `${one('SELECT reg_no FROM vehicles WHERE id = ?', m.vehicle_id)?.reg_no ?? ''} · ${m.doc_type}`;
        },
        afterSave: (row, user, created) => {
          if (!created) return;
          for (const old of all("SELECT id FROM reg_fleet_documents WHERE vehicle_id = ? AND doc_type = ? AND status = 'valid' AND id != ? AND expiry_date <= ?", row.vehicle_id, row.doc_type, row.id, row.expiry_date)) {
            run("UPDATE reg_fleet_documents SET status = 'renewed', updated_at = ? WHERE id = ?", nowIso(), old.id);
            audit(user.username, 'reg_fleet_documents', old.id, 'status', { status: 'valid' }, { status: 'renewed', by: row.no });
          }
        },
      },
    });
    defineRegister({
      key: 'fleet_drivers', title: 'Drivers', module: 'fleet', statuses: ['active', 'retired'], dueField: 'licence_expiry', order: 'name',
      description: 'Driver master with BRTA licence class and expiry; trip allowance per trip.',
      fields: [
        { k: 'name', label: 'Driver', required: true }, { k: 'phone', label: 'Mobile' }, { k: 'licence_no', label: 'Licence no', required: true },
        { k: 'licence_class', label: 'Class', type: 'select', options: ['Heavy', 'Medium', 'Light', 'Professional (motorcycle)'], required: true },
        { k: 'licence_expiry', label: 'Licence expiry', type: 'date', required: true }, { k: 'vehicle_id', label: 'Assigned vehicle', type: 'ref', ref: 'vehicles' },
        { k: 'allowance_per_trip', label: 'Trip allowance', type: 'money', default: 800 }, { k: 'nid', label: 'NID', list: false },
      ],
    });
    defineRegister({
      key: 'fleet_jobs', title: 'Workshop job cards', module: 'fleet', numbering: 'JOB', statuses: ['open', 'closed'], transitions: { open: ['closed'] },
      description: 'Tyres, batteries, preventive service and repairs. Closing a job card posts the cost to repairs & maintenance.',
      fields: [
        { k: 'vehicle_id', label: 'Vehicle', type: 'ref', ref: 'vehicles', required: true }, { k: 'date', label: 'Date', type: 'date', required: true },
        { k: 'job_type', label: 'Job', type: 'select', options: ['Tyre change', 'Tyre retread', 'Battery', 'Preventive service', 'Engine repair', 'Brake / suspension', 'Accident repair', 'Other'], required: true },
        { k: 'odometer', label: 'Odometer', type: 'number' }, { k: 'parts_cost', label: 'Parts', type: 'money', default: 0 }, { k: 'labour_cost', label: 'Labour', type: 'money', default: 0 },
        { k: 'workshop', label: 'Workshop', type: 'select', options: ['In-house', 'Outside workshop'] }, { k: 'tyre_serial', label: 'Tyre serial', list: false },
        { k: 'tyre_position', label: 'Tyre position', type: 'select', options: ['Front L', 'Front R', 'Rear L outer', 'Rear L inner', 'Rear R outer', 'Rear R inner', 'Spare'], list: false },
        { k: 'next_service_km', label: 'Next service at (km)', type: 'number', list: false }, { k: 'description', label: 'Work done', type: 'textarea' },
      ],
      hooks: {
        onStatus: (row, to, user) => {
          const amt = r2((row.parts_cost ?? 0) + (row.labour_cost ?? 0));
          if (to === 'closed' && amt > 0) {
            const v = one('SELECT reg_no FROM vehicles WHERE id = ?', row.vehicle_id);
            postJournal({ date: row.date, ref_type: 'FLT-JOB', ref_no: row.no, user: user.username, narration: `${row.job_type} — ${v?.reg_no}`, lines: [{ account: '5800', debit: amt, cost_center: v?.reg_no }, { account: '1110', credit: amt }] });
          }
        },
      },
    });
    defineRegister({
      key: 'fleet_incidents', title: 'Accidents & fines', module: 'fleet', numbering: 'FIN', statuses: ['open', 'settled'],
      fields: [
        { k: 'vehicle_id', label: 'Vehicle', type: 'ref', ref: 'vehicles', required: true }, { k: 'date', label: 'Date', type: 'date', required: true },
        { k: 'type', label: 'Type', type: 'select', options: ['Traffic fine (case)', 'Accident', 'Overload fine', 'Police requisition', 'Other'], required: true },
        { k: 'driver_id', label: 'Driver', type: 'ref', ref: 'fleet_drivers' }, { k: 'location', label: 'Location' }, { k: 'amount', label: 'Amount', type: 'money', default: 0 },
        { k: 'description', label: 'Details', type: 'textarea' },
      ],
    });
  },
  routes(api) {
    const R = allow('fleet', 'r'), W = allow('fleet', 'w');
    api.get('/fleet/meta', R, (_req, res) => res.json({ routes: ROUTES, norms: NORMS,
      vehicles: all("SELECT v.*, (SELECT COUNT(*) FROM fleet_trips t WHERE t.vehicle_id = v.id AND t.status = 'open') on_trip FROM vehicles v WHERE ownership = 'Own' ORDER BY reg_no").map((v) => ({ ...v, odometer: lastOdometer(v.id) })),
      drivers: all("SELECT id, name, licence_expiry, vehicle_id, allowance_per_trip FROM reg_fleet_drivers WHERE status = 'active' ORDER BY name") }));
    api.get('/fleet/summary', R, (_req, res) => {
      const t = today(), from = addDays(t, -30);
      const pnl = vehiclePnl(from, t);
      const docs = one("SELECT COUNT(*) n, COUNT(CASE WHEN expiry_date < ? THEN 1 END) expired FROM reg_fleet_documents WHERE status = 'valid' AND expiry_date <= ?", t, addDays(t, 30))!;
      res.json({
        vehicles: pnl.length, on_trip: one("SELECT COUNT(*) n FROM fleet_trips WHERE status = 'open'")!.n, km_30: pnl.reduce((a, v) => a + v.km, 0),
        cost_30: r2(pnl.reduce((a, v) => a + v.cost, 0)), profit_30: r2(pnl.reduce((a, v) => a + v.profit, 0)),
        fuel_flags_30: one('SELECT COUNT(*) n FROM fleet_fuel WHERE flags IS NOT NULL AND date >= ?', from)!.n,
        suspected_loss_l: r2(one('SELECT COALESCE(SUM(suspected_loss_l),0) l FROM fleet_fuel WHERE date >= ?', from)!.l),
        docs_due: docs.n, docs_expired: docs.expired,
        licences_due: one("SELECT COUNT(*) n FROM reg_fleet_drivers WHERE status = 'active' AND licence_expiry <= ?", addDays(t, 30))!.n,
      });
    });
    api.get('/fleet/trips', R, (req, res) => res.json(all(`SELECT t.*, v.reg_no, v.type vehicle_type, d.name driver FROM fleet_trips t JOIN vehicles v ON v.id = t.vehicle_id
      LEFT JOIN reg_fleet_drivers d ON d.id = t.driver_id WHERE (? = '' OR t.status = ?) ORDER BY t.id DESC LIMIT 300`, String(req.query.status ?? ''), String(req.query.status ?? ''))));
    api.post('/fleet/trips', W, (req, res) => res.json(openTrip(req.body ?? {}, who(req))));
    api.post('/fleet/trips/:id/close', W, (req, res) => res.json(closeTrip(pid(req), req.body ?? {}, who(req))));
    api.get('/fleet/fuel', R, (_req, res) => res.json(all('SELECT f.*, v.reg_no, v.type vehicle_type FROM fleet_fuel f JOIN vehicles v ON v.id = f.vehicle_id ORDER BY f.date DESC, f.id DESC LIMIT 300')));
    api.post('/fleet/fuel', W, (req, res) => res.json(recordFuel(req.body ?? {}, who(req))));
    api.get('/fleet/pnl', R, (req, res) => res.json(vehiclePnl(isoDate(req.query.from ?? addDays(today(), -30), 'From'), isoDate(req.query.to ?? today(), 'To'))));
  },
  dashboard() {
    const alerts: { level: string; text: string; link: string }[] = [];
    const t = today();
    const exp = all("SELECT d.doc_type, v.reg_no FROM reg_fleet_documents d JOIN vehicles v ON v.id = d.vehicle_id WHERE d.status = 'valid' AND d.expiry_date < ?", t);
    if (exp.length) alerts.push({ level: 'danger', text: `${exp.length} vehicle document(s) expired (${exp.slice(0, 2).map((x) => `${x.reg_no} ${x.doc_type}`).join('; ')}${exp.length > 2 ? '…' : ''}) — vehicles grounded`, link: '/fleet' });
    const flags = one('SELECT COUNT(*) n FROM fleet_fuel WHERE flags IS NOT NULL AND date >= ?', addDays(t, -7))!.n;
    if (flags) alerts.push({ level: 'warning', text: `${flags} suspicious fuel fill(s) this week (low km/L, odometer or tank anomalies)`, link: '/fleet' });
    const lic = one("SELECT COUNT(*) n FROM reg_fleet_drivers WHERE status = 'active' AND licence_expiry <= ?", addDays(t, 15))!.n;
    if (lic) alerts.push({ level: 'warning', text: `${lic} driver licence(s) expire within 15 days`, link: '/fleet' });
    return { alerts };
  },
  seed() {
    addDemoUser('fleet', 'Fleet Manager', 'fleet');
    const u = { username: 'fleet', role: 'fleet' };
    const T = today();
    const day = (n: number) => addDays(T, n);
    const at = (ago: number, fn: () => void) => { setClock(new Date(Date.now() - ago * 86400_000)); try { fn(); } finally { setClock(null); } };
    const own = all("SELECT * FROM vehicles WHERE ownership = 'Own' ORDER BY id");
    const names = ['Md. Abul Kalam', 'Md. Shahjahan Mia', 'Nurul Islam', 'Abdur Rahim', 'Jamal Uddin', 'Rafiqul Islam', 'Habibur Rahman', 'Kamal Hossain', 'Delwar Hossain', 'Sirajul Haque'];
    const drivers = own.map((v, i) => regCreate('fleet_drivers', { name: names[i % names.length], phone: `0181${String(1234567 + i * 7919).slice(0, 7)}`, licence_no: `CTG${String(410000 + i * 377)}HV`,
      licence_class: v.type === '6-wheel truck' ? 'Medium' : 'Heavy', licence_expiry: day(i === 2 ? 11 : i === 5 ? -3 : 200 + i * 40), vehicle_id: v.id, allowance_per_trip: v.type === 'Trailer' ? 1200 : 900 }, u));
    regStatus('fleet_drivers', drivers[5].id, 'retired', u); // licence lapsed; moved off duty
    const docTypes: [string, number][] = [['Fitness certificate', 365], ['Tax token', 365], ['Route permit', 365], ['Insurance', 365]];
    own.forEach((v, i) => docTypes.forEach(([doc_type], j) => {
      const exp = i === 1 && j === 0 ? -4 : i === 3 && j === 3 ? 9 : i === 6 && j === 1 ? 21 : 40 + ((i * 53 + j * 97) % 300);
      regCreate('fleet_documents', { vehicle_id: v.id, doc_type, doc_no: `${doc_type.split(' ')[0].toUpperCase()}-${v.id}-${j}`, issued_on: addDays(day(exp), -365), expiry_date: day(exp), fee: [4500, 9000, 3500, 28000][j], authority: j === 3 ? 'Insurer' : 'BRTA' }, u);
    }));
    // 30 days of trips and fuel. Vehicle 3 (index 2) shows a theft pattern; vehicle index 1 is grounded (fitness expired) for the last 4 days.
    const routes = Object.keys(ROUTES).filter((r) => !r.startsWith('Chattogram'));
    const odo = own.map((_, i) => 84000 + i * 23117);
    for (let ago = 30; ago >= 1; ago--) {
      own.forEach((v, i) => {
        if ((ago + i) % 3 !== 0 || (i === 1 && ago <= 4)) return;
        const route = routes[(ago + i * 2) % routes.length];
        const km = ROUTES[route] * 2 + ((ago * 7 + i * 3) % 18);
        const n = norm(v.type);
        const zoneRate = route.includes('Dhaka') || route.includes('Narayanganj') ? 2200 : route.includes('Bogura') ? 3400 : route.includes('Sylhet') ? 2600 : route.includes('Khulna') ? 3200 : 600;
        at(ago, () => {
          const fillL = r2((km / n.kmpl) * (i === 2 && ago < 14 ? 1.45 : 1 + ((ago % 5) - 2) / 100));
          const tr = openTrip({ vehicle_id: v.id, driver_id: drivers[i === 5 ? 0 : i].id, route, purpose: route.includes('port') ? 'Port (import scrap)' : route.includes('depot') ? 'Depot transfer' : 'Delivery',
            load_mt: Math.min(v.capacity_mt ?? 20, 18 + (i % 3) * 2), odo_out: odo[i], fuel_l: fillL, ref_doc: route.includes('port') ? 'LC import shuttle' : `DSP-${ago}${i}` }, u);
          odo[i] += km;
          closeTrip(tr.id, { odo_in: odo[i], tolls: route.includes('Dhaka') || route.includes('Narayanganj') ? 1450 : route.includes('Bogura') || route.includes('Sylhet') || route.includes('Khulna') ? 2100 : 250,
            allowance: drivers[i === 5 ? 0 : i].allowance_per_trip, other_exp: 300 + ((ago * i) % 4) * 150, rate_per_mt: zoneRate }, u);
          // Full-to-full top-up on return: litres replace what the trip burnt.
          recordFuel({ vehicle_id: v.id, litres: fillL, rate: 114, odometer: odo[i], station: i === 2 ? 'Padma Oil depot, Faujdarhat' : 'Own pump (Sitakunda)', card_no: `FC-${1000 + i}` }, u);
        });
      });
    }
    own.slice(0, 5).forEach((v, i) => at(25 - i * 4, () => {
      const j = regCreate('fleet_jobs', { vehicle_id: v.id, date: today(), job_type: ['Tyre change', 'Preventive service', 'Battery', 'Brake / suspension', 'Tyre retread'][i], odometer: odo[i] - 2000,
        parts_cost: [68000, 14500, 18500, 32000, 22000][i], labour_cost: [2500, 4000, 800, 6500, 1500][i], workshop: i === 3 ? 'Outside workshop' : 'In-house', tyre_serial: i === 0 || i === 4 ? `MRF-${77100 + i}` : null,
        tyre_position: i === 0 ? 'Rear L outer' : i === 4 ? 'Front R' : null, next_service_km: odo[i] + 8000, description: 'As per job card' }, u);
      if (i !== 4) regStatus('fleet_jobs', j.id, 'closed', u);
    }));
    at(9, () => regCreate('fleet_incidents', { vehicle_id: own[3].id, date: today(), type: 'Overload fine', driver_id: drivers[3].id, location: 'Daudkandi toll plaza', amount: 12000, description: 'Axle-load scale fine — 2.1 MT over' }, u));
    at(17, () => regCreate('fleet_incidents', { vehicle_id: own[0].id, date: today(), type: 'Traffic fine (case)', driver_id: drivers[0].id, location: 'Kanchpur', amount: 3000, description: 'Lane violation case' }, u));
  },
} satisfies ModuleDef;
