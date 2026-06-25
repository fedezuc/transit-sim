// Map + GPU rendering. MapLibre provides the canvas and camera; a deck.gl overlay
// draws, bottom to top: the full rail network, active routes, the selected route,
// weather blobs, construction diamonds, disruption stretches, station rings, a
// region focus mask, the trains, a marker, disruption triangles, the focus ring,
// and labels. Each feature class has a distinct silhouette so they never blur
// together: stations = hollow rings, trains = solid dots, disruptions = warning
// triangles, construction = hazard diamonds, weather = soft blobs.
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { MapboxOverlay } from '@deck.gl/mapbox';
import { ScatterplotLayer, PathLayer, TextLayer, PolygonLayer, IconLayer } from '@deck.gl/layers';
import { delayColor } from './colors.js';

const LABEL_DETAIL_ZOOM = 7.5;

const PALETTES = {
  dark: {
    netEl: [[86, 132, 178, 200], [70, 110, 152, 180], [56, 86, 120, 165]],
    netPlain: [54, 66, 86, 150],
    route: [96, 126, 168, 150],
    routeApprox: [78, 96, 124, 70],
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
    label: [34, 50, 72, 245],
    labelOutline: [255, 255, 255, 230],
    dotStroke: [233, 237, 243],
    markerLine: [28, 42, 62, 255],
  },
};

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
function radiusScaleFor(z) {
  return Math.max(0.5, Math.min(1.7, 0.5 + (z - 5) * 0.17));
}
function flatToPairs(flat) {
  const path = new Array(flat.length / 2);
  for (let j = 0; j < path.length; j++) path[j] = [flat[j * 2], flat[j * 2 + 1]];
  return path;
}

export function restrictionColor(r) {
  if (r === 'SCHWER') return [225, 45, 45];
  if (r === 'MITTEL') return [240, 140, 0];
  return [235, 200, 60];
}
const TSTOPS = [
  { t: -10, c: [60, 100, 220] }, { t: 0, c: [80, 170, 230] }, { t: 8, c: [90, 200, 170] },
  { t: 16, c: [220, 210, 90] }, { t: 24, c: [240, 150, 60] }, { t: 32, c: [225, 70, 60] },
];
export function tempColor(t) {
  if (t == null) return [150, 160, 175];
  if (t <= TSTOPS[0].t) return TSTOPS[0].c;
  for (let i = 0; i < TSTOPS.length - 1; i++) {
    const a = TSTOPS[i], b = TSTOPS[i + 1];
    if (t <= b.t) {
      const f = (t - a.t) / (b.t - a.t);
      return [Math.round(a.c[0] + (b.c[0] - a.c[0]) * f), Math.round(a.c[1] + (b.c[1] - a.c[1]) * f), Math.round(a.c[2] + (b.c[2] - a.c[2]) * f)];
    }
  }
  return TSTOPS[TSTOPS.length - 1].c;
}

// --- icon factory (SVG data URIs; baked colours so symbols stay legible) -----
const svgURI = (svg) => 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
function triIcon(fill) {
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'>` +
    `<path d='M32 5 L61 57 H3 Z' fill='${fill}' stroke='#ffffff' stroke-width='3.5' stroke-linejoin='round'/>` +
    `<rect x='29' y='24' width='6' height='16' rx='2.5' fill='#ffffff'/>` +
    `<circle cx='32' cy='48' r='3.6' fill='#ffffff'/></svg>`;
  return { url: svgURI(svg), width: 64, height: 64, anchorX: 32, anchorY: 36, mask: false };
}
const DIS_ICONS = { SCHWER: triIcon('#e12d2d'), MITTEL: triIcon('#f08c00'), LEICHT: triIcon('#ebc83c') };
const disIcon = (r) => DIS_ICONS[r] || DIS_ICONS.LEICHT;
const CON_ICON = (() => {
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'>` +
    `<g transform='rotate(45 32 32)'><rect x='15' y='15' width='34' height='34' rx='7' fill='#f5a91e' stroke='#1c1409' stroke-width='3.5'/></g>` +
    `<path d='M23 41 L41 23 M28 46 L46 28' stroke='#1c1409' stroke-width='4.5' stroke-linecap='round'/></svg>`;
  return { url: svgURI(svg), width: 64, height: 64, anchorX: 32, anchorY: 32, mask: false };
})();

