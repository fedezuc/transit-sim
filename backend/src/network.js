// The base rail network drawn under the trains. ~33k polylines, simplified once
// and cached (memory + gzipped file on disk) since it never changes per request.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { query, P } from './db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CACHE_DIR = path.resolve(__dirname, '../cache');
const CACHE_FILE = path.join(CACHE_DIR, 'network.json.gz');

const NET_TOL = Number(process.env.NETWORK_SIMPLIFY_TOL || 0.0015);

let memCache = null; // gzipped Buffer ready to serve
let buildInflight = null; // dedupe concurrent cold builds

function flatten(gj) {
  // GeoJSON LineString/MultiLineString -> array of flat [lon,lat,...] lines.
  let obj;
  try {
    obj = JSON.parse(gj);
  } catch {
    return [];
  }
  const lines = [];
  const add = (line) => {
    const flat = [];
    for (const [lon, lat] of line) flat.push(Math.round(lon * 1e5) / 1e5, Math.round(lat * 1e5) / 1e5);
    if (flat.length >= 4) lines.push(flat);
  };
  if (obj.type === 'LineString') add(obj.coordinates);
  else if (obj.type === 'MultiLineString') for (const l of obj.coordinates) add(l);
  return lines;
}

export async function buildNetwork() {
  // Per-line styling attributes: electrified (Oberleitung / Stromschiene — NOT the
  // literal substring 'elektri', which also appears in 'nicht elektrifiziert'),
  // max speed (km/h, parsed from e.g. '160 km/h'), and track count.
  const rows = await query(`
    SELECT ST_AsGeoJSON(ST_Simplify(ST_GeomFromText(wkt_wgs84), ${NET_TOL})) AS gj,
           CASE WHEN elektrifizierung IN ('Oberleitung','Stromschiene') THEN 1 ELSE 0 END AS el,
           coalesce(TRY_CAST(regexp_extract(geschwindigkeit, '(\\d+)', 1) AS INTEGER), 0) AS spd,
           CASE WHEN gleisanzahl = 'zweigleisig' THEN 2
                WHEN gleisanzahl = 'eingleisig' THEN 1 ELSE 0 END AS trk
    FROM read_parquet('${P.network}')
    WHERE wkt_wgs84 IS NOT NULL
  `);
  const lines = [];
  const el = [];
  const spd = [];
  const trk = [];
  for (const r of rows) {
    for (const flat of flatten(r.gj)) {
      lines.push(flat);
      el.push(r.el);
      spd.push(r.spd);
      trk.push(r.trk);
    }
  }
  const json = JSON.stringify({ tol: NET_TOL, count: lines.length, el, spd, trk, lines });
  const gz = zlib.gzipSync(Buffer.from(json), { level: 6 });
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  fs.writeFileSync(CACHE_FILE, gz);
  memCache = gz;
  return gz;
}

// Returns a gzipped Buffer (Content-Encoding: gzip). Concurrent cold callers
// share a single buildNetwork() so the 33k-row simplify only runs once.
export async function getNetworkGz() {
  if (memCache) return memCache;
  if (fs.existsSync(CACHE_FILE)) {
    memCache = fs.readFileSync(CACHE_FILE);
    return memCache;
  }
  if (!buildInflight) buildInflight = buildNetwork().finally(() => (buildInflight = null));
  return buildInflight;
}
