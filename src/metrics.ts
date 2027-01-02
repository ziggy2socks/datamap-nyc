/**
 * metrics.ts — per-parcel metrics shipped as compact binaries (see
 * scripts/pack_parcel_metrics.py) and the commute-time model.
 *
 * Files are gzip'd on disk and decompressed in the browser, so they are
 * small on the wire regardless of how the host serves .gz.
 */
export const METRIC_FIELDS = ['canopy_pct', 'canopy_rank', 'transit_pct', 'walk_pct', 'park_score', 'heat_f', 'cool_pct', 'air_pct', 'flood_future', 'grocery_min', 'grocery_pct', 'quiet_pct'] as const;
const NF = METRIC_FIELDS.length;
export type MetricField = typeof METRIC_FIELDS[number];

const BASE = '/data/metrics';
const NONE8 = 255;

async function fetchGz(url: string): Promise<ArrayBuffer> {
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`${url}: ${res.status}`);
  // Already-decoded by the host? (gzip magic 1f 8b absent)
  const buf = await res.arrayBuffer();
  const u = new Uint8Array(buf, 0, 2);
  if (!(u[0] === 0x1f && u[1] === 0x8b)) return buf;
  const ds = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(ds).arrayBuffer();
}

export interface Metrics {
  count: number;
  index: Float64Array;       // sorted BBLs
  layers: Uint8Array;        // count * NF
  /** Row for a BBL, or -1. */
  row(bbl: number | string): number;
  /** Value 0–100 or null. */
  value(row: number, f: MetricField): number | null;
}

let metricsP: Promise<Metrics> | null = null;
export function loadMetrics(): Promise<Metrics> {
  metricsP ??= (async () => {
    const [ib, lb] = await Promise.all([fetchGz(`${BASE}/index.bin.gz`), fetchGz(`${BASE}/layers.bin.gz`)]);
    const index = new Float64Array(ib);
    const layers = new Uint8Array(lb);
    const count = index.length;
    const row = (bbl: number | string) => {
      const b = typeof bbl === 'number' ? bbl : Number(String(bbl).split('.')[0]);
      let lo = 0, hi = count - 1;
      while (lo <= hi) {
        const m = (lo + hi) >> 1, v = index[m];
        if (v === b) return m;
        if (v < b) lo = m + 1; else hi = m - 1;
      }
      return -1;
    };
    const value = (r: number, f: MetricField) => {
      if (r < 0) return null;
      const v = layers[r * NF + METRIC_FIELDS.indexOf(f)];
      return v === NONE8 ? null : v;
    };
    return { count, index, layers, row, value };
  })();
  return metricsP;
}

// ── Commute model ─────────────────────────────────────────────
// Minutes from each subway station / bus stop to the destination come from
// the timetable scan in transit.ts. Here each parcel adds its own walk to the
// stops near it (measured on the street network, scripts/build_access.py and
// scripts/build_transit_net.py).

export interface Access {
  k: number;
  st: Uint16Array;      // count * k subway station indexes (65535 = none)
  wm: Uint8Array;       // count * k walk minutes * 2 (255 = none)
}

let accessP: Promise<Access> | null = null;
export function loadAccess(count: number): Promise<Access> {
  accessP ??= fetchGz(`${BASE}/access.bin.gz`).then(ab => {
    const k = 3;
    return { k, st: new Uint16Array(ab, 0, count * k), wm: new Uint8Array(ab, count * k * 2, count * k) };
  });
  return accessP;
}

let busP: Promise<Access> | null = null;
/** Nearest bus stops per parcel (indexes into the transit net's stop list). */
export function loadBusAccess(count: number): Promise<Access> {
  busP ??= fetchGz(`${BASE}/bus.bin.gz`).then(ab => {
    const k = 6;
    return { k, st: new Uint16Array(ab, 0, count * k), wm: new Uint8Array(ab, count * k * 2, count * k) };
  });
  return busP;
}

const WALK_M_PER_MIN = 80;
// Street-network detour vs straight line for the destination leg, which is
// computed in the browser without the street graph (typical grid ≈ 1.3).
const DETOUR = 1.3;
const metres = (a: [number, number], b: [number, number]) => {
  const kx = 111320 * Math.cos(((a[1] + b[1]) / 2) * Math.PI / 180);
  return Math.hypot((a[0] - b[0]) * kx, (a[1] - b[1]) * 110540);
};

/**
 * Typical door-to-door minutes from every parcel to the destination, given
 * each stop's minutes to it. Uint8, 255 = none. (Walking the whole way is
 * checked per rendered parcel in App, where its coordinates are known.)
 */
export function commuteTimes(m: Metrics, stopMin: Float32Array, ...acc: Access[]): Uint8Array {
  const out = new Uint8Array(m.count).fill(255);
  for (let r = 0; r < m.count; r++) {
    let best = Infinity;
    for (const a of acc) {
      for (let j = 0; j < a.k; j++) {
        const s = a.st[r * a.k + j], w = a.wm[r * a.k + j];
        if (s === 65535 || w === 255) continue;
        const t = w / 2 + stopMin[s];
        if (t < best) best = t;
      }
    }
    if (best < 254) out[r] = Math.round(best);
  }
  return out;
}

/** Straight-line × detour walking minutes between two points. */
export const walkMinutes = (a: [number, number], b: [number, number]) => (metres(a, b) * DETOUR) / WALK_M_PER_MIN;

/** Commute minutes → 0–100 suitability (≤10 min = 100, ≥90 min = 0). */
export const commuteScore = (min: number) => Math.max(0, Math.min(100, Math.round(((90 - min) / 80) * 100)));
