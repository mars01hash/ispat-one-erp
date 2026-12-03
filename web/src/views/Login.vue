<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { Weight, Recycle, Flame, Cylinder, FlaskConical, Truck, Eye, EyeOff, LogIn, ShieldCheck, Landmark, QrCode, CircleAlert, ChevronRight } from 'lucide';
import { api, ApiError } from '../api';
import { store, persist } from '../store';
import NavIcon from '../components/NavIcon.vue';
import type { IconNode } from '../navIcons';

const router = useRouter();
const route = useRoute();
const username = ref('');
const password = ref('');
const showPw = ref(false);
const caps = ref(false);
const busy = ref(false);
const error = ref('');
const users = ref<any[]>([]);
const demoPick = ref('');

onMounted(async () => (users.value = await api.get('/public/demo-users', { quiet: true }).catch(() => [])));

async function submit(u?: string, pw?: string) {
  if (u) { username.value = u; password.value = pw ?? 'demo123'; }
  error.value = '';
  if (!username.value.trim() || !password.value) { error.value = 'Enter your username and password.'; return; }
  busy.value = true;
  try {
    const r = await api.post('/auth/login', { username: username.value.trim(), password: password.value }, { quiet: true });
    store.token = r.token;
    store.user = r.user;
    store.registers = null;
    persist('ispat.token', r.token);
    router.push((route.query.next as string) || r.user.home || '/');
  } catch (e) {
    error.value = e instanceof ApiError && e.status === 401
      ? 'That username and password don’t match. Check them and try again.'
      : 'Can’t reach the server. Check your connection and try again.';
  } finally {
    busy.value = false;
  }
}
const onKey = (e: KeyboardEvent) => (caps.value = !!e.getModifierState?.('CapsLock'));

/** The scrap-to-rebar chain shown on the brand panel. */
const FLOW: { icon: IconNode; en: string; note: string }[] = [
  { icon: Weight as any, en: 'Gate & weighbridge', note: 'Weights from the indicator only' },
  { icon: Recycle as any, en: 'Scrap yard', note: 'Grading, deductions, MRR' },
  { icon: Flame as any, en: 'Melt shop & CCM', note: 'Heat log, chemistry, billets' },
  { icon: Cylinder as any, en: 'Rolling mill', note: 'QR-tagged bundles' },
  { icon: FlaskConical as any, en: 'Quality release', note: 'BDS ISO 6935-2, MTC' },
  { icon: Truck as any, en: 'DO & dispatch', note: 'Mushak 6.3, gate pass' },
];

/** Demo personas: six quick picks, the rest grouped by area. */
const QUICK = ['md', 'planthead', 'wb', 'dodesk', 'accounts', 'dealer1'];
const GROUPS: [string, string[]][] = [
  ['Leadership', ['admin', 'md', 'planthead', 'saleshead', 'cfo']],
  ['Plant floor', ['gate', 'wb', 'grader', 'grader2', 'melt', 'mill', 'qc', 'ppc', 'maint', 'energy', 'hse', 'flat', 'cutbend', 'shipyard', 'toll']],
  ['Commercial & sales', ['buyer', 'lcofficer', 'dodesk', 'dispatch', 'crm', 'depot', 'depot2', 'fleet']],
  ['Finance, people & control', ['accounts', 'vat', 'hr', 'auditor', 'emp']],
  ['Outside partners (portals)', ['dealer1', 'dealer2', 'vendor1', 'driver1']],
];
const byName = computed(() => Object.fromEntries(users.value.map((u) => [u.username, u])));
const quick = computed(() => QUICK.map((q) => byName.value[q]).filter(Boolean));
const grouped = computed(() => {
  const placed = new Set(GROUPS.flatMap(([, n]) => n));
  const g = GROUPS.map(([label, names]) => ({ label, users: names.map((n) => byName.value[n]).filter(Boolean) })).filter((x) => x.users.length);
  const rest = users.value.filter((u) => !placed.has(u.username));
  if (rest.length) g.push({ label: 'Other', users: rest });
  return g;
});
</script>

