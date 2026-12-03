<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { store, can, persist } from '../store';
import { t } from '../i18n';
import { buildSections, activeRoute } from '../nav';
import { SECTION_ICONS, ROUTE_ICONS } from '../navIcons';
import NavIcon from './NavIcon.vue';

const props = defineProps<{ mobileOpen: boolean }>();
const emit = defineEmits<{ close: [] }>();
const route = useRoute();
const router = useRouter();

const read = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const ALL = buildSections();

/** Sections and items this user may open. */
const sections = computed(() => ALL.map((s) => ({ ...s, items: s.items.filter((i) => can(i.mod)) })).filter((s) => s.items.length));
const total = computed(() => sections.value.reduce((n, s) => n + s.items.length, 0));
/** Small roles (gate, portal users…) get a flat list: nothing to collapse. */
const simple = computed(() => total.value <= 10);

const active = computed(() => activeRoute(route.path, sections.value.flatMap((s) => s.items.map((i) => i.to))));
const activeSection = computed(() => sections.value.find((s) => s.items.some((i) => i.to === active.value))?.key);

// Open/closed sections, remembered per browser. Default: Overview + the section you're in.
const saved = read('ispat.nav.open');
const open = ref<Set<string>>(new Set(saved ? JSON.parse(saved) : ['overview']));
watch(activeSection, (k) => { if (k && !open.value.has(k)) { open.value.add(k); save(); } }, { immediate: true });
function save() { persist('ispat.nav.open', JSON.stringify([...open.value])); }
function toggle(key: string) {
  open.value.has(key) ? open.value.delete(key) : open.value.add(key);
  open.value = new Set(open.value);
  save();
}
const isOpen = (key: string) => simple.value || !!filter.value || open.value.has(key);
const allOpen = computed(() => sections.value.every((s) => open.value.has(s.key)));
function toggleAll() {
  open.value = allOpen.value ? new Set(activeSection.value ? [activeSection.value] : []) : new Set(sections.value.map((s) => s.key));
  save();
}

// Icon rail (desktop only), remembered.
const rail = ref(read('ispat.nav.rail') === '1');
const railOn = computed(() => rail.value && !props.mobileOpen);
function toggleRail() {
  rail.value = !rail.value;
  persist('ispat.nav.rail', rail.value ? '1' : null);
}

// Find a screen.
const filter = ref('');
const filterInput = ref<HTMLInputElement>();
const shown = computed(() => {
  const q = filter.value.trim().toLowerCase();
  if (!q) return sections.value;
  return sections.value
    .map((s) => ({ ...s, items: s.items.filter((i) => i.label.toLowerCase().includes(q) || t(i.label).toLowerCase().includes(q) || t(s.label).toLowerCase().includes(q)) }))
    .filter((s) => s.items.length);
});
function goFirst() {
  const first = shown.value[0]?.items[0];
  if (first) { router.push(first.to); filter.value = ''; }
}
function expandFromRail() {
  rail.value = false;
  persist('ispat.nav.rail', null);
  nextTick(() => filterInput.value?.focus());
}

const hasBadge = (s: { items: { badge?: boolean }[] }) => s.items.some((i) => i.badge) && store.approvalsPending > 0;
</script>

