import { Perific, auth } from './api.js';
import { esc, icon, nf, ago, toast, sheet, confirmSheet, busy, toggle, formData } from './ui.js';
import { state, chargerId, refreshLive, loadPrices } from './app.js';
import { fillTimezones, hasCap } from './views.js';

const pad = (n) => String(n).padStart(2, '0');

/* ================= Laddboxens status ================= */
// Samma logik som originalappen: chargerOpMode + reasonForNoCurrent/ledMode.
export function chargerState() {
  const s = state.chargerState;
  if (!s) return 0;
  let st = s.chargerOpMode;
  if (s.reasonForNoCurrent === 55 || s.ledMode === 25) st = 7;
  else if (s.reasonForNoCurrent === 54) st = 8;
  if (st === 2 && s.reasonForNoCurrent === 52) st = 9;
  if (s.isOnline === false) st = 10;
  return st;
}
export function chargerStatus() {
  const s = state.chargerState;
  if (!s) return { st: -1, title: 'Hämtar status…', text: '' };
  const st = chargerState();
  const T = {
    0: ['Ingen åtkomst', 'Kunde inte läsa laddboxen.'],
    1: ['Ingen bil ansluten', 'Anslut bilen för att ladda.'],
    2: ['Bil ansluten', waitText()],
    3: ['Laddar', `${nf(s.totalPower, 1)} kW · ${nf(s.sessionEnergy, 1)} kWh hittills`],
    4: ['Klar', `Laddningen är klar · ${nf(s.sessionEnergy, 1)} kWh`],
    5: ['Fel på laddboxen', `Felkod ${s.errorCode || s.fatalErrorCode || '?'}`],
    6: ['Redo att ladda', waitText()],
    7: ['Väntar på RFID', 'Blippa en godkänd bricka eller tryck Ladda nu.'],
    8: ['Väntar på Easee-schema', 'Laddningen startar enligt laddboxens lokala schema.'],
    9: ['Pausad', 'Laddningen är pausad.'],
    10: ['Offline', 'Laddboxen har ingen kontakt med Easee.'],
  }[st] || ['Okänd status', `Läge ${st}`];
  return { st, title: T[0], text: T[1] };
}
function waitText() {
  if (isOpti()) return mode() === 'Price' ? 'optiCharge väntar på de billigaste timmarna.' : 'Väntar på ditt laddschema.';
  return 'Väntar på att bilen ska börja ladda.';
}

// Bil ansluten: bil ansluten, laddar, klar, redo, väntar på RFID/schema, pausad
const CAR_STATES = [2, 3, 4, 6, 7, 8, 9];

export function chargerSummary(compact = false) {
  const { st, title, text } = chargerStatus();
  return `
    <div class="charger-status">
      ${CAR_STATES.includes(st)
        ? `<div class="charger-icon car ${st === 3 ? 'charging' : ''}"><img src="icons/car.png" alt="Bil ansluten" width="52" height="52"></div>`
        : `<div class="charger-icon">${icon('charger')}</div>`}
      <div class="grow"><div class="small muted">${esc(state.charger?.Name || 'Laddbox')}</div>
        <div class="status-title">${esc(title)}</div>
        <div class="small muted">${esc(text)}</div></div>
      ${compact ? `<span class="chev muted">${icon('chev')}</span>` : ''}
    </div>
    ${compact && state.reporter ? `<div class="row" style="gap:6px;margin-top:12px;flex-wrap:wrap">
      <span class="pill ${isOpti() ? 'ok' : ''}">optiCharge ${isOpti() ? (mode() === 'Price' ? 'pris' : 'schema') : 'av'}</span>
      ${solar()?.Enabled ? '<span class="pill ok">Solel</span>' : ''}
      ${tariff()?.Enabled ? `<span class="pill ok">Virtuell säkring ${tariff().VirtualFuse} A</span>` : ''}
      <span class="pill">Lastbalansering</span></div>` : ''}`;
}

/* ================= Laddstyrning (rapportör) ================= */
export async function loadReporter() {
  const id = state.reporterItem?.ItemId;
  if (!id) { state.reporter = null; return null; }
  state.reporter = await Perific.reporter(id);
  return state.reporter;
}
const us = () => state.reporter?.UserSettings || {};
export const mode = () => (us().Mode && us().Mode !== 'None' ? us().Mode : 'Open');
const prevMode = () => us().PreviousMode || 'None';
const isOpti = () => mode() === 'Price' || mode() === 'Manual';
const solar = () => us().SolarSettings;
const tariff = () => us().PowerTariff;
const hasSolarMeter = () => !!state.reporter?.SimpleSettings?.SolarSettings?.ItemId;
const mainFuse = () => Number(state.reporter?.SimpleSettings?.MainsFuseLevel || state.reporter?.ComplexSettings?.MainsFuseLevel || 16);

