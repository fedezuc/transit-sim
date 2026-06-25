// Map + GPU rendering. MapLibre provides the canvas and camera; a deck.gl overlay
// draws, bottom to top: the full rail network (styled by electrification/speed),
// the active routes trains run on this window, the selected route, station dots,
// the delay-coloured train heads, a selection marker, and major-hub text labels.
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { MapboxOverlay } from '@deck.gl/mapbox';
import { ScatterplotLayer, PathLayer, TextLayer } from '@deck.gl/layers';

// Self-contained dark style — no external tiles, so the app runs fully offline.
// The DB network itself is the basemap, per the brief.
const STYLE = {
  version: 8,
  sources: {},
  glyphs: 'https://localhost/{fontstack}/{range}.pbf', // satisfies the validator; never fetched (no text layers)
  layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#070b13' } }],
};

// Zoom at which station labels switch from plain city names ("Berlin") to full
// station names ("Berlin Hbf"). Roughly city level — tune to taste.
const LABEL_DETAIL_ZOOM = 7.5;

// Network line styling. Electrified lines read brighter/cooler; width scales with
// max speed so the high-speed spine stands out.
function netColor(el, spd) {
  if (el) {
    if (spd >= 200) return [86, 132, 178, 200];
    if (spd >= 160) return [70, 110, 152, 180];
    return [56, 86, 120, 165];
  }
  return [54, 66, 86, 150];
}
function netWidth(spd, trk) {
  let w = spd >= 230 ? 1.5 : spd >= 160 ? 1.15 : spd >= 100 ? 0.85 : 0.62;
  if (trk === 2) w += 0.25;
  return w;
}

function flatToPairs(flat) {
  const path = new Array(flat.length / 2);
  for (let j = 0; j < path.length; j++) path[j] = [flat[j * 2], flat[j * 2 + 1]];
  return path;
}

export class Renderer {
  constructor(container, { onPick, onHover }) {
    this.onPick = onPick;
    this.onHover = onHover;
    this.map = new maplibregl.Map({
      container,
      style: STYLE,
      center: [10.3, 51.1],
      zoom: 5.4,
      minZoom: 4,
      maxZoom: 14,
      attributionControl: false,
      dragRotate: false,
    });
    this.map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right');
    this.overlay = new MapboxOverlay({
      interleaved: false,
      layers: [],
      pickingRadius: 5,
      getCursor: ({ isHovering }) => (isHovering ? 'pointer' : 'grab'),
      onClick: (info) => {
        if (info && info.layer && info.layer.id === 'trains' && info.index >= 0 && this._renderList) {
          this.onPick(this._renderList[info.index], info);
        } else this.onPick(null, info);
      },
      onHover: (info) => {
        if (this.onHover) {
          const tr = info && info.layer && info.layer.id === 'trains' && info.index >= 0 && this._renderList
            ? this._renderList[info.index] : null;
          this.onHover(tr, info);
        }
      },
    });
    this.map.addControl(this.overlay);

    this.layers = {
      network: null, routesApprox: null, routes: null, selRoute: null, stations: null,
      trains: null, marker: null, labels: null,
    };
    this._frame = 0;
    this._stations = null;
    this._labelBucket = -1;
    this.map.on('zoom', () => this._refreshLabels());
  }

  setNetwork(net) {
    const data = net.lines.map((flat, i) => ({
      path: flatToPairs(flat),
      c: netColor(net.el ? net.el[i] : 0, net.spd ? net.spd[i] : 0),
      w: netWidth(net.spd ? net.spd[i] : 0, net.trk ? net.trk[i] : 0),
    }));
    this.layers.network = new PathLayer({
      id: 'network',
      data,
      getPath: (d) => d.path,
      getColor: (d) => d.c,
      getWidth: (d) => d.w,
      widthUnits: 'pixels',
      widthMinPixels: 0.5,
      capRounded: true,
      jointRounded: true,
      parameters: { depthTest: false },
      pickable: false,
    });
    this._sync();
  }

  // The exact polylines the active trains travel this window (the window payload's
  // `legs`), so every train sits on a lit rail. Two-point legs are straight-line
  // fallbacks (no resolved track) — drawn dimmer as approximate connectors.
  setRoutes(legs) {
    const real = [];
    const approx = [];
    for (const flat of legs) (flat.length > 4 ? real : approx).push({ path: flatToPairs(flat) });
    this.layers.routes = new PathLayer({
      id: 'routes', data: real, getPath: (d) => d.path,
      getColor: [96, 126, 168, 150], getWidth: 1.3, widthUnits: 'pixels', widthMinPixels: 0.9,
      capRounded: true, jointRounded: true, parameters: { depthTest: false }, pickable: false,
    });
    this.layers.routesApprox = new PathLayer({
      id: 'routesApprox', data: approx, getPath: (d) => d.path,
      getColor: [78, 96, 124, 70], getWidth: 0.8, widthUnits: 'pixels', widthMinPixels: 0.5,
      parameters: { depthTest: false }, pickable: false,
    });
    this._sync();
  }

  setStations(payload) {
    this._stations = payload.stations || [];
    const radius = (cat) => (cat === 1 ? 3.4 : cat === 2 ? 2.4 : 1.6);
    this.layers.stations = new ScatterplotLayer({
      id: 'stations',
      data: this._stations,
      getPosition: (d) => [d.lon, d.lat],
      getRadius: (d) => radius(d.cat),
      radiusUnits: 'pixels',
      radiusMinPixels: 1.2,
      stroked: true,
      lineWidthUnits: 'pixels',
      getLineWidth: 1,
      getLineColor: [180, 200, 225, 150],
      getFillColor: [14, 20, 32, 220],
      parameters: { depthTest: false },
      pickable: false,
    });
    this._lastLabelZoom = -99;
    this._refreshLabels();
    this._sync();
  }

