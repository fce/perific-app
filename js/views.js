import { Perific, auth } from './api.js';
import { esc, icon, nf, time, ago, toast, sheet, confirmSheet, busy, toggle, formData } from './ui.js';
import { state, prefs, meterNow, loadPrices, loadHours, loadCore, chargerId, fuseLevel, render } from './app.js';
import { chargerSummary, controlSummary, ControlSettings } from './charge.js';

const priceOf = (p) => (prefs.vat ? p * 1.25 : p);
const unit = () => (prefs.currency === 'EUR' ? '€/kWh' : 'kr/kWh');

/* ================= Diagram ================= */
// Staplar = förbrukning per timme (kWh), linje = elpris. Allt i ren SVG.
export function dayChart({ prices = [], kwh = [], nowHour = -1, height = 190 }) {
  const W = 600, H = height, padL = 4, padR = 4, padT = 10, padB = 20;
  const n = Math.max(prices.length, 24);
  const bw = (W - padL - padR) / n;
  const pMax = Math.max(0.01, ...prices.map(priceOf)) * 1.1;
  const kMax = Math.max(0.5, ...kwh.filter((v) => v != null)) * 1.15;
  const y = (v, max) => padT + (H - padT - padB) * (1 - v / max);
  let bars = '', line = '', labels = '';
  kwh.forEach((v, i) => {
    if (v == null) return;
    const h = H - padB - y(v, kMax);
    bars += `<rect x="${padL + i * bw + bw * 0.18}" y="${y(v, kMax)}" width="${bw * 0.64}" height="${Math.max(h, 0)}" rx="2" fill="var(--blue)" opacity="${i === nowHour ? 1 : 0.55}"><title>${i}:00 – ${nf(v, 2)} kWh</title></rect>`;
  });
  if (prices.length) {
    line = prices.map((p, i) => {
      const x1 = padL + i * bw, x2 = x1 + bw, yy = y(priceOf(p), pMax);
      return `${i ? 'L' : 'M'}${x1},${yy} L${x2},${yy}`;
    }).join(' ');
  }
  for (let i = 0; i <= 24; i += 6) labels += `<text x="${padL + i * bw}" y="${H - 5}" text-anchor="${i === 0 ? 'start' : i === 24 ? 'end' : 'middle'}">${String(i).padStart(2, '0')}</text>`;
  const now = nowHour >= 0 ? `<rect x="${padL + nowHour * bw}" y="${padT}" width="${bw}" height="${H - padT - padB}" fill="var(--accent)" opacity=".08"/>` : '';
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Diagram över elpris och förbrukning per timme">
    <line x1="0" x2="${W}" y1="${H - padB}" y2="${H - padB}" stroke="var(--line)"/>
    ${now}${bars}
    <path d="${line}" fill="none" stroke="var(--accent)" stroke-width="2.5" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>
    ${labels}</svg>`;
}

function priceBars(prices, nowHour) {
  const W = 600, H = 200, padB = 20, padT = 8;
  const vals = prices.map(priceOf);
  const max = Math.max(0.01, ...vals) * 1.08, min = Math.min(...vals);
  const bw = W / vals.length;
  const sorted = [...vals].sort((a, b) => a - b);
  const cheap = sorted[Math.floor(vals.length * 0.25)], dear = sorted[Math.floor(vals.length * 0.75)];
  let s = '';
  vals.forEach((v, i) => {
    const h = (H - padT - padB) * (v / max);
    const col = v <= cheap ? 'var(--accent)' : v >= dear ? 'var(--warn)' : 'var(--blue)';
    s += `<rect x="${i * bw + bw * 0.12}" y="${H - padB - h}" width="${bw * 0.76}" height="${h}" rx="3" fill="${col}" opacity="${nowHour === -1 || i === nowHour ? 1 : i < nowHour ? 0.35 : 0.8}"><title>${String(i).padStart(2, '0')}:00 – ${nf(v, 2)} ${unit()}</title></rect>`;
  });
  for (let i = 0; i <= 24; i += 6) s += `<text x="${i * bw}" y="${H - 5}" text-anchor="${i === 0 ? 'start' : i === 24 ? 'end' : 'middle'}">${String(i).padStart(2, '0')}</text>`;
  return `<svg class="chart" style="height:200px" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Elpris per timme">${s}</svg>`;
}

function cheapestWindow(prices, len, from = 0) {
  let best = null;
  for (let i = from; i + len <= prices.length; i++) {
    const avg = prices.slice(i, i + len).reduce((a, b) => a + b, 0) / len;
    if (!best || avg < best.avg) best = { start: i, avg };
  }
  return best;
}