export function controlSummary() {
  const on = [];
  if (mode() === 'Price') on.push('optiCharge');
  if (mode() === 'Manual') on.push('Schema');
  if (solar()?.Enabled && isOpti()) on.push('Solel');
  if (tariff()?.Enabled) on.push('Virt. säkring');
  return on.length ? on.join(', ') : 'Av';
}

// Sparar delar av UserSettings (servern slår ihop). Mode/PreviousMode skickas alltid med.
async function saveUserSettings(partial) {
  const r = state.reporter;
  await Perific.saveEaseeReporter({ ReporterId: r.ReporterId, UserId: auth.user?.id ?? r.UserId,
    UserSettings: { Mode: mode(), PreviousMode: prevMode(), ...partial } });
  await loadReporter();
}

/* ---------- Hex-schema: 288 femminuterspass, bit 0 = laddning tillåten ---------- */
const toSlot = (hhmm) => { const [h, m] = hhmm.split(':').map(Number); return Math.round((h * 60 + m) / 5); };
const fromSlot = (n) => `${pad(Math.floor((n * 5) / 60) % 24)}:${pad((n * 5) % 60)}`;
function encodeHex(intervals) {
  const bits = new Array(288).fill(1);
  for (const { from, to } of intervals) {
    let a = toSlot(from), b = toSlot(to);
    if (b === 0) b = 288;
    if (b <= a) { for (let i = a; i < 288; i++) bits[i] = 0; for (let i = 0; i < b; i++) bits[i] = 0; }
    else for (let i = a; i < b; i++) bits[i] = 0;
  }
  let hex = '';
  for (let i = 0; i < 288; i += 4) hex += ((bits[i] << 3) | (bits[i + 1] << 2) | (bits[i + 2] << 1) | bits[i + 3]).toString(16).toUpperCase();
  return hex;
}
function decodeHex(hex) {
  if (!hex || hex.length < 72) return [];
  const bits = [];
  for (const c of hex) { const v = parseInt(c, 16); bits.push((v >> 3) & 1, (v >> 2) & 1, (v >> 1) & 1, v & 1); }
  const out = []; let start = null;
  for (let i = 0; i <= 288; i++) {
    const on = i < 288 && bits[i] === 0;
    if (on && start === null) start = i;
    if (!on && start !== null) { out.push({ from: fromSlot(start), to: fromSlot(i % 288) }); start = null; }
  }
  // slå ihop pass som går över midnatt
  if (out.length > 1 && out[0].from === '00:00' && out[out.length - 1].to === '00:00') {
    const last = out.pop(); out[0] = { from: last.from, to: out[0].to };
  }
  return out;
}
const hoursText = (hex) => {
  const iv = decodeHex(hex);
  if (!iv.length) return 'ingen laddning';
  if (iv.length === 1 && iv[0].from === '00:00' && iv[0].to === '00:00') return 'hela dygnet';
  return iv.map((x) => `${x.from}–${x.to}`).join(', ');
};

