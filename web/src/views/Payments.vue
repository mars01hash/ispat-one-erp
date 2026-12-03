<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { api } from '../api';
import { store, can, toast } from '../store';
import { t } from '../i18n';
import { date, tk } from '../fmt';
import PageHead from '../components/PageHead.vue';
import Chip from '../components/Chip.vue';
import Modal from '../components/Modal.vue';

const rows = ref<any[]>([]);
const status = ref('pending');
async function load() { rows.value = await api.get(`/payments${status.value ? '?status=' + status.value : ''}`); }
onMounted(load);
watch(status, load);

const isAccounts = computed(() => ['accounts', 'admin'].includes(store.user?.role ?? ''));
async function verify(r: any, ok: boolean) {
  await api.post(`/payments/${r.id}/verify`, { ok });
  toast(ok ? `${r.no} verified — ${tk(r.amount)} credited to ${r.customer_name}` : `${r.no} rejected`, ok ? 'ok' : 'info');
  load();
}

const show = ref(false);
const f = ref<any>({});
const q = ref('');
const opts = computed(() => (store.meta?.customers ?? []).filter((c: any) => !q.value || (c.name + c.code).toLowerCase().includes(q.value.toLowerCase())).slice(0, 30));
function openNew() { f.value = { customer_id: '', amount: '', mode: 'Bank deposit', bank: '', reference: '' }; q.value = ''; show.value = true; }
async function submit() {
  const r = await api.post('/payments', f.value);
  toast(`${r.no} recorded — waiting for Accounts to verify against the bank statement`, 'info');
  show.value = false;
  load();
}
</script>

<template>
  <PageHead :title="t('Payments')" sub="Dealer deposits are entered by the DO desk and verified by Accounts. Nobody can verify a payment they entered.">
    <button v-if="can('payments', 'w')" class="btn-primary" @click="openNew">+ Record dealer deposit</button>
  </PageHead>
  <select v-model="status" class="input mb-3 w-auto"><option value="pending">Pending verification</option><option value="verified">Verified</option><option value="rejected">Rejected</option><option value="">All</option></select>
  <div class="card overflow-x-auto">
    <table class="tbl">
      <thead><tr><th>Voucher</th><th>Date</th><th>Customer</th><th>Mode</th><th>Bank / reference</th><th class="num">Amount</th><th>Entered by</th><th>Status</th><th></th></tr></thead>
      <tbody>
        <tr v-for="r in rows" :key="r.id">
          <td class="text-xs">{{ r.no }}</td><td>{{ date(r.date) }}</td><td>{{ r.customer_name }}</td><td>{{ r.mode }}</td>
          <td class="text-xs">{{ r.bank }}<br /><span class="text-slate-400">{{ r.reference }}</span></td><td class="num font-medium">{{ tk(r.amount) }}</td>
          <td class="text-xs">{{ r.created_by }}<span v-if="r.verified_by"> → {{ r.verified_by }}</span></td><td><Chip :s="r.status" /></td>
          <td class="text-right whitespace-nowrap">
            <template v-if="r.status === 'pending' && isAccounts">
              <button class="btn-ok btn-sm" :disabled="r.created_by === store.user?.username" @click="verify(r, true)">Verify</button>
              <button class="btn-ghost btn-sm ml-1" @click="verify(r, false)">Reject</button>
            </template>
          </td>
        </tr>
        <tr v-if="!rows.length"><td colspan="9" class="py-8 text-center text-slate-400">Nothing here.</td></tr>
      </tbody>
    </table>
  </div>

  <Modal v-if="show" title="Record dealer deposit" @close="show = false">
    <div class="space-y-3">
      <div>
        <label class="label">Customer</label>
        <input v-model="q" class="input mb-1" placeholder="Search…" />
        <select v-model.number="f.customer_id" class="input" size="5"><option v-for="c in opts" :key="c.id" :value="c.id">{{ c.code }} · {{ c.name }}</option></select>
      </div>
      <div class="grid grid-cols-2 gap-3">
        <div><label class="label">Amount (BDT)</label><input v-model.number="f.amount" type="number" class="input" /></div>
        <div><label class="label">Mode</label><select v-model="f.mode" class="input"><option>Bank deposit</option><option>BEFTN</option><option>RTGS</option><option>Cheque</option><option>bKash</option><option>Nagad</option></select></div>
        <div><label class="label">Bank &amp; branch</label><input v-model="f.bank" class="input" /></div>
        <div><label class="label">Slip / reference no.</label><input v-model="f.reference" class="input" /></div>
      </div>
    </div>
    <template #footer><button class="btn-ghost" @click="show = false">{{ t('Cancel') }}</button><button class="btn-primary" :disabled="!f.customer_id || !f.amount" @click="submit">Save</button></template>
  </Modal>
</template>
