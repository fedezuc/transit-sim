// Pre-install the DuckDB spatial extension at image-build time so the running
// container needs no outbound network on first query (and starts faster).
import { DuckDBInstance } from '@duckdb/node-api';

const inst = await DuckDBInstance.create(':memory:');
const con = await inst.connect();
await con.run('INSTALL spatial; LOAD spatial;');
await con.run("SELECT ST_AsText(ST_Point(0, 0))");
console.log('spatial extension installed');
process.exit(0);
