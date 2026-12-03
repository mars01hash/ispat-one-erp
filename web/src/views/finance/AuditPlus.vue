<script setup lang="ts">
// Module 36 extras — audit universe & plan, engagements, findings, whistle-blower cases and SoD conflicts.
import { onMounted, ref } from 'vue';
import { api } from '../../api';
import { can, toast } from '../../store';
import { t } from '../../i18n';
import { num, date } from '../../fmt';
import PageHead from '../../components/PageHead.vue';
import Kpi from '../../components/Kpi.vue';
import Chip from '../../components/Chip.vue';
import Register from '../../components/Register.vue';
import Modal from '../../components/Modal.vue';

const TABS: [string, string][] = [['ia_findings', 'Findings & actions'], ['ia_engagements', 'Engagements'], ['ia_plan', 'Annual plan'], ['ia_universe', 'Audit universe'], ['whistle', 'Whistle-blower cases'], ['sod', 'Segregation of duties']];
const tab = ref('ia_findings');
const w = can('audit_plus', 'w');
const s = ref<any>(null);
const cases = ref<any[]>([]);
const sod = ref<any>(null);
const sel = ref<any>(null);
const note = ref({ note: '', visible: false });
const rule = ref<any>(null);
async function load() { [s.value, cases.value, sod.value] = await Promise.all([api.get('/ia/summary'), api.get('/ia/whistle'), api.get('/ia/sod')]); }
onMounted(load);
async function saveCase() {
  await api.put(`/ia/whistle/${sel.value.id}`, { status: sel.value.status, severity: sel.value.severity, assigned_to: sel.value.assigned_to, outcome: sel.value.outcome });
  if (note.value.note) await api.post(`/ia/whistle/${sel.value.id}/notes`, note.value);
  toast(`${sel.value.case_code} updated`); sel.value = null; note.value = { note: '', visible: false }; load();
}
async function toggle(r: any) { sod.value = await api.put(`/ia/sod/${r.id}`, { active: !r.active }); }
async function addRule() { sod.value = await api.post('/ia/sod', rule.value); rule.value = null; toast('Rule added'); }
const sevClass = (s: string) => (s === 'High' ? 'bg-bad/10 text-bad' : 'bg-warn/15 text-amber-700');
</script>

