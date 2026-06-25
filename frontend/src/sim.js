// Simulation engine. Holds one loaded window and, for any sim clock, computes
// every active train's interpolated position + delay colour into preallocated
// typed arrays (one ScatterplotLayer's worth). Pure CPU; ~7k trains/frame is
// trivial, and keeping it allocation-free per frame keeps playback smooth.
import { delayColor } from './colors.js';

// Cumulative, normalised arc length along a flat [lon,lat,...] polyline. Longitude
// is scaled by cos(lat) so motion is roughly uniform in real distance, not degrees.
function buildCum(coords) {
  const n = coords.length / 2;
  const cum = new Float64Array(n);
  if (n === 0) return cum;
  const latMean = (coords[1] + coords[coords.length - 1]) / 2;
  const kx = Math.cos((latMean * Math.PI) / 180);
  let total = 0;
  for (let i = 1; i < n; i++) {
    const dx = (coords[i * 2] - coords[(i - 1) * 2]) * kx;
    const dy = coords[i * 2 + 1] - coords[(i - 1) * 2 + 1];
    total += Math.hypot(dx, dy);
    cum[i] = total;
  }
  if (total > 0) for (let i = 1; i < n; i++) cum[i] /= total;
  return cum;
}

function pointAt(coords, cum, f, out) {
  const n = cum.length;
  if (n === 0) {
    out[0] = 0;
    out[1] = 0;
    return;
  }
  if (f <= 0) {
    out[0] = coords[0];
    out[1] = coords[1];
    return;
  }
  if (f >= 1) {
    out[0] = coords[(n - 1) * 2];
    out[1] = coords[(n - 1) * 2 + 1];
    return;
  }
  let lo = 0;
  let hi = n - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= f) lo = mid;
    else hi = mid;
  }
  const span = cum[hi] - cum[lo] || 1;
  const t = (f - cum[lo]) / span;
  out[0] = coords[lo * 2] + (coords[hi * 2] - coords[lo * 2]) * t;
  out[1] = coords[lo * 2 + 1] + (coords[hi * 2 + 1] - coords[lo * 2 + 1]) * t;
}

// Delay-bucket lower bounds (minutes): a delay advances to the next bucket once it
// reaches each threshold -> buckets [<=0, 1-2, 3-5, 6-10, 11-20, >=21].
const BUCKETS = [1, 3, 6, 11, 21];

export class Sim {
  constructor() {
    this.data = null;
    this._pt = [0, 0];
  }

  load(windowData) {
    this.data = windowData;
    this.t0Epoch = windowData.window.t0_epoch;
    this.dur = windowData.window.dur;
    this.legCum = windowData.legs.map(buildCum);
    const N = windowData.trains.length;
    this.positions = new Float32Array(Math.max(1, N) * 2);
    this.colors = new Uint8Array(Math.max(1, N) * 4);
    this.radii = new Float32Array(Math.max(1, N));
    this.renderList = new Array(N);
  }

  // Locate train tr at sim clock (seconds since window t0). Returns the shared
  // scratch point's [lon,lat] via out and the active delay.
  locate(tr, clock, out) {
    const seg = tr.seg;
    let lo = 0;
    let hi = seg.length - 1;
    let idx = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (seg[mid][1] <= clock) {
        idx = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    const s = seg[idx];
    const kind = s[0];
    const delay = s[4];
    if (kind === 0) {
      const ref = s[3];
      out[0] = tr.pts[ref * 2];
      out[1] = tr.pts[ref * 2 + 1];
    } else {
      const t0 = s[1];
      const t1 = s[2];
      const f = t1 > t0 ? (clock - t0) / (t1 - t0) : 0;
      const ref = s[3];
      pointAt(this.data.legs[ref], this.legCum[ref], f, out);
    }
    return delay;
  }

  // Fill buffers for the given clock; returns { count, delayed, punctual, buckets }.
  frame(clock, enabledTypes) {
    const pos = this.positions;
    const col = this.colors;
    const rad = this.radii;
    const rl = this.renderList;
    const out = this._pt;
    const buckets = [0, 0, 0, 0, 0, 0];
    let m = 0;
    let delayed = 0;
    for (const tr of this.data.trains) {
      if (clock < tr.t0 || clock > tr.t1) continue;
      if (enabledTypes && !enabledTypes.has(tr.tt)) continue;
      const delay = this.locate(tr, clock, out);
      pos[m * 2] = out[0];
      pos[m * 2 + 1] = out[1];
      const c = delayColor(delay);
      col[m * 4] = c[0];
      col[m * 4 + 1] = c[1];
      col[m * 4 + 2] = c[2];
      col[m * 4 + 3] = 255;
      // Late trains read larger so the eye is drawn to problems, not every dot
      // equally; the on-time majority stays small so dense hubs don't blob.
      rad[m] = delay >= 21 ? 5.4 : delay >= 11 ? 4.4 : delay >= 6 ? 3.5 : 2.6;
      rl[m] = tr;
      tr._delay = delay; // stash for the detail panel / tooltip
      if (delay >= 6) delayed++;
      let b = 0;
      while (b < BUCKETS.length && delay >= BUCKETS[b]) b++;
      buckets[b]++;
      m++;
    }
    return { count: m, delayed, punctual: m - delayed, buckets };
  }
}