/* ================= LADDNING-fliken ================= */
export const ChargeView = {
  async render(main) {
    this.main = main;
    if (!chargerId()) {
      main.innerHTML = `<header class="page-head"><h1>Laddning</h1></header><div class="card empty">Ingen Easee-laddbox är kopplad till kontot.<br><br>
        <a class="btn" href="https://appnext.perific.com/app/settings/integrations" target="_blank" rel="noopener">Lägg till laddbox</a></div>`;
      return;
    }
    main.innerHTML = `
      <header class="page-head"><div><h1>Laddning</h1><div class="sub">${esc(state.charger?.Name || 'Laddbox')}</div></div></header>
      <div class="stack">
        <section class="card" id="status"></section>
        <div class="section-title">Smart laddning</div>
        <section class="card flush list" id="modes"><div class="empty"><span class="spin"></span></div></section>
        <section class="card" id="plan" hidden></section>
        <p class="small muted" style="padding:0 6px;line-height:1.5"><b>Lastbalansering</b> är alltid på: laddboxen sänker strömmen automatiskt så att huvudsäkringen (${mainFuse()} A) aldrig löser ut.</p>
      </div>`;
    this.live();
    try { await loadReporter(); } catch {}
    this.drawModes();
  },
  live() {
    const el = this.main?.querySelector('#status');
    if (!el) return;
    const s = state.chargerState || {};
    const { st } = chargerStatus();
    const allowed = [s.dynamicCircuitCurrentP1, s.dynamicCircuitCurrentP2, s.dynamicCircuitCurrentP3].filter((x) => x != null);
    const used = [s.circuitTotalPhaseConductorCurrentL1, s.circuitTotalPhaseConductorCurrentL2, s.circuitTotalPhaseConductorCurrentL3];
    const locked = s.lockCablePermanently;
    el.innerHTML = `
      ${chargerSummary(false)}
      <div class="stats">
        <div class="stat"><div class="k">Effekt</div><div class="v">${nf(st === 3 ? s.totalPower : 0, 1)}<small>kW</small></div></div>
        <div class="stat"><div class="k">${st === 3 ? 'Denna laddning' : 'Senaste laddning'}</div><div class="v">${nf(s.sessionEnergy, 1)}<small>kWh</small></div></div>
        <div class="stat"><div class="k">Tillåten ström</div><div class="v">${allowed.length ? nf(Math.min(...allowed), 0) : '–'}<small>A</small></div></div>
      </div>
      ${st === 3 ? `<div class="phases">${used.map((a, i) => {
        const max = allowed[i] || 32, pct = Math.min(100, ((a || 0) / max) * 100);
        return `<div class="phase"><span class="muted">L${i + 1}</span><div class="bar"><i style="width:${pct}%"></i></div><span class="val">${nf(a, 1)} A</span></div>`;
      }).join('')}</div>` : ''}
      <div class="actions">
        ${st === 3 ? `<button class="btn" data-act="pause">${icon('pause')} Pausa</button>
                      <button class="btn danger" data-act="stop">${icon('stop')} Stoppa</button>` : ''}
        ${st === 9 ? `<button class="btn primary" data-act="resume">${icon('play')} Fortsätt</button>` : ''}
        ${[2, 6, 7, 8].includes(st) ? `<button class="btn primary" data-act="start">${icon('play')} Ladda nu</button>` : ''}
        <button class="btn" data-act="lock">${icon(locked ? 'unlock' : 'lock')} ${locked ? 'Lås upp kabel' : 'Lås kabel'}</button>
      </div>
      ${[2, 6].includes(st) && isOpti() ? '<p class="small muted" style="margin-top:10px">"Ladda nu" startar laddningen direkt, utan att vänta på optiCharge.</p>' : ''}
      <div class="small muted" style="margin-top:10px">Uppdaterad ${s.latestPulse ? ago(s.latestPulse) : '–'}</div>`;
    el.querySelectorAll('[data-act]').forEach((b) => b.addEventListener('click', () => this.act(b)));
  },
  async act(btn) {
    const cid = chargerId();
    const a = btn.dataset.act;
    const s = state.chargerState || {};
    if (a === 'stop' && !(await confirmSheet('Stoppa laddningen?', 'Laddningen avslutas. Vill du bara göra ett uppehåll, välj Pausa i stället.', 'Stoppa'))) return;
    if (a === 'lock' && s.lockCablePermanently && !(await confirmSheet('Lås upp kabeln?', 'Kabeln kan då tas bort från laddboxen när bilen inte laddar.', 'Lås upp', false))) return;
    await busy(btn, async () => {
      if (a === 'start') { await Perific.startCharging(cid, auth.user?.id); toast('Laddningen startas – det kan ta en minut'); }
      if (a === 'stop') { await Perific.stopCharging(cid); toast('Laddningen stoppas'); }
      if (a === 'pause') { await Perific.pauseCharging(cid); toast('Laddningen pausas'); }
      if (a === 'resume') { await Perific.resumeCharging(cid); toast('Laddningen fortsätter'); }
      if (a === 'lock') { await Perific.setCableLock(cid, !s.lockCablePermanently); toast(s.lockCablePermanently ? 'Kabeln låses upp' : 'Kabeln låses'); }
      setTimeout(async () => { await refreshLive(); this.live(); }, 4000);
    });
  },
  async drawModes() {
    const el = this.main?.querySelector('#modes');
    if (!el) return;
    if (!state.reporter) { el.innerHTML = `<div class="empty">Ingen laddstyrning är kopplad till laddboxen.</div>`; return; }
    const pt = tariff() || {}, so = solar() || {};
    let optiDesc = 'Av – laddar direkt när bilen ansluts';
    let ps = null;
    if (mode() === 'Price') {
      try { ps = await Perific.priceSchemaSettings(state.reporter.ReporterId); } catch {}
      const iv = ps?.ChargingIntervals?.[0];
      optiDesc = `${ps?.WantedHours ?? '?'} billigaste timmar${iv ? `, klart kl. ${iv.EndCharging === '23:59' ? '00:00' : iv.EndCharging}` : ''}`;
    } else if (mode() === 'Manual') optiDesc = 'Laddar enligt ditt schema';
    const vfCap = hasCap('VirtualFuse');
    el.innerHTML = `
      ${modeRow('opti', 'coin', 'green', 'optiCharge', optiDesc, isOpti())}
      ${hasSolarMeter() ? modeRow('solar', 'sun', 'orange', 'Ladda med solel', so.Enabled ? solarLabel(-so.SolarStartLevel) : 'Använd överskott från solceller', !!so.Enabled) : ''}
      ${modeRow('fuse', 'shield', 'blue', 'Virtuell huvudsäkring', pt.Enabled ? `${pt.VirtualFuse} A ${pt.Start}–${pt.End === '23:59' ? '00:00' : pt.End}, ${daysLabel(pt.EnabledDays)}` : 'Sänk maxeffekten vissa tider', !!pt.Enabled, vfCap ? '' : 'Premium')}
      <a class="item" href="#/installningar/styrning"><span class="ic">${icon('fuse')}</span><span class="grow"><div class="t">Säkringar</div><div class="d">Huvudsäkring ${mainFuse()} A · laddbox ${esc(state.reporter.SimpleSettings?.ChargerFuseLevel ?? state.reporter.ComplexSettings?.ChargerFuseLevel ?? '–')} A</div></span><span class="chev">${icon('chev')}</span></a>`;
    el.querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', () => EDITORS[b.dataset.edit](() => this.drawModes())));
    el.querySelectorAll('input[data-mode]').forEach((inp) => inp.addEventListener('change', () => this.toggleMode(inp)));
    this.drawPlan();
  },
  async drawPlan() {
    const el = this.main?.querySelector('#plan');
    if (!el) return;
    if (mode() !== 'Price' && mode() !== 'Manual') { el.hidden = true; return; }
    const id = state.reporter.ReporterId;
    let rows = [];
    try {
      if (mode() === 'Price') {
        const list = (await Perific.priceSchemas(id)) || [];
        const day = (off) => { const d = new Date(); d.setDate(d.getDate() + off); return d.getDate(); };
        for (const [off, label] of [[0, 'Idag'], [1, 'Imorgon']]) {
          const e = list.find((x) => new Date(x.Timestamp).getDate() === day(off));
          if (e) rows.push([label, hoursText(e.ActualHexSchema)]);
        }
      } else {
        const r = await Perific.manualSchemas(id);
        const hex = r?.Channel0?.[0];
        if (hex) rows.push(['Varje dag', hoursText(hex)]);
      }
    } catch {}
    el.hidden = !rows.length;
    el.innerHTML = `<h2>Planerad laddning</h2><div style="margin-top:6px">${rows.map(([k, v]) => `<div class="kv"><span>${k}</span><span>${esc(v)}</span></div>`).join('')}</div>`;
  },
  async toggleMode(inp) {
    const which = inp.dataset.mode, on = inp.checked;
    inp.disabled = true;
    try {
      const res = await TOGGLES[which](on);
      if (res !== 'editor') toast(on ? 'Aktiverat' : 'Avstängt');
    } catch (e) {
      if (e.message !== 'cancel') toast(e.message, true);
    } finally {
      this.drawModes();
    }
  },
};

