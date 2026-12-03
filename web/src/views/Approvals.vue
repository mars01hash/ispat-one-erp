<script setup lang="ts">
import { onMounted, ref, watch } from 'vue';
import { api } from '../api';
import { store, toast } from '../store';
import { t } from '../i18n';
import { dateTime, human } from '../fmt';
import PageHead from '../components/PageHead.vue';
import Chip from '../components/Chip.vue';

const rows = ref<any[]>([]);
const status = ref('pending');
const remarks = ref<Record<number, string>>({});
async function load() {
  rows.value = await api.get(`/approvals?status=${status.value}`);
  store.approvalsPending = rows.value.filter((r) => r.can_decide).length;
}
onMounted(load);
watch(status, load);
async function decide(a: any, decision: 'approved' | 'rejected') {
  await api.post(`/approvals/${a.id}/decide`, { decision, remarks: remarks.value[a.id] ?? '' });
  toast(`${a.no} ${decision}`);
  load();
}
const ICON: Record<string, string> = { weight_override: '⚖', weight_tolerance: '⚖', credit_override: '৳', po_approval: '🛒' };
</script>

<template>
  <PageHead :title="t('Approvals')" sub="Approval inbox. Amount- and role-based routing; requesters can never approve their own requests (segregation of duties).">
    <select v-model="status" class="input w-auto"><option value="pending">Pending</option><option value="approved">Approved</option><option value="rejected">Rejected</option><option value="all">All</option></select>
  </PageHead>
  <div class="space-y-3">
    <div v-for="a in rows" :key="a.id" class="card flex flex-wrap items-start gap-4 p-4">
      <div class="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-navy/5 text-lg">{{ ICON[a.type] ?? '•' }}</div>
      <div class="min-w-0 flex-1">
        <div class="flex flex-wrap items-center gap-2"><b class="text-navy">{{ a.title }}</b><Chip :s="a.status" /></div>
        <div class="text-xs text-slate-500">{{ a.no }} · {{ human(a.type) }} · requested by {{ a.requested_by }} at {{ dateTime(a.requested_at) }}</div>
        <div class="mt-1 text-sm">“{{ a.reason }}”</div>
        <div v-if="a.decided_by" class="mt-1 text-xs text-slate-500">Decided by {{ a.decided_by }} at {{ dateTime(a.decided_at) }}{{ a.remarks ? ` — ${a.remarks}` : '' }}</div>
      </div>
      <div v-if="a.can_decide" class="flex w-full flex-col gap-2 md:w-72">
        <input v-model="remarks[a.id]" class="input" placeholder="Remarks (optional)" />
        <div class="flex gap-2"><button class="btn-ok flex-1" @click="decide(a, 'approved')">{{ t('Approve') }}</button><button class="btn-bad flex-1" @click="decide(a, 'rejected')">{{ t('Reject') }}</button></div>
      </div>
      <div v-else-if="a.status === 'pending'" class="text-xs text-slate-400">{{ a.requested_by === store.user?.username ? 'Your request — another approver must decide' : 'Not in your approval authority' }}</div>
    </div>
    <div v-if="!rows.length" class="card p-10 text-center text-slate-400">Nothing here.</div>
  </div>
</template>
