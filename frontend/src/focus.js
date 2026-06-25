// Region / city focus geometry. Pure helpers used by search.js to spotlight a
// Bundesland or city: build a boundary ring (real OSM border when available,
// convex-hull placeholder otherwise) and its bounds for a camera fit.

const boundaryCache = new Map(); // "field:value" -> rings

export function buildFocusRing(stations, field, value) {
  const ll = [];
  for (const s of stations) if (s[field] === value && s.lon != null && s.lat != null) ll.push([s.lon, s.lat]);
  if (!ll.length) return null;
  let cx = 0, cy = 0;
  ll.forEach((p) => { cx += p[0]; cy += p[1]; });
  cx /= ll.length; cy /= ll.length;
  let minx = 1e9, maxx = -1e9, miny = 1e9, maxy = -1e9;
  ll.forEach((p) => { minx = Math.min(minx, p[0]); maxx = Math.max(maxx, p[0]); miny = Math.min(miny, p[1]); maxy = Math.max(maxy, p[1]); });
  const ext = Math.max(maxx - minx, maxy - miny);
  const margin = Math.max(0.07, ext * 0.13);
  const kx = 1 / Math.max(0.4, Math.cos((cy * Math.PI) / 180));
  const hull = convexHull(ll);
  if (hull.length < 3) {
    const r = Math.max(0.11, ext / 2 + margin);
    const ring = [];
    for (let a = 0; a < 360; a += 18) { const rad = (a * Math.PI) / 180; ring.push([cx + Math.cos(rad) * r * kx, cy + Math.sin(rad) * r]); }
    ring.push(ring[0]);
    return ring;
  }
  const ring = hull.map((p) => {
    const dx = p[0] - cx, dy = p[1] - cy, len = Math.hypot(dx, dy) || 1;
    return [p[0] + (dx / len) * margin * kx, p[1] + (dy / len) * margin];
  });
  ring.push(ring[0]);
  return ring;
}

function convexHull(pts) {
  if (pts.length < 3) return pts.slice();
  pts = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [];
  for (const p of pts) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop(); lower.push(p); }
  const upper = [];
  for (let i = pts.length - 1; i >= 0; i--) { const p = pts[i]; while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop(); upper.push(p); }
  lower.pop(); upper.pop();
  return lower.concat(upper);
}

export async function fetchBoundary(field, value, provForTown) {
  const key = `${field}:${value}`;
  if (boundaryCache.has(key)) return boundaryCache.get(key);
  let q = value + ', Deutschland';
  if (field === 'town') { const p = provForTown.get(value); if (p) q = `${value}, ${p}, Deutschland`; }
  const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&polygon_geojson=1&limit=1&q=${encodeURIComponent(q)}`;
  try {
    const r = await fetch(url, { headers: { Accept: 'application/json' } });
    if (!r.ok) return null;
    const j = await r.json();
    if (!j.length || !j[0].geojson) return null;
    const rings = geojsonToRings(j[0].geojson);
    if (rings) boundaryCache.set(key, rings);
    return rings;
  } catch { return null; }
}

function geojsonToRings(g) {
  const out = [];
  const addPoly = (poly) => poly.forEach((ring) => out.push(ring.map((c) => [c[0], c[1]])));
  if (g.type === 'Polygon') addPoly(g.coordinates);
  else if (g.type === 'MultiPolygon') g.coordinates.forEach(addPoly);
  else return null;
  return out.length ? out : null;
}

export function ringsBounds(rings) {
  let minx = 1e9, maxx = -1e9, miny = 1e9, maxy = -1e9;
  for (const ring of rings) for (const p of ring) {
    minx = Math.min(minx, p[0]); maxx = Math.max(maxx, p[0]);
    miny = Math.min(miny, p[1]); maxy = Math.max(maxy, p[1]);
  }
  if (minx > maxx) return null;
  return [[minx, miny], [maxx, maxy]];
}
