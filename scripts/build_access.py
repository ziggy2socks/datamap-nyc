#!/usr/bin/env python3
"""
Walking-network access metrics per parcel (run in .venv-analysis).

Builds the OSM pedestrian network for NYC once, then for every MapPLUTO
parcel (856k) computes on real streets:
  * walk minutes to the 5 nearest subway stations   -> travel-time tool
  * transit access  (AM-peak frequency within walk)  -> layer transit_pct
  * walkability     (destinations + street grid + transit within 10 min)
                                                     -> layer walk_pct
Outputs (data/processed/): parcel_access.parquet, stations.json, station_walk.json
"""
from __future__ import annotations
import json
from pathlib import Path
import geopandas as gpd
import numpy as np
import pandana
import pandas as pd
from pyrosm import OSM
from scipy.spatial import cKDTree

ROOT = Path(__file__).parent.parent
RAW = ROOT / "data" / "raw"
PROC = ROOT / "data" / "processed"
GTFS = RAW / "transit" / "gtfs"
NET_H5 = PROC / "walk_network.h5"
WALK_M_PER_MIN = 80.0          # 4.8 km/h
NYC_BBOX = [-74.2591, 40.4774, -73.7004, 40.9176]
K_STATIONS = 5
STATION_SEARCH_M = 3000
WALK_RADIUS_M = 800            # 10-minute walk


def pct(x) -> pd.Series:
    return (pd.Series(x).rank(pct=True, method="average") * 100).round(1)


def load_network() -> pandana.Network:
    if NET_H5.exists():
        print("[net] cached", flush=True)
        return pandana.Network.from_hdf5(str(NET_H5))
    print("[net] parsing OSM walking network…", flush=True)
    osm = OSM(str(RAW / "osm" / "nyc.osm.pbf"), bounding_box=NYC_BBOX)
    nodes, edges = osm.get_network(network_type="walking", nodes=True)
    edges = edges[["u", "v", "length"]].dropna()
    nodes = nodes.set_index("id")
    net = pandana.Network(nodes["lon"], nodes["lat"], edges["u"], edges["v"], edges[["length"]], twoway=True)
    net.save_hdf5(str(NET_H5))
    print(f"[net] {len(nodes):,} nodes, {len(edges):,} edges", flush=True)
    return net


def load_stations() -> pd.DataFrame:
    stops = pd.read_csv(GTFS / "stops.txt", dtype=str)
    parents = stops[stops["location_type"] == "1"].copy().reset_index(drop=True)
    parents["lat"] = parents["stop_lat"].astype(float)
    parents["lon"] = parents["stop_lon"].astype(float)
    trips = pd.read_csv(GTFS / "trips.txt", dtype=str)
    wk = set(trips.loc[trips["service_id"].str.contains("Weekday"), "trip_id"])
    st = pd.read_csv(GTFS / "stop_times.txt", dtype=str, usecols=["trip_id", "stop_id", "departure_time"])
    st = st[st["trip_id"].isin(wk)]
    h = st["departure_time"].str.slice(0, 2).astype(int)
    st = st[(h >= 7) & (h < 10)]
    par = stops.set_index("stop_id")["parent_station"]
    st["parent"] = st["stop_id"].map(par).fillna(st["stop_id"])
    tph = st.groupby("parent").size() / 3.0
    parents["tph"] = parents["stop_id"].map(tph).fillna(0.0)
    return parents


