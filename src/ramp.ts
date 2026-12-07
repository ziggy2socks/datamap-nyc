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
};
