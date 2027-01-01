#!/usr/bin/env python3
"""
Build the data for /find, the NYC place-finder quiz (after Genius Loci's /find).

One row per tax block (~28.8k), the unit the quiz ranks and the map paints
(parcels_blocks tiles, promoteId = block bbl). Everything is already on disk:

  data/processed/parcels_blocks.geojson   block means of every parcel layer
  data/processed/parcel_access.parquet    nearest stations + walk minutes per parcel
  public/data/transit/*                   stations, station-to-station typical minutes
  data/raw/nta/nta2020.geojson            NYC DCP 2020 Neighborhood Tabulation Areas
                                          (NYC Open Data 9nt8-h7nd)
  ../genius-loci/data/raw/acs_*.dat       ACS 2020–24 5-year, block groups (+ tract fallback)
  ../genius-loci/data/nat/raw/bg/tl_2024_36_bg  TIGER 2024 block groups, New York

Output: public/data/quiz/blocks.json.gz — columnar, one byte per field per
block (255 = no value), with the scale for each field in `fields`.
  value = code * k + off   (see FIELDS below)
"""
import gzip
import json
from pathlib import Path

import geopandas as gpd
import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parent.parent
PROC = ROOT / "data/processed"
GL = ROOT.parent / "genius-loci/data"
OUT = ROOT / "public/data/quiz"

# ── blocks ─────────────────────────────────────────────────────────────────
blocks = gpd.read_file(PROC / "parcels_blocks.geojson")
blocks["block"] = pd.to_numeric(blocks["bbl"]).astype(np.int64)
pts = blocks.to_crs(2263).representative_point()           # NY State Plane (ft)
pts_ll = gpd.GeoSeries(pts, crs=2263).to_crs(4326)
blocks["lat"], blocks["lon"] = pts_ll.y.to_numpy(), pts_ll.x.to_numpy()
blocks["area_acres"] = blocks.to_crs(2263).area / 43560
print("blocks", len(blocks))

# ── neighbourhood (NTA 2020) ───────────────────────────────────────────────
nta = gpd.read_file(ROOT / "data/raw/nta/nta2020.geojson").to_crs(2263)
pt_gdf = gpd.GeoDataFrame({"i": np.arange(len(blocks))}, geometry=pts.values, crs=2263)
j = gpd.sjoin(pt_gdf, nta[["ntaname", "boroname", "ntatype", "geometry"]], how="left", predicate="within").drop_duplicates("i").set_index("i")
miss = j["ntaname"].isna()
if miss.any():   # on a boundary or in the water: nearest NTA
    near = gpd.sjoin_nearest(pt_gdf[miss.to_numpy()], nta[["ntaname", "boroname", "ntatype", "geometry"]], how="left").drop_duplicates("i").set_index("i")
    j.loc[near.index, ["ntaname", "boroname", "ntatype"]] = near[["ntaname", "boroname", "ntatype"]]
blocks["nta"], blocks["boro"], blocks["ntatype"] = j["ntaname"].to_numpy(), j["boroname"].to_numpy(), j["ntatype"].to_numpy()
print("nta missing", int(blocks["nta"].isna().sum()))

# ── ACS 2020–24 by block group (tract where suppressed) ────────────────────
def read_acs(t):
    df = pd.read_csv(GL / f"raw/acs_{t}.dat", sep="|", dtype={"GEO_ID": str}, low_memory=False)
    df = df[df.GEO_ID.str.startswith(("1500000US36", "1400000US36"))].set_index("GEO_ID").apply(pd.to_numeric, errors="coerce")
    return df.where(df > -1e8)
t = {k: read_acs(k) for k in ["b25064", "b25077", "b01002", "b15003", "b01003"]}
acs = pd.DataFrame(index=t["b25064"].index)
acs["rent"] = t["b25064"].B25064_E001
acs["home"] = t["b25077"].B25077_E001
acs["age"] = t["b01002"].B01002_E001
ed = t["b15003"]; den = ed.B15003_E001.where(ed.B15003_E001 > 0)
acs["degree"] = 100 * ed[[f"B15003_E0{i}" for i in (22, 23, 24, 25)]].sum(axis=1) / den
acs["pop"] = t["b01003"].B01003_E001
bg = gpd.read_file(f"zip://{GL}/nat/raw/bg/tl_2024_36_bg.zip")
bg = bg[bg.COUNTYFP.isin(["005", "047", "061", "081", "085"])].to_crs(2263)
jb = gpd.sjoin(pt_gdf, bg[["GEOID", "geometry"]], how="left", predicate="within").drop_duplicates("i").set_index("i")
miss = jb["GEOID"].isna()
if miss.any():
    near = gpd.sjoin_nearest(pt_gdf[miss.to_numpy()], bg[["GEOID", "geometry"]], how="left").drop_duplicates("i").set_index("i")
    jb.loc[near.index, "GEOID"] = near["GEOID"]
