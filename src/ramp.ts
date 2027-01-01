// Colour ramps for the suitability map.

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

// ── Daylight palettes (Genius Loci, Dec 2026) ────────────────────────────
// Every layer gets its own five-stop sRGB ramp: near-white = less, deep and
// saturated = more of what the layer is named for. Hues are borrowed from the
// matching Genius Loci measure where there is one (tree cover, heat, density,
// walkability, food…) so the two sites read as one family. Stops sit at
// 0/25/50/75/100 of the layer's scale.
export const DAYLIGHT = {
  park_score:  ['#edfff5', '#90f1cb', '#19d6a8', '#00969c', '#07406c'],   // mint → deep teal
  canopy:      ['#f1f8dd', '#b8ed67', '#4ed575', '#00a17c', '#004453'],   // GL tree cover
  heat:        ['#fff8d5', '#ffdf4b', '#ff8b29', '#f33840', '#8c124a'],   // GL July highs
  air:         ['#fff8d3', '#bcefaa', '#26dbba', '#0089c6', '#24378a'],   // GL dew point: cleaner = deeper
  quiet:       ['#fff0fa', '#fdb5f0', '#ef70df', '#a935d0', '#48156e'],   // pink → plum
  commute:     ['#eef8ff', '#99e0ff', '#409dff', '#2247e8', '#384ba9'],   // GL drive to a city
  grocery:     ['#fff4e2', '#ffc343', '#ff7728', '#ff303d', '#950450'],   // GL food & drink
  transit:     ['#eafffa', '#6deadd', '#00b6cc', '#1365bb', '#365493'],   // GL drive to airport
  walk:        ['#faf8ff', '#ede5ff', '#c7a5ff', '#8134ed', '#32066f'],   // GL walkability
  school:      ['#ecfaff', '#a9e8ee', '#52ccdb', '#0c93b1', '#104570'],   // GL test scores
  height:      ['#fff5c2', '#ffd256', '#ff813a', '#e63455', '#591768'],   // GL terrain relief
  year:        ['#edfbff', '#8ce8fa', '#1ab5fc', '#2a5df5', '#331489'],   // older = deeper indigo
  density:     ['#fff1f7', '#ffbdda', '#ff61ac', '#ec1365', '#630553'],   // GL population density
} as const;
export type PaletteKey = keyof typeof DAYLIGHT;

/** Layer id → palette. Heat is drawn as heat (hot = deep), from 100 − cool_pct. */
export const LAYER_PALETTE: Record<string, PaletteKey> = {
  park_score: 'park_score', canopy_pct: 'canopy', cool_pct: 'heat', air_pct: 'air',
  quiet_pct: 'quiet', commute: 'commute', grocery_pct: 'grocery', transit_pct: 'transit',
  walk_pct: 'walk', school_zones: 'school', numfloors: 'height', yearbuilt: 'year', density: 'density',
};

/** Water blues for flood layers (GL distance-to-water, deepest = wettest). */
export const FLOOD = {
  today: '#18258e', by2050: '#1764ff', by2080: '#26ceff',
  fema: '#1764ff', storm: '#00b6cc',
} as const;
export const OPEN_SPACE = '#00a75d';

/** Accent (swatch) colour for a palette: its fourth stop. */
export const accent = (k: PaletteKey) => DAYLIGHT[k][3];

/** MapLibre expression: 0–100 input → palette colour. */
export function paletteExpr(k: PaletteKey, input: unknown): unknown[] {
  return ['interpolate', ['linear'], input, ...DAYLIGHT[k].flatMap((c, i) => [i * 25, c])];
}

/** JS colour for a 0–100 value on a palette. */
export const paletteAt = (k: PaletteKey, v: number) => paletteColor(DAYLIGHT[k], v / 100);

// ── Match ramp (Genius Loci) ─────────────────────────────────────────────
// Overlay composites and quiz scores: peach → coral → pink → magenta →
// violet. The top of the scale is deliberately narrow so only the best
// parcels turn violet.
export const MATCH_STOPS: Array<[number, string]> = [
  [0, '#fff4ed'], [35, '#ffb295'], [50, '#ff695c'], [62, '#ff3972'],
  [72, '#d01aca'], [84, '#7925ff'], [100, '#4100ae'],
];
export const MATCH_LEGEND = MATCH_STOPS.map(([, c]) => c);
export const SPECTRUM = 'linear-gradient(90deg,#ff695c,#ff3972,#7925ff)';
export function matchExpr(input: unknown): unknown[] {
  return ['interpolate', ['linear'], input, ...MATCH_STOPS.flat()];
}
export function matchColor(v: number): string {
  const s = MATCH_STOPS; if (v <= s[0][0]) return s[0][1];
  for (let i = 0; i < s.length - 1; i++) {
    const [a, ca] = s[i], [b, cb] = s[i + 1];
    if (v <= b) return lerpHex(ca, cb, (v - a) / (b - a));
  }
  return s[s.length - 1][1];
}

/** Overlay component colours (weight bars, breakdown dots): each field's own hue. */
export const FIELD_COLORS: Record<string, string> = {
  park_score:  accent('park_score'),
  el_ela_pct:  accent('school'),
  floors_pct:  accent('height'),
  year_pct:    accent('year'),
  density_pct: accent('density'),
  flood_100yr: FLOOD.fema,
  flood_storm: FLOOD.storm,
  canopy_rank: accent('canopy'),
  transit_pct: accent('transit'),
  walk_pct:    accent('walk'),
  commute:     accent('commute'),
  commute_score: accent('commute'),
  cool_pct:    accent('heat'),
  air_pct:     accent('air'),
  flood_future: FLOOD.today,
  grocery_pct: accent('grocery'),
  quiet_pct:   accent('quiet'),
};

function lerpHex(a: string, b: string, t: number) {
  const h = (c: string, k: number) => parseInt(c.slice(1 + 2 * k, 3 + 2 * k), 16);
  return 'rgb(' + [0, 1, 2].map(k => Math.round(h(a, k) + (h(b, k) - h(a, k)) * t)).join(',') + ')';
}
/** JS colour along a 5-step palette for position t ∈ [0,1]. */
export function paletteColor(p: readonly string[], t: number): string {
  const x = Math.max(0, Math.min(1, t)) * (p.length - 1); const i = Math.min(p.length - 2, Math.floor(x));
  return lerpHex(p[i], p[i + 1], x - i);
}
