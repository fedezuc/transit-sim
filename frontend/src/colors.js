// Delay -> colour. A perceptual ramp from teal (early/on-time) through yellow and
// orange to deep red/magenta (very late). Returns [r,g,b] (0-255).

const STOPS = [
  { d: -2, c: [80, 200, 255] }, // ahead of schedule
  { d: 0, c: [80, 220, 160] }, // on time
  { d: 3, c: [180, 230, 90] }, // slight
  { d: 6, c: [250, 210, 70] }, // noticeable
  { d: 11, c: [250, 150, 60] }, // late
  { d: 20, c: [240, 85, 70] }, // very late
  { d: 40, c: [220, 50, 120] }, // severe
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
