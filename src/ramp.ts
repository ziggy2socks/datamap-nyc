// Shared monochrome ramp for every suitability layer: white (low) → black (high).

/** Gray for position t ∈ [0,1] along the ramp: 0 = white, 1 = near-black. */
export function rampGray(t: number): string {
  const v = Math.round(255 - Math.max(0, Math.min(1, t)) * (255 - 17));
  return `rgb(${v},${v},${v})`;
}

/**
 * Position along the ramp for a value, given breakpoints spread evenly over
 * it (mirrors MapLibre's linear interpolate over the same stops).
 */
export function rampT(value: number, stops: number[], reverse = false): number {
  const n = stops.length - 1;
  let t: number;
  if (value <= stops[0]) t = 0;
  else if (value >= stops[n]) t = 1;
  else {
    let i = 0;
    while (value > stops[i + 1]) i++;
    t = (i + (value - stops[i]) / (stops[i + 1] - stops[i])) / n;
  }
  return reverse ? 1 - t : t;
}

/** Legend gradient for the ramp, low → high. */
export const GRAY_LEGEND = [0, 0.25, 0.5, 0.75, 1].map(rampGray);

/** Swatch color used for every layer toggle. */
export const RAMP_ACCENT = rampGray(0.85);

// Breakpoints shared by map expressions and detail panels.
export const STOPS = {
  park_score: [0, 25, 50, 75, 100],
  numfloors: [0, 5, 15, 30, 60],
  density: [0, 0.5, 2, 5, 10],
  yearbuilt: [1850, 1900, 1940, 1970, 2020],
  ela_percentile: [0, 25, 50, 75, 100],
  composite: [0, 20, 40, 60, 80, 100],
  canopy: [0, 10, 20, 35, 50],          // % canopy within ~100 m
  commute: [10, 30, 50, 70, 90],        // minutes; reversed (short = dark)
};

/**
 * Distinct grays for overlay components (weight bars, breakdown dots), so a
 * stacked weight bar still reads as separate segments without hue.
 */
export const FIELD_GRAYS: Record<string, string> = {
  park_score:  rampGray(1.0),
  el_ela_pct:  rampGray(0.84),
  floors_pct:  rampGray(0.68),
  year_pct:    rampGray(0.52),
  density_pct: rampGray(0.38),
  flood_100yr: rampGray(0.25),
  flood_storm: rampGray(0.14),
  canopy_rank: rampGray(0.92),
  transit_pct: rampGray(0.6),
  walk_pct:    rampGray(0.45),
  commute:     rampGray(0.3),
  commute_score: rampGray(0.3),
  cool_pct:    rampGray(0.76),
  air_pct:     rampGray(0.55),
  flood_future: rampGray(0.2),
  grocery_pct: rampGray(0.66),
  quiet_pct:   rampGray(0.48),
};

// ── Arbor ramp (from arborregions' similarity scale) ─────────────────────
// For "goodness" scores on a 0–100 percentile scale: cream → gold → orange →
// red → plum → blue, then a hard switch to teal from 85 so genuinely top
// parcels stand apart. Neutral facts (height, year, density) stay greyscale.
export const ARBOR_TEAL_FROM = 85;
export const ARBOR_STOPS: Array<[number, string]> = [
  [0, '#f6f0de'], [21, '#f4d696'], [37, '#eea04a'], [52, '#d6562e'], [65, '#b0283c'],
  [76, '#762c78'], [84, '#34608c'], [ARBOR_TEAL_FROM, '#1e8c88'], [100, '#0c6e68'],
];
export const ARBOR_LEGEND = ARBOR_STOPS.map(([, c]) => c);
export const ARBOR_ACCENT = '#1e8c88';
/** MapLibre expression: 0–100 input → arbor colour. */
export function arborRamp(input: unknown): unknown[] {
  return ['interpolate', ['linear'], input, ...ARBOR_STOPS.flat()];
}
/** Same in JS for detail panels. */
export function arborColor(v: number): string {
  const s = ARBOR_STOPS; if (v <= s[0][0]) return s[0][1];
  for (let i = 0; i < s.length - 1; i++) {
    const [a, ca] = s[i], [b, cb] = s[i + 1];
    if (v <= b) {
      const t = (v - a) / (b - a), h = (c: string, k: number) => parseInt(c.slice(1 + 2 * k, 3 + 2 * k), 16);
      return 'rgb(' + [0, 1, 2].map(k => Math.round(h(ca, k) + (h(cb, k) - h(ca, k)) * t)).join(',') + ')';
    }
  }
  return s[s.length - 1][1];
}

// ── Fact palettes ──────────────────────────────────────────────────────
// Neutral facts (not good/bad) get quiet single-hue ramps, light → dark,
// so they read as distinct layers without borrowing the score ramp.
export const FACT_PALETTES = {
  height:  ['#eef0f2', '#b9c2cc', '#6f7f91', '#2f3d4f', '#141c26'],   // slate
  year:    ['#f7f1e8', '#e2cfb8', '#b89270', '#7a5533', '#3a2614'],   // sepia: older = darker
  density: ['#f1f3ec', '#c3cdb0', '#7f9466', '#46593a', '#1f2a1a'],   // moss
} as const;
function lerpHex(a: string, b: string, t: number) {
  const h = (c: string, k: number) => parseInt(c.slice(1 + 2 * k, 3 + 2 * k), 16);
  return 'rgb(' + [0, 1, 2].map(k => Math.round(h(a, k) + (h(b, k) - h(a, k)) * t)).join(',') + ')';
}
/** JS colour along a 5-step palette for position t ∈ [0,1]. */
export function paletteColor(p: readonly string[], t: number): string {
  const x = Math.max(0, Math.min(1, t)) * (p.length - 1); const i = Math.min(p.length - 2, Math.floor(x));
  return lerpHex(p[i], p[i + 1], x - i);
}