const solarLabel = (n) => ({ 2: 'Stöd från solel (~1,4 kW överskott)', 4: 'Solel och nät (~2,8 kW)', 6: 'Nästan bara solel (~4,1 kW)', 8: 'Bara solel (~5,5 kW)' }[n] || `${n} A överskott`);
const daysLabel = (d = []) => (d.length === 7 ? 'alla dagar' : d.length === 2 ? 'helger' : d.length === 5 ? 'vardagar' : `${d.length} dagar`);

const modeRow = (key, ic, color, title, desc, on, badge = '') => `
  <div class="item" style="cursor:default">
    <span class="ic ${color}">${icon(ic)}</span>
    <button type="button" data-edit="${key}" style="all:unset;cursor:pointer;flex:1;min-width:0">
      <div class="t">${title} ${badge ? `<span class="pill warn" style="font-size:11px;padding:2px 8px;margin-left:4px">${badge}</span>` : ''}</div>
      <div class="d">${esc(desc)}</div>
      <div class="d" style="color:var(--accent-text);font-weight:600">Ändra inställningar</div></button>
    ${toggle(key, on, `data-mode="${key}" aria-label="${title}"`)}
  </div>`;

/* ----- Av/på ----- */
const editorPromise = (name) => new Promise((res, rej) => EDITORS[name](() => res('editor'), true, rej));
const TOGGLES = {
  async opti() {
    const m = mode(), p = prevMode();
    // Aldrig konfigurerat → öppna inställningarna i stället.
    if (m === 'Open' && (p === 'None' || p === 'Open')) return editorPromise('opti');
    await saveUserSettings({ Mode: m !== 'Open' ? 'Open' : p, PreviousMode: m });
  },
  async solar(on) {
    if (!isOpti() && on) {
      toast('Solel fungerar tillsammans med optiCharge – slå på det först', true);
      throw new Error('cancel');
    }
    await saveUserSettings({ SolarSettings: { ...(solar() || {}), Enabled: on } });
  },
  async fuse() {
    if (!hasCap('VirtualFuse')) { premiumSheet('Virtuell huvudsäkring'); throw new Error('cancel'); }
    const pt = tariff() || {};
    if (!pt.Start || !pt.End || !pt.VirtualFuse || !pt.EnabledDays?.length) return editorPromise('fuse');
    await saveUserSettings({ PowerTariff: { ...pt, Enabled: !pt.Enabled } });
  },
};
function premiumSheet(what) {
  sheet({ title: 'Kräver Premium', body: `<p class="hint">${esc(what)} är en Premium-funktion hos Perific och ditt konto har inte den licensen. Uppgradera via Perific (appnext.perific.com → Inställningar → Licenser) och aktivera licensen under Inställningar → Licenser här.</p>` });
}