g = jb["GEOID"].astype(str)
a_bg = acs.reindex("1500000US" + g).reset_index(drop=True)
a_tr = acs.reindex("1400000US" + g.str[:11]).reset_index(drop=True)
for c in ["rent", "home", "age", "degree"]:
    blocks[c] = a_bg[c].fillna(a_tr[c]).to_numpy()
    print(f"{c}: block group {a_bg[c].notna().mean():.1%}, with tract fallback {blocks[c].notna().mean():.1%}")

# ── commute: typical subway + walk minutes to four job centres ─────────────
stations = json.loads((ROOT / "public/data/transit/stations.json").read_text())
NS = len(stations)
matrix = np.fromfile(ROOT / "public/data/transit/station_matrix.bin", dtype=np.uint8).reshape(NS, NS).astype(np.float32)
matrix[matrix == 255] = np.inf
np.fill_diagonal(matrix, 0)
slat = np.array([s["lat"] for s in stations]); slon = np.array([s["lon"] for s in stations])
WALK, DETOUR = 80.0, 1.3
def metres(lat1, lon1, lat2, lon2):
    kx = 111320 * np.cos(np.radians((lat1 + lat2) / 2))
    return np.hypot((lon1 - lon2) * kx, (lat1 - lat2) * 110540)
ANCHORS = {   # same model as the Commute Time layer (src/metrics.ts commuteTimes)
    "c_mid": ("Midtown", 40.7549, -73.9840),
    "c_fidi": ("Lower Manhattan", 40.7087, -74.0110),
    "c_dtbk": ("Downtown Brooklyn", 40.6928, -73.9903),
    "c_lic": ("Long Island City", 40.7475, -73.9440),
}
acc = pd.read_parquet(PROC / "parcel_access.parquet", columns=["bbl"] + [f"{p}{k}" for k in range(3) for p in ("st", "wm")])
acc["block"] = pd.to_numeric(acc["bbl"], errors="coerce") // 10000
st = np.stack([acc[f"st{k}"].to_numpy() for k in range(3)], 1)
wm = np.stack([acc[f"wm{k}"].to_numpy() for k in range(3)], 1).astype(np.float32)
ok = (st >= 0) & (wm >= 0)
for key, (_, alat, alon) in ANCHORS.items():
    egress = metres(slat, slon, alat, alon) * DETOUR / WALK
    e = np.where(egress <= 25, egress, np.inf)
    via = np.min(matrix + e[None, :], axis=1)                  # station → anchor
    t_par = np.where(ok, wm + via[np.where(ok, st, 0)], np.inf).min(axis=1)
    med = pd.Series(t_par).replace(np.inf, np.nan).groupby(acc["block"].to_numpy()).median()
    blocks[key] = blocks["block"].map(med).to_numpy()
    walk_all = metres(blocks["lat"].to_numpy(), blocks["lon"].to_numpy(), alat, alon) * DETOUR / WALK
    blocks[key] = np.fmin(blocks[key].to_numpy(), walk_all)
    print(key, "median", np.nanmedian(blocks[key]).round(1), "missing", int(np.isnan(blocks[key]).sum()))

# ── derived parcel facts ───────────────────────────────────────────────────
units = pd.to_numeric(blocks["unitsres"], errors="coerce"); lot = pd.to_numeric(blocks["lotarea"], errors="coerce")
blocks["dens"] = np.where(lot > 0, units * 1000 / lot, np.nan)   # homes per 1,000 sq ft of lot
blocks["yearbuilt"] = pd.to_numeric(blocks["yearbuilt"], errors="coerce").where(lambda v: v > 1700)

