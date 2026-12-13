"""Step 05: small lookups for building a watershed anywhere in the western US in the browser (sandbox "Pick a spot").

  data/west/rf/<k>.bin + rf/index.json : rainfall erosivity R per NHDPlus catchment (Wieczorek et al. 2018,
      CAT_RF7100, US units) for every CONUS COMID, sorted by COMID in chunks. Each chunk is zlib-compressed:
      Int32 COMID deltas (the first is the COMID itself), then Uint16 R x 10 (65535 = no data).
  data/west/eco.png + eco.json : EPA Level III ecoregion code on a 0.02 degree grid over the 11 western states
      (0 = outside them), the ecoregion names, and which ones use the moist-forest curves (MODEL.md, Assumption A7).
"""
import json, zlib
import numpy as np
import pandas as pd
import geopandas as gpd
import rasterio
from rasterio.features import rasterize
from rasterio.transform import from_origin
from PIL import Image
from config import RAW, OUT

WEST = ["Washington", "Oregon", "California", "Idaho", "Nevada", "Montana", "Wyoming", "Utah", "Colorado", "Arizona", "New Mexico"]
# Level III ecoregions given the moist-forest C and recovery curves (wet conifer forests of the Pacific Northwest
# and northern Rockies, like the Oregon Cascades plots behind the moist curve); all others use the dry curves.
MOIST = [1, 2, 3, 4, 11, 15, 16, 41, 77, 78]
CHUNK = 8192
GRID = dict(west=-125.0, north=49.5, res=0.02, width=1150, height=925)   # to -102 E, 31 N


def rf_chunks():
    od = OUT / "west" / "rf"
    od.mkdir(parents=True, exist_ok=True)
    df = pd.read_csv(RAW / "sciencebase" / "RF7100_CONUS.txt", usecols=["COMID", "CAT_RF7100"])
    df = df.sort_values("COMID").drop_duplicates("COMID")
    com = df["COMID"].to_numpy(np.int64)
    r = df["CAT_RF7100"].to_numpy(np.float64)
    rq = np.where(r < 0, 65535, np.clip(np.round(r * 10), 0, 65534)).astype("<u2")
    starts, total = [], 0
    for k, i in enumerate(range(0, len(com), CHUNK)):
        c = com[i:i + CHUNK]
        d = np.diff(c, prepend=0).astype("<i4")
        buf = zlib.compress(d.tobytes() + rq[i:i + CHUNK].tobytes(), 9)
        (od / f"{k}.bin").write_bytes(buf)
        starts.append(int(c[0])); total += len(buf)
    json.dump(dict(source="Wieczorek et al. 2018, CAT_RF7100 (US units); x 17.02 for SI", chunk=CHUNK, starts=starts),
              open(od / "index.json", "w"), separators=(",", ":"))
    print(f"R: {len(com)} COMIDs in {len(starts)} chunks, {total / 1e6:.1f} MB")


def eco_grid():
    g = gpd.read_file(RAW / "epa" / "l3s" / "us_eco_l3_state_boundaries.shp").to_crs(4326)
    g = g[g["STATE_NAME"].isin(WEST)]
    g["code"] = g["US_L3CODE"].astype(int)
    tr = from_origin(GRID["west"], GRID["north"], GRID["res"], GRID["res"])
    arr = rasterize(((geom, c) for geom, c in zip(g.geometry, g["code"])), out_shape=(GRID["height"], GRID["width"]),
                    transform=tr, fill=0, dtype="uint8", all_touched=False)
    od = OUT / "west"
    Image.fromarray(arr, "L").save(od / "eco.png", optimize=True)
    names = g.drop_duplicates("code").set_index("code")["US_L3NAME"].sort_index()
    json.dump(dict(source="U.S. EPA Level III ecoregions of the conterminous United States (2013), with state boundaries",
                   grid=GRID, states=WEST, moist=MOIST, names={int(k): v for k, v in names.items()}),
              open(od / "eco.json", "w"), indent=1)
    print(f"ecoregions: {len(names)} in the western states; eco.png {(od / 'eco.png').stat().st_size / 1e3:.0f} kB")


if __name__ == "__main__":
    rf_chunks()
    eco_grid()
