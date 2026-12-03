// Module 38 — IspatOne Intelligence.
//  • Ask IspatOne: English / বাংলা questions → deterministic intent parser → executor over core data, with the
//    asker's permissions checked per intent. Parsers are pluggable (PARSERS) so an LLM-backed parser can be put in
//    front of the rule parser later; executors stay deterministic and permission-checked.
//  • Demand forecast by size and zone: deseasonalised moving average × seasonal index × event factor, with a
//    rolling-origin backtest.
//  • Anomaly detection: robust z-score (median / MAD) and IQR fences on weighments, grader deductions, kWh/MT,
//    electrode and gas consumption, and dealer lifting drop-off.
//  • Smart alerts for the executive dashboard, and a simulated Live Plant feed (until PLC/SCADA is connected).
import type { Request } from 'express';
import type { ModuleDef } from '../modules.ts';
import { all, one, insert, run, audit, nowIso, today, AppError, type Row } from '../db.ts';
import { allow, can } from '../auth.ts';
import { U, r2, r1, num, isDate, addDays, daysAgo } from './customer-lib.ts';

/* ═════════════════════════ Ask IspatOne ═════════════════════════ */

export interface Period { from: string; to: string; label: string; label_bn: string }
export interface ParsedQuery {
  intent: string; lang: 'en' | 'bn'; normalized: string; period: Period | null; compare: Period | null;
  furnace?: string; zone?: string; district?: string; n?: number; days?: number; size?: number; order?: 'top' | 'bottom';
}
export interface IntentParser { name: string; parse(q: string, ctx: { today: string }): ParsedQuery | null }

const BN_DIGITS = '০১২৩৪৫৬৭৮৯';
export const toAsciiDigits = (s: string) => s.replace(/[০-৯]/g, (c) => String(BN_DIGITS.indexOf(c)));
const toBnDigits = (s: string) => s.replace(/\d/g, (d) => BN_DIGITS[+d]);

/** Bangla → canonical English tokens (applied longest-first). */
const BN_LEXICON: Record<string, string> = {
  'গত সপ্তাহ': ' last week ', 'এই সপ্তাহ': ' this week ', 'চলতি সপ্তাহ': ' this week ', 'এ সপ্তাহ': ' this week ',
  'গত মাস': ' last month ', 'এই মাস': ' this month ', 'চলতি মাস': ' this month ', 'এ মাস': ' this month ',
  'গতকাল': ' yesterday ', 'আজকে': ' today ', 'আজ': ' today ', 'গত': ' last ', 'থেকে': ' to ', 'পর্যন্ত': ' ',
  'উৎপাদন': ' production ', 'প্রোডাকশন': ' production ', 'রড উৎপাদন': ' production ',
  'গড় বিক্রয় মূল্য': ' realisation ', 'গড় দাম': ' realisation ', 'রিয়ালাইজেশন': ' realisation ', 'প্রতি টন দাম': ' realisation ', 'টন প্রতি দাম': ' realisation ',
  'বিক্রয়': ' sales ', 'বিক্রি': ' sales ', 'সেল': ' sales ', 'ডেলিভারি': ' sales ',
  'আদায়': ' collection ', 'কালেকশন': ' collection ', 'জমা': ' collection ',
  'বিদ্যুৎ': ' kwh ', 'কিলোওয়াট': ' kwh ', 'ইউনিট': ' kwh ', 'টন প্রতি': ' per tonne ', 'প্রতি টন': ' per tonne ', 'তুলনায়': ' vs ', 'তুলনা': ' vs ', 'বনাম': ' vs ',
  'ফার্নেস': ' furnace ', 'চুল্লি': ' furnace ',
  'ডিলার': ' dealer ', 'শীর্ষ': ' top ', 'সেরা': ' top ', 'সবচেয়ে বেশি': ' top ', 'সবচেয়ে কম': ' bottom ', 'নিচের': ' bottom ', 'কম উত্তোলন': ' bottom ',
  'বকেয়া': ' overdue ', 'দিনের বেশি': ' days more ', 'দিনের': ' days ', 'দিন': ' days ', 'বেশি': ' more ',
  'জোন': ' zone ', 'অঞ্চল': ' zone ', 'জেলা': ' district ',
  'খোলা ডিও': ' open do ', 'ওপেন ডিও': ' open do ', 'বাকি ডিও': ' open do ', 'অপেক্ষমাণ ডিও': ' open do ', 'ডিও': ' do ',
  'স্ক্র্যাপ': ' scrap ', 'মজুদ': ' stock ', 'স্টক': ' stock ', 'সাইজ': ' size ', 'মিমি': ' mm ', 'রড': ' rebar ',
  'ইল্ড': ' yield ', 'ফলন': ' yield ',
  'কুমিল্লা': ' cumilla ', 'চট্টগ্রাম': ' chattogram ', 'ঢাকা': ' dhaka ', 'সিলেট': ' sylhet ', 'রাজশাহী': ' rajshahi ', 'খুলনা': ' khulna ',
  'বরিশাল': ' barishal ', 'রংপুর': ' rangpur ', 'ময়মনসিংহ': ' mymensingh ', 'গাজীপুর': ' gazipur ', 'নারায়ণগঞ্জ': ' narayanganj ', 'ফেনী': ' feni ',
  'নোয়াখালী': ' noakhali ', 'বগুড়া': ' bogura ', 'যশোর': ' jashore ', 'কক্সবাজার': " cox's bazar ", 'টাঙ্গাইল': ' tangail ', 'সাভার': ' savar ', 'দিনাজপুর': ' dinajpur ',
  'পাবনা': ' pabna ', 'কুষ্টিয়া': ' kushtia ', 'চাঁদপুর': ' chandpur ', 'ব্রাহ্মণবাড়িয়া': ' brahmanbaria ', 'মৌলভীবাজার': ' moulvibazar ', 'হবিগঞ্জ': ' habiganj ',
};
const BN_KEYS = Object.keys(BN_LEXICON).sort((a, b) => b.length - a.length);

