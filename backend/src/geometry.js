// Leg-geometry resolution: turn a directed station pair (from_eva -> to_eva) into
// an oriented, endpoint-snapped coordinate array the client moves a train along.
//
// The authoritative source is db_pair_sections: one row per ordered section on the
// pair's path, with `pair_section_sequence` giving the TRUE order and
// `traversed_geom_wgs84` the clipped per-section geometry. Assembling in sequence
// order (orienting each section to chain onto the previous) avoids the guesswork —
// and the zig-zag / back-and-forth artifacts — of stitching db_pair_paths' jumbled
// MultiLINESTRING parts. Fallbacks: reverse-direction sections, then the
// db_pair_paths straight-line, then a straight line between station coords.
//
// Resolved legs are cached process-wide (geometry is window-independent).
import fs from 'node:fs';
import zlib from 'node:zlib';
import { query, P } from './db.js';
import { SIMPLIFY_TOL } from './config.js';

const legCache = new Map(); // "from|to" -> [lon,lat,...] | null
const LEG_CACHE_MAX = 400_000;

// Preload precomputed leg geometries (built offline by scripts/precompute-legs.mjs)
// into the cache, so window requests do NO spatial work — keeps hosted cold queries
// fast. Returns the number of legs loaded (0 if the file is absent).
export function loadPrecomputedLegs(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return 0;
  const obj = JSON.parse(zlib.gunzipSync(fs.readFileSync(filePath)).toString());
  let n = 0;
  for (const k in obj) {
    legCache.set(k, obj[k]);
    n++;
  }
  return n;
}

// Serialize the currently-cached legs to a gzipped JSON dictionary (used by the
// precompute script after resolving every operated pair).
export function dumpLegCache(filePath) {
  const obj = {};
  for (const [k, v] of legCache) obj[k] = v;
  fs.writeFileSync(filePath, zlib.gzipSync(Buffer.from(JSON.stringify(obj))));
  return Object.keys(obj).length;
}
const SNAP_TOL = 0.02; // ~1.5 km: snap an end onto its station, else add a connector

function sqDist(ax, ay, bx, by) {
  const dx = ax - bx;
  const dy = ay - by;
  return dx * dx + dy * dy;
}

// Rough planar distance in km (longitude scaled by cos lat).
function km(ax, ay, bx, by) {
  const kx = Math.cos(ay * (Math.PI / 180));
  return Math.hypot((bx - ax) * kx, by - ay) * 111.32;
}

// A leg whose assembled length is wildly longer than the straight chord is almost
// certainly a routing artifact (bad section path), not real windy track — drop it
// to a straight line. Threshold sits above genuine windy routes (~2.8x).
function isImplausible(flat) {
  const n = flat.length / 2;
  if (n < 3) return false;
  let len = 0;
  for (let i = 1; i < n; i++) len += km(flat[2 * (i - 1)], flat[2 * (i - 1) + 1], flat[2 * i], flat[2 * i + 1]);
  const chord = km(flat[0], flat[1], flat[2 * (n - 1)], flat[2 * (n - 1) + 1]);
  return len > 12 && len > 3.5 * Math.max(chord, 1);
}

function geojsonToFlat(gj) {
  if (!gj) return null;
  let o;
  try {
    o = JSON.parse(gj);
  } catch {
    return null;
  }
  const out = [];
  const add = (line) => { for (const [lon, lat] of line) out.push(lon, lat); };
  if (o.type === 'LineString') add(o.coordinates);
  else if (o.type === 'MultiLineString') for (const l of o.coordinates) add(l);
  else return null;
  return out.length >= 2 ? out : null;
}

function reversedFlat(p) {
  const n = p.length / 2;
  const out = new Array(p.length);
  for (let i = 0; i < n; i++) {
    out[2 * i] = p[2 * (n - 1 - i)];
    out[2 * i + 1] = p[2 * (n - 1 - i) + 1];
  }
  return out;
}

// Chain ordered section pieces into one flat path: each piece is appended to the
// running tail, flipped if its far end is the one nearest the tail.
function assembleSections(pieces) {
  let chain = null;
  for (let piece of pieces) {
    if (!piece || piece.length < 4) continue;
    if (!chain) {
      chain = piece.slice();
      continue;
    }
    const tx = chain[chain.length - 2];
    const ty = chain[chain.length - 1];
    const n = piece.length / 2;
    const dStart = sqDist(piece[0], piece[1], tx, ty);
    const dEnd = sqDist(piece[2 * (n - 1)], piece[2 * (n - 1) + 1], tx, ty);
    if (dEnd < dStart) piece = reversedFlat(piece);
    const skip = piece[0] === tx && piece[1] === ty ? 2 : 0; // drop duplicate joint
    for (let i = skip; i < piece.length; i++) chain.push(piece[i]);
  }
  return chain;
}

