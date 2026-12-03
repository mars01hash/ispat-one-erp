<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { api } from '../../api';
import { can, toast } from '../../store';
import { tk, date, dateTime } from '../../fmt';
import Modal from '../../components/Modal.vue';

const statements = ref<any[]>([]);
const sid = ref<number | null>(null);
const rec = ref<any>(null);
const imp = ref<any>(null);
const pick = ref<any>(null);
async function load() {
  statements.value = await api.get('/gl/bank');
  if (!sid.value && statements.value.length) sid.value = statements.value[0].id;
  if (sid.value) rec.value = await api.get(`/gl/bank/${sid.value}`);
}
onMounted(load);
async function select(id: number) { sid.value = id; rec.value = await api.get(`/gl/bank/${id}`); }
async function readFile(e: Event) {
  const f = (e.target as HTMLInputElement).files?.[0];
  if (f) { imp.value.csv = await f.text(); imp.value.filename = f.name; }
}
async function doImport() {
  const r = await api.post('/gl/bank/import', { ...imp.value, closing_balance: imp.value.closing_balance === '' ? null : imp.value.closing_balance });
  toast(`${r.lines} lines imported, ${r.matched} matched automatically`);
  imp.value = null; sid.value = r.id; load();
}
async function automatch() { const r = await api.post(`/gl/bank/${sid.value}/automatch`); toast(`${r.matched} more line(s) matched`); select(sid.value!); }
async function match(line: any, gl: any) { await api.post(`/gl/bank/lines/${line.id}/match`, { gl_line_id: gl?.id ?? null }); pick.value = null; select(sid.value!); }
const candidates = computed(() => (rec.value?.unmatched_book ?? []).filter((b: any) => !pick.value || Math.abs(b.amount - pick.value.amount) < 0.01));
const SAMPLE = 'Date,Description,Reference,Amount\n2026-12-01,CASH DEPOSIT,SLIP-123456,500000\n2026-12-01,SERVICE CHARGE,SC-1,-1150';
</script>

