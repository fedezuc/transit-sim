import './style.css';
import './views.css';
import { Sim } from './sim.js';
import { Renderer } from './render.js';
import { fetchWindow, fetchNetwork, fetchStations, fetchRun } from './api.js';
import { buildLegend, renderDetail, buildHistogram, updateHistogram } from './ui.js';
import { berlinToUTC, fmtBerlinClock, fmtBerlinDate } from './timez.js';
import { delayColor, delayCss } from './colors.js';
import { initSearch } from './search.js';
import { Overlays } from './overlays.js';

// DB delay-cause families (codes match the dataset crosswalk).
const CAUSES = {
  0: { l: 'Other / unknown', c: '#8a93a8' }, 1: { l: 'Operations & capacity', c: '#5b8cff' },
  2: { l: 'Infrastructure fault', c: '#e8590c' }, 3: { l: 'External', c: '#b07cff' },
  4: { l: 'Construction', c: '#f0a020' }, 5: { l: 'Vehicle / technical', c: '#e34db0' },
  6: { l: 'Staff', c: '#2bb3a3' }, 7: { l: 'Weather', c: '#4aa3df' }, 8: { l: 'Info / other', c: '#9aa7c4' },
};

const $ = (id) => document.getElementById(id);
const els = {
  date: $('in-date'), time: $('in-time'), dur: $('in-dur'), load: $('btn-load'),
  play: $('btn-play'), scrub: $('scrub'), speed: $('in-speed'),
  clock: $('clock'), clockDate: $('clock-date'), active: $('count-active'),
  delayed: $('count-delayed'), punct: $('count-punct'), hist: $('hist'),
  status: $('status'), typeWrap: $('type-filters'), tooltip: $('tooltip'),
  ticks: $('ticks'), detail: $('detail'), detailBody: $('detail-body'), detailClose: $('detail-close'),
  theme: $('btn-theme'), labels: $('toggle-labels'), tStations: $('toggle-stations'),
  tConstruction: $('toggle-construction'), tDisruptions: $('toggle-disruptions'), tWeather: $('toggle-weather'),
  ovCounts: $('ov-counts'), railToggle: $('rail-toggle'), rail: $('rail'),
  placeInput: $('focus-input'), placePop: $('focus-pop'), placeClear: $('focus-clear'), placeNote: $('focus-note'),
  trainInput: $('train-input'), trainPop: $('train-pop'), trainClear: $('train-clear'), trainHint: $('train-hint'),
};
buildLegend($('legend'));
buildHistogram(els.hist);

// --- Theme -------------------------------------------------------------------
const THEME_KEY = 'tr-theme';
function initialTheme() {
  const saved = localStorage.getItem(THEME_KEY);
  if (saved === 'light' || saved === 'dark') return saved;
  return window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}
let theme = initialTheme();
function applyThemeDom(mode) {
  if (mode === 'light') document.documentElement.dataset.theme = 'light';
  else delete document.documentElement.dataset.theme;
  if (els.theme) els.theme.textContent = mode === 'light' ? '☀' : '☾';
}
applyThemeDom(theme);
function toggleTheme() {
  theme = theme === 'light' ? 'dark' : 'light';
  applyThemeDom(theme);
  if (renderer) renderer.setTheme(theme);
  localStorage.setItem(THEME_KEY, theme);
}

// --- State -------------------------------------------------------------------
const sim = new Sim();
let renderer;
let overlays;
let search;
let stationsRich = [];
let clock = 0;
let dur = 3600;
let playing = false;
let speed = 60;
let lastTs = null;
let enabledTypes = readTypes();
let selected = null;
let lastPanel = 0;
const scratch = [0, 0];

function readWindow() {
  const [Y, Mo, D] = els.date.value.split('-').map(Number);
  const [H, Mi] = els.time.value.split(':').map(Number);
  const start = berlinToUTC(Y, Mo, D, H, Mi);
  const end = new Date(start.getTime() + Number(els.dur.value) * 60000);
  return { fromISO: start.toISOString(), toISO: end.toISOString() };
}
function readTypes() {
  const set = new Set();
  els.typeWrap.querySelectorAll('input[type=checkbox]').forEach((c) => c.checked && set.add(c.value));
  return set;
}
function setStatus(msg, isErr = false) {
  els.status.textContent = msg;
  els.status.classList.toggle('err', isErr);
}
function paintScrub() {
  els.scrub.style.setProperty('--p', `${dur ? (Number(els.scrub.value) / dur) * 100 : 0}%`);
}

