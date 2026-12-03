// General-ledger core shared by every module: chart of accounts and an idempotent journal poster.
// Modules post with postJournal(); Finance (Module 17) builds reports, auto-posting and closing on top.
import { db, all, one, insert, nextNo, nowIso, today, AppError, audit } from './db.ts';

db.exec(`
CREATE TABLE IF NOT EXISTS gl_accounts (id INTEGER PRIMARY KEY, code TEXT UNIQUE, name TEXT, type TEXT, parent TEXT, active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS gl_journals (
  id INTEGER PRIMARY KEY, no TEXT, date TEXT, ref_type TEXT, ref_no TEXT, narration TEXT, source TEXT,
  created_by TEXT, created_at TEXT, reversed_by INTEGER, UNIQUE(ref_type, ref_no));
CREATE TABLE IF NOT EXISTS gl_lines (
  id INTEGER PRIMARY KEY, journal_id INTEGER REFERENCES gl_journals(id), account_code TEXT, debit REAL DEFAULT 0, credit REAL DEFAULT 0,
  cost_center TEXT, party_type TEXT, party_id INTEGER, memo TEXT);
CREATE INDEX IF NOT EXISTS ix_gl_lines_acc ON gl_lines(account_code);
CREATE TABLE IF NOT EXISTS gl_period_locks (period TEXT PRIMARY KEY, locked_by TEXT, locked_at TEXT);
`);

/** Default chart of accounts for a Bangladeshi steel mill (editable in Finance). */
export const COA: [string, string, 'asset' | 'liability' | 'equity' | 'income' | 'expense'][] = [
  ['1110', 'Cash in hand', 'asset'], ['1120', 'Bank accounts', 'asset'], ['1200', 'Trade receivables — dealers & projects', 'asset'],
  ['1300', 'Inventory — scrap & raw materials', 'asset'], ['1310', 'Inventory — billets (WIP)', 'asset'], ['1320', 'Inventory — finished goods', 'asset'],
  ['1330', 'Inventory — stores & spares', 'asset'], ['1340', 'Goods in transit (LC)', 'asset'], ['1400', 'VAT current account (input)', 'asset'],
  ['1410', 'Advance income tax (AIT)', 'asset'], ['1500', 'LC margin & bank deposits', 'asset'], ['1510', 'Advances & prepayments', 'asset'],
  ['1600', 'Property, plant & equipment', 'asset'], ['1650', 'Accumulated depreciation', 'asset'], ['1700', 'Capital work-in-progress', 'asset'],
  ['2100', 'Trade payables — suppliers', 'liability'], ['2110', 'Dealer advances & security deposits', 'liability'], ['2200', 'VAT payable', 'liability'],
  ['2210', 'VDS payable', 'liability'], ['2220', 'TDS / income tax payable', 'liability'], ['2300', 'Short-term loans (UPAS / LTR / OD)', 'liability'],
  ['2310', 'Term loans', 'liability'], ['2400', 'Salaries & wages payable', 'liability'], ['2410', 'Provident fund payable', 'liability'],
  ['2420', 'WPPF payable', 'liability'], ['2500', 'Accrued expenses', 'liability'], ['3100', 'Share capital', 'equity'], ['3200', 'Retained earnings', 'equity'],
  ['4100', 'Sales — TMT rebar', 'income'], ['4110', 'Sales — billets & other steel', 'income'], ['4200', 'By-product & scrap sales', 'income'],
  ['4300', 'Conversion & service income', 'income'], ['4400', 'Exchange gain', 'income'], ['4500', 'Other income', 'income'],
  ['5100', 'Cost of goods sold', 'expense'], ['5110', 'Production variances', 'expense'], ['5200', 'Electricity', 'expense'], ['5210', 'Natural gas', 'expense'],
  ['5300', 'Salaries & wages', 'expense'], ['5310', 'Employee benefits (PF, gratuity, bonus)', 'expense'], ['5400', 'Depreciation', 'expense'],
  ['5500', 'Freight & transport', 'expense'], ['5600', 'Dealer commission & schemes', 'expense'], ['5700', 'Finance cost (LC, loans)', 'expense'],
  ['5800', 'Repairs & maintenance', 'expense'], ['5810', 'Administrative expenses', 'expense'], ['5900', 'Exchange loss', 'expense'], ['5950', 'Income tax expense', 'expense'],
];
if (!one('SELECT id FROM gl_accounts LIMIT 1')) for (const [code, name, type] of COA) insert('gl_accounts', { code, name, type, parent: code.slice(0, 1) + '000' });