export function normalize(q: string) {
  let s = toAsciiDigits(q).toLowerCase();
  for (const k of BN_KEYS) s = s.split(k).join(BN_LEXICON[k]);
  return s.replace(/[?!,।;:]/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Bangladesh's week starts on Saturday. */
function weekStart(d: string) {
  const dow = new Date(d + 'T00:00:00Z').getUTCDay(); // 0 Sun … 6 Sat
  return addDays(d, -((dow + 1) % 7));
}
const monthStart = (d: string) => d.slice(0, 8) + '01';
const prevMonth = (d: string) => { const t = new Date(monthStart(d) + 'T00:00:00Z'); t.setUTCMonth(t.getUTCMonth() - 1); return t.toISOString().slice(0, 10); };
const monthEnd = (d: string) => { const t = new Date(monthStart(d) + 'T00:00:00Z'); t.setUTCMonth(t.getUTCMonth() + 1); t.setUTCDate(0); return t.toISOString().slice(0, 10); };

/** All period phrases in the text, in order of appearance. */
export function findPeriods(s: string, t: string): (Period & { at: number })[] {
  const out: (Period & { at: number })[] = [];
  const add = (re: RegExp, f: (m: RegExpExecArray) => Period) => { let m: RegExpExecArray | null; const g = new RegExp(re.source, 'g'); while ((m = g.exec(s))) out.push({ ...f(m), at: m.index }); };
  add(/\btoday\b/, () => ({ from: t, to: t, label: 'today', label_bn: 'আজ' }));
  add(/\byesterday\b/, () => ({ from: addDays(t, -1), to: addDays(t, -1), label: 'yesterday', label_bn: 'গতকাল' }));
  add(/\b(this week|week to date|wtd)\b/, () => ({ from: weekStart(t), to: t, label: 'this week', label_bn: 'এই সপ্তাহ' }));
  add(/\b(last|previous) week\b/, () => ({ from: addDays(weekStart(t), -7), to: addDays(weekStart(t), -1), label: 'last week', label_bn: 'গত সপ্তাহ' }));
  add(/\b(this month|month to date|mtd)\b/, () => ({ from: monthStart(t), to: t, label: 'this month', label_bn: 'এই মাস' }));
  add(/\b(last|previous) month\b/, () => ({ from: prevMonth(t), to: monthEnd(prevMonth(t)), label: 'last month', label_bn: 'গত মাস' }));
  add(/\b(last|past) (\d{1,3}) days\b/, (m) => ({ from: addDays(t, -Number(m[2]) + 1), to: t, label: `last ${m[2]} days`, label_bn: `গত ${toBnDigits(m[2])} দিন` }));
  // explicit ISO dates: a pair is a range, a single one is that day
  const dates = [...s.matchAll(/\b(\d{4}-\d{2}-\d{2})\b/g)].filter((m) => isDate(m[1]));
  if (dates.length >= 2) {
    const [a, b] = [dates[0][1], dates[1][1]].sort();
    out.push({ from: a, to: b, label: `${a} to ${b}`, label_bn: `${toBnDigits(a)} থেকে ${toBnDigits(b)}`, at: dates[0].index! });
  } else if (dates.length === 1) out.push({ from: dates[0][1], to: dates[0][1], label: dates[0][1], label_bn: toBnDigits(dates[0][1]), at: dates[0].index! });
  return out.sort((a, b) => a.at - b.at);
}

const INTENTS: [string, RegExp][] = [
  ['kwh_per_mt', /\b(kwh|power consumption|energy|electricity|specific power|units? per)\b/],
  ['overdue_dealers', /\b(overdue|outstanding|dues?|receivable|ageing|aging)\b/],
  ['open_dos', /\b(open|pending|unlifted) (do|dos|delivery orders?)\b|\bopen do\b/],
  ['dealer_rank', /\b(top|bottom|best|worst|lowest|highest|least)\b.*\bdealers?\b|\bdealers?\b.*\b(top|bottom|lifting|ranking)\b|\bdealer\b/],
  ['scrap_stock', /\bscrap\b/],
  ['stock_by_size', /\b(stock|inventory|fg|finished goods|atp)\b/],
  ['yield', /\byield\b/],
  ['realisation', /\b(realisation|realization|average price|avg price|price per (mt|tonne|ton)|net price)\b/],
  ['collection', /\b(collection|collected|deposits?|receipts?)\b/],
  ['sales', /\b(sales|sold|sell|dispatch(ed|es)?|lifting|lifted|delivered)\b/],
  ['production', /\b(production|produced|produce|output|rebar made|melt(ed)?|heats?|billets?)\b/],
];

export const ruleParser: IntentParser = {
  name: 'rules',
  parse(q, ctx) {
    const lang: 'en' | 'bn' = /[ঀ-৿]/.test(q) ? 'bn' : 'en';
    const s = normalize(q);
    const hit = INTENTS.find(([, re]) => re.test(s));
    if (!hit) return null;
    const intent = hit[0];
    const periods = findPeriods(s, ctx.today);
    const pq: ParsedQuery = { intent, lang, normalized: s, period: periods[0] ?? null, compare: /\b(vs|versus|compared?|against)\b/.test(s) && periods[1] ? periods[1] : null };
    const fm = /\b(?:eaf|furnace|e)[\s-]?(\d)\b/.exec(s);
    if (fm) pq.furnace = `EAF-${fm[1]}`;
    const nm = /\b(?:top|bottom|best|worst)\s+(\d{1,3})\b/.exec(s) ?? /\b(\d{1,3})\s+dealers?\b/.exec(s);
    if (nm) pq.n = Math.min(50, Number(nm[1]));
    pq.order = /\b(bottom|worst|lowest|least)\b/.test(s) ? 'bottom' : 'top';
    const dm = /(?:more than|over|above|>|beyond)\s*(\d{1,3})\s*days?\b/.exec(s) ?? /\b(\d{1,3})\s*days?\s*(?:more|plus|\+)/.exec(s) ?? (intent === 'overdue_dealers' ? /\b(\d{1,3})\s*days?\b/.exec(s) : null);
    if (dm) pq.days = Number(dm[1]);
    const sm = /\b(\d{1,2})\s*mm\b/.exec(s);
    if (sm) pq.size = Number(sm[1]);
    // zone / district
    for (const z of all('SELECT code, name, name_bn FROM zones')) {
      if (new RegExp(`\\b(${z.code.toLowerCase()}|${z.name.toLowerCase()})\\b`).test(s) && /\bzone\b/.test(s)) { pq.zone = z.code; break; }
    }
    if (!pq.zone) {
      const districts = all('SELECT DISTINCT district FROM customers WHERE district IS NOT NULL').map((d) => d.district as string).sort((a, b) => b.length - a.length);
      const d = districts.find((x) => s.includes(x.toLowerCase()));
      if (d) pq.district = d;
      else for (const z of all('SELECT code, name FROM zones')) if (new RegExp(`\\b${z.name.toLowerCase()}\\b`).test(s)) { pq.zone = z.code; break; }
    }
    return pq;
  },
};

/** Parsers tried in order. An LLM-backed parser producing the same ParsedQuery can be unshifted here. */
export const PARSERS: IntentParser[] = [ruleParser];
export function parseQuestion(q: string, todayStr = today()): ParsedQuery | null {
  for (const p of PARSERS) { const r = p.parse(q, { today: todayStr }); if (r) return r; }
  return null;
}

/** Which core screens a user must be able to read for each intent (any one is enough). */
export const INTENT_ACCESS: Record<string, string[]> = {
  production: ['melt', 'rolling'], sales: ['sales', 'dispatch'], collection: ['payments', 'finance'], kwh_per_mt: ['melt'],
  dealer_rank: ['sales'], overdue_dealers: ['finance', 'sales'], stock_by_size: ['inventory', 'sales'], scrap_stock: ['inventory', 'yard', 'melt'],
  yield: ['melt', 'rolling'], realisation: ['sales', 'finance'], open_dos: ['sales', 'dispatch'],
};
const INTENT_LABEL: Record<string, [string, string]> = {
  production: ['production', 'উৎপাদন'], sales: ['sales', 'বিক্রয়'], collection: ['collections', 'আদায়'], kwh_per_mt: ['melt-shop energy', 'মেল্ট শপের বিদ্যুৎ'],
  dealer_rank: ['dealer lifting', 'ডিলার উত্তোলন'], overdue_dealers: ['receivables', 'বকেয়া'], stock_by_size: ['finished-goods stock', 'রড মজুদ'], scrap_stock: ['scrap stock', 'স্ক্র্যাপ মজুদ'],
  yield: ['yields', 'ইল্ড'], realisation: ['price realisation', 'গড় বিক্রয় মূল্য'], open_dos: ['open DOs', 'খোলা ডিও'],
};

const fmt = (n: number | null | undefined, d = 0) => (n == null || Number.isNaN(n) ? '—' : Number(n).toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d }));
const tkS = (n: number) => (Math.abs(n) >= 1e7 ? `৳${fmt(n / 1e7, 2)} Cr` : Math.abs(n) >= 1e5 ? `৳${fmt(n / 1e5, 1)} L` : `৳${fmt(n)}`);
const tkB = (n: number) => (Math.abs(n) >= 1e7 ? `৳${toBnDigits(fmt(n / 1e7, 2))} কোটি` : Math.abs(n) >= 1e5 ? `৳${toBnDigits(fmt(n / 1e5, 1))} লাখ` : `৳${toBnDigits(fmt(n))}`);
const B = (n: number | null | undefined, d = 0) => toBnDigits(fmt(n, d));

export interface Answer {
  ok: boolean; intent?: string; lang: 'en' | 'bn'; text: string; text_en?: string; text_bn?: string; period?: Period | null; compare?: Period | null;
  table?: { columns: { k: string; label: string; num?: boolean }[]; rows: Row[] }; chart?: { xKey: string; series: { key: string; label: string; color: string }[]; data: Row[]; unit?: string };
  link?: string; parsed?: ParsedQuery; suggestions?: string[];
}
const C1 = '#0f2a44', C2 = '#f26b1d', C3 = '#1e9e5a';

const days = (p: Period) => { const out: string[] = []; for (let d = p.from; d <= p.to && out.length < 62; d = addDays(d, 1)) out.push(d); return out; };
const heatSum = (p: Period, furnace?: string) => one(`SELECT COUNT(*) heats, COALESCE(SUM(liquid_kg),0) liquid, COALESCE(SUM(billet_kg),0) billet, COALESCE(SUM(metallic_charge_kg),0) metallic,
  COALESCE(SUM(kwh + COALESCE(lrf_kwh,0)),0) kwh FROM heats WHERE date BETWEEN ? AND ? AND (? IS NULL OR furnace = ?)`, p.from, p.to, furnace ?? null, furnace ?? null)!;
const rollSum = (p: Period) => one('SELECT COUNT(*) shifts, COALESCE(SUM(fg_kg),0) fg, COALESCE(SUM(billet_kg),0) billet FROM rolling_shifts WHERE date BETWEEN ? AND ?', p.from, p.to)!;
const salesSum = (p: Period) => one("SELECT COUNT(*) trucks, COALESCE(SUM(net_kg),0) kg, COALESCE(SUM(amount),0) amount FROM dispatches WHERE status = 'completed' AND date BETWEEN ? AND ?", p.from, p.to)!;