async function loadWindow() {
  const { fromISO, toISO } = readWindow();
  setStatus('loading window…');
  els.load.disabled = true;
  playing = false;
  setPlayIcon();
  try {
    const t = performance.now();
    const data = await fetchWindow(fromISO, toISO, null);
    sim.load(data);
    dur = data.window.dur;
    clock = 0;
    els.scrub.max = dur;
    els.scrub.value = 0;
    renderer.setRoutes(data.legs);
    buildTicks();
    paintScrub();
    clearSelection();
    const n = (x) => Number(x).toLocaleString('en-US');
    const base = `${n(data.stats.active)} trains · ${n(data.stats.legs)} legs`;
    setStatus(import.meta.env.DEV ? `${base} · ${(performance.now() - t) | 0}ms` : base);
    renderFrame();
    if (overlays) overlays.setDate(els.date.value);
    if (search && search.refreshTrainHint) search.refreshTrainHint();
  } catch (e) {
    setStatus('error: ' + e.message, true);
  } finally {
    els.load.disabled = false;
  }
}

function renderFrame() {
  if (!sim.data) return;
  const { count, delayed, punctual, buckets } = sim.frame(clock, enabledTypes);
  renderer.setTrains(sim.positions, sim.colors, sim.radii, count, sim.renderList);
  const nowEpoch = sim.t0Epoch + clock;
  els.clock.textContent = fmtBerlinClock(nowEpoch);
  els.clockDate.textContent = fmtBerlinDate(nowEpoch);
  els.active.textContent = count.toLocaleString('en-US');
  els.delayed.textContent = delayed.toLocaleString('en-US');
  els.punct.textContent = count ? `${Math.round((100 * punctual) / count)}%` : '—';
  updateHistogram(els.hist, buckets);
  if (selected) updateSelected(nowEpoch);
}

function buildTicks() {
  if (!els.ticks) return;
  const t0 = sim.t0Epoch;
  els.ticks.innerHTML = '';
  const stepMin = dur <= 3600 ? 15 : dur <= 7200 ? 30 : 60;
  const step = stepMin * 60;
  const first = Math.ceil(t0 / step) * step;
  for (let e = first; e <= t0 + dur; e += step) {
    const rel = e - t0;
    const tick = document.createElement('span');
    tick.className = 'tick';
    tick.style.left = `${(rel / dur) * 100}%`;
    tick.textContent = fmtBerlinClock(e).slice(0, 5);
    els.ticks.appendChild(tick);
  }
}

let tipRaf = 0;
function showTooltip(train, info) {
  if (!train || !info) { els.tooltip.classList.add('hidden'); return; }
  if (tipRaf) return;
  tipRaf = requestAnimationFrame(() => {
    tipRaf = 0;
    const d = train._delay;
    const dl = d == null ? '' : d <= 0 ? 'on time' : `+${d} min`;
    els.tooltip.innerHTML =
      `<b>${train.nm || train.k}</b>` +
      `<span class="tip-route">${train.o || '?'} → ${train.d || '?'}</span>` +
      `<span class="tip-delay" style="color:${delayCss(d)}">${dl}</span>`;
    els.tooltip.style.left = `${info.x + 14}px`;
    els.tooltip.style.top = `${info.y + 14}px`;
    els.tooltip.classList.remove('hidden');
  });
}

function tick(ts) {
  if (playing && sim.data) {
    if (lastTs != null) {
      clock = Math.min(dur, clock + ((ts - lastTs) / 1000) * speed);
      els.scrub.value = clock;
      paintScrub();
      renderFrame();
      if (clock >= dur) { playing = false; setPlayIcon(); }
    }
  }
  lastTs = ts;
  requestAnimationFrame(tick);
}

// --- Train selection ---------------------------------------------------------
async function selectTrain(train) {
  if (!train) return clearSelection();
  selected = { train, run: null, route: buildRoute(train), color: delayColor(train._delay || 0) };
  els.detail.classList.remove('hidden');
  els.detailBody.innerHTML = `<div class="d-name">${train.nm || train.k}</div><div class="d-route">loading…</div>`;
  updateSelected(sim.t0Epoch + clock);
  const [tt, ...rest] = train.k.split('|');
  const w = sim.data && sim.data.window;
  try {
    const run = await fetchRun(tt, rest.join('|'), w ? { from: w.t0_iso, to: w.t1_iso } : null);
    if (selected && selected.train === train) {
      selected.run = run;
      lastPanel = 0;
      updateSelected(sim.t0Epoch + clock);
    }
  } catch (e) { /* keep lightweight header */ }
}

