<script setup lang="ts">
// Module 35 — legal, insurance, company secretarial and admin help desk.
import { onMounted, ref } from 'vue';
import { api } from '../../api';
import { t } from '../../i18n';
import { num, tkShort, date } from '../../fmt';
import PageHead from '../../components/PageHead.vue';
import Kpi from '../../components/Kpi.vue';
import Register from '../../components/Register.vue';
import Attachments from './Attachments.vue';

const TABS: [string, string][] = [['calendar', 'Hearing calendar'], ['legal_cases', 'Cases'], ['legal_hearings', 'Hearing log'], ['legal_contracts', 'Contracts'], ['legal_property', 'Land & property'], ['legal_insurance', 'Insurance'], ['legal_claims', 'Claims'], ['legal_board', 'Board & AGM'], ['legal_rjsc', 'RJSC filings'], ['legal_tickets', 'Help desk']];
const tab = ref('calendar');
const s = ref<any>(null);
const load = async () => (s.value = await api.get('/legal/summary'));
onMounted(load);
const daysTo = (d: string) => Math.round((Date.parse(d) - Date.parse(new Date().toISOString().slice(0, 10))) / 86400_000);
const months = () => {
  const out: Record<string, any[]> = {};
  for (const h of s.value?.hearings ?? []) (out[h.next_hearing.slice(0, 7)] ??= []).push(h);
  return Object.entries(out);
};
</script>

<template>
  <PageHead :title="t('Legal & admin')" sub="Litigation with hearing calendar, contracts and renewals, land records, insurance policies and claims, board meetings and RJSC filings, and the admin help desk. Due dates feed the compliance calendar." />
  <div v-if="s" class="mb-5 grid grid-cols-2 gap-3 md:grid-cols-5">
    <Kpi label="Open cases" :value="num(s.open_cases.n)" :sub="`${tkShort(s.open_cases.amt)} involved · provision ${tkShort(s.open_cases.prov)}`" />
    <Kpi label="Hearings next 30 days" :value="num(s.hearings.filter((h: any) => daysTo(h.next_hearing) <= 30).length)" tone="accent" />
    <Kpi label="Contract renewals ≤ 30 days" :value="num(s.renewals.length)" :tone="s.renewals.length ? 'warn' : 'ok'" />
    <Kpi label="Insured value" :value="tkShort(s.policies.si)" :sub="`${s.policies.n} policies · premium ${tkShort(s.policies.prem)}`" />
    <Kpi label="Open insurance claims" :value="num(s.open_claims.n)" :sub="tkShort(s.open_claims.amt)" />
  </div>
  <div class="tabs mb-4 overflow-x-auto"><span v-for="[k, l] in TABS" :key="k" :class="['tab whitespace-nowrap', tab === k && 'active']" @click="tab = k">{{ l }}</span></div>

  <div v-if="tab === 'calendar' && s" class="grid gap-4 lg:grid-cols-3">
    <div class="space-y-4 lg:col-span-2">
      <div v-for="[m, list] in months()" :key="m" class="card">
        <div class="card-h">{{ new Date(m + '-01').toLocaleString('en', { month: 'long', year: 'numeric' }) }}</div>
        <div v-for="h in list" :key="h.id" class="flex items-center gap-4 border-b border-slate-100 px-4 py-2.5 last:border-0">
          <div class="w-14 shrink-0 rounded-lg bg-navy/5 py-1 text-center"><div class="text-lg leading-tight font-semibold text-navy">{{ h.next_hearing.slice(8, 10) }}</div><div class="text-[10px] text-slate-500 uppercase">{{ new Date(h.next_hearing).toLocaleString('en', { weekday: 'short' }) }}</div></div>
          <div class="min-w-0 flex-1"><div class="font-medium">{{ h.title }}</div><div class="text-xs text-slate-500">{{ h.no }} · {{ h.case_type }} · {{ h.court }} · v. {{ h.counterparty }}</div></div>
          <span :class="['chip', daysTo(h.next_hearing) <= 7 ? 'bg-bad/10 text-bad' : 'bg-navy/8 text-navy']">in {{ daysTo(h.next_hearing) }} d</span>
        </div>
      </div>
      <div v-if="!s.hearings.length" class="card p-8 text-center text-slate-400">No hearings scheduled.</div>
    </div>
    <div class="space-y-4">
      <div class="card"><div class="card-h">Contract renewals due</div>
        <div v-for="c in s.renewals" :key="c.id" class="border-b border-slate-100 px-4 py-2 text-sm last:border-0"><b>{{ c.title }}</b><div class="text-xs text-slate-500">{{ c.counterparty }} · notice by {{ date(c.renewal_date) }} · ends {{ date(c.end_date) }}</div></div>
        <div v-if="!s.renewals.length" class="p-4 text-sm text-slate-400">None in the next 30 days.</div>
      </div>
      <div class="card"><div class="card-h">Insurance expiring ≤ 30 days</div>
        <div v-for="p in s.expiring_policies" :key="p.id" class="border-b border-slate-100 px-4 py-2 text-sm last:border-0"><b>{{ p.policy_type }}</b><div class="text-xs text-slate-500">{{ p.insurer }} · {{ p.policy_no }} · expires {{ date(p.expiry) }}</div></div>
        <div v-if="!s.expiring_policies.length" class="p-4 text-sm text-slate-400">None.</div>
      </div>
      <div class="card"><div class="card-h">Help desk</div><div class="flex flex-wrap gap-2 p-3"><span v-for="x in s.tickets" :key="x.status" class="chip bg-navy/8 text-navy">{{ x.status.replace('_', ' ') }} · {{ x.n }}</span></div></div>
    </div>
  </div>
  <Register v-else :key="tab" :reg="tab" @changed="load">
    <template #detail="{ row }"><Attachments v-if="row.id && ['legal_cases', 'legal_contracts', 'legal_property', 'legal_insurance', 'legal_claims', 'legal_board'].includes(tab)" :entity="`reg_${tab}`" :entity-id="row.id" module="legal" /></template>
  </Register>
</template>
