// Delay -> colour. Ported from the webapp's delay ramp: green (on-time/early)
// through amber to deep red (very late). Smoothly interpolated between the
// webapp's stepped thresholds so the train dots and tracks read as a gradient.
// Returns [r,g,b] (0-255).

const STOPS = [
  { d: -3, c: [46, 170, 110] }, // ahead of schedule (brighter green)
  { d: 1, c: [31, 157, 85] },   // on time            #1f9d55
  { d: 2, c: [123, 182, 98] },  // very slight         #7bb662
  { d: 3, c: [227, 181, 5] },   // slight              #e3b505
  { d: 5, c: [240, 140, 0] },   // noticeable          #f08c00
  { d: 8, c: [232, 89, 12] },   // late                #e8590c
  { d: 12, c: [201, 42, 42] },  // very late           #c92a2a
];

function lerp(a, b, t) {
  return [
    Math.round(a[0] + (b[0] - a[0]) * t),
    Math.round(a[1] + (b[1] - a[1]) * t),
    Math.round(a[2] + (b[2] - a[2]) * t),
  ];
}

export function delayColor(delayMin) {
  const d = delayMin == null ? 0 : delayMin;
  if (d <= STOPS[0].d) return STOPS[0].c;
  for (let i = 0; i < STOPS.length - 1; i++) {
    const a = STOPS[i];
    const b = STOPS[i + 1];
    if (d <= b.d) return lerp(a.c, b.c, (d - a.d) / (b.d - a.d));
  }
  return STOPS[STOPS.length - 1].c;
}

export function delayCss(delayMin) {
  const [r, g, b] = delayColor(delayMin);
  return `rgb(${r},${g},${b})`;
}

// Build the legend gradient bar markup.
export function legendStops() {
  return STOPS;
}
