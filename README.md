# DB Train Replay — merged app

Track-level historical Deutsche Bahn replay (from **transit-sim**) fused with the
delay analytics + ML-prediction dashboards (from **webapp**), plus live
disruptions, construction and weather — in one responsive interface.

## Map view
- **Track-level trains** moving along their real recorded geometry (transit-sim
  MapLibre + deck.gl map). Loaded the same way as transit-sim: the Node + DuckDB
  backend serves `/api/window`, `/api/network`, `/api/stations`, `/api/run/...`.
- **Train colours** use the webapp delay gradient (green → amber → red).
- **Stations** are shown as markers sized by traffic and coloured by average
  delay. Click a station for a card with its average delay, % late ≥6/≥15 min,
  total stops observed and a breakdown of its top delay causes.
- **Search (webapp combo UI)** in the left rail:
  - *Find a place* — type a Bundesland, city or station. Regions/cities are
    spotlighted (boundary ring + dim outside + fly-to); a station is flown to.
  - *Find a train* — searches trains in the loaded window by line/name; picking
    one jumps the clock to its run and shows its route.
- **Map layers** (toggles, right rail):
  - **Disruptions** — real DB disruptions for the selected date, coloured by
    severity (light/medium/severe); click for cause, restriction, time and the
    original message. Affected stretches are drawn as lines.
  - **Construction sites** — severe-restriction sites active on the date.
  - **Weather** — DWD station temperatures for the date (blue → red), sized by
    precipitation; click for temp / precip / snow.
  - **Place labels** — city names (off by default).
- **Left-docked menu** (webapp design): search, replay window, layers, train-type
  filters and the delay legend. The bottom **transport bar** (play / scrubber /
  speed 30×–600×) stays on the map.
- **Mobile**: the rail collapses to a slide-over (☰ button); layout adapts down to
  phone widths.

## Analytics & Prediction
Webapp dashboards (Chart.js) from the prebuilt aggregates in `frontend/public/data`:
delay by hour / weekday / type / cause, daily trend, ranked stations, and the
LightGBM-vs-persistence nowcast evaluation.

## Run it
Requires **Node ≥ 18**.

```bash
./start.sh            # macOS / Linux  (sets DATA_ROOT, installs, starts both)
start.bat             # Windows
```
Open **http://localhost:5173** (Vite proxies `/api` to the backend on :8000).

### Manual
```bash
cd backend  && npm install && DATA_ROOT=/path/to/db_parquet npm start
cd frontend && npm install && npm run dev
```

> If you previously opened this folder in a Linux sandbox, delete
> `frontend/node_modules` and `backend/node_modules` first.

## Data layers
The disruption / construction / weather overlays are prebuilt as static JSON in
`frontend/public/data/` (`disruptions.json`, `construction.json`, `weather.json`)
from the dataset's `disruptions/`, `construction_sites/` and `weather/` Parquet via
DuckDB (coordinates reprojected from EPSG:3857). Regenerate with
`tools/build_overlays.py` if the dataset changes.

## Layout
```
merged-app/
├── backend/                 # transit-sim DuckDB service (unchanged data path)
├── frontend/
│   ├── index.html           # header tabs + map shell (right rail) + dashboards
│   ├── src/
│   │   ├── main.js          # map wiring: replay, search, overlays, feature detail
│   │   ├── render.js        # deck.gl layers (trains, focus, disruptions, …)
│   │   ├── overlays.js      # disruption/construction/weather load + date filter
│   │   ├── search.js        # place + train search combos
│   │   ├── focus.js         # region/city spotlight geometry
│   │   ├── colors.js        # webapp delay gradient
│   │   └── views.css        # chrome, rail, combos, dashboards, mobile
│   └── public/
│       ├── views.js         # Analytics + Prediction (Chart.js) + tab switching
│       └── data/*.json      # analytics + disruption/construction/weather layers
├── tools/build_overlays.py  # regenerate the overlay JSON from Parquet
└── start.sh / start.bat
```
