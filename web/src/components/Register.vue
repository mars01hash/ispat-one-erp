<script setup lang="ts">
// Generic register screen driven by the server's register definition (see server/src/registers.ts).
import { computed, onMounted, ref, watch } from 'vue';
import { api } from '../api';
import { store, toast } from '../store';
import { num, date, dateTime, human, tk } from '../fmt';
import Chip from './Chip.vue';
import Modal from './Modal.vue';

const props = defineProps<{ reg: string; fixed?: Record<string, any>; compact?: boolean }>();
const emit = defineEmits<{ changed: [row: any] }>();

const def = ref<any>(null);
const rows = ref<any[]>([]);
const q = ref('');
const status = ref('');
const options = ref<Record<string, { id: number; label: string }[]>>({});

async function defs() {
  if (!store.registers) store.registers = await api.get('/registers');
  return store.registers!.find((r: any) => r.key === props.reg);
}
async function load() {
  const params = new URLSearchParams({ ...(props.fixed ?? {}), ...(q.value ? { q: q.value } : {}), ...(status.value ? { status: status.value } : {}) } as any);
  rows.value = await api.get(`/reg/${props.reg}?${params}`);
}
onMounted(async () => {
  def.value = await defs();
  if (!def.value) return;
  for (const f of def.value.fields.filter((f: any) => f.type === 'ref' && f.ref)) options.value[f.k] = await api.get(`/reg/${f.ref}/options`, { quiet: true }).catch(() => []);
  load();
});
watch([status], load);
defineExpose({ reload: load });

const cols = computed(() => (def.value?.fields ?? []).filter((f: any, i: number) => (f.list ?? i < 7) && f.type !== 'textarea'));
const fmtCell = (f: any, r: any) => {
  const v = r[f.k];
  if (v == null || v === '') return '—';
  if (f.type === 'ref') return r[`${f.k}__label`] ?? v;
  if (f.type === 'money') return tk(v);
  if (f.type === 'number') return num(v, Number.isInteger(v) ? 0 : 2);
  if (f.type === 'date') return date(v);
  if (f.type === 'datetime') return dateTime(v);
  if (f.type === 'bool') return v ? '✓' : '';
  return v;
};
const isDue = (r: any) => def.value?.dueField && r[def.value.dueField] && r[def.value.dueField] <= new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);

const edit = ref<any>(null);
function openNew() {
  edit.value = Object.fromEntries(def.value.fields.map((f: any) => [f.k, f.default ?? (f.type === 'date' ? store.meta?.today : '')]));
  Object.assign(edit.value, props.fixed ?? {});
}
async function save() {
  const body = { ...edit.value };
  const r = edit.value.id ? await api.put(`/reg/${props.reg}/${edit.value.id}`, body) : await api.post(`/reg/${props.reg}`, body);
  toast(`${def.value.title}: ${r.no ?? 'saved'}`);
  edit.value = null;
  await load();
  emit('changed', r);
}
async function move(to: string) {
  const r = await api.post(`/reg/${props.reg}/${edit.value.id}/status`, { to });
  toast(`${r.no ?? def.value.title} → ${human(to)}`);
  edit.value = null;
  await load();
  emit('changed', r);
}
const nextStatuses = computed(() => {
  if (!edit.value?.id || !def.value?.statuses) return [];
  return def.value.transitions ? def.value.transitions[edit.value.status] ?? [] : def.value.statuses.filter((s: string) => s !== edit.value.status);
});
</script>

