<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '../../api';
import { store, can, toast } from '../../store';
import { num, tk, tkShort, pct, date } from '../../fmt';
import PageHead from '../../components/PageHead.vue';
import Kpi from '../../components/Kpi.vue';
import Chip from '../../components/Chip.vue';
import Modal from '../../components/Modal.vue';

type Tab = 'overview' | 'employees' | 'attendance' | 'leave' | 'payroll' | 'advances' | 'settlement' | 'settings';
const TABS: [Tab, string][] = [['overview', 'Overview'], ['employees', 'Employees'], ['attendance', 'Attendance'], ['leave', 'Leave'], ['payroll', 'Payroll'], ['advances', 'Advances'], ['settlement', 'Final settlement'], ['settings', 'Rates & rules']];
const DEPTS = ['Melt shop', 'CCM', 'Rolling mill', 'Maintenance', 'Quality control', 'Stores & yard', 'Admin, HR & Accounts', 'Sales & dispatch', 'Security'];
const route = useRoute(), router = useRouter();
const tab = ref<Tab>((route.query.tab as Tab) || 'overview');
watch(tab, (t) => { router.replace({ query: { ...route.query, tab: t } }); load(); });
const w = computed(() => can('hr', 'w'));
const today = new Date(Date.now() + 6 * 3600_000).toISOString().slice(0, 10);
const yesterday = new Date(Date.now() + 6 * 3600_000 - 86400_000).toISOString().slice(0, 10);
const lastMonth = (() => { const d = new Date(today + 'T00:00:00Z'); d.setUTCDate(0); return d.toISOString().slice(0, 7); })();

const ov = ref<any>(null), emps = ref<any[]>([]), att = ref<any[]>([]), attSum = ref<any[]>([]), leaves = ref<any[]>([]), runs = ref<any[]>([]), advances = ref<any[]>([]), settlements = ref<any[]>([]), settings = ref<any>(null);
const q = ref(''), dept = ref(''), status = ref('active'), attDate = ref(yesterday), attMonth = ref(lastMonth), attMode = ref<'day' | 'month'>('day'), leaveStatus = ref('applied');
async function load() {
  if (tab.value === 'overview') ov.value = await api.get('/hr/overview');
  if (['employees', 'settlement', 'advances'].includes(tab.value) || !emps.value.length) emps.value = await api.get(`/hr/employees?status=${status.value}${dept.value ? `&department=${encodeURIComponent(dept.value)}` : ''}${q.value ? `&q=${encodeURIComponent(q.value)}` : ''}`);
  if (tab.value === 'attendance') attMode.value === 'day' ? (att.value = await api.get(`/hr/attendance?date=${attDate.value}`)) : (attSum.value = await api.get(`/hr/attendance/summary?month=${attMonth.value}`));
  if (tab.value === 'leave') leaves.value = await api.get(`/hr/leaves${leaveStatus.value ? `?status=${leaveStatus.value}` : ''}`);
  if (tab.value === 'payroll') runs.value = await api.get('/hr/payroll');
  if (tab.value === 'advances') advances.value = await api.get('/hr/advances');
  if (tab.value === 'settlement') settlements.value = await api.get('/hr/settlements');
  if (tab.value === 'settings') settings.value = await api.get('/hr/settings');
}
onMounted(load);

/* Employees */
const emp = ref<any>(null), edit = ref<any>(null);
async function openEmp(e: any) { emp.value = await api.get(`/hr/employees/${e.id}`); }
const newEmp = () => (edit.value = { name: '', gender: 'M', category: 'worker', grade: 'W1', department: 'Rolling mill', designation: '', shift_group: 'A', weekly_off: 5, join_date: today, pay_mode: 'bkash', bank_name: '', account_no: '', phone: '', nid: '', basic: 10000, medical: 750, conveyance: 450, food: 1250, pf_member: 0, tax_monthly: 0 });
async function saveEmp() {
  const body = { ...edit.value, house_rent: edit.value.house_rent ?? Math.round(edit.value.basic * 0.5) };
  const r = edit.value.id ? await api.put(`/hr/employees/${edit.value.id}`, body) : await api.post('/hr/employees', body);
  toast(`${r.code} ${r.name} saved`);
  edit.value = null;
  load();
}

/* Attendance */
const mark = async (a: any, st: string) => { await api.post('/hr/attendance', { employee_id: a.employee_id, date: attDate.value, status: st, ot_hours: a.ot_hours ?? 0 }); a.status = st; toast(`${a.code} marked ${st}`, 'info'); };
const attStats = computed(() => ({ P: att.value.filter((a) => a.status === 'P').length, A: att.value.filter((a) => a.status === 'A').length, L: att.value.filter((a) => a.status === 'L').length, none: att.value.filter((a) => !a.status).length }));

