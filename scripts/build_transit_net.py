#!/usr/bin/env python3
"""
Subway + bus timetable for door-to-door commutes to ANY address, computed in
the browser (src/transit.ts, a reverse Connection Scan).  Run in .venv-analysis
after build_access.py.

Inputs
  data/raw/transit/gtfs/                MTA NYCT subway GTFS (unzipped)
  data/raw/transit/bus/gtfs_{bx,b,m,q,si,busco}.zip
        MTA bus GTFS, https://rrgtfsfeeds.s3.amazonaws.com/gtfs_<feed>.zip
  data/processed/stations.json, station_walk.json, walk_network.h5, parcels.geojson
  public/data/metrics/index.bin          parcel order used by the map

Outputs
  public/data/transit/net.bin.gz   stops, connections, footpaths (layout below)
  public/data/transit/net_subway.bin.gz   same layout, subway stations + subway/ferry trips only
                                   (what the browser loads until buses are switched on)
  public/data/transit/net.json     counts + service date + sources
  public/data/metrics/bus.bin.gz   per parcel: K nearest bus stops on the street
                                   network (Uint16 stop idx, then Uint8 walk ½-min)
  data/processed/parcel_bus_access.parquet

net.bin layout (little-endian, every section starts on a 4-byte boundary)
  Uint32[8]  S stops, C connections, T trips, F footpaths, t0 (s after midnight), NS subway stations, 0, 0
  Float32[S*2]  lon, lat        (stops 0..NS-1 are subway stations, same order as stations.json)
  Uint16[C] dep, Uint16[C] arr  (seconds after t0), Uint16[C] from, Uint16[C] to, Uint16[C] trip
                                 connections sorted by dep ascending
  Uint8[T]   trip mode: 0 subway, 1 bus, 2 ferry
  Uint32[S+1] footpath offsets, Uint16[F] neighbour, Uint16[F] seconds
"""
from __future__ import annotations
import gzip, io, json, sys, zipfile
from pathlib import Path
import numpy as np
import pandas as pd

ROOT = Path(__file__).parent.parent
RAW = ROOT / "data/raw/transit"
PROC = ROOT / "data/processed"
OUT = ROOT / "public/data/transit"
METRICS = ROOT / "public/data/metrics"

SERVICE_DATE = "20270113"           # an ordinary school-day Wednesday in the bus feeds' range
WEEKDAY = "wednesday"
T0 = 5 * 3600 + 30 * 60             # keep connections 05:30 – 09:15 (arrive-by 8:00–9:00, ≤ 2.5 h trips)
T1 = 9 * 3600 + 15 * 60
WALK_M_PER_MIN = 80.0
DETOUR = 1.3
FOOT_M = 320                        # walking transfers between stops ≤ ~5 min
K_BUS = 6
BUS_SEARCH_M = 1000
FEEDS = ["bx", "b", "m", "q", "si", "busco"]


def secs(s: pd.Series) -> np.ndarray:
    p = s.str.split(":", expand=True).astype(int)
    return (p[0] * 3600 + p[1] * 60 + p[2]).to_numpy()


def active_services(z: zipfile.ZipFile) -> set[str]:
    cal = pd.read_csv(z.open("calendar.txt"), dtype=str)
    on = cal[(cal[WEEKDAY] == "1") & (cal.start_date <= SERVICE_DATE) & (cal.end_date >= SERVICE_DATE)]
    ids = set(on.service_id)
    if "calendar_dates.txt" in z.namelist():
        cd = pd.read_csv(z.open("calendar_dates.txt"), dtype=str)
        cd = cd[cd.date == SERVICE_DATE]
        ids |= set(cd[cd.exception_type == "1"].service_id)
        ids -= set(cd[cd.exception_type == "2"].service_id)
    return ids


