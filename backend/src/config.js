// Central configuration. Everything that points at data or tunes the service
// lives here so the deployment surface is a handful of env vars.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// The in-repo default mirrors the project's local Parquet export. Override with
// DATA_ROOT to point at a local copy, the NAS mount, or any db_parquet/ tree.
const DEFAULT_DATA_ROOT = path.resolve(
  __dirname,
  '../../../TransitPredictionScrapers/data/exports/db_parquet',
);

export const DATA_ROOT = path.resolve(process.env.DATA_ROOT || DEFAULT_DATA_ROOT);
export const PORT = Number(process.env.PORT || 8000);

// Precomputed leg-geometry dictionary (built by scripts/precompute-legs.mjs).
// Preloaded at startup so requests do no spatial work. Optional.
export const LEGS_FILE = process.env.LEGS_FILE || path.join(DATA_ROOT, 'legs', 'legs.json.gz');

// Douglas–Peucker tolerance (degrees) used to simplify track polylines on the
// server. ~0.0006° ≈ 45 m: trains still hug the rails at national zoom, payload
// shrinks ~85%. Tune via SIMPLIFY_TOL.
export const SIMPLIFY_TOL = Number(process.env.SIMPLIFY_TOL || 0.0006);

// How many window responses to keep hot in memory (per-window assembly is the
// expensive part; identical scrubs/reloads should be instant).
export const WINDOW_CACHE_SIZE = Number(process.env.WINDOW_CACHE_SIZE || 24);

// Guard rails: refuse absurd windows that would pull the whole corpus.
export const MAX_WINDOW_HOURS = Number(process.env.MAX_WINDOW_HOURS || 6);

export function assertDataRoot() {
  const probe = path.join(DATA_ROOT, 'runs', 'runs');
  if (!fs.existsSync(probe)) {
    throw new Error(
      `DATA_ROOT does not look like a db_parquet/ tree (missing runs/runs at ${probe}).\n` +
        `Set DATA_ROOT to your local db_parquet/ root. Current: ${DATA_ROOT}`,
    );
  }
}
