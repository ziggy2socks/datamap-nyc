
import json, geopandas as gpd
from shapely.geometry import mapping
b=gpd.read_file("/home/zig19/.openclaw/workspace/projects/datamap/data/processed/parcels_blocks.geojson", engine="pyogrio", columns=["bbl"])
g=b.to_crs(2263).geometry.buffer(1500).union_all().buffer(-500)   # close streets/inlets (ft); ~300 m margin outside shore
g=gpd.GeoSeries([g],crs=2263).to_crs(4326).iloc[0].simplify(0.0015)
if g.geom_type=="MultiPolygon":
    g=type(g)([p for p in g.geoms if p.area>2e-5])
s=json.dumps({"type":"Feature","properties":{},"geometry":mapping(g)},separators=(",",":"))
open("/home/zig19/.openclaw/workspace/projects/datamap/src/nyc_boundary.json","w").write(s)
print(g.geom_type, len(getattr(g,'geoms',[g])), len(s))
