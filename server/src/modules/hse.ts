// Module 21 — Health, Safety & Environment. Reference implementation of the module pattern:
// registers for the paperwork, one custom endpoint for KPIs, a dashboard alert and demo seed data.
import { addDemoUser, type ModuleDef } from '../modules.ts';
import { defineRegister, regCreate, regStatus } from '../registers.ts';
import { all, one, setClock, localDate } from '../db.ts';

const AREAS = ['EAF', 'LRF', 'CCM', 'RHF', 'Rolling mill', 'Scrap yard', 'FG yard', 'Gate', 'Substation', 'Workshop'];

export default {
  id: 'hse',
  title: 'Health, Safety & Environment',
  roles: { hse: 'HSE Officer' },
  access: { hse: 'w', melt: 'r', mill: 'r', grader: 'r' },
  init() {
    defineRegister({
      key: 'hse_incidents', title: 'Incidents & near-misses', module: 'hse', numbering: 'INC',
      description: 'Report from the shop floor; investigate, find the root cause and close with corrective action.',
      statuses: ['reported', 'investigating', 'capa_open', 'closed'],
      transitions: { reported: ['investigating'], investigating: ['capa_open', 'closed'], capa_open: ['closed'] },
      fields: [
        { k: 'occurred_at', label: 'Date', type: 'date', required: true },
        { k: 'area', label: 'Area', type: 'select', options: AREAS, required: true },
        { k: 'type', label: 'Type', type: 'select', options: ['Near miss', 'First aid', 'Medical treatment', 'Lost time injury', 'Fire', 'Property damage', 'Environmental'], required: true },
        { k: 'severity', label: 'Severity', type: 'select', options: ['Low', 'Medium', 'High', 'Critical'] },
        { k: 'person', label: 'Person involved', type: 'text' },
        { k: 'days_lost', label: 'Days lost', type: 'number', default: 0 },
        { k: 'description', label: 'What happened', type: 'textarea', required: true },
        { k: 'root_cause', label: 'Root cause', type: 'textarea' },
        { k: 'capa', label: 'Corrective / preventive action', type: 'textarea' },
        { k: 'capa_due', label: 'CAPA due', type: 'date', list: false },
      ],
      dueField: 'capa_due',
    });
    defineRegister({
      key: 'hse_permits', title: 'Permits to work', module: 'hse', numbering: 'PTW',
      description: 'Hot work, height, confined space and electrical isolation (LOTO) permits.',
      statuses: ['requested', 'approved', 'active', 'closed', 'cancelled'],
      transitions: { requested: ['approved', 'cancelled'], approved: ['active', 'cancelled'], active: ['closed'] },
      fields: [
        { k: 'type', label: 'Permit type', type: 'select', options: ['Hot work', 'Work at height', 'Confined space', 'Electrical isolation (LOTO)', 'Crane lift'], required: true },
        { k: 'area', label: 'Area', type: 'select', options: AREAS, required: true },
        { k: 'job', label: 'Job', type: 'text', required: true },
        { k: 'contractor', label: 'Performed by', type: 'text' },
        { k: 'valid_from', label: 'Valid from', type: 'date' },
        { k: 'valid_to', label: 'Valid to', type: 'date' },
        { k: 'gas_test_ok', label: 'Gas test OK', type: 'bool' },
        { k: 'precautions', label: 'Precautions', type: 'textarea' },
      ],
    });
    defineRegister({
      key: 'hse_inspections', title: 'Fire & safety equipment inspections', module: 'hse', numbering: 'FSI',
      statuses: ['ok', 'action_needed'],
      fields: [
        { k: 'equipment', label: 'Equipment', type: 'text', required: true },
        { k: 'location', label: 'Location', type: 'select', options: AREAS },
        { k: 'inspected_on', label: 'Inspected on', type: 'date' },
        { k: 'next_due', label: 'Next due', type: 'date' },
        { k: 'remarks', label: 'Remarks', type: 'text' },
      ],
      dueField: 'next_due',
    });
  },
  routes(api) {
    /** Safety KPIs. LTIFR = lost-time injuries × 1,000,000 ÷ man-hours. */
    api.get('/hse/kpis', (_req, res) => {
      const since = localDate(new Date(Date.now() - 365 * 86400_000));
      const byType = all('SELECT type, COUNT(*) n FROM reg_hse_incidents WHERE occurred_at >= ? GROUP BY type ORDER BY n DESC', since);
      const lti = byType.find((x) => x.type === 'Lost time injury')?.n ?? 0;
      const lastLti = one("SELECT MAX(occurred_at) d FROM reg_hse_incidents WHERE type = 'Lost time injury'")?.d;
      const daysSince = lastLti ? Math.floor((Date.now() - new Date(lastLti).getTime()) / 86400_000) : 365;
      // Man-hours come from HR attendance when the HR module is installed; otherwise an 850-head × 8 h × 26 d estimate.
      const hasHr = !!one("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'hr_attendance'");
      const att = hasHr ? one('SELECT COALESCE(SUM(hours),0) h, MIN(date) d0, COUNT(DISTINCT date) days FROM hr_attendance WHERE date >= ?', since)! : null;
      const hoursPerDay = att?.days ? att.h / att.days : 850 * 8;
      const manHours = att?.h ? (att.h * 365) / Math.max(att.days, 1) : 850 * 8 * 26 * 12; // annualised
      res.json({
        man_hours_source: att?.h ? 'HR attendance' : 'estimate (850 heads)',
        byType, lti, ltifr: Math.round(((lti * 1_000_000) / manHours) * 100) / 100, man_hours_since_lti: Math.round(daysSince * hoursPerDay), days_since_lti: daysSince,
        open: one("SELECT COUNT(*) n FROM reg_hse_incidents WHERE status != 'closed'")!.n,
        active_permits: one("SELECT COUNT(*) n FROM reg_hse_permits WHERE status = 'active'")!.n,
        byArea: all('SELECT area, COUNT(*) n FROM reg_hse_incidents WHERE occurred_at >= ? GROUP BY area ORDER BY n DESC', since),
      });
    });
  },
  dashboard() {
    const open = one("SELECT COUNT(*) n FROM reg_hse_incidents WHERE status != 'closed' AND severity IN ('High','Critical')")!.n;
    return { alerts: open ? [{ level: 'danger', text: `${open} high-severity safety incident(s) open`, link: '/hse' }] : [] };
  },
  seed() {
    addDemoUser('hse', 'HSE Officer', 'hse');
    const u = { username: 'hse', role: 'hse' };
    const rows: [number, string, string, string, string][] = [
      [62, 'Rolling mill', 'Lost time injury', 'High', 'Hand caught at cooling bed transfer while clearing a cobble'],
      [40, 'Scrap yard', 'Near miss', 'Medium', 'Sealed cylinder found in HMS load during magnet loading'],
      [25, 'EAF', 'First aid', 'Low', 'Minor burn from slag splash; PPE gloves worn'],
      [12, 'Gate', 'Near miss', 'Medium', 'Truck reversed into pedestrian walkway at weighbridge 2'],
      [3, 'CCM', 'Medical treatment', 'Medium', 'Eye irritation during tundish preparation'],
    ];
    for (const [ago, area, type, severity, description] of rows) {
      setClock(new Date(Date.now() - ago * 86400_000));
      const r = regCreate('hse_incidents', { occurred_at: localDate(new Date(Date.now() - ago * 86400_000)), area, type, severity, description, person: type === 'Near miss' ? '' : 'Worker (ID on file)', days_lost: type === 'Lost time injury' ? 6 : 0 }, u);
      if (ago > 20) { regStatus('hse_incidents', r.id, 'investigating', u); regStatus('hse_incidents', r.id, 'closed', u); }
    }
    setClock(null);
    for (const [type, area, job] of [['Hot work', 'Rolling mill', 'Stand 7 guide welding'], ['Electrical isolation (LOTO)', 'Substation', '33 kV breaker maintenance'], ['Confined space', 'CCM', 'Spray chamber cleaning']]) {
      const p = regCreate('hse_permits', { type, area, job, contractor: 'In-house maintenance', valid_from: localDate(new Date()), valid_to: localDate(new Date()), gas_test_ok: 1 }, u);
      regStatus('hse_permits', p.id, 'approved', u);
      if (type !== 'Confined space') regStatus('hse_permits', p.id, 'active', u);
    }
    for (const [equipment, location, ago, next] of [['Fire extinguisher bank (12)', 'EAF', 80, 10], ['Hydrant line pressure test', 'FG yard', 170, -5], ['Emergency eye-wash stations', 'CCM', 20, 70]] as const)
      regCreate('hse_inspections', { equipment, location, inspected_on: localDate(new Date(Date.now() - ago * 86400_000)), next_due: localDate(new Date(Date.now() + next * 86400_000)), status: next < 0 ? 'action_needed' : 'ok' }, u);
  },
} satisfies ModuleDef;