// Closest point on the polyline to a target: returns the segment-start vertex
// index and the projected point. Distances use a cos(lat) scale so they are metric.
function closestOnPath(flat, target) {
  const n = flat.length / 2;
  const kx = Math.cos(target[1] * (Math.PI / 180));
  let best = Infinity;
  let bi = 0;
  let bpt = [flat[0], flat[1]];
  for (let i = 0; i < n - 1; i++) {
    const ax = flat[2 * i];
    const ay = flat[2 * i + 1];
    const bx = flat[2 * i + 2];
    const by = flat[2 * i + 3];
    const dx = (bx - ax) * kx;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let t = len2 > 0 ? (((target[0] - ax) * kx) * dx + (target[1] - ay) * dy) / len2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const px = ax + (bx - ax) * t;
    const py = ay + (by - ay) * t;
    const ex = (target[0] - px) * kx;
    const ey = target[1] - py;
    const d = ex * ex + ey * ey;
    if (d < best) { best = d; bi = i; bpt = [px, py]; }
  }
  return { i: bi, pt: bpt };
}

// Orient a flat path from->to, then TRIM it to the span between the closest
// approaches to the from/to stations (dropping any overshoot beyond a station —
// the cause of the ~180° end reversals), and snap the trimmed ends to the stations.
function orientAndSnap(flat, from, to) {
  if (!flat || flat.length < 4) return null;
  let n = flat.length / 2;
  if (from) {
    const dHead = sqDist(flat[0], flat[1], from[0], from[1]);
    const dTail = sqDist(flat[2 * (n - 1)], flat[2 * (n - 1) + 1], from[0], from[1]);
    if (dTail < dHead) flat = reversedFlat(flat);
  }
  if (from && to) {
    const cf = closestOnPath(flat, from);
    const ct = closestOnPath(flat, to);
    // If the from-approach sits after the to-approach the path is backwards; flip.
    let lo = cf.i;
    let hi = ct.i;
    if (lo > hi) { flat = reversedFlat(flat); n = flat.length / 2; const cf2 = closestOnPath(flat, from); const ct2 = closestOnPath(flat, to); lo = cf2.i; hi = ct2.i; }
    const out = [from[0], from[1]];
    for (let v = lo + 1; v <= hi; v++) out.push(flat[2 * v], flat[2 * v + 1]); // interior on-track vertices
    out.push(to[0], to[1]);
    flat = out;
  } else {
    if (from) { flat[0] = from[0]; flat[1] = from[1]; }
    if (to) { flat[flat.length - 2] = to[0]; flat[flat.length - 1] = to[1]; }
  }
  flat = despike(flat);
  return flat.map((v) => Math.round(v * 1e5) / 1e5);
}

// Remove internal back-and-forth: drop a vertex when the path turns >120deg there
// (a near-reversal) and both adjacent segments are non-trivial (>200 m), which on
// rail geometry is an assembly artifact, not real track. Endpoints are preserved.
function despike(flat) {
  const TH = -0.5; // cos(120deg)
  for (let pass = 0; pass < 3; pass++) {
    const n = flat.length / 2;
    if (n < 3) break;
    const out = [flat[0], flat[1]];
    let removed = 0;
    for (let i = 1; i < n - 1; i++) {
      const ax = out[out.length - 2];
      const ay = out[out.length - 1];
      const bx = flat[2 * i];
      const by = flat[2 * i + 1];
      const cx = flat[2 * (i + 1)];
      const cy = flat[2 * (i + 1) + 1];
      const v1x = bx - ax, v1y = by - ay, v2x = cx - bx, v2y = cy - by;
      const m1 = Math.hypot(v1x, v1y), m2 = Math.hypot(v2x, v2y);
      const seg1 = m1 * 111.32 * Math.cos(by * (Math.PI / 180));
      const seg2 = m2 * 111.32 * Math.cos(by * (Math.PI / 180));
      if (m1 > 0 && m2 > 0 && (v1x * v2x + v1y * v2y) / (m1 * m2) < TH && seg1 > 0.2 && seg2 > 0.2) {
        removed++;
        continue; // skip the spike vertex
      }
      out.push(bx, by);
    }
    out.push(flat[flat.length - 2], flat[flat.length - 1]);
    flat = out;
    if (!removed) break;
  }
  return flat;
}