def connections(st: pd.DataFrame) -> pd.DataFrame:
    """stop_times (trip, seq, stop idx, arr s, dep s) → consecutive hops inside the window."""
    st = st.sort_values(["trip", "seq"])
    nxt = st.shift(-1)
    same = (nxt["trip"] == st["trip"]).to_numpy()
    c = pd.DataFrame({
        "trip": st["trip"].to_numpy()[same],
        "frm": st["stop"].to_numpy()[same],
        "to": nxt["stop"].to_numpy()[same].astype(np.int64),
        "dep": st["dep"].to_numpy()[same],
        "arr": nxt["arr"].to_numpy()[same].astype(np.int64),
    })
    c = c[(c.dep >= T0) & (c.arr <= T1) & (c.arr >= c.dep) & (c.frm != c.to)]
    return c


def main() -> None:
    stations = json.loads((PROC / "stations.json").read_text())
    NS = len(stations)
    lon = [s["lon"] for s in stations]
    lat = [s["lat"] for s in stations]
    stop_idx: dict[str, int] = {}
    trip_mode: list[int] = []
    conns: list[pd.DataFrame] = []

    # ── subway ──
    g = RAW / "gtfs"
    sstops = pd.read_csv(g / "stops.txt", dtype=str)
    st_by_id = {s["id"]: s["i"] for s in stations}
    parent = sstops.set_index("stop_id")["parent_station"].fillna("")
    sub_map = {sid: st_by_id.get(p or sid, st_by_id.get(sid)) for sid, p in parent.items()}
    trips = pd.read_csv(g / "trips.txt", dtype=str)
    wk = trips[trips.service_id.str.contains("Weekday")].trip_id.reset_index(drop=True)
    tid = {t: i for i, t in enumerate(wk)}
    trip_mode += [0] * len(wk)
    st = pd.read_csv(g / "stop_times.txt", dtype=str, usecols=["trip_id", "stop_id", "arrival_time", "departure_time", "stop_sequence"])
    st = st[st.trip_id.isin(tid)]
    st = pd.DataFrame({"trip": st.trip_id.map(tid).to_numpy(), "seq": st.stop_sequence.astype(int).to_numpy(),
                       "stop": st.stop_id.map(sub_map).to_numpy(), "arr": secs(st.arrival_time), "dep": secs(st.departure_time)})
    st = st.dropna(subset=["stop"]); st["stop"] = st["stop"].astype(int)
    c = connections(st); conns.append(c)
    print(f"[subway] {len(wk):,} weekday trips, {len(c):,} connections in window", flush=True)

    # ── buses ──
    for f in FEEDS:
        z = zipfile.ZipFile(RAW / "bus" / f"gtfs_{f}.zip")
        svc = active_services(z)
        stops = pd.read_csv(z.open("stops.txt"), dtype=str)
        for r in stops.itertuples():
            if r.stop_id not in stop_idx:
                stop_idx[r.stop_id] = NS + len(stop_idx)
                lon.append(float(r.stop_lon)); lat.append(float(r.stop_lat))
        trips = pd.read_csv(z.open("trips.txt"), dtype=str)
        trips = trips[trips.service_id.isin(svc)].trip_id.reset_index(drop=True)
        base = len(trip_mode)
        tid = {t: base + i for i, t in enumerate(trips)}
        trip_mode += [1] * len(trips)
        st = pd.read_csv(z.open("stop_times.txt"), dtype=str, usecols=["trip_id", "stop_id", "arrival_time", "departure_time", "stop_sequence"])
        st = st[st.trip_id.isin(tid)].dropna(subset=["arrival_time", "departure_time"])
        st = pd.DataFrame({"trip": st.trip_id.map(tid).to_numpy(), "seq": st.stop_sequence.astype(int).to_numpy(),
                           "stop": st.stop_id.map(stop_idx).to_numpy(), "arr": secs(st.arrival_time), "dep": secs(st.departure_time)})
        c = connections(st); conns.append(c)
        print(f"[bus {f}] active services {len(svc)}, trips {len(trips):,}, connections {len(c):,}", flush=True)

    # ── Staten Island Ferry: every 20 min at the peak, 25 min crossing, 3 min terminal walk each side ──
    sg = next(s["i"] for s in stations if s["name"] == "St George")
    sf = next((s["i"] for s in stations if s["name"] == "South Ferry"), None) or next(s["i"] for s in stations if "Whitehall" in s["name"])
    rows = []
    for t in range(T0, T1 - 25 * 60, 20 * 60):
        for a, b in ((sg, sf), (sf, sg)):
            rows.append({"trip": len(trip_mode), "frm": a, "to": b, "dep": t + 180, "arr": t + 180 + 25 * 60 + 180})
            trip_mode.append(2)
    conns.append(pd.DataFrame(rows))

    C = pd.concat(conns, ignore_index=True)
    # Compact trip ids to those that appear
    used = np.unique(C.trip.to_numpy())
    remap = np.full(len(trip_mode), -1, np.int64); remap[used] = np.arange(len(used))
    mode = np.array(trip_mode, np.uint8)[used]
    C["trip"] = remap[C.trip.to_numpy()]
    C = C.sort_values(["dep", "arr"], kind="stable").reset_index(drop=True)
    S, T = len(lon), len(used)
    assert S < 65535 and T < 65535, (S, T)
    print(f"[net] stops {S:,}  trips {T:,}  connections {len(C):,}  (subway {int((mode[C.trip] == 0).sum()):,}, bus {int((mode[C.trip] == 1).sum()):,})", flush=True)

    # ── footpaths: nearby stops (straight line × detour) + subway station walks + in-complex transfers ──
    from scipy.spatial import cKDTree
    LON, LAT = np.array(lon), np.array(lat)
    xy = np.c_[LON * 111320 * np.cos(np.radians(40.7)), LAT * 110540]
    fp: dict[tuple[int, int], float] = {}
    def add(a: int, b: int, s: float) -> None:
        if a == b: return
        for k in ((a, b), (b, a)):
            if s < fp.get(k, 1e9): fp[k] = s
    for a, b in cKDTree(xy).query_pairs(FOOT_M):
        add(int(a), int(b), np.hypot(*(xy[a] - xy[b])) * DETOUR / WALK_M_PER_MIN * 60)
    for a, b, m in json.loads((PROC / "station_walk.json").read_text()):
        add(a, b, m * 60)
    tr = pd.read_csv(g / "transfers.txt", dtype=str)
    for r in tr.itertuples():
        a, b = sub_map.get(r.from_stop_id), sub_map.get(r.to_stop_id)
        if a is not None and b is not None:
            add(a, b, float(r.min_transfer_time or 120))
    keys = sorted(fp)
    fa = np.array([k[0] for k in keys], np.int64)
    off = np.searchsorted(fa, np.arange(S + 1)).astype(np.uint32)
    nb = np.array([k[1] for k in keys], np.uint16)
    fs = np.array([min(65535, round(fp[k])) for k in keys], np.uint16)
    print(f"[foot] {len(keys):,} directed walking links", flush=True)

    OUT.mkdir(parents=True, exist_ok=True)
    def pack(name: str, S: int, C: pd.DataFrame, mode: np.ndarray, off: np.ndarray, nb: np.ndarray, fs: np.ndarray) -> int:
        buf = io.BytesIO()
        def w(a: np.ndarray) -> None:
            buf.write(a.tobytes())
            buf.write(b"\0" * ((-buf.tell()) % 4))
        w(np.array([S, len(C), len(mode), len(nb), T0, NS, 0, 0], np.uint32))
        w(np.c_[LON[:S], LAT[:S]].astype(np.float32).ravel())
        for col in ("dep", "arr"):
            w((C[col].to_numpy() - T0).astype(np.uint16))
        for col in ("frm", "to", "trip"):
            w(C[col].to_numpy().astype(np.uint16))
        w(mode); w(off.astype(np.uint32)); w(nb); w(fs)
        (OUT / name).write_bytes(gzip.compress(buf.getvalue(), 9))
        print(f"[out] {name} {buf.tell() / 1e6:.2f} MB raw, {(OUT / name).stat().st_size / 1e6:.2f} MB gz", flush=True)
        return buf.tell()
    pack("net.bin.gz", S, C, mode, off, nb, fs)
    # Subway-only: stations, subway + ferry trips (renumbered), station-to-station walks
    sub = C[mode[C.trip.to_numpy()] != 1].copy()
    keep = np.unique(sub.trip.to_numpy())
    rm = np.full(T, -1, np.int64); rm[keep] = np.arange(len(keep)); sub["trip"] = rm[sub.trip.to_numpy()]
    fk = [k for k in keys if k[0] < NS and k[1] < NS]
    fa2 = np.array([k[0] for k in fk], np.int64)
    pack("net_subway.bin.gz", NS, sub, mode[keep], np.searchsorted(fa2, np.arange(NS + 1)),
         np.array([k[1] for k in fk], np.uint16), np.array([min(65535, round(fp[k])) for k in fk], np.uint16))
    (OUT / "net.json").write_text(json.dumps({
        "stops": S, "subwayStations": NS, "trips": T, "connections": len(C), "footpaths": len(keys),
        "serviceDate": SERVICE_DATE, "window": [T0, T1],
        "sources": "MTA NYCT subway + MTA bus GTFS (Bronx, Brooklyn, Manhattan, Queens, Staten Island, MTA Bus Co); Staten Island Ferry modelled every 20 min",
    }))
    if "--net-only" in sys.argv:
        return

    # ── parcels → nearest bus stops on the street network ──
    import geopandas as gpd, pandana
    net = pandana.Network.from_hdf5(str(PROC / "walk_network.h5"))
    parcels = gpd.read_file(PROC / "parcels.geojson", engine="pyogrio", columns=["bbl"])
    parcels = parcels[parcels.geometry.notna()].reset_index(drop=True)
    parcels["bbl"] = pd.to_numeric(parcels["bbl"].astype(str).str.split(".").str[0], errors="coerce")
    pnodes = net.get_node_ids(parcels.geometry.x, parcels.geometry.y).values
    bus_ids = np.arange(NS, S)
    net.set_pois("bus", BUS_SEARCH_M, K_BUS, pd.Series(LON[NS:]), pd.Series(LAT[NS:]))
    nn = net.nearest_pois(BUS_SEARCH_M, "bus", num_pois=K_BUS, include_poi_ids=True).loc[pnodes].reset_index(drop=True)
    acc = pd.DataFrame({"bbl": parcels["bbl"].to_numpy()})
    for k in range(K_BUS):
        d = nn[k + 1].to_numpy(); ids = nn[f"poi{k + 1}"].to_numpy().astype(float)
        ok = (d < BUS_SEARCH_M) & ~np.isnan(ids)
        acc[f"b{k}"] = np.where(ok, bus_ids[np.nan_to_num(ids, nan=0).astype(int)], 65535).astype(np.uint16)
        acc[f"bw{k}"] = np.where(ok, np.clip(np.round(d / WALK_M_PER_MIN * 2), 0, 254), 255).astype(np.uint8)
    acc = acc.dropna(subset=["bbl"]).drop_duplicates("bbl")
    acc.to_parquet(PROC / "parcel_bus_access.parquet", index=False)

    index = np.fromfile(METRICS / "index.bin", np.float64) if (METRICS / "index.bin").exists() else \
        np.frombuffer(gzip.decompress((METRICS / "index.bin.gz").read_bytes()), np.float64)
    a = acc.set_index("bbl").reindex(index)
    stp = np.stack([a[f"b{k}"].fillna(65535).to_numpy(np.uint16) for k in range(K_BUS)], 1)
    wm = np.stack([a[f"bw{k}"].fillna(255).to_numpy(np.uint8) for k in range(K_BUS)], 1)
    (METRICS / "bus.bin.gz").write_bytes(gzip.compress(stp.tobytes() + wm.tobytes(), 9))
    print(f"[bus access] {len(index):,} parcels × {K_BUS}, {(METRICS / 'bus.bin.gz').stat().st_size / 1e6:.2f} MB gz; "
          f"median nearest stop {np.median(wm[:, 0][wm[:, 0] < 255]) / 2:.1f} min", flush=True)


if __name__ == "__main__":
    main()
