<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { api } from '../api';
import { store, can, toast } from '../store';
import { t } from '../i18n';
import { num, date, time, pct, kgToMt } from '../fmt';
import PageHead from '../components/PageHead.vue';
import Chip from '../components/Chip.vue';
import Modal from '../components/Modal.vue';
import Kpi from '../components/Kpi.vue';

const heats = ref<any[]>([]);
async function load() { heats.value = await api.get('/melt/heats'); }
onMounted(load);

const todays = computed(() => heats.value.filter((h) => h.date === store.meta?.today));
const sum = (a: any[], k: string) => a.reduce((s, x) => s + (x[k] || 0), 0);
const kpi = computed(() => {
  const a = todays.value.length ? todays.value : heats.value.slice(0, 6);
  const liq = sum(a, 'liquid_kg');
  return {
    label: todays.value.length ? 'today' : 'last 6 heats', heats: a.length, liquid: liq / 1000,
    kwh: liq ? sum(a, 'kwh') / (liq / 1000) : null, yield: sum(a, 'metallic_charge_kg') ? (liq / sum(a, 'metallic_charge_kg')) * 100 : null,
    electrode: liq ? sum(a, 'electrode_kg') / (liq / 1000) : null, delay: sum(a, 'delay_min'),
  };
});

const detail = ref<any>(null);
const open = async (h: any) => (detail.value = await api.get(`/melt/heats/${h.id}`));

// New heat log (tablet form)
const show = ref(false);
const stock = ref<any[]>([]);
const f = ref<any>({});
async function openNew() {
  stock.value = await api.get('/melt/charge-stock');
  const plan: Record<string, number> = { HMS1: 14000, HMS2: 8000, SHIP: 6000, HMS8020: 5000, SHRED: 3000, LOCAL: 4000, RET: 2000, DRI: 3000 };
  const hr = new Date().getHours();
  f.value = {
    furnace: 'EAF-1', shift: hr >= 6 && hr < 14 ? 'A' : hr < 22 ? 'B' : 'C', crew: 'Crew-1', grade: 'B500DWR',
    charges: stock.value.map((g) => ({ scrap_grade_id: g.id, code: g.code, name: g.name, stock_kg: g.stock_kg, weight_kg: Math.min(plan[g.code] ?? 0, Math.max(0, Math.floor(g.stock_kg / 100) * 100)) })),
    kwh: 17500, lrf_kwh: 1650, oxygen_nm3: 1300, electrode_kg: 75, lime_kg: 1600, tap_temp: 1640, liquid_kg: '',
    chem_c: 0.23, chem_mn: 0.82, chem_si: 0.22, chem_s: 0.03, chem_p: 0.028, chem_cu: 0.25, ccm_section: '150x150', billet_pcs: '', billet_kg: '', delay_min: 0, delay_code: '',
  };
  show.value = true;
}
const metallic = computed(() => (f.value.charges ?? []).reduce((s: number, c: any) => s + (+c.weight_kg || 0), 0));
watch(metallic, (m) => { if (show.value) { f.value.liquid_kg = Math.round((m * 0.89) / 10) * 10; f.value.billet_kg = Math.round((m * 0.89 * 0.972) / 10) * 10; f.value.billet_pcs = Math.round(f.value.billet_kg / 1060); } });
const chem = ref<any>(null);
watch(() => [f.value.chem_c, f.value.chem_mn, f.value.chem_si, f.value.chem_s, f.value.chem_p, f.value.chem_cu, f.value.grade], async () => {
  if (!show.value) return;
  chem.value = await api.post('/melt/check-chemistry', { grade: f.value.grade, c: +f.value.chem_c, mn: +f.value.chem_mn, si: +f.value.chem_si, s: +f.value.chem_s, p: +f.value.chem_p, cu: +f.value.chem_cu }, { quiet: true }).catch(() => null);
}, { deep: true });
async function submit() {
  const r = await api.post('/melt/heats', f.value);
  toast(`Heat ${r.heat_no} recorded: ${num(r.liquid_kg / 1000, 1)} MT liquid, ${num(r.billet_kg / 1000, 1)} MT billets${r.chem_ok ? '' : ' — OUT OF SPEC'}`, r.chem_ok ? 'ok' : 'error');
  show.value = false;
  load();
}
</script>

