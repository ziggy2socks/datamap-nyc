import { useEffect, useRef, useState, useCallback } from 'react';
import maplibregl from 'maplibre-gl';
import { Protocol } from 'pmtiles';
import 'maplibre-gl/dist/maplibre-gl.css';
import { basemapStyle } from './basemap';
import type { ParcelProperties, SchoolZoneProperties, Layer, LayerInfo, Overlay } from './types';
import { LAYER_GROUPS, LAYERS, LAND_USE_COLORS, LAND_USE_LABELS } from './layers';
import { FIELD_COLORS, RAMP_ACCENT, rampGray, rampT, STOPS, DAYLIGHT, FLOOD, OPEN_SPACE, LAYER_PALETTE, accent, paletteExpr, paletteAt, paletteColor, matchExpr, matchColor, type PaletteKey } from './ramp';
import nycBoundary from './nyc_boundary.json';
import { OverlayPanel } from './OverlayPanel';
import { initOverlays, computeComposite, getLayerBreakdown } from './overlays';
import { loadMetrics, loadAccess, loadBusAccess, commuteTimes, commuteScore, walkMinutes, METRIC_FIELDS, type Metrics } from './metrics';
import { commuteFromStops } from './transit';
import './App.css';

type ZoneType = 'elementary' | 'middle' | 'high';
type GeoResult = { properties?: { label?: string; name?: string }; geometry: { coordinates: [number, number] } };

// Parcel footprint PMTiles on R2. VITE_PMTILES_URL (Vercel env) points at the
// original point tileset; the polygon file sits beside it in the same bucket.
const POLYGON_PMTILES_URL = import.meta.env.VITE_PMTILES_URL
  ? import.meta.env.VITE_PMTILES_URL.replace('parcels.pmtiles', 'parcels_polygon_v2.pmtiles')
  : '/data/parcels_polygon.pmtiles';

// ── Parcel layer registry ─────────────────────────────────────
// Sidebar layer id → MapLibre layer id (a dot layer plus a "-poly" fill twin).
const PARCEL_DATA_LAYERS = [
  { layerId: 'park_score',  mapId: 'parcels-park-score'  },
  // School zone quality painted onto each parcel (el_ela_pct); zone outlines stay on top
  { layerId: 'school_zones', mapId: 'parcels-school' },
  { layerId: 'flood_100yr', mapId: 'parcels-flood-100yr' },
  { layerId: 'flood_storm', mapId: 'parcels-flood-storm' },
  { layerId: 'numfloors',   mapId: 'parcels-height'      },
  { layerId: 'density',     mapId: 'parcels-density'     },
  { layerId: 'yearbuilt',   mapId: 'parcels-yearbuilt'   },
  { layerId: 'landuse',     mapId: 'parcels-landuse'     },
  { layerId: 'canopy_pct',  mapId: 'parcels-canopy'      },
  { layerId: 'commute',     mapId: 'parcels-commute'     },
  { layerId: 'transit_pct', mapId: 'parcels-transit'     },
  { layerId: 'walk_pct',    mapId: 'parcels-walk'        },
  { layerId: 'cool_pct',    mapId: 'parcels-heat'        },
  { layerId: 'air_pct',     mapId: 'parcels-air'         },
  { layerId: 'flood_future', mapId: 'parcels-flood-future' },
  { layerId: 'grocery_pct', mapId: 'parcels-grocery' },
  { layerId: 'quiet_pct',   mapId: 'parcels-quiet' },
] as const;

// Fields delivered per parcel via feature-state (public/data/metrics), not in
// the parcel tiles. Blocks carry static means in their tiles; commute is
// dynamic at both scales.
const STATE_FIELDS = new Set<string>([...METRIC_FIELDS, 'commute', 'commute_score']);
/** Read a field at a given scale: tile property, or feature-state for metrics. */
function fieldExpr(field: string, tier: 'block' | 'poly'): unknown {
  const viaState = STATE_FIELDS.has(field) && (tier === 'poly' || field.startsWith('commute'));
  return viaState ? ['feature-state', field] : ['get', field];
}

// Two geometric scales, one color language:
//   <id>-block  tax blocks (parcels aggregated, area-weighted)  z9 → ~14
//   <id>-poly   individual parcel footprints (MapPLUTO)          ~13.5 →
// Parcel tiles thin out below z14 (too many tiny shapes per tile), so blocks
// carry the city scale and the two crossfade over PARCEL_FADE. Every zoom
// shows complete data; nothing pops in or out.
// Parcel tiles (parcels_polygon_v2) exist from z14 and hold every lot
// (no thinning); blocks stay underneath until they load.
const PARCEL_FADE: [number, number] = [14, 14.6];
const MIN_ZOOM = 9;

// Must match the breakpoint in App.css
const MOBILE_QUERY = '(max-width: 768px)';

/**
 * Opacity that crossfades blocks → parcels across PARCEL_FADE.
 * `base` may be a number or a data expression (binary flood layers);
 * zoom stays the top-level interpolate, as MapLibre requires.
 */
function fadeOpacity(base: unknown, tier: 'block' | 'poly'): unknown {
  const [z0, z1] = PARCEL_FADE;
  // Blocks never fade out: they stay underneath as a continuous floor, so a
  // lot that is missing or still loading shows its block's value instead of
  // a white hole. Parcels fade in on top.
  return tier === 'block'
    ? base
    : ['interpolate', ['linear'], ['zoom'], z0, 0, z1, base];
}

// Tax-block aggregate tiles, built by scripts/build_block_tiles.py
const BLOCKS_PMTILES_URL = '/data/parcels_blocks.pmtiles';

// Register PMTiles protocol
const protocol = new Protocol();
maplibregl.addProtocol('pmtiles', protocol.tile);

// ── Overlay breakdown colors (matching OverlayPanel.tsx FIELD_COLORS) ────────
const BREAKDOWN_COLORS = FIELD_COLORS;

// ── Shared info panel ────────────────────────────────────────

function LayerInfoPanel({ info }: { info: LayerInfo }) {
  return (
    <div className="detail-methodology">
      <p>{info.what}</p>
      {info.how && <p>{info.how}</p>}
      {info.formula && (
        <p className="detail-methodology-formula">{info.formula}</p>
      )}
      {info.caveats && (
        <p className="detail-methodology-caveat"><strong>Note:</strong> {info.caveats}</p>
      )}
      <p className="detail-methodology-src">{info.source}</p>
    </div>
  );
}

// ── Color helpers ─────────────────────────────────────────────

function getParkScoreColor(score: number): string {
  return paletteAt('park_score', score);
}

function getHeightColor(floors: number): string {
  return paletteColor(DAYLIGHT.height, rampT(floors, STOPS.numfloors));
}

function getYearBuiltColor(year: number): string {
  if (!year) return 'rgba(0,0,0,0)';
  return paletteColor(DAYLIGHT.year, rampT(year, STOPS.yearbuilt, true));
}

// ── MapLibre expressions ──────────────────────────────────────
//
// Each layer has its own Daylight palette (ramp.ts): near-white = less,
// deep and saturated = more. Breakpoints keep each dataset's original
// (non-linear) stops, spread evenly over the palette.

/** interpolate expression mapping each stop evenly onto a palette (grey if none). */
function grayRamp(input: unknown, stops: number[], reverse = false, palette?: readonly string[]): unknown[] {
  const n = stops.length - 1;
  const col = (t: number) => (palette ? paletteColor(palette, t) : rampGray(t));
  return [
    'interpolate', ['linear'], input,
    ...stops.flatMap((v, i) => [v, col(reverse ? 1 - i / n : i / n)]),
  ];
}

const PARK_SCORE_COLOR = [
  'case',
  ['<', ['get', 'park_score'], 0], 'rgba(0,0,0,0)',   // park parcels themselves: excluded
  paletteExpr('park_score', ['get', 'park_score']),
];

const HEIGHT_COLOR = grayRamp(['get', 'numfloors'], STOPS.numfloors, false, DAYLIGHT.height);

const DENSITY_COLOR = grayRamp(
  ['/', ['*', ['to-number', ['get', 'unitsres']], 1000], ['+', ['to-number', ['get', 'lotarea']], 1]],
  STOPS.density, false, DAYLIGHT.density,
);

// Older = darker. Unknown year (0) is left transparent rather than painted "new".
const YEARBUILT_COLOR = [
  'case',
  ['<=', ['to-number', ['get', 'yearbuilt']], 0], 'rgba(0,0,0,0)',
  grayRamp(['get', 'yearbuilt'], STOPS.yearbuilt, true, DAYLIGHT.year),
];

// Binary layers: in-zone parcels in flood blue; everything else hidden via opacity (sync effect).
const FLOOD_100YR_COLOR = FLOOD.fema;

const FLOOD_STORM_COLOR = FLOOD.storm;

function buildLandUseExpression() {
  const cases: unknown[] = ['match', ['get', 'landuse']];
  Object.entries(LAND_USE_COLORS).forEach(([code, color]) => {
    const r = parseInt(color.slice(1, 3), 16);
    const g = parseInt(color.slice(3, 5), 16);
    const b = parseInt(color.slice(5, 7), 16);
    cases.push(code);
    cases.push(`rgb(${r},${g},${b})`);
  });
  cases.push('rgb(200,198,195)');
  return cases;
}

const BASE_STYLE = basemapStyle('light');
const BASEMAP_LAYER_IDS = new Set(BASE_STYLE.layers.map(l => l.id));
const PAPER = '#ffffff';

// Five-borough outline (land + ~300 m margin), from the block tiles. In paper
// mode, labels outside it (NJ, Long Island, Westchester) are hidden: with no
// land drawn they'd float in empty white.
const NYC_WITHIN = ['within', nycBoundary] as unknown as maplibregl.FilterSpecification;

