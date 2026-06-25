// Precompute the simplified geometry for every operated station pair (both
// directions), so the running service does zero spatial work per request. Output
// is a gzipped JSON dictionary "from|to" -> [lon,lat,...] that the server preloads
// into the leg cache at startup.
//
//   node scripts/precompute-legs.mjs [outFile]
//
// Default outFile: ./legs.json.gz  (upload it to <DATA_ROOT>/legs/legs.json.gz)
import { query, P } from '../src/db.js';
import { resolveLegs, dumpLegCache } from '../src/geometry.js';

const out = process.argv[2] || 'legs.json.gz';

// Station coordinates for snapping / straight-line fallback (8-digit eva -> [lon,lat]).
const coords = new Map();
for (const r of await query(
  `SELECT CAST(eva_nr AS BIGINT) AS e, laenge AS lon, breite AS lat
   FROM read_parquet('${P.stations}') WHERE laenge IS NOT NULL AND breite IS NOT NULL`,
)) {
  coords.set(r.e, [r.lon, r.lat]);
}

// Every operated directed pair + its reverse (db_pair_paths == the operated edges).
const pairSet = new Set();
for (const r of await query(
  `SELECT DISTINCT from_eva, to_eva FROM read_parquet('${P.pairPaths}') WHERE from_eva <> to_eva`,
)) {
  pairSet.add(`${r.from_eva}|${r.to_eva}`);
  pairSet.add(`${r.to_eva}|${r.from_eva}`);
}
const pairs = [...pairSet];
console.log(`resolving ${pairs.length} directed legs…`);

const t = Date.now();
await resolveLegs(pairs, coords); // fills the leg cache
const n = dumpLegCache(out);
console.log(`wrote ${n} legs to ${out} in ${((Date.now() - t) / 1000).toFixed(0)}s`);
process.exit(0);