type Exec = (q: ParsedQuery) => Omit<Answer, 'ok' | 'lang' | 'text'>;
const EXEC: Record<string, Exec> = {
  production(q) {
    const p = q.period!, h = heatSum(p), r = rollSum(p);
    const cmp = q.compare ? { h: heatSum(q.compare), r: rollSum(q.compare) } : null;
    let en = `Production ${p.label}: ${fmt(r.fg / 1000, 1)} MT rebar from ${r.shifts} rolling shift(s); ${h.heats} heat(s) gave ${fmt(h.liquid / 1000, 1)} MT liquid steel and ${fmt(h.billet / 1000, 1)} MT billets.`;
    let bn = `${p.label_bn} উৎপাদন: ${B(r.fg / 1000, 1)} টন রড (${B(r.shifts)}টি রোলিং শিফট); ${B(h.heats)}টি হিটে ${B(h.liquid / 1000, 1)} টন তরল ইস্পাত ও ${B(h.billet / 1000, 1)} টন বিলেট।`;
    if (cmp) { const d = cmp.r.fg ? ((r.fg - cmp.r.fg) / cmp.r.fg) * 100 : null; en += ` ${q.compare!.label}: ${fmt(cmp.r.fg / 1000, 1)} MT rebar${d != null ? ` (${d >= 0 ? '+' : ''}${fmt(d, 1)}%)` : ''}.`; bn += ` ${q.compare!.label_bn}: ${B(cmp.r.fg / 1000, 1)} টন রড।`; }
    const data = days(p).map((d) => { const dp = { from: d, to: d, label: d, label_bn: d }; return { date: d.slice(5), rebar: r2(rollSum(dp).fg / 1000), billet: r2(heatSum(dp).billet / 1000) }; });
    return { text_en: en, text_bn: bn, link: '/rolling', chart: data.length > 1 ? { xKey: 'date', series: [{ key: 'rebar', label: 'Rebar MT', color: C2 }, { key: 'billet', label: 'Billet MT', color: C1 }], data, unit: 'MT' } : undefined,
      table: { columns: [{ k: 'k', label: 'Measure' }, { k: 'v', label: p.label, num: true }, ...(cmp ? [{ k: 'c', label: q.compare!.label, num: true }] : [])], rows: [
        { k: 'Heats', v: h.heats, c: cmp?.h.heats }, { k: 'Liquid steel (MT)', v: r2(h.liquid / 1000), c: cmp && r2(cmp.h.liquid / 1000) }, { k: 'Billets (MT)', v: r2(h.billet / 1000), c: cmp && r2(cmp.h.billet / 1000) }, { k: 'Rebar (MT)', v: r2(r.fg / 1000), c: cmp && r2(cmp.r.fg / 1000) },
      ] } };
  },
  sales(q) {
    const p = q.period!, s = salesSum(p), cmp = q.compare ? salesSum(q.compare) : null;
    const zones = all(`SELECT o.zone, ROUND(SUM(d.net_kg)/1000.0, 2) mt, ROUND(SUM(d.amount), 0) amount, COUNT(*) trucks FROM dispatches d JOIN delivery_orders o ON o.id = d.do_id
      WHERE d.status = 'completed' AND d.date BETWEEN ? AND ? GROUP BY o.zone ORDER BY mt DESC`, p.from, p.to);
    let en = `Sales ${p.label}: ${fmt(s.kg / 1000, 1)} MT in ${s.trucks} truck(s), value ${tkS(s.amount)} (ex-VAT).`;
    let bn = `${p.label_bn} বিক্রয়: ${B(s.kg / 1000, 1)} টন, ${B(s.trucks)}টি ট্রাক, মূল্য ${tkB(s.amount)} (ভ্যাট ছাড়া)।`;
    if (cmp) { const d = cmp.kg ? ((s.kg - cmp.kg) / cmp.kg) * 100 : null; en += ` ${q.compare!.label}: ${fmt(cmp.kg / 1000, 1)} MT${d != null ? ` (${d >= 0 ? '+' : ''}${fmt(d, 1)}%)` : ''}.`; bn += ` ${q.compare!.label_bn}: ${B(cmp.kg / 1000, 1)} টন।`; }
    const data = days(p).map((d) => ({ date: d.slice(5), mt: r2(salesSum({ from: d, to: d, label: '', label_bn: '' }).kg / 1000) }));
    return { text_en: en, text_bn: bn, link: '/sales', chart: data.length > 1 ? { xKey: 'date', series: [{ key: 'mt', label: 'Sales MT', color: C2 }], data, unit: 'MT' } : undefined,
      table: { columns: [{ k: 'zone', label: 'Zone' }, { k: 'mt', label: 'MT', num: true }, { k: 'trucks', label: 'Trucks', num: true }, { k: 'amount', label: 'Value ৳', num: true }], rows: zones } };
  },
  collection(q) {
    const p = q.period!;
    const r = one("SELECT COUNT(*) n, COALESCE(SUM(amount),0) a FROM receipts WHERE status = 'verified' AND date BETWEEN ? AND ?", p.from, p.to)!;
    const pend = one("SELECT COUNT(*) n, COALESCE(SUM(amount),0) a FROM receipts WHERE status = 'pending'")!;
    const cmp = q.compare ? one("SELECT COALESCE(SUM(amount),0) a FROM receipts WHERE status = 'verified' AND date BETWEEN ? AND ?", q.compare.from, q.compare.to)!.a : null;
    const byBank = all("SELECT COALESCE(bank, mode) bank, COUNT(*) n, ROUND(SUM(amount)) amount FROM receipts WHERE status = 'verified' AND date BETWEEN ? AND ? GROUP BY COALESCE(bank, mode) ORDER BY amount DESC", p.from, p.to);
    const en = `Verified collections ${p.label}: ${tkS(r.a)} from ${r.n} deposit(s).${cmp != null ? ` ${q.compare!.label}: ${tkS(cmp)}.` : ''} ${pend.n} deposit(s) worth ${tkS(pend.a)} are awaiting verification.`;
    const bn = `${p.label_bn} যাচাইকৃত আদায়: ${tkB(r.a)} (${B(r.n)}টি জমা)।${cmp != null ? ` ${q.compare!.label_bn}: ${tkB(cmp)}।` : ''} ${B(pend.n)}টি জমা (${tkB(pend.a)}) যাচাইয়ের অপেক্ষায়।`;
    return { text_en: en, text_bn: bn, link: '/payments', table: { columns: [{ k: 'bank', label: 'Bank / mode' }, { k: 'n', label: 'Deposits', num: true }, { k: 'amount', label: 'Amount ৳', num: true }], rows: byBank } };
  },
  kwh_per_mt(q) {
    const p = q.period!, f = q.furnace;
    const furnaces = f ? [f] : all('SELECT DISTINCT furnace FROM heats ORDER BY furnace').map((x) => x.furnace as string);
    const rate = (h: Row) => (h.liquid ? h.kwh / (h.liquid / 1000) : null);
    const rows = furnaces.map((fu) => { const a = heatSum(p, fu), b = q.compare ? heatSum(q.compare, fu) : null; const ra = rate(a), rb = b ? rate(b) : null; return { furnace: fu, heats: a.heats, kwh_per_mt: ra && r1(ra), compare: rb && r1(rb), change_pct: ra && rb ? r1(((ra - rb) / rb) * 100) : null }; });
    if (f && !rows[0].heats && !(q.compare && heatSum(q.compare, f).heats)) {
      const known = all('SELECT DISTINCT furnace FROM heats').map((x) => x.furnace).join(', ');
      return { text_en: `No heats found for ${f} ${p.label}. Furnaces on record: ${known || 'none'}.`, text_bn: `${p.label_bn} ${f}-এর কোনো হিট পাওয়া যায়নি। রেকর্ডে আছে: ${known || 'কোনোটি নয়'}।`, link: '/melt' };
    }
    const lead = rows[0];
    let en = `${lead.furnace} specific power ${p.label}: ${fmt(lead.kwh_per_mt, 0)} kWh/MT liquid steel over ${lead.heats} heat(s) (EAF + LRF).`;
    let bn = `${p.label_bn} ${lead.furnace}-এর বিদ্যুৎ খরচ: টন প্রতি ${B(lead.kwh_per_mt, 0)} কিলোওয়াট-ঘণ্টা (${B(lead.heats)}টি হিট, EAF + LRF)।`;
    if (q.compare && lead.compare != null) {
      en += ` ${q.compare.label}: ${fmt(lead.compare, 0)} kWh/MT — ${lead.change_pct! > 0 ? 'up' : 'down'} ${fmt(Math.abs(lead.change_pct!), 1)}%.`;
      bn += ` ${q.compare.label_bn}: ${B(lead.compare, 0)} — ${B(Math.abs(lead.change_pct!), 1)}% ${lead.change_pct! > 0 ? 'বেশি' : 'কম'}।`;
    }
    const data = days(p).map((d) => { const h = heatSum({ from: d, to: d, label: '', label_bn: '' }, f); return { date: d.slice(5), kwh: h.liquid ? r1(h.kwh / (h.liquid / 1000)) : 0 }; });
    return { text_en: en, text_bn: bn, link: '/melt', chart: data.length > 1 ? { xKey: 'date', series: [{ key: 'kwh', label: 'kWh/MT', color: C1 }], data, unit: 'kWh/MT' } : undefined,
      table: { columns: [{ k: 'furnace', label: 'Furnace' }, { k: 'heats', label: 'Heats', num: true }, { k: 'kwh_per_mt', label: `kWh/MT ${p.label}`, num: true }, ...(q.compare ? [{ k: 'compare', label: `kWh/MT ${q.compare.label}`, num: true }, { k: 'change_pct', label: 'Change %', num: true }] : [])], rows } };
  },
  dealer_rank(q) {
    const p = q.period!, n = q.n ?? 5, bottom = q.order === 'bottom';
    const zoneCond = q.zone ? 'AND c.zone = ?' : q.district ? 'AND c.district = ?' : '';
    const zp = q.zone ?? q.district;
    const rows = all(`SELECT c.code, c.name, c.zone, c.district,
        ROUND(COALESCE((SELECT SUM(d.net_kg) FROM dispatches d JOIN delivery_orders o ON o.id = d.do_id WHERE o.customer_id = c.id AND d.status = 'completed' AND d.date BETWEEN ? AND ?),0)/1000.0, 2) mt,
        (SELECT MAX(d.date) FROM dispatches d JOIN delivery_orders o ON o.id = d.do_id WHERE o.customer_id = c.id AND d.status = 'completed') last_lifting
      FROM customers c WHERE c.type = 'Dealer' AND c.active = 1 ${zoneCond}
        AND EXISTS (SELECT 1 FROM delivery_orders o WHERE o.customer_id = c.id AND o.date >= ?)
      ORDER BY mt ${bottom ? 'ASC' : 'DESC'}, c.name LIMIT ?`, p.from, p.to, ...(zp ? [zp] : []), addDays(p.from, -90), n);
    const where = q.zone ? ` in ${q.zone} zone` : q.district ? ` in ${q.district}` : '';
    const en = rows.length ? `${bottom ? 'Bottom' : 'Top'} ${rows.length} dealers by lifting ${p.label}${where}: ${rows.slice(0, 3).map((r) => `${r.name} (${fmt(r.mt, 1)} MT)`).join(', ')}${rows.length > 3 ? '…' : ''}.` : `No active dealers${where}.`;
    const bn = rows.length ? `${p.label_bn} উত্তোলনে ${bottom ? 'সবচেয়ে কম' : 'শীর্ষ'} ${B(rows.length)} ডিলার: ${rows.slice(0, 3).map((r) => `${r.name} (${B(r.mt, 1)} টন)`).join(', ')}${rows.length > 3 ? '…' : ''}।` : 'কোনো সক্রিয় ডিলার নেই।';
    return { text_en: en, text_bn: bn, link: '/dealers', chart: { xKey: 'code', series: [{ key: 'mt', label: 'MT lifted', color: bottom ? '#d64545' : C3 }], data: rows, unit: 'MT' },
      table: { columns: [{ k: 'code', label: 'Code' }, { k: 'name', label: 'Dealer' }, { k: 'zone', label: 'Zone' }, { k: 'mt', label: 'MT', num: true }, { k: 'last_lifting', label: 'Last lifting' }], rows } };
  },
  overdue_dealers(q) {
    const n = q.days ?? 30;
    const list = (age: number) => {
      const cutoff = addDays(today(), -age);
      const zp = q.zone ?? q.district;
      return all(`SELECT c.id, c.code, c.name, c.zone, c.district, c.credit_days, COALESCE(SUM(a.debit - a.credit),0) balance,
          COALESCE(SUM(CASE WHEN a.doc_type = 'Invoice' AND a.date < ? THEN a.debit END),0) old_inv, COALESCE(SUM(a.credit),0) credits
        FROM customers c JOIN ar_ledger a ON a.customer_id = c.id WHERE c.type IN ('Dealer','Project') ${q.zone ? 'AND c.zone = ?' : q.district ? 'AND c.district = ?' : ''}
        GROUP BY c.id`, cutoff, ...(zp ? [zp] : []))
        .map((r) => ({ ...r, overdue: r2(Math.max(0, r.old_inv - r.credits)), balance: r2(r.balance) })).filter((r) => r.overdue > 0.5).sort((a, b) => b.overdue - a.overdue)
        .map((r) => {
          // oldest invoice not covered by credits (FIFO)
          let left = r.credits, oldest: string | null = null;
          for (const inv of all("SELECT date, debit FROM ar_ledger WHERE customer_id = ? AND doc_type = 'Invoice' ORDER BY date, id", r.id)) { if (left >= inv.debit) { left -= inv.debit; continue; } oldest = inv.date; break; }
          const { id, old_inv, credits, ...rest } = r;
          return { ...rest, oldest_unpaid: oldest, age_days: oldest ? Math.round((Date.parse(today()) - Date.parse(oldest)) / 86400_000) : null };
        });
    };
    const rows = list(n);
    const where = q.zone ? ` in ${q.zone} zone` : q.district ? ` in ${q.district}` : '';
    const whereBn = q.zone ? ` ${q.zone} জোনে` : q.district ? ` ${q.district}-এ` : '';
    let en: string, bn: string, out = rows;
    if (rows.length) {
      const tot = rows.reduce((s, r) => s + r.overdue, 0);
      en = `${rows.length} customer(s)${where} have dues older than ${n} days, totalling ${tkS(tot)}. Largest: ${rows[0].name} (${tkS(rows[0].overdue)}).`;
      bn = `${whereBn ? whereBn.trim() + ' ' : ''}${B(rows.length)} জন গ্রাহকের ${B(n)} দিনের বেশি পুরনো বকেয়া আছে, মোট ${tkB(tot)}। সর্বোচ্চ: ${rows[0].name} (${tkB(rows[0].overdue)})।`;
    } else {
      const half = Math.max(7, Math.round(n / 2));
      out = list(half);
      en = `No customer${where} has dues older than ${n} days.${out.length ? ` ${out.length} have dues older than ${half} days (shown below).` : ''}`;
      bn = `${whereBn ? whereBn.trim() + ' ' : ''}কোনো গ্রাহকের ${B(n)} দিনের বেশি পুরনো বকেয়া নেই।${out.length ? ` ${B(half)} দিনের বেশি পুরনো বকেয়া আছে ${B(out.length)} জনের (নিচে)।` : ''}`;
    }
    return { text_en: en, text_bn: bn, link: '/finance', table: { columns: [{ k: 'code', label: 'Code' }, { k: 'name', label: 'Customer' }, { k: 'district', label: 'District' }, { k: 'overdue', label: 'Overdue ৳', num: true }, { k: 'balance', label: 'Balance ৳', num: true }, { k: 'age_days', label: 'Oldest (days)', num: true }], rows: out.slice(0, 50) } };
  },
  stock_by_size(q) {
    const rows = all(`SELECT p.size_mm, ROUND(COALESCE(SUM(CASE WHEN b.status='released' THEN b.actual_kg END),0)/1000.0, 2) released_mt,
        ROUND(COALESCE(SUM(CASE WHEN b.status='qc_hold' THEN b.actual_kg END),0)/1000.0, 2) qc_hold_mt,
        ROUND((SELECT COALESCE(SUM(l.qty_mt - l.lifted_mt),0) FROM do_lines l JOIN delivery_orders o ON o.id = l.do_id WHERE l.size_mm = p.size_mm AND o.status IN ('approved','partially_lifted')), 2) open_do_mt
      FROM products p LEFT JOIN bundles b ON b.product_id = p.id WHERE p.active = 1 AND (? IS NULL OR p.size_mm = ?) GROUP BY p.id ORDER BY p.size_mm`, q.size ?? null, q.size ?? null)
      .map((r) => ({ ...r, free_mt: r2(r.released_mt - r.open_do_mt) }));
    if (!rows.length) return { text_en: `There is no ${q.size} mm product.`, text_bn: `${B(q.size)} মিমি কোনো পণ্য নেই।`, link: '/inventory' };
    const tot = rows.reduce((s, r) => s + r.released_mt, 0), hold = rows.reduce((s, r) => s + r.qc_hold_mt, 0);
    const en = q.size ? `${q.size} mm stock: ${fmt(rows[0].released_mt, 1)} MT released, ${fmt(rows[0].qc_hold_mt, 1)} MT on QC hold; open DOs need ${fmt(rows[0].open_do_mt, 1)} MT (${rows[0].free_mt >= 0 ? `${fmt(rows[0].free_mt, 1)} MT free` : `short by ${fmt(-rows[0].free_mt, 1)} MT`}).`
      : `Finished-goods stock: ${fmt(tot, 1)} MT released and ${fmt(hold, 1)} MT on QC hold across ${rows.length} sizes.`;
    const bn = q.size ? `${B(q.size)} মিমি মজুদ: ${B(rows[0].released_mt, 1)} টন ছাড়কৃত, ${B(rows[0].qc_hold_mt, 1)} টন QC আটক; খোলা ডিও ${B(rows[0].open_do_mt, 1)} টন।`
      : `রড মজুদ: ${B(tot, 1)} টন ছাড়কৃত ও ${B(hold, 1)} টন QC আটক (${B(rows.length)}টি সাইজ)।`;
    return { text_en: en, text_bn: bn, link: '/inventory', chart: { xKey: 'size_mm', series: [{ key: 'released_mt', label: 'Released', color: C3 }, { key: 'qc_hold_mt', label: 'QC hold', color: '#e8a317' }, { key: 'open_do_mt', label: 'Open DO', color: C1 }], data: rows, unit: 'MT' },
      table: { columns: [{ k: 'size_mm', label: 'Size (mm)' }, { k: 'released_mt', label: 'Released MT', num: true }, { k: 'qc_hold_mt', label: 'QC hold MT', num: true }, { k: 'open_do_mt', label: 'Open DO MT', num: true }, { k: 'free_mt', label: 'Free MT', num: true }], rows } };
  },
  scrap_stock() {
    const rows = all("SELECT ref_key code, ROUND(SUM(qty_in_kg - qty_out_kg)/1000.0, 1) mt FROM stock_ledger WHERE kind IN ('scrap','return') GROUP BY ref_key HAVING mt > 0.05 ORDER BY mt DESC")
      .map((r) => ({ ...r, name: one('SELECT name FROM scrap_grades WHERE code = ?', r.code)?.name ?? r.code }));
    const total = rows.reduce((s, r) => s + r.mt, 0);
    const perDay = one("SELECT COALESCE(SUM(qty_out_kg),0)/7000.0 mt FROM stock_ledger WHERE kind IN ('scrap','return') AND doc_type = 'HEAT' AND date > ?", daysAgo(7))!.mt;
    const cover = perDay ? total / perDay : null;
    const en = `Scrap stock is ${fmt(total, 0)} MT across ${rows.length} grades. At the last 7 days' consumption of ${fmt(perDay, 0)} MT/day that is ${cover == null ? 'n/a' : fmt(cover, 1)} days of cover.${cover != null && cover < 5 ? ' ⚠ Below the 5-day minimum.' : ''}`;
    const bn = `স্ক্র্যাপ মজুদ ${B(total, 0)} টন (${B(rows.length)}টি গ্রেড)। গত ৭ দিনের গড় ব্যবহার দিনে ${B(perDay, 0)} টন ধরে ${cover == null ? '—' : B(cover, 1)} দিনের মজুদ।`;
    return { text_en: en, text_bn: bn, link: '/inventory', chart: { xKey: 'code', series: [{ key: 'mt', label: 'MT', color: C1 }], data: rows, unit: 'MT' }, table: { columns: [{ k: 'code', label: 'Grade' }, { k: 'name', label: 'Name' }, { k: 'mt', label: 'MT', num: true }], rows } };
  },
  yield(q) {
    const calc = (p: Period) => { const h = heatSum(p), r = rollSum(p); return { melt: h.metallic ? r2((h.liquid / h.metallic) * 100) : null, casting: h.liquid ? r2((h.billet / h.liquid) * 100) : null, rolling: r.billet ? r2((r.fg / r.billet) * 100) : null }; };
    const a = calc(q.period!), b = q.compare ? calc(q.compare) : null;
    const en = `Yields ${q.period!.label}: melt ${fmt(a.melt, 1)}%, casting ${fmt(a.casting, 1)}%, rolling ${fmt(a.rolling, 1)}%.${b ? ` ${q.compare!.label}: melt ${fmt(b.melt, 1)}%, casting ${fmt(b.casting, 1)}%, rolling ${fmt(b.rolling, 1)}%.` : ''}`;
    const bn = `${q.period!.label_bn} ইল্ড: মেল্ট ${B(a.melt, 1)}%, কাস্টিং ${B(a.casting, 1)}%, রোলিং ${B(a.rolling, 1)}%।${b ? ` ${q.compare!.label_bn}: মেল্ট ${B(b.melt, 1)}%, কাস্টিং ${B(b.casting, 1)}%, রোলিং ${B(b.rolling, 1)}%।` : ''}`;
    return { text_en: en, text_bn: bn, link: '/melt', table: { columns: [{ k: 'k', label: 'Yield' }, { k: 'v', label: q.period!.label, num: true }, ...(b ? [{ k: 'c', label: q.compare!.label, num: true }] : [])], rows: [{ k: 'Melt (liquid / metallic charge) %', v: a.melt, c: b?.melt }, { k: 'Casting (billet / liquid) %', v: a.casting, c: b?.casting }, { k: 'Rolling (rebar / billet) %', v: a.rolling, c: b?.rolling }] } };
  },
  realisation(q) {
    const p = q.period!;
    const rows = all(`SELECT l.size_mm, ROUND(SUM(b.actual_kg)/1000.0, 2) mt, ROUND(SUM(b.actual_kg/1000.0 * l.rate_per_mt)/(SUM(b.actual_kg)/1000.0), 0) realisation
      FROM dispatches d JOIN bundles b ON b.dispatch_id = d.id JOIN do_lines l ON l.do_id = d.do_id AND l.size_mm = b.size_mm
      WHERE d.status = 'completed' AND d.date BETWEEN ? AND ? GROUP BY l.size_mm ORDER BY l.size_mm`, p.from, p.to);
    const s = salesSum(p);
    const avg = s.kg ? s.amount / (s.kg / 1000) : null;
    const c = q.compare ? salesSum(q.compare) : null;
    const avgC = c?.kg ? c.amount / (c.kg / 1000) : null;
    const en = avg ? `Average price realisation ${p.label}: ৳${fmt(avg)} per MT (ex-VAT) on ${fmt(s.kg / 1000, 1)} MT.${avgC ? ` ${q.compare!.label}: ৳${fmt(avgC)} (${avg - avgC >= 0 ? '+' : '−'}৳${fmt(Math.abs(avg - avgC))}).` : ''}` : `No dispatches ${p.label}.`;
    const bn = avg ? `${p.label_bn} গড় বিক্রয় মূল্য: টন প্রতি ৳${B(avg)} (ভ্যাট ছাড়া), ${B(s.kg / 1000, 1)} টনে।${avgC ? ` ${q.compare!.label_bn}: ৳${B(avgC)}।` : ''}` : `${p.label_bn} কোনো ডেলিভারি নেই।`;
    return { text_en: en, text_bn: bn, link: '/finance', chart: rows.length ? { xKey: 'size_mm', series: [{ key: 'realisation', label: '৳/MT', color: C2 }], data: rows } : undefined, table: { columns: [{ k: 'size_mm', label: 'Size (mm)' }, { k: 'mt', label: 'MT', num: true }, { k: 'realisation', label: '৳ / MT', num: true }], rows } };
  },
  open_dos(q) {
    const zp = q.zone ?? q.district;
    const rows = all(`SELECT o.zone, COUNT(DISTINCT o.id) dos, ROUND(SUM(l.qty_mt - l.lifted_mt), 2) open_mt, ROUND(SUM((l.qty_mt - l.lifted_mt) * l.rate_per_mt)) value, MIN(o.valid_until) earliest_expiry
      FROM delivery_orders o JOIN do_lines l ON l.do_id = o.id JOIN customers c ON c.id = o.customer_id WHERE o.status IN ('approved','partially_lifted') ${q.zone ? 'AND o.zone = ?' : q.district ? 'AND c.district = ?' : ''}
      GROUP BY o.zone ORDER BY open_mt DESC`, ...(zp ? [zp] : []));
    const pend = one("SELECT COUNT(*) n FROM delivery_orders WHERE status = 'pending_approval'")!.n;
    const n = rows.reduce((s, r) => s + r.dos, 0), mt = rows.reduce((s, r) => s + r.open_mt, 0);
    const where = q.zone ? ` in ${q.zone} zone` : q.district ? ` in ${q.district}` : '';
    const en = `${n} open DO(s)${where} with ${fmt(mt, 1)} MT still to lift${pend ? `; ${pend} more DO(s) await credit approval` : ''}.`;
    const bn = `${B(n)}টি খোলা ডিও, ${B(mt, 1)} টন উত্তোলন বাকি${pend ? `; আরও ${B(pend)}টি ডিও ক্রেডিট অনুমোদনের অপেক্ষায়` : ''}।`;
    return { text_en: en, text_bn: bn, link: '/dispatch', chart: { xKey: 'zone', series: [{ key: 'open_mt', label: 'Open MT', color: C1 }], data: rows, unit: 'MT' }, table: { columns: [{ k: 'zone', label: 'Zone' }, { k: 'dos', label: 'DOs', num: true }, { k: 'open_mt', label: 'Open MT', num: true }, { k: 'value', label: 'Value ৳', num: true }, { k: 'earliest_expiry', label: 'Earliest expiry' }], rows } };
  },
};