function buildMapStyle(): maplibregl.StyleSpecification {
  return BASE_STYLE;
}

/**
 * "Paper" mode: the basemap geometry (land, water, roads, buildings, parks)
 * is switched off and the page is plain white, so the city is drawn only by
 * its parcels — the gaps read as streets and water. Place, street and water
 * labels stay on.
 */
function applyPaper(map: maplibregl.Map, on: boolean) {
  for (const l of BASE_STYLE.layers) {
    if (!map.getLayer(l.id)) continue;
    if (l.type === 'background') {
      const orig = (l.paint as Record<string, unknown> | undefined)?.['background-color'] ?? '#f2efe9';
      map.setPaintProperty(l.id, 'background-color', on ? PAPER : orig);
    } else if (l.type === 'symbol') {
      const orig = (l as { filter?: maplibregl.FilterSpecification }).filter;
      const nycOnly = (orig ? ['all', orig, NYC_WITHIN] : NYC_WITHIN) as maplibregl.FilterSpecification;
      map.setFilter(l.id, on ? nycOnly : (orig ?? null));
    } else {
      const origVis = (l.layout as Record<string, unknown> | undefined)?.visibility ?? 'visible';
      map.setLayoutProperty(l.id, 'visibility', on ? 'none' : origVis);
    }
  }
}

// ── Layer methodology panels ──────────────────────────────────

interface LayerDetailProps {
  layer: Layer;
  parcel: ParcelProperties;
}

function ParkScoreDetail({ parcel, layer }: { parcel: ParcelProperties; layer: Layer }) {
  const [showInfo, setShowInfo] = useState(false);
  const score = parcel.park_score ?? 0;
  const isExcluded = score < 0;
  const color = isExcluded ? 'var(--text-tertiary)' : getParkScoreColor(score);

  return (
    <div className="layer-detail-section">
      <div className="layer-detail-header">
        <div className="layer-detail-swatch" style={{ background: color }} />
        <span className="layer-detail-name">Park Access</span>
        <button className="detail-info-btn" onClick={() => setShowInfo(v => !v)}>
          {showInfo ? '✕' : 'ⓘ'}
        </button>
      </div>

      {showInfo ? (
        <>
          <LayerInfoPanel info={layer.info} />
          {parcel.park_gravity != null && (
            <p className="detail-methodology-raw" style={{ fontSize: 9, color: 'var(--text-secondary)', marginTop: 6 }}>
              Raw gravity value: <span className="detail-mono">{parcel.park_gravity.toFixed(4)}</span> ac/m²
            </p>
          )}
        </>
      ) : isExcluded ? (
        <div className="layer-detail-excluded">Open space parcel — not ranked</div>
      ) : (
        <div className="layer-detail-score">
          <div className="layer-detail-score-value" style={{ color: 'var(--text)' }}>
            {score}<span className="layer-detail-score-denom">/100</span>
          </div>
          <div className="layer-detail-bar">
            <div className="layer-detail-bar-fill" style={{ width: `${score}%`, background: color }} />
          </div>
          <div className="layer-detail-interp">Better access than {Math.round(score)}% of NYC parcels</div>
        </div>
      )}
    </div>
  );
}

function HeightDetail({ parcel, layer }: { parcel: ParcelProperties; layer: Layer }) {
  const [showInfo, setShowInfo] = useState(false);
  const floors = Number(parcel.numfloors) || 0;
  const color = getHeightColor(floors);
  const era = floors === 0 ? 'Unknown' : floors <= 3 ? 'Low-rise' : floors <= 12 ? 'Mid-rise' : floors <= 30 ? 'High-rise' : 'Supertall';

  return (
    <div className="layer-detail-section">
      <div className="layer-detail-header">
        <div className="layer-detail-swatch" style={{ background: color }} />
        <span className="layer-detail-name">Building Height</span>
        <button className="detail-info-btn" onClick={() => setShowInfo(v => !v)}>
          {showInfo ? '✕' : 'ⓘ'}
        </button>
      </div>
      {showInfo ? (
        <LayerInfoPanel info={layer.info} />
      ) : !floors ? (
        <div className="layer-detail-excluded">No height data</div>
      ) : (
        <div className="layer-detail-score">
          <div className="layer-detail-score-value" style={{ color: 'var(--text)' }}>
            {floors}<span className="layer-detail-score-denom"> fl</span>
          </div>
          <div className="layer-detail-bar">
            <div className="layer-detail-bar-fill" style={{ width: `${Math.min(100, (floors / 60) * 100)}%`, background: color }} />
          </div>
          <div className="layer-detail-interp">{era}</div>
        </div>
      )}
    </div>
  );
}

function DensityDetail({ parcel, layer }: { parcel: ParcelProperties; layer: Layer }) {
  const [showInfo, setShowInfo] = useState(false);
  const units = Number(parcel.unitsres) || 0;
  const lotArea = Number(parcel.lotarea) || 1;
  const density = (units * 1000) / lotArea;

  const densityLabel =
    density === 0 ? 'No residential units' :
    density < 0.5 ? 'Very low' :
    density < 2   ? 'Low–medium' :
    density < 5   ? 'Medium–high' :
    density < 10  ? 'High' : 'Very high';

  const color = density === 0 ? 'var(--text-tertiary)' : paletteColor(DAYLIGHT.density, rampT(density, STOPS.density));

  return (
    <div className="layer-detail-section">
      <div className="layer-detail-header">
        <div className="layer-detail-swatch" style={{ background: color }} />
        <span className="layer-detail-name">Residential Density</span>
        <button className="detail-info-btn" onClick={() => setShowInfo(v => !v)}>
          {showInfo ? '✕' : 'ⓘ'}
        </button>
      </div>
      {showInfo ? (
        <LayerInfoPanel info={layer.info} />
      ) : (
        <div className="layer-detail-score">
          <div className="layer-detail-score-value" style={{ color: density > 0 ? 'var(--text)' : 'var(--text-tertiary)' }}>
            {density > 0 ? density.toFixed(2) : '—'}
            {density > 0 && <span className="layer-detail-score-denom"> u/ksf</span>}
          </div>
          {density > 0 && (
            <div className="layer-detail-bar">
              <div className="layer-detail-bar-fill" style={{ width: `${Math.min(100, (density / 10) * 100)}%`, background: color }} />
            </div>
          )}
          <div className="layer-detail-interp">{densityLabel}</div>
        </div>
      )}
    </div>
  );
}

function YearBuiltDetail({ parcel, layer }: { parcel: ParcelProperties; layer: Layer }) {
  const [showInfo, setShowInfo] = useState(false);
  const year = Number(parcel.yearbuilt) || 0;
  const color = getYearBuiltColor(year);

  const era = !year ? 'Unknown' :
    year < 1900 ? 'Pre-1900 · Tenement era' :
    year < 1940 ? '1900–1940 · Pre-war boom' :
    year < 1970 ? '1940–1970 · Postwar expansion' :
    year < 2000 ? '1970–2000 · Urban renewal era' :
    year < 2010 ? '2000–2010 · Boom years' :
    'Contemporary';

  return (
    <div className="layer-detail-section">
      <div className="layer-detail-header">
        <div className="layer-detail-swatch" style={{ background: color }} />
        <span className="layer-detail-name">Year Built</span>
        <button className="detail-info-btn" onClick={() => setShowInfo(v => !v)}>
          {showInfo ? '✕' : 'ⓘ'}
        </button>
      </div>
      {showInfo ? (
        <LayerInfoPanel info={layer.info} />
      ) : !year ? (
        <div className="layer-detail-excluded">No year data</div>
      ) : (
        <div className="layer-detail-score">
          <div className="layer-detail-score-value" style={{ color: 'var(--text)' }}>{year}</div>
          <div className="layer-detail-interp">{era}</div>
        </div>
      )}
    </div>
  );
}

function FloodDetail({ parcel, layer }: LayerDetailProps) {
  const [showInfo, setShowInfo] = useState(false);
  const is100yr = layer.id === 'flood_100yr';
  const value = is100yr ? parcel.flood_100yr : parcel.flood_storm;
  const inZone = value === 1;
  const accentColor = layer.accentColor;

  return (
    <div className="layer-detail-section">
      <div className="layer-detail-header">
        <div className="layer-detail-swatch" style={{ background: accentColor }} />
        <span className="layer-detail-name">{layer.label}</span>
        <button className="detail-info-btn" onClick={() => setShowInfo(v => !v)}>
          {showInfo ? '✕' : 'ⓘ'}
        </button>
      </div>
      {showInfo ? (
        <LayerInfoPanel info={layer.info} />
      ) : (
        <div className={`layer-detail-badge ${inZone ? 'in-zone' : 'not-in-zone'}`}
          style={{ borderColor: inZone ? accentColor : 'var(--border)', color: inZone ? accentColor : 'var(--text-secondary)' }}>
          {inZone ? `⚠ In ${is100yr ? 'floodplain' : 'stormwater zone'}` : `Not in zone`}
        </div>
      )}
    </div>
  );
}

function LandUseDetail({ parcel, layer }: { parcel: ParcelProperties; layer: Layer }) {
  const [showInfo, setShowInfo] = useState(false);
  const code = parcel.landuse || '';
  const label = LAND_USE_LABELS[code] ?? (code || 'Unknown');
  const color = LAND_USE_COLORS[code] ?? '#ccc';

  return (
    <div className="layer-detail-section">
      <div className="layer-detail-header">
        <div className="layer-detail-swatch" style={{ background: layer.accentColor }} />
        <span className="layer-detail-name">Land Use</span>
        <button className="detail-info-btn" onClick={() => setShowInfo(v => !v)}>
          {showInfo ? '✕' : 'ⓘ'}
        </button>
      </div>
      {showInfo ? (
        <LayerInfoPanel info={layer.info} />
      ) : (
        <div className="layer-detail-category">
          <div className="layer-detail-category-dot" style={{ background: color }} />
          <span className="layer-detail-category-label">{label}</span>
          {code && <span className="layer-detail-category-code">{code}</span>}
        </div>
      )}
    </div>
  );
}

