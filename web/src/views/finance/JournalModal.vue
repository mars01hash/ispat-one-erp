<script setup lang="ts">
// Journal detail with drill-down to the source document and reversal (manual journals only).
import { onMounted, ref } from 'vue';
import { api } from '../../api';
import { can, toast } from '../../store';
import { tk, date, dateTime } from '../../fmt';
import Modal from '../../components/Modal.vue';

const props = defineProps<{ id: number }>();
const emit = defineEmits<{ close: []; changed: [] }>();
const j = ref<any>(null);
const reason = ref('');
const revDate = ref('');
const load = async () => (j.value = await api.get(`/gl/journals/${props.id}`));
onMounted(load);
async function reverse() {
  const r = await api.post(`/gl/journals/${props.id}/reverse`, { reason: reason.value, date: revDate.value || undefined });
  toast(`Reversed by ${r.no}`);
  await load();
  emit('changed');
}
const sum = (k: string) => (j.value?.lines ?? []).reduce((s: number, l: any) => s + (l[k] ?? 0), 0);
</script>

<template>
  <Modal :title="j ? `Journal ${j.no}` : 'Journal'" wide @close="emit('close')">
    <div v-if="j">
      <div class="mb-3 grid grid-cols-2 gap-2 text-sm md:grid-cols-4">
        <div><div class="label">Date</div>{{ date(j.date) }}</div>
        <div><div class="label">Source</div>{{ j.ref_type }} · {{ j.ref_no }}</div>
        <div><div class="label">Posted by</div>{{ j.created_by }} · {{ dateTime(j.created_at) }}</div>
        <div><div class="label">Status</div><span v-if="j.reversal" class="chip bg-bad/10 text-bad">reversed by {{ j.reversal.no }}</span><span v-else class="chip bg-ok/10 text-ok">posted</span></div>
      </div>
      <p class="mb-3 text-sm text-slate-600">{{ j.narration }}</p>
      <div class="overflow-x-auto rounded-lg border border-slate-200">
        <table class="tbl">
          <thead><tr><th>Account</th><th>Cost centre</th><th>Party</th><th>Memo</th><th class="num">Debit</th><th class="num">Credit</th></tr></thead>
          <tbody>
            <tr v-for="l in j.lines" :key="l.id">
              <td><RouterLink :to="`/gl/ledger?account=${l.account_code}`" class="text-navy hover:text-molten" @click="emit('close')">{{ l.account_code }} · {{ l.account_name }}</RouterLink></td>
              <td>{{ l.cost_center ?? '' }}</td><td class="text-xs">{{ l.party_name ?? '' }}</td><td class="text-xs text-slate-500">{{ l.memo ?? '' }}</td>
              <td class="num">{{ l.debit ? tk(l.debit, 2) : '' }}</td><td class="num">{{ l.credit ? tk(l.credit, 2) : '' }}</td>
            </tr>
            <tr class="font-semibold"><td colspan="4">Total</td><td class="num">{{ tk(sum('debit'), 2) }}</td><td class="num">{{ tk(sum('credit'), 2) }}</td></tr>
          </tbody>
        </table>
      </div>
      <div class="mt-3 rounded-lg bg-slate-50 p-3 text-sm">
        <div class="label">Source document</div>
        <div class="flex flex-wrap items-center gap-3">
          <b class="text-navy">{{ j.source.label }}</b>
          <RouterLink v-if="j.source.link" :to="j.source.link" class="btn-ghost btn-sm" @click="emit('close')">Open source →</RouterLink>
        </div>
        <div v-if="j.source.detail" class="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">
          <span v-for="(v, k) in j.source.detail" :key="k"><span class="text-slate-400">{{ String(k).replace(/_/g, ' ') }}:</span> {{ v }}</span>
        </div>
      </div>
      <div v-if="j.reversible && can('gl', 'w')" class="mt-3 flex flex-wrap items-end gap-2 border-t border-slate-100 pt-3">
        <div class="flex-1"><label class="label">Reverse this journal — reason</label><input v-model="reason" class="input" placeholder="e.g. posted to the wrong account" /></div>
        <div><label class="label">Reversal date</label><input v-model="revDate" type="date" class="input" /></div>
        <button class="btn-bad" :disabled="!reason" @click="reverse">Reverse</button>
      </div>
      <p v-else-if="!j.reversal && ['MRR','HEAT','ROLLING','DISPATCH','RECEIPT','OPENING'].includes(j.ref_type)" class="mt-3 text-xs text-slate-400">Auto-posted from an operational document — correct it at the source.</p>
    </div>
  </Modal>
</template>
