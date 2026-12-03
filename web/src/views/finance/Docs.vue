<script setup lang="ts">
// Module 25 — document library, controlled documents with expiry, approval matrix.
import { onMounted, ref } from 'vue';
import { api } from '../../api';
import { can, toast } from '../../store';
import { t } from '../../i18n';
import { num, tk, date, dateTime, human } from '../../fmt';
import PageHead from '../../components/PageHead.vue';
import Kpi from '../../components/Kpi.vue';
import Register from '../../components/Register.vue';
import Modal from '../../components/Modal.vue';
import Attachments from './Attachments.vue';

const tab = ref<'library' | 'controlled' | 'matrix'>('library');
const w = can('docs', 'w');
const s = ref<any>(null);
const files = ref<any[]>([]);
const q = ref('');
const versions = ref<any[] | null>(null);
const m = ref<any>(null);
const band = ref<any>(null);
async function load() {
  [s.value, files.value, m.value] = await Promise.all([api.get('/docs/summary'), api.get(`/docs/files?q=${encodeURIComponent(q.value)}`), api.get('/docs/matrix')]);
}
onMounted(load);
async function showVersions(f: any) { versions.value = await api.get(`/docs/files/${f.id}/versions`); }
async function download(f: any) {
  const d = await api.get(`/docs/files/${f.id}/download`);
  const a = document.createElement('a');
  a.href = `data:${d.mime};base64,${d.data}`; a.download = d.filename; a.click();
}
async function saveBand() { m.value = await api.post('/docs/matrix', band.value); toast('Approval matrix updated'); band.value = null; }
async function delBand(b: any) { if (confirm(`Remove band "${b.label}"?`)) { m.value = await api.del(`/docs/matrix/${b.id}`); toast('Band removed'); } }
const kb = (n: number) => (n < 1048576 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1048576).toFixed(1)} MB`);
const expired = (d: string) => d && d < new Date().toISOString().slice(0, 10);
</script>

<template>
  <PageHead :title="t('Documents & approvals')" sub="Files attached to any record with versions and expiry, licences and certificates feeding the compliance calendar, and the approval matrix (who approves what, up to which amount)." />
  <div v-if="s" class="mb-5 grid grid-cols-2 gap-3 md:grid-cols-4">
    <Kpi label="Files stored" :value="num(s.files.n)" :sub="kb(s.files.bytes)" />
    <Kpi label="Licences & certificates expiring ≤ 60 days" :value="num(s.expiring_docs.length)" :tone="s.expiring_docs.length ? 'warn' : 'ok'" to="/compliance" />
    <Kpi label="Attachments expiring ≤ 60 days" :value="num(s.expiring_files.length)" />
    <Kpi label="Upload limit" :value="`${s.max_mb} MB`" :sub="s.allowed.join(', ')" />
  </div>
  <div class="tabs mb-4">
    <span :class="['tab', tab === 'library' && 'active']" @click="tab = 'library'">Document library</span>
    <span :class="['tab', tab === 'controlled' && 'active']" @click="tab = 'controlled'">Licences & certificates</span>
    <span :class="['tab', tab === 'matrix' && 'active']" @click="tab = 'matrix'">Approval matrix</span>
  </div>

  <template v-if="tab === 'library'">
    <div class="mb-3 flex gap-2"><input v-model="q" class="input w-72" placeholder="Search title or file name" @keyup.enter="load" /></div>
    <div class="card overflow-x-auto">
      <table class="tbl">
        <thead><tr><th>Title</th><th>Type</th><th>Attached to</th><th>File</th><th>Version</th><th>Expires</th><th>Uploaded</th></tr></thead>
        <tbody>
          <tr v-for="f in files" :key="f.id">
            <td><button class="text-navy hover:text-molten" @click="download(f)">{{ f.title }}</button></td><td class="text-xs">{{ f.doc_type }}</td>
            <td class="text-xs">{{ human(f.entity) }} #{{ f.entity_id }}</td><td class="text-xs text-slate-500">{{ f.filename }} · {{ kb(f.size) }}</td>
            <td><button class="chip bg-navy/8 text-navy" @click="showVersions(f)">v{{ f.version }}</button></td>
            <td :class="expired(f.expires_on) ? 'font-semibold text-bad' : ''">{{ f.expires_on ? date(f.expires_on) : '' }}</td><td class="text-xs">{{ f.uploaded_by }} · {{ dateTime(f.uploaded_at) }}</td>
          </tr>
          <tr v-if="!files.length"><td colspan="7" class="py-8 text-center text-slate-400">No documents yet. Attach files from any voucher, asset, case or licence.</td></tr>
        </tbody>
      </table>
    </div>
  </template>

  <Register v-else-if="tab === 'controlled'" reg="doc_controlled" @changed="load">
    <template #detail="{ row }"><Attachments v-if="row.id" entity="reg_doc_controlled" :entity-id="row.id" module="docs" /></template>
  </Register>

  <template v-else-if="m">
    <p class="mb-3 text-sm text-slate-500">Approver roles per approval type come from the system (read-only). Amount bands narrow who may decide within those roles; bands marked <b>enforced</b> are checked when the request is decided, the others are shown for policy only.</p>
    <div class="grid gap-4 lg:grid-cols-2">
      <div v-for="ty in m.types" :key="ty.type" class="card">
        <div class="card-h">{{ human(ty.type) }} <span :class="['chip', ty.enforced ? 'bg-ok/10 text-ok' : 'bg-navy/8 text-navy']">{{ ty.enforced ? 'enforced' : 'display only' }}</span></div>
        <div class="flex flex-wrap gap-1.5 px-4 pt-3 text-xs"><span class="text-slate-500">May decide:</span><span v-for="a in ty.approvers" :key="a.role" class="chip bg-slate-100 text-slate-700">{{ a.label }}</span></div>
        <table class="tbl mt-2">
          <thead><tr><th>Band</th><th class="num">From</th><th class="num">To</th><th>Approvers</th><th></th></tr></thead>
          <tbody>
            <tr v-for="b in ty.bands.filter((x: any) => x.active)" :key="b.id"><td>{{ b.label }}<div v-if="b.notes" class="text-[11px] text-slate-400">{{ b.notes }}</div></td><td class="num">{{ tk(b.min_amount) }}</td><td class="num">{{ b.max_amount == null ? '∞' : tk(b.max_amount) }}</td><td class="text-xs">{{ b.approver_roles }}</td>
              <td class="whitespace-nowrap"><template v-if="w"><button class="btn-ghost btn-sm" @click="band = { ...b }">Edit</button> <button class="btn-ghost btn-sm" @click="delBand(b)">✕</button></template></td></tr>
            <tr v-if="!ty.bands.filter((x: any) => x.active).length"><td colspan="5" class="text-center text-xs text-slate-400">No amount bands — any listed role may decide.</td></tr>
          </tbody>
        </table>
        <div v-if="w" class="p-3"><button class="btn-ghost btn-sm" @click="band = { approval_type: ty.type, label: '', min_amount: 0, max_amount: '', approver_roles: ty.approvers.map((a: any) => a.role).join(','), notes: '' }">+ Band</button></div>
      </div>
    </div>
  </template>

  <Modal v-if="versions" title="Version history" @close="versions = null">
    <div v-for="v in versions" :key="v.id" class="flex items-center gap-2 border-b border-slate-100 py-2 text-sm">
      <span class="chip bg-navy/8 text-navy">v{{ v.version }}</span><button class="text-navy hover:text-molten" @click="download(v)">{{ v.filename }}</button>
      <span class="text-xs text-slate-400">{{ kb(v.size) }} · {{ v.uploaded_by }} · {{ dateTime(v.uploaded_at) }}</span><span class="ml-auto font-mono text-[10px] text-slate-400">{{ v.sha256.slice(0, 12) }}</span>
    </div>
  </Modal>

  <Modal v-if="band" :title="`Approval band · ${human(band.approval_type)}`" @close="band = null">
    <div class="grid gap-3 sm:grid-cols-2">
      <div class="sm:col-span-2"><label class="label">Label</label><input v-model="band.label" class="input" /></div>
      <div><label class="label">From amount</label><input v-model.number="band.min_amount" type="number" class="input" /></div>
      <div><label class="label">To amount (blank = no limit)</label><input v-model="band.max_amount" type="number" class="input" /></div>
      <div class="sm:col-span-2"><label class="label">Approver roles (comma separated)</label><input v-model="band.approver_roles" class="input" /></div>
      <div class="sm:col-span-2"><label class="label">Notes</label><input v-model="band.notes" class="input" /></div>
    </div>
    <template #footer><button class="btn-ghost" @click="band = null">Cancel</button><button class="btn-primary" @click="saveBand">Save</button></template>
  </Modal>
</template>
