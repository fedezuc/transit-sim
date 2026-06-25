import './style.css';
import { Sim } from './sim.js';
import { Renderer } from './render.js';
import { fetchWindow, fetchNetwork, fetchStations, fetchRun, pingHealth } from './api.js';
import { buildLegend, renderDetail, buildHistogram, updateHistogram } from './ui.js';
import { berlinToUTC, fmtBerlinClock, fmtBerlinDate } from './timez.js';
import { delayColor, delayCss } from './colors.js';

// --- DOM ---------------------------------------------------------------------
const $ = (id) => document.getElementById(id);
const els = {
  date: $('in-date'), time: $('in-time'), dur: $('in-dur'), ctrlStatus: $('ctrl-status'),
  play: $('btn-play'), scrub: $('scrub'), speed: $('in-speed'),
  clock: $('clock'), clockDate: $('clock-date'), active: $('count-active'),
  delayed: $('count-delayed'), punct: $('count-punct'), hist: $('hist'),
  status: $('status'), typeWrap: $('type-filters'), tooltip: $('tooltip'),
  ticks: $('ticks'), detail: $('detail'), detailBody: $('detail-body'), detailClose: $('detail-close'),
  theme: $('btn-theme'),
};
buildLegend($('legend'));
buildHistogram(els.hist);

// --- Theme (dark default; honours saved choice, else OS preference) -----------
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
applyThemeDom(theme); // paint panels in the right palette before first frame
function toggleTheme() {
  theme = theme === 'light' ? 'dark' : 'light';
  applyThemeDom(theme);
  if (renderer) renderer.setTheme(theme);
  localStorage.setItem(THEME_KEY, theme);
}

// --- State -------------------------------------------------------------------
const sim = new Sim();
let renderer;
let clock = 0; // sim seconds since window start
let dur = 3600;
let playing = false;
let speed = 60; // sim seconds per real second
let lastTs = null;
let enabledTypes = readTypes();
let selected = null; // { train, run }
let lastPanel = 0;
const scratch = [0, 0];

// --- Window selection --------------------------------------------------------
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

// Paint the scrubber's filled portion (accent up to the playhead) via a CSS var.
function paintScrub() {
  els.scrub.style.setProperty('--p', `${dur ? (Number(els.scrub.value) / dur) * 100 : 0}%`);
}

// Inline load feedback in the controls panel (replaces the old Load button).
function setLoading(state, msg) {
  // Mirror the load on the play button so it's visible at the centre of attention.
  const busy = state === 'loading' || state === 'waking';
  els.play.classList.toggle('loading', busy);
  els.play.disabled = busy;
  const el = els.ctrlStatus;
  if (!el) return;
  if (!state) {
    el.hidden = true;
    el.classList.remove('err');
    return;
  }
  el.hidden = false;
  el.classList.toggle('err', state === 'error');
  el.querySelector('.ctrl-status-txt').textContent =
    state === 'waking' ? 'Waking the server (cold start)…'
      : state === 'error' ? (msg || 'Load failed')
        : 'Loading…';
}

let loadTimer = 0;
let loadController = null;

// Debounced auto-load: spinning the date/time/window inputs coalesces into one load.
function scheduleLoad() {
  if (!els.date.value || !els.time.value) return; // ignore mid-edit invalid values
  setLoading('loading'); // immediate feedback while the debounce settles
  clearTimeout(loadTimer);
  loadTimer = setTimeout(loadWindow, 400);
}

async function loadWindow() {
  clearTimeout(loadTimer);
  if (!els.date.value || !els.time.value) return setLoading(null);
  const { fromISO, toISO } = readWindow();
  if (loadController) loadController.abort(); // supersede any in-flight load
  loadController = new AbortController();
  const { signal } = loadController;
  playing = false;
  setPlayIcon();
  setLoading('loading');
  // A slow load is almost always a cold-started (scaled-to-zero) backend — say so.
  const wakeTimer = setTimeout(() => setLoading('waking'), 2500);
  try {
    const t = performance.now();
    const data = await fetchWindow(fromISO, toISO, null, signal); // fetch all; filter client-side
    // The previous frame stays on screen until here — no blanking between loads.
    sim.load(data);
    dur = data.window.dur;
    clock = 0;
    els.scrub.max = dur;
    els.scrub.value = 0;
    renderer.setRoutes(data.legs); // the exact rails the active trains run on
    buildTicks();
    paintScrub();
    clearSelection();
    const n = (x) => Number(x).toLocaleString('en-US');
    const base = `${n(data.stats.active)} trains · ${n(data.stats.legs)} legs`;
    setStatus(import.meta.env.DEV ? `${base} · ${(performance.now() - t) | 0}ms` : base);
    setLoading(null);
    renderFrame();
  } catch (e) {
    if (e.name === 'AbortError') return; // superseded by a newer load — keep its state
    setLoading('error', e.message);
  } finally {
    clearTimeout(wakeTimer);
  }
}

// --- Frame -------------------------------------------------------------------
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

