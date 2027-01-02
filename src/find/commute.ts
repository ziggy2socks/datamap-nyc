/**
 * commute.ts — minutes from every quiz block to the chosen workplace.
 *
 * The timetable scan (../transit.ts, in a worker) gives minutes from every
 * subway station and bus stop; each block adds the walk from its centre to
 * the stops within 10 minutes (straight line × 1.3), or walks the whole way.
 * Results are cached per destination + mode, so toggling is instant.
 */
import { commuteFromStops, walkMin } from '../transit';
import type { Data } from './engine';

const ACCESS_MIN = 10;
const CELL = 0.01;

interface Near { off: Uint32Array; stop: Uint16Array; walk: Float32Array }
const nearBy = new Map<number, Near>();     // per timetable (stop count)

function buildNear(d: Data, lonlat: Float32Array): Near {
  const cells = new Map<string, number[]>();
  for (let s = 0; s < lonlat.length / 2; s++) {
    const k = `${Math.floor(lonlat[2 * s] / CELL)},${Math.floor(lonlat[2 * s + 1] / CELL)}`;
    let a = cells.get(k); if (!a) cells.set(k, (a = [])); a.push(s);
  }
  const off = new Uint32Array(d.n + 1), stop: number[] = [], walk: number[] = [];
  for (let i = 0; i < d.n; i++) {
    off[i] = stop.length;
    const lon = d.lon[i], lat = d.lat[i], cx = Math.floor(lon / CELL), cy = Math.floor(lat / CELL);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      for (const s of cells.get(`${cx + dx},${cy + dy}`) ?? []) {
        const m = walkMin(lon, lat, lonlat[2 * s], lonlat[2 * s + 1]);
        if (m <= ACCESS_MIN) { stop.push(s); walk.push(m); }
      }
    }
  }
  off[d.n] = stop.length;
  return { off, stop: Uint16Array.from(stop), walk: Float32Array.from(walk) };
}

const cache = new Map<string, Float32Array>();
export const commuteKey = (lon: number, lat: number, bus: boolean) => `${lon.toFixed(5)},${lat.toFixed(5)},${bus ? 1 : 0}`;

/** Block minutes to (lon, lat); NaN = no trip within ~2.5 h. */
export async function blockCommutes(d: Data, lon: number, lat: number, bus: boolean): Promise<Float32Array> {
  const key = commuteKey(lon, lat, bus);
  const hit = cache.get(key); if (hit) return hit;
  const { t, lonlat, NS } = await commuteFromStops([lon, lat], bus);
  let near = nearBy.get(lonlat.length);
  if (!near) nearBy.set(lonlat.length, (near = buildNear(d, lonlat)));
  const out = new Float32Array(d.n);
  for (let i = 0; i < d.n; i++) {
    let best = walkMin(d.lon[i], d.lat[i], lon, lat);
    for (let j = near.off[i]; j < near.off[i + 1]; j++) {
      const s = near.stop[j];
      if (!bus && s >= NS) continue;     // (the subway timetable has no bus stops anyway)
      const v = near.walk[j] + t[s];
      if (v < best) best = v;
    }
    out[i] = best <= 150 ? best : NaN;
  }
  cache.set(key, out);
  return out;
}
