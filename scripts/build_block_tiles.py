#!/usr/bin/env python3
"""
Aggregate MapPLUTO parcel polygons into tax blocks for city-scale rendering.

Parcel tiles thin out below z14 (too many tiny shapes per tile), which made
the suitability layers patchy or blank when zoomed out. Tax blocks (BBL
borough+block, ~28k of them) are the natural next scale up: every block is
drawn, values are area-weighted from its parcels, and the map stays legible
at every zoom. The app crossfades blocks -> parcels around z14.

Output: public/data/parcels_blocks.pmtiles (layer "parcels_blocks"),
served from Vercel alongside the rest of /data.

Usage: python3 scripts/build_block_tiles.py
"""
import subprocess
import sys
from pathlib import Path

import geopandas as gpd
import numpy as np
import pandas as pd

ROOT = Path(__file__).parent.parent
SRC = ROOT / "data" / "processed" / "parcels_polygon.geojson"
OUT_GEOJSON = ROOT / "data" / "processed" / "parcels_blocks.geojson"
OUT_PMTILES = ROOT / "public" / "data" / "parcels_blocks.pmtiles"

# Percentile/score fields: area-weighted mean over parcels that have a value.
# Negative values are sentinels (park parcels, n/a) and are excluded.
MEAN_FIELDS = [
    "park_score", "floors_pct", "year_pct", "density_pct",
    "el_ela_pct", "mi_ela_pct", "hi_ela_pct", "numfloors",
]


def wmean(values: pd.Series, weights: pd.Series, positive_only=True) -> float | None:
    v = pd.to_numeric(values, errors="coerce")
    mask = v.notna() & (v >= 0 if positive_only else True)
    if not mask.any():
        return None
    w = weights[mask]
    if w.sum() <= 0:
        return float(v[mask].mean())
    return float(np.average(v[mask], weights=w))


def main() -> None:
    if "--retile" in sys.argv and OUT_GEOJSON.exists():
        # Fast path: re-join block_metrics.csv onto the existing dissolve
        blocks = gpd.read_file(OUT_GEOJSON, engine="pyogrio")
        blocks = blocks[[c for c in blocks.columns if c not in ("canopy_pct", "canopy_rank", "transit_pct", "walk_pct", "park_score", "heat_f", "cool_pct", "air_pct", "flood_future", "grocery_min", "grocery_pct", "quiet_pct")]]
        extra = pd.read_csv(ROOT / "data" / "processed" / "block_metrics.csv", dtype={"bbl": str})
        blocks = blocks.merge(extra, on="bbl", how="left")
        OUT_GEOJSON.unlink()
        blocks.to_file(OUT_GEOJSON, driver="GeoJSON", engine="pyogrio")
        return tile()

    print("[load]", SRC, flush=True)
    gdf = gpd.read_file(SRC, engine="pyogrio")
    print(f"  {len(gdf):,} parcels", flush=True)

    gdf = gdf[gdf.geometry.notna() & ~gdf.geometry.is_empty].copy()
    gdf["block"] = gdf["bbl"].astype(str).str.slice(0, 6)
    # Area in sq ft (NY State Plane Long Island) for weighting
    gdf["_area"] = gdf.geometry.to_crs(2263).area

    print("[aggregate] attributes per block", flush=True)
    rows = []
    for block, g in gdf.groupby("block", sort=False):
        a = g["_area"]
        row = {"bbl": block, "parcels": int(len(g))}
        for f in MEAN_FIELDS:
            if f in g:
                val = wmean(g[f], a)
                if val is not None:
                    row[f] = round(val, 1)
        # Block made entirely of park parcels: keep the park sentinel
        if "park_score" not in row and "park_score" in g and (pd.to_numeric(g["park_score"], errors="coerce") < 0).any():
            row["park_score"] = -1
        yb = pd.to_numeric(g.get("yearbuilt"), errors="coerce")
        ok = yb > 0
        if ok.any():
            row["yearbuilt"] = int(round(np.average(yb[ok], weights=a[ok]) if a[ok].sum() > 0 else yb[ok].mean()))
        # Density = Σunits / Σlot area (same formula the app uses per parcel)
        row["unitsres"] = float(pd.to_numeric(g.get("unitsres"), errors="coerce").fillna(0).sum())
        row["lotarea"] = float(pd.to_numeric(g.get("lotarea"), errors="coerce").fillna(0).sum())
        # Binary flood flags → share of block area in zone (0–1)
        for f in ("flood_100yr", "flood_storm"):
            v = pd.to_numeric(g.get(f), errors="coerce").fillna(0)
            row[f] = round(float((v * a).sum() / a.sum()) if a.sum() > 0 else float(v.mean()), 3)
        # Land use: dominant by area
        lu = g.get("landuse")
        if lu is not None and lu.notna().any():
            row["landuse"] = str(a.groupby(lu.fillna("")).sum().idxmax())
        rows.append(row)
    attrs = pd.DataFrame(rows).set_index("bbl")
    print(f"  {len(attrs):,} blocks", flush=True)

    print("[dissolve] geometry", flush=True)
    geom = gdf[["block", "geometry"]].dissolve(by="block")
    blocks = gpd.GeoDataFrame(attrs.join(geom, how="inner"), geometry="geometry", crs=gdf.crs)
    blocks.index.name = "bbl"
    blocks = blocks.reset_index()

    # Optional extra metrics (canopy, transit, walkability) from pack_parcel_metrics.py
    bm = ROOT / "data" / "processed" / "block_metrics.csv"
    if bm.exists():
        extra = pd.read_csv(bm, dtype={"bbl": str})
        blocks = blocks.merge(extra, on="bbl", how="left")
        print(f"  joined {len(extra.columns) - 1} extra block metrics", flush=True)
    print(f"  {len(blocks):,} block polygons", flush=True)

    OUT_GEOJSON.unlink(missing_ok=True)
    blocks.to_file(OUT_GEOJSON, driver="GeoJSON", engine="pyogrio")
    print(f"  wrote {OUT_GEOJSON} ({OUT_GEOJSON.stat().st_size/1e6:.1f} MB)", flush=True)

    tile()


def tile() -> None:
    print("[pmtiles] tippecanoe", flush=True)
    OUT_PMTILES.parent.mkdir(parents=True, exist_ok=True)
    r = subprocess.run([
        "tippecanoe", "-o", str(OUT_PMTILES), "--force",
        "-Z9", "-z14",
        "-l", "parcels_blocks",
        "--detect-shared-borders",
        "--no-feature-limit", "--no-tile-size-limit",
        "--simplification=2",
        str(OUT_GEOJSON),
    ], capture_output=True, text=True)
    if r.returncode != 0:
        print(r.stderr[-3000:], file=sys.stderr)
        sys.exit(1)
    print(f"  wrote {OUT_PMTILES} ({OUT_PMTILES.stat().st_size/1e6:.1f} MB)", flush=True)


if __name__ == "__main__":
    main()
