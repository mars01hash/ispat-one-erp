<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { api } from '../../api';
import { can, store, toast } from '../../store';
import { num, tk, dateTime } from '../../fmt';

const rows = ref<any[]>([]);
const load = async () => (rows.value = await api.get('/gl/periods'));
onMounted(load);
async function lock(p: string) {
  if (!confirm(`Close ${p}? No document, voucher or depreciation can then be posted with a date in ${p}; later documents dated in it move to the next open month.`)) return;
  await api.post(`/gl/periods/${p}/lock`); toast(`${p} closed`); load();
}
async function unlock(p: string) {
  const reason = prompt(`Reason for reopening ${p}?`);
  if (!reason) return;
  await api.post(`/gl/periods/${p}/unlock`, { reason }); toast(`${p} reopened`); load();
}
const canUnlock = () => ['admin', 'fin_controller'].includes(store.user?.role ?? '');
</script>

<template>
  <p class="mb-3 text-sm text-slate-500">Closing a month first posts any outstanding operational documents and refuses while vouchers dated in it are pending approval. Reopening needs the finance controller and a reason; both are in the audit trail.</p>
  <div class="card max-w-4xl overflow-x-auto">
    <table class="tbl">
      <thead><tr><th>Period</th><th class="num">Journals</th><th class="num">Volume (Dr)</th><th class="num">Pending vouchers</th><th>Status</th><th></th></tr></thead>
      <tbody>
        <tr v-for="r in rows" :key="r.period">
          <td class="font-medium text-navy">{{ r.period }}</td><td class="num">{{ num(r.journals) }}</td><td class="num">{{ tk(r.volume) }}</td>
          <td :class="['num', r.pending_jv && 'text-amber-600 font-semibold']">{{ r.pending_jv || '' }}</td>
          <td><span v-if="r.locked" class="chip bg-navy/8 text-navy">closed · {{ r.locked_by }} {{ dateTime(r.locked_at) }}</span><span v-else class="chip bg-ok/10 text-ok">open</span></td>
          <td class="text-right">
            <button v-if="!r.locked && can('gl', 'w')" class="btn-ghost btn-sm" @click="lock(r.period)">Close period</button>
            <button v-if="r.locked && canUnlock()" class="btn-ghost btn-sm" @click="unlock(r.period)">Reopen</button>
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
