<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { api } from '../api';
import { store, can, toast } from '../store';
import { t } from '../i18n';
import { num, date, dateTime, kgToMt } from '../fmt';
import PageHead from '../components/PageHead.vue';
import Chip from '../components/Chip.vue';
import Modal from '../components/Modal.vue';

const pending = ref<any[]>([]);
const tests = ref<any[]>([]);
const tab = ref<'queue' | 'register' | 'spc'>('queue');
async function load() {
  pending.value = await api.get('/quality/pending');
  tests.value = await api.get('/quality/tests');
}
onMounted(load);

const sel = ref<any>(null);
const f = ref<any>({});
function openTest(p: any) {
  sel.value = p;
  f.value = { heat_id: p.heat_id, size_mm: p.size_mm, ys: 548, uts: 712, elongation: 18.5, agt: 10.4, bend_ok: true, rebend_ok: true, kg_per_m: +p.avg_kg_per_m.toFixed(3), remarks: '' };
}
const spec = computed(() => store.meta?.steel_grades?.find((g: any) => g.code === sel.value?.grade));
const checks = computed(() => {
  const s = spec.value;
  if (!s) return [];
  const r = f.value.uts / f.value.ys;
  const dev = ((f.value.kg_per_m - sel.value.std_kg_per_m) / sel.value.std_kg_per_m) * 100;
  const tol = sel.value.size_mm <= 10 ? 6 : 4.5;
  return [
    ['Chemistry (heat)', sel.value.chem_ok ? 'in spec' : 'off spec', !!sel.value.chem_ok],
    [`YS ${s.ys_min}–${s.ys_max} MPa`, num(f.value.ys), f.value.ys >= s.ys_min && f.value.ys <= s.ys_max],
    [`TS/YS ≥ ${s.ts_ys_min}`, r.toFixed(3), r >= s.ts_ys_min],
    [`Elongation ≥ ${s.elong_min}%`, f.value.elongation, f.value.elongation >= s.elong_min],
    [`Agt ≥ ${s.agt_min}%`, f.value.agt, f.value.agt >= s.agt_min],
    [`kg/m within ±${tol}%`, `${dev.toFixed(2)}%`, Math.abs(dev) <= tol],
    ['Bend / rebend', f.value.bend_ok && f.value.rebend_ok ? 'OK' : 'Failed', f.value.bend_ok && f.value.rebend_ok],
  ] as [string, any, boolean][];
});
const willPass = computed(() => checks.value.every((c) => c[2]));
async function submit() {
  const r = await api.post('/quality/tests', f.value);
  toast(r.result === 'pass' ? `PASS — ${r.bundles_affected} bundles released for sale` : `FAIL — ${r.bundles_affected} bundles blocked: ${r.fails.join('; ')}`, r.result === 'pass' ? 'ok' : 'error');
  sel.value = null;
  load();
}

// SPC (individuals chart) for YS
const spcSize = ref(12);
const spc = ref<any[]>([]);
watch([tab, spcSize], async () => { if (tab.value === 'spc') spc.value = await api.get(`/quality/spc?size=${spcSize.value}`); });
const stats = computed(() => {
  const v = spc.value.map((x) => x.ys);
  if (v.length < 2) return null;
  const mean = v.reduce((a, b) => a + b, 0) / v.length;
  const sd = Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / (v.length - 1));
  const lsl = 500, usl = 650;
  return { mean, sd, ucl: mean + 3 * sd, lcl: mean - 3 * sd, cpk: Math.min(usl - mean, mean - lsl) / (3 * sd), lsl, usl };
});
const W = 640, H = 220;
const yS = (v: number) => H - 20 - ((v - 470) / (680 - 470)) * (H - 40);
const xS = (i: number) => 40 + (i / Math.max(1, spc.value.length - 1)) * (W - 60);
</script>

