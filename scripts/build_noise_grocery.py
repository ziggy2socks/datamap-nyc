#!/usr/bin/env python3
"""
Noise + grocery layers per parcel.

Groceries — OpenStreetMap shop=supermarket (+ shop=greengrocer / grocery with
  a name, excluding convenience stores and bodegas) in the five boroughs, via
  Overpass. Network walking time (pandana, same walk graph as Walkability) to
  the nearest one, 80 m/min.   -> grocery_min, grocery_pct (closer = higher)
Noise — two parts, each standardised then averaged, percentile-ranked so
  QUIETER = higher:
  (a) 311 noise complaints, Dec 2024–Nov 2025, all 'Noise*' complaint types,
      counted on a ~110 m grid server-side, then kernel-smoothed (200 m);
  (b) traffic/rail noise exposure: inverse distance to OSM motorways/trunk
      roads and elevated rail, decaying over ~300 m.
  -> noise_311 (complaints / yr within ~200 m), quiet_pct
Output: data/processed/parcel_noise_grocery.parquet
"""
from pathlib import Path
import json, urllib.request, urllib.parse
import numpy as np, pandas as pd, geopandas as gpd
from scipy.ndimage import gaussian_filter
from scipy.spatial import cKDTree
from shapely.geometry import LineString

ROOT = Path(__file__).parent.parent
PROC, RAW = ROOT / "data/processed", ROOT / "data/raw/env"
NYC = "(40.477,-74.26,40.918,-73.70)"

def overpass(q, cache):
    p = RAW / cache
    if not p.exists():
        d = urllib.parse.urlencode({"data": q}).encode()
        req = urllib.request.Request("https://overpass-api.de/api/interpreter", data=d, headers={"User-Agent": "datamap.nyc"})
        p.write_bytes(urllib.request.urlopen(req, timeout=600).read())
    return json.loads(p.read_text())

parcels = gpd.read_file(PROC / "parcels.geojson", engine="pyogrio", columns=["bbl"])
parcels = parcels[parcels.geometry.notna()].reset_index(drop=True)
out = pd.DataFrame({"bbl": parcels["bbl"].astype(str).str.split(".").str[0]})
lon, lat = parcels.geometry.x.values, parcels.geometry.y.values
P = parcels.to_crs(32618); px, py = P.geometry.x.values, P.geometry.y.values
boundary = gpd.GeoDataFrame(geometry=[gpd.read_file(ROOT / "src/nyc_boundary.json").geometry.iloc[0]], crs=4326)

def pct(v, higher_is_better=True):
    s = pd.Series(v if higher_is_better else -v)
    return (s.rank(pct=True) * 100).round(1).values

# ── Groceries ─────────────────────────────────────────────────
g = overpass(f'[out:json][timeout:300];(nwr["shop"="supermarket"]{NYC};nwr["shop"~"^(greengrocer|grocery)$"]["name"]{NYC};);out center;', "osm_grocery.json")
pts = []
for e in g["elements"]:
    c = e if e["type"] == "node" else e.get("center")
    if c: pts.append((c["lon"], c["lat"], e.get("tags", {}).get("name", "")))
gro = gpd.GeoDataFrame(pd.DataFrame(pts, columns=["lon", "lat", "name"]), geometry=gpd.points_from_xy([p[0] for p in pts], [p[1] for p in pts]), crs=4326)
gro = gpd.sjoin(gro, boundary, predicate="within").drop(columns="index_right")
print("[grocery] stores in NYC:", len(gro), flush=True)
import pandana
net = pandana.Network.from_hdf5(str(PROC / "walk_network.h5"))
net.set_pois("grocery", 3000, 1, gro["lon"].values, gro["lat"].values)
nodes = net.get_node_ids(lon, lat)
nn = net.nearest_pois(3000, "grocery", num_pois=1)
d = nn[1].reindex(nodes.values).values
mins = np.round(d / 80.0, 1)
out["grocery_min"] = np.where(d < 3000, mins, 40.0)
out["grocery_pct"] = pct(out["grocery_min"].values, higher_is_better=False)

# ── Noise: 311 ────────────────────────────────────────────────
cache = RAW / "noise_311_grid.json"
if not cache.exists():
    q = {"$select": "round(latitude,3) as la, round(longitude,3) as lo, count(*) as n",
         "$where": "starts_with(complaint_type,'Noise') AND created_date >= '2024-12-01T00:00:00' AND created_date < '2025-12-01T00:00:00' AND latitude IS NOT NULL",
         "$group": "la, lo", "$limit": "500000"}
    url = "https://data.cityofnewyork.us/resource/erm2-nwe9.json?" + urllib.parse.urlencode(q)
    cache.write_bytes(urllib.request.urlopen(url, timeout=900).read())
rows = pd.DataFrame(json.loads(cache.read_text())).astype(float)
print("[noise] grid cells", len(rows), "complaints", int(rows.n.sum()), flush=True)
la0, lo0, step = 40.47, -74.27, 0.001
H, W = int((40.93 - la0) / step) + 1, int((-73.69 - lo0) / step) + 1
grid = np.zeros((H, W))
r = np.clip(np.round((rows.la - la0) / step).astype(int), 0, H - 1); c = np.clip(np.round((rows.lo - lo0) / step).astype(int), 0, W - 1)
np.add.at(grid, (r, c), rows.n.values)
sm = gaussian_filter(grid, sigma=1.8) * (2 * np.pi * 1.8 ** 2)   # ~200 m kernel, keeps counts comparable
n311 = sm[np.clip(np.round((lat - la0) / step).astype(int), 0, H - 1), np.clip(np.round((lon - lo0) / step).astype(int), 0, W - 1)]
out["noise_311"] = np.round(n311, 0)

# ── Noise: highways / elevated rail ───────────────────────────
o = overpass(f'[out:json][timeout:300];(way["highway"~"^(motorway|trunk)$"]{NYC};way["railway"="subway"]["bridge"="yes"]{NYC};way["railway"="rail"]["bridge"="yes"]{NYC};way["railway"="subway"]["layer"~"^[1-9]"]{NYC};);out geom;', "osm_noise_lines.json")
seg = []
for e in o["elements"]:
    geom = e.get("geometry")
    if geom and len(geom) > 1: seg.append(LineString([(p["lon"], p["lat"]) for p in geom]))
lines = gpd.GeoSeries(seg, crs=4326).to_crs(32618)
samp = np.vstack([np.array([l.interpolate(t).coords[0] for t in np.arange(0, l.length, 20.0)] or [l.coords[0]]) for l in lines])
dist, _ = cKDTree(samp).query(np.c_[px, py], k=1)
expo = np.exp(-dist / 150.0)            # ~1 at the road, ~0.13 at 300 m
out["traffic_dist_m"] = np.round(dist, 0)
z = lambda v: (v - np.mean(v)) / np.std(v)
loud = (z(np.log1p(n311)) + z(expo)) / 2
out["quiet_pct"] = pct(loud, higher_is_better=False)

out.to_parquet(PROC / "parcel_noise_grocery.parquet", index=False)
print(out.describe().round(1))