function buildRoute(tr) {
  const pts = [];
  let last = null;
  const push = (x, y) => { if (!last || x !== last[0] || y !== last[1]) { last = [x, y]; pts.push(last); } };
  for (const s of tr.seg) {
    if (s[0] === 1) {
      const c = sim.data.legs[s[3]];
      for (let i = 0; i < c.length; i += 2) push(c[i], c[i + 1]);
    } else { const r = s[3]; push(tr.pts[r * 2], tr.pts[r * 2 + 1]); }
  }
  return pts;
}

function updateSelected(nowEpoch) {
  if (!selected) return;
  const tr = selected.train;
  const inWindow = clock >= tr.t0 && clock <= tr.t1;
  let marker = null;
  let liveDelay = null;
  if (inWindow) {
    liveDelay = sim.locate(tr, clock, scratch);
    marker = [scratch[0], scratch[1]];
    selected.color = delayColor(liveDelay ?? 0);
  }
  renderer.setSelected(selected.route, marker, selected.color);
  if (selected.run) {
    const now = performance.now();
    if (now - lastPanel > 333 || !playing) {
      lastPanel = now;
      renderDetail(els.detailBody, selected.run, nowEpoch, inWindow ? liveDelay : selected.run.header?.final_delay_min);
    }
  }
}

function clearSelection() {
  selected = null;
  els.detail.classList.add('hidden');
  if (renderer) renderer.setSelected(null, null, null);
}

function jumpToTrain(tr) {
  if (!tr) return;
  clock = Math.max(0, Math.min(dur, tr.t0));
  els.scrub.value = clock;
  paintScrub();
  renderFrame();
  selectTrain(tr);
  const p = [0, 0];
  sim.locate(tr, Math.max(tr.t0, Math.min(tr.t1, clock)), p);
  if (p[0]) renderer.map.flyTo({ center: [p[0], p[1]], zoom: Math.max(renderer.map.getZoom(), 8), duration: 700 });
}

// --- Feature click (station / disruption / construction / weather) -----------
function fmtDT(epoch) { return `${fmtBerlinDate(epoch)} ${fmtBerlinClock(epoch).slice(0, 5)}`; }
function fmtK(n) { return n >= 1000 ? (n / 1000).toFixed(n >= 10000 ? 0 : 1) + 'k' : String(n); }
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

function causeRows(title, rows, valFmt) {
  if (!rows.length) return '';
  const maxc = Math.max(1, ...rows.map((r) => r.bar));
  return `<div class="d-section">${title}</div>` + rows.map((r) =>
    `<div class="st-cause"><span class="st-dot" style="background:${r.color}"></span>` +
    `<span class="st-cl">${esc(r.label)}</span>` +
    `<span class="st-bar"><i style="width:${Math.round((r.bar / maxc) * 100)}%;background:${r.color}"></i></span>` +
    `<span class="st-cn">${valFmt(r)}</span></div>`).join('');
}

function stationCard(o) {
  const stat = (v, l) => `<div class="st-cell"><b>${v}</b><span>${l}</span></div>`;
  const avgPill = `<b style="color:${delayCss(o.avg)}">${(o.avg ?? 0).toFixed(1)}</b>`;
  const rows = (o.cz && o.cz.b ? o.cz.b.slice(0, 5) : []).map((b) => {
    const c = CAUSES[b[0]] || CAUSES[0];
    return { color: c.c, label: c.l, bar: b[1], count: b[1], avg: +b[2] };
  });
  const causes = causeRows('Top delay causes', rows, (r) => `${fmtK(r.count)} · +${r.avg.toFixed(1)}m`);
  const loc = [o.town, o.prov].filter(Boolean).join(' · ');
  return `<div class="d-name">${esc(o.name)}</div>` +
    `<div class="d-route">${esc(loc)}${o.eva ? ` · EVA ${esc(o.eva)}` : ''}${o.cat != null ? ` · cat ${o.cat}` : ''}</div>` +
    `<div class="st-grid">${stat(avgPill, 'avg delay (min)')}${stat((o.pct6 ?? 0) + '%', 'late ≥6 min')}` +
    `${stat((o.pct15 ?? 0) + '%', 'late ≥15 min')}${stat(fmtK(o.n || 0), 'stops observed')}</div>${causes}`;
}