/* ================= HEM ================= */
export const HomeView = {
  async render(main) {
    this.main = main;
    main.innerHTML = `
      <header class="page-head"><div><h1>Hem</h1><div class="sub" id="upd">${greeting()}</div></div></header>
      <div class="stack">
        <section class="card hero" id="hero"></section>
        <section class="card" id="today"><h2>Idag</h2><div class="empty"><span class="spin"></span></div></section>
        <a class="card" id="charger" href="#/laddning" style="text-decoration:none;color:inherit"></a>
      </div>`;
    this.live();
    Promise.allSettled([loadPrices(), loadHours()]).then(() => this.renderToday());
  },
  live() {
    const m = meterNow();
    const hero = this.main.querySelector('#hero');
    if (!hero) return;
    const p = state.prices.today?.prices?.[new Date().getHours()];
    if (!m) {
      hero.innerHTML = `<div class="label">Förbrukning just nu</div><div class="empty">Ingen mätare hittades på kontot.</div>`;
    } else {
      const fuse = m.fuse;
      hero.innerHTML = `
        <div class="row between"><div class="label">Förbrukning just nu</div>
          <span class="pill ok live"><span class="dot"></span>${time(m.ts)}</span></div>
        <div class="big">${nf(m.kw, 2)}<small>kW</small></div>
        <div class="stats">
          <div class="stat"><div class="k">Idag</div><div class="v">${nf(m.today, 1)}<small>kWh</small></div></div>
          <div class="stat"><div class="k">Igår</div><div class="v">${nf(m.yesterday, 1)}<small>kWh</small></div></div>
          <div class="stat"><div class="k">Elpris nu</div><div class="v">${p != null ? nf(priceOf(p), 2) : '–'}<small>${prefs.currency === 'EUR' ? '€' : 'kr'}</small></div></div>
        </div>
        <div class="phases" aria-label="Belastning per fas">
          ${m.amps.map((a, i) => {
            const pct = Math.min(100, (a / fuse) * 100);
            return `<div class="phase"><span class="muted">L${i + 1}</span><div class="bar"><i class="${pct > 90 ? 'max' : pct > 70 ? 'hi' : ''}" style="width:${pct}%"></i></div><span class="val">${nf(a, 1)} A</span></div>`;
          }).join('')}
          <div class="small muted">Huvudsäkring ${fuse} A per fas</div>
        </div>`;
    }
    const ch = this.main.querySelector('#charger');
    if (ch) {
      if (chargerId()) ch.innerHTML = chargerSummary(true);
      else ch.remove();
    }
  },
  renderToday() {
    const el = this.main?.querySelector('#today');
    if (!el) return;
    const pr = state.prices.today, kwh = state.hours.today || [];
    const h = new Date().getHours();
    const total = kwh.reduce((s, v) => s + (v || 0), 0);
    const cost = pr ? kwh.reduce((s, v, i) => s + (v || 0) * priceOf(pr.prices[i] || 0), 0) : null;
    el.innerHTML = `
      <div class="row between"><h2>Idag</h2>
        ${pr ? `<span class="small muted">Snitt ${nf(priceOf(pr.avg), 2)} ${unit()}</span>` : ''}</div>
      ${dayChart({ prices: pr?.prices || [], kwh, nowHour: h })}
      <div class="legend"><span style="--c:var(--blue)">Förbrukning</span><span style="--c:var(--accent)">Elpris</span></div>
      <div class="stats" style="grid-template-columns:1fr 1fr">
        <div class="stat"><div class="k">Spotkostnad idag</div><div class="v">${cost != null ? nf(cost, 2) : '–'}<small>${prefs.currency === 'EUR' ? '€' : 'kr'}</small></div></div>
        <div class="stat"><div class="k">Ditt snittpris</div><div class="v">${cost != null && total > 0 ? nf(cost / total, 2) : '–'}<small>${unit()}</small></div></div>
      </div>
      <p class="small muted" style="margin-top:8px">Räknat på avslutade timmar, ${nf(total, 1)} kWh. Spotpris ${prefs.vat ? 'inkl.' : 'exkl.'} moms, nätavgift och skatt.</p>`;
  },
};
function greeting() {
  const h = new Date().getHours();
  return h < 10 ? 'God morgon' : h < 18 ? 'Hej' : 'God kväll';
}

/* ================= ELPRISER ================= */
export const PricesView = {
  day: 'today',
  async render(main) {
    this.main = main;
    main.innerHTML = `
      <header class="page-head"><div><h1>Elpriser</h1><div class="sub">${esc(prefs.area)} · spotpris ${prefs.vat ? 'inkl.' : 'exkl.'} moms</div></div>
        <a class="btn" href="#/installningar/app" aria-label="Ändra elområde">${esc(prefs.area)}</a></header>
      <div class="stack" id="body"><div class="card"><div class="empty"><span class="spin"></span></div></div></div>`;
    try { await loadPrices(); } catch (e) { toast(e.message, true); }
    this.draw();
  },
  draw() {
    const body = this.main.querySelector('#body');
    const P = state.prices;
    const day = P[this.day] ? this.day : 'today';
    const d = P[day];
    if (!d) { body.innerHTML = `<div class="card empty">Inga priser hittades för ${esc(prefs.area)}.</div>`; return; }
    const now = day === 'today' ? new Date().getHours() : -1;
    const vals = d.prices.map(priceOf);
    const min = Math.min(...vals), max = Math.max(...vals);
    const best3 = cheapestWindow(vals, 3, day === 'today' ? now : 0);
    body.innerHTML = `
      <div class="segmented" role="group" aria-label="Välj dag">
        ${['yesterday', 'today', 'tomorrow'].map((k) => `<button type="button" data-day="${k}" aria-pressed="${k === day}" ${P[k] ? '' : 'disabled'}>${{ yesterday: 'Igår', today: 'Idag', tomorrow: 'Imorgon' }[k]}</button>`).join('')}
      </div>
      ${!P.tomorrow && day === 'today' ? '<div class="notice">Morgondagens priser publiceras runt kl. 13–14.</div>' : ''}
      <section class="card">
        ${now >= 0 ? `<div class="label muted small">Just nu (${String(now).padStart(2, '0')}–${String(now + 1).padStart(2, '0')})</div>
          <div class="big" style="font-size:44px;font-weight:750;letter-spacing:-.03em">${nf(vals[now], 2)} <small class="muted" style="font-size:18px">${unit()}</small></div>` :
          `<div class="label muted small">Snittpris</div><div class="big" style="font-size:44px;font-weight:750;letter-spacing:-.03em">${nf(priceOf(d.avg), 2)} <small class="muted" style="font-size:18px">${unit()}</small></div>`}
        ${priceBars(d.prices, now)}
        <div class="legend"><span style="--c:var(--accent)">Billigast</span><span style="--c:var(--blue)">Normal</span><span style="--c:var(--warn)">Dyrast</span></div>
      </section>
      <section class="card">
        <div class="kv"><span>Snitt</span><span>${nf(priceOf(d.avg), 2)} ${unit()}</span></div>
        <div class="kv"><span>Lägst</span><span>${nf(min, 2)} kl. ${String(vals.indexOf(min)).padStart(2, '0')}</span></div>
        <div class="kv"><span>Högst</span><span>${nf(max, 2)} kl. ${String(vals.indexOf(max)).padStart(2, '0')}</span></div>
        ${best3 ? `<div class="kv"><span>Billigaste 3 h${day === 'today' ? ' framåt' : ''}</span><span>${String(best3.start).padStart(2, '0')}–${String(best3.start + 3).padStart(2, '0')} (${nf(best3.avg, 2)})</span></div>` : ''}
      </section>
      <section class="card flush">
        <div class="list">${vals.map((v, i) => `<div class="item" style="min-height:44px;padding:10px 18px;cursor:default;${i === now ? 'background:var(--accent-soft)' : ''}">
          <span class="grow">${String(i).padStart(2, '0')}:00–${String(i + 1).padStart(2, '0')}:00</span><strong style="font-variant-numeric:tabular-nums">${nf(v, 2)}</strong></div>`).join('')}</div>
      </section>`;
    body.querySelectorAll('[data-day]').forEach((b) => b.addEventListener('click', () => { this.day = b.dataset.day; this.draw(); }));
  },
};