<template>
  <aside
    :class="[
      'sidenav no-print fixed inset-y-0 left-0 z-30 flex shrink-0 flex-col lg:sticky lg:top-0 lg:h-screen lg:translate-x-0',
      railOn ? 'w-[17rem] lg:w-[72px]' : 'w-[17rem]',
      mobileOpen ? 'translate-x-0 shadow-2xl shadow-black/50' : '-translate-x-full',
    ]"
    aria-label="Main menu"
  >
    <!-- Brand: TechBeez logo mark only -->
    <RouterLink :to="store.user?.home || '/'" :class="['brand group relative flex shrink-0 pt-5 pb-4', railOn ? 'justify-center px-0' : 'px-5']" aria-label="TechBeez home" @click="emit('close')">
      <span class="flex items-center gap-3">
        <span class="logo-tile grid shrink-0 place-items-center rounded-2xl"><span class="logo-mark" role="img" aria-hidden="true" /></span>
        <span v-if="!railOn" class="wordmark">Tech<span class="beez">Beez</span></span>
      </span>
    </RouterLink>

    <!-- Find a screen -->
    <div v-if="!railOn && total > 6" class="shrink-0 px-4 pt-3 pb-3">
      <label class="search flex items-center gap-2 rounded-xl px-3">
        <svg viewBox="0 0 24 24" class="h-4 w-4 shrink-0 text-[#9fb3d9]" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
        <input ref="filterInput" v-model="filter" class="w-full bg-transparent py-2 text-[13px] text-white outline-none placeholder:text-[#8ea3cc]"
          :placeholder="store.lang === 'bn' ? 'স্ক্রিন খুঁজুন…' : 'Find a screen…'" @keydown.enter="goFirst" @keydown.esc="filter = ''" />
        <button v-if="filter" type="button" class="text-[#8ea3cc] transition hover:text-white" aria-label="Clear" @click="filter = ''">✕</button>
      </label>
    </div>
    <button v-else-if="railOn" class="rail-btn mx-auto my-3 grid h-10 w-10 shrink-0 place-items-center rounded-xl text-[#9fb3d9]" title="Find a screen" @click="expandFromRail">
      <svg viewBox="0 0 24 24" class="h-[18px] w-[18px]" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
    </button>

    <!-- Sections -->
    <nav class="nav-scroll min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-3 pb-4">
      <TransitionGroup name="sec">
        <div v-for="s in shown" :key="s.key" :class="railOn ? 'rail-sec mb-1 pt-1' : 'mb-0.5'">
          <!-- Section header -->
          <template v-if="!railOn">
            <button v-if="!simple" type="button" :aria-expanded="isOpen(s.key)"
              :class="['sec-head group flex w-full items-center gap-2.5 rounded-xl px-2 py-[7px] text-left', activeSection === s.key ? 'is-current' : '']"
              @click="toggle(s.key)">
              <span class="sec-icon grid h-7 w-7 shrink-0 place-items-center rounded-lg">
                <NavIcon :node="SECTION_ICONS[s.key]" :path="s.icon" class="h-4 w-4" :stroke="1.9" />
              </span>
              <span class="sec-label flex-1 truncate">{{ t(s.label) }}</span>
              <span v-if="hasBadge(s) && !isOpen(s.key)" class="relative flex h-2 w-2"><span class="ping absolute inline-flex h-full w-full animate-ping rounded-full opacity-60" /><span class="ping relative inline-flex h-2 w-2 rounded-full" /></span>
              <svg viewBox="0 0 24 24" :class="['chev h-3.5 w-3.5 shrink-0', isOpen(s.key) ? 'rotate-90' : '']" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M9 6l6 6-6 6" /></svg>
            </button>
            <div v-else class="sec-label px-3 pt-4 pb-1.5">{{ t(s.label) }}</div>
          </template>

          <!-- Items (animated height) -->
          <div :class="['collapse-grid', railOn || isOpen(s.key) ? 'is-open' : '']">
            <div class="min-h-0 overflow-hidden">
              <div :class="!railOn && !simple ? 'tree ml-[22px] space-y-px pt-0.5 pb-2 pl-2.5' : 'space-y-px'">
                <RouterLink v-for="(i, n) in s.items" :key="i.to" :to="i.to" :title="railOn ? `${t(s.label)} › ${t(i.label)}` : undefined"
                  :style="{ '--i': n }"
                  :class="['nav-item group relative flex items-center rounded-xl', railOn ? 'mx-auto h-11 w-11 justify-center' : 'gap-3 px-3 py-[7px]', active === i.to ? 'is-active' : '']"
                  @click="emit('close'); filter = ''">
                  <span v-if="active === i.to" :class="['active-bar absolute top-2 bottom-2 w-[3px] rounded-full', railOn ? '-left-3' : '-left-[13px]']" />
                  <NavIcon :node="ROUTE_ICONS[i.to]" :path="i.icon" :class="['item-icon shrink-0', railOn ? 'h-5 w-5' : 'h-[18px] w-[18px]']" :stroke="active === i.to ? 2 : 1.75" />
                  <span v-if="!railOn" class="flex-1 truncate">{{ t(i.label) }}</span>
                  <span v-if="i.badge && store.approvalsPending" :class="['badge grid place-items-center rounded-full font-semibold text-white', railOn ? 'absolute -top-0.5 -right-0.5 h-[18px] min-w-[18px] px-1 text-[10px]' : 'h-5 min-w-5 px-1.5 text-[11px]']">{{ store.approvalsPending }}</span>
                </RouterLink>
              </div>
            </div>
          </div>
        </div>
      </TransitionGroup>
      <div v-if="!shown.length" class="px-3 py-8 text-center text-[13px] text-[#8ea3cc]">No screen matches “{{ filter }}”.</div>
    </nav>

    <!-- Footer -->
    <div :class="['footer flex shrink-0 items-center py-2.5', railOn ? 'flex-col gap-1 px-2' : 'gap-1 px-4']">
      <button v-if="!railOn && !simple" class="foot-btn flex flex-1 items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12px] text-[#9fb3d9]" @click="toggleAll">
        <svg viewBox="0 0 24 24" class="h-3.5 w-3.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path :d="allOpen ? 'M7 14l5-5 5 5' : 'M7 10l5 5 5-5'" /></svg>
        {{ allOpen ? (store.lang === 'bn' ? 'সব বন্ধ করুন' : 'Collapse all') : (store.lang === 'bn' ? 'সব খুলুন' : 'Expand all') }}
      </button>
      <span v-else-if="!railOn" class="flex-1" />
      <button class="foot-btn hidden h-8 w-8 place-items-center rounded-lg text-[#9fb3d9] lg:grid" :title="railOn ? 'Expand sidebar' : 'Collapse to icons'" :aria-label="railOn ? 'Expand sidebar' : 'Collapse to icons'" @click="toggleRail">
        <svg viewBox="0 0 24 24" :class="['h-[18px] w-[18px] transition-transform duration-300', railOn ? 'rotate-180' : '']" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 4v16" /><path d="M20 12H10M15 7l-5 5 5 5" /></svg>
      </button>
    </div>
  </aside>
