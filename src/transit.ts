/**
 * transit.ts — door-to-door commute minutes from every stop to ANY address,
 * by subway (and optionally bus), computed in the browser.
 *
 * Data: public/data/transit/net.bin.gz (scripts/build_transit_net.py): the
 * MTA subway + bus weekday timetable for 05:30–09:15 as a list of stop-to-stop
 * "connections", plus walking links between nearby stops.
 *
 * Method: a reverse Connection Scan. For an arrival time T it walks the
 * timetable backwards once and finds, for every stop, the latest you could
 * leave it and still reach the address by T (waits, transfers and the walk at
 * the far end included). It does that for arrivals at 8:00, 8:10 … 9:00 and
 * keeps each stop's median trip length, so a bus every 20 minutes counts as
 * slower than one every 6.
 */

export interface Net {
  S: number; C: number; T: number; NS: number; t0: number;
  lonlat: Float32Array;
  dep: Uint16Array; arr: Uint16Array; from: Uint16Array; to: Uint16Array; trip: Uint16Array;
  mode: Uint8Array;                  // per trip: 0 subway, 1 bus, 2 ferry
  fOff: Uint32Array; fTo: Uint16Array; fSec: Uint16Array;
}

async function fetchGz(url: string): Promise<ArrayBuffer> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  const buf = await res.arrayBuffer();
  const u = new Uint8Array(buf, 0, 2);
  if (!(u[0] === 0x1f && u[1] === 0x8b)) return buf;      // host already inflated it
  const ds = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(ds).arrayBuffer();
}

const netP = new Map<boolean, Promise<Net>>();
/** bus = false loads the small subway-only timetable (stations only). */
export function loadNet(bus: boolean): Promise<Net> {
  const hit = netP.get(bus); if (hit) return hit;
  const p = fetchGz(bus ? '/data/transit/net.bin.gz' : '/data/transit/net_subway.bin.gz').then(buf => {
    let o = 0;
    const take = <A>(Ctor: { new (b: ArrayBuffer, o: number, n: number): A; BYTES_PER_ELEMENT: number }, n: number): A => {
      const a = new Ctor(buf, o, n);
      o += n * Ctor.BYTES_PER_ELEMENT; o += (4 - (o % 4)) % 4;
      return a;
    };
    const h = take(Uint32Array, 8);
    const [S, C, T, F, t0, NS] = h;
    const lonlat = take(Float32Array, S * 2);
    const dep = take(Uint16Array, C), arr = take(Uint16Array, C);
    const from = take(Uint16Array, C), to = take(Uint16Array, C), trip = take(Uint16Array, C);
    const mode = take(Uint8Array, T);
    const fOff = take(Uint32Array, S + 1), fTo = take(Uint16Array, F), fSec = take(Uint16Array, F);
    return { S, C, T, NS, t0, lonlat, dep, arr, from, to, trip, mode, fOff, fTo, fSec };
  });
  netP.set(bus, p);
  return p;
}

export const WALK_M_PER_MIN = 80;
export const DETOUR = 1.3;              // street grid vs straight line
const EGRESS_MAX_MIN = 30;             // walk from the last stop to the address (bus-only areas, subway mode)
const BOARD_S = 60;                    // be at the stop a minute before the vehicle leaves
const ARRIVALS = [8 * 60, 8 * 60 + 10, 8 * 60 + 20, 8 * 60 + 30, 8 * 60 + 40, 8 * 60 + 50, 9 * 60];

export const metres = (lon1: number, lat1: number, lon2: number, lat2: number) => {
  const kx = 111320 * Math.cos(((lat1 + lat2) / 2) * Math.PI / 180);
  return Math.hypot((lon1 - lon2) * kx, (lat1 - lat2) * 110540);
};
export const walkMin = (lon1: number, lat1: number, lon2: number, lat2: number) =>
  (metres(lon1, lat1, lon2, lat2) * DETOUR) / WALK_M_PER_MIN;

