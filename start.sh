#!/usr/bin/env bash
# Launch the merged app: DuckDB backend (track-level train data, same as
# transit-sim) + the Vite frontend (map + analytics + prediction).
set -e
HERE="$(cd "$(dirname "$0")" && pwd)"

# Point the backend at your db_parquet tree. Defaults to the dataset that ships
# next to this project; override by exporting DATA_ROOT before running.
export DATA_ROOT="${DATA_ROOT:-$HERE/../transit_prediction_dataset_2026-06-22/db_parquet}"
echo "DATA_ROOT = $DATA_ROOT"

( cd "$HERE/backend"  && npm install && npm start ) &
BACK=$!
( cd "$HERE/frontend" && npm install && npm run dev )
kill $BACK 2>/dev/null || true