export class Renderer {
  constructor(container, { onPick, onHover, onFeature, theme = 'dark' }) {
    this.onPick = onPick;
    this.onHover = onHover;
    this.onFeature = onFeature || (() => {});
    this.theme = PALETTES[theme] ? theme : 'dark';
    this.pal = PALETTES[this.theme];
    this.map = new maplibregl.Map({
      container,
      style: { version: 8, sources: {}, glyphs: 'https://localhost/{fontstack}/{range}.pbf', layers: [] },
      center: [10.3, 51.1],
      zoom: 5.4,
      minZoom: 4,
      maxZoom: 14,
      attributionControl: false,
      dragRotate: false,
    });
    this.map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right');
    this.overlay = new MapboxOverlay({
      interleaved: true,
      layers: [],
      pickingRadius: 5,
      getCursor: ({ isHovering }) => (isHovering ? 'pointer' : 'grab'),
      onClick: (info) => {
        const id = info && info.layer && info.layer.id;
        if (id === 'trains' && info.index >= 0 && this._renderList) this.onPick(this._renderList[info.index], info);
        else if (id === 'stationsRich' && info.object) this.onFeature('station', info.object, info);
        else if (id === 'disruptions' && info.object) this.onFeature('disruption', info.object, info);
        else if (id === 'construction' && info.object) this.onFeature('construction', info.object, info);
        else if (id === 'weather' && info.object) this.onFeature('weather', info.object, info);
        else this.onPick(null, info);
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
      network: null, routesApprox: null, routes: null, selRoute: null,
      weather: null, construction: null, disrPath: null, stationsRich: null,
      focusDim: null, trains: null, marker: null, disruptions: null, focusRing: null, labels: null,
    };
    this._labelsEnabled = false;
    this._stationsRichRaw = null;
    this._frame = 0;
    this._stations = null;
    this._netRaw = null;
    this._legsRaw = null;
    this._trainProps = null;
    this._radiusScale = radiusScaleFor(5.4);
    this.map.on('zoom', () => {
      const s = radiusScaleFor(this.map.getZoom());
      if (s !== this._radiusScale) {
        this._radiusScale = s;
        if (this._trainProps) this._buildTrains();
      }
      this._refreshLabels();
    });
  }

  setTheme(mode) {
    if (!PALETTES[mode] || mode === this.theme) return;
    this.theme = mode;
    this.pal = PALETTES[mode];
    if (this._netRaw) this.setNetwork(this._netRaw);
    if (this._legsRaw) this.setRoutes(this._legsRaw);
    if (this._stations) {
      this._lastLabelZoom = -99;
      this._lastDetail = undefined;
      this._refreshLabels();
    }
    if (this._stationsRichRaw) this.setStationsRich(this._stationsRichRaw);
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
      id: 'network', data, getPath: (d) => d.path, getColor: (d) => d.c, getWidth: (d) => d.w,
      widthUnits: 'pixels', widthMinPixels: 0.5, capRounded: true, jointRounded: true,
      parameters: { depthTest: false }, pickable: false,
    });
    this._sync();
  }

  setRoutes(legs) {
    this._legsRaw = legs;
    const pal = this.pal;
    const real = [];
    const approx = [];
    for (const flat of legs) (flat.length > 4 ? real : approx).push({ path: flatToPairs(flat) });
    this.layers.routes = new PathLayer({
      id: 'routes', data: real, getPath: (d) => d.path, getColor: pal.route, getWidth: 1.3,
      widthUnits: 'pixels', widthMinPixels: 0.9, capRounded: true, jointRounded: true,
      parameters: { depthTest: false }, pickable: false,
    });
    this.layers.routesApprox = new PathLayer({
      id: 'routesApprox', data: approx, getPath: (d) => d.path, getColor: pal.routeApprox, getWidth: 0.8,
      widthUnits: 'pixels', widthMinPixels: 0.5, parameters: { depthTest: false }, pickable: false,
    });
    this._sync();
  }

