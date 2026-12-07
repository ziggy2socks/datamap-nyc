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
};