/* ================= INSTÄLLNINGAR ================= */
const link = (href, ic, color, t, d, value = '') => `
  <a class="item" href="${href}"><span class="ic ${color}">${icon(ic)}</span>
    <span class="grow"><div class="t">${t}</div>${d ? `<div class="d">${d}</div>` : ''}</span>
    ${value ? `<span class="value">${value}</span>` : ''}<span class="chev">${icon('chev')}</span></a>`;

export const SettingsView = {
  async render(main) {
    const u = auth.user;
    const hasCharger = !!chargerId();
    main.innerHTML = `
      <header class="page-head"><div><h1>Inställningar</h1><div class="sub">${esc(u?.username || '')}</div></div></header>
      ${hasCharger ? `<div class="section-title">Laddning</div>
      <div class="card flush list">
        ${link('#/laddning', 'sliders', 'green', 'Smart laddning', 'optiCharge, solel, virtuell huvudsäkring', esc(controlSummary()))}
        ${link('#/installningar/styrning', 'fuse', 'orange', 'Säkringar & lastbalansering', 'Huvudsäkring, laddboxens säkring, offline-läge')}
        ${link('#/installningar/laddbox', 'charger', 'blue', 'Laddbox', 'Namn, kabellås, RFID, schema, delning')}
      </div>` : ''}
      <div class="section-title">Hemmet</div>
      <div class="card flush list">
        ${state.meter ? link('#/installningar/matare', 'meter', 'blue', esc(state.meter.Name || 'Mätare'), 'Information, tidszon, delning') : ''}
        ${link('#/installningar/larm', 'bell', 'orange', 'Larm', 'E-post när en enhet tappar kontakten')}
        ${link('#/installningar/enheter', 'info', '', 'Alla enheter', `${state.items.length} st på kontot`)}
      </div>
      <div class="section-title">Appen</div>
      <div class="card flush list">
        ${link('#/installningar/app', 'palette', 'green', 'Utseende & elpris', 'Tema, elområde, valuta, moms', `${esc(prefs.area)}`)}
        ${link('#/installningar/installera', 'download', 'blue', 'Lägg till på hemskärmen', 'Använd som en app på telefonen')}
      </div>
      <div class="section-title">Konto</div>
      <div class="card flush list">
        ${link('#/installningar/licenser', 'key', '', 'Licenser', 'Aktiva licenser och aktivering')}
        ${link('#/installningar/konto', 'user', '', 'Konto & lösenord', esc(u?.username || ''))}
        <button class="item" id="logout" type="button"><span class="ic" style="color:var(--danger)">${icon('logout')}</span><span class="grow t" style="color:var(--danger)">Logga ut</span></button>
      </div>
      <p class="small muted" style="text-align:center;margin:24px 0 8px">Inofficiell app som använder Perifics API.</p>`;
    main.querySelector('#logout').addEventListener('click', async () => {
      if (await confirmSheet('Logga ut?', 'Sparade inloggningsuppgifter tas bort från den här enheten. Du behöver logga in igen.', 'Logga ut')) await auth.logout();
    });
  },
};

/* ---------- Undersidor ---------- */
const subHead = (title, sub = '') => `<button class="back" type="button" onclick="history.length > 1 ? history.back() : (location.hash = '#/installningar')">${icon('back')} Inställningar</button>
  <header class="page-head" style="padding-top:2px"><div><h1>${title}</h1>${sub ? `<div class="sub">${sub}</div>` : ''}</div></header>`;

export const SettingsSub = {
  async render(main, [page]) {
    const fn = PAGES[page];
    if (!fn) { location.hash = '#/installningar'; return; }
    await fn(main);
  },
};

