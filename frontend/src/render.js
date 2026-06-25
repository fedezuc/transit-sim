// Map + GPU rendering. MapLibre provides the canvas and camera; a deck.gl overlay
// draws, bottom to top: the full rail network (styled by electrification/speed),
// the active routes trains run on this window, the selected route, station dots,
// the delay-coloured train heads, a selection marker, and major-hub text labels.
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { MapboxOverlay } from '@deck.gl/mapbox';
import { ScatterplotLayer, PathLayer, TextLayer } from '@deck.gl/layers';

// Zoom at which station labels switch from plain city names ("Berlin") to full
// station names ("Berlin Hbf"). Roughly city level — tune to taste.
const LABEL_DETAIL_ZOOM = 7.5;

// Rail-network extent, used to frame the map on load.
const GERMANY_BBOX = [[5.7, 47.1], [15.3, 55.3]];

// Per-theme map palette. The page background itself is CSS (var(--bg) on #map),
// so the transparent map canvas always shows the right colour. Train-dot colours
// come from the delay ramp (colors.js) and read on both, so they're not themed.
const PALETTES = {
  dark: {
    netEl: [[86, 132, 178, 200], [70, 110, 152, 180], [56, 86, 120, 165]],
    netPlain: [54, 66, 86, 150],
    route: [96, 126, 168, 150],
    routeApprox: [78, 96, 124, 70],
    stationFill: [14, 20, 32, 220],
    stationLine: [180, 200, 225, 150],
    label: [206, 219, 236, 235],
    labelOutline: [4, 7, 14, 255],
    dotStroke: [7, 11, 19],
    markerLine: [255, 255, 255, 255],
  },
  light: {
    netEl: [[44, 98, 158, 205], [96, 134, 180, 175], [150, 172, 200, 150]],
    netPlain: [176, 188, 204, 150],
    route: [104, 134, 182, 165],
    routeApprox: [150, 166, 192, 95],
    stationFill: [255, 255, 255, 235],
    stationLine: [86, 112, 148, 200],
    label: [34, 50, 72, 245],
    labelOutline: [255, 255, 255, 230],
    dotStroke: [233, 237, 243],
    markerLine: [28, 42, 62, 255],
  },
};

// Network line styling. Electrified lines read brighter/cooler; width scales with
// max speed so the high-speed spine stands out.
function netColor(pal, el, spd) {
  if (el) {
    if (spd >= 200) return pal.netEl[0];
    if (spd >= 160) return pal.netEl[1];
    return pal.netEl[2];
  }
  return pal.netPlain;
}
function netWidth(spd, trk) {
  let w = spd >= 230 ? 1.5 : spd >= 160 ? 1.15 : spd >= 100 ? 0.85 : 0.62;
  if (trk === 2) w += 0.25;
  return w;
}

// Train-dot radius multiplier by zoom: small at national view (so dense hubs don't
// blob together), larger as you zoom in and the dots spread out.
function radiusScaleFor(z) {
  return Math.max(0.5, Math.min(1.7, 0.5 + (z - 5) * 0.17));
}

function flatToPairs(flat) {
  const path = new Array(flat.length / 2);
  for (let j = 0; j < path.length; j++) path[j] = [flat[j * 2], flat[j * 2 + 1]];
  return path;
}