/* ----- Redigerare ----- */
const EDITORS = {
  async opti(done, enable = false, fail) {
    const id = state.reporter.ReporterId;
    const [psR, manR] = await Promise.allSettled([Perific.priceSchemaSettings(id), Perific.manualSchemas(id)]);
    const ps = psR.value || {};
    const iv = ps.ChargingIntervals?.[0] || { StartCharging: '00:00', EndCharging: '23:59' };
    const manual = decodeHex(manR.value?.Channel0?.[0]);
    const manualIv = manual.length ? manual.slice(0, 3) : [{ from: '22:00', to: '06:00' }];
    let seg = mode() === 'Manual' ? 'Manual' : 'Price';
    const hasMax = ps.MaxPrice != null && ps.MaxPrice > 0;
    const so = solar() || {};
    const solarLevel = [2, 4, 6, 8].includes(-so.SolarStartLevel) ? -so.SolarStartLevel : 8;
    let saved = false;

    const d = sheet({
      title: 'optiCharge', submit: 'Spara och aktivera',
      body: `
        <div class="segmented" role="group" aria-label="Typ av styrning" style="display:flex;margin-bottom:16px">
          <button type="button" data-seg="Price" style="flex:1">Billigaste timmarna</button>
          <button type="button" data-seg="Manual" style="flex:1">Eget schema</button>
        </div>
        <div data-pane="Price">
          <p class="hint" style="margin-bottom:14px">Laddar under de billigaste timmarna i tidsfönstret, baserat på spotpriset.</p>
          <div class="field"><label for="wh">Timmar som behövs för att bli fulladdad</label>
            <div class="input-group"><input class="input" id="wh" name="WantedHours" type="number" min="1" max="24" step="1" value="${esc(ps.WantedHours ?? 4)}"><span class="unit">tim</span></div></div>
          <div class="grid2" style="margin-top:14px">
            <div class="field"><label for="sc">Får börja</label><input class="input" id="sc" name="StartCharging" type="time" step="300" value="${esc(iv.StartCharging)}"></div>
            <div class="field" style="margin-top:0"><label for="ec">Klart senast</label><input class="input" id="ec" name="EndCharging" type="time" step="300" value="${esc(iv.EndCharging === '23:59' ? '00:00' : iv.EndCharging)}"></div>
          </div>
          <div class="help" style="margin-top:6px">00:00–00:00 = hela dygnet.</div>
          <div class="field"><label for="pa">Elområde</label>
            <select class="input" id="pa" name="PriceArea">${['SE1', 'SE2', 'SE3', 'SE4', 'NO1', 'NO2', 'NO3', 'NO4', 'NO5', 'DK1', 'DK2', 'FI'].map((a) => `<option ${a === (ps.PriceArea || 'SE3') ? 'selected' : ''}>${a}</option>`).join('')}</select></div>
          <label class="row between" style="margin-top:14px"><span><b>Maxpris</b><div class="help">Ladda aldrig när priset är högre. Då kan bilen bli ofulladdad.</div></span>${toggle('useMax', hasMax)}</label>
          <div class="field" id="maxField" ${hasMax ? '' : 'hidden'}><div class="input-group"><input class="input" name="MaxPrice" type="number" min="1" step="1" value="${hasMax ? esc(ps.MaxPrice) : 150}"><span class="unit">öre/kWh</span></div></div>
          <div id="preview" class="notice" style="margin-top:14px" hidden></div>
        </div>
        <div data-pane="Manual" hidden>
          <p class="hint" style="margin-bottom:14px">Laddar bara under de tider du väljer, samma tider varje dag (upp till tre pass).</p>
          <div id="ivs"></div>
          <button type="button" class="btn block" id="addIv" style="margin-top:10px">+ Lägg till pass</button>
        </div>
        ${hasSolarMeter() ? `<div class="card" style="background:var(--surface-2);margin-top:18px;padding:14px">
          <label class="row between"><span><b>Ladda med solel</b><div class="help">Använd överskott från solcellerna.</div></span>${toggle('solarOn', !!so.Enabled)}</label>
          <div class="field"><label for="sl">Nivå</label><select class="input" id="sl" name="solarLevel">${[2, 4, 6, 8].map((n) => `<option value="${n}" ${n === solarLevel ? 'selected' : ''}>${solarLabel(n)}</option>`).join('')}</select></div></div>` : ''}
        <p class="small muted" style="margin-top:14px">Lastbalanseringen fortsätter att skydda huvudsäkringen oavsett inställning.</p>`,
      onSubmit: async (f) => {
        const v = formData(f);
        const solarSettings = hasSolarMeter()
          ? { ...so, Enabled: !!f.solarOn?.checked, SolarStartLevel: -Number(v.solarLevel), SolarMaxLevel: -Number(v.solarLevel) + 8 }
          : solar();
        const p = prevMode() === 'None' ? 'Open' : prevMode();
        if (seg === 'Price') {
          const wh = Number(v.WantedHours);
          const end = v.EndCharging === '00:00' ? '23:59' : v.EndCharging;
          const s = toSlot(v.StartCharging) * 5, e = end === '23:59' ? 1440 : toSlot(end) * 5;
          const len = (e > s ? e - s : 1440 - s + e) / 60;
          if (!(wh >= 1 && wh <= 24)) { toast('Ange 1–24 timmar', true); return false; }
          if (len < wh) { toast(`Tidsfönstret är bara ${nf(len, 1)} h – kortare än ${wh} h`, true); return false; }
          if (s < 16 * 60 && e < s && end !== '23:59') { toast('Ett fönster som börjar före 16:00 kan inte gå över midnatt', true); return false; }
          await Perific.setPriceSchemaSettings(id, { ChargingIntervals: [{ EndCharging: end, StartCharging: v.StartCharging }], MaxPrice: f.useMax.checked ? Number(v.MaxPrice) : -1, PriceArea: v.PriceArea, WantedHours: wh });
          await Perific.calculatePriceSchemas(id);
          await saveUserSettings({ Mode: 'Price', PreviousMode: mode() === 'Price' ? p : mode() === 'Open' ? p : mode(), SolarSettings: solarSettings });
        } else {
          const ivs = [...f.querySelectorAll('.iv')].map((r) => ({ from: r.querySelector('[data-from]').value, to: r.querySelector('[data-to]').value })).filter((x) => x.from && x.to);
          if (!ivs.length) { toast('Lägg till minst ett pass', true); return false; }
          await Perific.setReporterSchemaSettings(id);
          await Perific.setReporterSchemas(id, encodeHex(ivs));
          await saveUserSettings({ Mode: 'Manual', PreviousMode: mode() === 'Manual' ? p : mode() === 'Open' ? p : mode(), SolarSettings: solarSettings });
        }
        saved = true; toast('optiCharge är sparat och aktivt'); done?.();
      },
    });
    d.addEventListener('close', () => { if (!saved) fail?.(new Error('cancel')); });

    const setSeg = (sg) => {
      seg = sg;
      d.querySelectorAll('[data-seg]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.seg === sg));
      d.querySelectorAll('[data-pane]').forEach((p) => (p.hidden = p.dataset.pane !== sg));
    };
    d.querySelectorAll('[data-seg]').forEach((b) => b.addEventListener('click', () => setSeg(b.dataset.seg)));
    setSeg(seg);
    d.querySelector('[name=useMax]').addEventListener('change', (e) => (d.querySelector('#maxField').hidden = !e.target.checked));

    // Manuella pass
    const ivBox = d.querySelector('#ivs');
    const addIv = (x) => {
      if (ivBox.children.length >= 3) return;
      const r = document.createElement('div');
      r.className = 'iv grid2'; r.style.cssText = 'grid-template-columns:1fr 1fr auto;align-items:end;margin-top:8px';
      r.innerHTML = `<div class="field" style="margin:0"><label>Från</label><input class="input" type="time" step="300" data-from value="${esc(x.from)}"></div>
        <div class="field" style="margin:0"><label>Till</label><input class="input" type="time" step="300" data-to value="${esc(x.to)}"></div>
        <button type="button" class="sheet-close" aria-label="Ta bort pass" style="margin-bottom:8px">${icon('x')}</button>`;
      r.querySelector('button').addEventListener('click', () => { r.remove(); d.querySelector('#addIv').hidden = false; });
      ivBox.append(r);
      d.querySelector('#addIv').hidden = ivBox.children.length >= 3;
    };
    manualIv.forEach(addIv);
    d.querySelector('#addIv').addEventListener('click', () => addIv({ from: '00:00', to: '06:00' }));

    // Förhandsvisning av vilka timmar som väljs
    const pv = d.querySelector('#preview');
    const upd = async () => {
      try {
        const P = await loadPrices();
        const dayP = P.tomorrow || P.today; if (!dayP) return;
        const n = Number(d.querySelector('[name=WantedHours]').value) || 0;
        const s = Number(d.querySelector('[name=StartCharging]').value.slice(0, 2));
        let e = Number(d.querySelector('[name=EndCharging]').value.slice(0, 2)); if (e === 0) e = 24;
        const win = []; for (let h = s; h !== e % 24 || win.length === 0; h = (h + 1) % 24) { win.push(h); if (win.length > 24) break; }
        const chosen = win.map((h) => [dayP.prices[h], h]).sort((a, b) => a[0] - b[0]).slice(0, n).map((x) => x[1]).sort((a, b) => a - b);
        pv.hidden = !chosen.length;
        const avg = chosen.reduce((a, h) => a + dayP.prices[h], 0) / (chosen.length || 1);
        pv.innerHTML = `Exempel ${P.tomorrow ? 'imorgon' : 'idag'}: laddning kl. <b>${chosen.map(pad).join(', ')}</b> · snittpris ${nf(avg, 2)} kr/kWh (snitt för dygnet ${nf(dayP.avg, 2)}).`;
      } catch {}
    };
    d.querySelectorAll('[name=WantedHours],[name=StartCharging],[name=EndCharging]').forEach((x) => x.addEventListener('input', upd));
    upd();
  },

  solar(done) { return EDITORS.opti(done); },

  fuse(done, enable = false, fail) {
    if (!hasCap('VirtualFuse')) { premiumSheet('Virtuell huvudsäkring'); fail?.(new Error('cancel')); return; }
    const t = { Enabled: false, Start: '07:00', End: '19:00', VirtualFuse: Math.max(1, mainFuse() - 6), EnabledDays: [1, 2, 3, 4, 5], ...(tariff() || {}) };
    const max = mainFuse();
    const daySet = t.EnabledDays?.length === 7 ? 'all' : t.EnabledDays?.length === 2 ? 'weekend' : 'weekdays';
    let saved = false;
    const d = sheet({
      title: 'Virtuell huvudsäkring', submit: 'Spara och aktivera',
      body: `
        <p class="hint" style="margin-bottom:14px">Sänker hur mycket ström huset får använda under vissa tider, t.ex. för att undvika dyra effekttoppar. Laddboxen anpassar sig automatiskt.</p>
        <div class="field"><label for="vf">Max ström per fas: <b id="vfv">${esc(t.VirtualFuse)} A</b></label>
          <input id="vf" name="VirtualFuse" type="range" min="1" max="${max}" step="1" value="${esc(t.VirtualFuse || max)}">
          <div class="help">Huvudsäkringen är ${max} A. ${esc(t.VirtualFuse)} A ≈ <span id="vfkw">${nf((t.VirtualFuse * 230 * 3) / 1000, 1)}</span> kW.</div></div>
        <div class="grid2" style="margin-top:14px">
          <div class="field"><label for="ts">Från</label><input class="input" id="ts" name="Start" type="time" step="300" value="${esc(t.Start || '07:00')}" required></div>
          <div class="field" style="margin-top:0"><label for="te">Till</label><input class="input" id="te" name="End" type="time" step="300" value="${esc(t.End === '23:59' ? '00:00' : t.End || '19:00')}" required></div>
        </div>
        <div class="field"><label for="dd">Dagar</label><select class="input" id="dd" name="days">
          <option value="weekdays" ${daySet === 'weekdays' ? 'selected' : ''}>Vardagar (mån–fre)</option>
          <option value="weekend" ${daySet === 'weekend' ? 'selected' : ''}>Helger (lör–sön)</option>
          <option value="all" ${daySet === 'all' ? 'selected' : ''}>Alla dagar</option></select></div>`,
      onSubmit: async (f) => {
        const v = formData(f);
        const days = { weekdays: [1, 2, 3, 4, 5], weekend: [0, 6], all: [0, 1, 2, 3, 4, 5, 6] }[v.days];
        await saveUserSettings({ PowerTariff: { Enabled: true, EnabledDays: days, End: v.End === '00:00' ? '23:59' : v.End, Start: v.Start, VirtualFuse: Number(v.VirtualFuse) } });
        saved = true; toast('Virtuell huvudsäkring är på'); done?.();
      },
    });
    d.addEventListener('close', () => { if (!saved) fail?.(new Error('cancel')); });
    d.querySelector('#vf').addEventListener('input', (e) => {
      d.querySelector('#vfv').textContent = `${e.target.value} A`;
      d.querySelector('#vfkw').textContent = nf((e.target.value * 230 * 3) / 1000, 1);
    });
    if (tariff()?.Enabled) {
      const off = document.createElement('button');
      off.type = 'button'; off.className = 'btn danger block'; off.textContent = 'Stäng av virtuell huvudsäkring';
      off.addEventListener('click', async () => { saved = true; d.close(); try { await saveUserSettings({ PowerTariff: { ...tariff(), Enabled: false } }); toast('Avstängd'); done?.(); } catch (e) { toast(e.message, true); } });
      d.querySelector('.sheet-foot').append(off);
    }
  },
};

/* ================= Säkringar (rapportörens inställningar) ================= */
export const ControlSettings = {
  async render(main) {
    main.innerHTML = `<button class="back" type="button" onclick="history.back()">${icon('back')} Tillbaka</button>
      <header class="page-head" style="padding-top:2px"><div><h1>Säkringar</h1><div class="sub">Lastbalansering för laddboxen</div></div></header>
      <div class="stack" id="b"><div class="card"><div class="empty"><span class="spin"></span></div></div></div>`;
    const r = await loadReporter();
    const b = main.querySelector('#b');
    if (!r) { b.innerHTML = '<div class="card empty">Ingen laddstyrning hittades.</div>'; return; }
    if (r.AlgorithmType !== 'Simple' || !r.SimpleSettings) {
      b.innerHTML = `<div class="card"><p class="hint">Din laddstyrning använder flera mätpunkter. Den inställningen är för avancerad för den här appen – ändra den på <a href="https://appnext.perific.com/app/settings/reporters/${esc(r.ReporterId)}" target="_blank" rel="noopener">appnext.perific.com</a>.</p></div>`;
      return;
    }
    const ss = r.SimpleSettings;
    const ov = ss.PhaseCurrentOverride || [-1, -1, -1];
    const fuses = [10, 13, 16, 20, 25, 32, 35, 40, 50, 63, 80, 100];
    const opts = (list, cur) => [...new Set([...list, Number(cur)])].filter((x) => x > 0).sort((a, b) => a - b).map((a) => `<option value="${a}" ${a === Number(cur) ? 'selected' : ''}>${a} A</option>`).join('');
    b.innerHTML = `
      <form class="stack" id="f">
        <section class="card">
          <h2>Huvudsäkring</h2><p class="hint">Husets huvudsäkring. Perific mäter strömmen och sänker laddningen så att den aldrig överskrids.</p>
          <div class="field" style="margin-top:14px"><label for="mf">Huvudsäkring</label><select class="input" id="mf" name="MainsFuseLevel">${opts(fuses, ss.MainsFuseLevel)}</select></div>
        </section>
        <section class="card">
          <h2>Laddboxen</h2>
          <div class="field" style="margin-top:14px"><label for="cf">Laddboxens säkring</label>
            <select class="input" id="cf" name="ChargerFuseLevel">${opts([6, 10, 13, 16, 20, 25, 32], ss.ChargerFuseLevel)}</select>
            <div class="help">Säkringen för laddboxens grupp i elcentralen. Får inte vara högre än huvudsäkringen.</div></div>
          <div class="field"><label for="sm">Laddström om Perific tappar kontakten</label>
            <div class="input-group"><input class="input" id="sm" name="SafeModeCurrent" type="number" min="1" step="1" value="${ss.SafeModeCurrent > 0 ? esc(ss.SafeModeCurrent) : ''}" placeholder="t.ex. 6" required><span class="unit">A</span></div>
            <div class="help">Säker nivå om mätaren eller internet slutar fungera. 1–5 A stänger av laddningen helt.</div></div>
        </section>
        <section class="card">
          <details><summary style="cursor:pointer;font-weight:650">Avancerat</summary>
            <div class="notice warn" style="margin-top:12px">Bara för specialfall. Tvingar fast strömmen per fas oavsett vad mätaren visar.</div>
            <div class="grid3" style="margin-top:12px">
              ${[0, 1, 2].map((i) => `<div class="field" style="margin-top:0"><label for="o${i}">L${i + 1}</label><input class="input" id="o${i}" name="o${i}" type="number" min="0" max="${esc(ss.MainsFuseLevel)}" placeholder="Av" value="${ov[i] > 0 ? esc(ov[i]) : ''}"></div>`).join('')}
            </div><div class="help" style="margin-top:6px">Lämna tomt för normal styrning.</div>
            <div class="field"><label for="tz">Tidszon</label><select class="input" id="tz" name="TimeZone"><option>${esc(ss.TimeZone || 'Europe/Stockholm')}</option></select></div>
          </details>
        </section>
        <button class="btn primary block">Spara ändringar</button>
      </form>`;
    fillTimezones(b.querySelector('#tz'), ss.TimeZone || 'Europe/Stockholm');
    b.querySelector('#f').addEventListener('submit', async (e) => {
      e.preventDefault();
      const v = formData(e.target);
      const mf = Number(v.MainsFuseLevel), cf = Number(v.ChargerFuseLevel), sm = Number(v.SafeModeCurrent);
      const over = [0, 1, 2].map((i) => (Number(v['o' + i]) > 0 ? Number(v['o' + i]) : -1));
      if (cf > mf) return toast('Laddboxens säkring kan inte vara större än huvudsäkringen', true);
      if (!(sm >= 1 && sm <= cf)) return toast(`Offline-strömmen måste vara 1–${cf} A`, true);
      if (over.some((x) => x > mf)) return toast(`Override får vara högst ${mf} A`, true);
      if (sm < 6 && !(await confirmSheet('Stänga av laddning offline?', `${sm} A är under 6 A, vilket betyder att laddboxen inte laddar alls om Perific tappar kontakten.`, 'Ja, spara', false))) return;
      await busy(e.target.querySelector('button.primary'), async () => {
        await Perific.saveEaseeReporter({
          AlgorithmType: 'Simple', ChargerId: r.ChargerId, CircuitId: r.CircuitId, SiteId: r.SiteId,
          DataResolution: r.DataResolution || 'RealTime', DataType: r.DataType || 'Avg',
          ReporterId: r.ReporterId, UserId: auth.user?.id ?? r.UserId,
          Settings: { ChargerFuseLevel: cf, ItemId: ss.ItemId, MainsFuseLevel: mf, PhaseCurrentOverride: over, SafeModeCurrent: sm, TimeZone: v.TimeZone, SensorType: ss.SensorType, SolarSettings: ss.SolarSettings ?? null },
        });
        await loadReporter();
        toast('Säkringarna är sparade');
      });
    });
  },
};