// Aggregated delay stats for a focused Bundesland / city.
function showRegion(field, value) {
  if (!field) { clearSelection(); return; }
  if (!stationsRich.length) return;
  const list = stationsRich.filter((s) => s[field] === value);
  if (!list.length) return;
  selected = null;
  renderer.setSelected(null, null, null);

  let totN = 0, wAvg = 0, wP6 = 0, wP15 = 0;
  const causeAgg = {};
  for (const s of list) {
    const n = s.n || 0; totN += n; wAvg += (s.avg || 0) * n; wP6 += (s.pct6 || 0) * n; wP15 += (s.pct15 || 0) * n;
    if (s.cz && s.cz.b) for (const b of s.cz.b) {
      const a = causeAgg[b[0]] || (causeAgg[b[0]] = { count: 0, wsum: 0 });
      a.count += b[1]; a.wsum += b[2] * b[1];
    }
  }
  const avg = totN ? wAvg / totN : 0, p6 = totN ? wP6 / totN : 0, p15 = totN ? wP15 / totN : 0;
  const stat = (v, l) => `<div class="st-cell"><b>${v}</b><span>${l}</span></div>`;

  const causeRowsData = Object.entries(causeAgg).map(([c, a]) => {
    const cc = CAUSES[c] || CAUSES[0];
    return { color: cc.c, label: cc.l, bar: a.count, count: a.count, avg: a.count ? a.wsum / a.count : 0 };
  }).sort((x, y) => y.count - x.count).slice(0, 5);
  const causes = causeRows('Top delay causes (region)', causeRowsData, (r) => `${fmtK(r.count)} · +${r.avg.toFixed(1)}m`);

  const worstData = list.filter((s) => (s.n || 0) >= 1000).sort((a, b) => b.avg - a.avg).slice(0, 6)
    .map((s) => ({ color: delayCss(s.avg), label: s.name, bar: s.avg, avg: s.avg }));
  const worst = causeRows('Most delay-prone stations', worstData, (r) => `${r.avg.toFixed(1)}m`);

  const kindLabel = field === 'prov' ? 'Bundesland' : 'City';
  els.detailBody.innerHTML =
    `<div class="d-name">${esc(value)}</div>` +
    `<div class="d-route">${kindLabel} · ${list.length} stations in view</div>` +
    `<div class="st-grid">` +
      `<div class="st-cell"><b style="color:${delayCss(avg)}">${avg.toFixed(1)}</b><span>avg delay (min)</span></div>` +
      stat(p6.toFixed(1) + '%', 'late ≥6 min') +
      stat(p15.toFixed(1) + '%', 'late ≥15 min') +
      stat(fmtK(totN), 'stops observed') +
    `</div>${causes}${worst}`;
  els.detail.classList.remove('hidden');
}

function showFeature(type, o) {
  selected = null;
  renderer.setSelected(null, null, null);
  let html = '';
  if (type === 'station') html = stationCard(o);
  else if (type === 'disruption') {
    const sev = o.r === 'SCHWER' ? 'severe' : o.r === 'MITTEL' ? 'medium' : 'light';
    const col = o.r === 'SCHWER' ? '#e12d2d' : o.r === 'MITTEL' ? '#f08c00' : '#ebc83c';
    html = `<div class="d-name">⚠ Disruption</div>` +
      `<div class="d-route">${esc(o.c || '')}${o.sc ? ' · ' + esc(o.sc) : ''}</div>` +
      `<div class="d-delay">Restriction <span class="d-pill" style="background:${col}">${sev}</span></div>` +
      (o.st ? `<div class="d-delay">Near · <b>${esc(o.st)}</b></div>` : '') +
      `<div class="d-delay">${fmtDT(o.s)} → ${fmtDT(o.e)}</div>` +
      (o.m ? `<div class="d-section">Message</div><div class="d-stops" style="white-space:normal">${esc(o.m)}</div>` : '');
  } else if (type === 'construction') {
    html = `<div class="d-name">🚧 Construction</div>` +
      `<div class="d-route">${esc(o.wt || '')}</div>` +
      `<div class="d-delay">Impact · <b>${esc(o.im || '—')}</b> · severe restriction</div>` +
      `<div class="d-delay">${esc(o.fr || '')}${o.to && o.to !== o.fr ? ' → ' + esc(o.to) : ''}</div>` +
      `<div class="d-delay">${fmtDT(o.s)} → ${fmtDT(o.e)}</div>`;
  } else if (type === 'weather') {
    html = `<div class="d-name">🌡 Weather</div>` +
      `<div class="d-route">${esc(o.name || '')}</div>` +
      `<div class="d-delay">Mean temp · <b>${o.t != null ? o.t + ' °C' : '—'}</b></div>` +
      `<div class="d-delay">Precipitation · <b>${o.precip != null ? o.precip + ' mm' : '—'}</b></div>` +
      (o.snow ? `<div class="d-delay">Snow depth · <b>${o.snow} cm</b></div>` : '');
  }
  els.detailBody.innerHTML = html;
  els.detail.classList.remove('hidden');
}

