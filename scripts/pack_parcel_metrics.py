#!/usr/bin/env python3
"""
Pack per-parcel metrics for the browser (run after build_access.py,
build_canopy.py; commute data: build_transit_net.py).

The big parcel-polygon tiles live on R2; rather than rebuild/re-upload them
for every new metric, new per-parcel values ship as compact binaries keyed
by BBL and are applied with MapLibre feature-state (promoteId: bbl).

public/data/metrics/
  index.bin     Float64[n]  sorted BBLs (row order for every other file)
  layers.bin    Uint8[n*5]  canopy_pct, canopy_rank, transit_pct, walk_pct, park_score (v2)
                            (255 = no data), row-major
  access.bin    Uint16[n*3] nearest station indexes (65535 = none)
                Uint8[n*3]  walk minutes x2 (255 = none)
  meta.json     counts, field order, provenance
Also adds block means of the same fields to parcels_blocks (rebuild tiles).
"""
import json
from pathlib import Path
import numpy as np
import pandas as pd

ROOT = Path(__file__).parent.parent
PROC = ROOT / "data/processed"
OUT = ROOT / "public/data/metrics"
K = 3

acc = pd.read_parquet(PROC / "parcel_access.parquet")
can = pd.read_parquet(PROC / "parcel_canopy.parquet")
pk = pd.read_parquet(PROC / "parcel_park_v2.parquet", columns=["bbl", "park_v2"]).rename(columns={"park_v2": "park_score"})
pk.loc[pk.park_score < 0, "park_score"] = np.nan   # park parcels: excluded
env = pd.read_parquet(PROC / "parcel_env.parquet", columns=["bbl", "heat_f", "cool_pct", "air_pct", "flood_future"])
df = acc.merge(can, on="bbl", how="left").merge(pk, on="bbl", how="left").merge(env, on="bbl", how="left").merge(pd.read_parquet(PROC / "parcel_noise_grocery.parquet", columns=["bbl", "grocery_min", "grocery_pct", "quiet_pct"]), on="bbl", how="left")
df["bbl_n"] = pd.to_numeric(df["bbl"], errors="coerce")
df = df.dropna(subset=["bbl_n"]).drop_duplicates("bbl_n").sort_values("bbl_n").reset_index(drop=True)
n = len(df)
print("parcels", n)

def u8(s):
    v = pd.to_numeric(s, errors="coerce").astype("float64")
    return np.where(v.isna(), 255, np.clip(np.round(v), 0, 254)).astype(np.uint8)

OUT.mkdir(parents=True, exist_ok=True)
df["bbl_n"].to_numpy(np.float64).tofile(OUT / "index.bin")
fields = ["canopy_pct", "canopy_rank", "transit_pct", "walk_pct", "park_score", "heat_f", "cool_pct", "air_pct", "flood_future", "grocery_min", "grocery_pct", "quiet_pct"]
np.stack([u8(df[f]) for f in fields], axis=1).tofile(OUT / "layers.bin")

st = np.stack([df[f"st{k}"].to_numpy() for k in range(K)], axis=1)
wm = np.stack([df[f"wm{k}"].to_numpy() for k in range(K)], axis=1)
st16 = np.where(st >= 0, st, 65535).astype(np.uint16)
wm8 = np.where(wm >= 0, np.clip(np.round(wm * 2), 0, 254), 255).astype(np.uint8)
with open(OUT / "access.bin", "wb") as fh:
    fh.write(st16.tobytes()); fh.write(wm8.tobytes())

(OUT / "meta.json").write_text(json.dumps({
    "count": n, "layers": fields, "stationsPerParcel": K,
    "walkMetersPerMinute": 80,
    "sources": {
        "canopy": "NYC Land Cover 2021 (6 in), The Nature Conservancy / UVM SAL, zenodo 14053441",
        "transit": "MTA NYCT subway GTFS (weekday 7-10am)",
        "walk": "OpenStreetMap pedestrian network + destinations",
    },
}))
for f in ["index.bin", "layers.bin", "access.bin"]:
    print(f, round((OUT / f).stat().st_size / 1e6, 2), "MB")

# Block means for the block-scale tiles
df["block"] = df["bbl"].str.slice(0, 6)
blk = df.groupby("block")[fields].mean().round(1).reset_index().rename(columns={"block": "bbl"})
blk.to_csv(PROC / "block_metrics.csv", index=False)
print("blocks", len(blk))
