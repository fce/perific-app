// Tunn klient mot Perifics API (samma API som appnext.perific.com använder).
const BASE = 'https://api.perific.com/';
const STORE_KEY = 'perific.session';
const CRED_KEY = 'perific.creds'; // sparas bara om användaren valt "Kom ihåg mig"

let session = load();
let refreshing = null;
const listeners = new Set();

function load() {
  try { return JSON.parse(localStorage.getItem(STORE_KEY)) || null; } catch { return null; }
}
function save(s) {
  session = s;
  if (s) localStorage.setItem(STORE_KEY, JSON.stringify(s));
  else localStorage.removeItem(STORE_KEY);
  listeners.forEach((fn) => fn(s));
}

export const auth = {
  get user() { return session?.user ?? null; },
  get loggedIn() { return !!session?.token; },
  onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },

  async login(username, password, remember = false) {
    const res = await raw('POST', 'v2/auth/login', { username: username.trim(), password }, { noAuth: true });
    save({ user: res.user, token: res.tokenInfo });
    if (remember) storeCreds(username.trim(), password);
    return res.user;
  },

  get hasSavedLogin() { return !!readCreds(); },

  // Loggar in automatiskt med sparade uppgifter. Returnerar true om det gick.
  async autoLogin() {
    const c = readCreds();
    if (!c) return false;
    try { await this.login(c.u, c.p); return true; }
    catch (e) { if (e.status === 400 || e.status === 401) forgetCreds(); return false; }
  },

  async logout() {
    try { await raw('POST', 'v2/auth/logout', {}); } catch { /* ignoreras */ }
    forgetCreds();
    save(null);
  },

  async ensureFresh() {
    if (!session?.token) throw new AuthError();
    const left = new Date(session.token.validTo).getTime() - Date.now();
    if (left > 60_000) return;
    await this.refresh();
  },

  async refresh() {
    if (refreshing) return refreshing;
    refreshing = (async () => {
      try {
        const t = session.token;
        const res = await raw('POST', 'v2/auth/refresh', { token: t.token, refreshToken: t.refreshToken }, { noAuth: true, bearer: t.token });
        save({ user: res.user, token: res.tokenInfo });
      } catch (e) {
        // Refresh-token ogiltigt → försök logga in igen med sparade uppgifter.
        const c = readCreds();
        if (c) {
          try {
            const res = await raw('POST', 'v2/auth/login', { username: c.u, password: c.p }, { noAuth: true });
            save({ user: res.user, token: res.tokenInfo });
            return;
          } catch { /* faller igenom */ }
        }
        save(null);
        throw new AuthError();
      } finally {
        refreshing = null;
      }
    })();
    return refreshing;
  },
};

function readCreds() {
  try { const c = JSON.parse(atob(localStorage.getItem(CRED_KEY) || '')); return c?.u && c?.p ? c : null; } catch { return null; }
}
function storeCreds(u, p) {
  localStorage.setItem(CRED_KEY, btoa(JSON.stringify({ u, p })));
  // Spara även i webbläsarens/telefonens lösenordshanterare där det stöds (Chrome/Android).
  if (window.PasswordCredential) {
    try { navigator.credentials.store(new PasswordCredential({ id: u, password: p, name: u })); } catch { /* valfritt */ }
  }
}
function forgetCreds() { localStorage.removeItem(CRED_KEY); }

export class AuthError extends Error { constructor() { super('Du behöver logga in igen'); this.auth = true; } }
export class ApiError extends Error {
  constructor(status, body) {
    let msg = `Fel ${status}`;
    try { const j = JSON.parse(body); msg = j.ErrorMessage || j.message || j.title || msg; } catch { if (body && body.length < 200) msg = body; }
    super(msg); this.status = status; this.body = body;
  }
}

async function raw(method, path, body, opts = {}) {
  const url = path.startsWith('http') ? path : BASE + path;
  const headers = { Accept: 'application/json, text/plain, */*' };
  const isV2 = path.startsWith('v2/');
  if (!opts.noAuth && session?.token) {
    if (isV2) headers.Authorization = `Bearer ${session.token.token}`;
    else headers['X-Authorization'] = session.token.token;
  }
  if (opts.bearer) headers.Authorization = `Bearer ${opts.bearer}`;
  let payload;
  if (body instanceof FormData) payload = body;
  else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = typeof body === 'string' ? body : JSON.stringify(body);
  }
  const r = await fetch(url, { method, headers, body: payload });
  const text = await r.text();
  if (r.status === 401 && !opts.noAuth) throw Object.assign(new AuthError(), { retry: true });
  if (!r.ok) throw new ApiError(r.status, text);
  if (!text) return null;
  try { return JSON.parse(text.replace(/\0/g, '')); } catch { return text; }
}

export async function api(method, path, body) {
  await auth.ensureFresh();
  try {
    return await raw(method, path, body);
  } catch (e) {
    if (e.retry) { await auth.refresh(); return raw(method, path, body); }
    throw e;
  }
}