function LayerDetail({ layer, parcel }: LayerDetailProps) {
  switch (layer.id) {
    case 'park_score':  return <ParkScoreDetail parcel={parcel} layer={layer} />;
    case 'numfloors':   return <HeightDetail parcel={parcel} layer={layer} />;
    case 'density':     return <DensityDetail parcel={parcel} layer={layer} />;
    case 'yearbuilt':   return <YearBuiltDetail parcel={parcel} layer={layer} />;
    case 'flood_100yr': return <FloodDetail layer={layer} parcel={parcel} />;
    case 'flood_storm': return <FloodDetail layer={layer} parcel={parcel} />;
    case 'landuse':     return <LandUseDetail parcel={parcel} layer={layer} />;
    case 'canopy_pct':
    case 'transit_pct':
    case 'walk_pct':
    case 'commute':
    case 'cool_pct':
    case 'air_pct':
    case 'grocery_pct':
    case 'quiet_pct':
    case 'flood_future': return <MetricDetail parcel={parcel} layer={layer} />;
    default:            return null;
  }
}

function MetricDetail({ parcel, layer }: LayerDetailProps) {
  const [showInfo, setShowInfo] = useState(false);
  const raw = parcel[layer.id as keyof ParcelProperties] as number | null | undefined;
  const has = raw != null && raw >= 0;
  let big = '—', denom = '', bar = 0, interp = '';
  const pal = LAYER_PALETTE[layer.id] as PaletteKey | undefined;
  if (has) {
    switch (layer.id) {
      case 'canopy_pct':
        big = String(Math.round(raw)); denom = '%'; bar = Math.min(100, raw * 2);
        interp = parcel.canopy_rank != null ? `Leafier than ${Math.round(parcel.canopy_rank)}% of NYC parcels` : 'Tree canopy within ~100 m';
        break;
      case 'cool_pct':
        big = parcel.heat_f != null ? String(Math.round(parcel.heat_f)) : '—'; denom = '°F'; bar = raw;
        interp = `Typical summer surface temp · cooler than ${Math.round(raw)}% of parcels`;
        break;
      case 'air_pct':
        big = String(Math.round(raw)); denom = '/100'; bar = raw;
        interp = `Cleaner air (PM2.5 + NO₂) than ${Math.round(raw)}% of parcels`;
        break;
      case 'grocery_pct':
        big = parcel.grocery_min != null ? (parcel.grocery_min >= 40 ? '40+' : String(Math.round(parcel.grocery_min))) : '—'; denom = ' min walk'; bar = raw;
        interp = `Closer to a supermarket than ${Math.round(raw)}% of parcels`;
        break;
      case 'quiet_pct':
        big = String(Math.round(raw)); denom = '/100'; bar = raw;
        interp = `Quieter than ${Math.round(raw)}% of parcels`;
        break;
      case 'flood_future':
        big = ['Outside', 'By 2080s', 'By 2050s', 'Today'][Math.round(raw)] ?? '—'; denom = ''; bar = (raw / 3) * 100;
        interp = raw >= 3 ? 'In the FEMA 100-year floodplain now' : raw >= 1 ? 'Projected inside the 100-year floodplain with sea-level rise' : 'Outside projected 100-year floodplains through the 2080s';
        break;
      case 'commute':
        big = String(raw); denom = ' min'; bar = Math.max(0, Math.min(100, ((90 - raw) / 80) * 100));
        interp = 'Typical weekday-morning trip to your destination, waits and transfers included';
        break;
      default:
        big = String(Math.round(raw)); denom = '/100'; bar = raw;
        interp = layer.id === 'transit_pct' ? `More subway service nearby than ${Math.round(raw)}% of parcels` : `More walkable than ${Math.round(raw)}% of parcels`;
    }
  }
  // Swatch and bar take the parcel's own colour on the layer's palette.
  let tone = layer.accentColor;
  if (has) {
    if (layer.id === 'flood_future') tone = [FLOOD.by2080, FLOOD.by2080, FLOOD.by2050, FLOOD.today][Math.round(raw)] ?? tone;
    else if (pal) {
      const v = layer.id === 'cool_pct' ? 100 - raw
        : layer.id === 'canopy_pct' ? (parcel.canopy_rank ?? bar)
        : layer.id === 'commute' ? bar : raw;
      tone = paletteAt(pal, v);
    }
  }
  return (
    <div className="layer-detail-section">
      <div className="layer-detail-header">
        <div className="layer-detail-swatch" style={{ background: tone }} />
        <span className="layer-detail-name">{layer.label}</span>
        <button className="detail-info-btn" onClick={() => setShowInfo(v => !v)}>{showInfo ? '✕' : 'ⓘ'}</button>
      </div>
      {showInfo ? <LayerInfoPanel info={layer.info} /> : !has ? (
        <div className="layer-detail-excluded">{layer.id === 'commute' ? 'Set a destination on the Commute Time layer' : 'No data for this parcel'}</div>
      ) : (
        <div className="layer-detail-score">
          <div className="layer-detail-score-value" style={{ color: 'var(--text)' }}>
            {big}<span className="layer-detail-score-denom">{denom}</span>
          </div>
          <div className="layer-detail-bar"><div className="layer-detail-bar-fill" style={{ width: `${bar}%`, background: tone }} /></div>
          <div className="layer-detail-interp">{interp}</div>
        </div>
      )}
    </div>
  );
}

// ── School zone detail ────────────────────────────────────────

const ZONE_TYPE_LABELS: Record<ZoneType, string> = {
  elementary: 'Elementary School',
  middle: 'Middle School',
  high: 'High School',
};

const ZONE_TYPE_COLORS: Record<ZoneType, string> = {
  elementary: accent('school'),
  middle: accent('school'),
  high: accent('school'),
};

function SchoolZoneDetail({ zone }: { zone: SchoolZoneProperties }) {
  const [showInfo, setShowInfo] = useState(false);
  const zoneType = (zone.zone_type || 'elementary') as ZoneType;
  const color = ZONE_TYPE_COLORS[zoneType] ?? RAMP_ACCENT;
  const typeLabel = ZONE_TYPE_LABELS[zoneType] ?? 'School';

  const formatScore = (score: number | null) =>
    score != null ? score.toFixed(1) : '—';

  const formatAttendance = (att: number | null) =>
    att != null ? `${Math.round(att * 100)}%` : '—';

  const elaColor = zone.ela_percentile != null
    ? 'var(--text)'
    : 'var(--text-tertiary)';

  return (
    <div className="layer-detail-section school-zone-detail">
      <div className="layer-detail-header">
        <div className="layer-detail-swatch" style={{ background: color }} />
        <span className="layer-detail-name">School Zone</span>
        <button className="detail-info-btn" onClick={() => setShowInfo(v => !v)}>
          {showInfo ? '✕' : 'ⓘ'}
        </button>
      </div>

      {showInfo ? (
        <LayerInfoPanel info={LAYERS.find(l => l.id === 'school_zones')!.info} />
      ) : (
        <>
          <div className="school-zone-name">{zone.school_name || zone.dbn}</div>
          <div className="school-zone-badge" style={{ borderColor: color, color }}>
            {typeLabel.toUpperCase()}
          </div>

          {zone.ela_score != null && (
            <div className="layer-detail-score" style={{ marginTop: 10 }}>
              <div className="layer-detail-score-label">ELA Proficiency</div>
              <div className="layer-detail-score-value" style={{ color: elaColor, fontSize: 22 }}>
                {formatScore(zone.ela_score)}<span className="layer-detail-score-denom"> / 4.0</span>
              </div>
              {zone.ela_percentile != null && (
                <>
                  <div className="layer-detail-bar">
                    <div className="layer-detail-bar-fill" style={{ width: `${zone.ela_percentile}%`, background: elaColor }} />
                  </div>
                  <div className="layer-detail-interp">Better than {Math.round(zone.ela_percentile)}% of NYC schools</div>
                </>
              )}
            </div>
          )}

          {zone.math_score != null && (
            <div style={{ marginTop: 8 }}>
              <div className="layer-detail-score-label">Math Proficiency</div>
              <div className="layer-detail-score-value" style={{ color: 'var(--text)', fontSize: 18, fontFamily: 'var(--font-mono)' }}>
                {formatScore(zone.math_score)}<span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}> / 4.0</span>
              </div>
            </div>
          )}

          {zone.attendance != null && (
            <div style={{ marginTop: 6 }}>
              <div className="layer-detail-score-label">Attendance</div>
              <div className="layer-detail-score-value" style={{ color: 'var(--text)', fontSize: 16, fontFamily: 'var(--font-mono)' }}>
                {formatAttendance(zone.attendance)}
              </div>
            </div>
          )}

          {!zone.ela_score && !zone.math_score && (
            <div className="layer-detail-excluded">No quality data available for this school</div>
          )}

          <div className="school-zone-links" style={{ marginTop: 10 }}>
            {zone.dbn && (
              <a
                className="detail-link"
                href={`https://www.schools.nyc.gov/schools/${zone.dbn}`}
                target="_blank"
                rel="noopener noreferrer"
              >
                School Profile ↗
              </a>
            )}
          </div>
          {zone.dbn && (
            <div className="detail-bbl" style={{ marginTop: 6 }}>
              DBN <span className="detail-mono">{zone.dbn}</span>
            </div>
          )}
        </>
      )}
    </div>
  );
}

// ── Main App ─────────────────────────────────────────────────