export type JournalLine = { account: string; debit?: number; credit?: number; cost_center?: string; party_type?: string; party_id?: number; memo?: string };

/**
 * Post a balanced journal. Idempotent: the same (ref_type, ref_no) is posted once and the existing journal is returned.
 * Throws if unbalanced, if an account code is unknown, or if the period is locked.
 */
export function postJournal(j: { date?: string; ref_type: string; ref_no: string; narration: string; source?: string; lines: JournalLine[]; user?: string }) {
  const existing = one('SELECT * FROM gl_journals WHERE ref_type = ? AND ref_no = ?', j.ref_type, j.ref_no);
  if (existing) return existing;
  const lines = j.lines.filter((l) => Math.abs(l.debit ?? 0) > 0.004 || Math.abs(l.credit ?? 0) > 0.004);
  const dr = lines.reduce((s, l) => s + (l.debit ?? 0), 0), cr = lines.reduce((s, l) => s + (l.credit ?? 0), 0);
  if (!lines.length) throw new AppError('Journal has no lines');
  if (Math.abs(dr - cr) > 0.05) throw new AppError(`Journal ${j.ref_no} is not balanced (Dr ${dr.toFixed(2)} vs Cr ${cr.toFixed(2)})`);
  for (const l of lines) if (!one('SELECT id FROM gl_accounts WHERE code = ?', l.account)) throw new AppError(`Unknown GL account ${l.account}`);
  const date = j.date ?? today();
  if (one('SELECT period FROM gl_period_locks WHERE period = ?', date.slice(0, 7))) throw new AppError(`Period ${date.slice(0, 7)} is closed`);
  const id = insert('gl_journals', { no: nextNo('JV'), date, ref_type: j.ref_type, ref_no: j.ref_no, narration: j.narration, source: j.source ?? j.ref_type, created_by: j.user ?? 'system', created_at: nowIso() });
  for (const l of lines) insert('gl_lines', { journal_id: id, account_code: l.account, debit: Math.round((l.debit ?? 0) * 100) / 100, credit: Math.round((l.credit ?? 0) * 100) / 100, cost_center: l.cost_center ?? null, party_type: l.party_type ?? null, party_id: l.party_id ?? null, memo: l.memo ?? null });
  if (j.user && j.user !== 'system') audit(j.user, 'gl_journal', id, 'posted', undefined, { ref: `${j.ref_type} ${j.ref_no}`, amount: dr });
  return one('SELECT * FROM gl_journals WHERE id = ?', id)!;
}

/** Account balance (debit − credit) up to a date. */
export const accountBalance = (code: string, upto = '9999-12-31', from = '0000-01-01') =>
  one('SELECT COALESCE(SUM(l.debit - l.credit),0) b FROM gl_lines l JOIN gl_journals j ON j.id = l.journal_id WHERE l.account_code = ? AND j.date BETWEEN ? AND ?', code, from, upto)!.b as number;

export const trialBalance = (upto = '9999-12-31', from = '0000-01-01') =>
  all(`SELECT a.code, a.name, a.type, COALESCE(SUM(l.debit),0) debit, COALESCE(SUM(l.credit),0) credit FROM gl_accounts a
    LEFT JOIN gl_lines l ON l.account_code = a.code LEFT JOIN gl_journals j ON j.id = l.journal_id
    WHERE j.id IS NULL OR j.date BETWEEN ? AND ? GROUP BY a.code ORDER BY a.code`, from, upto);
