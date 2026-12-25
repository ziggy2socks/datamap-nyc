#!/usr/bin/env python3
"""
Environment layers per parcel: summer heat, air quality, future floodplains.

Heat   — Landsat 8/9 Collection 2 Level-2 surface temperature (band ST_B10,
         30 m resampled from 100 m TIRS), June–August 2021–2025, clouds and
         shadows masked from QA_PIXEL, per-pixel MEDIAN across scenes.
         Source: USGS via Microsoft Planetary Computer.
         -> heat_f (median summer surface °F), cool_pct (percentile, cooler = higher)
Air    — NYC Community Air Survey (NYCCAS) annual-average rasters, year 16
         (Dec 2023–Nov 2024), 300 m: PM2.5 (µg/m³) and NO2 (ppb).
         -> pm25, no2, air_pct (percentile of the mean of the two z-scores, cleaner = higher)
Flood  — NYC Sea Level Rise Maps: 2050s and 2080s 100-year floodplains (NPCC),
         plus today's FEMA 100-yr flag already on the parcel.
         -> flood_future: 0 outside, 1 = in by 2080s, 2 = in by 2050s, 3 = in today
Output: data/processed/parcel_env.parquet
"""
from pathlib import Path
import numpy as np, pandas as pd, geopandas as gpd, rasterio
from rasterio.warp import reproject, Resampling
from rasterio.transform import from_origin

ROOT = Path(__file__).parent.parent
RAW, PROC = ROOT / "data/raw/env", ROOT / "data/processed"
BBOX = [-74.2591, 40.4774, -73.7004, 40.9176]
CRS = "EPSG:32618"

parcels = gpd.read_file(PROC / "parcels.geojson", engine="pyogrio", columns=["bbl", "park_score", "flood_100yr"])
parcels = parcels[parcels.geometry.notna()].reset_index(drop=True)
out = pd.DataFrame({"bbl": parcels["bbl"].astype(str).str.split(".").str[0]})
P = parcels.to_crs(CRS); px, py = P.geometry.x.values, P.geometry.y.values

def pct(v, higher_is_better=True):
    s = pd.Series(v if higher_is_better else -v)
    return (s.rank(pct=True) * 100).round(1).values

# ── Heat ───────────────────────────────────────────────────────
def build_heat():
    cache = PROC / "summer_lst_median.tif"
    if not cache.exists():
        import pystac_client, planetary_computer
        cat = pystac_client.Client.open("https://planetarycomputer.microsoft.com/api/stac/v1",
                                        modifier=planetary_computer.sign_inplace)
        items = []
        for y in range(2021, 2026):
            items += list(cat.search(collections=["landsat-c2-l2"], bbox=BBOX,
                                     datetime=f"{y}-06-01/{y}-08-31",
                                     query={"eo:cloud_cover": {"lt": 25}, "platform": {"in": ["landsat-8", "landsat-9"]}}).items())
        print(f"[heat] {len(items)} scenes", flush=True)
        x0, y0 = 563000, 4482000; W, H = 1600, 1650; res = 30.0   # covers NYC in UTM18N
        dst_t = from_origin(x0, y0 + H * res, res, res)
        stack = []
        for it in items:
            try:
                st = np.full((H, W), np.nan, np.float32); qa = np.zeros((H, W), np.float32)
                with rasterio.open(it.assets["lwir11"].href) as s:
                    reproject(rasterio.band(s, 1), st, src_nodata=0, dst_transform=dst_t, dst_crs=CRS, dst_nodata=np.nan, resampling=Resampling.bilinear)
                with rasterio.open(it.assets["qa_pixel"].href) as s:
                    reproject(rasterio.band(s, 1), qa, dst_transform=dst_t, dst_crs=CRS, resampling=Resampling.nearest)
                q = qa.astype(np.uint16)
                bad = ((q >> 3) & 1) | ((q >> 4) & 1) | ((q >> 1) & 1) | ((q >> 7) & 1 == 1)   # cloud, shadow, dilated cloud, water
                k = st * 0.00341802 + 149.0
                k[bad.astype(bool)] = np.nan
                f = (k - 273.15) * 9 / 5 + 32
                f[(f < 40) | (f > 160)] = np.nan
                if np.isfinite(f).mean() > 0.2:
                    stack.append(f)
                    print(f"  ok {it.id} valid={np.isfinite(f).mean():.0%}", flush=True)
            except Exception as e:
                print("  skip", it.id, e, flush=True)
        med = np.nanmedian(np.stack(stack), axis=0).astype(np.float32)
        with rasterio.open(cache, "w", driver="GTiff", width=W, height=H, count=1, dtype="float32", crs=CRS, transform=dst_t, nodata=np.nan, compress="deflate") as d:
            d.write(med, 1)
        print(f"[heat] median of {len(stack)} scenes", flush=True)
    with rasterio.open(cache) as d:
        a = d.read(1); inv = ~d.transform
    c, r = inv * (px, py)
    r = np.clip(r.astype(int), 0, a.shape[0] - 1); c = np.clip(c.astype(int), 0, a.shape[1] - 1)
    v = a[r, c]
    out["heat_f"] = np.round(v, 1)
    out["cool_pct"] = np.where(np.isfinite(v), pct(np.nan_to_num(v, nan=np.nanmedian(v)), higher_is_better=False), np.nan)

# ── Air ────────────────────────────────────────────────────────
def sample_raster(path):
    with rasterio.open(path) as d:
        pts = parcels.to_crs(d.crs)
        vals = np.array([x[0] for x in d.sample(zip(pts.geometry.x, pts.geometry.y))], dtype=np.float64)
        if d.nodata is not None: vals[vals == d.nodata] = np.nan
    vals[vals < -1e30] = np.nan
    return vals

def build_air():
    pm = sample_raster(RAW / "nyccas/aa16_pm300m"); no2 = sample_raster(RAW / "nyccas/aa16_no2300m")
    out["pm25"] = np.round(pm, 2); out["no2"] = np.round(no2, 1)
    z = ((pm - np.nanmean(pm)) / np.nanstd(pm) + (no2 - np.nanmean(no2)) / np.nanstd(no2)) / 2
    out["air_pct"] = np.where(np.isfinite(z), pct(np.nan_to_num(z, nan=np.nanmedian(z)), higher_is_better=False), np.nan)

# ── Future floodplains ────────────────────────────────────────
def build_flood():
    pts = parcels[["geometry"]].copy()
    flag = {}
    for tag, f in [("2050", "fp_27ya-gqtm.geojson"), ("2080", "fp_ek8y-fsqz.geojson")]:
        fp = gpd.read_file(RAW / f)[["geometry"]].to_crs(pts.crs)
        fp["geometry"] = fp.geometry.buffer(0)
        hit = gpd.sjoin(pts, fp, predicate="within", how="left")
        flag[tag] = ~hit.groupby(level=0)["index_right"].first().isna()
        print(f"[flood] {tag}: {int(flag[tag].sum()):,} parcels", flush=True)
    today = pd.to_numeric(parcels["flood_100yr"], errors="coerce").fillna(0).values == 1
    lvl = np.zeros(len(parcels), np.int8)
    lvl[flag["2080"].values] = 1; lvl[flag["2050"].values] = 2; lvl[today] = 3
    out["flood_future"] = lvl

build_air(); build_flood(); build_heat()
out.to_parquet(PROC / "parcel_env.parquet", index=False)
print(out.describe().round(1))
print(out.flood_future.value_counts())