<template>
  <div class="login grid min-h-screen lg:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)]">
    <!-- Brand panel -->
    <aside class="brand-panel relative hidden overflow-hidden text-white lg:flex lg:flex-col">
      <div class="grid-lines pointer-events-none absolute inset-0" />
      <div class="relative flex items-center gap-3">
        <span class="logo-tile grid place-items-center rounded-2xl"><span class="logo-mark" role="img" aria-label="TechBeez" /></span>
        <span class="wordmark">Tech<span>Beez</span></span>
      </div>

      <div class="relative mt-14 max-w-lg">
        <p class="product">IspatOne ERP</p>
        <h1 class="headline mt-4">Scrap to rebar.<br />Port to project.<br /><span>One platform.</span></h1>
        <p class="mt-5 max-w-md text-[15px] leading-relaxed text-[#b9c7e6]">The end-to-end ERP for Bangladeshi steel mills: weighbridge to Mushak, heat to bundle, dealer to ledger.</p>
      </div>

      <ol class="flow relative mt-10 max-w-md">
        <li v-for="(s, i) in FLOW" :key="s.en" class="flow-step" :style="{ '--d': i }">
          <span class="flow-icon grid place-items-center rounded-xl"><NavIcon :node="s.icon" class="h-[18px] w-[18px]" :stroke="1.9" /></span>
          <span class="min-w-0">
            <span class="block text-[14px] font-semibold text-white">{{ s.en }}</span>
            <span class="block truncate text-[12.5px] text-[#9fb3d9]">{{ s.note }}</span>
          </span>
        </li>
      </ol>

      <div class="relative mt-auto flex flex-wrap gap-x-6 gap-y-2 pt-10 text-[12.5px] text-[#9fb3d9]">
        <span class="flex items-center gap-1.5"><NavIcon :node="ShieldCheck as any" class="h-4 w-4" /> Audit-logged &amp; role-based</span>
        <span class="flex items-center gap-1.5"><NavIcon :node="Landmark as any" class="h-4 w-4" /> Mushak VAT &amp; LC ready</span>
        <span class="flex items-center gap-1.5"><NavIcon :node="QrCode as any" class="h-4 w-4" /> Bundle-level traceability</span>
      </div>
    </aside>

    <!-- Sign-in panel -->
    <main class="form-panel flex flex-col">
      <div class="flex items-center justify-between gap-3 px-6 pt-6 sm:px-10">
        <div class="flex items-center gap-2.5 lg:invisible">
          <span class="logo-tile sm grid place-items-center rounded-xl"><span class="logo-mark sm" role="img" aria-label="TechBeez" /></span>
          <span class="wordmark dark">Tech<span>Beez</span></span>
        </div>
      </div>

      <div class="flex flex-1 items-center justify-center px-6 py-10 sm:px-10">
        <div class="w-full max-w-[420px]">
          <div class="card">
            <h2 class="text-[26px] font-bold tracking-tight text-[#0f1e36]">Sign in to IspatOne</h2>
            <p class="mt-1.5 text-[14px] text-slate-500">Use the account your administrator gave you.</p>

            <form class="mt-7 grid gap-4" novalidate @submit.prevent="submit()">
              <div>
                <label class="field-label" for="u">Username</label>
                <input id="u" v-model="username" class="field" autocomplete="username" autocapitalize="none" spellcheck="false" placeholder="e.g. accounts" @input="error = ''" />
              </div>
              <div>
                <label class="field-label" for="p">Password</label>
                <div class="relative">
                  <input id="p" v-model="password" :type="showPw ? 'text' : 'password'" class="field pr-11" autocomplete="current-password" @keyup="onKey" @keydown="onKey" @input="error = ''" />
                  <button type="button" class="eye" :aria-label="showPw ? 'Hide password' : 'Show password'" @click="showPw = !showPw">
                    <NavIcon :node="(showPw ? EyeOff : Eye) as any" class="h-[18px] w-[18px]" />
                  </button>
                </div>
                <p v-if="caps" class="mt-1.5 text-[12px] font-medium text-amber-600">Caps Lock is on.</p>
                <p v-else class="mt-1.5 text-[12px] text-slate-400">Forgot your password? Ask your system administrator.</p>
              </div>

              <div v-if="error" class="alert" role="alert"><NavIcon :node="CircleAlert as any" class="mt-px h-4 w-4 shrink-0" />{{ error }}</div>

              <button type="submit" class="submit" :disabled="busy">
                <span v-if="busy" class="spinner" aria-hidden="true" />
                <NavIcon v-else :node="LogIn as any" class="h-[18px] w-[18px]" />
                {{ busy ? 'Signing in…' : 'Sign in' }}
              </button>
            </form>
          </div>

          <!-- Demo access -->
          <section v-if="users.length" class="demo mt-5" aria-labelledby="demo-h">
            <div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <h3 id="demo-h" class="text-[13px] font-semibold text-[#0f1e36]">Demo access</h3>
              <span class="text-[12px] text-slate-500">Fictional company · password <code class="pw">demo123</code></span>
            </div>
            <div class="mt-3 grid grid-cols-2 gap-2">
              <button v-for="u in quick" :key="u.username" type="button" class="persona" :disabled="busy" @click="submit(u.username)">
                <span class="block truncate text-[13px] font-semibold text-[#0f1e36]">{{ u.roleLabel }}</span>
                <span class="block truncate text-[11.5px] text-slate-500">{{ u.username }}</span>
              </button>
            </div>
            <div class="mt-3 flex gap-2">
              <select id="demo-pick" v-model="demoPick" class="field h-10 flex-1 py-0 text-[13px]" aria-label="Choose another demo account">
                <option value="" disabled>{{ `All ${users.length} demo accounts…` }}</option>
                <optgroup v-for="g in grouped" :key="g.label" :label="g.label">
                  <option v-for="u in g.users" :key="u.username" :value="u.username">{{ u.roleLabel }} ({{ u.username }})</option>
                </optgroup>
              </select>
              <button type="button" class="go" :disabled="!demoPick || busy" @click="submit(demoPick)">Open <NavIcon :node="ChevronRight as any" class="h-4 w-4" /></button>
            </div>
          </section>

          <RouterLink to="/verify" class="verify mt-5">
            <NavIcon :node="QrCode as any" class="h-4 w-4" /> Verify a rebar bundle without signing in <NavIcon :node="ChevronRight as any" class="h-4 w-4" />
          </RouterLink>
        </div>
      </div>

      <footer class="flex items-center gap-2 border-t border-[#e6ebf5] px-6 py-4 text-[12.5px] text-slate-500 sm:px-10">
        <span class="logo-mark xs" role="img" aria-label="TechBeez" />
        <span>© {{ new Date().getFullYear() }} <b class="font-semibold text-slate-700">TechBeez Technology, USA.</b> All rights reserved.</span>
      </footer>
    </main>
  </div>
