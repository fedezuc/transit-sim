// Thin DuckDB-over-Parquet access layer. A single long-lived in-memory instance
// with the spatial extension loaded; every query reads the Parquet directly via
// read_parquet() against DATA_ROOT. Hive partition columns (traffic_type,
// service_ym / ym) are exposed so the WHERE clauses prune files.
import { DuckDBInstance } from '@duckdb/node-api';
import { DATA_ROOT } from './config.js';

let _conn = null;

export async function getConn() {
  if (_conn) return _conn;
  const instance = await DuckDBInstance.create(':memory:');
  const conn = await instance.connect();
  // Spatial powers ST_Simplify / ST_LineMerge / ST_AsGeoJSON used to thin and
  // serialise the track polylines. Use as many threads as the box allows.
  await conn.run('INSTALL spatial; LOAD spatial;');
  await conn.run(`PRAGMA threads=${Math.max(4, (await cpuCount()))}`);
  _conn = conn;
  return conn;
}

async function cpuCount() {
  const os = await import('node:os');
  return os.cpus().length;
}

// Convenience: run a query and return plain JS row objects. DuckDB returns
// BigInt for 64-bit ints; convertToNumber keeps the JSON clean for the values
// we read (counts, evas, epoch seconds all fit safely in doubles).
export async function query(sql) {
  const conn = await getConn();
  const reader = await conn.runAndReadAll(sql);
  return reader.getRowObjects().map(normalizeRow);
}

function normalizeRow(row) {
  for (const k in row) {
    const v = row[k];
    if (typeof v === 'bigint') row[k] = Number(v);
  }
  return row;
}

// Parquet glob roots, resolved once.
export const P = {
  runs: `${DATA_ROOT}/runs/runs/**/*.parquet`,
  runStops: `${DATA_ROOT}/runs/run_stops/**/*.parquet`,
  pairPaths: `${DATA_ROOT}/sections/db_pair_paths.parquet`,
  pairSections: `${DATA_ROOT}/sections/db_pair_sections.parquet`,
  stations: `${DATA_ROOT}/stations/stations.parquet`,
  network: `${DATA_ROOT}/infrastructure/railway_network.parquet`,
};
