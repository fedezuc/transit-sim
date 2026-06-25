// Tiny dependency-free HTTP service over DuckDB+Parquet. Endpoints:
//   GET /api/health
//   GET /api/network                          -> simplified base rail network (gz)
//   GET /api/window?from=ISO&to=ISO&types=a,b -> trains active in the window (gz)
//   GET /api/run/:traffic_type/:run_id        -> one run's full timeline
import http from 'node:http';
import zlib from 'node:zlib';
import fs from 'node:fs';
import path from 'node:path';
import { URL } from 'node:url';
import {
  PORT, DATA_ROOT, MAX_WINDOW_HOURS, WINDOW_CACHE_SIZE, LEGS_FILE,
  CACHE_DIR, PREWARM_WINDOWS, assertDataRoot,
} from './config.js';
import { getConn } from './db.js';
import { loadPrecomputedLegs } from './geometry.js';
import { buildWindow } from './window.js';
import { getRun } from './run.js';
import { getNetworkGz } from './network.js';
import { getStations } from './stations.js';

// Warn (don't exit) if the data isn't present yet: on a fresh deploy the volume
// may be populated AFTER the container boots. /api/health stays up regardless;
// data endpoints return errors until the Parquet is in place.
try {
  assertDataRoot();
} catch (err) {
  console.warn(`[startup] ${err.message}`);
}

const TRAFFIC_TYPES = new Set(['long_distance', 'regional', 'suburban', 'other']);

// --- tiny LRU for assembled (and gzipped) window payloads --------------------
const windowCache = new Map(); // key -> gz Buffer
const windowInflight = new Map(); // key -> Promise<Buffer>  (dedupe concurrent cold builds)
function cacheGet(k) {
  if (!windowCache.has(k)) return null;
  const v = windowCache.get(k);
  windowCache.delete(k);
  windowCache.set(k, v); // bump to most-recent
  return v;
}
function cacheSet(k, v) {
  windowCache.set(k, v);
  while (windowCache.size > WINDOW_CACHE_SIZE) windowCache.delete(windowCache.keys().next().value);
}

// Cache key for a normalised window. Shared by the request handler and the boot
// prewarm so both address the exact same entry.
function windowCacheKey(t0Iso, t1Iso, types) {
  return `${t0Iso}|${t1Iso}|${types && types.length ? types.slice().sort().join(',') : 'all:'}`;
}

// Gzipped window payload for a normalised window: cache hit, or a single shared
// build. Concurrent callers for the same key (including the boot prewarm and a
// live request) dedupe onto one buildWindow() via windowInflight.
async function getWindowGz(t0Iso, t1Iso, types) {
  const key = windowCacheKey(t0Iso, t1Iso, types);
  const cached = cacheGet(key);
  if (cached) return cached;
  let inflight = windowInflight.get(key);
  if (!inflight) {
    inflight = (async () => {
      const t = Date.now();
      const payload = await buildWindow(t0Iso, t1Iso, types);
      payload.stats.build_ms = Date.now() - t;
      const buf = zlib.gzipSync(Buffer.from(JSON.stringify(payload)), { level: 6 });
      cacheSet(key, buf);
      console.log(
        `window ${t0Iso}..${t1Iso} types=${types || 'all'} -> ${payload.stats.active} trains, ` +
          `${payload.stats.legs} legs in ${payload.stats.build_ms}ms (${(buf.length / 1e6).toFixed(2)}MB gz)`,
      );
      return buf;
    })().finally(() => windowInflight.delete(key));
    windowInflight.set(key, inflight);
  }
  return inflight;
}

// Pre-build configured windows into the cache at boot and persist each to disk, so
// a restart reloads instantly and the first visitor gets a cache hit instead of
// paying the cold build. Runs in the background once the server is listening;
// shares buildWindow() with any concurrent live request via getWindowGz().
function prewarmFile(key) {
  const safe = key.replace(/[^0-9A-Za-z]+/g, '_').replace(/^_+|_+$/g, '');
  return path.join(CACHE_DIR, `window-${safe}.gz`);
}
async function prewarmWindows() {
  for (const w of PREWARM_WINDOWS) {
    try {
      const t0Iso = new Date(new Date(w.from).getTime()).toISOString();
      const t1Iso = new Date(new Date(w.to).getTime()).toISOString();
      const types = w.types && w.types.length ? w.types : null;
      const key = windowCacheKey(t0Iso, t1Iso, types);
      if (cacheGet(key)) continue; // a live request already warmed it
      const file = prewarmFile(key);
      if (fs.existsSync(file)) {
        cacheSet(key, fs.readFileSync(file));
        console.log(`prewarm: loaded ${path.basename(file)} from disk`);
        continue;
      }
      const gz = await getWindowGz(t0Iso, t1Iso, types);
      fs.mkdirSync(CACHE_DIR, { recursive: true });
      fs.writeFileSync(file, gz);
      console.log(`prewarm: cached + persisted ${path.basename(file)} (${(gz.length / 1e6).toFixed(2)}MB)`);
    } catch (e) {
      console.warn(`prewarm failed for ${JSON.stringify(w)}: ${e.message}`);
    }
  }
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, {
    'Access-Control-Allow-Origin': '*',
    'Content-Type': 'application/json',
    ...headers,
  });
  res.end(body);
}
function sendGz(res, gzBuf, extra = {}) {
  send(res, 200, gzBuf, { 'Content-Encoding': 'gzip', ...extra });
}
function sendJson(res, status, obj) {
  send(res, status, JSON.stringify(obj));
}

