# DB Train Replay — historical German-rail simulation

Replays **real, observed** Deutsche Bahn train movements on a map. Pick a date and a
time window, press play, and every train that was running moves along its actual
track in delay-accurate motion — coloured by how late it was, with a live clock,
scrubber, speed control, type filters, and click-to-inspect detail.

Movement is driven by the **recorded** arrival/departure times (not the timetable),
so real delays and their knock-on effects are what you see.

---

## Architecture

```
db_parquet/  ──►  backend (Node + DuckDB)  ──►  /api/window  ──►  frontend (MapLibre + deck.gl)
 (Parquet)         window assembly + geometry      (gzip JSON)      GPU animation / interpolation
```

- **Backend** (`backend/`) — a small dependency-light HTTP service. It reads the
  Parquet directly with DuckDB (`read_parquet`, partition pruning, the `spatial`
  extension), and for a requested window it: finds the active runs, pulls their
  stop timelines, dedupes the consecutive station-pair "legs", fetches + simplifies
  the real track geometry (`ST_Simplify`/`ST_LineMerge`), and assembles each train
  as a compact list of **timed segments** that reference a shared leg-geometry
  dictionary. The client only has to interpolate.
- **Frontend** (`frontend/`) — MapLibre GL provides the map/camera; a deck.gl
  overlay draws, bottom to top: the full rail network (`PathLayer`, styled by
  electrification + max speed), the active routes the trains run on this window
  (so every train sits on a lit rail), the selected route, station-hub dots,
  per-train motion trails (`LineLayer`), the delay-coloured train heads (one binary
  `ScatterplotLayer`), and zoom-aware de-cluttered major-hub labels (`TextLayer`,
  offline). A `requestAnimationFrame` loop advances the sim clock and
  CPU-interpolates every train's position, trail and delay-colour into typed arrays
  (~0.4 ms/frame) — smooth at 150+ fps. The HUD shows a live delay histogram and
  on-time %. No external tiles: the DB network + hub labels are the basemap.

---

## The data

All inputs are Parquet under a single `db_parquet/` root. Point the backend at it
with the **`DATA_ROOT`** env var. Four things are used:

| Path | Role |
| --- | --- |
| `runs/runs/**` (hive: `traffic_type`, `service_ym`) | per-run index — find active trains |
| `runs/run_stops/**` (hive: `traffic_type`, `ym`) | per-stop timeline — the animation driver |
| `sections/db_pair_paths.parquet` | track polyline between consecutive stops |
| `stations/stations.parquet` | station coordinates (snapping + straight-line fallback) |
| `infrastructure/railway_network.parquet` | base-map network geometry |

Data is available roughly **2025-11 → 2026-06**. Timestamps are `TIMESTAMP WITH
TIME ZONE` (UTC); everything is displayed in **Europe/Berlin** (DST-aware).

### Pointing at the data

The canonical copy lives on a NAS (`smb://nas.ads.mwn.de/tuwi/h16/AI_DATASET`,
mounted on macOS at `/Volumes/AI_DATASET/transit_prediction_dataset_2026-06-22/db_parquet/`).
**Do not point the backend at the SMB mount** — DuckDB over a network share is far
too slow for interactive window queries. Sync down a local copy first (only the
folders this app needs):

```bash
rsync -a /Volumes/AI_DATASET/transit_prediction_dataset_2026-06-22/db_parquet/{runs,sections,stations,infrastructure} \
         ./data/db_parquet/
export DATA_ROOT="$PWD/data/db_parquet"
```

If you already have the project's local export, just point at it directly:

```bash
export DATA_ROOT=/path/to/TransitPredictionScrapers/data/exports/db_parquet
```

If `DATA_ROOT` is unset, the backend defaults to that in-repo export location.

---

## Running it

Requires **Node ≥ 18**. Two terminals:

```bash
# 1) backend  (http://localhost:8000)
cd backend
npm install
export DATA_ROOT=/path/to/db_parquet      # optional; see above
npm run build:network                      # optional: precompute the base-map cache
npm start

# 2) frontend (http://localhost:5173) — proxies /api to the backend
cd frontend
npm install
npm run dev
```

Open **http://localhost:5173**. It auto-loads a default window so there's motion on
first paint. Pick a date/time/window and press **Load window**, then ▶ (or Space).

`npm run build` in `frontend/` produces a static bundle; serve it behind any static
host and proxy `/api` to the backend (or set `VITE_API_TARGET`).

---

## API