/**
 * Typical minutes from each stop to the address (Infinity = not within
 * ~2.5 h or no service). Stops 0..NS-1 are the subway stations, in
 * stations.json order; the bus timetable adds bus stops after them.
 * Walking the whole way is left to the caller.
 */
export function stopTimes(net: Net, dest: [number, number], bus: boolean): Float32Array {
  const { S, C, T, t0, lonlat, dep, arr, from, to, trip, mode, fOff, fTo, fSec } = net;
  const egress: number[] = [];      // [stop, seconds] pairs
  for (let s = 0; s < S; s++) {
    const m = walkMin(lonlat[2 * s], lonlat[2 * s + 1], dest[0], dest[1]);
    if (m <= EGRESS_MAX_MIN) egress.push(s, Math.round(m * 60));
  }
  const L = new Int32Array(S);
  const ok = new Uint8Array(T);
  const samples = ARRIVALS.map(() => new Float32Array(S));
  ARRIVALS.forEach((aMin, k) => {
    const Tt = aMin * 60 - t0;                          // arrival, seconds after t0
    L.fill(-1e9); ok.fill(0);
    for (let j = 0; j < egress.length; j += 2) L[egress[j]] = Math.max(L[egress[j]], Tt - egress[j + 1]);
    for (let j = 0; j < egress.length; j += 2) {       // …and short walks to those stops
      const s = egress[j];
      for (let q = fOff[s]; q < fOff[s + 1]; q++) if (L[s] - fSec[q] > L[fTo[q]]) L[fTo[q]] = L[s] - fSec[q];
    }
    const floor = Tt - 150 * 60;
    let lo = 0, hi = C;                                  // first connection departing after Tt
    while (lo < hi) { const m = (lo + hi) >> 1; if (dep[m] <= Tt) lo = m + 1; else hi = m; }
    for (let c = lo - 1; c >= 0; c--) {
      const d = dep[c];
      if (d < floor) break;
      const tr = trip[c];
      if (!bus && mode[tr] === 1) continue;
      if (!ok[tr]) { if (arr[c] > L[to[c]]) continue; ok[tr] = 1; }
      const cand = d - BOARD_S, s = from[c];
      if (cand <= L[s]) continue;
      L[s] = cand;
      for (let q = fOff[s]; q < fOff[s + 1]; q++) { const v = cand - fSec[q], n = fTo[q]; if (v > L[n]) L[n] = v; }
    }
    const out = samples[k];
    for (let s = 0; s < S; s++) out[s] = L[s] < floor ? Infinity : (Tt - L[s]) / 60;
  });
  // Median across the arrival times
  const res = new Float32Array(S), tmp = new Float32Array(ARRIVALS.length), mid = ARRIVALS.length >> 1;
  for (let s = 0; s < S; s++) {
    for (let k = 0; k < ARRIVALS.length; k++) tmp[k] = samples[k][s];
    tmp.sort();
    res[s] = tmp[mid];
  }
  return res;
}

// ── Main-thread client: one worker, latest request wins ─────────────────────
export interface StopResult { t: Float32Array; lonlat: Float32Array; NS: number }
let worker: Worker | null = null;
let seq = 0;
const pending = new Map<number, { ok: (r: StopResult) => void; fail: (e: Error) => void }>();

/** Typical minutes from every stop to `dest` (see stopTimes), computed in a worker. */
export function commuteFromStops(dest: [number, number], bus: boolean): Promise<StopResult> {
  if (!worker) {
    worker = new Worker(new URL('./transit.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<{ id: number; error?: string } & StopResult>) => {
      const p = pending.get(e.data.id); if (!p) return;
      pending.delete(e.data.id);
      if (e.data.error) p.fail(new Error(e.data.error)); else p.ok(e.data);
    };
  }
  const id = ++seq;
  return new Promise((ok, fail) => { pending.set(id, { ok, fail }); worker!.postMessage({ id, dest, bus }); });
}