/* Leave */
const lv = ref<any>(null);
async function decide(l: any, decision: string) { await api.post(`/hr/leaves/${l.id}/decide`, { decision }); toast(`${l.no} ${decision}`); load(); }
async function applyLv() { const r = await api.post('/hr/leaves', lv.value); toast(`${r.no} applied for ${r.days} day(s)`); lv.value = null; leaveStatus.value = 'applied'; load(); }

/* Payroll */
const run = ref<any>(null), newRun = ref<any>(null), psQ = ref('');
async function openRun(r: any) { run.value = await api.get(`/hr/payroll/${r.id}`); }
async function createRun() { const r = await api.post('/hr/payroll', newRun.value); toast(`Payroll ${r.no} computed for ${r.employees} employees`); newRun.value = null; await load(); openRun(r); }
async function runAct(action: string) {
  const r = await api.post(`/hr/payroll/${run.value.id}/${action}`);
  toast(action === 'submit' ? `Sent for approval — a different approver (MD / Plant Head) must decide` : `Payroll ${r.no}: ${r.status.replace('_', ' ')}`);
  await openRun(r);
  load();
}
async function download(url: string, name: string) {
  const res = await fetch('/api' + url, { headers: { authorization: `Bearer ${store.token}` } });
  if (!res.ok) { toast((await res.json().catch(() => ({}))).error ?? 'Download failed', 'error'); return; }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(await res.blob());
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}
const psRows = computed(() => (run.value?.payslips ?? []).filter((p: any) => !psQ.value || `${p.code} ${p.name} ${p.department}`.toLowerCase().includes(psQ.value.toLowerCase())));
const runSum = (k: string) => (run.value?.payslips ?? []).reduce((s: number, p: any) => s + p[k], 0);

/* Advances */
const adv = ref<any>(null);
async function saveAdv() { await api.post('/hr/advances', adv.value); toast('Advance recorded — recovered through payroll'); adv.value = null; load(); }

/* Settlement */
const fs = ref<any>({ employee_id: '', date: today, reason: 'resignation', notice_served_days: 60 }), quote = ref<any>(null);
async function getQuote() { quote.value = await api.get(`/hr/employees/${fs.value.employee_id}/settlement?date=${fs.value.date}&reason=${fs.value.reason}&notice_served_days=${fs.value.notice_served_days}`); }
async function settle() {
  if (!confirm(`Settle ${quote.value.employee.name} for ${tk(quote.value.net)}? The employee will be marked separated.`)) return;
  const r = await api.post(`/hr/employees/${fs.value.employee_id}/settle`, fs.value);
  toast(`Final settlement ${r.no} posted (${r.journal_no})`);
  quote.value = null;
  load();
}
async function saveSettings() { await api.put('/hr/settings', settings.value); toast('Payroll rules saved'); }
const SETTING_LABELS: Record<string, string> = {
  std_hours_per_month: 'Standard hours / month (OT divisor)', ot_multiplier: 'Overtime multiplier (× basic hourly)', attendance_bonus_worker: 'Attendance bonus — workers (Tk)', attendance_bonus_max_late_days: 'Attendance bonus: max late days',
  incentive_melt_per_mt: 'Production incentive — melt/CCM (Tk per MT liquid)', incentive_mill_per_mt: 'Production incentive — mill (Tk per MT rebar)', pf_employee_pct: 'PF employee % of basic', pf_employer_pct: 'PF employer % of basic', pf_vesting_years: 'PF employer share vests after (years)',
  festival_bonus_pct_basic: 'Festival bonus % of basic', festival_bonus_min_service_months: 'Festival bonus: min service (months)', el_days_per_worked_days: 'Earned leave: 1 day per N days worked', notice_days: 'Resignation notice (days)',
  gratuity_days_per_year: 'Gratuity days per year', gratuity_days_per_year_10plus: 'Gratuity days per year (10+ years)', shift_hours: 'Shift length (hours)',
};
</script>