function sql(pairs, reversed) {
  // needed(nf,nt) is the requested pair; join sections forward or reversed.
  const values = pairs.map((k) => { const [f, t] = k.split('|'); return `('${f}','${t}')`; }).join(',');
  const on = reversed ? 's.from_eva = n.nt AND s.to_eva = n.nf' : 's.from_eva = n.nf AND s.to_eva = n.nt';
  return `
    WITH needed(nf, nt) AS (VALUES ${values})
    SELECT n.nf, n.nt, s.pair_section_sequence AS seq,
           ST_AsGeoJSON(ST_Simplify(ST_LineMerge(ST_GeomFromText(s.traversed_geom_wgs84)), ${SIMPLIFY_TOL})) AS gj
    FROM needed n JOIN read_parquet('${P.pairSections}') s ON ${on}
    WHERE s.traversed_geom_wgs84 IS NOT NULL
    ORDER BY n.nf, n.nt, s.pair_section_sequence`;
}

// Fetch ordered sections for many pairs and assemble each. reversed=true matches
// (to,from) sections and flips the assembled path back to from->to.
async function assembleFromSections(pairs, reversed) {
  const out = new Map();
  const CHUNK = 2500;
  for (let i = 0; i < pairs.length; i += CHUNK) {
    const chunk = pairs.slice(i, i + CHUNK);
    const rows = await query(sql(chunk, reversed));
    let curKey = null;
    let pieces = [];
    const flush = () => {
      if (curKey && pieces.length) {
        let flat = assembleSections(pieces);
        if (flat && reversed) flat = reversedFlat(flat);
        if (flat) out.set(curKey, flat);
      }
    };
    for (const r of rows) {
      const key = `${r.nf}|${r.nt}`;
      if (key !== curKey) { flush(); curKey = key; pieces = []; }
      const f = geojsonToFlat(r.gj);
      if (f) pieces.push(f);
    }
    flush();
  }
  return out;
}

// Last-resort: db_pair_paths assembled polyline (used mainly for the unresolved
// straight-line fallbacks, which are already a single 2-point line).
async function fromPairPaths(pairs) {
  const out = new Map();
  const CHUNK = 4000;
  for (let i = 0; i < pairs.length; i += CHUNK) {
    const chunk = pairs.slice(i, i + CHUNK);
    const values = chunk.map((k) => { const [f, t] = k.split('|'); return `('${f}','${t}')`; }).join(',');
    const rows = await query(`
      WITH needed(nf, nt) AS (VALUES ${values})
      SELECT n.nf, n.nt,
             ST_AsGeoJSON(ST_Simplify(ST_LineMerge(ST_GeomFromText(f.path_wkt_wgs84)), ${SIMPLIFY_TOL})) AS fwd,
             ST_AsGeoJSON(ST_Simplify(ST_LineMerge(ST_GeomFromText(r.path_wkt_wgs84)), ${SIMPLIFY_TOL})) AS rev
      FROM needed n
      LEFT JOIN read_parquet('${P.pairPaths}') f ON f.from_eva = n.nf AND f.to_eva = n.nt
      LEFT JOIN read_parquet('${P.pairPaths}') r ON r.from_eva = n.nt AND r.to_eva = n.nf`);
    for (const row of rows) {
      const flat = geojsonToFlat(row.fwd) || (geojsonToFlat(row.rev) && reversedFlat(geojsonToFlat(row.rev)));
      if (flat) out.set(`${row.nf}|${row.nt}`, flat);
    }
  }
  return out;
}

export async function resolveLegs(pairs, coords) {
  const result = new Map();
  const misses = [];
  for (const key of pairs) {
    if (legCache.has(key)) result.set(key, legCache.get(key));
    else misses.push(key);
  }
  if (misses.length) {
    const fwd = await assembleFromSections(misses, false);
    const need2 = misses.filter((k) => !fwd.has(k));
    const rev = need2.length ? await assembleFromSections(need2, true) : new Map();
    const need3 = need2.filter((k) => !rev.has(k));
    const pp = need3.length ? await fromPairPaths(need3) : new Map();

    for (const key of misses) {
      const [fStr, tStr] = key.split('|');
      const from = coords.get(Number(fStr)) || null;
      const to = coords.get(Number(tStr)) || null;
      let flat = orientAndSnap(fwd.get(key) || rev.get(key) || pp.get(key) || null, from, to);
      // Replace grossly-implausible routes (and unresolved pairs) with a straight line.
      if (flat && from && to && isImplausible(flat)) flat = null;
      if (!flat && from && to) flat = [from[0], from[1], to[0], to[1]];
      cacheLeg(key, flat);
      result.set(key, flat);
    }
  }
  return result;
}

function cacheLeg(key, val) {
  if (legCache.size >= LEG_CACHE_MAX) legCache.clear();
  legCache.set(key, val);
}