export default function App() {
  const mapRef = useRef<HTMLDivElement>(null);
  const mapInstance = useRef<maplibregl.Map | null>(null);
  const [layers, setLayers] = useState<Layer[]>(LAYERS);
  const [expandedInfo, setExpandedInfo] = useState<string | null>(null);
  const [selectedParcel, setSelectedParcel] = useState<ParcelProperties | null>(null);
  // Basemap off ("paper") is the default: parcels on white, labels only.
  // ?basemap in the URL starts with the basemap on.
  const [paper, setPaper] = useState(() => !new URLSearchParams(window.location.search).has('basemap'));
  // Mobile: layer sidebar is a slide-out drawer, collapsed by default
  const [navOpen, setNavOpen] = useState(false);
  const [selectedSchoolZone, setSelectedSchoolZone] = useState<SchoolZoneProperties | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<unknown[]>([]);
  const [mapLoaded, setMapLoaded] = useState(false);

  // Overlay (McHarg composite) state
  const [sidebarTab, setSidebarTab] = useState<'layers' | 'overlays'>('layers');
  const [overlays, setOverlays] = useState<Overlay[]>(() => initOverlays());
  const [activeOverlay, setActiveOverlay] = useState<Overlay | null>(null);

  // Per-parcel metrics (feature-state) + commute destination
  const metricsRef = useRef<Metrics | null>(null);
  const commuteRef = useRef<{ times: Uint8Array; dest: [number, number]; blocks: Map<string, number> } | null>(null);
  const [metricsVersion, setMetricsVersion] = useState(0);
  const [commuteDest, setCommuteDest] = useState<{ lngLat: [number, number]; label: string } | null>(null);
  const [commuteBusy, setCommuteBusy] = useState(false);
  const [commuteNone, setCommuteNone] = useState(false);   // no trip reaches the destination
  const [commuteBus, setCommuteBus] = useState(() => new URLSearchParams(window.location.search).get('bus') === '1');
  const [pickingDest, setPickingDest] = useState(false);
  const pickingRef = useRef(false);
  const commutePickRef = useRef<(ll: [number, number]) => void>(() => {});
  const [destQuery, setDestQuery] = useState('');
  const [destResults, setDestResults] = useState<GeoResult[]>([]);

  // Init map
  useEffect(() => {
    if (!mapRef.current || mapInstance.current) return;

    const map = new maplibregl.Map({
      container: mapRef.current,
      style: buildMapStyle(),
      center: [-73.9857, 40.7484],
      zoom: 12,
      minZoom: MIN_ZOOM,
      // Collapsed (ⓘ) credits; the full strip ate a third of a phone screen
      attributionControl: { compact: true },
    });

    map.addControl(new maplibregl.NavigationControl(), 'bottom-right');

    map.on('load', () => {
      // ── Hatch pattern for no-data school zones ──────────────
      // Draw a tiny diagonal hatch tile on canvas and register as map image
      const SZ = 12;
      const canvas = document.createElement('canvas');
      canvas.width = SZ; canvas.height = SZ;
      const ctx = canvas.getContext('2d')!;
      ctx.clearRect(0, 0, SZ, SZ);
      ctx.strokeStyle = 'rgba(160,155,148,0.55)';
      ctx.lineWidth = 1;
      // Two diagonal lines across the tile (NW→SE)
      ctx.beginPath();
      ctx.moveTo(0, SZ / 2); ctx.lineTo(SZ / 2, 0);
      ctx.moveTo(SZ / 2, SZ); ctx.lineTo(SZ, SZ / 2);
      ctx.stroke();
      const imgData = ctx.getImageData(0, 0, SZ, SZ);
      map.addImage('hatch-nodata', { width: SZ, height: SZ, data: imgData.data as unknown as Uint8Array });

      // ── Flood polygon reference layers ──────────────────────
      // Semi-transparent fills showing the raw source geometry (FEMA / NYC DEP polygons)
      // These sit BELOW parcel dots — parcel dots remain clickable on top
      [
        { id: 'flood-poly-100yr',  url: '/data/flood_100yr.geojson',   color: FLOOD.fema,  stroke: FLOOD.fema },
        { id: 'flood-poly-storm',  url: '/data/flood_moderate.geojson', color: FLOOD.storm, stroke: FLOOD.storm },
        { id: 'open-space-poly',   url: '/data/open_spaces.geojson?v=13',   color: OPEN_SPACE, stroke: OPEN_SPACE },
      ].forEach(({ id, url, color, stroke }) => {
        map.addSource(id, { type: 'geojson', data: url });
        map.addLayer({
          id: `${id}-fill`,
          type: 'fill',
          source: id,
          paint: { 'fill-color': color, 'fill-opacity': 0 },
          layout: { visibility: 'visible' },  // visibility always on; opacity controls show/hide
        });
        map.addLayer({
          id: `${id}-outline`,
          type: 'line',
          source: id,
          paint: { 'line-color': stroke, 'line-width': 0.75, 'line-opacity': 0 },
          layout: { visibility: 'visible' },
        });
      });

      // School zone GeoJSON sources (added before parcels so parcels render on top)
      const ZONE_TYPES: ZoneType[] = ['elementary', 'middle', 'high'];
      ZONE_TYPES.forEach(zt => {
        map.addSource(`school-zones-${zt}`, {
          type: 'geojson',
          data: `/data/school_zones_${zt}.geojson`,
        });

        // No-data hatch layer (zones where ela_percentile is null)
        map.addLayer({
          id: `school-zones-${zt}-nodata`,
          type: 'fill',
          source: `school-zones-${zt}`,
          filter: ['!', ['to-boolean', ['get', 'ela_percentile']]],
          paint: {
            'fill-pattern': 'hatch-nodata',
            'fill-opacity': 0,
          },
          layout: { visibility: 'none' },
        });

        // Scored fill layer (zones with ela_percentile data)
        map.addLayer({
          id: `school-zones-${zt}-fill`,
          type: 'fill',
          source: `school-zones-${zt}`,
          filter: ['to-boolean', ['get', 'ela_percentile']],
          paint: {
            'fill-color': paletteExpr('school', ['get', 'ela_percentile']) as maplibregl.DataDrivenPropertyValueSpecification<string>,
            'fill-opacity': 0,
          },
          layout: { visibility: 'none' },
        });

        // Outline layer (all zones)
        map.addLayer({
          id: `school-zones-${zt}-outline`,
          type: 'line',
          source: `school-zones-${zt}`,
          paint: {
            'line-color': 'rgb(120,120,115)',
            'line-width': 0.75,
            'line-opacity': 0,
          },
          layout: { visibility: 'none' },
        });
      });

      // Tax-block aggregates (city scale)
      map.addSource('parcels-blocks', {
        type: 'vector',
        promoteId: 'bbl',
        url: `pmtiles://${window.location.origin}${BLOCKS_PMTILES_URL}`,
      });

      // Parcel footprints (neighbourhood scale and closer)
      const polygonPmtilesUrl = POLYGON_PMTILES_URL.startsWith('http')
        ? POLYGON_PMTILES_URL
        : `${window.location.origin}${POLYGON_PMTILES_URL}`;
      map.addSource('parcels-polygon', {
        type: 'vector',
        promoteId: 'bbl',
        url: `pmtiles://${polygonPmtilesUrl}`,
      });

      // ── Parcel data layers ─────────────────────────────────
      // Base "city" layer: every block/parcel in a quiet light grey, always on,
      // underneath the data layers. With nothing selected the city is still
      // legible; selecting a layer paints scores over it.
      map.addLayer({
        id: 'parcels-base-block', type: 'fill', source: 'parcels-blocks', 'source-layer': 'parcels_blocks',
        paint: { 'fill-color': '#e4e2de', 'fill-opacity': 1 },
      });
      map.addLayer({
        id: 'parcels-base-poly', type: 'fill', source: 'parcels-polygon', 'source-layer': 'parcels_polygon',
        minzoom: PARCEL_FADE[0],
        paint: {
          'fill-color': '#e4e2de',
          'fill-outline-color': '#ffffff',
          'fill-opacity': ['interpolate', ['linear'], ['zoom'], PARCEL_FADE[0], 0, PARCEL_FADE[1], 1],
        },
      });

      // Each data layer is drawn at both scales from the same color
      // expression; the sync effect crossfades them over PARCEL_FADE.
      const addParcelLayer = (id: string) => {
        map.addLayer({
          id: `${id}-block`,
          type: 'fill',
          source: 'parcels-blocks',
          'source-layer': 'parcels_blocks',
          paint: { 'fill-color': 'rgba(0,0,0,0)', 'fill-opacity': 0, 'fill-antialias': true },
          layout: { visibility: 'none' },
        });
        map.addLayer({
          id: `${id}-poly`,
          type: 'fill',
          source: 'parcels-polygon',
          'source-layer': 'parcels_polygon',
          minzoom: PARCEL_FADE[0],
          paint: { 'fill-color': 'rgba(0,0,0,0)', 'fill-opacity': 0, 'fill-antialias': true },
          layout: { visibility: 'none' },
        });
      };

      PARCEL_DATA_LAYERS.forEach(({ mapId }) => addParcelLayer(mapId));
      // Composite overlay (color set when an overlay is applied)
      addParcelLayer('parcels-overlay');

      // Hover outline on the parcel under the cursor
      map.addLayer({
        id: 'parcels-hover-poly',
        type: 'line',
        source: 'parcels-polygon',
        'source-layer': 'parcels_polygon',
        minzoom: PARCEL_FADE[0],
        paint: { 'line-color': 'rgba(26,24,20,0.85)', 'line-width': 1.5 },
        filter: ['==', ['get', 'bbl'], ''],
      });

      const handleClick = (e: maplibregl.MapMouseEvent & { features?: maplibregl.MapGeoJSONFeature[] }) => {
        if (e.features?.[0]) {
          if (pickingRef.current) return;   // this click sets the commute destination
          const props = { ...(e.features[0].properties as ParcelProperties) };
          const m = metricsRef.current;
          if (m) {
            const r = m.row(props.bbl);
            for (const fld of METRIC_FIELDS) {
              const v = m.value(r, fld);
              // park parcels keep their -1 'excluded' sentinel from the tiles
              if (v != null || fld !== 'park_score') (props as unknown as Record<string, number | null>)[fld] = v;
            }
            const st = e.features[0].state as { commute?: number } | undefined;
            const c = st?.commute;
            props.commute = c != null && c >= 0 ? c : null;
            props.commute_score = props.commute != null ? commuteScore(props.commute) : null;
          }
          setSelectedParcel(props);
          // Keep school zone visible alongside parcel — don't clear it
        }
      };

      // Only parcel footprints are clickable — blocks are an aggregate with no address
      const PARCEL_LAYER_IDS = [...PARCEL_DATA_LAYERS.map(l => l.mapId), 'parcels-overlay']
        .map(id => `${id}-poly`);
      PARCEL_LAYER_IDS.forEach(id => map.on('click', id, handleClick));

      // School zone click handlers
      ZONE_TYPES.forEach(zt => {
        const zoneClickHandler = (e: maplibregl.MapMouseEvent & { features?: maplibregl.MapGeoJSONFeature[] }) => {
          if (e.features?.[0]) {
            setSelectedSchoolZone(e.features[0].properties as SchoolZoneProperties);
          }
        };
        map.on('click', `school-zones-${zt}-fill`,   zoneClickHandler);
        map.on('click', `school-zones-${zt}-nodata`, zoneClickHandler);

        [`school-zones-${zt}-fill`, `school-zones-${zt}-nodata`].forEach(lid => {
          map.on('mousemove', lid, () => { map.getCanvas().style.cursor = 'pointer'; });
          map.on('mouseleave', lid, () => { map.getCanvas().style.cursor = ''; });
        });
      });

      // Any map click: a parcel/zone hit selects (layer handlers above); a miss
      // dismisses the detail panel. On phones, also close the layer drawer and
      // nudge the map so the tapped parcel sits above the bottom sheet.
      const ZONE_CLICK_IDS = ZONE_TYPES.flatMap(zt => [`school-zones-${zt}-fill`, `school-zones-${zt}-nodata`]);
      map.on('click', (e) => {
        if (pickingRef.current) {
          commutePickRef.current([e.lngLat.lng, e.lngLat.lat]);
          return;
        }
        const clickable = [...PARCEL_LAYER_IDS, ...ZONE_CLICK_IDS]
          .filter(id => map.getLayer(id) && map.getLayoutProperty(id, 'visibility') !== 'none');
        const hits = clickable.length ? map.queryRenderedFeatures(e.point, { layers: clickable }) : [];
        if (hits.length === 0) {
          setSelectedParcel(null);
          setSelectedSchoolZone(null);
          return;
        }
        if (window.matchMedia(MOBILE_QUERY).matches) {
          setNavOpen(false);
          map.easeTo({ center: e.lngLat, offset: [0, -window.innerHeight * 0.22], duration: 450 });
        }
      });

      let hoveredBBL = '';
      const setHover = (bbl: string) => {
        hoveredBBL = bbl;
        map.setFilter('parcels-hover-poly', ['==', ['get', 'bbl'], bbl]);
      };

      PARCEL_LAYER_IDS.forEach(layerId => {
        map.on('mousemove', layerId, (e) => {
          const bbl = e.features?.[0]?.properties?.bbl ?? '';
          if (bbl !== hoveredBBL) setHover(bbl);
          map.getCanvas().style.cursor = 'pointer';
        });
        map.on('mouseleave', layerId, () => {
          setHover('');
          map.getCanvas().style.cursor = '';
        });
      });

      // Zone outlines sit above the parcel fills
      ['elementary', 'middle', 'high'].forEach(zt => map.moveLayer(`school-zones-${zt}-outline`));

      // Basemap labels (places, streets, water names) sit ABOVE the data so
      // they stay legible over dark parcels; their white halos carry them.
      map.getStyle().layers
        .filter(l => l.type === 'symbol' && BASEMAP_LAYER_IDS.has(l.id))
        .forEach(l => map.moveLayer(l.id));

      setMapLoaded(true);
    });

    mapInstance.current = map;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window as any).__map = map;
    return () => { map.remove(); mapInstance.current = null; };
  }, []);

  // Build a MapLibre expression for the weighted composite score of an overlay.
  // For each layer: get field value (0–100), invert if needed, multiply by normalised weight.
  // Null/missing values are treated as 0 (penalise, not skip) — matches computeComposite.
  // Binary flood fields: value is 0 or 1, scaled to 0–100 inline.
  // park_score < 0 means park parcel — those are excluded (transparent).
  // Weighted composite of the overlay's layers, per scale. A layer with no
  // value for a parcel (no zoned school, density n/a, commute not set) is
  // left out and the remaining weights re-normalised — missing data neither
  // rewards nor penalises. Park parcels are excluded.
  const buildOverlayColorExpr = (overlay: Overlay, tier: 'block' | 'poly') => {
    const active = overlay.layers.filter(l => l.weight > 0);
    if (active.length === 0) return 'rgba(0,0,0,0)';
    const num: unknown[] = ['+', 0];
    const den: unknown[] = ['+', 0];
    for (const layer of active) {
      const isBinary = layer.id === 'flood_100yr' || layer.id === 'flood_storm';
      const isLevel = layer.id === 'flood_future';   // 0–3 → 0–100
      const raw = fieldExpr(layer.id, tier);
      const has = ['>=', ['coalesce', raw, -1], 0];
      const val = isBinary ? ['*', 100, ['coalesce', raw, 0]] : isLevel ? ['min', 100, ['*', 100 / 3, ['coalesce', raw, 0]]] : ['coalesce', raw, 0];
      const v = layer.invert ? ['-', 100, val] : val;
      num.push(['case', has, ['*', layer.weight, v], 0]);
      den.push(['case', has, layer.weight, 0]);
    }
    return [
      'case',
      ['<', ['coalesce', ['get', 'park_score'], 0], 0], 'rgba(0,0,0,0)',
      ['<=', den, 0], 'rgba(0,0,0,0)',
      matchExpr(['/', num, den]),
    ];
  };


  // Sync active overlay to map (blocks + parcels, same crossfade as layers)
  useEffect(() => {
    if (!mapLoaded || !mapInstance.current) return;
    const map = mapInstance.current;
    const isActive = activeOverlay !== null;
    const vis = isActive ? 'visible' : 'none';

    map.setLayoutProperty('parcels-overlay-block', 'visibility', vis);
    map.setLayoutProperty('parcels-overlay-poly', 'visibility', vis);

    if (isActive) {
      const expr = (t: 'block' | 'poly') => buildOverlayColorExpr(activeOverlay, t) as maplibregl.DataDrivenPropertyValueSpecification<string>;
      map.setPaintProperty('parcels-overlay-block', 'fill-color', expr('block'));
      map.setPaintProperty('parcels-overlay-poly', 'fill-color', expr('poly'));
      map.setPaintProperty('parcels-overlay-block', 'fill-opacity', fadeOpacity(0.85, 'block'));
      map.setPaintProperty('parcels-overlay-poly', 'fill-opacity', fadeOpacity(0.85, 'poly'));
    }
  }, [activeOverlay, mapLoaded]);

  // Sync school zone layers when toggle or sub-type changes
  useEffect(() => {
    if (!mapLoaded || !mapInstance.current) return;
    const map = mapInstance.current;
    const schoolLayer = layers.find(l => l.id === 'school_zones');
    const enabled = schoolLayer?.enabled ?? false;
    const opacity = schoolLayer?.opacity ?? 0.65;

    // Elementary only: parcels carry the colour; the zone polygons are kept
    // as outlines (and an invisible hit area for the school detail panel).
    const ZONE_TYPES: ZoneType[] = ['elementary', 'middle', 'high'];
    ZONE_TYPES.forEach(zt => {
      const visible = enabled && zt === 'elementary';
      const vis = visible ? 'visible' : 'none';
      map.setLayoutProperty(`school-zones-${zt}-fill`,   'visibility', vis);
      map.setLayoutProperty(`school-zones-${zt}-nodata`, 'visibility', vis);
      map.setLayoutProperty(`school-zones-${zt}-outline`,'visibility', vis);
      map.setPaintProperty(`school-zones-${zt}-fill`,    'fill-opacity', 0);
      map.setPaintProperty(`school-zones-${zt}-nodata`,  'fill-opacity', 0);
      map.setPaintProperty(`school-zones-${zt}-outline`, 'line-opacity', visible ? Math.min(0.7, opacity) : 0);
    });
  }, [layers, mapLoaded]);

  // Sync layer visibility/opacity
  useEffect(() => {
    if (!mapLoaded || !mapInstance.current) return;
    const map = mapInstance.current;

    // Access layers (walk, transit, grocery, commute) skip park/open-space
    // parcels: a park isn't somewhere you live, so it stays base grey.
    const NO_PARKS = new Set(['walk_pct', 'transit_pct', 'grocery_pct', 'commute_score']);
    // Each metric on its own Daylight palette. Heat is drawn as heat
    // (hot = deep red), i.e. 100 − cool_pct; the score itself is unchanged.
    const metricColor = (field: string, tier: 'block' | 'poly', id: string) => {
      const v = fieldExpr(field, tier);
      const park = NO_PARKS.has(field) ? ['==', ['to-string', ['get', 'landuse']], '09'] : false;
      const x = id === 'cool_pct' ? ['-', 100, ['coalesce', v, 0]] : ['coalesce', v, 0];
      return ['case', ['any', park, ['<', ['coalesce', v, -1], 0]], 'rgba(0,0,0,0)', paletteExpr(LAYER_PALETTE[id] as PaletteKey, x)];
    };
    const colorFor = (id: string, tier: 'block' | 'poly'): unknown => {
      switch (id) {
        case 'school_zones': return ['case', ['<', ['coalesce', ['get', 'el_ela_pct'], -1], 0], 'rgba(0,0,0,0)', paletteExpr('school', ['get', 'el_ela_pct'])];
        case 'park_score':  return metricColor('park_score', tier, id);   // v2 scores (metrics / block tiles)
        case 'canopy_pct':  return metricColor('canopy_rank', tier, id);
        case 'transit_pct': return metricColor('transit_pct', tier, id);
        case 'walk_pct':    return metricColor('walk_pct', tier, id);
        case 'commute':     return metricColor('commute_score', tier, id);
        case 'cool_pct':    return metricColor('cool_pct', tier, id);
        case 'air_pct':     return metricColor('air_pct', tier, id);
        case 'grocery_pct': return metricColor('grocery_pct', tier, id);
        case 'quiet_pct':   return metricColor('quiet_pct', tier, id);
        case 'flood_future': {
          const v = fieldExpr('flood_future', tier);
          // today / 2050s / 2080s floodplain; outside = no fill (grey base shows)
          return ['step', ['coalesce', v, 0], 'rgba(0,0,0,0)', 0.5, FLOOD.by2080, 1.5, FLOOD.by2050, 2.5, FLOOD.today];
        }
        default:            return colorMap[id];
      }
    };

    const colorMap: Record<string, unknown> = {
      park_score:   PARK_SCORE_COLOR,
      flood_100yr:  FLOOD_100YR_COLOR,
      flood_storm:  FLOOD_STORM_COLOR,
      numfloors:    HEIGHT_COLOR,
      density:      DENSITY_COLOR,
      yearbuilt:    YEARBUILT_COLOR,
      landuse:      buildLandUseExpression(),
    };

    // Binary layers. Parcels: in zone or not. Blocks carry the share of
    // block area in the zone (0–1), so opacity scales with it.
    const binaryOpacity = (field: string, k: number, tier: 'block' | 'poly') =>
      tier === 'poly'
        ? ['case', ['==', ['get', field], 1], k, 0]
        : ['*', k, ['coalesce', ['get', field], 0]];

    // Reference geometry shown alongside a layer (opacity-controlled)
    const polyRefMap: Record<string, string[]> = {
      flood_100yr:      ['flood-poly-100yr-fill', 'flood-poly-100yr-outline'],
      flood_storm:      ['flood-poly-storm-fill', 'flood-poly-storm-outline'],
    };

    layers.forEach(layer => {
      // Open Space Boundaries: a plain fill, opacity controls show/hide
      if (layer.id === 'open_space_polys') {
        map.setPaintProperty('open-space-poly-fill', 'fill-opacity', layer.enabled ? layer.opacity : 0);
        map.setPaintProperty('open-space-poly-outline', 'line-opacity', layer.enabled ? 0.45 : 0);
        return;
      }

      (polyRefMap[layer.id] ?? []).forEach(polyId => {
        if (polyId.endsWith('-fill'))    map.setPaintProperty(polyId, 'fill-opacity', layer.enabled ? 0.18 : 0);
        if (polyId.endsWith('-outline')) map.setPaintProperty(polyId, 'line-opacity', layer.enabled ? 0.45 : 0);
      });

      const entry = PARCEL_DATA_LAYERS.find(l => l.layerId === layer.id);
      if (!entry) return;
      const vis = layer.enabled ? 'visible' : 'none';
      (['block', 'poly'] as const).forEach(tier => {
        const id = `${entry.mapId}-${tier}`;
        map.setLayoutProperty(id, 'visibility', vis);
        if (!layer.enabled) return;
        map.setPaintProperty(id, 'fill-color', colorFor(layer.id, tier) as maplibregl.DataDrivenPropertyValueSpecification<string>);
        const base = layer.type === 'binary' ? binaryOpacity(layer.id, layer.opacity, tier) : layer.opacity;
        map.setPaintProperty(id, 'fill-opacity', fadeOpacity(base, tier));
      });
    });
  }, [layers, mapLoaded]);

  const toggleLayer = (id: string) => {
    setLayers(prev => {
      const target = prev.find(l => l.id === id);
      const turningOn = target && !target.enabled;
      // If turning a layer ON, deactivate any active overlay
      if (turningOn) {
        setActiveOverlay(null);
      }
      return prev.map(l => {
        if (l.id === id) return { ...l, enabled: !l.enabled };
        // If turning this layer ON, turn all non-reference layers OFF (radio behavior)
        // Reference layers (e.g. Open Space Boundaries) are independent overlays
        if (turningOn && !l.isReference && !target?.isReference) return { ...l, enabled: false };
        return l;
      });
    });
  };

  const setOpacity = (id: string, opacity: number) => {
    setLayers(prev => prev.map(l => l.id === id ? { ...l, opacity } : l));
  };

  // Address search
  const search = useCallback(async (q: string) => {
    if (q.length < 3) { setSearchResults([]); return; }
    try {
      // NYC Planning Labs geosearch — CORS-open, no key needed
      const url = `https://geosearch.planninglabs.nyc/v2/autocomplete?text=${encodeURIComponent(q)}&size=5`;
      const res = await fetch(url);
      const data = await res.json();
      setSearchResults(data.features ?? []);
    } catch { setSearchResults([]); }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => search(searchQuery), 300);
    return () => clearTimeout(t);
  }, [searchQuery, search]);

  // Query parcel features at a given lng/lat
  const queryParcelAt = useCallback((lng: number, lat: number) => {
    const map = mapInstance.current;
    if (!map) return;
    // project to pixel space
    const pt = map.project([lng, lat]);
    // query all parcel layers in a small radius
    const features = map.queryRenderedFeatures(
      [
        [pt.x - 20, pt.y - 20],
        [pt.x + 20, pt.y + 20],
      ],
      {
        layers: ['parcels-park-score', 'parcels-height', 'parcels-density', 'parcels-yearbuilt', 'parcels-landuse'],
      }
    );
    if (features.length > 0) {
      setSelectedParcel(features[0].properties as ParcelProperties);
    }
  }, []);

  const flyToResult = useCallback((feature: { geometry: { coordinates: [number, number] }; properties?: { label?: string; name?: string } }) => {
    const [lng, lat] = feature.geometry.coordinates;
    const map = mapInstance.current;
    if (!map) return;
    map.flyTo({ center: [lng, lat], zoom: 17, duration: 1000 });
    setSearchResults([]);
    setSearchQuery(feature.properties?.label ?? '');
    // Query after fly animation settles
    map.once('moveend', () => {
      queryParcelAt(lng, lat);
    });
  }, [queryParcelAt]);

  // ── Per-parcel metrics & commute ─────────────────────────────
  const STATE_LAYER_IDS = ['park_score', 'canopy_pct', 'transit_pct', 'walk_pct', 'commute', 'cool_pct', 'air_pct', 'flood_future', 'grocery_pct', 'quiet_pct'];
  const needMetrics =
    layers.some(l => l.enabled && STATE_LAYER_IDS.includes(l.id)) ||
    !!activeOverlay?.layers.some(l => l.weight > 0 && STATE_FIELDS.has(l.id)) ||
    commuteDest !== null;

  useEffect(() => {
    if (!needMetrics || metricsRef.current) return;
    let cancelled = false;
    loadMetrics().then(m => { if (!cancelled) { metricsRef.current = m; setMetricsVersion(v => v + 1); } })
      .catch(err => console.error('metrics', err));
    return () => { cancelled = true; };
  }, [needMetrics]);

  // Recompute commute times whenever the destination changes
  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!commuteDest) { commuteRef.current = null; setMetricsVersion(v => v + 1); return; }
      setCommuteBusy(true);
      const m = metricsRef.current ?? await loadMetrics();
      metricsRef.current = m;
      const [a, b, stops] = await Promise.all([
        loadAccess(m.count),
        commuteBus ? loadBusAccess(m.count) : null,
        commuteFromStops(commuteDest.lngLat, commuteBus),
      ]);
      if (cancelled) return;
      const times = b ? commuteTimes(m, stops.t, a, b) : commuteTimes(m, stops.t, a);
      // Block = mean of its parcels' times (BBL without lot)
      const sum = new Map<string, [number, number]>();
      for (let r = 0; r < m.count; r++) {
        const t = times[r]; if (t === 255) continue;
        const k = String(Math.floor(m.index[r] / 1e4));
        const e = sum.get(k); if (e) { e[0] += t; e[1]++; } else sum.set(k, [t, 1]);
      }
      const blocks = new Map<string, number>();
      sum.forEach(([t, c], k) => blocks.set(k, Math.round(t / c)));
      if (cancelled) return;
      setCommuteNone(blocks.size === 0);
      commuteRef.current = { times, dest: commuteDest.lngLat, blocks };
      setMetricsVersion(v => v + 1);
    })().catch(err => console.error('commute', err)).finally(() => !cancelled && setCommuteBusy(false));
    return () => { cancelled = true; };
  }, [commuteDest, commuteBus]);

  useEffect(() => {
    const u = new URL(window.location.href);
    if (commuteBus) u.searchParams.set('bus', '1'); else u.searchParams.delete('bus');
    window.history.replaceState(null, '', u.toString());
  }, [commuteBus]);

  // Push metric values onto rendered parcels/blocks as feature-state
  useEffect(() => {
    const map = mapInstance.current;
    const m = metricsRef.current;
    if (!mapLoaded || !map || !m) return;
    const done = new Set<string | number>();
    const doneBlocks = new Set<string | number>();
    const commute = commuteRef.current;
    let timer = 0;

    const apply = () => {
      timer = 0;
      for (const ft of map.querySourceFeatures('parcels-polygon', { sourceLayer: 'parcels_polygon' })) {
        const id = ft.id;
        if (id == null || done.has(id)) continue;
        done.add(id);
        const r = m.row(id as string);
        const st: Record<string, number> = {};
        for (const fld of METRIC_FIELDS) st[fld] = r < 0 ? -1 : (m.value(r, fld) ?? -1);
        if (commute) {
          let t = r < 0 ? 255 : commute.times[r];
          // Walking the whole way, if this parcel is close enough
          const g = ft.geometry;
          const c0 = g.type === 'Polygon' ? g.coordinates[0]?.[0] : g.type === 'MultiPolygon' ? g.coordinates[0]?.[0]?.[0] : null;
          if (c0) { const w = walkMinutes(c0 as [number, number], commute.dest); if (w < t) t = Math.round(w); }
          st.commute = t >= 255 ? -1 : t;
          st.commute_score = t >= 255 ? -1 : commuteScore(t);
        } else { st.commute = -1; st.commute_score = -1; }
        map.setFeatureState({ source: 'parcels-polygon', sourceLayer: 'parcels_polygon', id }, st);
      }
      for (const ft of map.querySourceFeatures('parcels-blocks', { sourceLayer: 'parcels_blocks' })) {
        const id = ft.id;
        if (id == null || doneBlocks.has(id)) continue;
        doneBlocks.add(id);
        const t = commute?.blocks.get(String(id));
        map.setFeatureState({ source: 'parcels-blocks', sourceLayer: 'parcels_blocks', id },
          t == null ? { commute: -1, commute_score: -1 } : { commute: t, commute_score: commuteScore(t) });
      }
    };
    const schedule = () => { if (!timer) timer = window.setTimeout(apply, 120); };
    const onData = (e: maplibregl.MapSourceDataEvent) => {
      if (e.sourceId === 'parcels-polygon' || e.sourceId === 'parcels-blocks') schedule();
    };
    map.on('sourcedata', onData);
    map.on('idle', schedule);
    schedule();
    return () => { map.off('sourcedata', onData); map.off('idle', schedule); if (timer) clearTimeout(timer); };
  }, [metricsVersion, mapLoaded]);

  // Basemap on/off
  useEffect(() => {
    const map = mapInstance.current;
    if (!mapLoaded || !map) return;
    applyPaper(map, paper);
    const u = new URL(window.location.href);
    u.searchParams.delete('paper');
    if (paper) u.searchParams.delete('basemap'); else u.searchParams.set('basemap', '');
    window.history.replaceState(null, '', u.toString().replace('basemap=', 'basemap'));
  }, [paper, mapLoaded]);

  // Destination marker
  useEffect(() => {
    const map = mapInstance.current;
    if (!map || !commuteDest) return;
    const el = document.createElement('div');
    el.className = 'commute-pin';
    el.title = commuteDest.label;
    const mk = new maplibregl.Marker({ element: el }).setLngLat(commuteDest.lngLat).addTo(map);
    return () => { mk.remove(); };
  }, [commuteDest]);

  // Map-click destination picking
  useEffect(() => { pickingRef.current = pickingDest; }, [pickingDest]);
  useEffect(() => {
    commutePickRef.current = (ll) => {
      setCommuteDest({ lngLat: ll, label: 'Dropped pin' });
      setPickingDest(false);
    };
  }, []);

  // Destination address search
  useEffect(() => {
    const t = setTimeout(async () => {
      if (destQuery.length < 3) { setDestResults([]); return; }
      try {
        const res = await fetch(`https://geosearch.planninglabs.nyc/v2/autocomplete?text=${encodeURIComponent(destQuery)}&size=5`);
        const data = await res.json();
        setDestResults(data.features ?? []);
      } catch { setDestResults([]); }
    }, 300);
    return () => clearTimeout(t);
  }, [destQuery]);

  // Active layers — ordered by LAYERS array (top-level order)
  const activeLayers = layers.filter(l => l.enabled);

  // Commute destination picker: shared by the Commute Time layer and any
  // overlay that uses commute time.
  const commuteControls = (
      <div className="commute-controls">
        {commuteDest ? (
          <div className="commute-dest">
            <span className="commute-dest-label" title={commuteDest.label}>
              To: {commuteDest.label}{commuteBusy ? ' · computing…' : ''}
            </span>
            <button className="commute-dest-clear" onClick={() => setCommuteDest(null)} aria-label="Clear destination">✕</button>
          </div>
        ) : (
          <div className="commute-hint">Set a destination to score every parcel by its typical weekday-morning trip there.</div>
        )}
        {commuteDest && commuteNone && !commuteBusy && (
          <div className="commute-hint">{commuteBus ? 'No transit trip reaches this address within 2½ hours.' : 'No subway station is within a 30-minute walk of this address. Try Subway + bus.'}</div>
        )}
        <div className="commute-modes" role="group" aria-label="Transit modes">
          <button className={!commuteBus ? 'on' : ''} aria-pressed={!commuteBus} onClick={() => setCommuteBus(false)}>Subway</button>
          <button className={commuteBus ? 'on' : ''} aria-pressed={commuteBus} onClick={() => setCommuteBus(true)}>Subway + bus</button>
        </div>
        <div className="commute-search">
          <input
            className="search-input"
            placeholder="Destination address…"
            value={destQuery}
            onChange={e => setDestQuery(e.target.value)}
          />
          {destResults.length > 0 && (
            <div className="search-results">
              {destResults.map((r, i) => (
                <div key={i} className="search-result" onClick={() => {
                  const label = r.properties?.label ?? r.properties?.name ?? 'Destination';
                  setCommuteDest({ lngLat: r.geometry.coordinates, label });
                  setDestQuery(''); setDestResults([]);
                }}>{r.properties?.label ?? r.properties?.name ?? 'Unknown'}</div>
              ))}
            </div>
          )}
        </div>
        <button
          className={`commute-pick${pickingDest ? ' active' : ''}`}
          onClick={() => { setPickingDest(p => !p); setNavOpen(false); }}
        >{pickingDest ? 'Tap the map to set…' : '⌖ Pick on map'}</button>
      </div>
  );

  return (
    <div className="app">
      {/* Mobile: drawer toggle + backdrop (hidden on desktop via CSS) */}
      <button
        className={`nav-toggle ${navOpen ? 'open' : ''}`}
        aria-label={navOpen ? 'Close layers' : 'Open layers'}
        aria-expanded={navOpen}
        onClick={() => setNavOpen(o => !o)}
      >
        <span className="nav-toggle-icon" aria-hidden="true">{navOpen ? '✕' : '☰'}</span>
        <span className="nav-toggle-label">Layers</span>
      </button>
      <div className={`nav-backdrop ${navOpen ? 'open' : ''}`} onClick={() => setNavOpen(false)} />

      {/* Left sidebar */}
      <div className={`sidebar ${navOpen ? 'open' : ''}`}>
        <div className="sidebar-header">
          <div className="sidebar-title">DATAMAP<span className="sidebar-dot">·</span>NYC</div>
          <div className="sidebar-sub">Parcel intelligence</div>
          <div className="sidebar-tabs">
            <button
              className={`sidebar-tab ${sidebarTab === 'layers' ? 'active' : ''}`}
              onClick={() => setSidebarTab('layers')}
            >Layers</button>
            <button
              className={`sidebar-tab ${sidebarTab === 'overlays' ? 'active' : ''}`}
              onClick={() => setSidebarTab('overlays')}
            >
              Overlays
              {activeOverlay && <span className="sidebar-tab-dot" />}
            </button>
          </div>
        </div>

        {/* Search */}
        <div className="search-wrap">
          <input
            className="search-input"
            placeholder="Search address…"
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
          />
          {searchResults.length > 0 && (
            <div className="search-results">
              {(searchResults as { properties?: { label?: string; name?: string }; geometry: { coordinates: [number, number] } }[]).map((f, i) => (
                <div key={i} className="search-result" onClick={() => flyToResult(f)}>
                  {f.properties?.label ?? f.properties?.name ?? 'Unknown'}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Overlay panel */}
        {sidebarTab === 'overlays' && (
          <OverlayPanel
            overlays={overlays}
            activeOverlayId={activeOverlay?.id ?? null}
            onOverlaysChange={setOverlays}
            commuteControls={commuteControls}
            onApply={(overlay) => {
              setActiveOverlay(overlay);
              // Turning on an overlay — disable all raw layers so the map is clean
              if (overlay !== null) {
                setLayers(prev => prev.map(l => ({ ...l, enabled: false })));
              }
            }}
          />
        )}

        {/* Layers — grouped */}
        <div className="layers-section" style={{ display: sidebarTab === 'layers' ? 'flex' : 'none', flexDirection: 'column' }}>
          {LAYER_GROUPS.map(group => (
            <div key={group.id} className="layer-group">
              <div className="layer-group-label">{group.label}</div>
              {group.layers.map(groupLayer => {
                const layer = layers.find(l => l.id === groupLayer.id) ?? groupLayer;
                const infoOpen = expandedInfo === layer.id;
                return (
                  <div key={layer.id} className="layer-row">
                    <div className="layer-header">
                      <span
                        className="layer-swatch"
                        style={{ background: layer.accentColor, opacity: layer.enabled ? 1 : 0.35 }}
                        onClick={() => toggleLayer(layer.id)}
                      />
                      <span
                        className="layer-name"
                        style={{ opacity: layer.enabled ? 1 : 0.6 }}
                        onClick={() => toggleLayer(layer.id)}
                      >{layer.label}</span>
                      <button
                        className={`layer-info-btn${infoOpen ? ' active' : ''}`}
                        onClick={() => setExpandedInfo(infoOpen ? null : layer.id)}
                        title="About this layer"
                      >ⓘ</button>
                      <button
                        className={`layer-toggle${layer.enabled ? ' on' : ''}`}
                        onClick={() => toggleLayer(layer.id)}
                        aria-label={`Toggle ${layer.label}`}
                      ><span className="layer-toggle-dot" /></button>
                    </div>

                    {infoOpen && (
                      <div className="layer-info-panel">
                        <LayerInfoPanel info={layer.info} />
                      </div>
                    )}

                    {layer.enabled && (
                      <div className="layer-controls">
                        {/* Commute destination */}
                        {layer.id === 'commute' && commuteControls}


                        <div className="layer-opacity-row">
                          <span className="layer-opacity-label">Opacity</span>
                          <input
                            type="range" min={0.1} max={1} step={0.05}
                            value={layer.opacity}
                            onChange={e => setOpacity(layer.id, parseFloat(e.target.value))}
                            className="opacity-slider"
                          />
                        </div>
                        {layer.type === 'continuous' && (
                          <div className="layer-legend">
                            <span className="legend-label">{layer.legendMin ?? 'Low'}</span>
                            <div className="legend-bar" style={{ background: `linear-gradient(to right, ${layer.colorScale.join(', ')})` }} />
                            <span className="legend-label">{layer.legendMax ?? 'High'}</span>
                          </div>
                        )}
                        {layer.type === 'binary' && (
                          <div className="layer-legend">
                            <span className="category-dot" style={{ background: layer.accentColor, borderRadius: '2px', width: '10px', height: '10px', display: 'inline-block', marginRight: 6 }} />
                            <span className="legend-label" style={{ color: 'var(--text-secondary)' }}>In flood zone</span>
                          </div>
                        )}
                        {layer.type === 'categorical' && layer.categories && (
                          <div className="layer-categories">
                            {Object.entries(layer.categories).map(([code, lbl], ci) => (
                              <div key={code} className="category-row">
                                <span className="category-dot" style={{ background: layer.id === 'landuse' ? (LAND_USE_COLORS[code] ?? '#ccc') : (layer.colorScale[ci] ?? '#ccc') }} />
                                <span className="category-label">{lbl}</span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
        </div>

        <div className="sidebar-footer">
          <span>datamap.nyc · NYC Open Data · <a className="find-link" href="/find">Find my block →</a></span>
          <button className={`paper-toggle${paper ? ' on' : ''}`} onClick={() => setPaper(p => !p)}
            title="Hide the basemap: parcels on white, labels only">
            {paper ? 'Basemap off' : 'Basemap on'}
          </button>
        </div>
      </div>

      {/* Map */}
      <div ref={mapRef} className="map" />

      {/* Detail panel — shows when parcel or school zone selected */}
      <div className={`detail-panel ${(selectedParcel || selectedSchoolZone) ? '' : 'hidden'}`}>
        <div className="detail-handle" aria-hidden="true" />
        {/* Header — address if parcel, generic if zone-only */}
        <div className="detail-header">
          <div>
            {selectedParcel ? (
              <>
                <div className="detail-address">{selectedParcel.address || '—'}</div>
                <div className="detail-borough">{selectedParcel.borough}{selectedParcel.zonedist1 ? ` · ${selectedParcel.zonedist1}` : ''}</div>
              </>
            ) : selectedSchoolZone ? (
              <>
                <div className="detail-address">{selectedSchoolZone.school_name || selectedSchoolZone.dbn}</div>
                <div className="detail-borough">{ZONE_TYPE_LABELS[selectedSchoolZone.zone_type as ZoneType] ?? 'School Zone'}</div>
              </>
            ) : null}
          </div>
          <button className="detail-close" onClick={() => { setSelectedParcel(null); setSelectedSchoolZone(null); }}>✕</button>
        </div>

        {/* Scrollable body */}
        <div className="detail-body">

          {/* Parcel layer scores */}
          {selectedParcel && (
            <>
              {/* Active overlay composite score */}
              {activeOverlay && (() => {
                const props = selectedParcel as unknown as Record<string, unknown>;
                const composite = computeComposite(props, activeOverlay);
                const breakdown = getLayerBreakdown(props, activeOverlay);
                const compositeColor = composite != null
                  ? matchColor(composite)
                  : 'var(--text-tertiary)';

                return (
                  <div className="detail-layers-section">
                    <div className="detail-section-title">Overlay · {activeOverlay.name}</div>
                    <div className="layer-detail-section overlay-composite-section">
                      {composite != null ? (
                        <>
                          <div className="overlay-composite-score" style={{ color: 'var(--text)' }}>
                            {composite}
                            <span className="layer-detail-score-denom">/100</span>
                          </div>
                          <div className="layer-detail-bar">
                            <div className="layer-detail-bar-fill" style={{ width: `${composite}%`, background: compositeColor }} />
                          </div>
                          <div className="layer-detail-interp">
                            Composite suitability score
                          </div>
                          <div className="overlay-breakdown">
                            {breakdown.map(b => (
                              <div key={b.id} className="overlay-breakdown-row">
                                <span className="overlay-breakdown-dot" style={{ background: BREAKDOWN_COLORS[b.id] ?? RAMP_ACCENT }} />
                                <span className="overlay-breakdown-label">{b.label}</span>
                                <span className="overlay-breakdown-val">
                                  {b.raw != null ? `${Math.round(b.raw)}` : '—'}
                                  {b.invert ? ' ↓' : ''}
                                </span>
                              </div>
                            ))}
                          </div>
                        </>
                      ) : (
                        <div className="layer-detail-excluded">No data for this parcel in current overlay</div>
                      )}
                    </div>
                  </div>
                );
              })()}

              {/* Per-layer scores (hidden when overlay active to keep panel clean) */}
              {!activeOverlay && (activeLayers.filter(l => l.id !== 'school_zones').length > 0 ? (
                <div className="detail-layers-section">
                  <div className="detail-section-title">Active Layers</div>
                  {activeLayers.filter(l => l.id !== 'school_zones').map(layer => (
                    <LayerDetail key={layer.id} layer={layer} parcel={selectedParcel} />
                  ))}
                </div>
              ) : (
                <div className="detail-no-layers">
                  Enable layers in the sidebar to see scores for this parcel.
                </div>
              ))}

              {/* Base facts */}
              <div className="detail-facts-section">
                <div className="detail-section-title">Parcel Facts</div>
                <div className="detail-grid">
                  <div className="detail-field">
                    <div className="detail-field-label">Land Use</div>
                    <div className="detail-field-value">{LAND_USE_LABELS[selectedParcel.landuse] ?? (selectedParcel.landuse || '—')}</div>
                  </div>
                  <div className="detail-field">
                    <div className="detail-field-label">Floors</div>
                    <div className="detail-field-value">{selectedParcel.numfloors || '—'}</div>
                  </div>
                  <div className="detail-field">
                    <div className="detail-field-label">Year Built</div>
                    <div className="detail-field-value">{selectedParcel.yearbuilt || '—'}</div>
                  </div>
                  <div className="detail-field">
                    <div className="detail-field-label">Lot Area</div>
                    <div className="detail-field-value">
                      {selectedParcel.lotarea ? `${Number(selectedParcel.lotarea).toLocaleString()} sf` : '—'}
                    </div>
                  </div>
                  <div className="detail-field">
                    <div className="detail-field-label">Res. Units</div>
                    <div className="detail-field-value">{selectedParcel.unitsres || '—'}</div>
                  </div>
                  <div className="detail-field">
                    <div className="detail-field-label">Zoning</div>
                    <div className="detail-field-value">{selectedParcel.zonedist1 || '—'}</div>
                  </div>
                </div>
              </div>

              {/* Links */}
              <div className="detail-links-section">
                {selectedParcel.bbl && (
                  <div className="detail-bbl">
                    BBL <span className="detail-mono">{selectedParcel.bbl}</span>
                  </div>
                )}
                <div className="detail-links">
                  {selectedParcel.bbl && (
                    <a className="detail-link"
                      href={`https://zola.planning.nyc.gov/l/lot/${selectedParcel.bbl.slice(0,1)}/${selectedParcel.bbl.slice(1,6)}/${selectedParcel.bbl.slice(6)}`}
                      target="_blank" rel="noopener noreferrer">ZoLa ↗</a>
                  )}
                  {selectedParcel.bbl && (
                    <a className="detail-link"
                      href={`https://a810-bisweb.nyc.gov/bisweb/PropertyProfileOverviewServlet?boro=${selectedParcel.bbl.slice(0,1)}&block=${selectedParcel.bbl.slice(1,6)}&lot=${selectedParcel.bbl.slice(6)}`}
                      target="_blank" rel="noopener noreferrer">DOB ↗</a>
                  )}
                  {selectedParcel.bbl && (
                    <a className="detail-link"
                      href={`https://whoownswhat.justfix.org/en/address/${selectedParcel.bbl}`}
                      target="_blank" rel="noopener noreferrer">WOW ↗</a>
                  )}
                </div>
              </div>
            </>
          )}

          {/* School zone section — shown when zone layer is active and a zone was clicked */}
          {selectedSchoolZone && (
            <div className="detail-layers-section">
              {selectedParcel && <div className="detail-section-title">School Zone</div>}
              <SchoolZoneDetail zone={selectedSchoolZone} />
              {selectedSchoolZone && (
                <div style={{ padding: '6px 16px 10px', borderTop: '1px solid var(--border)' }}>
                  <button
                    className="detail-link"
                    onClick={() => setSelectedSchoolZone(null)}
                    style={{ cursor: 'pointer', background: 'none', border: '1px solid var(--border)', padding: '4px 8px', fontSize: 9, color: 'var(--text-secondary)', letterSpacing: '0.05em' }}
                  >Clear zone</button>
                </div>
              )}
            </div>
          )}

        </div>
      </div>
    </div>
  );
}