<template>
  <PageHead title="HR & Payroll" sub="Employee master, rosters and attendance, leave, salary structure with overtime and production incentive, payroll with maker-checker, payslips and bank/MFS advice.">
    <button v-if="w && tab === 'employees'" class="btn-primary" @click="newEmp">+ Employee</button>
    <button v-if="w && tab === 'leave'" class="btn-primary" @click="lv = { employee_id: '', type: 'CL', from_date: today, to_date: today, reason: '' }">+ Leave on behalf</button>
    <button v-if="w && tab === 'payroll'" class="btn-primary" @click="newRun = { month: lastMonth, festival_bonus: '' }">+ Payroll run</button>
    <button v-if="w && tab === 'advances'" class="btn-primary" @click="adv = { employee_id: '', amount: 10000, installment: 2500, purpose: '' }">+ Salary advance</button>
  </PageHead>
  <div class="tabs mb-4 overflow-x-auto"><span v-for="[k, l] in TABS" :key="k" :class="['tab whitespace-nowrap', tab === k && 'active']" @click="tab = k">{{ l }}</span></div>

  <template v-if="tab === 'overview' && ov">
    <div class="mb-5 grid grid-cols-2 gap-3 md:grid-cols-5">
      <Kpi label="Active employees" :value="num(ov.active)" />
      <Kpi label="Attendance yesterday" :value="pct(ov.yesterday.pct)" :sub="`${ov.yesterday.present} of ${ov.yesterday.rostered} rostered`" :tone="ov.yesterday.pct >= 95 ? 'ok' : 'warn'" />
      <Kpi label="Man-hours MTD" :value="num(ov.mtd.man_hours)" :sub="`OT ${num(ov.mtd.ot_hours)} h`" />
      <Kpi label="Man-hours last month" :value="num(ov.last_month.man_hours)" :sub="`OT ${num(ov.last_month.ot_hours)} h`" />
      <Kpi label="Leave applications" :value="num(ov.pending_leaves)" :tone="ov.pending_leaves ? 'warn' : undefined" to="/hr?tab=leave" />
    </div>
    <div class="grid gap-4 lg:grid-cols-2">
      <div class="card overflow-x-auto"><div class="card-h">Headcount</div>
        <table class="tbl"><thead><tr><th>Department</th><th class="num">Worker</th><th class="num">Staff</th><th class="num">Mgmt</th></tr></thead>
          <tbody><tr v-for="d in DEPTS" :key="d"><td>{{ d }}</td><td v-for="c in ['worker', 'staff', 'management']" :key="c" class="num">{{ ov.headcount.find((h: any) => h.department === d && h.category === c)?.n ?? '' }}</td></tr></tbody></table></div>
      <div class="card overflow-x-auto"><div class="card-h">Payroll runs</div>
        <table class="tbl"><thead><tr><th>Run</th><th>Month</th><th class="num">Gross</th><th class="num">OT</th><th class="num">Incentive</th><th>Status</th></tr></thead>
          <tbody><tr v-for="r in ov.runs" :key="r.id"><td>{{ r.no }}</td><td>{{ r.month }}</td><td class="num">{{ tkShort(r.gross) }}</td><td class="num">{{ tkShort(ov.monthly_cost.find((m: any) => m.month === r.month)?.ot) }}</td><td class="num">{{ tkShort(ov.monthly_cost.find((m: any) => m.month === r.month)?.incentive) }}</td><td><Chip :s="r.status" /></td></tr></tbody></table>
        <p v-if="!ov.runs.length" class="p-4 text-sm text-slate-500">No payroll runs yet.</p></div>
    </div>
  </template>

  <template v-if="tab === 'employees'">
    <div class="mb-3 flex flex-wrap gap-2">
      <input v-model="q" class="input max-w-xs" placeholder="Search name, code, designation" @keyup.enter="load" />
      <select v-model="dept" class="input w-auto" @change="load"><option value="">All departments</option><option v-for="d in DEPTS" :key="d">{{ d }}</option></select>
      <select v-model="status" class="input w-auto" @change="load"><option value="active">Active</option><option value="separated">Separated</option><option value="">All</option></select>
    </div>
    <div class="card overflow-x-auto">
      <table class="tbl">
        <thead><tr><th>Code</th><th>Name</th><th>Category</th><th>Department</th><th>Designation</th><th>Shift</th><th>Joined</th><th class="num">Gross / month</th><th>Pay to</th><th>Status</th></tr></thead>
        <tbody><tr v-for="e in emps" :key="e.id" class="cursor-pointer" @click="openEmp(e)"><td class="font-medium text-navy">{{ e.code }}</td><td>{{ e.name }}</td><td>{{ e.category }} · {{ e.grade }}</td><td>{{ e.department }}</td><td>{{ e.designation }}</td><td>{{ e.shift_group }}</td><td>{{ date(e.join_date) }}</td><td class="num">{{ tk(e.gross_fixed) }}</td><td class="text-xs">{{ e.pay_mode }} {{ e.account_no }}</td><td><Chip :s="e.status === 'active' ? 'ok' : 'cancelled'" :label="e.status" /></td></tr></tbody>
      </table>
      <p v-if="!emps.length" class="p-4 text-sm text-slate-500">No employees match.</p>
    </div>
  </template>

  <template v-if="tab === 'attendance'">
    <div class="mb-3 flex flex-wrap items-end gap-2">
      <select v-model="attMode" class="input w-auto" @change="load"><option value="day">Daily register</option><option value="month">Monthly summary</option></select>
      <input v-if="attMode === 'day'" v-model="attDate" type="date" :max="today" class="input w-auto" @change="load" />
      <input v-else v-model="attMonth" type="month" class="input w-auto" @change="load" />
      <span v-if="attMode === 'day'" class="pb-2 text-sm text-slate-500">Present {{ attStats.P }} · absent {{ attStats.A }} · leave {{ attStats.L }} · unmarked {{ attStats.none }}</span>
    </div>
    <div v-if="attMode === 'day'" class="card overflow-x-auto">
      <table class="tbl"><thead><tr><th>Code</th><th>Name</th><th>Department</th><th>Roster</th><th>In / out</th><th class="num">Hours</th><th class="num">OT</th><th class="num">Late</th><th>Status</th><th v-if="w"></th></tr></thead>
        <tbody><tr v-for="a in att" :key="a.employee_id"><td>{{ a.code }}</td><td>{{ a.name }}</td><td>{{ a.department }}</td><td>{{ a.roster_shift }}</td><td>{{ a.in_time ?? '—' }} – {{ a.out_time ?? '' }}</td><td class="num">{{ a.hours ?? '' }}</td><td class="num">{{ a.ot_hours || '' }}</td><td class="num">{{ a.late_min ? a.late_min + 'm' : '' }}</td>
          <td><Chip v-if="a.status" :s="a.status === 'P' ? 'ok' : a.status === 'A' ? 'danger' : 'pending'" :label="({ P: 'present', A: 'absent', L: 'leave', W: 'weekly off', H: 'holiday' } as any)[a.status]" /><span v-else class="text-xs text-slate-400">unmarked</span></td>
          <td v-if="w" class="whitespace-nowrap"><button v-for="s in ['P', 'A', 'W']" :key="s" class="btn-ghost btn-sm mr-0.5" @click="mark(a, s)">{{ s }}</button></td></tr></tbody></table>
    </div>
    <div v-else class="card overflow-x-auto">
      <table class="tbl"><thead><tr><th>Code</th><th>Name</th><th>Department</th><th class="num">Present</th><th class="num">Absent</th><th class="num">Leave</th><th class="num">Off / holiday</th><th class="num">Late days</th><th class="num">OT h</th><th class="num">Man-hours</th></tr></thead>
        <tbody><tr v-for="a in attSum" :key="a.id"><td>{{ a.code }}</td><td>{{ a.name }}</td><td>{{ a.department }}</td><td class="num">{{ a.present }}</td><td class="num" :class="a.absent > 2 ? 'text-bad' : ''">{{ a.absent }}</td><td class="num">{{ a.leave }}</td><td class="num">{{ a.off }}</td><td class="num">{{ a.late }}</td><td class="num">{{ a.ot_hours }}</td><td class="num">{{ num(a.hours) }}</td></tr></tbody></table>
    </div>
  </template>

  <template v-if="tab === 'leave'">
    <div class="mb-3"><select v-model="leaveStatus" class="input w-auto" @change="load"><option value="applied">Awaiting decision</option><option value="approved">Approved</option><option value="rejected">Rejected</option><option value="">All</option></select></div>
    <div class="card overflow-x-auto">
      <table class="tbl"><thead><tr><th>No</th><th>Employee</th><th>Type</th><th>From</th><th>To</th><th class="num">Days</th><th>Reason</th><th>Applied by</th><th>Status</th><th></th></tr></thead>
        <tbody><tr v-for="l in leaves" :key="l.id"><td>{{ l.no }}</td><td>{{ l.code }} {{ l.name }}<div class="text-xs text-slate-400">{{ l.department }}</div></td><td>{{ l.type }}</td><td>{{ date(l.from_date) }}</td><td>{{ date(l.to_date) }}</td><td class="num">{{ l.days }}</td><td class="text-xs">{{ l.reason }}</td><td class="text-xs">{{ l.applied_by }}</td><td><Chip :s="l.status" /></td>
          <td class="whitespace-nowrap"><template v-if="w && l.status === 'applied' && l.applied_by !== store.user?.username"><button class="btn-ok btn-sm" @click="decide(l, 'approved')">Approve</button> <button class="btn-bad btn-sm" @click="decide(l, 'rejected')">Reject</button></template></td></tr></tbody></table>
      <p v-if="!leaves.length" class="p-4 text-sm text-slate-500">Nothing here.</p>
    </div>
  </template>

  <template v-if="tab === 'payroll'">
    <div class="card overflow-x-auto">
      <table class="tbl"><thead><tr><th>Run</th><th>Month</th><th>Festival bonus</th><th class="num">Employees</th><th class="num">Gross</th><th class="num">Deductions</th><th class="num">Net pay</th><th>Maker / checker</th><th>GL</th><th>Status</th></tr></thead>
        <tbody><tr v-for="r in runs" :key="r.id" class="cursor-pointer" @click="openRun(r)"><td class="font-medium text-navy">{{ r.no }}</td><td>{{ r.month }}</td><td>{{ r.festival_bonus ?? '—' }}</td><td class="num">{{ r.employees }}</td><td class="num">{{ tk(r.gross) }}</td><td class="num">{{ tk(r.deductions) }}</td><td class="num font-semibold">{{ tk(r.net) }}</td><td class="text-xs">{{ r.created_by }} / {{ r.approved_by ?? '—' }}</td><td class="text-xs">{{ r.journal_no ?? '' }}</td><td><Chip :s="r.status" /></td></tr></tbody></table>
      <p v-if="!runs.length" class="p-4 text-sm text-slate-500">No payroll runs yet.</p>
    </div>
  </template>

  <template v-if="tab === 'advances'">
    <div class="card overflow-x-auto">
      <table class="tbl"><thead><tr><th>No</th><th>Employee</th><th>Date</th><th>Purpose</th><th class="num">Amount</th><th class="num">Installment</th><th class="num">Recovered</th><th class="num">Balance</th><th>Status</th></tr></thead>
        <tbody><tr v-for="a in advances" :key="a.id"><td>{{ a.no }}</td><td>{{ a.code }} {{ a.name }}</td><td>{{ date(a.date) }}</td><td>{{ a.purpose }}</td><td class="num">{{ tk(a.amount) }}</td><td class="num">{{ tk(a.installment) }}</td><td class="num">{{ tk(a.recovered) }}</td><td class="num">{{ tk(a.amount - a.recovered) }}</td><td><Chip :s="a.status === 'open' ? 'pending' : 'ok'" :label="a.status" /></td></tr></tbody></table>
      <p v-if="!advances.length" class="p-4 text-sm text-slate-500">No advances.</p>
    </div>
  </template>

  <template v-if="tab === 'settlement'">
    <div class="grid gap-4 lg:grid-cols-[1fr_1.3fr]">
      <div class="card p-4">
        <div class="mb-2 text-xs font-semibold text-slate-500 uppercase">Final settlement calculator</div>
        <div class="grid grid-cols-2 gap-2">
          <div class="col-span-2"><label class="label">Employee</label><select v-model.number="fs.employee_id" class="input"><option value="">— select —</option><option v-for="e in emps.filter((x) => x.status === 'active')" :key="e.id" :value="e.id">{{ e.code }} · {{ e.name }} ({{ e.department }})</option></select></div>
          <div><label class="label">Separation date</label><input v-model="fs.date" type="date" class="input" /></div>
          <div><label class="label">Reason</label><select v-model="fs.reason" class="input"><option v-for="r in ['resignation', 'retirement', 'termination', 'retrenchment', 'dismissal', 'death']" :key="r">{{ r }}</option></select></div>
          <div><label class="label">Notice served (days)</label><input v-model.number="fs.notice_served_days" type="number" class="input" /></div>
        </div>
        <button class="btn-primary mt-3" :disabled="!fs.employee_id" @click="getQuote">Calculate</button>
        <div v-if="quote" class="mt-4 text-sm">
          <div class="mb-2 font-semibold">{{ quote.employee.name }} · {{ num(quote.service_years, 1) }} years' service</div>
          <div v-for="[l, v] in ([['Unpaid salary (' + quote.components.unpaid_days + ' days from ' + date(quote.components.window_from) + ')', quote.components.unpaid_salary], ['Earned-leave encashment (' + quote.components.el_balance_days + ' days)', quote.components.leave_encashment], ['Notice pay', quote.components.notice_pay], ['Gratuity (' + quote.components.gratuity_days_per_year + ' days × ' + quote.components.gratuity_years + ' yrs)', quote.components.gratuity], ['Provident fund refund' + (quote.components.pf_employer_vested ? ' (incl. employer share)' : ' (own share only)'), quote.components.pf_refund], ['Less: notice shortfall', -quote.components.notice_shortfall_deduction], ['Less: advance outstanding', -quote.components.advance_recovery]] as [string, number][])" :key="l" class="flex justify-between border-b border-slate-100 py-1"><span class="text-slate-600">{{ l }}</span><span class="tabular-nums">{{ tk(v) }}</span></div>
          <div class="flex justify-between py-2 text-base font-semibold"><span>Net payable</span><span>{{ tk(quote.net) }}</span></div>
          <div class="text-xs text-slate-500">{{ quote.components.gratuity_basis }}</div>
          <button v-if="w" class="btn-navy mt-3" @click="settle">Settle & post</button>
        </div>
      </div>
      <div class="card overflow-x-auto"><div class="card-h">Settlements</div>
        <table class="tbl"><thead><tr><th>No</th><th>Employee</th><th>Date</th><th>Reason</th><th class="num">Net</th><th>GL</th></tr></thead>
          <tbody><tr v-for="s in settlements" :key="s.id"><td>{{ s.no }}</td><td>{{ s.code }} {{ s.name }}</td><td>{{ date(s.separation_date) }}</td><td>{{ s.reason }}</td><td class="num">{{ tk(s.net) }}</td><td class="text-xs">{{ s.journal_no }}</td></tr></tbody></table>
        <p v-if="!settlements.length" class="p-4 text-sm text-slate-500">No settlements yet.</p></div>
    </div>
  </template>

  <template v-if="tab === 'settings' && settings">
    <div class="card max-w-3xl p-4">
      <p class="mb-3 text-sm text-slate-500">Bangladesh Labour Act 2006 defaults — every rate is configurable. Changes apply to the next payroll computation and are recorded in the audit log.</p>
      <div class="grid gap-3 md:grid-cols-2"><div v-for="(v, k) in settings" :key="k"><label class="label">{{ SETTING_LABELS[k] ?? k }}</label><input v-model.number="settings[k]" type="number" step="any" class="input" :disabled="!w" /></div></div>
      <button v-if="w" class="btn-primary mt-4" @click="saveSettings">Save</button>
    </div>
  </template>

  <!-- Employee detail -->
  <Modal v-if="emp" :title="`${emp.code} · ${emp.name}`" wide @close="emp = null">
    <div class="grid gap-3 text-sm md:grid-cols-3">
      <div><div class="text-slate-500">Position</div>{{ emp.designation }} · {{ emp.category }} {{ emp.grade }}<br />{{ emp.department }} · shift {{ emp.shift_group }}<br />Joined {{ date(emp.join_date) }}</div>
      <div><div class="text-slate-500">Salary (monthly)</div>Basic {{ tk(emp.basic) }} · HR {{ tk(emp.house_rent) }}<br />Medical {{ tk(emp.medical) }} · Conv. {{ tk(emp.conveyance) }} · Food {{ tk(emp.food) }}<br /><b>Gross {{ tk(emp.gross_fixed) }}</b> · PF {{ emp.pf_member ? 'member' : '—' }} · TDS {{ tk(emp.tax_monthly) }}</div>
      <div><div class="text-slate-500">Payment</div>{{ emp.pay_mode }} {{ emp.bank_name ?? '' }}<br />{{ emp.account_no }}<br /><span class="text-xs text-slate-400">NID {{ emp.nid }} · {{ emp.phone }}</span></div>
    </div>
    <div class="mt-4 text-xs font-semibold text-slate-500 uppercase">Leave balances ({{ today.slice(0, 4) }})</div>
    <div class="mt-1 grid grid-cols-2 gap-2 md:grid-cols-5"><div v-for="b in emp.balances.filter((x: any) => x.paid)" :key="b.code" class="rounded-lg border border-slate-200 p-2 text-sm"><b>{{ b.code }}</b> {{ num(b.balance, 1) }}<div class="text-xs text-slate-400">{{ num(b.taken) }} taken of {{ num(b.entitled, 1) }}</div></div></div>
    <div v-if="emp.settlement" class="mt-3 rounded-lg bg-slate-50 p-3 text-sm">Separated {{ date(emp.settlement.separation_date) }} ({{ emp.settlement.reason }}) — settlement {{ emp.settlement.no }} {{ tk(emp.settlement.net) }}</div>
    <template #footer><button v-if="w && emp.status === 'active'" class="btn-ghost" @click="edit = { ...emp }; emp = null">Edit</button><button class="btn-ghost" @click="emp = null">Close</button></template>
  </Modal>

  <Modal v-if="edit" :title="edit.id ? `Edit ${edit.code}` : 'New employee'" wide @close="edit = null">
    <div class="grid grid-cols-2 gap-3 md:grid-cols-4">
      <div class="col-span-2"><label class="label">Name</label><input v-model="edit.name" class="input" /></div>
      <div><label class="label">Gender</label><select v-model="edit.gender" class="input"><option value="M">Male</option><option value="F">Female</option></select></div>
      <div><label class="label">Joined</label><input v-model="edit.join_date" type="date" class="input" /></div>
      <div><label class="label">Category</label><select v-model="edit.category" class="input"><option>worker</option><option>staff</option><option>management</option></select></div>
      <div><label class="label">Grade</label><input v-model="edit.grade" class="input" /></div>
      <div><label class="label">Department</label><select v-model="edit.department" class="input"><option v-for="d in DEPTS" :key="d">{{ d }}</option></select></div>
      <div><label class="label">Designation</label><input v-model="edit.designation" class="input" /></div>
      <div><label class="label">Shift group</label><select v-model="edit.shift_group" class="input"><option>A</option><option>B</option><option>C</option><option value="G">G (general)</option></select></div>
      <div><label class="label">Weekly off</label><select v-model.number="edit.weekly_off" class="input"><option v-for="(d, i) in ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']" :key="i" :value="i">{{ d }}</option></select></div>
      <div><label class="label">Phone</label><input v-model="edit.phone" class="input" /></div>
      <div><label class="label">NID</label><input v-model="edit.nid" class="input" /></div>
      <div><label class="label">Basic</label><input v-model.number="edit.basic" type="number" class="input" /></div>
      <div><label class="label">House rent</label><input v-model.number="edit.house_rent" type="number" class="input" :placeholder="String(Math.round(edit.basic * 0.5))" /></div>
      <div><label class="label">Medical</label><input v-model.number="edit.medical" type="number" class="input" /></div>
      <div><label class="label">Conveyance</label><input v-model.number="edit.conveyance" type="number" class="input" /></div>
      <div><label class="label">Food</label><input v-model.number="edit.food" type="number" class="input" /></div>
      <div><label class="label">Monthly TDS</label><input v-model.number="edit.tax_monthly" type="number" class="input" /></div>
      <div><label class="label">PF member</label><select v-model.number="edit.pf_member" class="input"><option :value="1">Yes</option><option :value="0">No</option></select></div>
      <div><label class="label">Pay mode</label><select v-model="edit.pay_mode" class="input"><option value="bank">Bank</option><option value="bkash">bKash</option><option value="nagad">Nagad</option><option value="cash">Cash</option></select></div>
      <div v-if="edit.pay_mode === 'bank'"><label class="label">Bank & branch</label><input v-model="edit.bank_name" class="input" /></div>
      <div v-if="edit.pay_mode !== 'cash'"><label class="label">{{ edit.pay_mode === 'bank' ? 'Account no.' : 'Wallet (01…)' }}</label><input v-model="edit.account_no" class="input" :placeholder="edit.id ? 'leave masked value to keep' : ''" /></div>
    </div>
    <template #footer><button class="btn-ghost" @click="edit = null">Cancel</button><button class="btn-primary" @click="saveEmp">Save</button></template>
  </Modal>

  <Modal v-if="lv" title="Leave application" @close="lv = null">
    <div class="grid grid-cols-2 gap-3">
      <div class="col-span-2"><label class="label">Employee</label><select v-model.number="lv.employee_id" class="input"><option value="">— select —</option><option v-for="e in emps.filter((x) => x.status === 'active')" :key="e.id" :value="e.id">{{ e.code }} · {{ e.name }}</option></select></div>
      <div><label class="label">Type</label><select v-model="lv.type" class="input"><option value="CL">Casual</option><option value="SL">Sick</option><option value="EL">Earned</option><option value="ML">Maternity</option><option value="LWP">Without pay</option></select></div>
      <div></div>
      <div><label class="label">From</label><input v-model="lv.from_date" type="date" class="input" /></div>
      <div><label class="label">To</label><input v-model="lv.to_date" type="date" class="input" /></div>
      <div class="col-span-2"><label class="label">Reason</label><input v-model="lv.reason" class="input" /></div>
    </div>
    <template #footer><button class="btn-ghost" @click="lv = null">Cancel</button><button class="btn-primary" @click="applyLv">Apply</button></template>
  </Modal>

  <Modal v-if="newRun" title="New payroll run" @close="newRun = null">
    <div class="grid grid-cols-2 gap-3">
      <div><label class="label">Month (completed)</label><input v-model="newRun.month" type="month" class="input" /></div>
      <div><label class="label">Include festival bonus</label><select v-model="newRun.festival_bonus" class="input"><option value="">None</option><option>Eid-ul-Fitr</option><option>Eid-ul-Adha</option><option>Durga Puja</option><option>Christmas</option><option>Buddha Purnima</option></select></div>
    </div>
    <p class="mt-3 text-xs text-slate-500">Computes every payslip from attendance, approved leave, overtime (2× basic hourly), production incentive from that month's heat and rolling tonnage, PF, TDS, advances and absence.</p>
    <template #footer><button class="btn-ghost" @click="newRun = null">Cancel</button><button class="btn-primary" @click="createRun">Compute</button></template>
  </Modal>

  <Modal v-if="adv" title="Salary advance" @close="adv = null">
    <div class="grid grid-cols-2 gap-3">
      <div class="col-span-2"><label class="label">Employee</label><select v-model.number="adv.employee_id" class="input"><option value="">— select —</option><option v-for="e in emps.filter((x) => x.status === 'active')" :key="e.id" :value="e.id">{{ e.code }} · {{ e.name }}</option></select></div>
      <div><label class="label">Amount</label><input v-model.number="adv.amount" type="number" class="input" /></div>
      <div><label class="label">Monthly installment</label><input v-model.number="adv.installment" type="number" class="input" /></div>
      <div class="col-span-2"><label class="label">Purpose</label><input v-model="adv.purpose" class="input" /></div>
    </div>
    <template #footer><button class="btn-ghost" @click="adv = null">Cancel</button><button class="btn-primary" @click="saveAdv">Record</button></template>
  </Modal>

  <Modal v-if="run" :title="`Payroll ${run.no} · ${run.month}`" wide @close="run = null">
    <div class="mb-3 grid grid-cols-2 gap-3 md:grid-cols-5">
      <Kpi label="Employees" :value="num(run.employees)" /><Kpi label="Gross" :value="tkShort(run.gross)" /><Kpi label="Deductions" :value="tkShort(run.deductions)" /><Kpi label="Net pay" :value="tkShort(run.net)" tone="accent" /><Kpi label="Employer PF" :value="tkShort(run.employer_pf)" />
    </div>
    <div class="mb-3 grid grid-cols-2 gap-2 text-xs text-slate-600 md:grid-cols-4">
      <div>OT: <b>{{ tk(runSum('ot_amount')) }}</b> ({{ num(runSum('ot_hours')) }} h)</div><div>Production incentive: <b>{{ tk(runSum('incentive')) }}</b></div><div>Attendance bonus: <b>{{ tk(runSum('attendance_bonus')) }}</b></div><div>Festival bonus: <b>{{ tk(runSum('festival_bonus')) }}</b></div>
      <div>Absence: <b>{{ tk(runSum('absence_deduction')) }}</b></div><div>PF (employee): <b>{{ tk(runSum('pf_employee')) }}</b></div><div>TDS: <b>{{ tk(runSum('tax')) }}</b></div><div>Advances: <b>{{ tk(runSum('advance')) }}</b></div>
    </div>
    <div class="mb-3 flex flex-wrap items-center gap-2">
      <Chip :s="run.status" />
      <template v-if="w">
        <button v-if="['draft', 'rejected'].includes(run.status)" class="btn-ghost btn-sm" @click="runAct('recompute')">Recompute</button>
        <button v-if="['draft', 'rejected'].includes(run.status)" class="btn-primary btn-sm" @click="runAct('submit')">Submit for approval</button>
        <button v-if="['draft', 'rejected'].includes(run.status)" class="btn-ghost btn-sm text-bad" @click="runAct('cancel')">Cancel run</button>
        <button v-if="run.status === 'approved'" class="btn-ok btn-sm" @click="runAct('pay')">Mark disbursed (post payment)</button>
        <template v-if="['approved', 'paid'].includes(run.status)">
          <button class="btn-ghost btn-sm" @click="download(`/hr/payroll/${run.id}/advice.csv?channel=bank`, `salary-advice-${run.month}-bank.csv`)">Bank advice CSV</button>
          <button class="btn-ghost btn-sm" @click="download(`/hr/payroll/${run.id}/advice.csv?channel=mfs`, `salary-advice-${run.month}-mfs.csv`)">bKash/Nagad advice CSV</button>
          <button class="btn-ghost btn-sm" @click="download(`/hr/payroll/${run.id}/advice.csv?channel=cash`, `salary-${run.month}-cash.csv`)">Cash sheet</button>
        </template>
      </template>
      <span v-if="run.status === 'pending_approval'" class="text-xs text-slate-500">Waiting for MD / Plant Head in Approvals (the maker cannot approve).</span>
      <span v-if="run.journal_no" class="text-xs text-slate-500">GL {{ run.journal_no }}{{ run.pay_journal_no ? ` · payment ${run.pay_journal_no}` : '' }}</span>
      <input v-model="psQ" class="input ml-auto max-w-[200px] py-1" placeholder="Filter payslips" />
    </div>
    <div class="max-h-[50vh] overflow-auto">
      <table class="tbl text-xs">
        <thead><tr><th>Employee</th><th class="num">Days P/A/L</th><th class="num">OT h</th><th class="num">Fixed</th><th class="num">OT</th><th class="num">Incentive</th><th class="num">Bonus</th><th class="num">Gross</th><th class="num">Deductions</th><th class="num">Net</th><th>Pay to</th><th></th></tr></thead>
        <tbody><tr v-for="p in psRows" :key="p.id"><td>{{ p.code }} {{ p.name }}<div class="text-slate-400">{{ p.department }}</div></td><td class="num">{{ p.present }}/{{ p.absent }}/{{ p.paid_leave }}</td><td class="num">{{ p.ot_hours || '' }}</td><td class="num">{{ num(p.basic + p.house_rent + p.medical + p.conveyance + p.food) }}</td><td class="num">{{ num(p.ot_amount) }}</td><td class="num">{{ num(p.incentive) }}</td><td class="num">{{ num(p.attendance_bonus + p.festival_bonus) }}</td><td class="num">{{ num(p.gross) }}</td><td class="num">{{ num(p.total_deduction) }}</td><td class="num font-semibold">{{ num(p.net) }}</td><td>{{ p.pay_mode }} {{ p.account_no }}</td>
          <td><a :href="`/print/payslip/${p.id}`" target="_blank" class="text-molten">Payslip</a></td></tr></tbody>
      </table>
    </div>
  </Modal>
</template>