/* ---------- Domänanrop ---------- */
export const Perific = {
  overview: () => api('GET', 'getaccountoverview'),
  latestPackets: () => api('PUT', 'getlatestpackets', { IncludeSharedItems: true }),
  phaseHours: (itemId, start, end, tz) =>
    api('PUT', 'getphasedata', { ItemId: itemId, StartTime: start, EndTime: end, Resolution: 'Hour', GroupBy: 'Day', TimeZone: tz }),
  spotPrices: (area, currency, from, to) =>
    api('PUT', 'getspotprices', { dateFrom: from, dateTo: to, area, currency, quarterly: false }),

  // Easee-laddbox
  chargerState: (id) => api('GET', `easeehome/getchargerstate/${id}`),
  chargerConfig: (id) => api('GET', `easeehome/getchargerconfig/${id}`),
  chargePlan: (id) => api('GET', `easeehome/getbasicchargeplan/${id}`),
  setChargePlan: (id, plan) => api('POST', 'easeehome/setbasicchargeplan', { chargerId: id, basicChargePlan: { id, ...plan } }),
  startCharging: (id, userId) => api('POST', 'easeehome/startcharging', { ChargerId: id, UserId: userId }),
  stopCharging: (id) => api('POST', 'easeehome/stopcharging', { ChargerId: id }),
  pauseCharging: (id) => api('POST', 'easeehome/pausecharging', { ChargerId: id }),
  resumeCharging: (id) => api('POST', 'easeehome/resumecharging', { ChargerId: id }),
  setCableLock: (id, locked) => api('PUT', 'easeehome/setlockstate', { ChargerId: id, IsLocked: locked }),
  setAuthorization: (id, required) => api('POST', 'easeehome/setauthorization', { ChargerId: id, AuthorizationRequired: required }),
  rfidTags: (id) => api('GET', `easeehome/getrfidtags/${id}`),
  addRfid: (id, rfid, name, userId) => api('POST', 'easeehome/addrfidtag', { ChargerId: id, Rfid: rfid, UserId: userId, Name: name }),
  updateRfid: (id, rfid, name, userId) => api('PUT', 'easeehome/updaterfidtag', { ChargerId: id, Rfid: rfid, UserId: userId, Name: name }),
  deleteRfid: (id, rfid) => api('PUT', 'easeehome/deleterfidtag', { Rfid: rfid, ChargerId: id }),

  // Laddstyrning (rapportör)
  reporters: () => api('GET', 'getreporterssettingsforuser'),
  reporter: (id) => api('POST', 'getreportersettings', { ReporterId: id }),
  // Objekt i UserSettings/Settings skickas som JSON-strängar (precis som originalappen).
  saveEaseeReporter: (body) => {
    const b = { ...body };
    for (const k of ['UserSettings', 'Settings']) if (b[k] && typeof b[k] !== 'string') b[k] = JSON.stringify(b[k]);
    return api('POST', 'easeehome/addupdateeaseereporter', b);
  },
  priceSchemaSettings: (id) => api('PUT', 'getreporterpriceschemasettings', { ItemId: id }),
  setPriceSchemaSettings: (id, params) => api('PUT', 'setreporterpriceschemasettings', { ItemId: id, Parameters: JSON.stringify(params) }),
  calculatePriceSchemas: (id) => api('POST', 'calculatepriceschemas', { ReporterIds: [id] }),
  priceSchemas: (id) => api('PUT', 'getreporterpriceschemas', { ItemId: id }),
  manualSchemas: (id) => api('PUT', 'getreporterschemas', { ItemId: id }),
  setReporterSchemas: (id, hex) => api('PUT', 'setreporterschemas', { ItemId: id, Parameters: JSON.stringify({ Channel0: Array(7).fill(hex) }) }),
  setReporterSchemaSettings: (id) => api('PUT', 'setreporterschemasettings', { ItemId: id, Parameters: JSON.stringify({ Channels: [{ WeekSchemas: [{ Mo: 0, Tu: 0, We: 0, Th: 0, Fr: 0, Sa: 0, Su: 0 }, { Mo: 0, Tu: 0, We: 0, Th: 0, Fr: 0, Sa: 0, Su: 0 }], YearSchema: Array(52).fill(0) }] }) }),

  // Enheter
  setItemName: (itemId, name) => { const f = new FormData(); f.append('ItemId', itemId); f.append('Name', name); return api('PUT', 'setitemname', f); },
  setTimezone: (itemId, tz) => api('PUT', 'settimezone', { ItemId: itemId, TimeZone: tz }),
  timezones: () => api('GET', 'gettimezones/true'),
  itemShares: (itemId) => api('PUT', 'getitemshares', { ItemId: itemId }),
  shareItem: (itemId, user) => api('PUT', 'shareitem', { ItemId: itemId, ShareToUser: user }),
  unshareItem: (itemId, user) => api('PUT', 'unshareitem', { ItemId: itemId, SharedToUser: user }),

  // Konto
  licenses: () => api('GET', 'getuserlicenses'),
  activateLicense: (guid) => api('PUT', 'activateuserlicense', { Guid: guid }),
  alarms: () => api('PUT', 'getalarms'),
  saveAlarmSettings: (body) => api('PUT', 'addupdatealarmsettings', body),
  saveOfflineAlarms: (list) => api('PUT', 'addupdateofflinealarm', { OfflineAlarms: list }),
  changePassword: (body) => api('PUT', 'changepassword', body),
};