const DEFAULT_PERIOD: Record<string, string> = { production: 'today', sales: 'today', collection: 'today', kwh_per_mt: 'this month', dealer_rank: 'this month', yield: 'this month', realisation: 'this month' };

export const SUGGESTIONS = {
  en: [
    'What was production yesterday?', 'Sales this week vs last week', 'Collection today', 'What was EAF-1 kWh per tonne last week vs last month?',
    'Top 5 dealers by lifting this month', 'Bottom 10 dealers last month', 'Dealers in Cumilla with overdue more than 30 days', 'How much 12 mm stock do we have?',
    'Scrap stock and days of cover', 'Yield this week', 'Price realisation last month', 'Open DOs in Dhaka zone', 'Sales in the last 7 days',
  ],
  bn: [
    'গতকাল উৎপাদন কত ছিল?', 'এই সপ্তাহের বিক্রয় গত সপ্তাহের তুলনায়', 'আজকের আদায় কত?', 'গত সপ্তাহে EAF-1 এর টন প্রতি বিদ্যুৎ খরচ কত, গত মাসের তুলনায়?',
    'এই মাসের শীর্ষ ৫ ডিলার কারা?', 'কুমিল্লা জোনে কোন ডিলারের বকেয়া ৩০ দিনের বেশি?', '১২ মিমি রডের মজুদ কত?', 'স্ক্র্যাপ মজুদ কত দিনের?',
    'এই মাসের ইল্ড', 'গত মাসের গড় বিক্রয় মূল্য', 'খোলা ডিও কয়টি?', 'গত ৭ দিনের বিক্রয়',
  ],
};

