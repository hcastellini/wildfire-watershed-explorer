"""Step 02b: soil erodibility K (kffact) from CURRENT SSURGO via USDA Soil Data Access.

Why: the gNATSGO 2020 raster on Planetary Computer uses map-unit keys that were retired when
national-forest soil surveys were updated (e.g. OR657), so many of its keys no longer resolve in SDA.
Here we fetch current SSURGO map-unit polygons (mupolygon) by tile, rasterize them on the 30 m grid,
and look up kffact. Where SSURGO has no polygon, we fall back to the gNATSGO key if SDA still knows it.

K per map unit: for each component, kffact of the uppermost horizon that has one (skips organic layers);
components without any K (rock outcrop, water, pits) count as 0; weighted by component percent.
Output: work/<ws>/kffact.tif (US units), work/<ws>/mukey_ssurgo.tif
"""
import json, sys, time
import numpy as np
import pandas as pd
import requests
import rasterio
from rasterio.features import rasterize
from rasterio.warp import transform_bounds
from shapely import wkt as swkt
from shapely.geometry import box
import geopandas as gpd
from config import *

S = requests.Session()


def sda(sql, tries=6):
    for i in range(tries):
        try:
            r = S.post(SDA, data={"query": sql, "format": "JSON+COLUMNNAME"}, timeout=600)
            r.raise_for_status()
            t = r.json().get("Table", [])
            return t[1:] if t and t[0] and t[0][0] in ("mukey", "mupolygonkey") else t
        except Exception as e:
            print("  SDA retry", i, repr(e)[:160]); time.sleep(8 * (i + 1))
    raise RuntimeError("SDA failed")


def polygons(ws, g):
    cache = RAW / "soils" / f"{ws}_mupolygons.geojson"
    if cache.exists():
        return gpd.read_file(cache)
    minx, miny, maxx, maxy = transform_bounds(g["crs"], "EPSG:4326", *g["bounds"])
    step = 0.08
    feats = {}
    xs = np.arange(minx, maxx, step); ys = np.arange(miny, maxy, step)
    n = 0
    for x0 in xs:
        for y0 in ys:
            n += 1
            b = box(x0, y0, min(x0 + step, maxx), min(y0 + step, maxy))
            sql = ("SELECT mupolygonkey, mukey, mupolygongeo.STAsText() AS wkt FROM mupolygon "
                   f"WHERE mupolygongeo.STIntersects(geometry::STGeomFromText('{b.wkt}', 4326)) = 1")
            rows = sda(sql)
            for k, mk, w in rows:
                feats[k] = (int(mk), w)
            print(f"  tile {n}/{len(xs)*len(ys)}: {len(rows)} polygons (total {len(feats)})", flush=True)
    gdf = gpd.GeoDataFrame({"mukey": [v[0] for v in feats.values()]},
                           geometry=[swkt.loads(v[1]) for v in feats.values()], crs=4326)
    gdf.to_file(cache, driver="GeoJSON")
    return gdf


def k_table(keys):
    rows = []
    keys = [int(k) for k in keys]
    for i in range(0, len(keys), 300):
        chunk = ",".join(str(k) for k in keys[i:i + 300])
        rows += sda("SELECT c.mukey, c.cokey, c.comppct_r, c.compname, ch.hzdept_r, ch.kffact "
                    "FROM component c LEFT JOIN chorizon ch ON ch.cokey = c.cokey "
                    f"WHERE c.mukey IN ({chunk})")
    df = pd.DataFrame(rows, columns=["mukey", "cokey", "comppct_r", "compname", "hzdept_r", "kffact"])
    for c in ["mukey", "comppct_r", "hzdept_r", "kffact"]:
        df[c] = pd.to_numeric(df[c], errors="coerce")
    hk = df.dropna(subset=["kffact"]).sort_values("hzdept_r").groupby("cokey").first()["kffact"]
    comp = df.groupby("cokey").agg(mukey=("mukey", "first"), pct=("comppct_r", "first"))
    comp["k"] = hk.reindex(comp.index).fillna(0.0)
    comp["pct"] = comp["pct"].fillna(0)
    mk = comp.groupby("mukey").apply(lambda d: (d.pct * d.k).sum() / d.pct.sum() if d.pct.sum() > 0 else 0.0)
    return dict(zip(mk.index.astype(int), mk.values)), df


def main(only=None):
    for ws, cfg in WATERSHEDS.items():
        if only and ws not in only:
            continue
        print("==", ws)
        wd = WORK / ws
        g = json.load(open(wd / "grid.json"))
        tr = rasterio.Affine(*g["transform"]); H, W = g["height"], g["width"]
        gdf = polygons(ws, g).to_crs(g["crs"])
        mu = rasterize(((geom, mk) for geom, mk in zip(gdf.geometry, gdf.mukey)), out_shape=(H, W), transform=tr,
                       fill=0, dtype="int32")
        lut, df = k_table(np.unique(mu[mu > 0]))
        df.to_csv(RAW / "soils" / f"{ws}_sda_horizons_ssurgo.csv", index=False)
        kf = np.full((H, W), -1, "float32")
        for k, v in lut.items():
            kf[mu == k] = v
        # fallback: gNATSGO key, if still known to SDA
        gn = rasterio.open(wd / "mukey.tif").read(1)
        gap = (kf < 0)
        if gap.any():
            gkeys = np.unique(gn[gap & (gn > 0)])
            if len(gkeys):
                glut, _ = k_table(gkeys)
                for k, v in glut.items():
                    m = gap & (gn == k)
                    kf[m] = v
        basin = gpd.read_file(wd / "basin.geojson").to_crs(g["crs"])
        inb = rasterize(((geom, 1) for geom in basin.geometry), out_shape=(H, W), transform=tr, fill=0, dtype="uint8").astype(bool)
        print(f"  SSURGO polygons {len(gdf)}, map units {len(lut)}; basin pixels without K: {(inb & (kf < 0)).mean()/inb.mean():.3%}")
        print("  kffact percentiles (basin) 5/50/95:", np.percentile(kf[inb & (kf >= 0)], [5, 50, 95]).round(3),
              " share zero:", round(float((kf[inb] == 0).mean()), 3))
        prof = dict(driver="GTiff", height=H, width=W, count=1, dtype="float32", crs=g["crs"], transform=tr,
                    nodata=-1, compress="deflate", tiled=True)
        with rasterio.open(wd / "kffact.tif", "w", **prof) as dst:
            dst.write(kf, 1)
        prof.update(dtype="int32", nodata=0)
        with rasterio.open(wd / "mukey_ssurgo.tif", "w", **prof) as dst:
            dst.write(mu, 1)


if __name__ == "__main__":
    main(sys.argv[1:] or None)
