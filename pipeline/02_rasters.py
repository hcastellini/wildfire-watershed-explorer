"""Step 02: source rasters on a common 30 m UTM grid per watershed.

  DEM   : USGS 3DEP seamless 1 arc-second (Microsoft Planetary Computer, 3dep-seamless, gsd 30)
  NLCD  : MRLC WCS, NLCD <year> Land Cover L48 (pre-fire year from config)
  mukey : gNATSGO 10 m map-unit raster (Planetary Computer gnatsgo-rasters)
  K     : kffact from USDA Soil Data Access (surface mineral horizon, component-percent weighted)
  MTBS  : MRLC WCS annual CONUS burn severity mosaic for each showcase fire year (thematic classes)

Output: work/<ws>/{dem,nlcd,kffact,mtbs_<fireid>}.tif and work/<ws>/grid.json
"""
import json, sys, time
import numpy as np
import requests
import rasterio
from rasterio.warp import reproject, Resampling, transform_bounds
from rasterio.transform import from_origin
from rasterio.io import MemoryFile
import geopandas as gpd
import pystac_client, planetary_computer
from config import *

S = requests.Session()
S.headers["User-Agent"] = "wildfire-watershed-explorer (educational; research script)"


def grid_for(ws, cfg):
    basin = gpd.read_file(WORK / ws / "basin.geojson").to_crs(cfg["utm_epsg"])
    minx, miny, maxx, maxy = basin.total_bounds
    pad = 1500
    minx = np.floor((minx - pad) / CELL) * CELL
    maxy = np.ceil((maxy + pad) / CELL) * CELL
    maxx = np.ceil((maxx + pad) / CELL) * CELL
    miny = np.floor((miny - pad) / CELL) * CELL
    width = int(round((maxx - minx) / CELL)); height = int(round((maxy - miny) / CELL))
    g = dict(crs=f"EPSG:{cfg['utm_epsg']}", transform=list(from_origin(minx, maxy, CELL, CELL))[:6],
             width=width, height=height, bounds=[minx, miny, maxx, maxy])
    json.dump(g, open(WORK / ws / "grid.json", "w"), indent=1)
    return g


def empty(g, dtype, fill):
    return np.full((g["height"], g["width"]), fill, dtype=dtype)


def write(path, arr, g, nodata):
    prof = dict(driver="GTiff", height=g["height"], width=g["width"], count=1, dtype=arr.dtype,
                crs=g["crs"], transform=rasterio.Affine(*g["transform"]), nodata=nodata,
                compress="deflate", tiled=True)
    with rasterio.open(path, "w", **prof) as dst:
        dst.write(arr, 1)


def warp_into(src_ds, dst, g, resampling, src_nodata=None, dst_nodata=None):
    reproject(source=rasterio.band(src_ds, 1), destination=dst,
              src_transform=src_ds.transform, src_crs=src_ds.crs, src_nodata=src_nodata if src_nodata is not None else src_ds.nodata,
              dst_transform=rasterio.Affine(*g["transform"]), dst_crs=g["crs"], dst_nodata=dst_nodata,
              resampling=resampling, init_dest_nodata=False)


def stac():
    return pystac_client.Client.open(PC_STAC, modifier=planetary_computer.sign_inplace)


def dem(ws, g):
    out = WORK / ws / "dem.tif"
    if out.exists():
        return
    ll = transform_bounds(g["crs"], "EPSG:4326", *g["bounds"])
    items = list(stac().search(collections=["3dep-seamless"], bbox=ll).items())
    items = [it for it in items if it.properties.get("gsd") == 30]
    print("  DEM tiles:", len(items))
    arr = empty(g, "float32", -9999)
    for it in items:
        with rasterio.open(it.assets["data"].href) as src:
            tmp = empty(g, "float32", -9999)
            warp_into(src, tmp, g, Resampling.bilinear, dst_nodata=-9999)
            m = tmp > -1000
            arr[m] = tmp[m]
    write(out, arr, g, -9999)


def wcs(ws_name, coverage, bounds, crs_epsg, cache):
    if cache.exists():
        return cache.read_bytes()
    url = MRLC_WCS.format(ws=ws_name)
    params = [("service", "WCS"), ("version", "2.0.1"), ("request", "GetCoverage"), ("coverageid", coverage),
              ("subset", f"X({bounds[0]},{bounds[2]})"), ("subset", f"Y({bounds[1]},{bounds[3]})"),
              ("format", "image/geotiff")]
    for i in range(4):
        try:
            r = S.get(url, params=params, timeout=600)
            r.raise_for_status()
            if not r.content.startswith(b"II") and not r.content.startswith(b"MM"):
                raise RuntimeError(r.content[:300])
            cache.parent.mkdir(parents=True, exist_ok=True)
            cache.write_bytes(r.content)
            return r.content
        except Exception as e:
            print("  retry", i, repr(e)[:300]); time.sleep(10 * (i + 1))
    raise RuntimeError("WCS failed " + coverage)


def nlcd(ws, cfg, g):
    out = WORK / ws / "nlcd.tif"
    if out.exists():
        return
    b = transform_bounds(g["crs"], "EPSG:5070", *g["bounds"])
    b = [b[0] - 300, b[1] - 300, b[2] + 300, b[3] + 300]
    data = wcs("mrlc_download", f"mrlc_download__NLCD_{cfg['nlcd_year']}_Land_Cover_L48", b, 5070,
               RAW / "nlcd" / f"{ws}_nlcd{cfg['nlcd_year']}.tif")
    with MemoryFile(data) as mf, mf.open() as src:
        arr = empty(g, "uint8", 0)
        warp_into(src, arr, g, Resampling.nearest, src_nodata=0, dst_nodata=0)
    write(out, arr, g, 0)