<template>
  <PageHead :title="t('Quality')" sub="Mechanical tests per heat and size against BDS ISO 6935-2 limits. Pass releases the bundles for sale; fail blocks them. MTCs are generated from these results." />

  <div class="tabs mb-4">
    <span :class="['tab', tab === 'queue' && 'active']" @click="tab = 'queue'">Release console ({{ pending.length }})</span>
    <span :class="['tab', tab === 'register' && 'active']" @click="tab = 'register'">Test register</span>
    <span :class="['tab', tab === 'spc' && 'active']" @click="tab = 'spc'">SPC — yield strength</span>
  </div>

  <div v-if="tab === 'queue'" class="card overflow-x-auto">
    <table class="tbl">
      <thead><tr><th>Heat</th><th>Grade</th><th>Size</th><th class="num">Bundles</th><th class="num">MT</th><th class="num">Avg kg/m</th><th>Chemistry</th><th>Status</th><th>Since</th><th></th></tr></thead>
      <tbody>
        <tr v-for="p in pending" :key="p.heat_id + '-' + p.size_mm + p.status">
          <td class="font-medium text-navy">{{ p.heat_no }}</td><td>{{ p.grade }}</td><td>{{ p.size_mm }} mm</td><td class="num">{{ p.bundles }}</td><td class="num">{{ kgToMt(p.kg, 1) }}</td>
          <td class="num">{{ p.avg_kg_per_m.toFixed(3) }} <span class="text-xs text-slate-400">/ {{ p.std_kg_per_m }}</span></td>
          <td><Chip :s="p.chem_ok ? 'pass' : 'fail'" :label="p.chem_ok ? 'in spec' : 'off spec'" /></td><td><Chip :s="p.status" /></td>
          <td class="text-xs">{{ dateTime(p.since) }}</td>
          <td class="text-right"><button v-if="can('quality', 'w')" class="btn-primary btn-sm" @click="openTest(p)">{{ p.status === 'blocked' ? 'Re-test' : 'Enter UTM result' }}</button></td>
        </tr>
        <tr v-if="!pending.length"><td colspan="10" class="py-8 text-center text-slate-400">Nothing on QC hold.</td></tr>
      </tbody>
    </table>
  </div>

  <div v-else-if="tab === 'register'" class="card overflow-x-auto">
    <table class="tbl">
      <thead><tr><th>Test</th><th>Date</th><th>Heat</th><th>Size</th><th class="num">YS</th><th class="num">UTS</th><th class="num">TS/YS</th><th class="num">El %</th><th class="num">Agt %</th><th>Result</th><th>Remarks</th></tr></thead>
      <tbody>
        <tr v-for="x in tests" :key="x.id">
          <td class="text-xs">{{ x.no }}</td><td>{{ date(x.tested_at) }}</td><td>{{ x.heat_no }}</td><td>{{ x.size_mm }}</td>
          <td class="num">{{ x.ys }}</td><td class="num">{{ x.uts }}</td><td class="num">{{ x.ts_ys }}</td><td class="num">{{ x.elongation }}</td><td class="num">{{ x.agt }}</td>
          <td><Chip :s="x.result" /></td><td class="max-w-64 truncate text-xs text-slate-500" :title="x.remarks">{{ x.remarks }}</td>
        </tr>
      </tbody>
    </table>
  </div>

  <div v-else class="card p-4">
    <div class="mb-3 flex flex-wrap items-center gap-3">
      <select v-model.number="spcSize" class="input w-auto"><option v-for="p in store.meta.products" :key="p.id" :value="p.size_mm">{{ p.size_mm }} mm</option></select>
      <div v-if="stats" class="flex flex-wrap gap-4 text-sm">
        <span>Mean <b>{{ stats.mean.toFixed(1) }}</b> MPa</span><span>σ <b>{{ stats.sd.toFixed(1) }}</b></span>
        <span>Cpk <b :class="stats.cpk < 1.33 ? 'text-amber-600' : 'text-ok'">{{ stats.cpk.toFixed(2) }}</b></span><span class="text-slate-500">n = {{ spc.length }}</span>
      </div>
    </div>
    <svg v-if="stats" :viewBox="`0 0 ${W} ${H}`" class="w-full">
      <line v-for="l in [[stats.usl, '#D64545', 'USL'], [stats.lsl, '#D64545', 'LSL'], [stats.ucl, '#E8A317', 'UCL'], [stats.lcl, '#E8A317', 'LCL'], [stats.mean, '#1E9E5A', 'Mean']]" :key="l[2]"
        x1="40" :x2="W - 20" :y1="yS(+l[0])" :y2="yS(+l[0])" :stroke="String(l[1])" stroke-dasharray="4 3" />
      <text v-for="l in [[stats.usl, 'USL 650'], [stats.lsl, 'LSL 500'], [stats.ucl, 'UCL'], [stats.lcl, 'LCL']]" :key="String(l[1])" x="4" :y="yS(+l[0]) + 3" font-size="9" fill="#64748b">{{ l[1] }}</text>
      <polyline :points="spc.map((p, i) => `${xS(i)},${yS(p.ys)}`).join(' ')" fill="none" stroke="#21496f" stroke-width="1.5" />
      <circle v-for="(p, i) in spc" :key="i" :cx="xS(i)" :cy="yS(p.ys)" r="3" :fill="p.ys > stats.ucl || p.ys < stats.lcl ? '#D64545' : '#21496f'"><title>{{ p.heat_no }}: {{ p.ys }} MPa</title></circle>
    </svg>
    <div v-else class="py-10 text-center text-slate-400">Not enough tests for this size yet.</div>
  </div>

  <Modal v-if="sel" :title="`UTM result — heat ${sel.heat_no}, ${sel.size_mm} mm`" wide @close="sel = null">
    <div class="grid gap-5 md:grid-cols-2">
      <div class="grid grid-cols-2 gap-3">
        <div><label class="label">Yield strength (MPa)</label><input v-model.number="f.ys" type="number" class="input" /></div>
        <div><label class="label">Tensile strength (MPa)</label><input v-model.number="f.uts" type="number" class="input" /></div>
        <div><label class="label">Elongation %</label><input v-model.number="f.elongation" type="number" step="0.1" class="input" /></div>
        <div><label class="label">Agt %</label><input v-model.number="f.agt" type="number" step="0.1" class="input" /></div>
        <div><label class="label">Mass kg/m</label><input v-model.number="f.kg_per_m" type="number" step="0.001" class="input" /></div>
        <div class="flex flex-col justify-end gap-1 text-sm">
          <label class="flex items-center gap-2"><input v-model="f.bend_ok" type="checkbox" /> Bend OK</label>
          <label class="flex items-center gap-2"><input v-model="f.rebend_ok" type="checkbox" /> Rebend OK</label>
        </div>
        <div class="col-span-2"><label class="label">Remarks</label><input v-model="f.remarks" class="input" /></div>
      </div>
      <div>
        <div class="mb-2 text-xs font-semibold text-slate-500 uppercase">Evaluation vs {{ sel.grade }}</div>
        <div v-for="c in checks" :key="c[0]" class="flex items-center justify-between border-b border-slate-100 py-1.5 text-sm">
          <span>{{ c[0] }}</span><span :class="c[2] ? 'text-ok' : 'font-semibold text-bad'">{{ c[1] }} {{ c[2] ? '✓' : '✗' }}</span>
        </div>
        <div :class="['mt-3 rounded-lg p-3 text-center font-semibold', willPass ? 'bg-ok/10 text-ok' : 'bg-bad/10 text-bad']">
          {{ willPass ? `PASS → release ${sel.bundles} bundles` : `FAIL → block ${sel.bundles} bundles` }}
        </div>
      </div>
    </div>
    <template #footer><button class="btn-ghost" @click="sel = null">{{ t('Cancel') }}</button><button :class="willPass ? 'btn-ok' : 'btn-bad'" @click="submit">Post result</button></template>
  </Modal>
</template>
