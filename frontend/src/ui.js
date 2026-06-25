// DOM helpers: the colour legend, live delay histogram, and click-to-inspect panel.
import { delayCss, legendStops } from './colors.js';
import { fmtBerlinHM } from './timez.js';

export function buildLegend(el) {
  const stops = legendStops();
  const bar = stops.map((s) => `<i style="background:${delayCss(s.d)}"></i>`).join('');
  el.innerHTML = `<span>early</span><div class="bar">${bar}</div><span>late</span>`;
}

// Live delay histogram. Buckets match Sim.frame(): [<=0, 1-2, 3-5, 6-10, 11-20, >=21].
const HIST_REPS = [-1, 1.5, 4, 8, 15, 30];
const HIST_LABELS = ['≤0', '1', '3', '6', '11', '20+'];
export function buildHistogram(el) {
  if (!el) return;
  el.innerHTML = HIST_REPS.map(
    (d, i) =>
      `<div class="hbar" title="${HIST_LABELS[i]} min"><i style="background:${delayCss(d)}"></i><span class="hval">0</span></div>`,
  ).join('');
}
export function updateHistogram(el, buckets) {
  if (!el || !buckets) return;
  const max = Math.max(1, ...buckets);
  const bars = el.querySelectorAll('.hbar');
  for (let i = 0; i < bars.length; i++) {
    const v = buckets[i] || 0;
    bars[i].querySelector('i').style.height = `${Math.max(2, (v / max) * 100)}%`;
    bars[i].querySelector('.hval').textContent = v;
  }
}

function delayLabel(min) {
  if (min == null) return '—';
  if (min <= 0) return `${min === 0 ? 'on time' : `${min}m`}`;
  return `+${min}m`;
}

// Render one run's timeline. `nowEpoch` highlights the current position; `liveDelay`
// is the train's interpolated delay from the animation.
export function renderDetail(bodyEl, run, nowEpoch, liveDelay) {
  const h = run.header || {};
  const stops = run.stops || [];

  // Upcoming stop = first whose effective real time is still ahead of the clock.
  let nextIdx = stops.findIndex((s) => {
    const t = s.arr_real_s ?? s.dep_real_s;
    return t != null && t >= nowEpoch;
  });
  if (nextIdx < 0) nextIdx = stops.length - 1;
  const next = stops[nextIdx];

  const pill = `<span class="d-pill" style="background:${delayCss(liveDelay)}">${delayLabel(liveDelay)}</span>`;
  const lineTxt = h.line ? `${h.line} · ` : '';

  const rows = stops
    .map((s, i) => {
      const t = s.dep_real_s ?? s.arr_real_s ?? s.dep_plan_s ?? s.arr_plan_s;
      const time = t != null ? fmtBerlinHM(t) : '··:··';
      const cancelled = s.is_cancelled;
      const dl = cancelled
        ? '<span class="d-cancel">cancelled</span>'
        : `<span class="dl" style="color:${delayCss(s.delay_min)}">${delayLabel(s.delay_min)}</span>`;
      const cause = s.section_cause_en
        ? `<div class="d-cause">⚠ ${s.section_cause_en}</div>`
        : '';
      const cls = i === nextIdx ? 'd-stop now' : 'd-stop';
      const plat = s.departure_real_platform || s.arrival_real_platform;
      const platTxt = plat ? ` · pl. ${plat}` : '';
      return `<div class="${cls}"><span class="t">${time}</span><span>${s.station_name}${platTxt}${cause}</span>${dl}</div>`;
    })
    .join('');

  bodyEl.innerHTML = `
    <div class="d-name">${h.train_name || run.run_id}</div>
    <div class="d-route">${lineTxt}${h.origin_name || '?'} → ${h.dest_name || '?'}</div>
    <div class="d-delay">Current delay ${pill}</div>
    <div class="d-delay">Next stop · <b>${next ? next.station_name : '—'}</b>${
      next && (next.arr_real_s ?? next.dep_real_s) ? ' at ' + fmtBerlinHM(next.arr_real_s ?? next.dep_real_s) : ''
    }</div>
    <div class="d-section">Timeline (${stops.length} stops)</div>
    <div class="d-stops">${rows}</div>
  `;
}