  // The base map keeps hub coordinates only for label de-cluttering; the visible,
  // clickable station markers come from setStationsRich.
  setStations(payload) {
    this._stations = payload.stations || [];
    this._lastLabelZoom = -99;
    this._refreshLabels();
    this._sync();
  }

  // Clickable station markers: hollow rings (so they read differently from the
  // solid train dots), sized by traffic and coloured by average delay.
  setStationsRich(list) {
    this._stationsRichRaw = list;
    if (!list || !list.length) { this.layers.stationsRich = null; this._sync(); return; }
    this.layers.stationsRich = new ScatterplotLayer({
      id: 'stationsRich', data: list, getPosition: (d) => [d.lon, d.lat],
      getRadius: (d) => 2.6 + Math.min(9, Math.sqrt(d.n || 1) / 40),
      radiusUnits: 'pixels', radiusMinPixels: 2.6, radiusMaxPixels: 15,
      stroked: true, filled: true,
      getFillColor: (d) => [...delayColor(d.avg), 45],
      lineWidthUnits: 'pixels', getLineWidth: 1.8, lineWidthMinPixels: 1.3, lineWidthMaxPixels: 2.6,
      getLineColor: (d) => [...delayColor(d.avg), 255],
      parameters: { depthTest: false }, pickable: true, autoHighlight: true, highlightColor: [255, 255, 255, 110],
    });
    this._sync();
  }

  // Disruptions: warning-triangle icons coloured by severity + the affected stretch.
  setDisruptions(list) {
    if (!list || !list.length) { this.layers.disruptions = null; this.layers.disrPath = null; this._sync(); return; }
    const lines = list.filter((d) => d.p && d.p.length > 1).map((d) => ({ path: d.p, c: restrictionColor(d.r) }));
    this.layers.disrPath = new PathLayer({
      id: 'disrPath', data: lines, getPath: (d) => d.path, getColor: (d) => [...d.c, 190], getWidth: 3,
      widthUnits: 'pixels', widthMinPixels: 2, capRounded: true, jointRounded: true,
      parameters: { depthTest: false }, pickable: false,
    });
    this.layers.disruptions = new IconLayer({
      id: 'disruptions', data: list, getPosition: (d) => d.p[0], getIcon: (d) => disIcon(d.r),
      getSize: (d) => (d.r === 'SCHWER' ? 28 : 23), sizeUnits: 'pixels', billboard: true,
      parameters: { depthTest: false }, pickable: true,
    });
    this._sync();
  }

  // Construction sites: amber hazard diamonds.
  setConstruction(list) {
    if (!list || !list.length) { this.layers.construction = null; this._sync(); return; }
    this.layers.construction = new IconLayer({
      id: 'construction', data: list, getPosition: (d) => [d.lon, d.lat], getIcon: () => CON_ICON,
      getSize: 17, sizeUnits: 'pixels', billboard: true, parameters: { depthTest: false }, pickable: true,
    });
    this._sync();
  }

  // Weather: soft, semi-transparent temperature blobs (a distinct, diffuse look).
  setWeather(points) {
    if (!points || !points.length) { this.layers.weather = null; this._sync(); return; }
    this.layers.weather = new ScatterplotLayer({
      id: 'weather', data: points, getPosition: (d) => [d.lon, d.lat], getRadius: (d) => 6 + Math.min(9, (d.precip || 0) * 0.8),
      radiusUnits: 'pixels', radiusMinPixels: 4, radiusMaxPixels: 18, opacity: 0.45, stroked: false,
      getFillColor: (d) => [...tempColor(d.t), 140], parameters: { depthTest: false }, pickable: true,
    });
    this._sync();
  }

  setLabelsEnabled(on) {
    this._labelsEnabled = !!on;
    this._lastLabelZoom = -99;
    this._lastDetail = undefined;
    this._refreshLabels();
  }