</template>

<style scoped>
.login { --navy: #0f1e36; --blue: #2f6bff; --indigo: #4f46e5; --grad: linear-gradient(135deg, #2f6bff, #4f46e5); background: #f4f6fb; }

/* Brand panel */
.brand-panel {
  padding: 48px clamp(40px, 5vw, 72px);
  background:
    radial-gradient(80% 55% at 100% 0%, rgb(79 70 229 / 0.38), transparent 65%),
    radial-gradient(70% 50% at 0% 100%, rgb(47 107 255 / 0.30), transparent 70%),
    linear-gradient(180deg, #0c1830, #0f1e36 55%, #12244a);
}
.grid-lines {
  background-image: linear-gradient(rgb(143 176 255 / 0.07) 1px, transparent 1px), linear-gradient(90deg, rgb(143 176 255 / 0.07) 1px, transparent 1px);
  background-size: 44px 44px;
  mask-image: radial-gradient(70% 70% at 60% 40%, #000, transparent);
}
.logo-tile { width: 52px; height: 52px; background: #fff; box-shadow: 0 10px 24px -8px rgb(47 107 255 / 0.7); }
.logo-tile.sm { width: 38px; height: 38px; box-shadow: 0 6px 14px -6px rgb(47 107 255 / 0.6), 0 0 0 1px #e6ebf5; }
.logo-mark { display: block; width: 43px; height: 40px; background: url('/brand/techbeez-logo.jpg') no-repeat; background-size: 200px auto; background-position: -19px -42px; }
.logo-mark.sm { width: 31px; height: 29px; background-size: 145px auto; background-position: -14px -30px; }
.logo-mark.xs { width: 20px; height: 19px; background-size: 98px auto; background-position: -9px -21px; mix-blend-mode: multiply; }
.wordmark { font-size: 24px; font-weight: 800; letter-spacing: -0.02em; line-height: 1; color: #fff; }
.wordmark.dark { font-size: 20px; color: var(--navy); }
.wordmark span { background: linear-gradient(135deg, #4d84ff, #6b63ff); -webkit-background-clip: text; background-clip: text; color: transparent; }
.product { font-size: 13px; font-weight: 700; letter-spacing: 0.14em; text-transform: uppercase; color: #8fb0ff; }
.headline { font-size: clamp(36px, 3.6vw, 52px); font-weight: 800; line-height: 1.08; letter-spacing: -0.025em; color: #fff; }
.headline span { background: linear-gradient(90deg, #7ea6ff, #a59bff); -webkit-background-clip: text; background-clip: text; color: transparent; }

/* Process flow */
.flow { list-style: none; padding: 0; display: grid; gap: 4px; }
.flow-step { position: relative; display: grid; grid-template-columns: 40px minmax(0, 1fr); gap: 14px; align-items: center; padding: 8px 0; animation: step-in 0.6s cubic-bezier(0.22, 1, 0.36, 1) both; animation-delay: calc(var(--d) * 70ms + 150ms); }
.flow-step:not(:last-child)::after { content: ''; position: absolute; left: 19.5px; top: 46px; bottom: -6px; width: 1px; background: linear-gradient(180deg, rgb(126 166 255 / 0.5), rgb(126 166 255 / 0.1)); }
.flow-icon { width: 40px; height: 40px; color: #cfe0ff; background: rgb(47 107 255 / 0.16); box-shadow: inset 0 0 0 1px rgb(126 166 255 / 0.3); }
.flow-step:nth-child(3) .flow-icon, .flow-step:nth-child(4) .flow-icon { color: #ffb27a; background: rgb(242 107 29 / 0.14); box-shadow: inset 0 0 0 1px rgb(242 107 29 / 0.35); }
@keyframes step-in { from { opacity: 0; transform: translateX(-10px); } to { opacity: 1; transform: none; } }

/* Form panel */
.form-panel { background: radial-gradient(60% 40% at 100% 0%, rgb(47 107 255 / 0.06), transparent 70%), #f4f6fb; }
.card { background: #fff; border-radius: 20px; padding: clamp(24px, 4vw, 36px); box-shadow: 0 1px 2px rgb(15 30 54 / 0.04), 0 20px 50px -24px rgb(15 30 54 / 0.25); border: 1px solid #e6ebf5; }
.field-label { display: block; margin-bottom: 6px; font-size: 13px; font-weight: 600; color: #33425e; }
.field { width: 100%; height: 46px; border-radius: 12px; border: 1px solid #d6deec; background: #fbfcfe; padding: 0 14px; font-size: 15px; color: var(--navy); outline: none; transition: border-color 0.2s, box-shadow 0.2s, background 0.2s; }
.field::placeholder { color: #a3aec2; }
.field:hover { border-color: #c3cde0; }
.field:focus { border-color: var(--blue); background: #fff; box-shadow: 0 0 0 4px rgb(47 107 255 / 0.14); }
.eye { position: absolute; right: 6px; top: 50%; transform: translateY(-50%); display: grid; place-items: center; width: 34px; height: 34px; border-radius: 8px; color: #7a89a3; transition: background 0.2s, color 0.2s; }
.eye:hover { background: #eef3ff; color: var(--blue); }
.alert { display: flex; gap: 8px; border-radius: 12px; padding: 10px 12px; font-size: 13.5px; color: #b42318; background: #fef3f2; border: 1px solid #fecdca; }
.submit { display: inline-flex; align-items: center; justify-content: center; gap: 8px; height: 48px; border-radius: 12px; font-size: 15px; font-weight: 600; color: #fff; background: var(--grad); box-shadow: 0 10px 24px -10px rgb(47 107 255 / 0.8), inset 0 1px 0 rgb(255 255 255 / 0.2); transition: transform 0.15s, box-shadow 0.2s, filter 0.2s; }
.submit:hover:not(:disabled) { filter: brightness(1.06); box-shadow: 0 14px 28px -10px rgb(47 107 255 / 0.9); }
.submit:active:not(:disabled) { transform: translateY(1px); }
.submit:disabled { opacity: 0.7; cursor: progress; }
.spinner { width: 16px; height: 16px; border-radius: 50%; border: 2px solid rgb(255 255 255 / 0.4); border-top-color: #fff; animation: spin 0.7s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }

/* Demo access */
.demo { border-radius: 16px; padding: 16px; background: #fff; border: 1px dashed #cdd7ea; }
.pw { font-family: 'JetBrains Mono', ui-monospace, Consolas, monospace; font-size: 11.5px; padding: 2px 6px; border-radius: 6px; background: #eef2ff; color: var(--indigo); }
.persona { text-align: left; border-radius: 12px; padding: 9px 11px; background: #f6f8fd; border: 1px solid #e3e9f4; transition: border-color 0.2s, background 0.2s, transform 0.15s; min-width: 0; }
.persona:hover:not(:disabled) { border-color: var(--blue); background: #eef3ff; transform: translateY(-1px); }
.go { display: inline-flex; align-items: center; gap: 4px; height: 40px; padding: 0 14px; border-radius: 12px; font-size: 13px; font-weight: 600; color: var(--blue); background: #eef3ff; border: 1px solid #d6e2ff; transition: background 0.2s; }
.go:hover:not(:disabled) { background: #e2ebff; }
.go:disabled { opacity: 0.5; cursor: not-allowed; }
.verify { display: inline-flex; align-items: center; gap: 6px; font-size: 13.5px; font-weight: 500; color: var(--blue); }
.verify:hover { text-decoration: underline; }
:focus-visible { outline: 3px solid rgb(47 107 255 / 0.5); outline-offset: 2px; }

@media (prefers-reduced-motion: reduce) { .flow-step, .spinner { animation: none; } }
</style>
