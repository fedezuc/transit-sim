// Major stations for map markers + geographic-orientation labels. Categories 1–3
// (~380 stops) are the Hbf-class hubs; the client decides which to label by zoom.
// Cached in memory (static for the dataset).
import { query, P } from './db.js';

let cache = null;

export async function getStations() {
  if (cache) return cache;
  const rows = await query(`
    SELECT name, station_category AS cat, laenge AS lon, breite AS lat
    FROM read_parquet('${P.stations}')
    WHERE station_category IS NOT NULL AND station_category <= 3
      AND laenge IS NOT NULL AND breite IS NOT NULL
    -- Hbf first within a category so the de-clutter keeps the recognisable main
    -- station of a city (e.g. 'Berlin Hbf' over 'Berlin Gesundbrunnen').
    ORDER BY station_category, (name LIKE '%Hbf%') DESC, name
  `);
  const seen = new Set();
  const stations = [];
  for (const r of rows) {
    // Clean parentheticals ('Berlin Hbf (tief)' -> 'Berlin Hbf') for the label;
    // dedupe identical cleaned names (keeps the highest category, seen first).
    const label = r.name.replace(/\s*\(.*?\)\s*/g, ' ').replace(/\s+/g, ' ').trim();
    const key = `${label}@${Math.round(r.lon * 100)},${Math.round(r.lat * 100)}`;
    if (seen.has(label) || seen.has(key)) continue;
    seen.add(label);
    seen.add(key);
    stations.push({
      name: label,
      cat: r.cat,
      lon: Math.round(r.lon * 1e5) / 1e5,
      lat: Math.round(r.lat * 1e5) / 1e5,
    });
  }
  cache = { count: stations.length, stations };
  return cache;
}