<template>
  <div class="mb-3 flex flex-wrap items-center gap-2">
    <select v-if="statements.length" :value="sid" class="input w-96" @change="select(+($event.target as HTMLSelectElement).value)">
      <option v-for="s in statements" :key="s.id" :value="s.id">{{ s.no }} · {{ s.bank }} · {{ date(s.period_from) }}–{{ date(s.period_to) }} ({{ s.unmatched }} open)</option>
    </select>
    <button v-if="rec && can('gl', 'w')" class="btn-ghost" @click="automatch">Auto-match</button>
    <div class="flex-1" />
    <button v-if="can('gl', 'w')" class="btn-primary" @click="imp = { bank: '', account_code: '1120', csv: '', filename: '', closing_balance: '' }">Import statement (CSV)</button>
  </div>
  <div v-if="!statements.length" class="card p-10 text-center text-slate-400">No bank statements imported yet.</div>
  <template v-if="rec">
    <div class="mb-4 grid grid-cols-2 gap-3 md:grid-cols-5">
      <div class="card p-3"><div class="label">Matched</div><div class="text-xl font-semibold text-ok">{{ rec.summary.matched }} / {{ rec.summary.lines }}</div></div>
      <div class="card p-3"><div class="label">Balance per books ({{ date(rec.statement.period_to) }})</div><div class="text-lg font-semibold text-navy">{{ tk(rec.summary.book_balance) }}</div></div>
      <div class="card p-3"><div class="label">Balance per bank statement</div><div class="text-lg font-semibold text-navy">{{ tk(rec.summary.statement_closing) }}</div></div>
      <div class="card p-3"><div class="label">+ book items not on statement</div><div class="text-lg font-semibold">{{ tk(rec.summary.unmatched_book_amount) }}</div><div class="text-xs text-slate-400">{{ rec.summary.unmatched_book }} items (in transit / unpresented)</div></div>
      <div class="card p-3"><div class="label">− bank items not in books</div><div class="text-lg font-semibold text-amber-600">{{ tk(rec.summary.unmatched_bank_amount) }}</div><div :class="['text-xs', rec.summary.adjusted_bank != null && Math.abs(rec.summary.adjusted_bank - rec.summary.book_balance) < 1 ? 'text-ok' : 'text-bad']">adjusted bank {{ tk(rec.summary.adjusted_bank) }}</div></div>
    </div>
    <div class="grid gap-4 xl:grid-cols-3">
      <div class="card overflow-x-auto xl:col-span-2">
        <div class="card-h">Statement lines · {{ rec.statement.filename }} · imported by {{ rec.statement.imported_by }} {{ dateTime(rec.statement.imported_at) }}</div>
        <table class="tbl">
          <thead><tr><th>Date</th><th>Description</th><th>Reference</th><th class="num">Amount</th><th>Matched to</th><th></th></tr></thead>
          <tbody>
            <tr v-for="l in rec.lines" :key="l.id" :class="!l.gl_line_id ? 'bg-amber-50/50' : ''">
              <td class="whitespace-nowrap">{{ date(l.date) }}</td><td class="text-xs">{{ l.description }}</td><td class="text-xs">{{ l.reference }}</td>
              <td :class="['num', l.amount < 0 && 'text-bad']">{{ tk(l.amount, 2) }}</td>
              <td class="text-xs"><template v-if="l.gl_line_id"><span class="text-navy">{{ l.journal_no }}</span> {{ date(l.book_date) }} <span class="chip bg-ok/10 text-ok">{{ l.match_type }}</span></template><span v-else class="text-amber-700">unmatched</span></td>
              <td><button v-if="can('gl', 'w')" class="btn-ghost btn-sm" @click="l.gl_line_id ? match(l, null) : (pick = l)">{{ l.gl_line_id ? 'Unmatch' : 'Match…' }}</button></td>
            </tr>
          </tbody>
        </table>
      </div>
      <div class="card overflow-x-auto">
        <div class="card-h">Book entries not on the statement</div>
        <table class="tbl">
          <tbody>
            <tr v-for="b in rec.unmatched_book" :key="b.id"><td class="text-xs whitespace-nowrap">{{ date(b.date) }}<br /><span class="text-slate-400">{{ b.ref_type }} {{ b.ref_no }}</span></td><td class="max-w-40 truncate text-xs">{{ b.narration }}</td><td class="num">{{ tk(b.amount) }}</td></tr>
            <tr v-if="!rec.unmatched_book.length"><td class="py-6 text-center text-slate-400">All book entries are on the statement.</td></tr>
          </tbody>
        </table>
      </div>
    </div>
  </template>

  <Modal v-if="pick" :title="`Match ${tk(pick.amount, 2)} · ${pick.reference}`" @close="pick = null">
    <p class="mb-2 text-sm text-slate-500">Book entries on the same bank account with the same amount:</p>
    <div v-for="b in candidates" :key="b.id" class="flex items-center gap-2 border-b border-slate-100 py-2 text-sm">
      <div class="flex-1"><b>{{ date(b.date) }}</b> · {{ b.no }} · <span class="text-xs text-slate-500">{{ b.narration }}</span></div>
      <button class="btn-ok btn-sm" @click="match(pick, b)">Match</button>
    </div>
    <p v-if="!candidates.length" class="py-4 text-center text-sm text-slate-400">No book entry with this amount. Post a voucher (e.g. bank charges) first, then match.</p>
  </Modal>

  <Modal v-if="imp" title="Import bank statement" wide @close="imp = null">
    <div class="grid gap-3 md:grid-cols-3">
      <div><label class="label">Bank / account</label><input v-model="imp.bank" class="input" placeholder="Islami Bank — CD 0117" /></div>
      <div><label class="label">GL account</label><select v-model="imp.account_code" class="input"><option value="1120">1120 · Bank accounts</option><option value="1110">1110 · Cash in hand</option><option value="1500">1500 · LC margin & deposits</option></select></div>
      <div><label class="label">Closing balance per statement</label><input v-model="imp.closing_balance" type="number" step="0.01" class="input" /></div>
    </div>
    <label class="label mt-3">CSV file</label>
    <input type="file" accept=".csv,text/csv" class="text-sm" @change="readFile" />
    <textarea v-model="imp.csv" rows="6" class="input mt-2 font-mono text-xs" :placeholder="SAMPLE" />
    <p class="mt-1 text-xs text-slate-500">Columns: Date (YYYY-MM-DD or DD-MM-YYYY), Description, Reference, Amount (+ deposit / − withdrawal) — or separate Debit / Credit columns. Lines are matched to book entries by amount, date (±3 days) and reference.</p>
    <template #footer><button class="btn-ghost" @click="imp = null">Cancel</button><button class="btn-primary" :disabled="!imp.csv" @click="doImport">Import & auto-match</button></template>
  </Modal>
</template>
