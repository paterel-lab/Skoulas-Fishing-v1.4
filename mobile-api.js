/* Skoulas RC9 — «server μέσα στο κινητό».
 * Αντικαθιστά τον Python server (server_v25_trends.py, diary_api.py, environmental_engine_v1/v2.py,
 * emodnet_bathy.py, coast_local.py, species_data.py) για την εφαρμογή Android.
 * Απαντά στις ίδιες κλήσεις fetch('/api/...') με τους ίδιους ελέγχους και τα ίδια μηνύματα σφάλματος.
 * Τα δεδομένα αποθηκεύονται στο κινητό (IndexedDB) αντί για SQLite. Αρχικά δεδομένα: seed.json.
 */
(function () {
  'use strict';
  const realFetch = window.fetch.bind(window);
  const isDict = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  const isNum = v => typeof v === 'number' && !Number.isNaN(v);
  const nowSec = () => Date.now() / 1000;
  const isoNow = () => new Date().toISOString();
  const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); }));
  const isDigits = v => v !== null && v !== undefined && /^\d+$/.test(String(v));
  class ApiError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
  const bad = msg => new ApiError(400, msg);

  // ------------------------------------------------------------------ αποθήκευση (IndexedDB)
  const DB_NAME = 'skoulas-rc9', STORE = 'kv';
  function idb() {
    return new Promise((res, rej) => {
      const r = indexedDB.open(DB_NAME, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE);
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    });
  }
  let dbp = null;
  const kvGet = async k => { dbp = dbp || idb(); const d = await dbp; return new Promise((res, rej) => { const q = d.transaction(STORE).objectStore(STORE).get(k); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); }); };
  const kvPut = async (k, v) => { dbp = dbp || idb(); const d = await dbp; return new Promise((res, rej) => { const t = d.transaction(STORE, 'readwrite'); t.objectStore(STORE).put(v, k); t.oncomplete = () => res(); t.onerror = () => rej(t.error); }); };

  // Πίνακες σε μνήμη· «rid» = σειρά εισαγωγής (όπως το rowid της SQLite)
  let T = null; // {rid, spots:[], gear:[], sessions:[], catches:[]}
  let SPECIES = [], LITERATURE = {};
  let ready = (async () => {
    const seed = await realFetch('seed.json').then(r => r.json());
    SPECIES = seed.species || []; LITERATURE = seed.literature || {};
    let t = null;
    try { t = await kvGet('tables'); } catch (_) { t = null; }
    if (!t) {
      let rid = 0;
      t = { rid: 0, spots: [], gear: [], sessions: [], catches: [] };
      for (const s of seed.spots || []) t.spots.push({ ...s, rid: ++rid });
      for (const g of seed.gear || []) t.gear.push({ ...g, rid: ++rid });
      for (const s of seed.sessions || []) t.sessions.push({ ...s, rid: ++rid });
      for (const c of seed.catches || []) t.catches.push({ ...c, rid: ++rid });
      t.rid = rid;
      await kvPut('tables', t);
    }
    T = t;
  })();
  let writeChain = Promise.resolve();
  // Συναλλαγή: δουλεύει σε αντίγραφο και αποθηκεύει μόνο αν όλα πέτυχαν
  async function tx(fn) {
    const run = async () => {
      const work = structuredClone(T);
      const out = await fn(work);
      await kvPut('tables', work);
      T = work;
      return out;
    };
    const p = writeChain.then(run, run);
    writeChain = p.catch(() => {});
    return p;
  }
  const nextRid = t => ++t.rid;

  // ------------------------------------------------------------------ ψαρότοποι (server_v25_trends.py)
  function distanceM(lat1, lng1, lat2, lng2) {
    const p = Math.PI / 180;
    const a = Math.sin((lat2 - lat1) * p / 2) ** 2 + Math.cos(lat1 * p) * Math.cos(lat2 * p) * Math.sin((lng2 - lng1) * p / 2) ** 2;
    return 6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }
  function validCoord(lat, lng) { return isNum(lat) && isNum(lng) && isFinite(lat) && isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180; }
  function validateAltOverrides(value, mainLat, mainLng) {
    if (value === null || value === undefined) return null;
    if (!Array.isArray(value) || value.length > 2) throw bad('Μη έγκυρες διορθώσεις A1/A2');
    const out = [];
    for (const item of value) {
      if (item === null) { out.push(null); continue; }
      if (!isDict(item)) throw bad('Μη έγκυρη διόρθωση A1/A2');
      const lat = item.lat, lng = item.lng;
      if (!validCoord(lat, lng)) throw bad('Μη έγκυρες συντεταγμένες A1/A2');
      if (distanceM(mainLat, mainLng, lat, lng) > 2000) throw bad('Το A' + (out.length + 1) + ' απέχει πάνω από 2000 m από το Κύριο στίγμα');
      const saved = item.savedAt;
      out.push({ lat, lng, savedAt: typeof saved === 'string' && saved.length <= 40 ? saved : null });
    }
    return out;
  }
  function validateSpot(data) {
    if (!isDict(data)) throw bad('Αναμένονται στοιχεία ψαρότοπου');
    const name = data.name;
    if (typeof name !== 'string' || !(name.trim().length > 0 && name.trim().length <= 150)) throw bad('Συμπλήρωσε όνομα έως 150 χαρακτήρες');
    const lat = 'lat' in data ? data.lat : data.latitude;
    const lng = 'lng' in data ? data.lng : data.longitude;
    if (!validCoord(lat, lng)) throw bad('Μη έγκυρες συντεταγμένες');
    const r = { ...data };
    r.name = name.trim(); r.lat = lat; r.lng = lng;
    delete r.latitude; delete r.longitude;
    if ('alternativeOverrides' in r) r.alternativeOverrides = validateAltOverrides(r.alternativeOverrides, lat, lng);
    return r;
  }
  function toApi(s) {
    let item; try { item = JSON.parse(s.raw); if (!isDict(item)) item = {}; } catch (_) { item = {}; }
    return Object.assign(item, { id: isDigits(s.legacy_id) ? parseInt(s.legacy_id, 10) : s.id, name: s.name, lat: s.lat, lng: s.lng });
  }
  const findSpot = (t, key) => t.spots.find(s => s.id === String(key) || s.legacy_id === String(key));
  async function spotsApi(method, key, body) {
    if (method === 'GET') {
      if (key !== null) throw new ApiError(404, 'Δεν βρέθηκε η διαδρομή');
      return [200, T.spots.slice().sort((a, b) => a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0).map(toApi)];
    }
    if (method === 'POST') {
      if (key !== null) throw new ApiError(404, 'Δεν βρέθηκε η διαδρομή');
      const data = validateSpot(readJson(body, 65536));
      return tx(t => {
        const used = new Set(t.spots.map(s => s.legacy_id).filter(isDigits).map(Number));
        let legacy = (used.size ? Math.max(...used) : 0) + 1;
        while (used.has(legacy)) legacy++;
        data.id = legacy;
        t.spots.push({ id: uuid(), legacy_id: String(legacy), name: data.name, lat: data.lat, lng: data.lng, raw: JSON.stringify(data), created_at: isoNow(), rid: nextRid(t) });
        return [201, data];
      });
    }
    if (key === null) throw new ApiError(404, 'Δεν βρέθηκε η διαδρομή');
    if (method === 'PUT') {
      const data = validateSpot(readJson(body, 65536));
      return tx(t => {
        const row = findSpot(t, key);
        if (!row) return [404, { error: 'Δεν βρέθηκε ο ψαρότοπος' }];
        data.id = isDigits(row.legacy_id) ? parseInt(row.legacy_id, 10) : row.id;
        Object.assign(row, { name: data.name, lat: data.lat, lng: data.lng, raw: JSON.stringify(data) });
        return [200, data];
      });
    }
    if (method === 'DELETE') {
      return tx(t => {
        const rows = t.spots.filter(s => s.id === String(key) || s.legacy_id === String(key));
        if (rows.some(r => t.sessions.some(s => s.spot_id === r.id))) return [409, { error: 'Ο ψαρότοπος χρησιμοποιείται σε εξόρμηση' }];
        t.spots = t.spots.filter(s => !rows.includes(s));
        return [rows.length ? 200 : 404, { deleted: !!rows.length }];
      });
    }
    throw new ApiError(404, 'Δεν βρέθηκε η διαδρομή');
  }

  // ------------------------------------------------------------------ εξοπλισμός
  async function gearApi(method, key, body) {
    if (method === 'GET' && key === null) return [200, T.gear.slice().sort((a, b) => a.rid - b.rid).map(g => JSON.parse(g.raw))];
    if (!((method === 'POST' && key === null) || ((method === 'PUT' || method === 'DELETE') && key))) return [404, { error: 'Δεν βρέθηκε η διαδρομή' }];
    let data = null;
    if (method !== 'DELETE') {
      data = readJson(body, 65536);
      if (!isDict(data) || ['tech', 'combo', 'lures', 'targets'].some(k => typeof data[k] !== 'string') || !data.tech.trim() || !data.combo.trim()) throw bad('Μη έγκυρα στοιχεία εξοπλισμού');
    }
    return tx(t => {
      if (method === 'POST') {
        const sid = uuid(); data.id = 'g-' + sid;
        t.gear.push({ id: sid, legacy_id: data.id, technique: data.tech, raw: JSON.stringify(data), rid: nextRid(t) });
        return [201, data];
      }
      const row = t.gear.find(g => g.id === key || g.legacy_id === key);
      if (!row) return [404, { error: 'Δεν βρέθηκε το σετ' }];
      if (method === 'DELETE') { t.gear = t.gear.filter(g => g !== row); return [200, { deleted: true }]; }
      const old = JSON.parse(row.raw); Object.assign(old, data); data = old; data.id = row.legacy_id || row.id;
      row.technique = data.tech; row.raw = JSON.stringify(data);
      return [200, data];
    });
  }

  // ------------------------------------------------------------------ ημερολόγιο (diary_api.py)
  function ident(v) {
    if (!((typeof v === 'string') || (Number.isInteger(v))) || !/^[A-Za-z0-9_-]{1,128}$/.test(String(v))) throw bad('Μη έγκυρο ID');
    return String(v);
  }
  function num(v, lo, hi, name, integer) {
    if (v === null || v === undefined) return null;
    if (typeof v === 'boolean' || !isNum(v) || !(lo <= v && v <= hi) || (integer && !Number.isInteger(v))) throw bad('Μη έγκυρο πεδίο αλιεύματος: ' + name);
    return v;
  }
  function checkCatch(x) {
    const qty = num(x.qty, 1, 999, 'qty', true), length = num(x.lengthCm, 0.1, 300, 'lengthCm');
    num(x.depthM, 0, 200, 'depthM'); num(x.distM, 0, 500, 'distM');
    if (![undefined, null, 'kept', 'released'].includes(x.released)) throw bad('Μη έγκυρο πεδίο αλιεύματος: released');
    if (x.zone !== undefined && x.zone !== null && typeof x.zone !== 'string') throw bad('Μη έγκυρο πεδίο αλιεύματος: zone');
    for (const k of ['obs', 'lureObj']) if (x[k] !== undefined && x[k] !== null && !isDict(x[k])) throw bad('Μη έγκυρο πεδίο αλιεύματος: ' + k);
    const env = x.env;
    if (env !== undefined && env !== null && (!isDict(env) || !isDict(env.items === undefined ? {} : env.items))) throw bad('Μη έγκυρο στιγμιότυπο συνθηκών');
    return [qty === null ? 1 : qty, length];
  }
  const tsOk = v => v === undefined || v === null || (typeof v !== 'boolean' && isNum(v));
  function checkSession(s) {
    for (const e of (Array.isArray(s.efforts) ? s.efforts : [])) {
      if (!isDict(e) || !isDict(e.lure === undefined ? {} : e.lure)) throw bad('Μη έγκυρη προσπάθεια');
      for (const k of ['start', 'end']) if (!tsOk(e[k])) throw bad('Μη έγκυρη προσπάθεια');
    }
    if (s.obs !== undefined && s.obs !== null && !isDict(s.obs)) throw bad('Μη έγκυρες παρατηρήσεις');
    for (const p of (Array.isArray(s.pauses) ? s.pauses : [])) {
      if (!isDict(p) || s.pauses.length > 500) throw bad('Μη έγκυρη παύση');
      for (const k of ['start', 'end']) if (!tsOk(p[k])) throw bad('Μη έγκυρη παύση');
      if (p.reason !== undefined && p.reason !== null && typeof p.reason !== 'string') throw bad('Μη έγκυρη παύση');
    }
    const evs = s.events || [];
    if (!Array.isArray(evs) || evs.length > 2000) throw bad('Μη έγκυρα γεγονότα');
    for (const e of evs) {
      if (!isDict(e) || !['bite', 'lost'].includes(e.type) || typeof e.t === 'boolean' || !isNum(e.t)) throw bad('Μη έγκυρο γεγονός');
      for (const k of ['size', 'cause']) if (e[k] !== undefined && e[k] !== null && typeof e[k] !== 'string') throw bad('Μη έγκυρο γεγονός');
      if (e.sn !== undefined && e.sn !== null && !isDict(e.sn)) throw bad('Μη έγκυρο γεγονός');
    }
    const smp = s.samples || [];
    if (!Array.isArray(smp) || smp.length > 400) throw bad('Μη έγκυρα δείγματα συνθηκών');
    for (const x of smp) if (!isDict(x) || typeof x.t === 'boolean' || !isNum(x.t) || !isDict(x.v === undefined ? {} : x.v)) throw bad('Μη έγκυρο δείγμα συνθηκών');
    const env = s.env0;
    if (env !== undefined && env !== null && (!isDict(env) || !isDict(env.items === undefined ? {} : env.items))) throw bad('Μη έγκυρο στιγμιότυπο συνθηκών');
  }
  function hash(str) { // FNV-1a ×2 (σταθερό αποτύπωμα· ο server χρησιμοποιούσε SHA-256, η λειτουργία είναι ίδια)
    let h1 = 0x811c9dc5, h2 = 0x01000193 ^ str.length;
    for (let i = 0; i < str.length; i++) { const c = str.charCodeAt(i); h1 = Math.imul(h1 ^ c, 16777619); h2 = Math.imul(h2 ^ c, 2246822519); }
    return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0') + str.length.toString(16);
  }
  function diaryState(t) {
    const cmpStart = (a, b) => { // ORDER BY started_at DESC, rowid DESC (NULL τελευταία)
      const x = a.started_at, y = b.started_at;
      if (x !== y) { if (x === null || x === undefined) return 1; if (y === null || y === undefined) return -1; return x < y ? 1 : -1; }
      return b.rid - a.rid;
    };
    const sessions = t.sessions.slice().sort(cmpStart).map(s => JSON.parse(s.raw));
    const catches = t.catches.slice().sort((a, b) => b.rid - a.rid).map(c => JSON.parse(c.raw));
    for (const s of sessions) s.catches = catches.filter(x => String(x.sessionId) === String(s.id));
    const active = sessions.filter(s => !s.endTime);
    const r = { activeSession: active.length ? active[0] : null, completedSessions: sessions.filter(s => s.endTime), catchLog: catches };
    r.revision = hash(JSON.stringify(r));
    return r;
  }
  function diaryWrite(t, d) {
    if (!isDict(d) || !['completedSessions', 'catchLog'].every(k => Array.isArray(d[k]))) throw bad('Μη έγκυρο ημερολόγιο');
    const active = d.activeSession === undefined ? null : d.activeSession;
    const sessions = d.completedSessions.concat(active !== null ? [active] : []);
    const ss = new Map(), cc = new Map();
    for (const s of sessions) {
      const k = ident(s.id);
      const cs = s.catches === undefined ? [] : s.catches;
      if (ss.has(k) || !Array.isArray(cs) || (s !== active && !s.endTime) || (s === active && s.endTime)) throw bad('Μη έγκυρη εξόρμηση');
      checkSession(s); ss.set(k, s);
      for (const x0 of cs) { const x = { ...x0, sessionId: s.id }; cc.set(ident(x.id), x); }
    }
    for (const x of d.catchLog.slice().reverse()) {
      const k = ident(x.id), old = cc.get(k);
      if (old && String(old.sessionId) !== String(x.sessionId)) throw bad('Αντικρουόμενα αλιεύματα');
      cc.set(k, x);
    }
    for (const [k, s] of ss) {
      const spot = findSpot(t, s.spotId);
      const start = isNum(s.startTimestamp) ? new Date(s.startTimestamp).toISOString() : (s.date === undefined ? null : s.date);
      const raw = JSON.stringify({ ...s, catches: [] });
      const ended = s.endTimestamp || (s.endTime ? (s.date || '') + 'T' + s.endTime : null);
      const row = t.sessions.find(x => x.id === k);
      if (row) Object.assign(row, { ended_at: ended, status: s === active ? 'active' : 'completed', raw });
      else t.sessions.push({ id: k, started_at: start, ended_at: ended, status: s === active ? 'active' : 'completed', spot_id: spot ? spot.id : null, raw, rid: nextRid(t) });
    }
    for (const [k, x] of cc) {
      let sid = x.sessionId !== undefined && x.sessionId !== null ? String(x.sessionId) : null;
      if (sid && !ss.has(sid)) sid = null;
      const w = x.grams, species = x.species;
      if (typeof species !== 'string' || !species.trim() || (w !== undefined && w !== null && (!isNum(w) || typeof w === 'boolean' || !(w >= 0 && w <= 100000)))) throw bad('Μη έγκυρο αλίευμα');
      checkCatch(x);
      const row = t.catches.find(c => c.id === k);
      if (row) Object.assign(row, { session_id: sid, species, raw: JSON.stringify(x) });
      else t.catches.push({ id: k, session_id: sid, species, raw: JSON.stringify(x), rid: nextRid(t) });
    }
    t.catches = t.catches.filter(c => cc.has(c.id));
    t.sessions = t.sessions.filter(s => ss.has(s.id));
  }
  async function diaryApi(method, route, body) {
    if (method === 'GET') {
      const d = diaryState(T);
      return [200, route === '/api/diary' ? d : route === '/api/catches' ? d.catchLog : d.completedSessions.concat(d.activeSession ? [d.activeSession] : [])];
    }
    if (method !== 'PUT' || route !== '/api/diary') return [405, { error: 'Χρησιμοποιήστε PUT /api/diary' }];
    const d = readJson(body, 20 * 1024 * 1024);
    return tx(t => {
      const old = diaryState(t);
      if (!isDict(d) || d.revision !== old.revision) return [409, { error: 'Το ημερολόγιο άλλαξε. Ανανεώστε τη σελίδα.' }];
      if (old.activeSession && d.activeSession && String(old.activeSession.id) !== String(d.activeSession.id) && !(d.completedSessions || []).some(s => String(s && s.id) === String(old.activeSession.id)))
        return [409, { error: 'Υπάρχει ήδη ενεργή εξόρμηση. Ανανεώστε τη σελίδα και ολοκληρώστε την πρώτα.' }];
      try { diaryWrite(t, d); } catch (e) { if (e instanceof ApiError) throw e; throw bad(String(e && e.message || e)); }
      return [200, diaryState(t)];
    });
  }

  // ------------------------------------------------------------------ πρόγνωση (environmental_engine_v1/v2.py)
  const SOURCES = {
    weather: ['https://api.open-meteo.com/v1/forecast', { wind_speed_10m: 'km/h', wind_direction_10m: '°', wind_gusts_10m: 'km/h', pressure_msl: 'hPa', temperature_2m: '°C', cloud_cover: '%', precipitation: 'mm', weather_code: 'wmo code' }],
    marine: ['https://marine-api.open-meteo.com/v1/marine', { wave_height: 'm', wave_direction: '°', wave_period: 's', sea_surface_temperature: '°C', ocean_current_velocity: 'km/h', ocean_current_direction: '°', sea_level_height_msl: 'm' }]
  };
  const INTERVAL = { weather: 1800, marine: 3600 };
  const stamp = t => new Date(t * 1000).toISOString().replace('Z', '+00:00');
  function beaufort(v) {
    if (!isFinite(v) || v < 0) throw new Error('Invalid wind speed');
    const b = [1, 6, 12, 20, 29, 39, 50, 62, 75, 89, 103, 118]; let i = 0; while (i < b.length && b[i] <= v) i++; return i;
  }
  const engineSpots = t => t.spots.slice().sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0).map(s => ({ id: s.id, name: s.name, latitude: s.lat, longitude: s.lng }));
  async function omFetch(kind, spots) {
    const [url, fields] = SOURCES[kind];
    const p = new URLSearchParams({ latitude: spots.map(s => s.latitude).join(','), longitude: spots.map(s => s.longitude).join(','), hourly: Object.keys(fields).join(','), forecast_days: '7', timezone: 'GMT', timeformat: 'unixtime', wind_speed_unit: 'kmh' });
    if (kind === 'marine') { p.set('cell_selection', 'sea'); p.set('length_unit', 'metric'); }
    const ctrl = new AbortController(), tm = setTimeout(() => ctrl.abort(), 60000);
    let data;
    try { const r = await realFetch(url + '?' + p.toString(), { signal: ctrl.signal, cache: 'no-store' }); if (!r.ok) throw new Error('HTTP ' + r.status); data = await r.json(); }
    finally { clearTimeout(tm); }
    if (isDict(data)) data = [data];
    if (!Array.isArray(data) || data.length !== spots.length) throw new Error('Unexpected location count');
    return data.map(item => {
      const h = item.hourly, units = item.hourly_units, times = h.time;
      if (times.length !== 168 || times.some(x => !Number.isInteger(x)) || times.some((x, i) => i && x - times[i - 1] !== 3600) || item.utc_offset_seconds !== 0) throw new Error('Invalid UTC hourly timeline');
      const lat = item.latitude, lon = item.longitude;
      if (!(lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180)) throw new Error('Invalid model coordinates');
      const missing = {}, values = {}, accepted = {};
      for (const [key, unit] of Object.entries(fields)) {
        let a = h[key];
        if (!Array.isArray(a) || a.length !== times.length || units[key] !== unit) a = new Array(times.length).fill(null);
        a = a.map(v => isNum(v) && isFinite(v) ? v : null);
        values[key] = a; accepted[key] = unit; missing[key] = a.filter(v => v === null).length;
      }
      return { grid_latitude: lat, grid_longitude: lon, time_utc: times, units: accepted, values, missing, status: Object.values(missing).some(Boolean) ? 'partial' : 'complete' };
    });
  }
  function checkRows(kind, rows, spots, t) {
    if (rows.length !== spots.length) throw new Error('Location count mismatch');
    const fields = SOURCES[kind][1];
    for (const r of rows) {
      const ts = r.time_utc;
      if (ts.length !== 168 || ts.some(x => !Number.isInteger(x)) || ts.some((x, i) => i && x - ts[i - 1] !== 3600) || !(ts[0] <= t && t < ts[ts.length - 1] + 3600)) throw new Error('Invalid or expired timeline');
      if (JSON.stringify(ts) !== JSON.stringify(rows[0].time_utc) || JSON.stringify(r.units) !== JSON.stringify(fields) || r.status !== 'complete' || Object.values(r.missing).some(Boolean)) throw new Error('Incomplete forecast');
      for (const p of Object.keys(fields)) {
        const a = r.values[p];
        if (a.length !== 168 || a.some(v => !isNum(v) || !isFinite(v))) throw new Error('Invalid values: ' + p);
        if ((p.includes('direction') && a.some(v => !(v >= 0 && v <= 360))) || (p === 'cloud_cover' && a.some(v => !(v >= 0 && v <= 100))) || (['wind_speed_10m', 'wind_gusts_10m', 'wave_height', 'wave_period', 'ocean_current_velocity', 'precipitation'].includes(p) && Math.min(...a) < 0)) throw new Error('Invalid range: ' + p);
      }
      if (kind === 'weather') r.derived = { wind_speed_bft: r.values.wind_speed_10m.map(beaufort), wind_gust_equivalent_bft: r.values.wind_gusts_10m.map(beaufort) };
    }
  }
  let envCache = null, envLoaded = false, refreshing = null;
  async function loadEnv() { if (!envLoaded) { try { envCache = (await kvGet('env')) || null; } catch (_) { envCache = null; } envLoaded = true; } return envCache; }
  function refreshEnv(force) {
    if (refreshing) return refreshing;
    refreshing = (async () => {
      await ready; await loadEnv();
      const spots = engineSpots(T); if (!spots.length) throw new Error('Invalid spots');
      let data = { schema_version: 2, source: 'Open-Meteo', data_type: 'model_forecast', spots, datasets: {} };
      if (envCache && envCache.schema_version === 2 && JSON.stringify(envCache.spots) === JSON.stringify(spots)) data = envCache;
      let changed = false;
      for (const [k, interval] of Object.entries(INTERVAL)) {
        const prev = data.datasets[k], age = prev ? nowSec() - prev.fetched_at_epoch : null;
        if (!force && age !== null && age >= 0 && age < interval) continue;
        try {
          const rows = await omFetch(k, spots); checkRows(k, rows, spots, nowSec());
          const f = nowSec(); data.datasets[k] = { fetched_at_epoch: f, fetched_at_utc: stamp(f), rows, last_attempt_utc: stamp(f), last_error: null }; changed = true;
        } catch (e) {
          if (prev) { prev.last_error = String(e && e.message || e); prev.last_attempt_utc = stamp(nowSec()); changed = true; }
        }
      }
      // Διαφορά από τον PC server (ηθελημένη, για το κινητό): αν άλλαξαν οι ψαρότοποι αλλά η λήψη απέτυχε
      // (π.χ. χωρίς σήμα), κρατάμε την τελευταία πρόγνωση αντί να μείνουμε χωρίς δεδομένα.
      if (data !== envCache && envCache && !Object.keys(data.datasets).length) return false;
      if (changed || data !== envCache) { envCache = data; try { await kvPut('env', data); } catch (_) {} }
      return changed;
    })().finally(() => { refreshing = null; });
    return refreshing;
  }
  function refreshDue() {
    if (!envCache) return true;
    return Object.entries(INTERVAL).some(([k, iv]) => { const d = envCache.datasets[k]; return !d || nowSec() - d.fetched_at_epoch >= iv; });
  }
  function kickRefresh() {
    if (refreshing || !refreshDue()) return;
    refreshEnv(false).then(ch => { if (ch && typeof window.envLoad === 'function') setTimeout(() => window.envLoad(), 50); }).catch(() => {});
  }
  async function environmentApi() {
    await loadEnv();
    if (!envCache && navigator.onLine !== false) { // πρώτη φορά: περίμενε λίγο την πρώτη λήψη
      const p = refreshEnv(false).catch(() => {});
      await Promise.race([p, new Promise(r => setTimeout(r, 10000))]);
    } else kickRefresh();
    const data = envCache;
    if (!data || data.schema_version !== 2) return [503, { error: 'Περιβαλλοντικά δεδομένα προσωρινά μη διαθέσιμα' }];
    try {
      const spots = data.spots, current = new Map(T.spots.map(s => [s.id, s])), now = nowSec();
      const result = { schema_version: data.schema_version, source: data.source, data_type: data.data_type, spots: [], datasets: {} };
      spots.forEach((spot, i) => {
        const row = current.get(spot.id);
        if (!row || row.lat !== spot.latitude || row.lng !== spot.longitude) return;
        result.spots.push({ ...spot, name: row.name, api_id: isDigits(row.legacy_id) ? parseInt(row.legacy_id, 10) : row.id, cache_index: i });
      });
      for (const [kind, interval] of Object.entries(INTERVAL)) {
        const ds = data.datasets[kind];
        if (!ds) { result.datasets[kind] = { status: 'UNAVAILABLE', rows: {} }; continue; }
        const rows = ds.rows;
        if (!Array.isArray(rows) || rows.length !== spots.length) throw new Error('Location count mismatch');
        const age = now - ds.fetched_at_epoch, mapped = {};
        for (const s of result.spots) {
          const row = rows[s.cache_index], times = row.time_utc;
          if (!times.length || Object.values(row.values).some(v => v.length !== times.length) || Object.values(row.derived || {}).some(v => v.length !== times.length)) throw new Error('Invalid forecast series');
          mapped[s.id] = row;
        }
        const valid = !!rows.length && rows.every(r => r.time_utc[0] <= now && now < r.time_utc[r.time_utc.length - 1] + 3600);
        const status = !valid ? 'EXPIRED' : (age < 0 || age >= interval || ds.last_error) ? 'STALE' : 'FRESH';
        result.datasets[kind] = { ...ds, rows: mapped, status, age_seconds: Math.round(age * 10) / 10, refresh_failed: !!ds.last_error, forecast_valid_now: valid, refresh_interval_seconds: interval };
      }
      for (const s of result.spots) delete s.cache_index;
      const have = new Set(result.spots.map(s => s.id));
      result.missing_spot_ids = [...current.keys()].filter(k => !have.has(k)).sort();
      return [200, result];
    } catch (_) { return [503, { error: 'Περιβαλλοντικά δεδομένα προσωρινά μη διαθέσιμα' }]; }
  }

  // ------------------------------------------------------------------ βάθος EMODnet (emodnet_bathy.py)
  const CELL = 1 / 960; let bathyMem = null;
  async function bathyApi(q) {
    const lat = parseFloat(q.get('lat')), lng = parseFloat(q.get('lng'));
    if (!isFinite(lat) || !isFinite(lng) || !(lat >= -85 && lat <= 85 && lng >= -180 && lng <= 180)) return [400, { error: 'Invalid coordinates or response' }];
    if (!bathyMem) { try { bathyMem = (await kvGet('bathy')) || {}; } catch (_) { bathyMem = {}; } }
    const now = nowSec(), cell = [Math.floor(lat / CELL), Math.floor(lng / CELL)], key = cell[0] + ',' + cell[1], entry = bathyMem[key];
    const base = { source: 'EMODnet DTM 2024', cell: key, cellSizeM: 115 };
    if (entry && entry.ok && now - entry.t < 30 * 86400) return [200, { ...base, depth: entry.d, status: 'cached', fetchedAt: entry.t }];
    if (entry && !entry.ok && now - entry.t < 60) return [200, { ...base, depth: null, status: 'unavailable', fetchedAt: null }];
    const clat = (cell[0] + .5) * CELL, clng = (cell[1] + .5) * CELL;
    const url = 'https://rest.emodnet-bathymetry.eu/depth_sample?' + new URLSearchParams({ geom: 'POINT(' + clng.toFixed(6) + ' ' + clat.toFixed(6) + ')' });
    let depth, ok = false;
    for (let i = 0; i < 3 && !ok; i++) {
      try {
        const ctrl = new AbortController(), tm = setTimeout(() => ctrl.abort(), 8000);
        const r = await realFetch(url, { signal: ctrl.signal }).finally(() => clearTimeout(tm));
        const d = await r.json();
        if (isDict(d) && 'avg' in d) {
          const v = d.avg;
          if (v === null) { depth = null; ok = true; }
          else if (isNum(v) && isFinite(v)) { depth = v > 0 && v <= 11000 ? v : null; ok = true; }
        }
      } catch (_) {}
      if (!ok && i < 2) await new Promise(r => setTimeout(r, 300 * 2 ** i));
    }
    if (!ok) {
      if (entry && entry.ok) return [200, { ...base, depth: entry.d, status: 'stale', fetchedAt: entry.t }];
      bathyMem[key] = { ok: false, t: now };
      return [200, { ...base, depth: null, status: 'unavailable', fetchedAt: null }];
    }
    bathyMem[key] = { ok: true, d: depth, t: now };
    const keys = Object.keys(bathyMem); if (keys.length > 20000) keys.sort((a, b) => bathyMem[a].t - bathyMem[b].t).slice(0, 2000).forEach(k => delete bathyMem[k]);
    kvPut('bathy', bathyMem).catch(() => {});
    return [200, { ...base, depth, status: 'live', fetchedAt: now }];
  }

  // ------------------------------------------------------------------ ακτογραμμή (coast_local.py)
  let ways = null;
  async function loadWays() {
    if (ways) return ways;
    const data = await realFetch('crete_coast_osm.json').then(r => r.json());
    if (data.remark || !Array.isArray(data.elements)) throw new Error('Incomplete OSM response');
    const out = [];
    for (const e of data.elements) {
      const tags = e.tags || {}, geom = e.geometry || [];
      if (e.type !== 'way' || geom.length < 2) continue;
      if (tags.natural !== 'coastline' && !['pier', 'breakwater', 'groyne'].includes(tags.man_made)) continue;
      out.push([geom.map(p => [Number(p.lat), Number(p.lon)]), !!tags.man_made]);
    }
    if (!out.length) throw new Error('No coastline ways');
    return (ways = out);
  }
  async function coastlineApi(q) {
    try {
      const lat = parseFloat(q.get('lat')), lng = parseFloat(q.get('lng')), radius = parseFloat(q.get('radius'));
      if (![lat, lng, radius].every(isFinite) || !(lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180 && radius >= 1 && radius <= 1000)) throw new Error('Invalid scan');
      const W = await loadWays(), sx = 111195 * Math.cos(lat * Math.PI / 180), sy = 111195, result = [];
      for (const [pts, man] of W) for (let i = 1; i < pts.length; i++) {
        const [a, b] = pts[i - 1], [c, d] = pts[i];
        const x = (b - lng) * sx, y = (a - lat) * sy, u = (d - b) * sx, v = (c - a) * sy, len = Math.hypot(u, v);
        if (!len) continue;
        const t = Math.max(0, Math.min(1, -(x * u + y * v) / (len * len)));
        if (Math.hypot(x + t * u, y + t * v) > radius) continue;
        const lo = Math.max(0, t - radius / len), hi = Math.min(1, t + radius / len), n = Math.max(1, Math.ceil((hi - lo) * len / 12));
        for (let k = 0; k <= n; k++) {
          const qq = lo + (hi - lo) * k / n;
          if (Math.hypot(x + qq * u, y + qq * v) <= radius) result.push({ lat: a + qq * (c - a), lng: b + qq * (d - b), isManMade: man, seaFacingDeg: man ? null : ((Math.atan2(v, -u) * 180 / Math.PI) + 360) % 360, geometrySource: 'OSM local' });
        }
      }
      return [200, { nodes: result, source: 'OpenStreetMap local' }];
    } catch (_) { return [503, { error: 'Local coastline unavailable' }]; }
  }

  // ------------------------------------------------------------------ δρομολόγηση
  function readJson(body, limit) {
    const s = typeof body === 'string' ? body : '';
    const n = new TextEncoder().encode(s).length;
    if (!(n > 0 && n <= limit)) throw bad('Μη έγκυρο μέγεθος');
    try { return JSON.parse(s); } catch (_) { throw bad('Μη έγκυρο JSON'); }
  }
  async function route(method, url, body) {
    await ready;
    const p = url.pathname;
    if (['/api/diary', '/api/sessions', '/api/catches'].includes(p)) return diaryApi(method, p, body);
    if (p === '/api/gear' || p.startsWith('/api/gear/')) return gearApi(method, p.startsWith('/api/gear/') ? decodeURIComponent(p.slice(10)) : null, body);
    if (p === '/api/spots' || p.startsWith('/api/spots/')) return spotsApi(method, p.startsWith('/api/spots/') ? decodeURIComponent(p.slice(11)) : null, body);
    if (method === 'GET') {
      if (p === '/api/environment') return environmentApi();
      if (p === '/api/species') return [200, SPECIES];
      if (p === '/api/species-literature') return [200, LITERATURE];
      if (p === '/api/bathy') return bathyApi(url.searchParams);
      if (p === '/api/coastline') return coastlineApi(url.searchParams);
    }
    return [404, { error: 'Δεν βρέθηκε η διαδρομή' }];
  }
  window.fetch = async function (input, init) {
    let url;
    try { url = new URL(typeof input === 'string' ? input : input.url, location.href); } catch (_) { return realFetch(input, init); }
    if (url.origin !== location.origin || !url.pathname.startsWith('/api/')) return realFetch(input, init);
    const method = ((init && init.method) || (typeof input !== 'string' && input.method) || 'GET').toUpperCase();
    let body = init && init.body;
    if (body === undefined && typeof input !== 'string' && input.text) body = await input.clone().text();
    let status, payload;
    try { [status, payload] = await route(method, url, body); }
    catch (e) { status = e instanceof ApiError ? e.status : 400; payload = { error: String(e && e.message || e) }; }
    return new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
  };
  // Ανανέωση πρόγνωσης: στην εκκίνηση, όταν ξανανοίγει η εφαρμογή και κάθε 5′ (μόνο αν έχει λήξει)
  ready.then(loadEnv).then(kickRefresh).catch(() => {});
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') kickRefresh(); });
  setInterval(kickRefresh, 300000);
  window.SkoulasMobile = { refreshEnv, diaryState: () => diaryState(T), version: 'rc9.2-mobile' };
})();