<template>
  <div v-if="def">
    <div class="mb-3 flex flex-wrap items-center gap-2">
      <input v-model="q" class="input w-60" placeholder="Search…" @keyup.enter="load" @change="load" />
      <select v-if="def.statuses" v-model="status" class="input w-auto"><option value="">All status</option><option v-for="s in def.statuses" :key="s" :value="s">{{ human(s) }}</option></select>
      <span class="text-sm text-slate-500">{{ rows.length }} records</span>
      <div class="flex-1" />
      <slot name="toolbar" />
      <button v-if="def.canWrite" class="btn-primary" @click="openNew">+ New</button>
    </div>
    <div class="card overflow-x-auto">
      <table class="tbl">
        <thead><tr><th v-if="def.numbering">No.</th><th v-for="f in cols" :key="f.k" :class="['number', 'money'].includes(f.type) ? 'num' : ''">{{ f.label }}</th><th v-if="def.statuses">Status</th><th v-if="$slots.actions"></th></tr></thead>
        <tbody>
          <tr v-for="r in rows" :key="r.id" class="cursor-pointer" @click="edit = { ...r }">
            <td v-if="def.numbering" class="text-xs font-medium whitespace-nowrap text-navy">{{ r.no }}</td>
            <td v-for="f in cols" :key="f.k" :class="[['number', 'money'].includes(f.type) ? 'num' : '', f.k === def.dueField && isDue(r) ? 'font-semibold text-bad' : '']">{{ fmtCell(f, r) }}</td>
            <td v-if="def.statuses"><Chip :s="r.status" /></td>
            <td v-if="$slots.actions" @click.stop><slot name="actions" :row="r" :reload="load" /></td>
          </tr>
          <tr v-if="!rows.length"><td :colspan="cols.length + 3" class="py-8 text-center text-slate-400">No records.</td></tr>
        </tbody>
      </table>
    </div>

    <Modal v-if="edit" :title="edit.id ? `${def.title} ${edit.no ?? ''}` : `New — ${def.title}`" wide @close="edit = null">
      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <div v-for="f in def.fields" :key="f.k" :class="f.type === 'textarea' ? 'sm:col-span-2 lg:col-span-3' : ''">
          <label class="label">{{ f.label }}<span v-if="f.required" class="text-bad"> *</span></label>
          <div v-if="f.readonly || !def.canWrite" class="rounded-lg bg-slate-50 px-3 py-2 text-sm">{{ fmtCell(f, edit) }}</div>
          <select v-else-if="f.type === 'select'" v-model="edit[f.k]" class="input"><option value="">—</option><option v-for="o in f.options" :key="o">{{ o }}</option></select>
          <select v-else-if="f.type === 'ref'" v-model.number="edit[f.k]" class="input"><option value="">—</option><option v-for="o in options[f.k]" :key="o.id" :value="o.id">{{ o.label }}</option></select>
          <textarea v-else-if="f.type === 'textarea'" v-model="edit[f.k]" class="input" rows="3" />
          <label v-else-if="f.type === 'bool'" class="flex items-center gap-2 py-2 text-sm"><input v-model="edit[f.k]" type="checkbox" :true-value="1" :false-value="0" /> Yes</label>
          <input v-else v-model="edit[f.k]" :type="f.type === 'date' ? 'date' : f.type === 'datetime' ? 'datetime-local' : ['number', 'money'].includes(f.type) ? 'number' : 'text'" step="any" class="input" />
          <div v-if="f.help" class="mt-0.5 text-[11px] text-slate-400">{{ f.help }}</div>
        </div>
      </div>
      <slot name="detail" :row="edit" />
      <div v-if="edit.created_by" class="mt-3 text-xs text-slate-400">Created by {{ edit.created_by }} · {{ dateTime(edit.created_at) }}</div>
      <template #footer>
        <div v-if="nextStatuses.length && def.canWrite" class="mr-auto flex flex-wrap gap-1.5">
          <button v-for="s in nextStatuses" :key="s" class="btn-ghost btn-sm" @click="move(s)">→ {{ human(s) }}</button>
        </div>
        <button class="btn-ghost" @click="edit = null">Close</button>
        <button v-if="def.canWrite" class="btn-primary" @click="save">Save</button>
      </template>
    </Modal>
  </div>
  <div v-else class="card p-8 text-center text-slate-400">Register “{{ reg }}” is not available for your role.</div>
</template>
