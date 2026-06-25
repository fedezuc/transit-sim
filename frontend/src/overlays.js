// Disruption / construction / weather overlays. Lazy-loads the prebuilt JSON,
// filters by the currently selected replay date, and pushes the result to the
// renderer. Each layer has an on/off toggle.
const cache = {};
async function load(name) {
  if (cache[name]) return cache[name];
  const r = await fetch(`data/${name}.json`);
  if (!r.ok) throw new Error(`${name}.json ${r.status}`);
  cache[name] = await r.json();
  return cache[name];
}

export class Overlays {
  constructor(renderer) {
    this.renderer = renderer;
    this.on = { disruptions: false, construction: false, weather: false };
    this.dateStr = null;
    this.counts = { disruptions: 0, construction: 0, weather: 0 };
    this.onCounts = null; // callback(counts)
  }

  // Day bounds (epoch seconds) for overlap tests against the selected date.
  _dayBounds() {
    if (!this.dateStr) return null;
    const t0 = Date.parse(this.dateStr + 'T00:00:00Z') / 1000;
    if (Number.isNaN(t0)) return null;
    return [t0, t0 + 86400];
  }

  setDate(dateStr) {
    this.dateStr = dateStr;
    if (this.on.disruptions) this._refresh('disruptions');
    if (this.on.construction) this._refresh('construction');
    if (this.on.weather) this._refresh('weather');
  }

  async toggle(layer, enabled) {
    this.on[layer] = enabled;
    if (!enabled) {
      if (layer === 'disruptions') this.renderer.setDisruptions(null);
      if (layer === 'construction') this.renderer.setConstruction(null);
      if (layer === 'weather') this.renderer.setWeather(null);
      this.counts[layer] = 0;
      this._emit();
      return;
    }
    await this._refresh(layer);
  }

  async _refresh(layer) {
    try {
      if (layer === 'weather') {
        const w = await load('weather');
        const day = this.dateStr && w.byDate[this.dateStr];
        const pts = [];
        if (day) for (const sid in day) {
          const st = w.stations[sid];
          if (!st) continue;
          const v = day[sid];
          pts.push({ lon: st[0], lat: st[1], name: st[2], t: v[0], precip: v[1], snow: v[2] });
        }
        this.counts.weather = pts.length;
        this.renderer.setWeather(pts);
      } else {
        const list = await load(layer);
        const b = this._dayBounds();
        const sel = b ? list.filter((d) => d.s <= b[1] && d.e >= b[0]) : list;
        this.counts[layer] = sel.length;
        if (layer === 'disruptions') this.renderer.setDisruptions(sel);
        else this.renderer.setConstruction(sel);
      }
    } catch (e) {
      console.error('overlay', layer, e);
    }
    this._emit();
  }

  _emit() { if (this.onCounts) this.onCounts(this.counts); }
}