export function ask(question: string, user: { username: string; role: string }): Answer {
  const q = String(question ?? '').trim().slice(0, 300);
  const lang: 'en' | 'bn' = /[ঀ-৿]/.test(q) ? 'bn' : 'en';
  const fail = (en: string, bn: string): Answer => ({ ok: false, lang, text: lang === 'bn' ? bn : en, text_en: en, text_bn: bn, suggestions: SUGGESTIONS[lang].slice(0, 6) });
  if (!q) return fail('Ask a question about production, sales, collections, stock, energy, yields or dealers.', 'উৎপাদন, বিক্রয়, আদায়, মজুদ, বিদ্যুৎ, ইল্ড বা ডিলার সম্পর্কে প্রশ্ন করুন।');
  const pq = parseQuestion(q);
  let ans: Answer;
  if (!pq) ans = fail("Sorry, I didn't understand that. Try one of these:", 'দুঃখিত, প্রশ্নটি বুঝতে পারিনি। এগুলো চেষ্টা করুন:');
  else {
    const need = INTENT_ACCESS[pq.intent] ?? [];
    if (need.length && !need.some((m) => can(user, m, 'r'))) {
      const [le, lb] = INTENT_LABEL[pq.intent];
      ans = { ...fail(`Your role does not have access to ${le}, so I can't answer that.`, `আপনার ভূমিকায় ${lb} দেখার অনুমতি নেই, তাই উত্তর দেওয়া যাচ্ছে না।`), intent: pq.intent, parsed: pq };
    } else {
      if (!pq.period) pq.period = findPeriods(DEFAULT_PERIOD[pq.intent] ?? 'today', today())[0];
      const r = EXEC[pq.intent](pq);
      ans = { ok: true, lang, intent: pq.intent, ...r, text: (lang === 'bn' ? r.text_bn : r.text_en) ?? '', period: pq.period, compare: pq.compare, parsed: pq };
    }
  }
  insert('ai_questions', { ts: nowIso(), username: user.username, question: q, intent: ans.intent ?? null, ok: ans.ok ? 1 : 0 });
  return ans;
}

