<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { api } from '../../api';
import { store, toast } from '../../store';
import { num, date, time } from '../../fmt';
import { fileToDataUrl } from '../../modules/customer';

const isDriver = computed(() => store.user?.role === 'driver');
const driver = ref('');
const d = ref<any>(null);
const bn = computed(() => store.lang === 'bn');
const L = (en: string, b: string) => (bn.value ? b : en);
async function load() {
  if (!isDriver.value && !driver.value) return;
  d.value = await api.get(`/portal/driver/trips${!isDriver.value ? '?driver=' + encodeURIComponent(driver.value) : ''}`);
}
onMounted(load);
const pod = ref<any>(null);
function start(t: any) { pod.value = { trip: t, method: 'otp', otp: '', receiver_name: '', photo: '', lat: '', lng: '' }; locate(); }
function locate() {
  navigator.geolocation?.getCurrentPosition((p) => { if (pod.value) { pod.value.lat = p.coords.latitude; pod.value.lng = p.coords.longitude; } }, () => {}, { timeout: 5000 });
}
async function pick(e: Event) {
  const f = (e.target as HTMLInputElement).files?.[0];
  if (f) try { pod.value.photo = await fileToDataUrl(f); } catch (err: any) { toast(err.message, 'error'); }
}
async function submit() {
  const { trip, ...body } = pod.value;
  await api.post(`/portal/driver/trips/${trip.id}/pod`, body);
  toast(L('Delivery confirmed', 'ডেলিভারি নিশ্চিত হয়েছে'));
  pod.value = null; await load();
}
</script>

<template>
  <div class="mx-auto max-w-md">
    <div v-if="!isDriver" class="card mb-3 flex gap-2 p-3 text-sm"><input v-model="driver" class="input" placeholder="Driver name to preview (e.g. Sohel Rana)" @keyup.enter="load" /><button class="btn-ghost" @click="load">Show</button></div>
    <div class="mb-3 rounded-xl bg-navy p-4 text-white">
      <div class="text-xs text-slate-300">{{ L("Today's trips", 'আজকের ট্রিপ') }} · {{ date(d?.date) }}</div>
      <div class="text-lg font-semibold">{{ d?.driver ?? store.user?.name }}</div>
    </div>
    <div v-if="d && !d.trips.length" class="card p-10 text-center text-slate-400">{{ L('No trips today.', 'আজ কোনো ট্রিপ নেই।') }}</div>
    <div v-for="t in d?.trips ?? []" :key="t.id" class="card mb-3 p-4">
      <div class="flex items-start justify-between">
        <div><div class="font-semibold text-navy">{{ t.customer_name }}</div><div class="text-sm text-slate-500">{{ t.district }}</div></div>
        <span :class="['chip', t.pod_at ? 'bg-ok/10 text-ok' : 'bg-warn/15 text-amber-700']">{{ t.pod_at ? L('Delivered', 'পৌঁছানো') : L('To deliver', 'পৌঁছাতে হবে') }}</span>
      </div>
      <div class="mt-2 text-sm">🚚 {{ t.vehicle_no }} · {{ num(t.net_kg / 1000, 2) }} MT · {{ L('left', 'রওনা') }} {{ time(t.completed_at) }}</div>
      <div class="text-xs text-slate-500">{{ t.challan_no }} · DO {{ t.do_no }}</div>
      <div class="mt-3 flex gap-2">
        <a v-if="t.customer_phone" :href="`tel:${t.customer_phone}`" class="btn-ghost flex-1">📞 {{ L('Call', 'কল') }}</a>
        <button v-if="!t.pod_at && isDriver" class="btn-primary flex-1" @click="start(t)">{{ L('Confirm delivery', 'ডেলিভারি নিশ্চিত') }}</button>
        <span v-if="t.pod_at" class="flex-1 self-center text-xs text-slate-500">{{ t.pod_receiver }} · {{ t.pod_method }}{{ t.otp_verified ? ' ✓' : '' }}</span>
      </div>
    </div>
    <div v-if="pod" class="fixed inset-0 z-40 flex items-end bg-navy/50 sm:items-center sm:justify-center" @click.self="pod = null">
      <div class="w-full rounded-t-2xl bg-white p-5 sm:max-w-md sm:rounded-2xl">
        <div class="mb-3 font-semibold text-navy">{{ L('Proof of delivery', 'ডেলিভারির প্রমাণ') }} · {{ pod.trip.customer_name }}</div>
        <div class="mb-3 grid grid-cols-3 gap-1 rounded-lg bg-slate-100 p-1 text-sm">
          <button v-for="[m, l] in ([['otp', 'OTP'], ['photo', L('Photo', 'ছবি')], ['name', L('Name', 'নাম')]] as const)" :key="m" :class="['rounded-md py-2', pod.method === m ? 'bg-white font-semibold shadow' : '']" @click="pod.method = m">{{ l }}</button>
        </div>
        <label class="label">{{ L('Received by', 'গ্রহণকারী') }}</label><input v-model="pod.receiver_name" class="input mb-3" />
        <template v-if="pod.method === 'otp'"><label class="label">{{ L("Dealer's 4-digit OTP", 'ডিলারের ৪ অঙ্কের OTP') }}</label><input v-model="pod.otp" inputmode="numeric" maxlength="4" class="input mb-3 text-center text-2xl tracking-[0.5em]" /></template>
        <template v-if="pod.method === 'photo'"><label class="label">{{ L('Photo of unloaded bundles / signed challan', 'আনলোড/স্বাক্ষরিত চালানের ছবি') }}</label><input type="file" accept="image/*" capture="environment" class="input mb-2" @change="pick" /><img v-if="pod.photo" :src="pod.photo" class="mb-3 max-h-32 rounded" alt="POD" /></template>
        <div class="mb-3 text-xs text-slate-400">{{ pod.lat ? `📍 ${(+pod.lat).toFixed(4)}, ${(+pod.lng).toFixed(4)}` : L('Location not available', 'অবস্থান পাওয়া যায়নি') }}</div>
        <div class="flex gap-2"><button class="btn-ghost flex-1" @click="pod = null">{{ L('Cancel', 'বাতিল') }}</button><button class="btn-primary flex-1" :disabled="!pod.receiver_name" @click="submit">{{ L('Confirm', 'নিশ্চিত') }}</button></div>
      </div>
    </div>
  </div>
</template>