| Endpoint | Returns |
| --- | --- |
| `GET /api/health` | `{ ok, data_root }` |
| `GET /api/network` | simplified base rail network (gzip): `{ lines:[[lon,lat,…]], el:[…], spd:[…], trk:[…] }` (electrified / max-speed / track-count per line, for styling) |
| `GET /api/stations` | major hubs (categories 1–3) for map markers + labels: `{ stations:[{ name, cat, lon, lat }] }` |
| `GET /api/window?from=ISO&to=ISO[&types=a,b]` | trains active in the window (see below) |
| `GET /api/run/:traffic_type/:run_id[?from=ISO&to=ISO]` | one run's full timeline for the detail panel (the optional window bounds prune the scan to the relevant months) |

`/api/window` payload (gzipped JSON):

```jsonc
{
  "window": { "t0_epoch": 1768456800, "dur": 7200, "tz": "Europe/Berlin" },
  "stats":  { "active": 6481, "legs": 13031, "build_ms": 1400,
              "active_in_index": 6850,                       // raw window-overlap count
              "dropped": { "lt2_stops": 367, "no_coord": 2, "no_move": 0,
                           "empty_seg": 2, "no_usable_stops": 0 } },  // un-animatable runs, audited
  "legs":   [ [lon,lat, lon,lat, …], … ],          // shared, deduped track polylines
  "trains": [
    {
      "k": "long_distance|<run_id>", "tt": "long_distance",
      "nm": "IC 2447", "ln": null, "o": "Hannover Hbf", "d": "Dresden Hbf",
      "fd": 13, "md": 29, "t0": -1140, "t1": 14460,  // times are seconds relative to t0_epoch
      "pts": [lon,lat, …],                           // kept-stop coordinates
      "seg": [ [kind, t0, t1, ref, delayMin], … ]    // kind 0=dwell(ref=point), 1=move(ref=legId)
    }
  ]
}
```

A 2-hour, all-types window is ~6.5k trains / ~2 MB gzip and assembles in ~1.4 s
(cold; cached windows are instant). Windows are capped at `MAX_WINDOW_HOURS` (6).

---

## How a train's position is computed

For each run, stops are ordered by `station_num` and turned into timed segments:

- **Dwell** at stop *i*: from `arrival_real_time[i]` to `departure_real_time[i]`, the
  train sits at the stop's coordinate.
- **Move** between *i* and *i+1*: from `departure_real_time[i]` to
  `arrival_real_time[i+1]`, the train travels along the polyline for the directed
  pair `(eva[i] → eva[i+1])`.

At sim clock `t` inside a move, fraction `f = (t − t0)/(t1 − t0)` and the position is
the point at arc-length fraction `f` along that polyline. Colour = the delay carried
out of the last departed stop.

Geometry is oriented so it runs `from → to` (reversed if the first vertex is closer
to the destination), endpoints are snapped to the station coordinates, and pairs
with no resolvable track fall back to a straight line between the two stations.

### Data quirks handled

- **Key:** a run is keyed by `(traffic_type, run_id)` — `run_id` is unique only
  within a `traffic_type`.
- **Missing real times / cancelled stops:** stops with no real time are skipped; gaps
  are bridged by holding position; runs with too few usable times are dropped.
- **Reverse-only geometry:** ~16k of the directed pairs only exist in one direction —
  the opposite direction's polyline is reversed (`ST_Reverse`).
- **Multi-component track:** ~64% of pair polylines stay `MULTILINESTRING` after
  `ST_LineMerge`, with the parts stored in arbitrary order. They are greedily
  stitched end-to-end (nearest-neighbour, reversing parts as needed) before
  flattening, so a train never teleports across a gap between components.
- **Partition months are Berlin-local:** `service_ym` / `ym` are bucketed by the
  Berlin date, so the partition set is computed in Europe/Berlin (a window just
  after Berlin midnight at a month end must read next month's partition).
- **EVA id mismatch:** `run_stops.eva` / `pair_paths.from_eva` are 8-digit
  zero-padded; `stations.eva_nr` is 7-digit — joined on the integer value.
- **Time zone:** all storage is UTC; display and the picker are Europe/Berlin (DST-aware).
- **Window clipping:** only the slice of each journey overlapping the playback window
  is shipped, so short windows over long-distance trains stay small.

---

## Configuration (backend env vars)

| Var | Default | Meaning |
| --- | --- | --- |
| `DATA_ROOT` | in-repo export | root of the `db_parquet/` tree |
| `PORT` | `8000` | HTTP port |
| `SIMPLIFY_TOL` | `0.0006` | track-simplification tolerance (degrees, ≈45 m) |
| `NETWORK_SIMPLIFY_TOL` | `0.0015` | base-network simplification tolerance |
| `WINDOW_CACHE_SIZE` | `24` | hot window responses kept in memory |
| `MAX_WINDOW_HOURS` | `6` | reject larger windows |

Frontend: `VITE_API_TARGET` (default `http://localhost:8000`) sets the dev-proxy target.
