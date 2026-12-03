<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch, nextTick } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { store, can, persist } from './store';
import { api, loadMeta } from './api';
import { t } from './i18n';
import { buildSections } from './nav';
import SideNav from './components/SideNav.vue';

const route = useRoute();
const router = useRouter();
const ready = ref(false);
const navOpen = ref(false);

// Menu structure lives in nav.ts (sections by business process); SideNav renders it.
const nav = computed(() => buildSections().map((g) => ({ ...g, items: g.items.filter((i) => can(i.mod)) })).filter((g) => g.items.length));
const year = new Date().getFullYear();
const bare = computed(() => !!route.meta.bare);

async function boot() {
  if (!store.token) return (ready.value = true);
  try {
    store.user = await api.get('/auth/me', { quiet: true });
    await loadMeta();
    const home = store.user?.home;
    // Wait for the redirect before rendering, so company pages never mount for portal / self-service users.
    if (home && home !== '/' && ['/', '/approvals', '/compliance'].includes(router.currentRoute.value.path)) await router.replace(home);
    refreshBadge();
  } catch { /* redirected to login */ }
  ready.value = true;
}
async function refreshBadge() {
  if (!store.user || !can('dashboard')) return;
  const a = await api.get('/approvals?status=pending', { quiet: true }).catch(() => []);
  store.approvalsPending = a.filter((x: any) => x.can_decide).length;
}
let timer: any;
onMounted(() => {
  boot();
  timer = setInterval(refreshBadge, 30000);
  window.addEventListener('keydown', onKey);
});
onUnmounted(() => { clearInterval(timer); window.removeEventListener('keydown', onKey); });
watch(() => store.token, (v) => v && boot());
watch(() => route.fullPath, () => { navOpen.value = false; refreshBadge(); });

async function logout() {
  await api.post('/auth/logout').catch(() => {});
  store.token = null;
  store.user = null;
  store.registers = null;
  persist('ispat.token', null);
  router.push('/login');
}
function toggleLang() {
  store.lang = store.lang === 'en' ? 'bn' : 'en';
  persist('ispat.lang', store.lang);
  document.documentElement.lang = store.lang;
}

/* Ctrl+K command palette: jump to any screen, or trace a bundle / heat number. */
const palette = ref(false);
const pq = ref('');
const pInput = ref<HTMLInputElement>();
const flat = computed(() => nav.value.flatMap((g) => g.items));
const pResults = computed(() => {
  const q = pq.value.trim().toLowerCase();
  const items = flat.value.filter((i) => !q || i.label.toLowerCase().includes(q) || t(i.label).includes(q)).map((i) => ({ label: t(i.label), hint: 'Go to', to: i.to }));
  if (q.length >= 4) {
    if (can('inventory')) items.push({ label: `Trace bundle “${pq.value.trim()}”`, hint: 'Traceability', to: `/inventory?trace=${encodeURIComponent(pq.value.trim())}` });
    items.push({ label: `Verify “${pq.value.trim()}” publicly`, hint: 'QR page', to: `/verify/${encodeURIComponent(pq.value.trim())}` });
  }
  return items.slice(0, 9);
});
const pSel = ref(0);
function openPalette() {
  palette.value = !palette.value;
  pq.value = '';
  pSel.value = 0;
  nextTick(() => pInput.value?.focus());
}
function onKey(e: KeyboardEvent) {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && store.user) {
    e.preventDefault();
    openPalette();
  } else if (palette.value) {
    if (e.key === 'Escape') palette.value = false;
    if (e.key === 'ArrowDown') { pSel.value = Math.min(pSel.value + 1, pResults.value.length - 1); e.preventDefault(); }
    if (e.key === 'ArrowUp') { pSel.value = Math.max(pSel.value - 1, 0); e.preventDefault(); }
    if (e.key === 'Enter' && pResults.value[pSel.value]) go(pResults.value[pSel.value].to);
  }
}
function go(to: string) {
  palette.value = false;
  router.push(to);
}
</script>