const PAGES = {
  styrning: (main) => ControlSettings.render(main),

  /* ----- Laddbox ----- */
  async laddbox(main) {
    const cid = chargerId();
    const item = state.charger;
    main.innerHTML = subHead(esc(item?.Name || 'Laddbox'), `Easee · ${esc(cid)}`) + `<div class="stack" id="b"><div class="card"><div class="empty"><span class="spin"></span></div></div></div>`;
    const [cfgR, stR] = await Promise.allSettled([Perific.chargerConfig(cid), Perific.chargerState(cid)]);
    const cfg = cfgR.value?.ChargerConfig || {};
    const st = stR.value?.ChargerState || state.chargerState || {};
    state.chargerConfig = cfg;
    const b = main.querySelector('#b');
    const rssiPct = st.wiFiRSSI ? Math.max(0, Math.min(100, 2 * (st.wiFiRSSI + 100))) : null;
    b.innerHTML = `
      <section class="card flush list">
        <div class="item" style="cursor:default"><span class="ic blue">${icon('lock')}</span><span class="grow"><div class="t">Lås kabeln permanent</div><div class="d">Kabeln sitter fast i laddboxen även när bilen inte laddar.</div></span>${toggle('lock', cfg.lockCablePermanently ?? st.lockCablePermanently)}</div>
        <div class="item" style="cursor:default"><span class="ic orange">${icon('card')}</span><span class="grow"><div class="t">Kräv RFID-bricka</div><div class="d">Laddning startar bara efter blipp med godkänd bricka.</div></span>${toggle('auth', cfg.authorizationRequired)}</div>
      </section>
      <section class="card flush list">
        <a class="item" href="#/installningar/rfid"><span class="ic orange">${icon('key')}</span><span class="grow"><div class="t">RFID-brickor</div><div class="d">Lägg till, byt namn eller ta bort</div></span><span class="chev">${icon('chev')}</span></a>
        <a class="item" href="#/installningar/schema"><span class="ic green">${icon('calendar')}</span><span class="grow"><div class="t">Easee lokalt schema</div><div class="d">Laddboxens egna start/stopp-tider</div></span><span class="chev">${icon('chev')}</span></a>
        <a class="item" href="#/installningar/dela-laddbox"><span class="ic blue">${icon('share')}</span><span class="grow"><div class="t">Dela laddboxen</div><div class="d">Låt andra konton se (inte ändra)</div></span><span class="chev">${icon('chev')}</span></a>
      </section>
      <form class="card" id="nameForm">
        <h2>Namn</h2>
        <div class="field" style="margin-top:12px"><label for="nm">Namn i appen</label><input class="input" id="nm" name="name" value="${esc(item?.Name || '')}" required></div>
        <button class="btn primary block" style="margin-top:14px">Spara namn</button>
      </form>
      <section class="card">
        <h2>Information</h2>
        <div style="margin-top:8px">
          <div class="kv"><span>Serienummer</span><span>${esc(cid)}</span></div>
          <div class="kv"><span>Status</span><span>${st.isOnline ? 'Online' : 'Offline'}</span></div>
          <div class="kv"><span>Senaste kontakt</span><span>${st.latestPulse ? ago(st.latestPulse) : '–'}</span></div>
          <div class="kv"><span>Wi-Fi</span><span>${esc(cfg.wiFiSSID || '–')}${rssiPct != null ? ` · ${rssiPct}%` : ''}</span></div>
          <div class="kv"><span>Programvara</span><span>${esc(st.chargerFirmware ?? '–')}</span></div>
          <div class="kv"><span>Max ström laddbox</span><span>${esc(cfg.maxChargerCurrent ?? '–')} A</span></div>
          <div class="kv"><span>Totalt laddat</span><span>${nf(st.lifetimeEnergy, 0)} kWh</span></div>
          <div class="kv"><span>Perific-id</span><span>${esc(item?.ItemId)}</span></div>
        </div>
      </section>`;
    b.querySelector('[name=lock]').addEventListener('change', async (e) => {
      const on = e.target.checked; e.target.disabled = true;
      try { await Perific.setCableLock(cid, on); toast(on ? 'Kabeln låses permanent' : 'Permanent kabellås avstängt'); }
      catch (err) { e.target.checked = !on; toast(err.message, true); }
      finally { e.target.disabled = false; }
    });
    b.querySelector('[name=auth]').addEventListener('change', async (e) => {
      const on = e.target.checked; e.target.disabled = true;
      try { await Perific.setAuthorization(cid, on); toast(on ? 'RFID krävs nu för att ladda' : 'Laddning utan RFID tillåten'); }
      catch (err) { e.target.checked = !on; toast(err.message, true); }
      finally { e.target.disabled = false; }
    });
    b.querySelector('#nameForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = e.target.name.value.trim(); if (!name) return;
      await busy(e.submitter || e.target.querySelector('button'), async () => { await Perific.setItemName(item.ItemId, name); item.Name = name; toast('Namnet är sparat'); });
    });
  },

  /* ----- RFID ----- */
  async rfid(main) {
    const cid = chargerId(); const uid = auth.user?.id;
    main.innerHTML = subHead('RFID-brickor', 'Brickor som får starta laddning') + `<div class="stack" id="b"></div>`;
    const b = main.querySelector('#b');
    const draw = async () => {
      b.innerHTML = `<div class="card"><div class="empty"><span class="spin"></span></div></div>`;
      let tags = [];
      try { const r = await Perific.rfidTags(cid); tags = Array.isArray(r) ? r : (r?.RfidTags || r?.Tags || r?.rfidTags || []); } catch (e) { if (e.status !== 404 && e.status !== 204) toast(e.message, true); }
      b.innerHTML = `
        <section class="card flush list">${tags.length ? tags.map((t) => {
          const id = t.Rfid || t.rfid || t.RfidTag || t.Id || t.id; const name = t.Name || t.name || 'Bricka';
          return `<div class="item" style="cursor:default"><span class="ic orange">${icon('card')}</span><span class="grow"><div class="t">${esc(name)}</div><div class="d">${esc(id)}</div></span>
            <button class="btn" data-edit="${esc(id)}" data-name="${esc(name)}">Ändra</button></div>`;
        }).join('') : '<div class="empty">Inga brickor tillagda ännu.</div>'}</section>
        <button class="btn primary block" id="add">Lägg till bricka</button>
        <p class="small muted">Tips: slå på <b>Kräv RFID-bricka</b> under Laddbox för att bara godkända brickor ska kunna starta laddning.</p>`;
      b.querySelector('#add').addEventListener('click', () => sheet({
        title: 'Ny RFID-bricka', submit: 'Lägg till',
        body: `<div class="field"><label for="rid">Brickans id</label><input class="input" id="rid" name="rfid" required autocomplete="off"><div class="help">Står ofta på brickan eller visas i Easee-appen.</div></div>
               <div class="field"><label for="rnm">Namn</label><input class="input" id="rnm" name="name" placeholder="t.ex. Bilnyckel" required></div>`,
        onSubmit: async (f) => { const v = formData(f); if (!v.rfid || !v.name) { toast('Fyll i id och namn', true); return false; } await Perific.addRfid(cid, v.rfid.trim(), v.name.trim(), uid); toast('Brickan är tillagd'); draw(); },
      }));
      b.querySelectorAll('[data-edit]').forEach((btn) => btn.addEventListener('click', () => {
        const id = btn.dataset.edit;
        const d = sheet({
          title: 'Ändra bricka', submit: 'Spara',
          body: `<div class="kv"><span>Id</span><span>${esc(id)}</span></div>
                 <div class="field" style="margin-top:10px"><label for="rnm">Namn</label><input class="input" id="rnm" name="name" value="${esc(btn.dataset.name)}" required></div>
                 <button class="btn danger block" type="button" id="del" style="margin-top:16px">Ta bort bricka</button>`,
          onSubmit: async (f) => { await Perific.updateRfid(cid, id, formData(f).name.trim(), uid); toast('Sparat'); draw(); },
        });
        d.querySelector('#del').addEventListener('click', async () => {
          d.close();
          if (await confirmSheet('Ta bort brickan?', `Brickan ${id} kommer inte längre kunna starta laddning.`, 'Ta bort')) {
            try { await Perific.deleteRfid(cid, id); toast('Brickan är borttagen'); draw(); } catch (e) { toast(e.message, true); }
          }
        });
      }));
    };
    draw();
  },

  /* ----- Easee lokalt schema (basic charge plan) ----- */
  async schema(main) {
    const cid = chargerId();
    main.innerHTML = subHead('Lokalt schema', 'Laddboxens inbyggda schema') + `<div class="stack" id="b"><div class="card"><div class="empty"><span class="spin"></span></div></div></div>`;
    const b = main.querySelector('#b');
    let p = null;
    try { p = await Perific.chargePlan(cid); } catch (e) { if (e.status !== 404) toast(e.message, true); }
    p = p?.BasicChargePlan || p || {};
    const hm = (v) => (v ? new Date(v).toTimeString().slice(0, 5) : '');
    b.innerHTML = `
      <div class="notice warn">Easees lokala schema kan krocka med optiCharge. Använd helst bara ett av dem.</div>
      <form class="card" id="f">
        <div class="row between"><div><h2>Använd schema</h2><div class="hint">Laddboxen laddar bara mellan tiderna nedan, varje dag.</div></div>${toggle('enabled', !!p.isEnabled)}</div>
        <div class="grid2" style="margin-top:16px">
          <div class="field"><label for="st">Start</label><input class="input" type="time" step="300" id="st" name="start" value="${hm(p.chargeStartTime) || '22:00'}"></div>
          <div class="field" style="margin-top:0"><label for="sp">Stopp</label><input class="input" type="time" step="300" id="sp" name="stop" value="${hm(p.chargeStopTime) || '06:00'}"></div>
        </div>
        <button class="btn primary block" style="margin-top:16px">Spara schema</button>
      </form>`;
    b.querySelector('#f').addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = e.target;
      const [sh, sm] = f.start.value.split(':').map(Number), [eh, em] = f.stop.value.split(':').map(Number);
      const s1 = new Date(); s1.setHours(sh, sm, 0, 0);
      const s2 = new Date(); s2.setHours(eh, em, 0, 0);
      if (s2 <= s1) s2.setDate(s2.getDate() + 1);
      const iso = (d) => d.toISOString().replace(/\.\d{3}Z$/, 'Z');
      await busy(f.querySelector('button.primary'), async () => {
        await Perific.setChargePlan(cid, { chargeStartTime: iso(s1), chargeStopTime: iso(s2), repeat: true, isEnabled: f.enabled.checked });
        toast('Schemat är sparat');
      });
    });
  },

  /* ----- Delning ----- */
  'dela-laddbox': (main) => sharePage(main, state.charger),
  'dela-matare': (main) => sharePage(main, state.meter),

  /* ----- Mätare ----- */
  async matare(main) {
    const m = state.meter;
    const n = meterNow();
    const node = m?.UserSettings?.phase?.nodelist?.[0] || {};
    main.innerHTML = subHead(esc(m.Name), 'Fysisk mätenhet') + `
      <div class="stack">
        <form class="card" id="nameForm"><h2>Namn</h2>
          <div class="field" style="margin-top:12px"><label for="nm">Namn i appen</label><input class="input" id="nm" name="name" value="${esc(m.Name)}" required></div>
          <button class="btn primary block" style="margin-top:14px">Spara namn</button></form>
        <form class="card" id="tzForm"><h2>Tidszon</h2>
          <div class="field" style="margin-top:12px"><label for="tz">Tidszon för dygnsstatistik</label><select class="input" id="tz" name="tz"><option>${esc(m.TimeZone)}</option></select></div>
          <button class="btn primary block" style="margin-top:14px">Spara tidszon</button></form>
        <section class="card flush list">
          <a class="item" href="#/installningar/dela-matare"><span class="ic blue">${icon('share')}</span><span class="grow"><div class="t">Dela mätaren</div><div class="d">Låt andra konton se din förbrukning</div></span><span class="chev">${icon('chev')}</span></a>
        </section>
        <section class="card"><h2>Information</h2><div style="margin-top:8px">
          <div class="kv"><span>Typ</span><span>${esc(node.type || m.UserSettings?.phase?.type || m.ItemSubType)}</span></div>
          <div class="kv"><span>Säkringsnivå (mätare)</span><span>${esc(node.fuselevel ?? '–')} A</span></div>
          <div class="kv"><span>Senaste data</span><span>${n ? ago(n.ts) : '–'}</span></div>
          <div class="kv"><span>Firmware</span><span>${esc(m.LatestPacketFromItem?.fw || '–')}</span></div>
          <div class="kv"><span>Signal</span><span>${esc(m.LatestPacketFromItem?.rssi ?? '–')} dBm</span></div>
          <div class="kv"><span>MAC</span><span>${esc(m.MacAddress)}</span></div>
          <div class="kv"><span>Perific-id</span><span>${esc(m.ItemId)}</span></div>
        </div><p class="hint">Mätarens hårdvara (Wi-Fi m.m.) konfigureras i Perifics mobilapp via Bluetooth.</p></section>
      </div>`;
    main.querySelector('#nameForm').addEventListener('submit', async (e) => {
      e.preventDefault(); const name = e.target.name.value.trim();
      await busy(e.target.querySelector('button'), async () => { await Perific.setItemName(m.ItemId, name); m.Name = name; toast('Namnet är sparat'); });
    });
    fillTimezones(main.querySelector('#tz'), m.TimeZone);
    main.querySelector('#tzForm').addEventListener('submit', async (e) => {
      e.preventDefault(); const tz = e.target.tz.value;
      await busy(e.target.querySelector('button'), async () => { await Perific.setTimezone(m.ItemId, tz); m.TimeZone = tz; toast('Tidszonen är sparad'); });
    });
  },

  /* ----- Larm ----- */
  async larm(main) {
    main.innerHTML = subHead('Larm', 'Få e-post när något händer') + `<div class="stack" id="b"><div class="card"><div class="empty"><span class="spin"></span></div></div></div>`;
    const b = main.querySelector('#b');
    let al = {};
    try { al = (await Perific.alarms()) || {}; } catch (e) { toast(e.message, true); }
    const settings = al.AlarmSettings || {};
    const offline = al.OfflineAlarms || [];
    const watchable = state.items.filter((i) => ['Phase', 'Hub', 'Flow'].includes(i.ItemType));
    const isOn = (id) => offline.some((o) => String(o.ItemId) === String(id) && o.Enabled);
    const premium = hasCap('Alarms');
    b.innerHTML = `
      ${premium ? '' : '<div class="notice warn">Larm kräver Perific <b>Premium</b>. Ditt konto har inte Premium, så sparandet kommer troligen att nekas.</div>'}
      <form class="card" id="f">
        <div class="row between"><div><h2>Offline-larm</h2><div class="hint">Mejl om en enhet inte hörts av på 12 timmar.</div></div>${toggle('enabled', !!settings.Enabled)}</div>
        <div class="field" style="margin-top:14px"><label for="em">Skicka till e-post</label><input class="input" id="em" name="email" type="email" value="${esc(settings.Email || auth.user?.username || '')}" required></div>
        <div class="field"><span class="lbl">Bevaka enheter</span>
          ${watchable.length ? watchable.map((i) => `<label class="row between" style="padding:8px 0"><span>${esc(i.Name)}</span>${toggle('item-' + i.ItemId, isOn(i.ItemId))}</label>`).join('') : '<div class="help">Inga enheter att bevaka.</div>'}
        </div>
        <button class="btn primary block" style="margin-top:12px">Spara larm</button>
      </form>`;
    b.querySelector('#f').addEventListener('submit', async (e) => {
      e.preventDefault(); const f = e.target;
      await busy(f.querySelector('button'), async () => {
        const enabled = f.enabled.checked;
        await Perific.saveAlarmSettings({ ...settings, Enabled: enabled, Email: f.email.value.trim() });
        if (enabled) {
          const list = watchable.filter((i) => f['item-' + i.ItemId]?.checked || offline.some((o) => String(o.ItemId) === String(i.ItemId))).map((i) => {
            const prev = offline.find((o) => String(o.ItemId) === String(i.ItemId)) || {};
            return { SendSms: false, ...prev, ItemId: i.ItemId, ItemName: i.Name, OfflineTimeSpan: 43200, SendEmail: true, Enabled: !!f['item-' + i.ItemId]?.checked };
          });
          await Perific.saveOfflineAlarms(list);
        }
        toast('Larmen är sparade');
      });
    });
  },

  /* ----- Alla enheter ----- */
  async enheter(main) {
    const label = { Phase: 'Mätare', Charger: 'Laddbox', Reporter: 'Laddstyrning', Plug: 'Smart plugg', Control: 'Styrning', Sense: 'Sensor' };
    main.innerHTML = subHead('Alla enheter', `${state.items.length} enheter`) + `
      <section class="card flush list">${state.items.map((i) => `
        <div class="item" style="cursor:default"><span class="ic ${i.ItemType === 'Phase' ? 'blue' : i.ItemType === 'Charger' ? 'green' : 'orange'}">${icon(i.ItemType === 'Phase' ? 'meter' : i.ItemType === 'Charger' ? 'charger' : 'sliders')}</span>
          <span class="grow"><div class="t">${esc(i.Name)}</div><div class="d">${esc(label[i.ItemType] || i.ItemType)} · ${esc(i.ItemSubType)}${i.SharedDeviceOwner ? ' · delad med dig' : ''}</div></span>
          <span class="pill ${i.ItemState === 'Active' ? 'ok' : ''}">${i.ItemState === 'Active' ? 'Aktiv' : esc(i.ItemState)}</span></div>`).join('')}</section>
      <p class="small muted" style="margin-top:12px">Nya fysiska enheter läggs till via Perifics mobilapp (kräver Bluetooth). Easee-, Zaptec- och Wallbox-integrationer kan läggas till på <a href="https://appnext.perific.com/app/settings/integrations" target="_blank" rel="noopener">appnext.perific.com</a>.</p>`;
  },

  /* ----- Utseende & elpris ----- */
  async app(main) {
    main.innerHTML = subHead('Utseende & elpris') + `
      <form class="stack" id="f">
        <section class="card">
          <h2>Tema</h2>
          <div class="segmented" role="group" style="margin-top:12px" aria-label="Tema">
            ${[['auto', 'Automatiskt'], ['light', 'Ljust'], ['dark', 'Mörkt']].map(([v, l]) => `<button type="button" data-theme="${v}" aria-pressed="${prefs.theme === v}">${l}</button>`).join('')}
          </div>
        </section>
        <section class="card">
          <h2>Elpris</h2>
          <div class="field" style="margin-top:12px"><label for="ar">Elområde</label>
            <select class="input" id="ar" name="area">${['SE1', 'SE2', 'SE3', 'SE4', 'NO1', 'NO2', 'NO3', 'NO4', 'NO5', 'DK1', 'DK2', 'FI'].map((a) => `<option ${a === prefs.area ? 'selected' : ''}>${a}</option>`).join('')}</select>
            <div class="help">SE1 Luleå · SE2 Sundsvall · SE3 Stockholm · SE4 Malmö</div></div>
          <div class="field"><label for="cu">Valuta</label><select class="input" id="cu" name="currency">${['SEK', 'EUR', 'NOK', 'DKK'].map((c) => `<option ${c === prefs.currency ? 'selected' : ''}>${c}</option>`).join('')}</select></div>
          <label class="row between" style="margin-top:16px"><span><b>Visa priser inkl. moms</b><div class="help">Lägger på 25 % moms på spotpriset.</div></span>${toggle('vat', prefs.vat)}</label>
        </section>
      </form>`;
    const f = main.querySelector('#f');
    f.querySelectorAll('[data-theme]').forEach((b) => b.addEventListener('click', () => {
      prefs.theme = b.dataset.theme; f.querySelectorAll('[data-theme]').forEach((x) => x.setAttribute('aria-pressed', x === b));
    }));
    f.addEventListener('change', (e) => {
      if (e.target.name === 'area') prefs.area = e.target.value;
      if (e.target.name === 'currency') prefs.currency = e.target.value;
      if (e.target.name === 'vat') prefs.vat = e.target.checked;
      state.prices = {};
      toast('Sparat');
    });
  },

  /* ----- Installera ----- */
  async installera(main) {
    const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
    const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
    main.innerHTML = subHead('Lägg till på hemskärmen') + `
      <div class="stack">
        ${standalone ? '<div class="notice">Appen är redan installerad – du kör den från hemskärmen nu.</div>' : ''}
        <section class="card"><h2>iPhone (Safari)</h2>
          <ol class="hint" style="padding-left:20px;line-height:1.8">
            <li>Öppna den här sidan i <b>Safari</b>.</li>
            <li>Tryck på <b>Dela</b>-knappen (fyrkant med pil upp).</li>
            <li>Välj <b>Lägg till på hemskärmen</b> och tryck <b>Lägg till</b>.</li></ol></section>
        <section class="card"><h2>Android (Chrome)</h2>
          <ol class="hint" style="padding-left:20px;line-height:1.8">
            <li>Tryck på menyn <b>⋮</b> uppe till höger.</li>
            <li>Välj <b>Installera app</b> eller <b>Lägg till på startskärmen</b>.</li></ol>
          ${!ios ? '<button class="btn primary block" id="inst" hidden>Installera nu</button>' : ''}</section>
      </div>`;
    const btn = main.querySelector('#inst');
    if (btn && window.__installPrompt) {
      btn.hidden = false;
      btn.addEventListener('click', async () => { window.__installPrompt.prompt(); await window.__installPrompt.userChoice; window.__installPrompt = null; btn.hidden = true; });
    }
  },

  /* ----- Licenser ----- */
  async licenser(main) {
    main.innerHTML = subHead('Licenser') + `<div class="stack" id="b"><div class="card"><div class="empty"><span class="spin"></span></div></div></div>`;
    const b = main.querySelector('#b');
    const draw = async () => {
      let lic = [];
      try { lic = (await Perific.licenses())?.Licenses || []; } catch (e) { toast(e.message, true); }
      b.innerHTML = `
        <section class="card flush list">${lic.length ? lic.map((l) => `
          <div class="item" style="cursor:default;align-items:flex-start"><span class="ic green">${icon('key')}</span><span class="grow">
            <div class="t">${esc(l.Name)}</div><div class="d">${esc(l.Description || '')}</div>
            <div class="d">Aktiverad ${esc((l.ActivationDate || '').slice(0, 10))}${l.ExpirationDate && !l.ExpirationDate.startsWith('21') ? ` · gäller till ${esc(l.ExpirationDate.slice(0, 10))}` : ''}</div></span></div>`).join('') : '<div class="empty">Inga licenser.</div>'}</section>
        <form class="card" id="f"><h2>Aktivera licens</h2>
          <div class="field" style="margin-top:12px"><label for="g">Licenskod</label><input class="input" id="g" name="guid" placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" autocomplete="off" required></div>
          <button class="btn primary block" style="margin-top:14px">Aktivera</button></form>`;
      b.querySelector('#f').addEventListener('submit', async (e) => {
        e.preventDefault(); const g = e.target.guid.value.trim(); if (!g) return;
        await busy(e.target.querySelector('button'), async () => { await Perific.activateLicense(g); toast('Licensen är aktiverad'); draw(); });
      });
    };
    draw();
  },

  /* ----- Konto ----- */
  async konto(main) {
    const u = auth.user || {};
    main.innerHTML = subHead('Konto') + `
      <div class="stack">
        <section class="card"><div class="kv"><span>E-post</span><span>${esc(u.username)}</span></div>
          <div class="kv"><span>Konto skapat</span><span>${esc((u.creationTime || '').slice(0, 10))}</span></div>
          <div class="kv"><span>Användar-id</span><span>${esc(u.id)}</span></div></section>
        <form class="card" id="f"><h2>Byt lösenord</h2>
          <div class="field" style="margin-top:12px"><label for="o">Nuvarande lösenord</label><input class="input" id="o" name="old" type="password" autocomplete="current-password" required></div>
          <div class="field"><label for="n">Nytt lösenord</label><input class="input" id="n" name="new" type="password" autocomplete="new-password" minlength="8" required><div class="help">Minst 8 tecken.</div></div>
          <button class="btn primary block" style="margin-top:14px">Byt lösenord</button></form>
      </div>`;
    main.querySelector('#f').addEventListener('submit', async (e) => {
      e.preventDefault(); const f = e.target;
      if (f.new.value.length < 8) return toast('Lösenordet måste vara minst 8 tecken', true);
      await busy(f.querySelector('button'), async () => {
        await Perific.changePassword({ OldPassword: f.old.value, NewPassword: f.new.value });
        f.reset(); toast('Lösenordet är bytt – logga in igen');
        setTimeout(() => auth.logout(), 1500);
      });
    });
  },
};

