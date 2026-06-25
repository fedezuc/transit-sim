#!/usr/bin/env python3
"""Build the disruption / construction / weather overlay JSON for the map from the
db_parquet dataset. Coordinates are reprojected from EPSG:3857 to lon/lat.

Usage:  python tools/build_overlays.py /path/to/db_parquet
Writes: frontend/public/data/{disruptions,construction,weather}.json
"""
import duckdb, json, math, re, sys, os

ROOT = sys.argv[1] if len(sys.argv) > 1 else os.path.join(
    os.path.dirname(__file__), "..", "..", "transit_prediction_dataset_2026-06-22", "db_parquet")
OUT = os.path.join(os.path.dirname(__file__), "..", "frontend", "public", "data")
W0, W1 = "2025-11-01", "2026-06-30"
R = 20037508.342789244
con = duckdb.connect()

def merc(x, y):
    return (round(x / R * 180, 5),
            round(math.degrees(2 * math.atan(math.exp(y / R * math.pi)) - math.pi / 2), 5))

def P(rel):
    return os.path.join(ROOT, rel).replace("\\", "/")

# ---- disruptions ----
rows = con.execute(f"""
  SELECT coordinates_json, cause, subcause, track_restriction,
         epoch(time_period_start::timestamp)::BIGINT, epoch(time_period_end::timestamp)::BIGINT,
         message, stations_json
  FROM read_parquet('{P('disruptions/disruptions.parquet')}')
  WHERE coordinates_json IS NOT NULL AND coordinates_json NOT IN ('','[]')
    AND time_period_start <= '{W1}' AND time_period_end >= '{W0}'""").fetchall()
dis = []
for coords, cause, sub, restr, s, e, msg, stns in rows:
    try: cl = json.loads(coords)
    except Exception: continue
    pts, seen = [], set()
    for p in cl:
        if 'x' not in p or 'y' not in p: continue
        lon, lat = merc(p['x'], p['y'])
        if (lon, lat) in seen: continue
        seen.add((lon, lat)); pts.append([lon, lat])
        if len(pts) >= 40: break
    if not pts: continue
    st = None
    try:
        sj = json.loads(stns) if stns and stns not in ('', '[]') else []
        if sj: st = re.sub(r'\s+', ' ', str(sj[0].get('langname', '') or '')).strip()
    except Exception: pass
    dis.append({"p": pts, "c": cause or "", "sc": sub or "", "r": restr or "", "s": s, "e": e,
                "m": (msg or "").replace("\n", " ").strip()[:240], "st": st})
json.dump(dis, open(os.path.join(OUT, "disruptions.json"), "w"), separators=(",", ":"), ensure_ascii=False)
print("disruptions", len(dis))

# ---- construction (severe restriction) ----
rows = con.execute(f"""
  SELECT DISTINCT ON (construction_site_id)
         coordinates_from_x, coordinates_from_y, coordinates_to_x, coordinates_to_y,
         work_type, track_restriction, impact, station_from_name, station_to_name,
         epoch(time_period_start::timestamp)::BIGINT, epoch(time_period_end::timestamp)::BIGINT
  FROM read_parquet('{P('construction_sites/construction_sites.parquet')}')
  WHERE coordinates_from_x IS NOT NULL AND track_restriction='SCHWER'
    AND time_period_start<='{W1}' AND time_period_end>='{W0}'""").fetchall()
cons = []
for fx, fy, tx, ty, wt, restr, imp, fr, to, s, e in rows:
    lon, lat = merc(fx, fy)
    item = {"lon": lon, "lat": lat, "wt": wt or "", "im": imp or "", "s": s, "e": e,
            "fr": (fr or "").strip()[:60], "to": (to or "").strip()[:60]}
    if tx is not None and ty is not None and (tx != fx or ty != fy):
        item["t"] = list(merc(tx, ty))
    cons.append(item)
json.dump(cons, open(os.path.join(OUT, "construction.json"), "w"), separators=(",", ":"), ensure_ascii=False)
print("construction", len(cons))

# ---- weather (stations with temperature, by date) ----
rows = con.execute(f"""
  SELECT d.date::VARCHAR, TRY_CAST(d.station_id AS INT), s.name, s.longitude, s.latitude,
         round(d.temperature_mean::DOUBLE,1), round(d.precipitation_height::DOUBLE,1), d.snow_depth
  FROM read_parquet('{P('weather/weather_daily.parquet')}') d
  JOIN read_parquet('{P('weather/stations.parquet')}') s
    ON TRY_CAST(s.station_id AS INT)=TRY_CAST(d.station_id AS INT)
  WHERE d.date BETWEEN '{W0}' AND '{W1}' AND d.temperature_mean IS NOT NULL
        AND s.latitude IS NOT NULL AND s.longitude IS NOT NULL""").fetchall()
stations, byDate = {}, {}
for dt, sid, name, lon, lat, tm, pr, sn in rows:
    sid = str(sid)
    stations.setdefault(sid, [round(lon, 4), round(lat, 4), (name or '').strip()])
    byDate.setdefault(dt, {})[sid] = [tm, pr if pr is not None else 0, int(sn) if sn else 0]
json.dump({"stations": stations, "byDate": byDate},
          open(os.path.join(OUT, "weather.json"), "w"), separators=(",", ":"), ensure_ascii=False)
print("weather stations", len(stations), "days", len(byDate))
