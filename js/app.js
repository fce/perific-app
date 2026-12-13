import { auth, Perific } from './api.js';
import { esc, icon, toast } from './ui.js';
import { HomeView, PricesView, SettingsView, SettingsSub } from './views.js';
import { ChargeView, loadReporter } from './charge.js';

/* ================= Global state ================= */
export const prefs = {
  get area() { return localStorage.getItem('perific.area') || 'SE3'; },
  set area(v) { localStorage.setItem('perific.area', v); },
  get currency() { return localStorage.getItem('perific.currency') || 'SEK'; },
  set currency(v) { localStorage.setItem('perific.currency', v); },
  get vat() { return localStorage.getItem('perific.vat') === '1'; },
  set vat(v) { localStorage.setItem('perific.vat', v ? '1' : '0'); },
  get theme() { return localStorage.getItem('perific.theme') || 'auto'; },
  set theme(v) { localStorage.setItem('perific.theme', v); applyTheme(); },
};
function applyTheme() {
  const t = prefs.theme;
  if (t === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = t;
}
applyTheme();

export const state = {
  overview: null, items: [], meter: null, charger: null, reporterItem: null,
  packets: null, chargerState: null, chargerConfig: null, reporter: null,
  prices: {}, hours: {}, updated: null,
};

// Energi: Perifics mätare rapporterar laddning per fas i mA·s (qmin/qmax) och ström i A (iavg).
export const VOLT = 230;
export const masToKWh = (mas) => (mas / 1000 / 3600) * VOLT / 1000;
export const sumQ = (d) => (d?.qmax || []).slice(0, 3).reduce((s, v, i) => s + (v - d.qmin[i]), 0);

export function meterNow() {
  const id = state.meter?.ItemId;
  const p = state.packets?.find((x) => x.ItemId === id)?.LatestPackets;
  const rt = p?.PhaseRealTime;
  if (!rt) return null;
  const amps = rt.data.iavg.slice(0, 3);
  const kw = amps.reduce((s, a) => s + a, 0) * VOLT / 1000;
  let today = null, yesterday = null;
  if (p.PhaseDay) {
    yesterday = masToKWh(sumQ(p.PhaseDay.data));
    today = masToKWh(rt.data.qmax.slice(0, 3).reduce((s, v, i) => s + (v - p.PhaseDay.data.qmax[i]), 0));
  }
  return { amps, kw, today, yesterday, ts: rt.ts, fuse: fuseLevel() };
}
export function fuseLevel() {
  return Number(state.reporter?.SimpleSettings?.MainsFuseLevel)
    || Number(state.meter?.UserSettings?.phase?.nodelist?.[0]?.fuselevel) || 16;
}

const ymd = (d) => d.toLocaleDateString('sv-SE'); // YYYY-MM-DD
export function dayOffset(n) { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + n); return d; }
function isoLocal(d) {
  const off = -d.getTimezoneOffset(), s = off >= 0 ? '+' : '-', a = Math.abs(off);
  return `${ymd(d)}T00:00:00${s}${String(Math.floor(a / 60)).padStart(2, '0')}:${String(a % 60).padStart(2, '0')}`;
}

export async function loadPrices(force = false) {
  const key = `${prefs.area}-${prefs.currency}-${ymd(new Date())}`;
  if (!force && state.prices.key === key && (state.prices.tomorrow || new Date().getHours() < 13)) return state.prices;
  const res = await Perific.spotPrices(prefs.area, prefs.currency, ymd(dayOffset(-1)), ymd(dayOffset(2)));
  const out = { key };
  for (const r of res || []) {
    const j = JSON.parse(r.JsonPrices);
    const day = r.Date.slice(0, 10);
    const tag = day === ymd(dayOffset(-1)) ? 'yesterday' : day === ymd(dayOffset(0)) ? 'today' : day === ymd(dayOffset(1)) ? 'tomorrow' : null;
    if (tag) out[tag] = { prices: j.prices.map((p) => p / 1000), avg: j.average / 1000 };
  }
  state.prices = out;
  return out;
}

export async function loadHours() {
  if (!state.meter) return state.hours;
  const tz = state.meter.TimeZone || 'Europe/Stockholm';
  const res = await Perific.phaseHours(state.meter.ItemId, isoLocal(dayOffset(-1)), isoLocal(dayOffset(1)), tz);
  const out = {};
  for (const day of res || []) {
    const tag = day.dt.slice(0, 10) === ymd(dayOffset(0)) ? 'today' : 'yesterday';
    const arr = new Array(24).fill(null);
    for (const h of day.data) arr[Number(h.ts.slice(11, 13))] = masToKWh(sumQ(h.data));
    out[tag] = arr;
  }
  state.hours = out;
  return out;
}

export async function loadCore() {
  const ov = await Perific.overview();
  state.overview = ov;
  state.items = ov?.Items || [];
  state.meter = state.items.find((i) => i.ItemType === 'Phase') || null;
  state.charger = state.items.find((i) => i.ItemSubType === 'EaseeHomeCharger') || null;
  state.reporterItem = state.items.find((i) => i.ItemSubType === 'EaseeHomeReporter') || null;
  await Promise.allSettled([refreshLive(), loadReporter()]);
}

export const chargerId = () => state.charger?.UserSettings?.easee?.chargers?.[0]?.chargerid || state.reporter?.ChargerId || null;

