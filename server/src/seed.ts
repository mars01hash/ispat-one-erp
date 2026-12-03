// Demo dataset: "Meghna Demo Steel Mills Ltd." (fictional). Thirty days of history are replayed through
// the real services, so stock, ledgers, yields and documents are all internally consistent.
import { rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { db, migrate, insert, all, one, update, setClock, now, localDate, tx } from './db.ts';
import { hashPassword } from './auth.ts';
import * as S from './services.ts';

let s = 20261202;
const rnd = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
const pick = <T>(a: T[]) => a[Math.floor(rnd() * a.length)];
const between = (a: number, b: number) => a + rnd() * (b - a);
const r = (n: number, d = 0) => Math.round(n * 10 ** d) / 10 ** d;

const U = (username: string, role: string) => ({ username, role });
const gate = U('gate', 'gate'), wb = U('wb', 'weighbridge'), grader = U('grader', 'grader'), grader2 = U('grader2', 'grader');
const melt = U('melt', 'melt'), mill = U('mill', 'mill'), qc = U('qc', 'qc'), dodesk = U('dodesk', 'sales_admin');
const accounts = U('accounts', 'accounts'), dispatch = U('dispatch', 'dispatch'), planthead = U('planthead', 'plant_head');
const saleshead = U('saleshead', 'sales_head'), buyer = U('buyer', 'procurement');

function masters() {
  const users: [string, string, string, string?][] = [
    ['admin', 'System Administrator', 'admin'], ['md', 'Managing Director', 'md'], ['planthead', 'Plant Head', 'plant_head'],
    ['saleshead', 'Head of Sales', 'sales_head'], ['gate', 'Gate Officer', 'gate'], ['wb', 'Weighbridge Operator', 'weighbridge'],
    ['grader', 'Scrap Grader (Shift A)', 'grader'], ['grader2', 'Scrap Grader (Shift B)', 'grader'], ['buyer', 'Procurement Officer', 'procurement'],
    ['melt', 'Melt Shop In-charge', 'melt'], ['mill', 'Rolling Mill In-charge', 'mill'], ['qc', 'QC Engineer', 'qc'],
    ['dodesk', 'DO Desk Officer', 'sales_admin'], ['accounts', 'Accounts Officer', 'accounts'], ['dispatch', 'Dispatch Officer', 'dispatch'],
    ['auditor', 'Internal Auditor', 'auditor'],
  ];
  const pw = hashPassword('demo123');
  for (const [username, name, role] of users) insert('users', { username, name, role, password_hash: pw, plant: 'CTG' });

  const settings: Record<string, string> = {
    company_name: 'Meghna Demo Steel Mills Ltd.', company_name_bn: 'মেঘনা ডেমো স্টিল মিলস লিমিটেড',
    company_address: 'Plot 12, Baro Kumira, Sitakunda, Chattogram', company_bin: '000123456-0101', company_tin: '123456789012',
    vat_rate_pct: '15', dispatch_tolerance_pct: '0.5', weight_variance_pct: '1.0', grid_ef_kg_per_kwh: '0.62', brand: 'MEGHNA 500W',
  };
  for (const [key, value] of Object.entries(settings)) insert('settings', { key, value });

  insert('plants', { code: 'CTG', name: 'Sitakunda Plant', address: settings.company_address, bin: settings.company_bin });

  const zones = [
    ['DHK', 'Dhaka', 'ঢাকা', 2200], ['CTG', 'Chattogram', 'চট্টগ্রাম', 600], ['SYL', 'Sylhet', 'সিলেট', 2600], ['RAJ', 'Rajshahi', 'রাজশাহী', 3400],
    ['KHL', 'Khulna', 'খুলনা', 3200], ['BAR', 'Barishal', 'বরিশাল', 3000], ['RNG', 'Rangpur', 'রংপুর', 3800], ['MYM', 'Mymensingh', 'ময়মনসিংহ', 2800],
  ] as const;
  for (const [code, name, name_bn, freight_per_mt] of zones) insert('zones', { code, name, name_bn, freight_per_mt });

  const grades = [
    ['HMS1', 'HMS-1 (imported)', 0.93, 2, 52500], ['HMS2', 'HMS-2 (imported)', 0.9, 3, 49500], ['HMS8020', 'HMS 80:20', 0.91, 2.5, 51000],
    ['SHRED', 'Shredded scrap', 0.94, 1.5, 54500], ['PNS', 'Plate & Structural (P&S)', 0.94, 1.5, 53500], ['SHIP', 'Ship-breaking plate scrap', 0.95, 1, 55000],
    ['LOCAL', 'Local mixed scrap', 0.86, 5, 45000], ['DRI', 'DRI / sponge iron', 0.88, 1, 48000], ['PIG', 'Pig iron', 0.96, 0, 58000],
    ['RET', 'Return scrap (end cuts, miss-rolls)', 0.95, 0, 46000],
  ] as const;
  for (const [code, name, yield_factor, std_deduction_pct, rate_per_mt] of grades) insert('scrap_grades', { code, name, yield_factor, std_deduction_pct, rate_per_mt });

  // Indicative limits — confirm against the current standard and the client's BSTI licence during Design.
  insert('steel_grades', { code: 'B500DWR', standard: 'BDS ISO 6935-2:2016', c_max: 0.3, mn_max: 1.5, si_max: 0.55, s_max: 0.05, p_max: 0.05, cu_max: 0.4, cev_max: 0.5, ys_min: 500, ys_max: 650, ts_ys_min: 1.25, elong_min: 14, agt_min: 8 });
  insert('steel_grades', { code: 'B500CWR', standard: 'BDS ISO 6935-2:2016', c_max: 0.3, mn_max: 1.5, si_max: 0.55, s_max: 0.05, p_max: 0.05, cu_max: 0.4, cev_max: 0.5, ys_min: 500, ys_max: 650, ts_ys_min: 1.15, elong_min: 14, agt_min: 7.5 });
  insert('steel_grades', { code: 'B420DWR', standard: 'BDS ISO 6935-2:2016', c_max: 0.3, mn_max: 1.5, si_max: 0.55, s_max: 0.05, p_max: 0.05, cu_max: 0.4, cev_max: 0.5, ys_min: 420, ys_max: 545, ts_ys_min: 1.25, elong_min: 16, agt_min: 8 });

  const sizes: [number, number, number][] = [[8, 0.395, 420], [10, 0.617, 270], [12, 0.888, 188], [16, 1.58, 105], [20, 2.47, 68], [22, 2.98, 56], [25, 3.85, 43], [28, 4.83, 35], [32, 6.31, 26], [40, 9.86, 17]];
  for (const [size_mm, kg_per_m, pcs] of sizes)
    insert('products', { code: `TMT-B500DWR-${size_mm}`, name: `${size_mm} mm B500DWR TMT`, line: 'TMT', grade: 'B500DWR', size_mm, kg_per_m, length_m: 12, pcs_per_bundle: pcs, brand: settings.brand });

  const vendors = [
    ['V-001', 'Pacific Metals Trading LLC', 'Trader', 'Import (USA)'], ['V-002', 'Gulf Scrap FZE', 'Trader', 'Import (UAE)'],
    ['V-003', 'Kabir Ship Breaking Yard', 'Ship-breaker', 'Local'], ['V-004', 'Sitakunda Steel Recyclers', 'Ship-breaker', 'Local'],
    ['V-005', 'Al-Amin Scrap Traders', 'Trader', 'Local'], ['V-006', 'Nobin Metal Collectors', 'Collector', 'Local'],
    ['V-007', 'Bhai Bhai Iron Store', 'Collector', 'Local'], ['V-008', 'Bengal Sponge Iron Ltd.', 'Manufacturer', 'Local'],
  ];
  for (const [code, name, type, origin] of vendors) insert('vendors', { code, name, type, origin, phone: '01' + Math.floor(between(311111111, 999999999)), tin: String(Math.floor(between(1e11, 9e11))), bin: `00${Math.floor(between(1e6, 9e6))}-0101`, rating: r(between(3, 5), 1) });

  const districts: Record<string, string[]> = {
    DHK: ['Dhaka', 'Gazipur', 'Narayanganj', 'Savar', 'Tangail', 'Narsingdi', 'Faridpur', 'Manikganj'],
    CTG: ['Chattogram', "Cox's Bazar", 'Cumilla', 'Feni', 'Noakhali', 'Brahmanbaria', 'Chandpur', 'Lakshmipur'],
    SYL: ['Sylhet', 'Moulvibazar', 'Habiganj', 'Sunamganj'], RAJ: ['Rajshahi', 'Bogura', 'Pabna', 'Natore', 'Naogaon'],
    KHL: ['Khulna', 'Jashore', 'Kushtia', 'Satkhira', 'Jhenaidah'], BAR: ['Barishal', 'Patuakhali', 'Bhola', 'Pirojpur'],
    RNG: ['Rangpur', 'Dinajpur', 'Gaibandha', 'Kurigram', 'Nilphamari'], MYM: ['Mymensingh', 'Jamalpur', 'Netrokona', 'Sherpur'],
  };
  const first = ['Rahman', 'Bismillah', 'Madina', 'Al-Noor', 'Haque', 'Karim', 'Shapla', 'Padma', 'Jamuna', 'Ma Moni', 'Bhai Bhai', 'Rupali', 'Sonali', 'Babul', 'Nur', 'Islam', 'Mollah', 'Talukder', 'Chowdhury', 'Sikder', 'Mridha', 'Hossain', 'Sarkar', 'Bepari'];
  const second = ['Steel House', 'Traders', 'Rod Center', 'Iron Mart', 'Enterprise', 'Steel Corner', 'Hardware', 'Rod Ghar', 'Steel Point', 'Building Materials'];
  const zoneWeights = ['DHK', 'DHK', 'DHK', 'CTG', 'CTG', 'CTG', 'SYL', 'RAJ', 'KHL', 'BAR', 'RNG', 'MYM'];
  const used = new Set<string>();
  for (let i = 1; i <= 120; i++) {
    const zone = i <= 8 ? zones[i - 1][0] : pick(zoneWeights);
    let name: string;
    do name = `${pick(first)} ${pick(second)}`; while (used.has(name));
    used.add(name);
    const district = pick(districts[zone]);
    const credit = rnd() < 0.4 ? 0 : Math.round(between(10, 80)) * 100000;
    insert('customers', {
      code: `D-${String(i).padStart(4, '0')}`, name: `${name}, ${district}`, type: 'Dealer', zone, district, phone: '01' + Math.floor(between(311111111, 999999999)),
      credit_limit: credit, credit_days: credit ? pick([15, 30, 45]) : 0, security_deposit: credit ? credit * 0.2 : 100000, sales_officer: `SO-${zone}`, bin: rnd() < 0.7 ? `00${Math.floor(between(1e6, 9e6))}-0202` : null,
    });
  }
  const projects = [['P-0001', 'Padma Bridge Rail Link (Package 4)', 'DHK', 'Dhaka'], ['P-0002', 'Matarbari Coal Power Township', 'CTG', "Cox's Bazar"], ['P-0003', 'Bashundhara Residential Tower 7', 'DHK', 'Dhaka'], ['P-0004', 'Rangpur Medical College Extension', 'RNG', 'Rangpur']];
  for (const [code, name, zone, district] of projects) insert('customers', { code, name, type: 'Project', zone, district, credit_limit: 50000000, credit_days: 60, security_deposit: 0, sales_officer: 'KAM-01' });

  for (let i = 0; i < 40; i++) {
    const reg = `${pick(['CHATTA METRO-TA', 'CHATTA METRO-DA', 'DHAKA METRO-TA', 'CUMILLA-TA'])} ${Math.floor(between(11, 24))}-${Math.floor(between(1000, 9999))}`;
    if (one('SELECT id FROM vehicles WHERE reg_no = ?', reg)) continue;
    insert('vehicles', { reg_no: reg, type: pick(['10-wheel truck', '6-wheel truck', 'Trailer']), ownership: i < 8 ? 'Own' : 'Hired', transporter: i < 8 ? 'Meghna Transport' : pick(['Karnaphuli Transport', 'Rupsha Carriers', 'Dhaka-Ctg Movers']), std_tare_kg: Math.round(between(9500, 14500) / 10) * 10, capacity_mt: pick([18, 20, 25, 30]) });
  }
}

/** A wall-clock time (Asia/Dhaka) on the day `daysAgo` days before today. */
const atDay = (daysAgo: number, hour: number, minute = 0) => {
  const local = localDate(new Date(Date.now() - daysAgo * 86400_000));
  return new Date(`${local}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00+06:00`);
};

function publishPrices(bump: number) {
  const base: Record<number, number> = { 8: 91500, 10: 89500, 12: 88500, 16: 88000, 20: 88000, 22: 88200, 25: 88500, 28: 89000, 32: 89500, 40: 90500 };
  const items = [];
  for (const p of all('SELECT * FROM products'))
    for (const z of all('SELECT * FROM zones')) items.push({ product_id: p.id, zone: z.code, price_per_mt: base[p.size_mm] + bump + z.freight_per_mt });
  for (const it of items) insert('price_list', { ...it, effective_from: now().toISOString(), created_by: 'saleshead' });
}

function vehicle(excludeInside = true) {
  for (let i = 0; i < 50; i++) {
    const v = pick(all('SELECT reg_no FROM vehicles'));
    if (!excludeInside || !one("SELECT id FROM gate_entries WHERE vehicle_no = ? AND status != 'out'", v.reg_no)) return v.reg_no as string;
  }
  return `DHAKA METRO-TA ${Math.floor(between(11, 24))}-${Math.floor(between(1000, 9999))}`;
}

const VENDOR_GRADES: Record<string, [string, number][]> = {
  'V-001': [['HMS1', 70], ['HMS2', 30]], 'V-002': [['HMS8020', 60], ['SHRED', 40]], 'V-003': [['SHIP', 80], ['PNS', 20]], 'V-004': [['SHIP', 60], ['HMS1', 40]],
  'V-005': [['LOCAL', 70], ['HMS2', 30]], 'V-006': [['LOCAL', 100]], 'V-007': [['LOCAL', 60], ['PNS', 40]], 'V-008': [['DRI', 100]],
};

function scrapTruck(daysAgo: number, hour: number, opts: { stopAt?: 'in' | 'gross' | 'graded'; manualTare?: boolean; grd?: typeof grader } = {}) {
  setClock(atDay(daysAgo, hour, Math.floor(between(0, 50))));
  const v = pick(all('SELECT * FROM vendors'));
  const po = one("SELECT id FROM purchase_orders WHERE vendor_id = ? AND status = 'approved' ORDER BY id DESC", v.id);
  const ge = S.gateIn({ purpose: 'scrap', vehicle_no: vehicle(), driver: pick(['Md. Alamgir', 'Abdul Kader', 'Rafiqul Islam', 'Jamal Uddin', 'Shahidul Haque', 'Mizanur Rahman']), vendor_id: v.id, po_id: po?.id }, gate);
  update('gate_entries', ge.id, { supplier_weight_kg: Math.round(ge.sim_load_kg * (1 + between(0.002, v.type === 'Collector' ? 0.025 : 0.012))) });
  if (opts.stopAt === 'in') return ge;
  setClock(new Date(now().getTime() + between(8, 25) * 60000));
  S.captureWeighment(ge.id, 'WB-1', wb);
  if (opts.stopAt === 'gross') return ge;
  setClock(new Date(now().getTime() + between(30, 80) * 60000));
  const mix = VENDOR_GRADES[v.code];
  const g = opts.grd ?? (hour < 14 ? grader : grader2);
  const harsh = g.username === 'grader2' ? 1.0 : 0; // grader2 deducts more — shows up in the fraud radar
  S.gradeLoad(ge.id, {
    radiation_ok: true,
    lines: mix.map(([code, pct]) => ({ scrap_grade_id: one('SELECT id FROM scrap_grades WHERE code = ?', code)!.id, pct, moisture_pct: r(between(0, 1.5) + harsh * 0.6, 1), dust_pct: r(between(0.2, 1.5) + harsh * 0.5, 1), nonferrous_pct: r(between(0, 0.4), 1) })),
  }, g);
  if (opts.stopAt === 'graded') return ge;
  setClock(new Date(now().getTime() + between(10, 25) * 60000));
  if (opts.manualTare) {
    const w = S.manualWeighment(ge.id, Math.round(ge.sim_tare_kg / 10) * 10, 'Indicator display fault — weight read from printer slip', 'WB-1', wb);
    const a = one("SELECT id FROM approvals WHERE ref_table = 'weighments' AND ref_id = ?", w.id)!;
    S.decideApproval(a.id, 'approved', 'Checked printer slip', planthead);
  } else S.captureWeighment(ge.id, 'WB-1', wb);
  setClock(new Date(now().getTime() + between(5, 15) * 60000));
  S.gateOut(ge.id, gate);
  return ge;
}

function heat(daysAgo: number, hour: number, shift: string, offSpec = false) {
  setClock(atDay(daysAgo, hour, Math.floor(between(0, 50))));
  const stock = Object.fromEntries(all("SELECT ref_key, SUM(qty_in_kg - qty_out_kg) kg FROM stock_ledger WHERE kind IN ('scrap','return') GROUP BY ref_key").map((x) => [x.ref_key, x.kg]));
  // Charge mix: blend the metallurgical plan with what the yard actually holds (keeps bays from running dry).
  const plan: Record<string, number> = { HMS1: 0.3, HMS2: 0.16, SHIP: 0.12, HMS8020: 0.1, SHRED: 0.07, LOCAL: 0.1, PNS: 0.06, RET: 0.04, DRI: 0.05 };
  const total = between(44000, 47000);
  const usable = Object.fromEntries(Object.keys(plan).map((k) => [k, Math.max(0, (stock[k] ?? 0) - 500)]));
  const stockSum = Object.values(usable).reduce((a, b) => a + b, 0);
  if (stockSum < 30000) return null;
  const w = Object.fromEntries(Object.keys(plan).map((k) => [k, 0.5 * plan[k] + 0.5 * (usable[k] / stockSum)]));
  const wSum = Object.values(w).reduce((a, b) => a + b, 0);
  const charges = Object.keys(plan).map((code) => ({ code, kg: Math.min(usable[code], Math.round((total * w[code]) / wSum / 10) * 10) }));
  const metallic = charges.reduce((a, c) => a + c.kg, 0);
  if (metallic < 20000) return null;
  const liquid = Math.round((metallic * between(0.875, 0.905)) / 10) * 10;
  const billet = Math.round((liquid * between(0.965, 0.978)) / 10) * 10;
  const c = r(between(0.2, 0.26), 3), mn = r(between(0.72, 0.95), 3), cu = offSpec ? 0.46 : r(between(0.16, 0.33), 3);
  return S.createHeat({
    furnace: 'EAF-1', shift, crew: pick(['Crew-1', 'Crew-2', 'Crew-3']), grade: 'B500DWR',
    charges: charges.filter((x) => x.kg > 0).map((x) => ({ scrap_grade_id: one('SELECT id FROM scrap_grades WHERE code = ?', x.code)!.id, weight_kg: x.kg })),
    kwh: Math.round((liquid / 1000) * between(395, 450)), lrf_kwh: Math.round((liquid / 1000) * between(35, 48)), oxygen_nm3: Math.round((liquid / 1000) * between(28, 36)),
    electrode_kg: Math.round((liquid / 1000) * between(1.6, 2.1)), lime_kg: Math.round((liquid / 1000) * between(35, 45)), tap_temp: Math.round(between(1625, 1660)),
    liquid_kg: liquid, chem_c: c, chem_mn: mn, chem_si: r(between(0.18, 0.3), 3), chem_s: r(between(0.02, 0.04), 3), chem_p: r(between(0.02, 0.038), 3), chem_cu: cu,
    ccm_section: '150x150', billet_pcs: Math.round(billet / 1060), billet_kg: billet,
    delay_min: rnd() < 0.3 ? Math.round(between(10, 45)) : 0, delay_code: rnd() < 0.3 ? pick(['PW', 'E', 'M', 'RM']) : null,
  }, melt);
}

function rolling(daysAgo: number, hour: number, shift: string, size: number) {
  setClock(atDay(daysAgo, hour, Math.floor(between(0, 30))));
  const p = one('SELECT * FROM products WHERE size_mm = ?', size)!;
  const target = between(68000, 82000) * (size <= 10 ? 0.85 : 1);
  const lots = all("SELECT h.id, SUM(s.qty_in_kg - s.qty_out_kg) kg FROM stock_ledger s JOIN heats h ON h.heat_no = s.ref_key WHERE s.kind = 'billet' AND h.chem_ok = 1 GROUP BY h.id HAVING kg > 100 ORDER BY h.id");
  const inputs: { heat_id: number; weight_kg: number }[] = [];
  let need = target;
  for (const l of lots) {
    if (need <= 0) break;
    const take = Math.min(l.kg, need);
    inputs.push({ heat_id: l.id, weight_kg: Math.round(take) });
    need -= take;
  }
  if (!inputs.length) return null;
  const billet = inputs.reduce((a, i) => a + i.weight_kg, 0);
  return S.createRollingShift({
    mill: 'M1', shift, crew: pick(['Crew-A', 'Crew-B', 'Crew-C']), product_id: p.id, inputs, hot_charge_pct: Math.round(between(35, 70)),
    end_cut_kg: Math.round(billet * between(0.012, 0.018)), missroll_kg: Math.round(billet * (rnd() < 0.25 ? between(0.004, 0.012) : 0.001)),
    gas_nm3: Math.round((billet / 1000) * between(30, 38)), kwh: Math.round((billet / 1000) * between(95, 115)), rolling_hours: r(between(7, 7.8), 1),
    delay_min: Math.round(between(10, 60)), delay_code: pick(['RC', 'SC', 'CB', 'PW', 'M', 'E']),
  }, mill);
}

function testPending(daysAgo: number, hour: number) {
  setClock(atDay(daysAgo, hour, Math.floor(between(0, 50))));
  for (const g of all("SELECT b.heat_id, b.size_mm, AVG(b.actual_kg / (b.pcs * 12.0)) kgm FROM bundles b WHERE status = 'qc_hold' GROUP BY b.heat_id, b.size_mm")) {
    const ys = r(between(518, 598)), weak = rnd() < 0.02;
    S.recordQcTest({ heat_id: g.heat_id, size_mm: g.size_mm, ys, uts: r(ys * (weak ? between(1.18, 1.22) : between(1.26, 1.34))), elongation: r(between(16, 22), 1), agt: r(between(9, 12.5), 1), bend_ok: true, rebend_ok: true, kg_per_m: r(g.kgm, 3) }, qc);
    if (weak) {
      // Re-test on a fresh sample passes, as typically happens.
      const ys2 = r(between(525, 590));
      S.recordQcTest({ heat_id: g.heat_id, size_mm: g.size_mm, ys: ys2, uts: r(ys2 * between(1.27, 1.33)), elongation: r(between(16, 22), 1), agt: r(between(9, 12), 1), bend_ok: true, rebend_ok: true, kg_per_m: r(g.kgm, 3), remarks: 'Re-test' }, qc);
    }
  }
}

function dealerOrder(daysAgo: number, hour: number) {
  setClock(atDay(daysAgo, hour, Math.floor(between(0, 50))));
  const atp = all("SELECT size_mm, SUM(actual_kg)/1000.0 mt FROM bundles WHERE status = 'released' GROUP BY size_mm HAVING mt > 6");
  const reserved = Object.fromEntries(all("SELECT l.size_mm, SUM(l.qty_mt - l.lifted_mt) mt FROM do_lines l JOIN delivery_orders d ON d.id = l.do_id WHERE d.status IN ('approved','partially_lifted') GROUP BY l.size_mm").map((x) => [x.size_mm, x.mt]));
  const free = atp.map((a) => ({ ...a, mt: a.mt - (reserved[a.size_mm] ?? 0) })).filter((a) => a.mt > 6);
  if (!free.length) return null;
  const c = rnd() < 0.08 ? pick(all("SELECT * FROM customers WHERE type = 'Project'")) : pick(all("SELECT * FROM customers WHERE type = 'Dealer'"));
  const nLines = Math.min(free.length, rnd() < 0.5 ? 1 : 2);
  const lines = [];
  const chosen = [...free].sort(() => rnd() - 0.5).slice(0, nLines);
  for (const f of chosen) {
    // Dealers order in whole bundles; DO qty is rounded up to 0.1 MT so the last bundle always fits.
    const p = one('SELECT * FROM products WHERE size_mm = ?', f.size_mm)!;
    const bdl = (p.pcs_per_bundle * p.kg_per_m * p.length_m) / 1000;
    const n = Math.min(Math.floor((f.mt * 0.8) / bdl), Math.round(between(2, c.type === 'Project' ? 10 : 6)));
    if (n >= 1) lines.push({ product_id: p.id, qty_mt: Math.ceil(n * bdl * 10) / 10 });
  }
  const valid = lines;
  if (!valid.length) return null;
  // Cash dealers deposit in advance at a bank branch; DO desk records it, Accounts verifies.
  const pos = S.creditPosition(c.id);
  const value = valid.reduce((a, l) => a + l.qty_mt * (S.priceFor(l.product_id, c.zone) ?? 0), 0) * 1.15;
  if (value > pos.available) {
    const rc = S.createReceipt({ customer_id: c.id, amount: Math.ceil((value - pos.available) / 10000) * 10000 + (rnd() < 0.5 ? 50000 : 0), mode: pick(['Bank deposit', 'BEFTN', 'RTGS', 'Cheque']), bank: pick(['Islami Bank, Agrabad', 'Dutch-Bangla Bank, Motijheel', 'Sonali Bank, Laldighi', 'BRAC Bank, Gulshan', 'City Bank, Khatunganj']), reference: 'SLIP-' + Math.floor(between(100000, 999999)) }, dodesk);
    setClock(new Date(now().getTime() + between(15, 40) * 60000));
    S.verifyReceipt(rc!.id, true, accounts);
  }
  setClock(new Date(now().getTime() + between(5, 15) * 60000));
  return S.createDO({ customer_id: c.id, lines: valid }, dodesk);
}

function lift(doId: number, daysAgo: number, hour: number, opts: { stopAt?: 'tare' | 'loading' } = {}) {
  const fits = all('SELECT * FROM do_lines WHERE do_id = ?', doId).some((l) => {
    const b = one("SELECT MIN(actual_kg) k FROM bundles WHERE size_mm = ? AND status = 'released'", l.size_mm)!.k;
    return b && l.qty_mt - l.lifted_mt - b / 1000 >= -l.qty_mt * 0.004;
  });
  if (!fits) return null;
  setClock(atDay(daysAgo, hour, Math.floor(between(0, 50))));
  const d = S.allocateTruck({ do_id: doId, vehicle_no: vehicle(), driver: pick(['Md. Habib', 'Sohel Rana', 'Nurul Amin', 'Kamal Hossain', 'Ripon Mia']) }, dispatch)!;
  if (opts.stopAt === 'tare') return d;
  setClock(new Date(now().getTime() + between(10, 30) * 60000));
  S.captureWeighment(d.gate_entry_id, 'WB-2', wb);
  setClock(new Date(now().getTime() + between(25, 60) * 60000));
  let loaded = 0;
  for (const l of S.dispatchRemaining(d.id)) {
    let left = l.qty_mt - l.lifted_mt;
    for (const b of all("SELECT * FROM bundles WHERE size_mm = ? AND status = 'released' ORDER BY produced_at, id", l.size_mm)) {
      if (left - b.actual_kg / 1000 < -l.qty_mt * 0.004) break;
      if (loaded + b.actual_kg > 26000) break;
      S.loadBundle(d.id, b.bundle_no, dispatch);
      left -= b.actual_kg / 1000;
      loaded += b.actual_kg;
    }
  }
  if (opts.stopAt === 'loading') return d;
  if (!loaded) return d;
  S.finishLoading(d.id, dispatch);
  setClock(new Date(now().getTime() + between(5, 15) * 60000));
  S.captureWeighment(d.gate_entry_id, 'WB-2', wb);
  const after = one('SELECT * FROM dispatches WHERE id = ?', d.id)!;
  if (after.status === 'variance_hold') {
    const a = one("SELECT id FROM approvals WHERE ref_table = 'dispatches' AND ref_id = ? AND status = 'pending'", d.id)!;
    S.decideApproval(a.id, 'approved', 'Re-weighed bundles, within mill tolerance', planthead);
  }
  setClock(new Date(now().getTime() + between(10, 20) * 60000));
  S.gateOut(d.gate_entry_id, gate);
  return d;
}

export function seed() {
  migrate();
  const t0 = Date.now();
  try {
    tx(() => {
    masters();
    // Opening balances (cut-over day): yard survey of scrap stock.
    setClock(atDay(31, 7));
    publishPrices(0);
    const opening: Record<string, [number, number]> = { HMS1: [1400, 51800], HMS2: [700, 49000], SHIP: [500, 54500], HMS8020: [400, 50500], SHRED: [300, 54000], LOCAL: [350, 44500], RET: [150, 46000], DRI: [200, 47500], PNS: [150, 53000], PIG: [80, 57500] };
    for (const [code, [mt, rate]] of Object.entries(opening)) S.stockMove({ kind: code === 'RET' ? 'return' : 'scrap', ref_key: code, location: `Yard Bay ${code}`, in_kg: mt * 1000, rate, doc_type: 'OPENING', doc_no: 'OB/2026-27' });

    // Approved scrap POs (rate contracts) for the main suppliers.
    for (const code of ['V-001', 'V-002', 'V-003', 'V-004', 'V-005', 'V-008']) {
      const v = one('SELECT * FROM vendors WHERE code = ?', code)!;
      const po = S.createPO({ vendor_id: v.id, type: v.origin === 'Local' ? 'Local scrap' : 'Import scrap', lines: VENDOR_GRADES[code].map(([g]) => { const gr = one('SELECT * FROM scrap_grades WHERE code = ?', g)!; return { scrap_grade_id: gr.id, qty_mt: 3000, rate_per_mt: gr.rate_per_mt - 500 }; }) }, buyer)!;
      const a = one("SELECT id FROM approvals WHERE ref_table = 'purchase_orders' AND ref_id = ?", po.id)!;
      S.decideApproval(a.id, 'approved', 'Within budget', planthead);
    }

    const sizePlan = [[12, 16, 10], [12, 20, 25], [10, 12, 16], [8, 12, 16], [12, 16, 22], [10, 16, 20], [12, 25, 32], [16, 12, 28], [10, 12, 20], [12, 16, 40]];
    for (let d = 30; d >= 1; d--) {
      if (d === 10) { setClock(atDay(10, 5)); publishPrices(1000); }
      for (let i = 0; i < 12; i++) scrapTruck(d, 7 + Math.floor(i * 1.2), { manualTare: (d === 21 && i === 3) || (d === 6 && i === 7) });
      const shifts: [number, string][] = [[6, 'A'], [9, 'A'], [12, 'A'], [15, 'B'], [18, 'B'], [21, 'B']];
      shifts.forEach(([h, sh], i) => heat(d, h, sh, d === 12 && i === 2));
      const plan = sizePlan[d % sizePlan.length];
      rolling(d, 8, 'A', plan[0]);
      testPending(d, 11);
      rolling(d, 16, 'B', plan[1]);
      testPending(d, 19);
      rolling(d, 22, 'C', plan[2]);
      if (d <= 28) {
        const orders = [];
        for (let i = 0; i < 17; i++) { const o = dealerOrder(d, 8 + Math.floor(i * 0.7)); if (o) orders.push(o); }
        orders.forEach((o, i) => { if (o.status === 'approved') lift(o.id, d, 9 + Math.floor(i * 0.7)); });
      }
      // Lift yesterday's leftovers
      for (const o of all("SELECT id FROM delivery_orders WHERE status IN ('approved','partially_lifted') AND date < ? LIMIT 3", localDate(atDay(d, 12)))) lift(o.id, d, 21);
    }

    // ── Today: leave work in progress for a live demo ──
    const h = Number(new Date(Date.now() + 6 * 3600_000).toISOString().slice(11, 13));
    const nowH = Math.max(h, 1);
    const tHour = (back: number) => Math.max(0, nowH - back);
    heat(0, tHour(5), 'A');
    heat(0, tHour(3), 'A');
    rolling(0, tHour(4), 'A', 12);
    testPending(0, tHour(2));
    rolling(0, tHour(2), 'A', 16); // stays on QC hold
    for (let i = 0; i < 4; i++) scrapTruck(0, tHour(6 - i));
    scrapTruck(0, tHour(1), { stopAt: 'in' });
    scrapTruck(0, tHour(1), { stopAt: 'gross' });
    scrapTruck(0, tHour(2), { stopAt: 'graded' });
    const today: any[] = [];
    for (let i = 0; i < 5; i++) { const o = dealerOrder(0, tHour(5 - i)); if (o) today.push(o); }
    today.slice(0, 3).forEach((o, i) => o.status === 'approved' && lift(o.id, 0, tHour(4 - i)));
    if (today[3]?.status === 'approved') lift(today[3].id, 0, tHour(1), { stopAt: 'tare' });
    // Pending items for the approvals inbox and payment desk
    setClock(atDay(0, tHour(1), 10));
    const risky = one("SELECT * FROM customers WHERE type = 'Dealer' AND credit_limit > 0 ORDER BY credit_limit LIMIT 1")!;
    try {
      S.createDO({ customer_id: risky.id, lines: [{ product_id: one('SELECT id FROM products WHERE size_mm = 12')!.id, qty_mt: Math.ceil(risky.credit_limit / 80000) + 5 }], credit_reason: 'Festival season stock-up; dealer has 6-year clean payment record' }, dodesk);
    } catch { /* no override needed */ }
    for (let i = 0; i < 3; i++) S.createReceipt({ customer_id: pick(all("SELECT id FROM customers WHERE type = 'Dealer'")).id, amount: Math.round(between(5, 25)) * 100000, mode: 'Bank deposit', bank: pick(['Islami Bank, Agrabad', 'Sonali Bank, Laldighi', 'Pubali Bank, Jubilee Road']), reference: 'SLIP-' + Math.floor(between(100000, 999999)) }, dodesk);
    const v7 = one("SELECT * FROM vendors WHERE code = 'V-007'")!;
    S.createPO({ vendor_id: v7.id, type: 'Local scrap', remarks: 'Monthly local scrap call-off', lines: [{ scrap_grade_id: one("SELECT id FROM scrap_grades WHERE code='LOCAL'")!.id, qty_mt: 400, rate_per_mt: 50500 }] }, buyer);
    const inside = one("SELECT * FROM gate_entries WHERE purpose = 'scrap' AND status = 'in' ORDER BY id DESC");
    if (inside) S.manualWeighment(inside.id, Math.round((inside.sim_tare_kg + inside.sim_load_kg - 340) / 10) * 10, 'Truck overhanging the platform; indicator unstable', 'WB-1', wb);
    });
  } finally {
    setClock(null);
  }
  const c = (t: string) => one(`SELECT COUNT(*) n FROM ${t}`)!.n;
  console.log(`Seeded in ${((Date.now() - t0) / 1000).toFixed(1)} s: ${c('heats')} heats, ${c('bundles')} bundles, ${c('scrap_receipts')} scrap receipts, ${c('delivery_orders')} DOs, ${c('dispatches')} dispatches, ${c('audit_log')} audit entries.`);
}

if (import.meta.main || process.argv[1]?.endsWith('seed.ts')) {
  const file = process.env.ISPAT_DB ?? resolve(import.meta.dirname, '../data/ispatone.db');
  db.close();
  for (const f of [file, file + '-wal', file + '-shm']) rmSync(f, { force: true });
  console.log('Database reset. Run `npm start` to rebuild it with fresh demo data (core + all modules).');
}