async function fillTimezones(sel, current) {
  try {
    const list = await Perific.timezones();
    const zones = [...new Set((list || []).map((z) => (typeof z === 'string' ? z : z.ZoneName || z.Name || z.TimeZone)).filter(Boolean))];
    if (current && !zones.includes(current)) zones.unshift(current);
    if (zones.length) sel.innerHTML = zones.map((z) => `<option ${z === current ? 'selected' : ''}>${esc(z)}</option>`).join('');
  } catch { /* behåll nuvarande */ }
}
export { fillTimezones };
export const hasCap = (name) => (auth.user?.capabilities || []).some((c) => c.name === name);

async function sharePage(main, item) {
  main.innerHTML = subHead('Dela ' + esc(item?.Name || 'enhet'), 'Andra kan se, men inte ändra') + `<div class="stack" id="b"></div>`;
  const b = main.querySelector('#b');
  const draw = async () => {
    b.innerHTML = `<div class="card"><div class="empty"><span class="spin"></span></div></div>`;
    let shares = [];
    try { const r = await Perific.itemShares(item.ItemId); shares = Array.isArray(r) ? r : (r?.Shares || r?.SharedTo || []); } catch (e) { if (e.status !== 204) toast(e.message, true); }
    b.innerHTML = `
      <section class="card flush list">${shares.length ? shares.map((s) => {
        const user = typeof s === 'string' ? s : s.SharedToUsername || s.SharedToUser || s.Username || s.Email;
        return `<div class="item" style="cursor:default"><span class="ic blue">${icon('user')}</span><span class="grow t">${esc(user)}</span><button class="btn danger" data-un="${esc(user)}">Sluta dela</button></div>`;
      }).join('') : '<div class="empty">Enheten är inte delad med någon.</div>'}</section>
      <form class="card" id="f"><h2>Dela med</h2>
        <div class="field" style="margin-top:12px"><label for="em">E-post till Perific-konto</label><input class="input" id="em" name="user" type="email" required></div>
        <button class="btn primary block" style="margin-top:14px">Dela</button></form>`;
    b.querySelector('#f').addEventListener('submit', async (e) => {
      e.preventDefault(); const user = e.target.user.value.trim(); if (!user) return;
      if (!(await confirmSheet('Dela enheten?', `${user} kommer kunna se data från ${item.Name}.`, 'Dela', false))) return;
      try { await Perific.shareItem(item.ItemId, user); toast('Enheten är delad'); draw(); } catch (err) { toast(err.message, true); }
    });
    b.querySelectorAll('[data-un]').forEach((btn) => btn.addEventListener('click', async () => {
      if (!(await confirmSheet('Sluta dela?', `${btn.dataset.un} kommer inte längre se ${item.Name}.`, 'Sluta dela'))) return;
      try { await Perific.unshareItem(item.ItemId, btn.dataset.un); toast('Delningen är borttagen'); draw(); } catch (err) { toast(err.message, true); }
    }));
  };
  draw();
}

window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); window.__installPrompt = e; });
