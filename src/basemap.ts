// Shared basemap styles for every MapLibre map on datamap.nyc.
//
// Until Dec 2026 each map pulled CARTO's raster tiles (dark_nolabels +
// dark_only_labels, or light_all). CARTO put those behind an API key, so the
// maps showed an "API KEY REQUIRED" placeholder. We now use OpenFreeMap's
// vector tiles (free, keyless, no usage limits: https://openfreemap.org).
// Its "dark" and "positron" styles are the OpenMapTiles ports of CARTO's own
// Dark Matter and Positron designs, so the look carries over.
//
// The style JSON is vendored in ./basemaps so the look is pinned and never
// shifts under us; only tiles, glyphs and sprites come from OpenFreeMap.

import type {
  LayerSpecification,
  StyleSpecification,
  SymbolLayerSpecification,
} from 'maplibre-gl';
import darkStyle from './basemaps/openfreemap-dark.json';
import positronStyle from './basemaps/openfreemap-positron.json';

export type BasemapVariant = 'dark' | 'light';

export interface BasemapOptions {
  /**
   * Opacity for basemap labels (0-1). The dark maps drew CARTO's label tiles
   * at 0.6 (0.5 on the 311 heatmap) so the data reads first.
   */
  labelOpacity?: number;
}

/**
 * Icon layers that weren't part of the CARTO raster look: one-way arrows
 * (dark), road shields and airport icons (positron).
 */
const DROPPED_LAYERS = new Set([
  'road_oneway',
  'road_oneway_opposite',
  'highway-shield-non-us',
  'highway-shield-us-interstate',
  'road_shield_us',
  'airport',
]);

/**
 * Dark Matter's GL port draws motorways and major roads as black bands with
 * grey casings, which reads heavy over our data. CARTO's raster tiles drew
 * them as quiet greys a step above the land, so match that.
 */
const DARK_PAINT_OVERRIDES: Record<string, Record<string, unknown>> = {
  highway_motorway_inner: {
    'line-color': ['interpolate', ['linear'], ['zoom'], 5.8, 'hsla(0,0%,85%,0.53)', 6, '#262626'],
  },
  highway_motorway_casing: { 'line-color': 'rgba(60,60,60,0.45)' },
  highway_major_inner: { 'line-color': '#1d1d1d' },
  highway_major_casing: { 'line-color': 'rgba(60,60,60,0.45)' },
  // Runways were pure black slashes across JFK/LGA; let them recede too.
  'aeroway-runway': { 'line-color': '#1a1a1a' },
  'aeroway-area': { 'fill-color': '#141414' },
};

function withLabelOpacity(layer: SymbolLayerSpecification, k: number): SymbolLayerSpecification {
  if (k >= 1) return layer;
  const paint = { ...(layer.paint ?? {}) } as Record<string, unknown>;
  for (const prop of ['text-opacity', 'icon-opacity']) {
    const cur = paint[prop];
    if (cur === undefined) paint[prop] = k;
    else if (typeof cur === 'number') paint[prop] = cur * k;
    // Zoom expressions must stay top-level, so they can't be wrapped in '*'.
    // The vendored styles have none; fail loudly if that ever changes.
    else throw new Error(`basemap: cannot scale expression ${prop} on ${layer.id}`);
  }
  return { ...layer, paint } as SymbolLayerSpecification;
}

function build(
  source: unknown,
  opts: BasemapOptions,
  overrides: Record<string, Record<string, unknown>> = {},
): StyleSpecification {
  const base = structuredClone(source) as StyleSpecification;
  const k = opts.labelOpacity ?? 1;

  const layers = base.layers
    .filter((l) => !DROPPED_LAYERS.has(l.id))
    .map((l) => {
      const o = overrides[l.id];
      return o ? ({ ...l, paint: { ...(l.paint ?? {}), ...o } } as LayerSpecification) : l;
    });
  for (const id of Object.keys(overrides)) {
    if (!layers.some((l) => l.id === id)) throw new Error(`basemap: override for missing layer ${id}`);
  }
  // CARTO's raster labels sat on top of the entire basemap. Mirror that by
  // moving every label (symbol) layer above all geometry, order preserved.
  const geometry: LayerSpecification[] = layers.filter((l) => l.type !== 'symbol');
  const labels = layers
    .filter((l): l is SymbolLayerSpecification => l.type === 'symbol')
    .map((l) => withLabelOpacity(l, k));

  // Drop sources no remaining layer uses (e.g. low-zoom shaded relief).
  const used = new Set(layers.map((l) => ('source' in l ? l.source : undefined)));
  const sources = Object.fromEntries(
    Object.entries(base.sources).filter(([id]) => used.has(id)),
  );

  return { ...base, sources, layers: [...geometry, ...labels] };
}

export function basemapStyle(variant: BasemapVariant, opts: BasemapOptions = {}): StyleSpecification {
  return variant === 'dark'
    ? build(darkStyle, opts, DARK_PAINT_OVERRIDES)
    : build(positronStyle, opts);
}

/**
 * Id of the lowest basemap label layer. Pass it as addLayer's beforeId to
 * draw data beneath the labels (what 'carto-labels' used to do).
 */
export function firstLabelLayerId(style: StyleSpecification): string {
  const l = style.layers.find((x) => x.type === 'symbol');
  if (!l) throw new Error('basemap: style has no label layers');
  return l.id;
}