def main() -> None:
    net = load_network()
    print("[parcels] loading…", flush=True)
    parcels = gpd.read_file(PROC / "parcels.geojson", engine="pyogrio", columns=["bbl"])
    parcels = parcels[parcels.geometry.notna()].reset_index(drop=True)
    parcels["bbl"] = parcels["bbl"].astype(str).str.split(".").str[0]
    print(f"  {len(parcels):,}", flush=True)
    stations = load_stations()
    print(f"[stations] {len(stations)}", flush=True)

    pnodes = net.get_node_ids(parcels.geometry.x, parcels.geometry.y).values

    net.set_pois("station", STATION_SEARCH_M, K_STATIONS, stations["lon"], stations["lat"])
    nn = net.nearest_pois(STATION_SEARCH_M, "station", num_pois=K_STATIONS, include_poi_ids=True)
    nn = nn.loc[pnodes].reset_index(drop=True)
    out = pd.DataFrame({"bbl": parcels["bbl"].values})
    for k in range(K_STATIONS):
        d = nn[k + 1].values
        ids = nn[f"poi{k + 1}"].values
        ok = (d < STATION_SEARCH_M) & ~np.isnan(ids.astype(float))
        out[f"st{k}"] = np.where(ok, np.nan_to_num(ids.astype(float), nan=-1), -1).astype(np.int32)
        out[f"wm{k}"] = np.where(ok, np.round(d / WALK_M_PER_MIN, 1), -1.0).astype(np.float32)

    # transit access: Σ AM-peak trains/hour · exp(-walk_min/5)
    tph = stations["tph"].values
    score = np.zeros(len(out))
    for k in range(K_STATIONS):
        ids, wm = out[f"st{k}"].values, out[f"wm{k}"].values
        ok = ids >= 0
        score[ok] += tph[ids[ok]] * np.exp(-wm[ok] / 5.0)
    out["transit_raw"] = score.round(3)
    out["transit_pct"] = pct(score).values

    print("[walk] OSM destinations…", flush=True)
    osm = OSM(str(RAW / "osm" / "nyc.osm.pbf"), bounding_box=NYC_BBOX)
    pois = osm.get_pois(custom_filter={"amenity": True, "shop": True, "leisure": ["park", "playground"]})
    pois = pois[pois.geometry.notna()].copy()
    rp = pois.geometry.representative_point()
    print(f"  {len(pois):,} destinations", flush=True)
    net.set(net.get_node_ids(rp.x, rp.y), name="dest")
    dest = net.aggregate(WALK_RADIUS_M, type="count", decay="linear", name="dest")
    deg = pd.Series(np.concatenate([net.edges_df["from"].values, net.edges_df["to"].values])).value_counts()
    inter = deg[deg >= 3].index.values
    net.set(pd.Series(inter), name="inter")
    ints = net.aggregate(WALK_RADIUS_M, type="count", decay="flat", name="inter")
    d = dest.loc[pnodes].values
    i = ints.loc[pnodes].values
    comp = (pct(np.log1p(d)).values + pct(i).values + out["transit_pct"].values) / 3.0
    out["walk_raw"] = np.round(comp, 2)
    out["walk_pct"] = pct(comp).values
    out["dest_800m"] = np.round(d, 1)
    out["inter_800m"] = i.astype(int)
    out.to_parquet(PROC / "parcel_access.parquet", index=False)
    print(out[["transit_pct", "walk_pct", "wm0", "dest_800m", "inter_800m"]].describe().round(1), flush=True)

    snode = net.get_node_ids(stations["lon"], stations["lat"]).values
    xy = np.c_[stations["lon"].values * 0.7583, stations["lat"].values] * 111_320
    pairs = np.array(sorted(cKDTree(xy).query_pairs(1200)))
    dist = net.shortest_path_lengths(snode[pairs[:, 0]], snode[pairs[:, 1]])
    walk = [[int(a), int(b), round(m / WALK_M_PER_MIN, 1)] for (a, b), m in zip(pairs, dist) if m / WALK_M_PER_MIN <= 10]
    (PROC / "stations.json").write_text(json.dumps([
        {"i": int(k), "id": r.stop_id, "name": r.stop_name, "lat": r.lat, "lon": r.lon, "tph": round(float(r.tph), 1)}
        for k, r in stations.iterrows()]))
    (PROC / "station_walk.json").write_text(json.dumps(walk))
    print(f"[done] {len(walk)} station walk links", flush=True)


if __name__ == "__main__":
    main()
