/**
 * overlays.ts — McHarg composite overlay engine
 *
 * Overlays are weighted blends of percentile-ranked parcel fields.
 * All inputs are normalised to 0–100 before blending.
 * Composite = weighted average of (inverted?) percentile ranks.
 */

import type { Overlay, OverlayLayer, OverlayLayerId } from './types';

const STORAGE_KEY = 'datamap:overlays';

// ── Persistence ──────────────────────────────────────────────

export function loadOverlays(): Overlay[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export function saveOverlays(overlays: Overlay[]): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(overlays));
}

export function createOverlay(name: string, layers: OverlayLayer[]): Overlay {
  return {
    id: `ov_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    name,
    created: new Date().toISOString().slice(0, 10),
    layers,
  };
}

export function addOverlay(overlay: Overlay): Overlay[] {
  const overlays = loadOverlays();
  overlays.push(overlay);
  saveOverlays(overlays);
  return overlays;
}

export function updateOverlay(updated: Overlay): Overlay[] {
  const overlays = loadOverlays().map(o => o.id === updated.id ? updated : o);
  saveOverlays(overlays);
  return overlays;
}

export function deleteOverlay(id: string): Overlay[] {
  const overlays = loadOverlays().filter(o => o.id !== id);
  saveOverlays(overlays);
  return overlays;
}

// ── Scoring ──────────────────────────────────────────────────

/**
 * Get a normalised 0–100 value for a single parcel field.
 * Binary fields (flood) are converted: 0→0, 1→100.
 * Missing/excluded values (null, -1) return null — parcel is excluded from composite.
 */
export function getFieldValue(
  props: Record<string, unknown>,
  fieldId: OverlayLayerId,
): number | null {
  const raw = props[fieldId];
  if (raw === null || raw === undefined) return null;
  const v = Number(raw);
  if (isNaN(v)) return null;
  if (v < 0) return null; // sentinel -1 means excluded

  // Binary: 0 or 1 → 0 or 100
  if (fieldId === 'flood_future') return Math.min(100, v * (100 / 3));
  if (fieldId === 'flood_100yr' || fieldId === 'flood_storm') {
    return v === 1 ? 100 : 0;
  }

  // Percentile ranks are already 0–100
  return Math.max(0, Math.min(100, v));
}

/**
 * Compute composite score for a parcel given an overlay definition.
 * Returns null only if the parcel is a park (park_score = -1) or has no active layers.
 * Missing/null field values are treated as 0 — they PENALISE the score, not skip it.
 * This ensures parcels without school zone data don't score the same as ones with great schools.
 */
export function computeComposite(
  props: Record<string, unknown>,
  overlay: Overlay,
): number | null {
  const parkScore = Number(props['park_score']);
  if (!isNaN(parkScore) && parkScore < 0) return null;
  // Layers without a value for this parcel are skipped and the remaining
  // weights re-normalised (matches the map expression in App.tsx).
  let num = 0, den = 0;
  for (const layer of overlay.layers) {
    if (layer.weight <= 0) continue;
    let val = getFieldValue(props, layer.id);
    if (val === null) continue;
    if (layer.invert) val = 100 - val;
    num += layer.weight * val;
    den += layer.weight;
  }
  return den > 0 ? Math.round((num / den) * 10) / 10 : null;
}

/**
 * Get per-layer breakdown for display in detail panel.
 */
export function getLayerBreakdown(
  props: Record<string, unknown>,
  overlay: Overlay,
): Array<{ id: OverlayLayerId; label: string; raw: number | null; contribution: number | null; invert: boolean }> {
  const activeLayers = overlay.layers.filter(l => l.weight > 0);

  return overlay.layers
    .filter(l => l.weight > 0)
    .map(layer => {
      const raw = getFieldValue(props, layer.id); // null = no data
      // Missing values are skipped (weight re-normalised over present layers)
      const present = activeLayers.filter(l => getFieldValue(props, l.id) !== null);
      const presentWeight = present.reduce((s, l) => s + l.weight, 0);
      let val = raw ?? 0;
      if (layer.invert) val = 100 - val;
      const w = raw !== null && presentWeight > 0 ? layer.weight / presentWeight : 0;
      return {
        id: layer.id,
        label: layer.label,
        raw,  // null preserved so UI can show "no data"
        contribution: raw === null ? null : Math.round(val * w * 10) / 10,
        invert: layer.invert,
      };
    });
}

// ── Default starter overlays ────────────────────────────────

// Starter recipes. Each takes an explicit position — overlays are
// subjective by design (McHarg): they make a point of view legible.
export const DEFAULT_OVERLAYS: Overlay[] = [
  {
    id: 'default_walkable_city',
    name: 'Walkable City',
    description: 'Daily life on foot: dense, connected, well served by transit, near parks.',
    created: '2026-12-07',
    layers: [
      { id: 'walk_pct',    label: 'Walkability',         weight: 35, invert: false },
      { id: 'transit_pct', label: 'Transit Access',      weight: 25, invert: false },
      { id: 'density_pct', label: 'Residential Density', weight: 15, invert: false },
      { id: 'park_score',  label: 'Park Access',         weight: 15, invert: false },
      { id: 'canopy_rank', label: 'Tree Canopy',         weight: 10, invert: false },
    ],
  },
  {
    id: 'default_quiet_family',
    name: 'Quiet Family',
    description: 'Good schools, green and leafy, out of the floodplain, lower density.',
    created: '2026-12-07',
    layers: [
      { id: 'el_ela_pct',  label: 'School Quality (ES)', weight: 35, invert: false },
      { id: 'park_score',  label: 'Park Access',         weight: 20, invert: false },
      { id: 'canopy_rank', label: 'Tree Canopy',         weight: 20, invert: false },
      { id: 'flood_100yr', label: '100yr Flood Risk',    weight: 15, invert: true  },
      { id: 'density_pct', label: 'Residential Density', weight: 10, invert: true  },
    ],
  },
  {
    id: 'default_resilient_ground',
    name: 'Resilient Ground',
    description: 'Out of harm\'s way: no coastal or stormwater flooding, shade against heat.',
    created: '2026-12-07',
    layers: [
      { id: 'flood_100yr', label: '100yr Flood Risk',    weight: 40, invert: true  },
      { id: 'flood_storm', label: 'Stormwater Risk',     weight: 30, invert: true  },
      { id: 'canopy_rank', label: 'Tree Canopy',         weight: 20, invert: false },
      { id: 'park_score',  label: 'Park Access',         weight: 10, invert: false },
    ],
  },
  {
    id: 'default_easy_commute',
    name: 'Easy Commute',
    description: 'Close to where you need to be. Set a destination on Commute Time first.',
    created: '2026-12-07',
    layers: [
      { id: 'commute_score', label: 'Commute Time',      weight: 60, invert: false },
      { id: 'walk_pct',      label: 'Walkability',       weight: 20, invert: false },
      { id: 'park_score',    label: 'Park Access',       weight: 20, invert: false },
    ],
  },
];

// Bump when DEFAULT_OVERLAYS change; untouched old defaults are replaced,
// anything the user created or edited is kept.
const DEFAULTS_VERSION = 2;
const VERSION_KEY = 'datamap:overlays:defaultsVersion';

export function initOverlays(): Overlay[] {
  const existing = loadOverlays();
  const seen = Number(localStorage.getItem(VERSION_KEY) || 1);
  if (existing.length === 0 || seen < DEFAULTS_VERSION) {
    // Keep user-made overlays; drop superseded built-in defaults
    const mine = existing.filter(o => !o.id.startsWith('default_'));
    const next = [...DEFAULT_OVERLAYS, ...mine];
    saveOverlays(next);
    localStorage.setItem(VERSION_KEY, String(DEFAULTS_VERSION));
    return next;
  }
  return existing;
}