/* ═════════════════════════ Demand forecast ═════════════════════════ */

/** Ramadan / Eid windows (approximate, moon-sighting dependent) and the demand factor applied. */
const EVENTS: [string, string, string, number][] = [
  ['Ramadan 2026', '2026-02-18', '2026-03-19', 0.85], ['Eid-ul-Fitr 2026', '2026-03-20', '2026-03-26', 0.45], ['Eid-ul-Adha 2026', '2026-05-26', '2026-06-01', 0.5],
  ['Ramadan 2027', '2027-02-08', '2027-03-09', 0.85], ['Eid-ul-Fitr 2027', '2027-03-10', '2027-03-16', 0.45], ['Eid-ul-Adha 2027', '2027-05-16', '2027-05-22', 0.5],
  ['Ramadan 2028', '2028-01-28', '2028-02-26', 0.85], ['Eid-ul-Fitr 2028', '2028-02-27', '2028-03-04', 0.45], ['Eid-ul-Adha 2028', '2028-05-04', '2028-05-10', 0.5],
];
/** Default monthly seasonal index: dry construction season Nov–May, monsoon dip Jun–Sep. */
const DEFAULT_SI = [1.18, 1.2, 1.15, 1.08, 1.0, 0.82, 0.7, 0.72, 0.8, 0.95, 1.1, 1.15];

const seasonal = () => {
  const rows = all('SELECT month, factor FROM ai_seasonal ORDER BY month');
  return rows.length === 12 ? rows.map((r) => r.factor as number) : DEFAULT_SI;
};
const eventFactor = (d: string) => EVENTS.find(([, f, t]) => d >= f && d <= t);
const dayFactor = (d: string, si: number[]) => si[Number(d.slice(5, 7)) - 1] * (eventFactor(d)?.[3] ?? 1);

export function forecast(opts: { weeks?: number; window?: number } = {}) {
  const H = Math.min(26, opts.weeks ?? 8), W = Math.min(56, opts.window ?? 28);
  const si = seasonal();
  const t = today();
  const histFrom = addDays(t, -Math.max(W, 42));
  // Daily demand by size and zone from completed dispatches (bundle weights), excluding today (partial).
  const daily = all(`SELECT d.date, b.size_mm, o.zone, SUM(b.actual_kg)/1000.0 mt FROM dispatches d JOIN bundles b ON b.dispatch_id = d.id JOIN delivery_orders o ON o.id = d.do_id
    WHERE d.status = 'completed' AND d.date >= ? AND d.date < ? GROUP BY d.date, b.size_mm, o.zone`, histFrom, t);
  const series = (filter: (r: Row) => boolean) => {
    const m = new Map<string, number>();
    for (const r of daily) if (filter(r)) m.set(r.date, (m.get(r.date) ?? 0) + r.mt);
    const out: { date: string; mt: number }[] = [];
    for (let d = histFrom; d < t; d = addDays(d, 1)) out.push({ date: d, mt: m.get(d) ?? 0 });
    return out;
  };
  /** Deseasonalised daily level over the last W days. */
  const level = (s: { date: string; mt: number }[], end: number, w: number) => {
    const slice = s.slice(Math.max(0, end - w), end);
    return slice.length ? slice.reduce((a, x) => a + x.mt / dayFactor(x.date, si), 0) / slice.length : 0;
  };
  const project = (s: { date: string; mt: number }[]) => {
    const L = level(s, s.length, W);
    const weeks = Array.from({ length: H }, (_, k) => {
      const from = addDays(t, k * 7);
      let mt = 0;
      for (let i = 0; i < 7; i++) mt += L * dayFactor(addDays(from, i), si);
      const ev = Array.from({ length: 7 }, (_, i) => eventFactor(addDays(from, i))?.[0]).find(Boolean);
      return { week: k + 1, from, mt: r1(mt), event: ev ?? null };
    });
    // Rolling-origin backtest: forecast each of the last 14 days from the W days before it.
    let absErr = 0, act = 0, n = 0;
    for (let e = Math.max(W, s.length - 14); e < s.length; e++) { const f = level(s, e, W) * dayFactor(s[e].date, si); absErr += Math.abs(s[e].mt - f); act += s[e].mt; n++; }
    return { level_per_day: r2(L), weeks, wape_pct: act ? r1((absErr / act) * 100) : null, backtest_days: n, history_mt: r1(s.slice(-W).reduce((a, x) => a + x.mt, 0)) };
  };
  const sizes = [...new Set(daily.map((r) => r.size_mm))].sort((a, b) => a - b);
  const zones = [...new Set(daily.map((r) => r.zone))].sort();
  const total = project(series(() => true));
  const bySize = sizes.map((s) => ({ size_mm: s, ...project(series((r) => r.size_mm === s)) }));
  const byZone = zones.map((z) => ({ zone: z, ...project(series((r) => r.zone === z)) }));
  const histWeeks = Array.from({ length: 6 }, (_, k) => { const from = addDays(t, -(6 - k) * 7); const s = series(() => true).filter((x) => x.date >= from && x.date < addDays(from, 7)); return { from, mt: r1(s.reduce((a, x) => a + x.mt, 0)) }; });
  return {
    method: `Deseasonalised ${W}-day moving average of daily dispatches × monthly seasonal index × Ramadan/Eid factor. Backtest: rolling-origin over the last 14 days, error as WAPE (Σ|actual − forecast| ÷ Σ actual).`,
    seasonal_index: si.map((f, i) => ({ month: i + 1, factor: f })), events: EVENTS.filter(([, , to]) => to >= t).slice(0, 4).map(([name, from, to, factor]) => ({ name, from, to, factor })),
    window_days: W, horizon_weeks: H, total, bySize, byZone, history_weeks: histWeeks,
  };
}

