#!/usr/bin/env python3
"""
Park access v2 — corrects two biases in the v1 gravity model (rescore_parks.py):

 1. v1 placed a sample every 15 m along each park edge and gave EVERY sample the
    park's full acreage, so a park's pull scaled with acres x perimeter. Long
    ribbon parks (Hudson River Park, Riverside, greenways) were massively
    overweighted. v2 spreads each park's acreage evenly over its edge samples,
    so total pull = acreage, discounted by distance.
 2. v1 used the listed 'acres' attribute (Hudson River Park: 550, mostly water).
    v2 uses measured land area of the polygon.
 Also drops highways/parkways listed as open space.

score_raw = sum over edge samples ( acres_i / n_i ) / (dist + 50 m)^2 within 1 mile
Computed on a 25 m grid by FFT convolution, sampled at each parcel; then
percentile-ranked (parks themselves excluded, as before).
Output: data/processed/parcel_park_v2.parquet  (bbl, park_v2)
"""
from pathlib import Path
import numpy as np, pandas as pd, geopandas as gpd
from scipy.signal import fftconvolve

ROOT = Path(__file__).parent.parent
PROC = ROOT / "data/processed"
CELL = 25.0            # m
RADIUS = 1609.34
DAMP = 50.0
SPACING = 15.0
NOT_PARK = r"Parkway|Expressway|Highway|Hwy|Drive$|Bridge"

parks = gpd.read_file(PROC / "open_spaces_merged.geojson").to_crs(32618)
parks = parks[~parks["name"].astype(str).str.contains(NOT_PARK, case=False, regex=True)]
parks = parks[parks.geometry.notna() & ~parks.geometry.is_empty].copy()
parks["acres_land"] = parks.geometry.area / 4046.86
print("parks", len(parks), "total acres", round(parks.acres_land.sum()))

xs, ys, ws = [], [], []
for geom, ac in zip(parks.geometry, parks.acres_land):
    if ac <= 0: continue
    bnd = geom.boundary
    L = bnd.length
    n = max(1, int(L / SPACING))
    pts = [bnd.interpolate(i * L / n) for i in range(n)]
    for p in pts:
        xs.append(p.x); ys.append(p.y); ws.append(ac / n)
xs, ys, ws = map(np.asarray, (xs, ys, ws))
print("edge samples", len(xs))

parcels = gpd.read_file(PROC / "parcels.geojson", engine="pyogrio", columns=["bbl", "park_score"]).to_crs(32618)
px, py_ = parcels.geometry.x.values, parcels.geometry.y.values
pad = RADIUS + 200
x0, y0 = min(px.min(), xs.min()) - pad, min(py_.min(), ys.min()) - pad
x1, y1 = max(px.max(), xs.max()) + pad, max(py_.max(), ys.max()) + pad
W, H = int((x1 - x0) / CELL) + 1, int((y1 - y0) / CELL) + 1
grid = np.zeros((H, W), np.float64)
np.add.at(grid, (((ys - y0) / CELL).astype(int), ((xs - x0) / CELL).astype(int)), ws)
k = int(RADIUS / CELL)
yy, xx = np.mgrid[-k:k + 1, -k:k + 1] * CELL
d = np.hypot(xx, yy)
kern = np.where(d <= RADIUS, 1.0 / (d + DAMP) ** 2, 0.0)
print("grid", grid.shape, "kernel", kern.shape)
field = fftconvolve(grid, kern, mode="same")

raw = field[((py_ - y0) / CELL).astype(int), ((px - x0) / CELL).astype(int)]
old = pd.to_numeric(parcels["park_score"], errors="coerce").values
excluded = old < 0
pct = np.full(len(raw), -1.0)
valid = ~excluded
pct[valid] = (pd.Series(raw[valid]).rank(pct=True, method="max").values * 100).round(1)
out = pd.DataFrame({"bbl": parcels["bbl"].astype(str).str.split(".").str[0], "park_v2": pct,
                    "park_v1": np.where(excluded, -1, old * (100 if np.nanmax(old) <= 1.01 else 1)),
                    "x": px, "y": py_})
out.to_parquet(PROC / "parcel_park_v2.parquet", index=False)
print(out[["park_v1", "park_v2"]].describe().round(1))
