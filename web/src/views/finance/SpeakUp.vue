<script setup lang="ts">
// Anonymous whistle-blower intake and follow-up (Module 36). Nothing identifying the reporter is sent or stored.
import { ref } from 'vue';
import { api } from '../../api';
import { t } from '../../i18n';
import { date } from '../../fmt';
import PageHead from '../../components/PageHead.vue';

const form = ref({ category: 'Fraud / theft', location: '', involved: '', description: '' });
const receipt = ref<any>(null);
const follow = ref({ case_code: '', pin: '', note: '' });
const status = ref<any>(null);
async function send() {
  receipt.value = await api.post('/ia/whistle', form.value);
  form.value = { category: 'Fraud / theft', location: '', involved: '', description: '' };
}
async function check() { status.value = await api.post('/ia/whistle/status', follow.value); follow.value.note = ''; }
</script>

<template>
  <PageHead :title="t('Speak up')" sub="Report fraud, bribery, weight or grade manipulation, harassment or safety violations confidentially. Your name, login and device are not recorded with the report; only internal audit can read it." />
  <div class="grid gap-4 lg:grid-cols-2">
    <div class="card p-5">
      <template v-if="!receipt">
        <h3 class="mb-3 font-semibold text-navy">New report</h3>
        <label class="label">What is it about?</label>
        <select v-model="form.category" class="input mb-3"><option v-for="c in ['Fraud / theft', 'Bribery & kickbacks', 'Weight or grade manipulation', 'Conflict of interest', 'Harassment', 'Safety violation', 'Other']" :key="c">{{ c }}</option></select>
        <label class="label">Where (department / area)</label><input v-model="form.location" class="input mb-3" />
        <label class="label">Who is involved (optional)</label><input v-model="form.involved" class="input mb-3" />
        <label class="label">What happened? Include dates, amounts, vehicle or document numbers if you can.</label>
        <textarea v-model="form.description" rows="6" class="input mb-3" />
        <button class="btn-primary" :disabled="form.description.trim().length < 20" @click="send">Send report anonymously</button>
      </template>
      <div v-else class="text-center">
        <div class="text-4xl">✓</div>
        <h3 class="mt-2 font-semibold text-navy">Report received</h3>
        <p class="mt-2 text-sm text-slate-600">Write these down — they are shown only once and are the only way to follow up:</p>
        <div class="mt-3 inline-grid grid-cols-2 gap-x-4 gap-y-1 rounded-lg bg-navy/5 px-6 py-3 text-left font-mono text-lg"><span class="text-xs text-slate-500">Case code</span><b>{{ receipt.case_code }}</b><span class="text-xs text-slate-500">PIN</span><b>{{ receipt.pin }}</b></div>
        <div class="mt-4"><button class="btn-ghost" @click="receipt = null">Done</button></div>
      </div>
    </div>
    <div class="card p-5">
      <h3 class="mb-3 font-semibold text-navy">Follow up on a report</h3>
      <div class="grid gap-3 sm:grid-cols-2">
        <div><label class="label">Case code</label><input v-model="follow.case_code" class="input font-mono" placeholder="WB-XXXXXXXX" /></div>
        <div><label class="label">PIN</label><input v-model="follow.pin" type="password" class="input font-mono" /></div>
      </div>
      <label class="label mt-3">Add information (optional)</label><textarea v-model="follow.note" rows="3" class="input" />
      <button class="btn-navy mt-3" :disabled="!follow.case_code || !follow.pin" @click="check">Check status</button>
      <div v-if="status" class="mt-4 rounded-lg border border-slate-200 p-3 text-sm">
        <div><b>{{ status.case_code }}</b> · received {{ date(status.received_on) }} · status <b>{{ status.status }}</b></div>
        <div v-if="status.outcome" class="mt-1">Outcome: {{ status.outcome }}</div>
        <div v-for="(n, i) in status.notes" :key="i" class="mt-2 text-xs"><b>{{ n.author }}</b> · {{ date(n.on_date) }}: {{ n.note }}</div>
      </div>
    </div>
  </div>
</template>