<template>
  <PageHead :title="t('Internal audit')" sub="Risk-based audit universe and annual plan, engagements, findings with management responses and due dates, anonymous whistle-blower cases and a segregation-of-duties checker.">
    <RouterLink to="/audit" class="btn-ghost">Fraud radar & audit log →</RouterLink>
  </PageHead>
  <div v-if="s" class="mb-5 grid grid-cols-2 gap-3 md:grid-cols-4">
    <Kpi label="Overdue actions" :value="num(s.overdue.length)" :tone="s.overdue.length ? 'bad' : 'ok'" />
    <Kpi label="Open findings" :value="num(s.findings.filter((f: any) => !['implemented', 'verified_closed'].includes(f.status)).reduce((a: number, f: any) => a + f.n, 0))" />
    <Kpi label="Whistle-blower cases open" :value="num(s.whistle.filter((x: any) => x.status !== 'closed').reduce((a: number, x: any) => a + x.n, 0))" tone="accent" />
    <Kpi label="SoD role conflicts" :value="num(s.sod.role_conflicts)" :sub="`${s.sod.users_affected} users · ${s.sod.evidence_hits} transaction hits`" :tone="s.sod.role_conflicts ? 'warn' : 'ok'" />
  </div>
  <div class="tabs mb-4 overflow-x-auto"><span v-for="[k, l] in TABS" :key="k" :class="['tab whitespace-nowrap', tab === k && 'active']" @click="tab = k">{{ l }}</span></div>

  <template v-if="tab === 'whistle'">
    <p class="mb-3 text-sm text-slate-500">Reports come in through <RouterLink to="/speak-up" class="text-navy underline">Speak up</RouterLink>. No user name, session or IP is stored with a report; the reporter follows up with a case code and PIN. Notes marked “visible” are shown to the reporter.</p>
    <div class="card overflow-x-auto">
      <table class="tbl">
        <thead><tr><th>Case</th><th>Received</th><th>Category</th><th>Location</th><th>Report</th><th>Severity</th><th>Assigned</th><th>Status</th></tr></thead>
        <tbody>
          <tr v-for="c in cases" :key="c.id" class="cursor-pointer" @click="sel = { ...c }">
            <td class="font-mono text-xs text-navy">{{ c.case_code }}</td><td>{{ date(c.received_on) }}</td><td class="text-xs">{{ c.category }}</td><td class="text-xs">{{ c.location }}</td>
            <td class="max-w-md truncate text-xs">{{ c.description }}</td><td><span v-if="c.severity" :class="['chip', sevClass(c.severity)]">{{ c.severity }}</span></td><td class="text-xs">{{ c.assigned_to }}</td><td><Chip :s="c.status === 'received' ? 'pending' : c.status === 'closed' ? 'completed' : c.status" :label="c.status" /></td>
          </tr>
          <tr v-if="!cases.length"><td colspan="8" class="py-8 text-center text-slate-400">No reports.</td></tr>
        </tbody>
      </table>
    </div>
  </template>

  <template v-else-if="tab === 'sod' && sod">
    <div class="grid gap-4 xl:grid-cols-3">
      <div class="card overflow-x-auto xl:col-span-2">
        <div class="card-h">Conflict rules over role permissions and approval rights <button v-if="w" class="btn-ghost btn-sm" @click="rule = { name: '', a: 'w:', b: 'approve:', severity: 'High' }">+ Rule</button></div>
        <table class="tbl">
          <thead><tr><th>Conflict</th><th>Capability A</th><th>Capability B</th><th>Severity</th><th>Roles holding both</th><th></th></tr></thead>
          <tbody>
            <tr v-for="r in sod.rules" :key="r.id" :class="!r.active ? 'opacity-50' : ''">
              <td>{{ r.name }}</td><td class="font-mono text-xs">{{ r.a }}</td><td class="font-mono text-xs">{{ r.b }}</td><td><span :class="['chip', sevClass(r.severity)]">{{ r.severity }}</span></td>
              <td class="text-xs"><span v-for="x in r.roles" :key="x.role" :class="['chip mr-1 mb-1', x.superuser ? 'bg-slate-100 text-slate-500' : 'bg-bad/10 text-bad']" :title="x.users.join(', ')">{{ x.label }}{{ x.superuser ? ' (superuser)' : '' }} · {{ x.users.length }} user(s)</span><span v-if="!r.roles.length" class="text-ok">none ✓</span></td>
              <td><button v-if="w" class="btn-ghost btn-sm" @click="toggle(r)">{{ r.active ? 'Disable' : 'Enable' }}</button></td>
            </tr>
          </tbody>
        </table>
      </div>
      <div class="card">
        <div class="card-h">Transaction evidence</div>
        <div v-for="e in sod.evidence" :key="e.control" class="border-b border-slate-100 px-4 py-2.5 text-sm last:border-0">
          <div class="flex justify-between gap-2"><span>{{ e.control }}</span><b :class="e.count ? 'text-bad' : 'text-ok'">{{ e.count }}</b></div>
          <div v-if="e.sample.length" class="text-xs text-slate-500">{{ e.sample.map((x: any) => `${x.no} (${x.user})`).join(', ') }}</div>
        </div>
        <p class="p-4 text-xs text-slate-500">Role conflicts show what the permission model allows; transaction evidence shows whether the same person actually acted on both sides. Approvals and receipts already block self-approval in the system.</p>
      </div>
    </div>
  </template>

  <Register v-else :key="tab" :reg="tab" @changed="load" />

  <Modal v-if="sel" :title="`Case ${sel.case_code}`" wide @close="sel = null">
    <div class="mb-3 grid gap-2 text-sm md:grid-cols-3"><div><div class="label">Received</div>{{ date(sel.received_on) }}</div><div><div class="label">Category</div>{{ sel.category }}</div><div><div class="label">Location / people</div>{{ sel.location }} {{ sel.involved ? '· ' + sel.involved : '' }}</div></div>
    <p class="mb-3 rounded-lg bg-slate-50 p-3 text-sm whitespace-pre-line">{{ sel.description }}</p>
    <div class="mb-3 space-y-1"><div v-for="n in sel.notes" :key="n.id" class="text-xs"><b>{{ n.author === 'reporter' ? 'Reporter' : n.author }}</b> · {{ date(n.on_date) }}<span v-if="n.visible" class="chip ml-1 bg-navy/8 text-navy">visible</span>: {{ n.note }}</div></div>
    <div v-if="w" class="grid gap-3 sm:grid-cols-3">
      <div><label class="label">Status</label><select v-model="sel.status" class="input"><option v-for="x in ['received', 'triage', 'investigating', 'substantiated', 'unsubstantiated', 'closed']" :key="x">{{ x }}</option></select></div>
      <div><label class="label">Severity</label><select v-model="sel.severity" class="input"><option :value="null">—</option><option>Low</option><option>Medium</option><option>High</option></select></div>
      <div><label class="label">Assigned to</label><input v-model="sel.assigned_to" class="input" /></div>
      <div class="sm:col-span-3"><label class="label">Outcome (required to close)</label><input v-model="sel.outcome" class="input" /></div>
      <div class="sm:col-span-3"><label class="label">Add note</label><textarea v-model="note.note" rows="2" class="input" /><label class="mt-1 flex items-center gap-1 text-xs"><input v-model="note.visible" type="checkbox" /> visible to the reporter</label></div>
    </div>
    <template #footer><button class="btn-ghost" @click="sel = null">Close</button><button v-if="w" class="btn-primary" @click="saveCase">Save</button></template>
  </Modal>

  <Modal v-if="rule" title="New SoD rule" @close="rule = null">
    <div class="grid gap-3 sm:grid-cols-2">
      <div class="sm:col-span-2"><label class="label">Conflict</label><input v-model="rule.name" class="input" /></div>
      <div><label class="label">Capability A</label><input v-model="rule.a" class="input font-mono" /></div>
      <div><label class="label">Capability B</label><input v-model="rule.b" class="input font-mono" /></div>
      <div><label class="label">Severity</label><select v-model="rule.severity" class="input"><option>Medium</option><option>High</option></select></div>
    </div>
    <p class="mt-2 text-xs text-slate-500">Capabilities: <code>w:module</code> (write access), <code>r:module</code> (any access), <code>approve:approval_type</code>.</p>
    <template #footer><button class="btn-ghost" @click="rule = null">Cancel</button><button class="btn-primary" @click="addRule">Add</button></template>
  </Modal>
</template>
