// Search combos (webapp-style): a place search (Bundesland / city / station) that
// spotlights or flies to the pick, and a train search over the loaded replay
// window. Picking a region/city also emits onRegion so the app can show a
// regional delay summary.
import { buildFocusRing, fetchBoundary, ringsBounds } from './focus.js';

export async function initSearch(opts) {
  const { renderer, map } = opts;
  let stations = opts.stations || [];
  if (!stations.length) {
    try {
      const r = await fetch('data/stations.json');
      if (r.ok) stations = await r.json();
    } catch { /* place search degrades gracefully */ }
  }

  // ---- place index: regions, cities, stations ----
  const provTotals = new Map();
  const townTotals = new Map();
  const provForTown = new Map();
  for (const s of stations) {
    if (s.prov) provTotals.set(s.prov, (provTotals.get(s.prov) || 0) + (s.n || 1));
    if (s.town) {
      townTotals.set(s.town, (townTotals.get(s.town) || 0) + (s.n || 1));
      if (s.prov && !provForTown.has(s.town)) provForTown.set(s.town, s.prov);
    }
  }
  const places = [];
  for (const p of [...provTotals.keys()].sort()) places.push({ kind: 'region', label: p, sub: 'Bundesland', field: 'prov', value: p });
  for (const [t] of [...townTotals.entries()].sort((a, b) => b[1] - a[1])) places.push({ kind: 'city', label: t, sub: 'City · ' + (provForTown.get(t) || ''), field: 'town', value: t });
  for (const s of stations) places.push({ kind: 'station', label: s.name, sub: 'Station' + (s.town ? ' · ' + s.town : ''), lon: s.lon, lat: s.lat });

  const emitRegion = (field, value, kind) => { if (opts.onRegion) opts.onRegion(field, value, kind); };

  // ---- place combo ----
  const P = opts.place;
  function searchPlaces(q) {
    q = q.trim().toLowerCase();
    if (!q) return [];
    const starts = [], has = [];
    for (const it of places) {
      const l = it.label.toLowerCase();
      if (l.startsWith(q)) starts.push(it);
      else if (l.includes(q)) has.push(it);
      if (starts.length >= 40) break;
    }
    const rank = { region: 0, city: 1, station: 2 };
    return starts.concat(has).sort((a, b) => rank[a.kind] - rank[b.kind]).slice(0, 24);
  }
  async function pickPlace(it) {
    setText(P.input, it.label);
    hidePop(P.pop);
    if (it.kind === 'station') {
      renderer.clearFocus();
      emitRegion(null);
      map.flyTo({ center: [it.lon, it.lat], zoom: 10.5, duration: 800 });
      note(P.note, it.label);
      return;
    }
    note(P.note, `focusing ${it.value}…`);
    const ring = buildFocusRing(stations, it.field, it.value);
    if (ring) { renderer.setFocus([ring]); fit(map, ringsBounds([ring])); }
    emitRegion(it.field, it.value, it.kind); // regional stats from the placeholder onwards
    const rings = await fetchBoundary(it.field, it.value, provForTown);
    if (rings) { renderer.setFocus(rings); fit(map, ringsBounds(rings)); }
    note(P.note, '');
  }
  wireCombo(P, (q) => searchPlaces(q), pickPlace, () => { renderer.clearFocus(); note(P.note, ''); emitRegion(null); });

  // ---- train combo ----
  const T = opts.train;
  function searchTrains(q) {
    const trains = (opts.getTrains && opts.getTrains()) || [];
    q = q.trim().toLowerCase();
    if (!q || !trains.length) return [];
    const qd = q.replace(/\s+/g, ''); // despaced so "RE3" matches "RE 3"
    const out = [];
    for (const tr of trains) {
      const nm = (tr.nm || '').toLowerCase();
      const ln = (tr.ln || '').toLowerCase();
      if (nm.includes(q) || ln.includes(q) || nm.replace(/\s+/g, '').includes(qd) || ln.replace(/\s+/g, '').includes(qd)) {
        out.push({ label: tr.nm || tr.k, sub: `${tr.o || '?'} → ${tr.d || '?'}`, train: tr });
        if (out.length >= 40) break;
      }
    }
    return out.sort((a, b) => a.label.localeCompare(b.label)).slice(0, 24);
  }
  function pickTrain(it) {
    setText(T.input, it.label);
    hidePop(T.pop);
    if (opts.onTrainPick) opts.onTrainPick(it.train);
  }
  wireCombo(T, (q) => searchTrains(q), pickTrain, () => {});
  if (T.hint) {
    const upd = () => {
      const n = ((opts.getTrains && opts.getTrains()) || []).length;
      T.hint.textContent = n ? `${n.toLocaleString()} in window` : 'load a window';
    };
    upd();
    opts.onWindowLoaded = upd;
  }
  return { refreshTrainHint: () => opts.onWindowLoaded && opts.onWindowLoaded() };
}

// ---- generic combo wiring ----
function wireCombo(els, search, pick, onClear) {
  if (!els.input) return;
  let results = [];
  function render(q) {
    results = search(q);
    if (!results.length) { hidePop(els.pop); return; }
    els.pop.innerHTML = results.map((it, i) =>
      `<div class="combo-row" data-i="${i}"><span class="cr-label">${esc(it.label)}</span><span class="cr-sub">${esc(it.sub || '')}</span></div>`).join('');
    els.pop.hidden = false;
    els.pop.querySelectorAll('.combo-row').forEach((row) => {
      row.addEventListener('mousedown', (e) => { e.preventDefault(); pick(results[Number(row.dataset.i)]); });
    });
  }
  els.input.addEventListener('input', () => { toggleClear(els, els.input.value); render(els.input.value); });
  els.input.addEventListener('focus', () => { if (els.input.value) render(els.input.value); });
  els.input.addEventListener('blur', () => setTimeout(() => hidePop(els.pop), 150));
  els.input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && results.length) { e.preventDefault(); pick(results[0]); }
    else if (e.key === 'Escape') hidePop(els.pop);
  });
  if (els.clear) els.clear.addEventListener('click', () => {
    els.input.value = '';
    toggleClear(els, '');
    hidePop(els.pop);
    onClear();
  });
}

function fit(map, b) { if (b) map.fitBounds(b, { padding: { top: 80, bottom: 60, left: 60, right: 60 }, maxZoom: 9.5, duration: 850 }); }
function hidePop(pop) { if (pop) pop.hidden = true; }
function setText(input, v) { if (input) input.value = v; }
function note(el, msg) { if (el) el.textContent = msg || ''; }
function toggleClear(els, v) { if (els.clear) els.clear.hidden = !v; }
function esc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