const server = http.createServer(async (req, res) => {
  try {
    // CORS preflight (so a Pages frontend on another origin can call this API).
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, OPTIONS',
        'Access-Control-Allow-Headers': '*',
        'Access-Control-Max-Age': '86400',
      });
      return res.end();
    }

    const url = new URL(req.url, `http://${req.headers.host}`);
    const parts = url.pathname.split('/').filter(Boolean);

    if (url.pathname === '/api/health') {
      return sendJson(res, 200, { ok: true });
    }

    if (url.pathname === '/api/network') {
      const gz = await getNetworkGz();
      return sendGz(res, gz, { 'Cache-Control': 'public, max-age=86400' });
    }

    if (url.pathname === '/api/stations') {
      return sendJson(res, 200, await getStations());
    }

    if (url.pathname === '/api/window') {
      const from = url.searchParams.get('from');
      const to = url.searchParams.get('to');
      if (!from || !to) return sendJson(res, 400, { error: 'from and to (ISO) required' });
      // Validate the parsed instants (a Date object is never the number NaN, so
      // check getTime()); reject malformed or inverted windows with a clean 400.
      const t0ms = new Date(from).getTime();
      const t1ms = new Date(to).getTime();
      if (Number.isNaN(t0ms) || Number.isNaN(t1ms) || t1ms <= t0ms)
        return sendJson(res, 400, { error: 'invalid window' });
      if ((t1ms - t0ms) / 3.6e6 > MAX_WINDOW_HOURS)
        return sendJson(res, 400, { error: `window too large (>${MAX_WINDOW_HOURS}h)` });

      // Whitelist traffic types before they ever reach SQL (blocks injection and
      // the '*' cache-key collision).
      const typesRaw = (url.searchParams.get('types') || '').trim();
      const types = typesRaw ? typesRaw.split(',').map((s) => s.trim()).filter(Boolean) : null;
      if (types && types.some((t) => !TRAFFIC_TYPES.has(t)))
        return sendJson(res, 400, { error: 'invalid types' });

      const t0Iso = new Date(t0ms).toISOString();
      const t1Iso = new Date(t1ms).toISOString();
      const gz = await getWindowGz(t0Iso, t1Iso, types);
      return sendGz(res, gz);
    }

    if (parts[0] === 'api' && parts[1] === 'run' && parts.length === 4) {
      const tt = decodeURIComponent(parts[2]);
      if (!TRAFFIC_TYPES.has(tt)) return sendJson(res, 400, { error: 'invalid traffic_type' });
      // Optional window bounds let getRun prune run_stops to the relevant months.
      const f = url.searchParams.get('from');
      const t = url.searchParams.get('to');
      const win = f && t && !Number.isNaN(Date.parse(f)) && !Number.isNaN(Date.parse(t)) ? { f, t } : null;
      const data = await getRun(tt, decodeURIComponent(parts[3]), win);
      if (!data) return sendJson(res, 404, { error: 'run not found' });
      return sendJson(res, 200, data);
    }

    return sendJson(res, 404, { error: 'not found' });
  } catch (err) {
    console.error(err);
    // Don't leak DuckDB internals (paths, schema) to the client.
    return sendJson(res, 500, { error: 'internal error' });
  }
});

// Warm the DuckDB connection (loads spatial) before accepting traffic.
getConn()
  .then(() => {
    try {
      const n = loadPrecomputedLegs(LEGS_FILE);
      if (n) console.log(`preloaded ${n.toLocaleString('en-US')} precomputed legs from ${LEGS_FILE}`);
    } catch (e) {
      console.warn(`[startup] could not load precomputed legs: ${e.message}`);
    }
    server.listen(PORT, () => {
      console.log(`transit-sim backend on http://localhost:${PORT}`);
      console.log(`DATA_ROOT = ${DATA_ROOT}`);
      // Warm the cache in the background — don't block accepting traffic. A request
      // for a prewarm window that arrives mid-build dedupes onto the same work.
      if (PREWARM_WINDOWS.length) prewarmWindows().catch((e) => console.warn(`prewarm error: ${e.message}`));
    });
  })
  .catch((err) => {
    console.error('failed to start:', err);
    process.exit(1);
  });