/* ═════════════════════════ Anomaly detection ═════════════════════════ */

const median = (a: number[]) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const quantile = (a: number[], q: number) => { const s = [...a].sort((x, y) => x - y); const p = (s.length - 1) * q; const lo = Math.floor(p), hi = Math.ceil(p); return s[lo] + (s[hi] - s[lo]) * (p - lo); };
/** Robust z = (x − median) / (1.4826 × MAD), with IQR fences; a point is flagged when outside the fences and |z| ≥ zMin. */
export function robustScore(values: number[]) {
  const med = median(values);
  const mad = median(values.map((v) => Math.abs(v - med))) * 1.4826 || 1e-9;
  const q1 = values.length >= 4 ? quantile(values, 0.25) : med, q3 = values.length >= 4 ? quantile(values, 0.75) : med;
  const iqr = q3 - q1;
  return { med, mad, lo: q1 - 1.5 * iqr, hi: q3 + 1.5 * iqr, z: (v: number) => (v - med) / mad };
}

export interface Anomaly { category: string; entity: string; ref: string; date: string; value: number; expected: number; z: number; severity: 'high' | 'medium'; explanation: string; link: string }

export function anomalies(sinceDays = 30, zMin = 3): Anomaly[] {
  const since = daysAgo(sinceDays);
  const out: Anomaly[] = [];
  const scan = (category: string, rows: Row[], val: (r: Row) => number, label: (r: Row, v: number, s: ReturnType<typeof robustScore>, z: number) => [string, string, string, string], link: string, unit = '') => {
    const vals = rows.map(val);
    if (vals.length < 8) return;
    const s = robustScore(vals);
    rows.forEach((r, i) => {
      const v = vals[i], z = s.z(v);
      if ((v < s.lo || v > s.hi) && Math.abs(z) >= zMin) {
        const [entity, ref, date, expl] = label(r, v, s, z);
        out.push({ category, entity, ref, date, value: r2(v), expected: r2(s.med), z: r1(z), severity: Math.abs(z) >= 5 ? 'high' : 'medium', explanation: `${expl} — ${fmtSigma(z)} from the median ${r2(s.med)}${unit}.`, link });
      }
    });
  };
  const fmtSigma = (z: number) => `${r1(Math.abs(z))}σ ${z > 0 ? 'above' : 'below'}`;
  scan('Weighment vs supplier weight', all(`SELECT r.no, r.graded_at, r.net_kg, g.supplier_weight_kg, g.vehicle_no, v.name vendor FROM scrap_receipts r JOIN gate_entries g ON g.id = r.gate_entry_id JOIN vendors v ON v.id = r.vendor_id
      WHERE r.status = 'posted' AND g.supplier_weight_kg > 0 AND date(r.graded_at, '+6 hours') >= ?`, since),
    (r) => ((r.supplier_weight_kg - r.net_kg) / r.supplier_weight_kg) * 100,
    (r, v) => [r.vendor, r.no, String(r.graded_at).slice(0, 10), `${r.vehicle_no}: supplier declared ${fmt(r.supplier_weight_kg)} kg, weighbridge net ${fmt(r.net_kg)} kg (${v > 0 ? 'short' : 'over'} ${fmt(Math.abs(v), 2)}%)`], '/audit', '%');
  scan('Grader deduction', all(`SELECT r.no, r.graded_at, r.graded_by, r.net_kg, r.deduction_kg, v.name vendor FROM scrap_receipts r JOIN vendors v ON v.id = r.vendor_id WHERE r.status = 'posted' AND r.net_kg > 0 AND date(r.graded_at, '+6 hours') >= ?`, since),
    (r) => (r.deduction_kg / r.net_kg) * 100,
    (r, v) => [`${r.graded_by} · ${r.vendor}`, r.no, String(r.graded_at).slice(0, 10), `Deduction ${fmt(v, 2)}% of net by ${r.graded_by} on ${r.vendor}'s load`], '/yard', '%');
  scan('kWh per MT (heat)', all('SELECT heat_no, date, furnace, kwh, lrf_kwh, liquid_kg FROM heats WHERE liquid_kg > 0 AND date >= ?', since),
    (r) => (r.kwh + (r.lrf_kwh ?? 0)) / (r.liquid_kg / 1000),
    (r, v) => [r.furnace, r.heat_no, r.date, `Heat ${r.heat_no} used ${fmt(v)} kWh/MT`], '/melt', ' kWh/MT');
  scan('Electrode consumption', all('SELECT heat_no, date, furnace, electrode_kg, liquid_kg FROM heats WHERE liquid_kg > 0 AND electrode_kg > 0 AND date >= ?', since),
    (r) => r.electrode_kg / (r.liquid_kg / 1000),
    (r, v) => [r.furnace, r.heat_no, r.date, `Heat ${r.heat_no} consumed ${fmt(v, 2)} kg electrode per MT`], '/melt', ' kg/MT');
  scan('Reheating gas (mill)', all('SELECT no, date, mill, gas_nm3, billet_kg FROM rolling_shifts WHERE billet_kg > 0 AND gas_nm3 > 0 AND date >= ?', since),
    (r) => r.gas_nm3 / (r.billet_kg / 1000),
    (r, v) => [r.mill, r.no, r.date, `Shift ${r.no} used ${fmt(v, 1)} Nm³ gas per MT billet`], '/rolling', ' Nm³/MT');
  for (const d of liftingDropoff()) out.push({ category: 'Dealer lifting drop-off', entity: d.name, ref: d.code, date: d.last_lifting, value: d.days_silent, expected: d.avg_interval, z: d.score, severity: d.score >= 5 ? 'high' : 'medium', explanation: `Usually lifts every ${fmt(d.avg_interval, 1)} days (${d.liftings} liftings, ${fmt(d.mt_30, 1)} MT in 30 days) but has not lifted for ${d.days_silent} days.`, link: `/dealers/${d.id}` });
  return out.sort((a, b) => Math.abs(b.z) - Math.abs(a.z));
}

/** Dealers whose silence is ≥ 3× their usual interval between liftings (and at least a week). */
export function liftingDropoff() {
  const rows = all(`SELECT c.id, c.code, c.name, c.zone, GROUP_CONCAT(DISTINCT d.date) dates, SUM(d.net_kg)/1000.0 mt FROM customers c JOIN delivery_orders o ON o.customer_id = c.id
    JOIN dispatches d ON d.do_id = o.id AND d.status = 'completed' AND d.date >= ? WHERE c.type = 'Dealer' GROUP BY c.id`, daysAgo(60));
  const t = today();
  const out: Row[] = [];
  for (const r of rows) {
    const ds = String(r.dates).split(',').sort();
    if (ds.length < 4) continue;
    const gaps = ds.slice(1).map((d, i) => (Date.parse(d) - Date.parse(ds[i])) / 86400_000);
    const avg = gaps.reduce((s, g) => s + g, 0) / gaps.length;
    const silent = Math.round((Date.parse(t) - Date.parse(ds[ds.length - 1])) / 86400_000);
    const score = silent / Math.max(1, avg);
    if (silent >= 7 && score >= 3) out.push({ id: r.id, code: r.code, name: r.name, zone: r.zone, liftings: ds.length, avg_interval: r1(avg), days_silent: silent, last_lifting: ds[ds.length - 1], mt_30: r1(r.mt), score: r1(score) });
  }
  return out.sort((a, b) => b.score - a.score);
}