export async function refreshLive() {
  const jobs = [Perific.latestPackets().then((p) => (state.packets = p || []))];
  const cid = chargerId();
  if (cid) jobs.push(Perific.chargerState(cid).then((s) => (state.chargerState = s?.ChargerState || null)));
  await Promise.allSettled(jobs);
  state.updated = new Date();
}

/* ================= Router ================= */
const root = document.getElementById('root');
const tabs = [
  { href: '#/', label: 'Hem', icon: 'home', match: (r) => r === '' },
  { href: '#/laddning', label: 'Laddning', icon: 'bolt', match: (r) => r.startsWith('laddning') },
  { href: '#/priser', label: 'Elpriser', icon: 'chart', match: (r) => r.startsWith('priser') },
  { href: '#/installningar', label: 'Inställningar', icon: 'gear', match: (r) => r.startsWith('installningar') },
];

let current = null;
let pollTimer = null;

function route() { return location.hash.replace(/^#\/?/, ''); }

export async function render() {
  if (!auth.loggedIn) return renderLogin();
  const r = route();
  const [base, ...rest] = r.split('/');
  const View = { '': HomeView, laddning: ChargeView, priser: PricesView, installningar: rest.length ? SettingsSub : SettingsView }[base] || HomeView;
  if (!root.querySelector('.tabbar')) {
    root.innerHTML = `<main class="app" id="main"></main>
      <div class="tabbar"><nav aria-label="Huvudmeny">${tabs.map((t) => `<a href="${t.href}" data-tab>${icon(t.icon)}<span>${t.label}</span></a>`).join('')}</nav></div>`;
  }
  root.querySelectorAll('[data-tab]').forEach((a, i) => (tabs[i].match(r) ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
  const main = root.querySelector('#main');
  current?.destroy?.();
  current = View;
  try {
    await View.render(main, rest);
  } catch (e) {
    if (e.auth) return renderLogin();
    main.innerHTML = `<div class="page-head"><h1>Hoppsan</h1></div><div class="notice bad">${esc(e.message || 'Kunde inte ladda')}</div>`;
  }
}

/* Uppdatera livedata var 10:e sekund medan appen syns */
function startPolling() {
  clearInterval(pollTimer);
  pollTimer = setInterval(async () => {
    if (document.hidden || !auth.loggedIn || !state.overview) return;
    try { await refreshLive(); current?.live?.(); } catch (e) { if (e.auth) renderLogin(); }
  }, 10_000);
}
document.addEventListener('visibilitychange', async () => {
  if (!document.hidden && auth.loggedIn && state.overview) { try { await refreshLive(); current?.live?.(); } catch {} }
});

/* ================= Login ================= */
function renderLogin() {
  current?.destroy?.(); current = null;
  root.innerHTML = `
  <main class="login">
    <div class="box">
      <div class="brand"><div class="brand-mark">${icon('bolt')}</div><div><h1>Perific</h1><div class="muted small">Energi och laddning</div></div></div>
      <form class="card stack" id="login">
        <div class="field"><label for="u">E-post</label><input class="input" id="u" name="u" type="email" autocomplete="username" inputmode="email" required></div>
        <div class="field"><label for="p">Lösenord</label><input class="input" id="p" name="p" type="password" autocomplete="current-password" required></div>
        <label class="check"><input type="checkbox" name="remember" checked> Kom ihåg mig och logga in automatiskt</label>
        <div id="err" class="notice bad" hidden></div>
        <button class="btn primary block" type="submit">Logga in</button>
        <a class="small muted" style="text-align:center" href="https://appnext.perific.com/auth/forgot-password" target="_blank" rel="noopener">Glömt lösenordet?</a>
      </form>
      <p class="small muted" style="text-align:center;margin-top:18px">Använd samma konto som i Perific-appen.</p>
    </div>
  </main>`;
  const f = root.querySelector('#login');
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = f.querySelector('button');
    const err = f.querySelector('#err');
    err.hidden = true; btn.disabled = true; btn.innerHTML = '<span class="spin"></span>';
    try {
      await auth.login(f.u.value, f.p.value, f.remember.checked);
      root.innerHTML = '';
      await boot();
    } catch (ex) {
      err.textContent = ex.status === 401 || ex.status === 400 ? 'Fel e-post eller lösenord.' : (ex.message || 'Kunde inte logga in');
      err.hidden = false;
      btn.disabled = false; btn.textContent = 'Logga in';
    }
  });
}

/* ================= Start ================= */
async function boot() {
  if (!auth.loggedIn) {
    if (auth.hasSavedLogin) {
      root.innerHTML = `<main class="login"><div class="empty"><span class="spin"></span><p style="margin-top:10px">Loggar in…</p></div></main>`;
      if (!(await auth.autoLogin())) return renderLogin();
    } else return renderLogin();
  }
  root.innerHTML = `<main class="app"><div class="page-head"><h1>Perific</h1></div><div class="card"><div class="empty"><span class="spin"></span></div></div></main>`;
  try {
    await loadCore();
  } catch (e) {
    if (e.auth) return renderLogin();
    toast(e.message || 'Kunde inte hämta data', true);
  }
  root.innerHTML = '';
  await render();
  startPolling();
}

window.addEventListener('hashchange', () => { render(); window.scrollTo(0, 0); });
auth.onChange((s) => { if (!s) { state.overview = null; renderLogin(); } });

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
boot();