// --- Transport ---------------------------------------------------------------
function setPlayIcon() { els.play.textContent = playing ? '❚❚' : '▶'; }
function togglePlay() {
  if (!sim.data) return;
  if (clock >= dur) clock = 0;
  playing = !playing;
  lastTs = null;
  setPlayIcon();
}

// --- Wiring ------------------------------------------------------------------
els.load.addEventListener('click', loadWindow);
els.play.addEventListener('click', togglePlay);
els.scrub.addEventListener('input', () => { clock = Number(els.scrub.value); paintScrub(); renderFrame(); });
els.speed.addEventListener('change', () => (speed = Number(els.speed.value)));
els.typeWrap.addEventListener('change', () => { enabledTypes = readTypes(); renderFrame(); });
els.detailClose.addEventListener('click', clearSelection);
els.theme.addEventListener('click', toggleTheme);
if (els.labels) els.labels.addEventListener('change', () => renderer.setLabelsEnabled(els.labels.checked));
if (els.tStations) els.tStations.addEventListener('change', () => renderer.setStationsRich(els.tStations.checked ? stationsRich : null));
if (els.date) els.date.addEventListener('change', () => { if (overlays) overlays.setDate(els.date.value); });
if (els.tConstruction) els.tConstruction.addEventListener('change', () => overlays.toggle('construction', els.tConstruction.checked));
if (els.tDisruptions) els.tDisruptions.addEventListener('change', () => overlays.toggle('disruptions', els.tDisruptions.checked));
if (els.tWeather) els.tWeather.addEventListener('change', () => overlays.toggle('weather', els.tWeather.checked));
if (els.railToggle) els.railToggle.addEventListener('click', () => {
  document.body.classList.toggle('rail-open');
  setTimeout(() => { try { renderer.map.resize(); } catch {} }, 260);
});
window.addEventListener('keydown', (e) => {
  if (e.code === 'Space' && sim.data && e.target.tagName !== 'INPUT') { e.preventDefault(); togglePlay(); }
});

// --- Boot --------------------------------------------------------------------
renderer = new Renderer('map', {
  onPick: (train) => selectTrain(train),
  onHover: (train, info) => showTooltip(train, info),
  onFeature: (type, obj) => showFeature(type, obj),
  theme,
});

overlays = new Overlays(renderer);
overlays.onCounts = (c) => {
  if (els.ovCounts) els.ovCounts.textContent =
    `${c.disruptions} disruptions · ${c.construction} sites · ${c.weather} stations`;
};

window.__mapApp = { onShowMap: () => { try { renderer.map.resize(); } catch { /* not ready */ } } };

if (import.meta.env.DEV) {
  window.__app = {
    get sim() { return sim; },
    get selected() { return selected; },
    get map() { return renderer.map; },
    pickFirstActive: () => { const tr = sim.renderList && sim.renderList[0]; if (tr) selectTrain(tr); return tr ? tr.k : null; },
  };
}

(async () => {
  fetchNetwork().then((net) => renderer.setNetwork(net)).catch((e) => setStatus('network load failed: ' + e.message, true));
  fetchStations().then((st) => renderer.setStations(st)).catch(() => {});
  fetch('data/stations.json').then((r) => (r.ok ? r.json() : [])).then((list) => {
    stationsRich = list || [];
    if (!els.tStations || els.tStations.checked) renderer.setStationsRich(stationsRich);
    initSearch({
      renderer, map: renderer.map, stations: stationsRich,
      place: { input: els.placeInput, pop: els.placePop, clear: els.placeClear, note: els.placeNote },
      train: { input: els.trainInput, pop: els.trainPop, clear: els.trainClear, hint: els.trainHint },
      getTrains: () => (sim.data ? sim.data.trains : []),
      onTrainPick: (tr) => jumpToTrain(tr),
      onRegion: (field, value) => showRegion(field, value),
    }).then((s) => { search = s; if (search.refreshTrainHint) search.refreshTrainHint(); }).catch(() => {});
  }).catch(() => {});
  await loadWindow();
})();
requestAnimationFrame(tick);