// Hour/half-hour tick marks under the scrubber for time orientation.
function buildTicks() {
  if (!els.ticks) return;
  const t0 = sim.t0Epoch;
  els.ticks.innerHTML = '';
  // First tick at the next round 15-min boundary; step by 15/30/60 min by window length.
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
  if (!train || !info) {
    els.tooltip.classList.add('hidden');
    return;
  }
  if (tipRaf) return; // throttle to one update per frame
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
      if (clock >= dur) {
        playing = false;
        setPlayIcon();
      }
    }
  }
  lastTs = ts;
  requestAnimationFrame(tick);
}

// --- Selection / detail ------------------------------------------------------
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
      // Upgrade to the run's full route — buildRoute() only covers in-window legs,
      // so a journey mostly run before the window start would otherwise be partial.
      if (run && run.route && run.route.length >= 4) selected.route = pairsFromFlat(run.route);
      lastPanel = 0;
      updateSelected(sim.t0Epoch + clock);
    }
  } catch (e) {
    /* keep the lightweight header if detail fetch fails */
  }
}

function pairsFromFlat(flat) {
  const out = new Array(flat.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = [flat[i * 2], flat[i * 2 + 1]];
  return out;
}

function buildRoute(tr) {
  const pts = [];
  let last = null;
  const push = (x, y) => {
    if (!last || x !== last[0] || y !== last[1]) {
      last = [x, y];
      pts.push(last);
    }
  };
  for (const s of tr.seg) {
    if (s[0] === 1) {
      const c = sim.data.legs[s[3]];
      for (let i = 0; i < c.length; i += 2) push(c[i], c[i + 1]);
    } else {
      const r = s[3];
      push(tr.pts[r * 2], tr.pts[r * 2 + 1]);
    }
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
    // Use locate()'s own return — tr._delay is only refreshed for trains that
    // pass the type filter, so a filtered-out selection would otherwise freeze.
    liveDelay = sim.locate(tr, clock, scratch);
    marker = [scratch[0], scratch[1]];
    selected.color = delayColor(liveDelay ?? 0);
  }
  renderer.setSelected(selected.route, marker, selected.color);
  // Refresh the timeline panel at most ~3x/s during playback.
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

// --- Transport ---------------------------------------------------------------
function setPlayIcon() {
  els.play.textContent = playing ? '❚❚' : '▶';
}
function togglePlay() {
  if (!sim.data) return;
  if (clock >= dur) clock = 0;
  playing = !playing;
  lastTs = null;
  setPlayIcon();
}

// --- Wiring ------------------------------------------------------------------
// Auto-load when the window selection changes (no Load button).
[els.date, els.time, els.dur].forEach((el) => el.addEventListener('change', scheduleLoad));
els.play.addEventListener('click', togglePlay);
els.scrub.addEventListener('input', () => {
  clock = Number(els.scrub.value);
  paintScrub();
  renderFrame();
});
els.speed.addEventListener('change', () => (speed = Number(els.speed.value)));
els.typeWrap.addEventListener('change', () => {
  enabledTypes = readTypes();
  renderFrame();
});
els.detailClose.addEventListener('click', clearSelection);
els.theme.addEventListener('click', toggleTheme);
window.addEventListener('keydown', (e) => {
  if (e.code === 'Space' && sim.data) {
    e.preventDefault();
    togglePlay();
  }
});

// --- Boot --------------------------------------------------------------------
renderer = new Renderer('map', {
  onPick: (train) => selectTrain(train),
  onHover: (train, info) => showTooltip(train, info),
  theme,
});

// Dev-only hook so the picking/detail flow can be exercised programmatically
// (deck.gl picks happen on the WebGL canvas, not on a selectable DOM element).
if (import.meta.env.DEV) {
  window.__app = {
    get sim() { return sim; },
    get selected() { return selected; },
    get map() { return renderer.map; },
    pickFirstActive: () => {
      const tr = sim.renderList && sim.renderList[0];
      if (tr) selectTrain(tr);
      return tr ? tr.k : null;
    },
  };
}
// Load data immediately — do NOT gate on the map's 'load' event. deck.gl's
// overlay renders the layers whenever the map becomes ready, and a backgrounded
// tab can defer 'load' indefinitely, which would otherwise stall the whole app.
(async () => {
  // Base layers (network + station hubs) load in parallel and don't block the window.
  fetchNetwork().then((net) => renderer.setNetwork(net)).catch((e) => setStatus('network load failed: ' + e.message, true));
  fetchStations().then((st) => renderer.setStations(st)).catch(() => {});
  await loadWindow(); // auto-load the default window so there's motion on first paint
})();
requestAnimationFrame(tick);

// --- Keep-alive --------------------------------------------------------------
// Hold a scale-to-zero backend warm during active use so loads stay fast, but let
// it sleep when the tab is hidden or the user has gone idle (keeps idle cost ~nil).
const KEEPALIVE_MS = 150000; // ping cadence, under Fly's idle auto-stop
const ACTIVE_MS = 8 * 60000; // stop pinging this long after the last interaction
let lastActivity = performance.now();
const markActivity = () => { lastActivity = performance.now(); };
['pointerdown', 'keydown', 'wheel'].forEach((ev) => window.addEventListener(ev, markActivity, { passive: true }));
setInterval(() => {
  if (document.visibilityState !== 'visible') return;
  if (performance.now() - lastActivity > ACTIVE_MS) return;
  pingHealth().catch(() => {});
}, KEEPALIVE_MS);