<template>
  <PageHead :title="t('Melt Shop')" sub="EAF-1 + LRF-1 + CCM-1. Heat logs backflush scrap from the yard, cost the heat and put billets in the billet yard.">
    <button v-if="can('melt', 'w')" class="btn-primary" @click="openNew">+ New heat log</button>
  </PageHead>

  <div class="mb-5 grid grid-cols-2 gap-3 md:grid-cols-5">
    <Kpi :label="`Heats (${kpi.label})`" :value="num(kpi.heats)" />
    <Kpi label="Liquid steel" :value="num(kpi.liquid, 1) + ' MT'" />
    <Kpi label="Power kWh/MT" :value="num(kpi.kwh)" :tone="kpi.kwh && kpi.kwh > 470 ? 'warn' : undefined" />
    <Kpi label="Metallic yield" :value="pct(kpi.yield)" tone="ok" />
    <Kpi label="Delays" :value="num(kpi.delay) + ' min'" />
  </div>

  <div class="card overflow-x-auto">
    <table class="tbl">
      <thead><tr><th>Heat</th><th>Date</th><th>Shift</th><th>Grade</th><th class="num">Charge MT</th><th class="num">Liquid MT</th><th class="num">Yield</th><th class="num">kWh/MT</th><th class="num">Cu</th><th class="num">CEV</th><th>Chem</th><th class="num">Billets MT</th><th class="num">In yard</th></tr></thead>
      <tbody>
        <tr v-for="h in heats" :key="h.id" class="cursor-pointer" @click="open(h)">
          <td class="font-medium text-navy">{{ h.heat_no }}</td><td>{{ date(h.date) }}</td><td>{{ h.shift }}</td><td>{{ h.grade }}</td>
          <td class="num">{{ kgToMt(h.metallic_charge_kg, 1) }}</td><td class="num">{{ kgToMt(h.liquid_kg, 1) }}</td><td class="num">{{ pct(h.yield_pct) }}</td>
          <td class="num">{{ num((h.kwh + h.lrf_kwh) / (h.liquid_kg / 1000)) }}</td><td class="num">{{ h.chem_cu }}</td><td class="num">{{ h.chem_cev }}</td>
          <td><Chip :s="h.chem_ok ? 'pass' : 'fail'" :label="h.chem_ok ? 'in spec' : 'off spec'" /></td>
          <td class="num">{{ kgToMt(h.billet_kg, 1) }}</td><td class="num text-slate-500">{{ kgToMt(h.billet_stock_kg, 1) }}</td>
        </tr>
      </tbody>
    </table>
  </div>

  <Modal v-if="detail" :title="`Heat ${detail.heat_no}`" wide @close="detail = null">
    <div class="grid gap-4 md:grid-cols-3">
      <div>
        <div class="mb-1 text-xs font-semibold text-slate-500 uppercase">Charge</div>
        <div v-for="c in detail.charges" :key="c.id" class="flex justify-between text-sm"><span>{{ c.code }}</span><span class="tabular-nums">{{ num(c.weight_kg) }} kg</span></div>
        <div class="mt-1 flex justify-between border-t pt-1 text-sm font-semibold"><span>Total</span><span>{{ num(detail.metallic_charge_kg) }} kg</span></div>
      </div>
      <div class="text-sm">
        <div class="mb-1 text-xs font-semibold text-slate-500 uppercase">Process</div>
        <div v-for="r in [['EAF kWh', num(detail.kwh)], ['LRF kWh', num(detail.lrf_kwh)], ['Oxygen Nm³', num(detail.oxygen_nm3)], ['Electrode kg', num(detail.electrode_kg)], ['Lime kg', num(detail.lime_kg)], ['Tap temp °C', num(detail.tap_temp)], ['Tapped', time(detail.tap_time)], ['Delay', detail.delay_min ? `${detail.delay_min} min (${detail.delay_code})` : '—']]" :key="r[0]" class="flex justify-between"><span class="text-slate-500">{{ r[0] }}</span><span>{{ r[1] }}</span></div>
      </div>
      <div class="text-sm">
        <div class="mb-1 text-xs font-semibold text-slate-500 uppercase">Chemistry vs {{ detail.grade }}</div>
        <div v-for="e in [['C', detail.chem_c, detail.spec.c_max], ['Mn', detail.chem_mn, detail.spec.mn_max], ['Si', detail.chem_si, detail.spec.si_max], ['S', detail.chem_s, detail.spec.s_max], ['P', detail.chem_p, detail.spec.p_max], ['Cu', detail.chem_cu, detail.spec.cu_max], ['CEV', detail.chem_cev, detail.spec.cev_max]]" :key="e[0]" class="flex justify-between">
          <span class="text-slate-500">{{ e[0] }}</span><span :class="e[1] > e[2] ? 'font-semibold text-bad' : ''">{{ e[1] }} <span class="text-xs text-slate-400">≤ {{ e[2] }}</span></span>
        </div>
      </div>
    </div>
    <div class="mt-4 rounded-lg bg-slate-50 p-3 text-sm">CCM: {{ detail.billet_pcs }} billets {{ detail.ccm_section }} mm · {{ num(detail.billet_kg) }} kg · casting yield {{ pct(detail.casting_yield_pct) }}</div>
    <div v-if="detail.tests.length" class="mt-3 text-sm"><b>Mechanical tests:</b> <span v-for="t2 in detail.tests" :key="t2.id" class="mr-3">{{ t2.size_mm }} mm <Chip :s="t2.result" /></span></div>
  </Modal>

  <Modal v-if="show" title="Heat log — EAF-1" wide @close="show = false">
    <div class="grid grid-cols-2 gap-3 md:grid-cols-5">
      <div><label class="label">Furnace</label><select v-model="f.furnace" class="input"><option>EAF-1</option></select></div>
      <div><label class="label">Shift</label><select v-model="f.shift" class="input"><option>A</option><option>B</option><option>C</option></select></div>
      <div><label class="label">Crew</label><select v-model="f.crew" class="input"><option>Crew-1</option><option>Crew-2</option><option>Crew-3</option></select></div>
      <div><label class="label">Grade</label><select v-model="f.grade" class="input"><option v-for="g in store.meta.steel_grades" :key="g.code">{{ g.code }}</option></select></div>
      <div><label class="label">Power on</label><input v-model="f.power_on" type="time" class="input" /></div>
    </div>

    <div class="mt-4 text-xs font-semibold text-slate-500 uppercase">1 · Charge bucket (kg) — issued from yard bays</div>
    <div class="mt-2 grid grid-cols-2 gap-2 md:grid-cols-4">
      <div v-for="c in f.charges" :key="c.scrap_grade_id" class="rounded-lg border border-slate-200 p-2">
        <div class="flex justify-between text-xs"><b>{{ c.code }}</b><span :class="c.weight_kg > c.stock_kg ? 'text-bad' : 'text-slate-400'">{{ kgToMt(c.stock_kg, 0) }} MT in bay</span></div>
        <input v-model.number="c.weight_kg" type="number" step="100" class="input mt-1 text-base" />
      </div>
    </div>
    <div class="mt-1 text-right text-sm">Metallic charge <b>{{ num(metallic) }} kg</b></div>

    <div class="mt-3 text-xs font-semibold text-slate-500 uppercase">2 · Process &amp; tapping</div>
    <div class="mt-2 grid grid-cols-2 gap-3 md:grid-cols-4">
      <div><label class="label">EAF kWh (meter)</label><input v-model.number="f.kwh" type="number" class="input" /></div>
      <div><label class="label">LRF kWh</label><input v-model.number="f.lrf_kwh" type="number" class="input" /></div>
      <div><label class="label">Oxygen Nm³</label><input v-model.number="f.oxygen_nm3" type="number" class="input" /></div>
      <div><label class="label">Electrode kg</label><input v-model.number="f.electrode_kg" type="number" class="input" /></div>
      <div><label class="label">Lime kg</label><input v-model.number="f.lime_kg" type="number" class="input" /></div>
      <div><label class="label">Tap temp °C</label><input v-model.number="f.tap_temp" type="number" class="input" /></div>
      <div><label class="label">Tap weight (liquid) kg</label><input v-model.number="f.liquid_kg" type="number" class="input" /></div>
      <div><label class="label">Delay min / code</label><div class="flex gap-1"><input v-model.number="f.delay_min" type="number" class="input w-20" /><select v-model="f.delay_code" class="input"><option value="">—</option><option v-for="d in store.meta.delay_codes" :key="d">{{ d }}</option></select></div></div>
    </div>
    <div class="mt-1 text-sm text-slate-500">Yield {{ metallic ? pct((f.liquid_kg / metallic) * 100) : '—' }} · {{ f.liquid_kg ? num((f.kwh + f.lrf_kwh) / (f.liquid_kg / 1000)) : '—' }} kWh/MT</div>

    <div class="mt-3 text-xs font-semibold text-slate-500 uppercase">3 · Final chemistry (spectrometer)</div>
    <div class="mt-2 grid grid-cols-3 gap-2 md:grid-cols-6">
      <div v-for="e in ['c', 'mn', 'si', 's', 'p', 'cu']" :key="e"><label class="label uppercase">{{ e }} %</label><input v-model.number="f['chem_' + e]" type="number" step="0.001" class="input" /></div>
    </div>
    <div v-if="chem" :class="['mt-2 rounded-lg px-3 py-2 text-sm', chem.ok ? 'bg-ok/10 text-ok' : 'bg-bad/10 text-bad']">
      CEV {{ chem.cev }} · {{ chem.ok ? 'Within ' + f.grade + ' specification' : 'Out of spec: ' + chem.fails.join(', ') + ' — QC will block bundles from this heat' }}
    </div>

    <div class="mt-3 text-xs font-semibold text-slate-500 uppercase">4 · CCM casting</div>
    <div class="mt-2 grid grid-cols-3 gap-3">
      <div><label class="label">Section</label><select v-model="f.ccm_section" class="input"><option>130x130</option><option>150x150</option><option>160x160</option></select></div>
      <div><label class="label">Billet pieces</label><input v-model.number="f.billet_pcs" type="number" class="input" /></div>
      <div><label class="label">Billet weight kg</label><input v-model.number="f.billet_kg" type="number" class="input" /></div>
    </div>
    <template #footer><button class="btn-ghost" @click="show = false">{{ t('Cancel') }}</button><button class="btn-primary" @click="submit">Post heat</button></template>
  </Modal>
</template>
