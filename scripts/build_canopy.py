#!/usr/bin/env python3
"""
Tree canopy around each parcel.

Source: NYC 2021 land cover, 6-inch, The Nature Conservancy / UVM SAL
(zenodo.org/records/14053441). Class 1 = tree canopy (crowns > 8 ft).

Reads the raster's 8 ft overview (each cell a sample of the 6 in data —
over a 200 m window that is ~6,700 samples, so the canopy share is stable),
takes the share of canopy cells in a 200 m x 200 m window centred on each
cell, and samples it at every parcel. Output: canopy_pct (share 0–100) and
canopy_rank (percentile) in data/processed/parcel_canopy.parquet.
"""
from pathlib import Path
import geopandas as gpd
import numpy as np
import pandas as pd
import rasterio
from rasterio.enums import Resampling
from scipy.ndimage import uniform_filter

ROOT = Path(__file__).parent.parent
SRC = ROOT / "data/raw/canopy/landcover_nyc_2021_6in.tif"
PROC = ROOT / "data/processed"
FACTOR = 16                      # 0.5 ft * 16 = 8 ft cells
WINDOW_FT = 656                  # 200 m

with rasterio.open(SRC) as ds:
    h, w = ds.height // FACTOR, ds.width // FACTOR
    print(f"[read] {w}x{h} @ {ds.res[0]*FACTOR} ft", flush=True)
    lc = ds.read(1, out_shape=(h, w), resampling=Resampling.nearest)
    transform = ds.transform * ds.transform.scale(ds.width / w, ds.height / h)
    crs = ds.crs

valid = lc != 0
canopy = (lc == 1).astype(np.float32)
del lc
size = int(round(WINDOW_FT / (0.5 * FACTOR)))
print(f"[filter] window {size} cells", flush=True)
num = uniform_filter(canopy, size=size, mode="constant")
den = uniform_filter(valid.astype(np.float32), size=size, mode="constant")
share = np.where(den > 0.05, num / np.maximum(den, 1e-6), np.nan)   # share of land (excl. nodata)
del num, den, canopy

print("[sample] parcels", flush=True)
p = gpd.read_file(PROC / "parcels.geojson", engine="pyogrio", columns=["bbl", "park_score"]).to_crs(crs)
p["bbl"] = p["bbl"].astype(str).str.split(".").str[0]
inv = ~transform
cols, rows = inv * (p.geometry.x.values, p.geometry.y.values)
r = np.clip(rows.astype(int), 0, share.shape[0] - 1)
c = np.clip(cols.astype(int), 0, share.shape[1] - 1)
v = share[r, c] * 100
# Park/open-space parcels ARE the canopy, not beneficiaries of it: leave them
# unscored and out of the ranking (same as Park Access). Their trees still
# count in the 200 m window of every neighbouring parcel.
is_park = pd.to_numeric(p["park_score"], errors="coerce").fillna(0).values < 0
v = np.where(is_park, np.nan, v)
print(f"  park parcels excluded: {is_park.sum():,}", flush=True)
out = pd.DataFrame({"bbl": p["bbl"], "canopy_pct": np.round(v, 1)})
out["canopy_rank"] = (out["canopy_pct"].rank(pct=True) * 100).round(1)
out.to_parquet(PROC / "parcel_canopy.parquet", index=False)
print(out.describe().round(1))
