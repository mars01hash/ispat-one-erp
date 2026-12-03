// Module 25 — Documents & approval matrix.
// Attach files to any record (stored base64 in the DB, ≤ 2 MB, type-checked by extension and magic bytes), versioning
// per (record, title), document expiry, a controlled-documents register (licences, certificates) that feeds the compliance
// calendar, and an approval-matrix viewer/editor: core approvers (read-only) plus configurable amount thresholds.
import { createHash } from 'node:crypto';
import type { ModuleDef } from '../modules.ts';
import { allow, can, APPROVERS, ROLES } from '../auth.ts';
import { defineRegister, regCreate } from '../registers.ts';
import { all, one, insert, update, audit, nowIso, today, AppError, type Row } from '../db.ts';
import { r2, U, q, isDate, type FUser } from './finance-lib.ts';

export const MAX_BYTES = 2 * 1024 * 1024;
const TYPES: Record<string, { mime: string[]; magic?: (b: Buffer) => boolean }> = {
  pdf: { mime: ['application/pdf'], magic: (b) => b.subarray(0, 5).toString() === '%PDF-' },
  png: { mime: ['image/png'], magic: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  jpg: { mime: ['image/jpeg'], magic: (b) => b[0] === 0xff && b[1] === 0xd8 }, jpeg: { mime: ['image/jpeg'], magic: (b) => b[0] === 0xff && b[1] === 0xd8 },
  docx: { mime: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'], magic: (b) => b[0] === 0x50 && b[1] === 0x4b },
  xlsx: { mime: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'], magic: (b) => b[0] === 0x50 && b[1] === 0x4b },
  csv: { mime: ['text/csv', 'application/vnd.ms-excel', 'text/plain'] }, txt: { mime: ['text/plain'] },
};
const DOC_TYPES = ['Contract', 'Licence / permit', 'Certificate', 'Invoice / bill', 'LC / bank document', 'KYC', 'Test certificate', 'Policy / SOP', 'Board paper', 'Legal', 'Supporting voucher', 'Other'];

export function attach(d: Row, user: FUser) {
  if (!/^[a-z][a-z0-9_]{1,40}$/.test(d.entity ?? '')) throw new AppError('Entity must be a table / register name');
  if (!d.entity_id) throw new AppError('Record id is required');
  const filename = String(d.filename ?? '').trim();
  const ext = filename.split('.').pop()?.toLowerCase() ?? '';
  const t = TYPES[ext];
  if (!t) throw new AppError(`File type .${ext} is not allowed (${Object.keys(TYPES).join(', ')})`);
  const mime = String(d.mime || t.mime[0]);
  if (!t.mime.includes(mime)) throw new AppError(`Content type ${mime} does not match .${ext}`);
  const b64 = String(d.data ?? '').replace(/^data:[^,]*,/, '');
  if (!/^[A-Za-z0-9+/=\s]+$/.test(b64)) throw new AppError('File data must be base64');
  const buf = Buffer.from(b64, 'base64');
  if (!buf.length) throw new AppError('The file is empty');
  if (buf.length > MAX_BYTES) throw new AppError(`File is ${(buf.length / 1048576).toFixed(2)} MB; the limit is 2 MB`);
  if (t.magic && !t.magic(buf)) throw new AppError(`File content is not a valid .${ext}`);
  if (d.expires_on && !isDate(d.expires_on)) throw new AppError('Expiry must be YYYY-MM-DD');
  const title = String(d.title || filename).trim();
  const prev = one('SELECT MAX(version) v FROM doc_files WHERE entity = ? AND entity_id = ? AND title = ?', d.entity, String(d.entity_id), title)?.v ?? 0;
  if (prev) audit(user.username, 'doc_file', null, 'superseded', undefined, { entity: d.entity, entity_id: d.entity_id, title, version: prev });
  const id = insert('doc_files', {
    entity: d.entity, entity_id: String(d.entity_id), title, doc_type: DOC_TYPES.includes(d.doc_type) ? d.doc_type : 'Other', filename, mime, size: buf.length, version: prev + 1,
    sha256: createHash('sha256').update(buf).digest('hex'), data: buf.toString('base64'), expires_on: d.expires_on || null, notes: d.notes ?? null, uploaded_by: user.username, uploaded_at: nowIso(),
  });
  audit(user.username, 'doc_file', id, 'uploaded', undefined, { entity: d.entity, entity_id: d.entity_id, title, version: prev + 1, size: buf.length });
  return one('SELECT id, entity, entity_id, title, doc_type, filename, mime, size, version, sha256, expires_on, uploaded_by, uploaded_at FROM doc_files WHERE id = ?', id)!;
}
const LIST = 'id, entity, entity_id, title, doc_type, filename, mime, size, version, sha256, expires_on, notes, uploaded_by, uploaded_at';

/** Approval matrix: every approval type known to the system with who may decide it (core, read-only) and amount bands (configurable). */
export function matrix() {
  const bands = all('SELECT * FROM doc_approval_matrix ORDER BY approval_type, min_amount');
  const label = (r: string) => ROLES[r]?.label ?? r;
  return {
    types: Object.entries(APPROVERS).map(([type, roles]) => ({ type, approvers: roles.map((r) => ({ role: r, label: label(r) })), bands: bands.filter((b) => b.approval_type === type), enforced: ENFORCED.includes(type) })),
    roles: Object.entries(ROLES).map(([k, v]) => ({ role: k, label: v.label })),
  };
}
/** Approval types whose effect checks the amount bands (others are display-only until the owning module calls checkApprovalLimit). */
const ENFORCED = ['gl_jv'];

const W = allow('docs', 'w'), R = allow('docs', 'r');
export default {
  id: 'docs',
  title: 'Documents & approval matrix',
  order: 65,
  access: { accounts: 'w', fin_controller: 'w', vat_officer: 'r', procurement: 'r', sales_head: 'r' },
  schema: /* sql */ `
    CREATE TABLE IF NOT EXISTS doc_files (id INTEGER PRIMARY KEY, entity TEXT, entity_id TEXT, title TEXT, doc_type TEXT, filename TEXT, mime TEXT, size INTEGER, version INTEGER,
      sha256 TEXT, data TEXT, expires_on TEXT, notes TEXT, uploaded_by TEXT, uploaded_at TEXT);
    CREATE INDEX IF NOT EXISTS ix_doc_files_entity ON doc_files(entity, entity_id);
    CREATE TABLE IF NOT EXISTS doc_approval_matrix (id INTEGER PRIMARY KEY, approval_type TEXT, label TEXT, min_amount REAL DEFAULT 0, max_amount REAL, approver_roles TEXT, levels INTEGER DEFAULT 1,
      notes TEXT, active INTEGER DEFAULT 1, updated_by TEXT, updated_at TEXT);
  `,
  init() {
    defineRegister({
      key: 'doc_controlled', title: 'Licences, certificates & controlled documents', module: 'docs', numbering: 'DOC',
      description: 'Trade licence, factory licence, BSTI, DoE clearance, fire, boiler, IRC/ERC, ISO certificates and SOPs, with expiry alerts.',
      statuses: ['valid', 'renewal_in_progress', 'renewed', 'expired'],
      fields: [
        { k: 'title', label: 'Document', type: 'text', required: true },
        { k: 'category', label: 'Category', type: 'select', options: ['Statutory licence', 'Product certification', 'Environmental', 'Safety', 'Import / export', 'ISO / management system', 'Policy / SOP', 'Bank / BG'], required: true },
        { k: 'authority', label: 'Issuing authority', type: 'text' },
        { k: 'ref_no', label: 'Reference no.', type: 'text' },
        { k: 'issued_on', label: 'Issued on', type: 'date' },
        { k: 'expires_on', label: 'Expires on', type: 'date' },
        { k: 'owner', label: 'Owner', type: 'text' },
        { k: 'renewal_fee', label: 'Renewal fee', type: 'money', list: false },
        { k: 'remarks', label: 'Remarks', type: 'textarea' },
      ],
      dueField: 'expires_on',
    });
  },
  routes(api) {
    // Reading needs docs access; attaching needs docs write or write access to the module that owns the record.
    api.get('/docs/files', R, (req, res) => {
      const e = q(req, 'entity'), id = q(req, 'entity_id');
      const all_ = q(req, 'all') === '1';
      res.json(all(`SELECT ${LIST} FROM doc_files f WHERE (? = '' OR entity = ?) AND (? = '' OR entity_id = ?) AND (? = 1 OR version = (SELECT MAX(version) FROM doc_files g WHERE g.entity = f.entity AND g.entity_id = f.entity_id AND g.title = f.title))
        AND (? = '' OR title LIKE ? OR filename LIKE ?) ORDER BY uploaded_at DESC LIMIT 500`, e, e, id, id, all_ ? 1 : 0, q(req, 'q'), `%${q(req, 'q')}%`, `%${q(req, 'q')}%`));
    });
    api.get('/docs/files/:id/versions', R, (req, res) => {
      const f = one('SELECT entity, entity_id, title FROM doc_files WHERE id = ?', Number(req.params.id));
      if (!f) throw new AppError('File not found', 404);
      res.json(all(`SELECT ${LIST} FROM doc_files WHERE entity = ? AND entity_id = ? AND title = ? ORDER BY version DESC`, f.entity, f.entity_id, f.title));
    });
    api.get('/docs/files/:id/download', R, (req, res) => {
      const f = one('SELECT * FROM doc_files WHERE id = ?', Number(req.params.id));
      if (!f) throw new AppError('File not found', 404);
      audit(U(req).username, 'doc_file', f.id, 'downloaded');
      res.json({ filename: f.filename, mime: f.mime, data: f.data, sha256: f.sha256 });
    });
    api.post('/docs/files', (req, res) => {
      const u = U(req);
      if (!can(u, 'docs', 'w') && !can(u, String(req.body?.module ?? ''), 'w')) throw new AppError('You need write access to attach documents', 403);
      res.json(attach(req.body ?? {}, u));
    });
    api.get('/docs/summary', R, (_req, res) => {
      const soon = new Date(Date.parse(today()) + 60 * 86400_000).toISOString().slice(0, 10);
      res.json({
        files: one('SELECT COUNT(*) n, COALESCE(SUM(size),0) bytes FROM doc_files')!, by_entity: all('SELECT entity, COUNT(*) n FROM doc_files GROUP BY entity ORDER BY n DESC'),
        expiring_files: all(`SELECT ${LIST} FROM doc_files WHERE expires_on IS NOT NULL AND expires_on <= ? ORDER BY expires_on`, soon),
        expiring_docs: all("SELECT id, no, title, category, expires_on, status FROM reg_doc_controlled WHERE expires_on <= ? AND status NOT IN ('renewed') ORDER BY expires_on", soon),
        types: DOC_TYPES, max_mb: MAX_BYTES / 1048576, allowed: Object.keys(TYPES),
      });
    });
    api.get('/docs/matrix', R, (_req, res) => res.json(matrix()));
    api.post('/docs/matrix', W, (req, res) => {
      const d = req.body ?? {};
      if (!APPROVERS[d.approval_type]) throw new AppError('Unknown approval type');
      const min = r2(+d.min_amount || 0), max = d.max_amount === '' || d.max_amount == null ? null : r2(+d.max_amount);
      if (max != null && max < min) throw new AppError('Upper limit is below the lower limit');
      const roles = String(d.approver_roles ?? '').split(',').map((s) => s.trim()).filter(Boolean);
      if (!roles.length || roles.some((r) => !APPROVERS[d.approval_type].includes(r))) throw new AppError(`Approver roles must be among: ${APPROVERS[d.approval_type].join(', ')}`);
      const overlap = all('SELECT * FROM doc_approval_matrix WHERE approval_type = ? AND active = 1 AND id != ?', d.approval_type, d.id ?? 0)
        .find((b) => min <= (b.max_amount ?? Infinity) && (max ?? Infinity) >= b.min_amount);
      if (overlap) throw new AppError(`Overlaps band "${overlap.label}"`);
      const row = { approval_type: d.approval_type, label: d.label || `${min}–${max ?? '∞'}`, min_amount: min, max_amount: max, approver_roles: roles.join(','), levels: +d.levels || 1, notes: d.notes ?? null, active: 1, updated_by: U(req).username, updated_at: nowIso() };
      let id = Number(d.id) || 0;
      if (id) {
        const old = one('SELECT * FROM doc_approval_matrix WHERE id = ?', id);
        if (!old) throw new AppError('Band not found', 404);
        update('doc_approval_matrix', id, row);
        audit(U(req).username, 'doc_approval_matrix', id, 'updated', old, row);
      } else {
        id = insert('doc_approval_matrix', row);
        audit(U(req).username, 'doc_approval_matrix', id, 'created', undefined, row);
      }
      res.json(matrix());
    });
    api.delete('/docs/matrix/:id', W, (req, res) => {
      const old = one('SELECT * FROM doc_approval_matrix WHERE id = ?', Number(req.params.id));
      if (!old) throw new AppError('Band not found', 404);
      update('doc_approval_matrix', old.id, { active: 0, updated_by: U(req).username, updated_at: nowIso() });
      audit(U(req).username, 'doc_approval_matrix', old.id, 'deactivated', old);
      res.json(matrix());
    });
  },
  dashboard() {
    const soon = new Date(Date.parse(today()) + 30 * 86400_000).toISOString().slice(0, 10);
    const n = one("SELECT COUNT(*) n FROM reg_doc_controlled WHERE expires_on <= ? AND status NOT IN ('renewed','renewal_in_progress')", soon)!.n;
    return { alerts: n ? [{ level: 'warning', text: `${n} licence(s)/certificate(s) expire within 30 days`, link: '/documents' }] : [] };
  },
  seed() {
    const cfo = { username: 'cfo', role: 'fin_controller' }, admin = { username: 'admin', role: 'admin' };
    const bands: [string, string, number, number | null, string, string][] = [
      ['gl_jv', 'Up to ৳50 lakh', 0, 50_00_000, 'fin_controller,md,admin', 'Finance controller signs routine vouchers'],
      ['gl_jv', 'Above ৳50 lakh', 50_00_000.01, null, 'md,admin', 'Board-delegated: MD signs large vouchers'],
      ['po_approval', 'Up to ৳1 crore', 0, 1_00_00_000, 'plant_head,md,admin', 'Display only — core PO approval does not yet read the matrix'],
      ['po_approval', 'Above ৳1 crore', 1_00_00_000.01, null, 'md,admin', 'Display only'],
      ['credit_override', 'Any amount', 0, null, 'sales_head,md,admin', 'Display only'],
    ];
    for (const [approval_type, label, min_amount, max_amount, approver_roles, notes] of bands)
      if (APPROVERS[approval_type]) insert('doc_approval_matrix', { approval_type, label, min_amount, max_amount, approver_roles, notes, levels: 1, active: 1, updated_by: 'admin', updated_at: nowIso() });
    const d = (days: number) => new Date(Date.parse(today()) + days * 86400_000).toISOString().slice(0, 10);
    const docs: [string, string, string, string, number, string][] = [
      ['Trade licence 2026-27', 'Statutory licence', 'Sitakunda Upazila Parishad', 'TL-7731/26', 210, 'valid'],
      ['Factory licence', 'Statutory licence', 'DIFE', 'CTG-FL-55120', 22, 'valid'],
      ['BSTI certification mark — B500DWR', 'Product certification', 'BSTI', 'CM-2116', 95, 'valid'],
      ['DoE environmental clearance (red category)', 'Environmental', 'Department of Environment', 'ECC-RED-1180', 12, 'renewal_in_progress'],
      ['Fire licence', 'Safety', 'Fire Service & Civil Defence', 'FSCD-CTG-3302', -4, 'expired'],
      ['Boiler certificate — RHF waste-heat boiler', 'Safety', 'Chief Inspector of Boilers', 'BC-0917', 41, 'valid'],
      ['Import Registration Certificate (IRC)', 'Import / export', 'CCI&E', 'IRC-260333', 160, 'valid'],
      ['ISO 9001:2015 certificate', 'ISO / management system', 'Bureau Veritas', 'BV-QMS-8812', 300, 'valid'],
      ['Explosives licence — gas cylinders', 'Safety', 'Department of Explosives', 'EXP-CTG-212', 27, 'valid'],
    ];
    for (const [title, category, authority, ref_no, exp, status] of docs)
      regCreate('doc_controlled', { title, category, authority, ref_no, issued_on: d(exp - 365), expires_on: d(exp), owner: category === 'Safety' ? 'HSE Officer' : 'Company Secretary', status }, admin);
    // A couple of genuine small files so the library is not empty (a one-page PDF and a CSV), with a second version.
    const pdf = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF').toString('base64');
    const tl = one("SELECT id FROM reg_doc_controlled WHERE title LIKE 'Trade licence%'")!;
    attach({ entity: 'reg_doc_controlled', entity_id: tl.id, title: 'Trade licence scan', doc_type: 'Licence / permit', filename: 'trade-licence-2026-27.pdf', mime: 'application/pdf', data: pdf, expires_on: d(210) }, cfo);
    const fire = one("SELECT id FROM reg_doc_controlled WHERE title = 'Fire licence'")!;
    attach({ entity: 'reg_doc_controlled', entity_id: fire.id, title: 'Fire licence scan', doc_type: 'Licence / permit', filename: 'fire-licence.pdf', mime: 'application/pdf', data: pdf, expires_on: d(-4) }, cfo);
    const jv = one("SELECT id FROM gl_jv WHERE status = 'posted' ORDER BY id LIMIT 1");
    if (jv) {
      const csv1 = Buffer.from('meter,kwh,amount\nAUX-1,152300,1751450\n').toString('base64');
      const csv2 = Buffer.from('meter,kwh,amount\nAUX-1,152300,1751450\nCOLONY,8100,93150\n').toString('base64');
      attach({ entity: 'gl_jv', entity_id: jv.id, title: 'Utility bill working', doc_type: 'Supporting voucher', filename: 'utility-working.csv', mime: 'text/csv', data: csv1 }, { username: 'accounts', role: 'accounts' });
      attach({ entity: 'gl_jv', entity_id: jv.id, title: 'Utility bill working', doc_type: 'Supporting voucher', filename: 'utility-working.csv', mime: 'text/csv', data: csv2 }, { username: 'accounts', role: 'accounts' });
    }
  },
} satisfies ModuleDef;