export class Renderer {
  constructor(container, { onPick, onHover, theme = 'dark' }) {
    this.onPick = onPick;
    this.onHover = onHover;
    this.theme = PALETTES[theme] ? theme : 'dark';
    this.pal = PALETTES[this.theme];
    // Self-contained style — no external tiles, so the app runs fully offline. The
    // DB network itself is the basemap, per the brief. No background layer: the map
    // canvas is transparent and the themed page background (#map { background })
    // shows through, so it stays in sync with the theme with no layer juggling.
    this.map = new maplibregl.Map({
      container,
      style: {
        version: 8,
        sources: {},
        glyphs: 'https://localhost/{fontstack}/{range}.pbf', // satisfies the validator; never fetched
        layers: [],
      },
      center: [10.45, 51.15],
      zoom: 5.3,
      minZoom: 4.6,
      maxZoom: 14,
      // Keep the camera on Germany — a generously padded national bbox so the
      // network can't be panned off-screen or zoomed out into empty space. Kept
      // loose enough that framing the country never forces a crop.
      maxBounds: [[-1.0, 44.5], [22.0, 57.5]],
      attributionControl: false,
      dragRotate: false,
    });
    this.map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right');
    // Frame the rail network to the viewport regardless of window size (robust on
    // short or tall screens). Synchronous so it doesn't wait on the deferred 'load'.
    this.map.fitBounds(GERMANY_BBOX, { padding: { top: 28, bottom: 66, left: 24, right: 24 }, duration: 0 });
    this.overlay = new MapboxOverlay({
      // Interleaved: deck draws into MapLibre's own GL canvas (one canvas), so the
      // layers composite directly over the background colour. A separate overlay
      // canvas leaves a faint tint that's invisible on the dark theme but greys out
      // the light one.
      interleaved: true,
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
    this._netRaw = null;
    this._legsRaw = null;
    this._trainProps = null;
    this._labelBucket = -1;
    this._radiusScale = radiusScaleFor(5.4);
    this.map.on('zoom', () => {
      const s = radiusScaleFor(this.map.getZoom());
      if (s !== this._radiusScale) {
        this._radiusScale = s;
        if (this._trainProps) this._buildTrains(); // rescale even while paused
      }
      this._refreshLabels();
    });
  }

  // Swap the map palette and rebuild every themed layer from stored raw inputs.
  setTheme(mode) {
    if (!PALETTES[mode] || mode === this.theme) return;
    this.theme = mode;
    this.pal = PALETTES[mode];
    // The page background is CSS (var(--bg) on #map) and is switched by main.js,
    // so here we only rebuild the deck layers in the new palette.
    if (this._netRaw) this.setNetwork(this._netRaw);
    if (this._legsRaw) this.setRoutes(this._legsRaw);
    if (this._stations) {
      this._buildStations();
      this._lastLabelZoom = -99;
      this._lastDetail = undefined;
      this._refreshLabels();
    }
    if (this._trainProps) this._buildTrains();
    this._sync();
  }

  setNetwork(net) {
    this._netRaw = net;
    const pal = this.pal;
    const data = net.lines.map((flat, i) => ({
      path: flatToPairs(flat),
      c: netColor(pal, net.el ? net.el[i] : 0, net.spd ? net.spd[i] : 0),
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
    this._legsRaw = legs;
    const pal = this.pal;
    const real = [];
    const approx = [];
    for (const flat of legs) (flat.length > 4 ? real : approx).push({ path: flatToPairs(flat) });
    this.layers.routes = new PathLayer({
      id: 'routes', data: real, getPath: (d) => d.path,
      getColor: pal.route, getWidth: 1.3, widthUnits: 'pixels', widthMinPixels: 0.9,
      capRounded: true, jointRounded: true, parameters: { depthTest: false }, pickable: false,
    });
    this.layers.routesApprox = new PathLayer({
      id: 'routesApprox', data: approx, getPath: (d) => d.path,
      getColor: pal.routeApprox, getWidth: 0.8, widthUnits: 'pixels', widthMinPixels: 0.5,
      parameters: { depthTest: false }, pickable: false,
    });
    this._sync();
  }

  setStations(payload) {
    this._stations = payload.stations || [];
    this._buildStations();
    this._lastLabelZoom = -99;
    this._refreshLabels();
    this._sync();
  }

  _buildStations() {
    const pal = this.pal;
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
      getLineColor: pal.stationLine,
      getFillColor: pal.stationFill,
      parameters: { depthTest: false },
      pickable: false,
    });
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
    const pal = this.pal;
    this.layers.labels = new TextLayer({
      id: 'labels',
      data: kept,
      characterSet: 'auto',
      getPosition: (d) => [d.lon, d.lat],
      // Zoomed out: trim the ubiquitous " Hbf" to a clean city name. Zoomed in:
      // keep the full station name so the actual station reads correctly.
      getText: (d) => (detail ? (d.name || '') : (d.name || '').replace(/\s+Hbf$/, '')),
      getSize: (d) => (d.cat === 1 ? 12.5 : d.cat === 2 ? 11 : 10),
      sizeUnits: 'pixels',
      getColor: pal.label,
      getTextAnchor: 'start',
      getAlignmentBaseline: 'center',
      getPixelOffset: (d) => [radiusOffset(d.cat), 0],
      fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
      fontWeight: 600,
      outlineWidth: 2.5,
      outlineColor: pal.labelOutline,
      fontSettings: { sdf: true },
      background: false,
      parameters: { depthTest: false },
      pickable: false,
      updateTriggers: { getText: detail, getColor: this.theme },
    });
    this._sync();
  }

  // Per-frame train heads (binary attributes for cheap re-upload).
  setTrains(positions, colors, radii, count, renderList) {
    this._renderList = renderList;
    this._frame++;
    this._trainProps = { positions, colors, radii, count };
    this._buildTrains();
  }

  _buildTrains() {
    const { positions, colors, radii, count } = this._trainProps;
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
      radiusScale: this._radiusScale,
      radiusMinPixels: 1.5,
      radiusMaxPixels: 9,
      // A thin background-coloured ring separates overlapping dots in dense hubs.
      stroked: true,
      lineWidthUnits: 'pixels',
      getLineWidth: 0.8,
      lineWidthMinPixels: 0.5,
      lineWidthMaxPixels: 1.2,
      getLineColor: this.pal.dotStroke,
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
          radiusUnits: 'pixels', stroked: true, getLineColor: this.pal.markerLine, getLineWidth: 2,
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
