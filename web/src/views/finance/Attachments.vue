<script setup lang="ts">
// Files attached to any record (Module 25). Stored server-side as base64 (≤ 2 MB), versioned per title.
import { onMounted, ref } from 'vue';
import { api } from '../../api';
import { can, toast } from '../../store';
import { dateTime } from '../../fmt';

const props = defineProps<{ entity: string; entityId: number | string; module?: string }>();
const files = ref<any[]>([]);
const title = ref('');
const expires = ref('');
const busy = ref(false);
const canRead = can('docs');
const canWrite = can('docs', 'w') || (!!props.module && can(props.module, 'w'));
async function load() {
  if (!canRead) return;
  files.value = await api.get(`/docs/files?entity=${props.entity}&entity_id=${props.entityId}`, { quiet: true }).catch(() => []);
}
onMounted(load);
async function upload(e: Event) {
  const f = (e.target as HTMLInputElement).files?.[0];
  if (!f) return;
  if (f.size > 2 * 1024 * 1024) return toast('File is larger than 2 MB', 'error');
  busy.value = true;
  try {
    const data = await new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = rej; r.readAsDataURL(f); });
    await api.post('/docs/files', { entity: props.entity, entity_id: props.entityId, module: props.module, title: title.value || f.name, filename: f.name, mime: f.type, data, expires_on: expires.value || null });
    toast(`Attached ${f.name}`);
    title.value = '';
    await load();
  } finally {
    busy.value = false;
    (e.target as HTMLInputElement).value = '';
  }
}
async function download(f: any) {
  const d = await api.get(`/docs/files/${f.id}/download`);
  const a = document.createElement('a');
  a.href = `data:${d.mime};base64,${d.data}`;
  a.download = d.filename;
  a.click();
}
const kb = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1048576).toFixed(1)} MB`);
</script>

<template>
  <div v-if="canRead" class="mt-4 rounded-lg border border-slate-200 p-3">
    <div class="mb-2 text-xs font-semibold tracking-wide text-slate-500 uppercase">Attachments</div>
    <div v-for="f in files" :key="f.id" class="flex items-center gap-2 border-b border-slate-100 py-1.5 text-sm last:border-0">
      <button class="text-navy hover:text-molten" @click="download(f)">{{ f.title }}</button>
      <span class="chip bg-navy/8 text-navy">v{{ f.version }}</span>
      <span class="text-xs text-slate-400">{{ f.filename }} · {{ kb(f.size) }} · {{ f.uploaded_by }} {{ dateTime(f.uploaded_at) }}</span>
      <span v-if="f.expires_on" class="ml-auto text-xs" :class="f.expires_on < new Date().toISOString().slice(0, 10) ? 'text-bad' : 'text-slate-500'">expires {{ f.expires_on }}</span>
    </div>
    <div v-if="!files.length" class="py-1 text-sm text-slate-400">No files attached.</div>
    <div v-if="canWrite" class="mt-2 flex flex-wrap items-center gap-2">
      <input v-model="title" class="input w-48" placeholder="Title (same title = new version)" />
      <input v-model="expires" type="date" class="input w-40" title="Expiry (optional)" />
      <label class="btn-ghost btn-sm cursor-pointer">{{ busy ? 'Uploading…' : '+ Attach file' }}<input type="file" class="hidden" accept=".pdf,.png,.jpg,.jpeg,.docx,.xlsx,.csv,.txt" :disabled="busy" @change="upload" /></label>
      <span class="text-[11px] text-slate-400">PDF, image, Office, CSV · max 2 MB</span>
    </div>
  </div>
</template>