</template>

<style scoped>
/* TechBeez theme: deep navy surface (#0F1E36) with the logo's royal blue (#2F6BFF) to indigo (#4F46E5) as the accent. */
.sidenav {
  --ease: cubic-bezier(0.22, 1, 0.36, 1);
  --blue: #2f6bff;
  --indigo: #4f46e5;
  --sky: #7ea6ff;
  --grad: linear-gradient(135deg, #2f6bff 0%, #4f46e5 100%);
  color: #dce6ff;
  background:
    radial-gradient(140% 38% at 0% 0%, rgb(47 107 255 / 0.32), transparent 62%),
    radial-gradient(110% 32% at 100% 100%, rgb(79 70 229 / 0.30), transparent 70%),
    linear-gradient(180deg, #0c1830 0%, #0f1e36 50%, #12244a 100%);
  border-right: 1px solid rgb(126 166 255 / 0.14);
  font-feature-settings: 'cv11', 'ss01';
  transition: width 0.35s var(--ease), transform 0.4s var(--ease), box-shadow 0.4s var(--ease);
}

/* Logo mark (the "T" symbol, cropped from the 1536x1024 artwork) on a white tile */
.logo-tile {
  width: 52px;
  height: 52px;
  background: #fff;
  box-shadow: 0 10px 24px -8px rgb(47 107 255 / 0.65), 0 0 0 1px rgb(255 255 255 / 0.6);
}
/* "Tech" in white (the logo's navy would vanish on this surface), "Beez" in the logo's blue. */
.wordmark { font-size: 22px; font-weight: 800; letter-spacing: -0.02em; line-height: 1; color: #fff; }
.wordmark .beez { background: linear-gradient(135deg, #4d84ff 0%, #6b63ff 100%); -webkit-background-clip: text; background-clip: text; color: transparent; }
.logo-mark {
  display: block;
  width: 43px;
  height: 40px;
  background: url('/brand/techbeez-logo.jpg') no-repeat;
  background-size: 200px auto;
  background-position: -19px -42px;
}
.brand::after {
  content: '';
  position: absolute;
  left: 20px;
  right: 20px;
  bottom: 0;
  height: 1px;
  background: linear-gradient(90deg, transparent, rgb(126 166 255 / 0.30), transparent);
}

/* Search */
.search {
  background: rgb(255 255 255 / 0.08);
  box-shadow: inset 0 0 0 1px rgb(126 166 255 / 0.22);
  transition: background 0.25s var(--ease), box-shadow 0.25s var(--ease);
}
.search:hover { background: rgb(255 255 255 / 0.11); }
.search:focus-within { background: rgb(255 255 255 / 0.13); box-shadow: inset 0 0 0 1px var(--blue), 0 0 0 4px rgb(47 107 255 / 0.25); }

/* Section headers */
.sec-label {
  font-size: 11px;
  font-weight: 650;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: #9fb3d9;
  transition: color 0.25s var(--ease);
}
.sec-head { transition: background 0.25s var(--ease); }
.sec-head:hover { background: rgb(126 166 255 / 0.10); }
.sec-head:hover .sec-label, .sec-head.is-current .sec-label { color: #fff; }
.sec-icon {
  color: var(--sky);
  background: rgb(47 107 255 / 0.16);
  box-shadow: inset 0 0 0 1px rgb(126 166 255 / 0.25);
  transition: color 0.25s var(--ease), background 0.25s var(--ease), transform 0.35s var(--ease), box-shadow 0.25s;
}
.sec-head:hover .sec-icon { color: #fff; background: rgb(47 107 255 / 0.3); transform: translateY(-1px); }
.sec-head.is-current .sec-icon { color: #fff; background: var(--grad); box-shadow: 0 6px 16px -4px rgb(47 107 255 / 0.8); }
.chev { color: #7f93bd; transition: transform 0.35s var(--ease), color 0.25s; }
.sec-head:hover .chev { color: #fff; }

/* Animated collapse (height via grid rows) */
.collapse-grid {
  display: grid;
  grid-template-rows: 0fr;
  opacity: 0;
  transition: grid-template-rows 0.38s var(--ease), opacity 0.3s var(--ease);
}
.collapse-grid.is-open { grid-template-rows: 1fr; opacity: 1; }
.tree { border-left: 1px solid rgb(126 166 255 / 0.22); }

/* Items */
.nav-item {
  font-size: 14px;
  line-height: 1.25rem;
  color: #dce6ff;
  transition: background 0.25s var(--ease), color 0.2s var(--ease), box-shadow 0.25s var(--ease);
}
.nav-item .item-icon { color: var(--sky); transition: transform 0.3s var(--ease), color 0.2s; }
.nav-item:hover { color: #fff; background: rgb(47 107 255 / 0.18); }
.nav-item:hover .item-icon { color: #fff; transform: translateX(2px); }
.nav-item.is-active {
  color: #fff;
  font-weight: 600;
  background: var(--grad);
  box-shadow: 0 10px 24px -8px rgb(47 107 255 / 0.9), inset 0 1px 0 rgb(255 255 255 / 0.22);
}
.nav-item.is-active .item-icon { color: #fff; }
.active-bar {
  background: linear-gradient(180deg, #9cc0ff, var(--blue));
  box-shadow: 0 0 12px rgb(47 107 255 / 0.95);
  animation: bar-in 0.45s var(--ease) both;
}
.badge { background: #ff6b4a; box-shadow: 0 2px 10px -1px rgb(255 107 74 / 0.7); }
.nav-item.is-active .badge { background: #fff; color: var(--indigo); box-shadow: none; }
.ping { background: #ff6b4a; }

/* Items glide in one after another when a section opens */
.collapse-grid.is-open .nav-item { animation: item-in 0.42s var(--ease) both; animation-delay: calc(var(--i) * 32ms + 40ms); }

/* Rail & footer */
.rail-sec + .rail-sec { border-top: 1px solid rgb(126 166 255 / 0.14); }
.rail-btn, .foot-btn { transition: background 0.25s var(--ease), color 0.2s; }
.rail-btn:hover, .foot-btn:hover { background: rgb(47 107 255 / 0.22); color: #fff; }
.footer { border-top: 1px solid rgb(126 166 255 / 0.14); background: rgb(6 12 26 / 0.35); }

.nav-scroll { scrollbar-width: thin; scrollbar-color: rgb(126 166 255 / 0.3) transparent; mask-image: linear-gradient(180deg, transparent 0, #000 10px, #000 calc(100% - 14px), transparent); }

/* Keyframes & list transitions */
@keyframes item-in { from { opacity: 0; transform: translateX(-8px); } to { opacity: 1; transform: none; } }
@keyframes bar-in { from { opacity: 0; transform: scaleY(0.2); } to { opacity: 1; transform: scaleY(1); } }
.sec-enter-active, .sec-leave-active { transition: opacity 0.25s var(--ease), transform 0.25s var(--ease); }
.sec-enter-from, .sec-leave-to { opacity: 0; transform: translateY(-4px); }
.sec-move { transition: transform 0.3s var(--ease); }

@media (prefers-reduced-motion: reduce) {
  .sidenav, .sidenav * { animation: none !important; transition: none !important; }
}
</style>