def mtbs(ws, cfg, g):
    for f in cfg["fires"]:
        out = WORK / ws / f"mtbs_{f['id']}.tif"
        if out.exists():
            continue
        b = transform_bounds(g["crs"], "EPSG:3857", *g["bounds"])
        b = [b[0] - 500, b[1] - 500, b[2] + 500, b[3] + 500]
        data = wcs("mtbs", f"mtbs__mtbs_CONUS_{f['year']}", b, 3857, RAW / "mtbs" / f"{ws}_mosaic{f['year']}.tif")
        with MemoryFile(data) as mf, mf.open() as src:
            arr = empty(g, "uint8", 0)
            warp_into(src, arr, g, Resampling.nearest, src_nodata=None, dst_nodata=0)
        # keep only pixels inside this fire's MTBS perimeter (the annual mosaic holds every fire that year)
        perim = gpd.read_file(WORK / ws / "fires.geojson")
        perim = perim[perim["fire_id"] == f["id"]].to_crs(g["crs"])
        from rasterio.features import geometry_mask
        inside = ~geometry_mask(perim.geometry, out_shape=arr.shape, transform=rasterio.Affine(*g["transform"]))
        arr[~inside] = 0
        vals, cnt = np.unique(arr, return_counts=True)
        print("  MTBS", f["name"], dict(zip(vals.tolist(), cnt.tolist())))
        write(out, arr, g, 0)


def sda(sql):
    for i in range(5):
        try:
            r = S.post(SDA, data={"query": sql, "format": "JSON+COLUMNNAME"}, timeout=300)
            r.raise_for_status()
            return r.json().get("Table", [])
        except Exception as e:
            print("  SDA retry", i, repr(e)[:200]); time.sleep(10 * (i + 1))
    raise RuntimeError("SDA failed")


def soils(ws, g):
    out = WORK / ws / "kffact.tif"
    if out.exists():
        return
    ll = transform_bounds(g["crs"], "EPSG:4326", *g["bounds"])
    items = list(stac().search(collections=["gnatsgo-rasters"], bbox=ll).items())
    print("  gNATSGO tiles:", len(items))
    mu = empty(g, "int32", 0)
    for it in items:
        with rasterio.open(it.assets["mukey"].href) as src:
            tmp = empty(g, "int32", 0)
            warp_into(src, tmp, g, Resampling.nearest, dst_nodata=0)
            m = tmp > 0
            mu[m] = tmp[m]
    write(WORK / ws / "mukey.tif", mu, g, 0)
    keys = np.unique(mu[mu > 0])
    print("  map units:", len(keys))
    rows = []
    for i in range(0, len(keys), 400):
        chunk = ",".join(str(int(k)) for k in keys[i:i + 400])
        sql = ("SELECT c.mukey, c.cokey, c.comppct_r, c.compname, ch.hzdept_r, ch.kffact "
               "FROM component c LEFT JOIN chorizon ch ON ch.cokey = c.cokey "
               f"WHERE c.mukey IN ({chunk})")
        t = sda(sql)
        rows += t[1:] if t and t[0][0] == "mukey" else t
    import pandas as pd
    df = pd.DataFrame(rows, columns=["mukey", "cokey", "comppct_r", "compname", "hzdept_r", "kffact"])
    for c in ["mukey", "comppct_r", "hzdept_r", "kffact"]:
        df[c] = pd.to_numeric(df[c], errors="coerce")
    df.to_csv(RAW / "soils" / f"{ws}_sda_horizons.csv", index=False)
    # per component: K of the uppermost horizon that has a K value (skips organic surface layers)
    hk = df.dropna(subset=["kffact"]).sort_values("hzdept_r").groupby("cokey").first()["kffact"]
    comp = df.groupby("cokey").agg(mukey=("mukey", "first"), pct=("comppct_r", "first"))
    comp["k"] = hk.reindex(comp.index).fillna(0.0)    # rock outcrop, water etc. -> 0 (does not erode)
    comp["pct"] = comp["pct"].fillna(0)
    mk = comp.groupby("mukey").apply(lambda d: (d.pct * d.k).sum() / d.pct.sum() if d.pct.sum() > 0 else 0.0)
    lut = dict(zip(mk.index.astype(int), mk.values))
    kf = np.zeros(mu.shape, dtype="float32")
    for k, v in lut.items():
        kf[mu == k] = v
    kf[mu == 0] = -1
    print("  kffact (US units) percentiles 5/50/95:", np.percentile(kf[kf >= 0], [5, 50, 95]).round(3))
    write(out, kf, g, -1)


def main(only=None):
    (RAW / "soils").mkdir(parents=True, exist_ok=True)
    for ws, cfg in WATERSHEDS.items():
        if only and ws not in only:
            continue
        print("==", ws)
        g = grid_for(ws, cfg)
        print(f"  grid {g['width']} x {g['height']} = {g['width']*g['height']/1e6:.1f} M px")
        dem(ws, g); nlcd(ws, cfg, g); mtbs(ws, cfg, g); soils(ws, g)


if __name__ == "__main__":
    main(sys.argv[1:] or None)
