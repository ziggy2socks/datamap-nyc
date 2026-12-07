#!/usr/bin/env node
/**
 * Station-to-station "typical" subway travel times (weekday AM peak).
 *
 * Connection Scan Algorithm over MTA GTFS weekday trips. For every origin
 * station and every departure minute from 07:00 to 09:00 (every 5 min, 25
 * samples), compute earliest arrival at every station, then keep the MEDIAN
 * door-to-door time (includes waiting for the train and transfers). That is
 * a stable, typical value, not a single-departure answer.
 *
 * Transfers: GTFS transfers.txt (in-complex) + street walking between
 * stations <= 10 min (station_walk.json, from build_access.py).
 *
 * Output: public/data/transit/station_matrix.bin
 *   Uint8 [N*N] row = origin, col = destination, minutes; 255 = unreachable.
 *   public/data/transit/stations.json  (copied, with index order)
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const GTFS = path.join(ROOT, 'data/raw/transit/gtfs');
const PROC = path.join(ROOT, 'data/processed');
const OUT = path.join(ROOT, 'public/data/transit');

const csv = f => {
  const [head, ...rows] = fs.readFileSync(path.join(GTFS, f), 'utf8').trim().split(/\r?\n/);
  const h = head.split(',');
  return rows.map(r => { const v = r.split(','); const o = {}; h.forEach((k, i) => (o[k] = v[i])); return o; });
};
const toSec = t => { const [a, b, c] = t.split(':').map(Number); return a * 3600 + b * 60 + c; };

const stations = JSON.parse(fs.readFileSync(path.join(PROC, 'stations.json'), 'utf8'));
const N = stations.length;
const idx = new Map(stations.map(s => [s.id, s.i]));
const stops = csv('stops.txt');
const parentOf = new Map(stops.map(s => [s.stop_id, s.parent_station || s.stop_id]));
const sIdx = stopId => idx.get(parentOf.get(stopId));

// Footpaths (symmetric), seconds
const foot = Array.from({ length: N }, () => []);
const addFoot = (a, b, s) => { if (a == null || b == null || a === b) return; foot[a].push([b, s]); foot[b].push([a, s]); };
for (const [a, b, m] of JSON.parse(fs.readFileSync(path.join(PROC, 'station_walk.json'), 'utf8'))) addFoot(a, b, Math.round(m * 60));
for (const t of csv('transfers.txt')) addFoot(sIdx(t.from_stop_id), sIdx(t.to_stop_id), Number(t.min_transfer_time || 120));
// Staten Island Ferry (St George <-> South Ferry/Whitehall): not in the subway
// feed but the only transit link to the SIR. 25 min crossing + half the
// typical 15-20 min peak headway + terminal walking = 37 min, modelled as a
// footpath so the island is reachable.
{
  const sg = stations.find(s => s.name === 'St George')?.i;
  const sf = stations.find(s => s.name === 'South Ferry')?.i ?? stations.find(s => /Whitehall/.test(s.name))?.i;
  if (sg != null && sf != null) addFoot(sg, sf, 37 * 60); else console.warn('ferry link not added', sg, sf);
}

// Weekday connections in window
const WIN0 = toSec('06:45:00'), WIN1 = toSec('10:30:00');
const weekday = new Set(csv('trips.txt').filter(t => t.service_id.includes('Weekday')).map(t => t.trip_id));
const byTrip = new Map();
for (const st of csv('stop_times.txt')) {
  if (!weekday.has(st.trip_id)) continue;
  let a = byTrip.get(st.trip_id); if (!a) byTrip.set(st.trip_id, (a = []));
  a.push([Number(st.stop_sequence), sIdx(st.stop_id), toSec(st.arrival_time), toSec(st.departure_time)]);
}
const conns = []; let tripNo = 0;
for (const seq of byTrip.values()) {
  seq.sort((x, y) => x[0] - y[0]);
  for (let k = 0; k + 1 < seq.length; k++) {
    const [, from, , dep] = seq[k]; const [, to, arr] = seq[k + 1];
    if (dep < WIN0 || dep > WIN1 || from == null || to == null) continue;
    conns.push([dep, arr, from, to, tripNo]);
  }
  tripNo++;
}
conns.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
const C = conns.length;
const cDep = new Int32Array(C), cArr = new Int32Array(C), cFrom = new Int32Array(C), cTo = new Int32Array(C), cTrip = new Int32Array(C);
conns.forEach((c, i) => { cDep[i] = c[0]; cArr[i] = c[1]; cFrom[i] = c[2]; cTo[i] = c[3]; cTrip[i] = c[4]; });
console.log('stations', N, 'connections', C, 'trips', tripNo);

const BOARD = 60;                       // seconds to reach the platform/board
const samples = []; for (let t = toSec('07:00:00'); t <= toSec('09:00:00'); t += 300) samples.push(t);
const INF = 1e9;
const arr = new Int32Array(N), reached = new Uint8Array(tripNo);
const times = Array.from({ length: N }, () => new Float64Array(samples.length));
const matrix = new Uint8Array(N * N);
const relax = (s, t) => { for (const [b, w] of foot[s]) if (t + w < arr[b]) arr[b] = t + w; };

const t0 = Date.now();
for (let o = 0; o < N; o++) {
  samples.forEach((T, si) => {
    arr.fill(INF); reached.fill(0);
    arr[o] = T; relax(o, T);
    // first connection departing >= T
    let lo = 0, hi = C; while (lo < hi) { const m = (lo + hi) >> 1; if (cDep[m] < T) lo = m + 1; else hi = m; }
    const horizon = T + 2.5 * 3600;
    for (let c = lo; c < C; c++) {
      const dep = cDep[c]; if (dep > horizon) break;
      const tr = cTrip[c];
      if (reached[tr] || arr[cFrom[c]] + BOARD <= dep) {
        reached[tr] = 1;
        const a = cArr[c], to = cTo[c];
        if (a < arr[to]) { arr[to] = a; relax(to, a); }
      }
    }
    for (let d = 0; d < N; d++) times[d][si] = arr[d] >= INF ? INF : (arr[d] - T) / 60;
  });
  for (let d = 0; d < N; d++) {
    const v = Array.from(times[d]).sort((x, y) => x - y)[samples.length >> 1];
    matrix[o * N + d] = v >= 254 ? 255 : Math.round(v);
  }
}
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, 'station_matrix.bin'), matrix);
fs.writeFileSync(path.join(OUT, 'stations.json'), JSON.stringify(stations.map(s => ({ i: s.i, name: s.name, lat: s.lat, lon: s.lon }))));
const reach = matrix.filter(v => v < 255).length;
console.log('done in', ((Date.now() - t0) / 1000).toFixed(1), 's; reachable pairs', reach, '/', N * N);
const find = n => stations.find(s => s.name === n)?.i;
for (const [a, b] of [['Times Sq-42 St', 'Wall St'], ['St George', 'Times Sq-42 St'], ['Coney Island-Stillwell Av', '125 St'], ['Bedford Av', '14 St-Union Sq']]) {
  const i = find(a), j = find(b);
  if (i != null && j != null) console.log(a, '→', b, matrix[i * N + j], 'min');
}