  // Show more labels as you zoom in, and declutter so labels never overprint:
  // greedily keep higher-category hubs, dropping any within a zoom-scaled spacing.
  _refreshLabels() {
    if (!this._stations) return;
    const z = this.map.getZoom();
    // Level-of-detail labels: plain city names when zoomed out, full station names
    // (e.g. "Berlin Hbf") once you zoom into city level.
    const detail = z >= LABEL_DETAIL_ZOOM;
    // Rebuild on a meaningful zoom delta OR when the city/station text bucket flips,
    // so the wording switches crisply at the threshold instead of lagging.
    if (Math.abs(z - this._lastLabelZoom) < 0.35 && detail === this._lastDetail) return;
    this._lastLabelZoom = z;
    this._lastDetail = detail;
    const maxCat = z >= 7.6 ? 3 : z >= 6.3 ? 2 : 1;
    // Minimum separation in degrees, shrinking as you zoom in but never zero, so
    // dense city clusters (Frankfurt, Mainz) don't overprint at high zoom.
    const minDeg = z < 5.5 ? 0.62 : z < 6.5 ? 0.34 : z < 7.5 ? 0.17 : z < 8.5 ? 0.085 : z < 10 ? 0.032 : 0.013;
    const min2 = minDeg * minDeg;
    const kept = [];
    for (const s of this._stations) {
      if (s.cat > maxCat) continue;
      let ok = true;
      if (min2 > 0) {
        const kx = Math.cos((s.lat * Math.PI) / 180);
        for (const k of kept) {
          const dx = (s.lon - k.lon) * kx;
          const dy = s.lat - k.lat;
          if (dx * dx + dy * dy < min2) {
            ok = false;
            break;
          }
        }
      }
      if (ok) kept.push(s);
    }
    const data = kept;
    this.layers.labels = new TextLayer({
      id: 'labels',
      data,
      characterSet: 'auto',
      getPosition: (d) => [d.lon, d.lat],
      // Zoomed out: trim the ubiquitous " Hbf" to a clean city name. Zoomed in:
      // keep the full station name so the actual station reads correctly.
      getText: (d) => (detail ? (d.name || '') : (d.name || '').replace(/\s+Hbf$/, '')),
      getSize: (d) => (d.cat === 1 ? 12.5 : d.cat === 2 ? 11 : 10),
      sizeUnits: 'pixels',
      getColor: [206, 219, 236, 235],
      getTextAnchor: 'start',
      getAlignmentBaseline: 'center',
      getPixelOffset: (d) => [radiusOffset(d.cat), 0],
      fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
      fontWeight: 600,
      outlineWidth: 2.5,
      outlineColor: [4, 7, 14, 255],
      fontSettings: { sdf: true },
      background: false,
      parameters: { depthTest: false },
      pickable: false,
    });
    this._sync();
  }

  // Per-frame train heads (binary attributes for cheap re-upload).
  setTrains(positions, colors, radii, count, renderList) {
    this._renderList = renderList;
    this._frame++;
    this.layers.trains = new ScatterplotLayer({
      id: 'trains',
      data: {
        length: count,
        attributes: {
          getPosition: { value: positions.subarray(0, count * 2), size: 2 },
          getFillColor: { value: colors.subarray(0, count * 4), size: 4 },
          getRadius: { value: radii.subarray(0, count), size: 1 },
        },
      },
      radiusUnits: 'pixels',
      radiusMinPixels: 2,
      radiusMaxPixels: 9,
      stroked: false,
      pickable: true,
      parameters: { depthTest: false },
      updateTriggers: { getPosition: this._frame, getFillColor: this._frame, getRadius: this._frame },
    });
    this._sync();
  }

  // Highlight the selected run: full route polyline + a ring at its live position.
  setSelected(routePath, markerPos, color) {
    this.layers.selRoute = routePath
      ? new PathLayer({
          id: 'selRoute', data: [{ path: routePath }], getPath: (d) => d.path,
          getColor: color ? [...color, 240] : [120, 200, 255, 240], getWidth: 3,
          widthUnits: 'pixels', widthMinPixels: 2, capRounded: true, jointRounded: true,
          parameters: { depthTest: false }, pickable: false,
        })
      : null;
    this.layers.marker = markerPos
      ? new ScatterplotLayer({
          id: 'marker', data: [{ p: markerPos }], getPosition: (d) => d.p, getRadius: 7,
          radiusUnits: 'pixels', stroked: true, getLineColor: [255, 255, 255, 255], getLineWidth: 2,
          lineWidthUnits: 'pixels', getFillColor: color ? [...color, 70] : [120, 200, 255, 70],
          parameters: { depthTest: false }, pickable: false,
        })
      : null;
    this._sync();
  }

  _sync() {
    const L = this.layers;
    this.overlay.setProps({
      layers: [L.network, L.routesApprox, L.routes, L.selRoute, L.stations, L.trains, L.marker, L.labels].filter(Boolean),
    });
  }
}

function radiusOffset(cat) {
  return cat === 1 ? 7 : cat === 2 ? 5 : 4;
}
