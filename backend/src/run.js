// Full timeline for one run, for the click-to-inspect panel: every stop with
// planned/real times, delay, platform and the recorded cause.
import { query, P } from './db.js';
import { monthsForWindow } from './time.js';
import { resolveLegs } from './geometry.js';

function sqlStr(v) {
  return `'${String(v).replace(/'/g, "''")}'`;
}

// Optional `win = { f, t }` (the loaded window's ISO bounds) lets us prune the
// run_stops / runs partitions to the relevant Berlin months instead of scanning
// every month of the traffic_type. We widen by the window helper's own margins,
// so month-boundary runs are never orphaned.
function ymClause(col, win) {
  if (!win) return '';
  const months = monthsForWindow(win.f, win.t).map((m) => `'${m}'`).join(',');
  return months ? `AND ${col} IN (${months})` : '';
}

export async function getRun(trafficType, runId, win = null) {
  const rows = await query(`
    SELECT station_num, eva, station_name,
           epoch(arrival_planned_time)   AS arr_plan_s,
           epoch(arrival_real_time)      AS arr_real_s,
           epoch(departure_planned_time) AS dep_plan_s,
           epoch(departure_real_time)    AS dep_real_s,
           arrival_delay_min, departure_delay_min, delay_min,
           arrival_real_platform, departure_real_platform,
           is_cancelled, is_additional,
           section_cause_en, section_cause_family, primary_cause_en
    FROM read_parquet('${P.runStops}', hive_partitioning=true)
    WHERE traffic_type = ${sqlStr(trafficType)} AND run_id = ${sqlStr(runId)}
      ${ymClause('ym', win)}
    ORDER BY station_num
  `);
  if (!rows.length) return null;

  const header = await query(`
    SELECT train_name, line, origin_name, dest_name,
           epoch(real_start_time) AS start_s, epoch(real_end_time) AS end_s,
           final_delay_min, max_delay_min, num_stops,
           dominant_section_cause_family
    FROM read_parquet('${P.runs}', hive_partitioning=true)
    WHERE traffic_type = ${sqlStr(trafficType)} AND run_id = ${sqlStr(runId)}
      ${ymClause('service_ym', win)}
    LIMIT 1
  `);

  return {
    traffic_type: trafficType,
    run_id: runId,
    header: header[0] || null,
    stops: rows,
    // Full physical route (all legs), independent of any loaded window — so the
    // inspect panel draws the complete path even when most of the journey ran
    // before the window started.
    route: await buildRunRoute(rows),
  };
}

// Assemble the run's complete route as a flat [lon,lat,...] polyline from its
// consecutive stop legs. Leg keys match window.js's format, so the preloaded
// precomputed-leg cache hits and no spatial work is done for typical runs.
async function buildRunRoute(stops) {
  const evaInts = new Set();
  for (const s of stops) if (s.eva != null) evaInts.add(Number(s.eva));
  if (evaInts.size < 2) return null;

  // Coords for snapping / straight-line fallbacks (8-digit eva -> 7-digit eva_nr).
  const coords = new Map();
  const crows = await query(`
    SELECT CAST(eva_nr AS BIGINT) AS eva_int, laenge AS lon, breite AS lat
    FROM read_parquet('${P.stations}')
    WHERE CAST(eva_nr AS BIGINT) IN (${[...evaInts].join(',')})
  `);
  for (const c of crows) if (c.lon != null && c.lat != null) coords.set(c.eva_int, [c.lon, c.lat]);

  const placeable = stops.filter((s) => coords.has(Number(s.eva)));
  if (placeable.length < 2) return null;
  const pairs = [];
  for (let i = 0; i < placeable.length - 1; i++) pairs.push(`${placeable[i].eva}|${placeable[i + 1].eva}`);
  const legGeom = await resolveLegs([...new Set(pairs)], coords);

  const route = [];
  const push = (lon, lat) => {
    if (route.length >= 2 && route[route.length - 2] === lon && route[route.length - 1] === lat) return; // dedupe shared joints
    route.push(lon, lat);
  };
  for (const key of pairs) {
    const leg = legGeom.get(key);
    if (leg && leg.length >= 4) {
      for (let i = 0; i < leg.length; i += 2) push(leg[i], leg[i + 1]);
    } else {
      const [f, t] = key.split('|');
      const a = coords.get(Number(f));
      const b = coords.get(Number(t));
      if (a) push(a[0], a[1]);
      if (b) push(b[0], b[1]);
    }
  }
  return route.length >= 4 ? route : null;
}