<template>
  <div v-if="bare"><RouterView /></div>
  <div v-else-if="ready && store.user" class="flex min-h-screen">
    <SideNav :mobile-open="navOpen" @close="navOpen = false" />
    <Transition enter-active-class="transition duration-300" leave-active-class="transition duration-200" enter-from-class="opacity-0" leave-to-class="opacity-0">
      <div v-if="navOpen" class="fixed inset-0 z-20 bg-[#06121f]/50 backdrop-blur-[2px] lg:hidden" @click="navOpen = false" />
    </Transition>

    <div class="flex min-w-0 flex-1 flex-col">
      <header class="no-print sticky top-0 z-10 flex items-center gap-3 border-b border-slate-200 bg-white/90 px-4 py-2.5 backdrop-blur">
        <button class="rounded p-1.5 hover:bg-slate-100 lg:hidden" aria-label="Menu" @click="navOpen = true">
          <svg viewBox="0 0 24 24" class="h-5 w-5" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 6h16M4 12h16M4 18h16" /></svg>
        </button>
        <div class="hidden truncate text-sm text-slate-500 sm:block">{{ store.lang === 'bn' ? store.meta?.settings?.company_name_bn : store.meta?.settings?.company_name }} · Sitakunda Plant</div>
        <div class="flex-1" />
        <button class="hidden items-center gap-2 rounded-lg border border-slate-200 px-3 py-1.5 text-xs text-slate-400 hover:border-slate-300 md:flex" @click="openPalette">
          {{ t('Search') }}… <kbd class="rounded bg-slate-100 px-1.5 font-sans text-[10px]">Ctrl K</kbd>
        </button>
        <button class="rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-semibold text-navy hover:bg-slate-50" :title="store.lang === 'en' ? 'বাংলায় দেখুন' : 'Switch to English'" @click="toggleLang">
          {{ store.lang === 'en' ? 'বাংলা' : 'EN' }}
        </button>
        <div class="text-right leading-tight">
          <div class="text-sm font-medium">{{ store.user.name }}</div>
          <div class="text-[11px] text-slate-400">{{ store.user.roleLabel }}</div>
        </div>
        <button class="btn-ghost btn-sm" @click="logout">{{ t('Sign out') }}</button>
      </header>
      <main class="mx-auto w-full max-w-[1500px] flex-1 p-4 md:p-6">
        <RouterView :key="route.path" />
      </main>
      <footer class="no-print border-t border-slate-200 bg-white px-4 py-3 md:px-6">
        <div class="mx-auto flex w-full max-w-[1500px] items-center gap-2 text-[13px] text-slate-500">
          <span class="footer-logo shrink-0" role="img" aria-label="TechBeez" />
          <span>© {{ year }} <b class="font-semibold text-slate-700">TechBeez Technology, USA.</b> All rights reserved.</span>
        </div>
      </footer>
    </div>
  </div>
  <div v-else-if="!ready" class="grid min-h-screen place-items-center text-slate-400">Loading…</div>
  <RouterView v-else />

  <!-- Command palette -->
  <div v-if="palette" class="fixed inset-0 z-50 flex items-start justify-center bg-navy/40 p-4 pt-[12vh]" @click.self="palette = false">
    <div class="w-full max-w-lg overflow-hidden rounded-xl bg-white shadow-2xl">
      <input ref="pInput" v-model="pq" class="w-full border-b border-slate-200 px-4 py-3.5 text-base outline-none" placeholder="Jump to a screen, or type a bundle / heat number…" @input="pSel = 0" />
      <ul class="max-h-80 overflow-y-auto py-1">
        <li v-for="(r, i) in pResults" :key="r.to" :class="['flex cursor-pointer items-center justify-between px-4 py-2 text-sm', i === pSel ? 'bg-molten/10 text-navy' : '']" @mouseenter="pSel = i" @click="go(r.to)">
          <span>{{ r.label }}</span><span class="text-xs text-slate-400">{{ r.hint }}</span>
        </li>
      </ul>
    </div>
  </div>

  <!-- Toasts -->
  <div class="no-print fixed right-4 bottom-4 z-[60] flex w-80 flex-col gap-2">
    <div v-for="x in store.toasts" :key="x.id" :class="['rounded-lg px-4 py-3 text-sm text-white shadow-lg', x.kind === 'error' ? 'bg-bad' : x.kind === 'info' ? 'bg-navy' : 'bg-ok']">{{ x.text }}</div>
  </div>
</template>

<style scoped>
/* TechBeez "T" mark cropped from the logo artwork (white background blends into the white footer). */
.footer-logo { display: block; width: 20px; height: 19px; background: url('/brand/techbeez-logo.jpg') no-repeat; background-size: 98px auto; background-position: -9px -21px; mix-blend-mode: multiply; }
</style>
