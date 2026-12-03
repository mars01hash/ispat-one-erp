<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import { api } from '../../api';
import { store } from '../../store';
import { num, tk } from '../../fmt';

const route = useRoute();
const p = ref<any>(null), err = ref('');
onMounted(async () => {
  try { p.value = await api.get(`/hr/payslips/${route.params.id}`, { quiet: true }); } catch (e: any) { err.value = e.message; }
});
const monthName = (m: string) => new Date(m + '-01T00:00:00Z').toLocaleString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
</script>

<template>
  <div class="min-h-screen bg-slate-200 py-6 print:bg-white print:py-0">
    <div v-if="err" class="mx-auto max-w-md rounded-lg bg-white p-6 text-center text-bad">{{ err }}</div>
    <template v-if="p">
      <div class="no-print mx-auto mb-4 flex max-w-[210mm] justify-end"><button class="btn-primary" onclick="window.print()">Print</button></div>
      <section class="print-page mx-auto max-w-[210mm] bg-white p-10 text-[12px] shadow">
        <div class="flex justify-between border-b-2 border-slate-800 pb-3">
          <div><div class="text-lg font-bold">{{ store.meta?.settings?.company_name }}</div><div>{{ store.meta?.settings?.company_address }}</div></div>
          <div class="text-right"><div class="text-base font-bold">PAYSLIP</div><div>{{ monthName(p.month) }}</div><div class="text-slate-500">{{ p.run_no }}</div></div>
        </div>
        <div class="mt-3 grid grid-cols-2 gap-x-6 gap-y-1">
          <div>Employee: <b>{{ p.name }}</b> ({{ p.code }})</div><div>Designation: {{ p.designation }} · {{ p.category }} {{ p.grade }}</div>
          <div>Department: {{ p.department }}</div><div>Joined: {{ p.join_date }}</div>
          <div>Paid to: {{ p.pay_mode === 'bank' ? p.bank_name : p.pay_mode }} {{ p.account_no }}</div><div>Days: {{ p.days_in_month }} in month · {{ p.employed_days }} employed</div>
        </div>
        <table class="mt-3 w-full border-collapse"><tbody><tr>
          <td v-for="[l, v] in [['Present', p.present], ['Absent', p.absent], ['Paid leave', p.paid_leave], ['Unpaid leave', p.unpaid_leave], ['Weekly off', p.weekly_off], ['Holidays', p.holidays], ['Late days', p.late_days], ['OT hours', p.ot_hours]]" :key="l" class="border p-1.5 text-center"><div class="text-[10px] text-slate-500">{{ l }}</div><b>{{ v }}</b></td>
        </tr></tbody></table>
        <div class="mt-3 grid grid-cols-2 gap-4">
          <table class="w-full border-collapse"><thead><tr class="bg-slate-100"><th class="border p-1.5 text-left">Earnings</th><th class="border p-1.5 text-right">৳</th></tr></thead>
            <tbody>
              <tr v-for="[l, v] in [['Basic', p.basic], ['House rent', p.house_rent], ['Medical', p.medical], ['Conveyance', p.conveyance], ['Food', p.food], [`Overtime (${p.ot_hours} h × ৳${p.ot_rate})`, p.ot_amount], ['Attendance bonus', p.attendance_bonus], ['Production incentive', p.incentive], [`Festival bonus${p.festival_name ? ' (' + p.festival_name + ')' : ''}`, p.festival_bonus]].filter((x) => +x[1] !== 0 || ['Basic', 'House rent'].includes(String(x[0])))" :key="String(l)"><td class="border p-1.5">{{ l }}</td><td class="border p-1.5 text-right tabular-nums">{{ num(+v, 2) }}</td></tr>
              <tr class="font-semibold"><td class="border p-1.5">Gross earnings</td><td class="border p-1.5 text-right">{{ num(p.gross, 2) }}</td></tr>
            </tbody></table>
          <table class="w-full border-collapse"><thead><tr class="bg-slate-100"><th class="border p-1.5 text-left">Deductions</th><th class="border p-1.5 text-right">৳</th></tr></thead>
            <tbody>
              <tr v-for="[l, v] in [['Absence / unpaid leave', p.absence_deduction], ['Provident fund (employee)', p.pf_employee], ['Income tax (TDS)', p.tax], ['Advance recovery', p.advance]]" :key="String(l)"><td class="border p-1.5">{{ l }}</td><td class="border p-1.5 text-right tabular-nums">{{ num(+v, 2) }}</td></tr>
              <tr class="font-semibold"><td class="border p-1.5">Total deductions</td><td class="border p-1.5 text-right">{{ num(p.total_deduction, 2) }}</td></tr>
            </tbody></table>
        </div>
        <div class="mt-4 flex justify-between rounded border-2 border-slate-800 p-3 text-base font-bold"><span>NET PAY</span><span>{{ tk(p.net, 2) }}</span></div>
        <div class="mt-2 text-[11px] text-slate-500">Employer PF contribution this month: ৳{{ num(p.pf_employer, 2) }}. Overtime is paid at twice the ordinary basic hourly rate (Bangladesh Labour Act 2006, s.108). Computer-generated payslip; no signature required.</div>
        <div v-if="!['approved', 'paid'].includes(p.run_status)" class="mt-3 rounded bg-amber-50 p-2 text-center font-semibold text-amber-700">DRAFT — payroll not yet approved</div>
      </section>
    </template>
  </div>
</template>
