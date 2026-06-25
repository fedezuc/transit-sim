// Build the animation payload for a time window: every train active in
// [t0, t1], expressed as compact timed segments that reference a shared,
// deduplicated dictionary of track polylines. The client only interpolates.
import { query, P } from './db.js';
import { isoToLiteral, epochSec, monthsForWindow } from './time.js';
import { resolveLegs } from './geometry.js';

const TRAFFIC = ['long_distance', 'regional', 'suburban', 'other'];

// Representative per-stop delay (minutes) used for colouring: the delay carried
// out of the stop, falling back through the available fields.
function stopDelay(s) {
  return s.departure_delay_min ?? s.delay_min ?? s.arrival_delay_min ?? 0;
}

export async function buildWindow(t0Iso, t1Iso, typesFilter) {
  const t0Lit = isoToLiteral(t0Iso);
  const t1Lit = isoToLiteral(t1Iso);
  const t0Epoch = epochSec(t0Iso);
  const months = monthsForWindow(t0Iso, t1Iso).map((m) => `'${m}'`).join(',');

  const typeClause =
    typesFilter && typesFilter.length
      ? `AND traffic_type IN (${typesFilter.map((t) => `'${t}'`).join(',')})`
      : '';

  // 1) Active-run headers (partition-pruned by service_ym + the window overlap).
  const runs = await query(`
    SELECT traffic_type, run_id, train_name, line, origin_name, dest_name,
           final_delay_min, max_delay_min
    FROM read_parquet('${P.runs}', hive_partitioning=true)
    WHERE service_ym IN (${months})
      AND real_start_time <= TIMESTAMPTZ '${t1Lit}'
      AND real_end_time   >= TIMESTAMPTZ '${t0Lit}'
      AND NOT coalesce(is_fully_cancelled, false)
      ${typeClause}
  `);
  const headers = new Map();
  for (const r of runs) headers.set(`${r.traffic_type}|${r.run_id}`, r);

  // 2) Their stop timelines, ordered. Re-deriving the active set inside the query
  //    keeps partition pruning on both sides; the join is small and fast.
  const stops = await query(`
    WITH act AS (
      SELECT traffic_type, run_id
      FROM read_parquet('${P.runs}', hive_partitioning=true)
      WHERE service_ym IN (${months})
        AND real_start_time <= TIMESTAMPTZ '${t1Lit}'
        AND real_end_time   >= TIMESTAMPTZ '${t0Lit}'
        AND NOT coalesce(is_fully_cancelled, false)
        ${typeClause}
    )
    SELECT s.traffic_type, s.run_id, s.station_num, s.eva, s.station_name,
           epoch(s.arrival_real_time)   AS arr_s,
           epoch(s.departure_real_time) AS dep_s,
           s.arrival_delay_min, s.departure_delay_min, s.delay_min
    FROM read_parquet('${P.runStops}', hive_partitioning=true) s
    JOIN act USING (traffic_type, run_id)
    WHERE s.ym IN (${months})
    ORDER BY s.traffic_type, s.run_id, s.station_num
  `);

  // 3) Group stops per run; keep only stops that actually have a real time
  //    (drops cancelled/no-realtime stops). Collect evas + consecutive legs.
  const byRun = new Map();
  const evaInts = new Set();
  const legPairs = new Set();
  for (const s of stops) {
    if (s.arr_s == null && s.dep_s == null) continue; // unusable stop
    const key = `${s.traffic_type}|${s.run_id}`;
    if (!byRun.has(key)) byRun.set(key, []);
    byRun.get(key).push(s);
    evaInts.add(Number(s.eva));
  }
  for (const [, list] of byRun) {
    for (let i = 0; i < list.length - 1; i++) {
      legPairs.add(`${list[i].eva}|${list[i + 1].eva}`);
    }
  }

  // 4) Station coordinates for snapping + fallbacks (8-digit eva -> 7-digit eva_nr).
  const coords = new Map();
  if (evaInts.size) {
    const evaList = [...evaInts].join(',');
    const crows = await query(`
      SELECT CAST(eva_nr AS BIGINT) AS eva_int, laenge AS lon, breite AS lat
      FROM read_parquet('${P.stations}')
      WHERE CAST(eva_nr AS BIGINT) IN (${evaList})
    `);
    for (const c of crows) if (c.lon != null && c.lat != null) coords.set(c.eva_int, [c.lon, c.lat]);
  }

  // 5) Resolve (and simplify) the geometry for every distinct leg.
  const legGeom = await resolveLegs([...legPairs], coords);

  // 6) Assemble per-train segments against a shared leg dictionary. Segments that
  //    fall entirely outside the playback window [0, winDur] are dropped; segments
  //    straddling a boundary keep their true (possibly negative / >winDur) relative
  //    times so the frontend interpolates the correct position at clock 0 / winDur.
  const winDur = epochSec(t1Iso) - t0Epoch;
  const legIndex = new Map(); // "from|to" -> dictionary id
  const legsOut = []; // flat coord arrays, indexed by dictionary id
  const trains = [];
  // Drop telemetry so the headline `active` count is auditable (some active runs
  // are genuinely un-animatable: single placeable stop, no coords, no movement).
  const dropped = { no_coord: 0, lt2_stops: 0, no_move: 0, empty_seg: 0 };

  for (const [key, list] of byRun) {
    const h = headers.get(key) || {};
    // Local point list (kept-stop coordinates) + monotone times.
    const pts = [];
    const node = []; // { tArr, tDep, delay, eva }
    let cursor = -Infinity;
    let missingCoord = false;
    for (const s of list) {
      const c = coords.get(Number(s.eva));
      if (!c) {
        missingCoord = true;
        continue; // no coordinate -> cannot place this stop
      }
      let tArr = s.arr_s ?? s.dep_s;
      let tDep = s.dep_s ?? s.arr_s;
      tArr = Math.max(tArr, cursor);
      tDep = Math.max(tDep, tArr);
      cursor = tDep;
      pts.push([c[0], c[1]]);
      node.push({ tArr, tDep, delay: stopDelay(s), eva: s.eva });
    }
    if (node.length < 2) {
      if (missingCoord && node.length === 0) dropped.no_coord++;
      else dropped.lt2_stops++;
      continue;
    }

    // Build raw segments first (kind, t0, t1, ref, delay) with ref = point index
    // for dwell / leg KEY for move; resolve to dictionary ids only after clipping.
    const raw = [];
    let hadMove = false;
    for (let i = 0; i < node.length; i++) {
      const n = node[i];
      if (n.tDep > n.tArr) raw.push(['dwell', rel(n.tArr), rel(n.tDep), i, n.delay]);
      if (i < node.length - 1) {
        const t0 = rel(n.tDep);
        const t1 = rel(node[i + 1].tArr);
        if (t1 > t0) {
          const legKey = `${node[i].eva}|${node[i + 1].eva}`;
          if (legGeom.get(legKey)) {
            raw.push(['move', t0, t1, legKey, n.delay]);
            hadMove = true;
          } else {
            raw.push(['dwell', t0, t1, i, n.delay]); // hold to bridge a gap
          }
        }
      }
    }
    if (!hadMove) {
      dropped.no_move++;
      continue; // not a real moving journey
    }

    const seg = [];
    for (const r of raw) {
      if (r[2] < 0 || r[1] > winDur) continue; // segment never visible in window
      if (r[0] === 'move') {
        const legKey = r[3];
        let id = legIndex.get(legKey);
        if (id === undefined) {
          id = legsOut.length;
          legIndex.set(legKey, id);
          legsOut.push(legGeom.get(legKey));
        }
        seg.push([1, r[1], r[2], id, r[4]]);
      } else {
        seg.push([0, r[1], r[2], r[3], r[4]]);
      }
    }
    if (seg.length === 0) {
      dropped.empty_seg++;
      continue;
    }

    trains.push({
      k: key,
      tt: h.traffic_type || key.split('|')[0],
      nm: h.train_name ?? null,
      ln: h.line ?? null,
      o: h.origin_name ?? null,
      d: h.dest_name ?? null,
      fd: h.final_delay_min ?? null,
      md: h.max_delay_min ?? null,
      t0: seg[0][1],
      t1: seg[seg.length - 1][2],
      pts: pts.flat().map((v) => Math.round(v * 1e5) / 1e5),
      seg,
    });
  }

  function rel(epoch) {
    return Math.round(epoch - t0Epoch);
  }

  return {
    window: { t0_iso: t0Iso, t1_iso: t1Iso, t0_epoch: t0Epoch, dur: winDur, tz: 'Europe/Berlin' },
    stats: {
      active: trains.length,
      legs: legsOut.length,
      traffic_types: TRAFFIC,
      // Active per the index but not animatable (single point / no coords / no
      // movement). `active_in_index` is the raw overlap count for auditing.
      active_in_index: headers.size,
      dropped: { ...dropped, no_usable_stops: Math.max(0, headers.size - byRun.size) },
    },
    legs: legsOut,
    trains,
  };
}