# ── pack ───────────────────────────────────────────────────────────────────
# id: (source column, k, offset, label, unit)   value = code*k + off, code 0–254, 255 = none
FIELDS = {
    "walk":    ("walk_pct", 0.5, 0, "Walkability", "percentile"),
    "transit": ("transit_pct", 0.5, 0, "Transit access", "percentile"),
    "park":    ("park_score", 0.5, 0, "Park access", "percentile"),
    "canopy":  ("canopy_pct", 0.5, 0, "Tree canopy", "% of land within ~100 m"),
    "canopy_r":("canopy_rank", 0.5, 0, "Tree canopy", "percentile"),
    "cool":    ("cool_pct", 0.5, 0, "Summer cool", "percentile (cooler = higher)"),
    "heat":    ("heat_f", 0.5, 60, "Summer surface heat", "°F"),
    "air":     ("air_pct", 0.5, 0, "Air quality", "percentile (cleaner = higher)"),
    "quiet":   ("quiet_pct", 0.5, 0, "Quiet", "percentile"),
    "grocery": ("grocery_min", 0.25, 0, "Walk to a supermarket", "min"),
    "flood":   ("flood_future", 0.02, 0, "Flood risk", "0 outside · 1 by 2080s · 2 by 2050s · 3 today"),
    "school":  ("el_ela_pct", 0.5, 0, "Zoned elementary (ELA)", "percentile"),
    "floors":  ("numfloors", 0.25, 0, "Building height", "floors"),
    "year":    ("yearbuilt", 1, 1800, "Year built", "year"),
    "dens":    ("dens", 0.1, 0, "Residential density", "homes per 1,000 sq ft of lot"),
    "rent":    ("rent", 20, 0, "Median rent", "$ / month (ACS, capped at 3,501)"),
    "home":    ("home", 10000, 0, "Median home value", "$ (ACS, capped at 2,000,001)"),
    "age":     ("age", 0.5, 0, "Median age", "years"),
    "degree":  ("degree", 0.5, 0, "Bachelor's or higher", "% of adults 25+"),
    "c_mid":   ("c_mid", 0.5, 0, "Commute to Midtown", "min"),
    "c_fidi":  ("c_fidi", 0.5, 0, "Commute to Lower Manhattan", "min"),
    "c_dtbk":  ("c_dtbk", 0.5, 0, "Commute to Downtown Brooklyn", "min"),
    "c_lic":   ("c_lic", 0.5, 0, "Commute to Long Island City", "min"),
}
# Homes only: blocks with no residents, parks and water are ranked out.
resid = (units.fillna(0) > 0).to_numpy()
keep = resid & blocks["nta"].notna().to_numpy() & (blocks["ntatype"].astype(str) == "0").to_numpy()
b = blocks[keep].sort_values("block").reset_index(drop=True)
print("residential blocks kept", len(b), "of", len(blocks))

names = sorted(set(zip(b["nta"], b["boro"])))
nidx = {n: i for i, n in enumerate(names)}
cols = {}
for fid, (src, k, off, *_rest) in FIELDS.items():
    v = pd.to_numeric(b[src], errors="coerce").to_numpy(np.float64)
    code = np.round((v - off) / k)
    cols[fid] = np.where(np.isfinite(code), np.clip(code, 0, 254), 255).astype(np.uint8)
OUT.mkdir(parents=True, exist_ok=True)
doc = {
    "count": len(b),
    "block": b["block"].astype(np.int64).tolist(),
    "lat": np.round(b["lat"].to_numpy() * 1e5).astype(np.int64).tolist(),
    "lon": np.round(b["lon"].to_numpy() * 1e5).astype(np.int64).tolist(),
    "nta": [nidx[(n, bo)] for n, bo in zip(b["nta"], b["boro"])],
    "acres": np.round(b["area_acres"].to_numpy(), 2).tolist(),
    "ntas": [list(n) for n in names],
    "fields": {fid: {"k": k, "off": off, "label": lab, "unit": unit} for fid, (_, k, off, lab, unit) in FIELDS.items()},
    "data": {fid: cols[fid].tolist() for fid in FIELDS},
    "anchors": {k: {"name": n, "lat": la, "lon": lo} for k, (n, la, lo) in ANCHORS.items()},
    "sources": "datamap parcel layers (MapPLUTO 24v2, NYC Open Data, OSM, MTA GTFS, Landsat, NYCCAS, 311); ACS 2020–24 5-year block groups; NYC DCP NTA 2020.",
}
raw = json.dumps(doc, separators=(",", ":")).encode()
(OUT / "blocks.json.gz").write_bytes(gzip.compress(raw, 9))
print("wrote", OUT / "blocks.json.gz", round(len(raw) / 1e6, 2), "MB raw", round((OUT / "blocks.json.gz").stat().st_size / 1e6, 2), "MB gz", len(names), "neighbourhoods")
for fid in FIELDS:
    c = cols[fid]; v = c[c < 255].astype(float) * FIELDS[fid][1] + FIELDS[fid][2]
    print(f"  {fid:9s} missing {np.mean(c == 255):6.1%}  p10 {np.percentile(v,10):8.1f}  p50 {np.percentile(v,50):8.1f}  p90 {np.percentile(v,90):8.1f}")
