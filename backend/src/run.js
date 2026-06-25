// Full timeline for one run, for the click-to-inspect panel: every stop with
// planned/real times, delay, platform and the recorded cause.
import { query, P } from './db.js';
import { monthsForWindow } from './time.js';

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
  };
}