  _refreshLabels() {
    if (!this._stations) return;
    if (!this._labelsEnabled) {
      if (this.layers.labels) { this.layers.labels = null; this._sync(); }
      return;
    }
    const z = this.map.getZoom();
    const detail = z >= LABEL_DETAIL_ZOOM;
    if (Math.abs(z - this._lastLabelZoom) < 0.35 && detail === this._lastDetail) return;
    this._lastLabelZoom = z;
    this._lastDetail = detail;
    const maxCat = z >= 7.6 ? 3 : z >= 6.3 ? 2 : 1;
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
          if (dx * dx + dy * dy < min2) { ok = false; break; }
        }
      }
      if (ok) kept.push(s);
    }
    const pal = this.pal;
    this.layers.labels = new TextLayer({
      id: 'labels', data: kept, characterSet: 'auto', getPosition: (d) => [d.lon, d.lat],
      getText: (d) => (detail ? (d.name || '') : (d.name || '').replace(/\s+Hbf$/, '')),
      getSize: (d) => (d.cat === 1 ? 12.5 : d.cat === 2 ? 11 : 10), sizeUnits: 'pixels', getColor: pal.label,
      getTextAnchor: 'start', getAlignmentBaseline: 'center', getPixelOffset: (d) => [radiusOffset(d.cat), 0],
      fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif', fontWeight: 600,
      outlineWidth: 2.5, outlineColor: pal.labelOutline, fontSettings: { sdf: true }, background: false,
      parameters: { depthTest: false }, pickable: false, updateTriggers: { getText: detail, getColor: this.theme },
    });
    this._sync();
  }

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
      data: { length: count, attributes: {
        getPosition: { value: positions.subarray(0, count * 2), size: 2 },
        getFillColor: { value: colors.subarray(0, count * 4), size: 4 },
        getRadius: { value: radii.subarray(0, count), size: 1 },
      } },
      radiusUnits: 'pixels', radiusScale: this._radiusScale, radiusMinPixels: 1.5, radiusMaxPixels: 9,
      stroked: true, lineWidthUnits: 'pixels', getLineWidth: 0.8, lineWidthMinPixels: 0.5, lineWidthMaxPixels: 1.2,
      getLineColor: this.pal.dotStroke, pickable: true, parameters: { depthTest: false },
      updateTriggers: { getPosition: this._frame, getFillColor: this._frame, getRadius: this._frame },
    });
    this._sync();
  }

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

  setFocus(rings) {
    if (!rings || !rings.length) return this.clearFocus();
    const outer = [[-30, 30], [40, 30], [40, 72], [-30, 72], [-30, 30]];
    this.layers.focusDim = new PolygonLayer({
      id: 'focusDim', data: [{ polygon: [outer, ...rings] }], getPolygon: (d) => d.polygon,
      getFillColor: [5, 8, 15, 150], stroked: false, filled: true, pickable: false, parameters: { depthTest: false },
    });
    this.layers.focusRing = new PathLayer({
      id: 'focusRing', data: rings.map((r) => ({ path: r })), getPath: (d) => d.path, getColor: [122, 217, 255, 235],
      getWidth: 2.4, widthUnits: 'pixels', widthMinPixels: 1.6, capRounded: true, jointRounded: true,
      parameters: { depthTest: false }, pickable: false,
    });
    this._sync();
  }

  clearFocus() {
    this.layers.focusDim = null;
    this.layers.focusRing = null;
    this._sync();
  }

  _sync() {
    const L = this.layers;
    this.overlay.setProps({
      layers: [
        L.network, L.routesApprox, L.routes, L.selRoute, L.weather, L.construction, L.disrPath,
        L.stationsRich, L.focusDim, L.trains, L.marker, L.disruptions, L.focusRing, L.labels,
      ].filter(Boolean),
    });
  }
}

function radiusOffset(cat) {
  return cat === 1 ? 7 : cat === 2 ? 5 : 4;
}