/** kWh/MT rising for 3 consecutive heats (4 heats, each higher than the previous) and the last above the 30-day median. */
export function risingKwh() {
  const out: Row[] = [];
  for (const f of all('SELECT DISTINCT furnace FROM heats').map((x) => x.furnace as string)) {
    const hs = all('SELECT heat_no, kwh, lrf_kwh, liquid_kg FROM heats WHERE furnace = ? AND liquid_kg > 0 ORDER BY id DESC LIMIT 4', f).reverse().map((h) => ({ heat_no: h.heat_no, v: (h.kwh + (h.lrf_kwh ?? 0)) / (h.liquid_kg / 1000) }));
    if (hs.length < 4) continue;
    const med = median(all('SELECT kwh, lrf_kwh, liquid_kg FROM heats WHERE furnace = ? AND liquid_kg > 0 AND date >= ?', f, daysAgo(30)).map((h) => (h.kwh + (h.lrf_kwh ?? 0)) / (h.liquid_kg / 1000)));
    if (hs[1].v > hs[0].v && hs[2].v > hs[1].v && hs[3].v > hs[2].v && hs[3].v > med) out.push({ furnace: f, heats: hs.map((h) => h.heat_no), values: hs.map((h) => Math.round(h.v)), median: Math.round(med) });
  }
  return out;
}

export function smartAlerts() {
  const alerts: { level: string; text: string; link: string }[] = [];
  for (const r of risingKwh()) alerts.push({ level: 'warning', text: `${r.furnace}: kWh/MT rising 3 heats in a row (${r.values.join(' → ')}; median ${r.median}) — check electrode regulation, scrap density and slag foaming`, link: '/ai?tab=anomalies' });
  const drop = liftingDropoff();
  if (drop.length) alerts.push({ level: 'warning', text: `${drop.length} dealer(s) suddenly stopped lifting — e.g. ${drop[0].name} silent ${drop[0].days_silent} days (usually every ${drop[0].avg_interval})`, link: '/ai?tab=anomalies' });
  return alerts;
}

/* ═════════════════════════ Live plant (simulated) ═════════════════════════ */

const noise = (k: number, salt: number) => { const x = Math.sin(k * 12.9898 + salt * 78.233) * 43758.5453; return x - Math.floor(x) - 0.5; };
/** Deterministic simulated plant state at time t (ms). EAF tap-to-tap 55 min (≈40 min power-on), 3-strand CCM, mill with occasional cobbles. */
export function plantAt(ms: number) {
  const k = Math.floor(ms / 2000);
  const cyc = (ms / 60000) % 55;
  const powerOn = cyc < 40;
  const mw = powerOn ? 31 + 3 * Math.sin((cyc / 40) * Math.PI) + noise(k, 1) * 2.2 + (cyc < 4 ? -8 + cyc * 2 : 0) : 0.4 + Math.abs(noise(k, 2));
  const strands = [1, 2, 3].map((s) => r2(3.1 + noise(k, 10 + s) * 0.25 + (s === 2 && (ms / 60000) % 47 < 3 ? -0.9 : 0)));
  const cobble = (ms / 60000) % 127 < 4;
  const mill = cobble ? 0 : 92 + noise(k, 20) * 6;
  const trafo = 62 + (powerOn ? 18 * Math.min(1, cyc / 30) : 10 * (1 - (cyc - 40) / 15)) + noise(k, 30) * 2;
  return { ts: new Date(ms).toISOString(), eaf_mw: r2(Math.max(0, mw)), eaf_state: powerOn ? (cyc < 4 ? 'bore-in' : cyc < 30 ? 'melting' : 'refining') : cyc < 45 ? 'tapping' : 'charging', strands, mill_tph: r1(mill), mill_state: cobble ? 'cobble — stopped' : 'rolling', trafo_c: r1(trafo) };
}
export function liveFeed(points = 90) {
  const now = Date.now();
  const series = Array.from({ length: points }, (_, i) => plantAt(now - (points - 1 - i) * 2000));
  const cur = series[series.length - 1];
  const alarms: { level: string; text: string }[] = [];
  if (cur.eaf_mw > 35) alarms.push({ level: 'warning', text: `EAF power ${cur.eaf_mw} MW above 35 MW contract demand` });
  cur.strands.forEach((v, i) => { if (v < 2.6) alarms.push({ level: 'danger', text: `Strand ${i + 1} casting speed ${v} m/min — below 2.6 (breakout risk / tundish level)` }); if (v > 3.7) alarms.push({ level: 'warning', text: `Strand ${i + 1} casting speed ${v} m/min above 3.7` }); });
  if (cur.mill_tph < 5) alarms.push({ level: 'danger', text: 'Rolling mill stopped — cobble at the finishing stands' });
  if (cur.trafo_c > 85) alarms.push({ level: 'warning', text: `Furnace transformer oil ${cur.trafo_c} °C above 85 °C` });
  return { simulated: true, source: 'SIMULATED — not connected to PLC/SCADA', current: cur, series, alarms };
}

/* ═════════════════════════ Module ═════════════════════════ */

const SCHEMA = /* sql */ `
CREATE TABLE IF NOT EXISTS ai_questions (id INTEGER PRIMARY KEY, ts TEXT, username TEXT, question TEXT, intent TEXT, ok INTEGER);
CREATE TABLE IF NOT EXISTS ai_seasonal (month INTEGER PRIMARY KEY, factor REAL NOT NULL, note TEXT, updated_by TEXT, updated_at TEXT);
`;

export default {
  id: 'ai',
  title: 'IspatOne Intelligence',
  access: { sales_head: 'r', sales_admin: 'r', accounts: 'r', melt: 'r', mill: 'r', qc: 'r', procurement: 'r', dispatch: 'r', crm: 'r' },
  schema: SCHEMA,
  order: 80,
  init() {
    if (!one('SELECT month FROM ai_seasonal LIMIT 1')) DEFAULT_SI.forEach((f, i) => insert('ai_seasonal', { month: i + 1, factor: f, note: i >= 10 || i <= 4 ? 'Construction season' : i >= 5 && i <= 8 ? 'Monsoon' : '', updated_by: 'system', updated_at: nowIso() }));
  },
  routes(api) {
    api.post('/ai/ask', allow('ai'), (req: Request, res) => res.json(ask(String(req.body?.q ?? ''), U(req))));
    api.get('/ai/suggestions', allow('ai'), (_req, res) => res.json(SUGGESTIONS));
    api.get('/ai/history', allow('ai'), (req, res) => res.json(all('SELECT * FROM ai_questions WHERE username = ? ORDER BY id DESC LIMIT 20', U(req).username)));
    api.get('/ai/forecast', allow('ai'), (req, res) => {
      if (!can(U(req), 'sales', 'r') && !can(U(req), 'dispatch', 'r')) throw new AppError('Demand forecast needs sales or dispatch access', 403);
      res.json(forecast({ weeks: Number(req.query.weeks) || 8, window: Number(req.query.window) || 28 }));
    });
    api.put('/ai/seasonal', allow('ai', 'w'), (req, res) => {
      const rows: Row[] = Array.isArray(req.body?.months) ? req.body.months : [];
      if (rows.length !== 12) throw new AppError('Give all 12 monthly factors');
      for (const r of rows) {
        const m = num(r.month, 'Month', { min: 1, max: 12, int: true }), f = num(r.factor, 'Factor', { min: 0.2, max: 2 });
        const before = one('SELECT factor FROM ai_seasonal WHERE month = ?', m)?.factor;
        run('INSERT INTO ai_seasonal (month, factor, updated_by, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(month) DO UPDATE SET factor = excluded.factor, updated_by = excluded.updated_by, updated_at = excluded.updated_at', m, f, U(req).username, nowIso());
        if (before !== f) audit(U(req).username, 'ai_seasonal', m, 'updated', { factor: before }, { factor: f });
      }
      res.json({ ok: true });
    });
    api.get('/ai/anomalies', allow('ai'), (req, res) => {
      const u = U(req);
      const list = anomalies(Number(req.query.days) || 30, Number(req.query.z) || 3);
      const need: Record<string, string> = { 'Weighment vs supplier weight': 'yard', 'Grader deduction': 'yard', 'kWh per MT (heat)': 'melt', 'Electrode consumption': 'melt', 'Reheating gas (mill)': 'rolling', 'Dealer lifting drop-off': 'sales' };
      res.json(list.filter((a) => can(u, need[a.category] ?? 'audit', 'r') || can(u, 'audit', 'r')));
    });
    api.get('/ai/alerts', allow('ai'), (_req, res) => res.json({ alerts: smartAlerts(), rising_kwh: risingKwh(), dropoff: liftingDropoff() }));
    api.get('/ai/live', allow('ai'), (req, res) => res.json(liveFeed(Math.min(300, Number(req.query.points) || 90))));
  },
  dashboard() {
    return { alerts: smartAlerts() };
  },
} satisfies ModuleDef;

