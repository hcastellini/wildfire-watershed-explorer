"""Step 04: export compact rasters (COG) and vectors (GeoJSON) for the browser to public/data/<ws>/.

Browser rasters (all on the same cropped 30 m UTM grid):
  fdir.tif   uint8  D8 code 0..7 (N,NE,E,SE,S,SW,W,NW); 8 = domain outlet; +16 if slope >= 23 deg; 255 = outside
  kls.tif    uint16 K (SI) x LS, scaled x 1e4
  icb.tif    uint8  InVEST connectivity index at baseline cover:  IC = q/16 - 14 ; 255 = stream (SDR = 1)
  ici.tif    uint8  same, with all burnable land at first-year high-severity cover
  nlcd.tif   uint8  NLCD class (pre-fire year)
  kf.tif     uint8  soil KF-factor (US units) x 100
  cat.tif    uint16 index (1-based) into meta.catchments
  mtbs_<fire>.tif uint8 MTBS class 1..4 (1 unburned-low, 2 low, 3 moderate, 4 high), 0 = not burned / no data
"""
import json, sys
import numpy as np
import rasterio
from rasterio.features import shapes
from rasterio.io import MemoryFile
from rasterio.warp import transform as rtransform
import geopandas as gpd
import pandas as pd
from shapely.geometry import shape, mapping
from shapely.ops import unary_union
from rio_cogeo.cogeo import cog_translate
from rio_cogeo.profiles import cog_profiles
import requests
from config import *

CFS = 0.0283168


def write_cog(path, arr, crs, transform, nodata=None):
    prof = dict(driver="GTiff", height=arr.shape[0], width=arr.shape[1], count=1, dtype=arr.dtype, crs=crs,
                transform=transform, nodata=nodata)
    with MemoryFile() as mem:
        with mem.open(**prof) as ds:
            ds.write(arr, 1)
        with mem.open() as src:
            p = cog_profiles.get("deflate")
            p.update(blockxsize=512, blockysize=512, predictor=2 if arr.dtype == np.uint16 else 1)
            cog_translate(src, str(path), p, overview_level=0, quiet=True, in_memory=True)


def pfds(lat, lon):
    url = f"https://hdsc.nws.noaa.gov/cgi-bin/new/cgi_readH5.py?lat={lat:.4f}&lon={lon:.4f}&type=pf&data=intensity&units=metric&series=pds"
    try:
        t = requests.get(url, timeout=60).text
        if "result = 'values'" not in t:
            return None
        q = t.split("quantiles = ")[1].split(";")[0]
        rows = json.loads(q.replace("'", '"'))
        aris = [1, 2, 5, 10, 25, 50, 100, 200, 500, 1000]
        return {"source": "NOAA Atlas 14 PFDS, partial-duration series, intensity (mm/h)", "lat": lat, "lon": lon,
                "aris": aris, "i15": [float(v) for v in rows[2]], "i30": [float(v) for v in rows[3]]}
    except Exception as e:
        print("  PFDS failed", e)
        return None


def main(only=None):
    index = []
    for ws, cfg in WATERSHEDS.items():
        if only and ws not in only:
            if (OUT / ws / "meta.json").exists():
                m = json.load(open(OUT / ws / "meta.json"))
                index.append({k: m[k] for k in ("id", "name", "state", "center", "bounds", "story", "area_km2", "fires")})
            continue
        print("==", ws)
        wd = WORK / ws; od = OUT / ws; od.mkdir(parents=True, exist_ok=True)
        g = json.load(open(wd / "grid.json"))
        z = np.load(wd / "terrain.npz")
        dom = z["dom"]
        rows = np.flatnonzero(dom.any(1)); cols = np.flatnonzero(dom.any(0))
        r0, r1 = max(rows[0] - 1, 0), min(rows[-1] + 2, dom.shape[0])
        c0, c1 = max(cols[0] - 1, 0), min(cols[-1] + 2, dom.shape[1])
        sl = (slice(r0, r1), slice(c0, c1))
        T0 = rasterio.Affine(*g["transform"])
        T = T0 * rasterio.Affine.translation(c0, r0)
        H, W = r1 - r0, c1 - c0
        d = dom[sl]
        print(f"  crop {W} x {H} = {W*H/1e6:.2f} M px, domain {d.sum()/1e6:.2f} M px")

        code = z["code"][sl].astype(np.int16)
        # outlet pixel: the domain pixel whose downstream neighbour is outside the domain (or none)
        DR = [-1, -1, 0, 1, 1, 1, 0, -1]; DC = [0, 1, 1, 1, 0, -1, -1, -1]
        fd = np.full((H, W), 255, np.uint8)
        rr, cc = np.nonzero(d)
        cd = code[rr, cc]
        nr = rr + np.array(DR)[np.clip(cd, 0, 7)]; nc = cc + np.array(DC)[np.clip(cd, 0, 7)]
        inside = (cd >= 0) & (nr >= 0) & (nr < H) & (nc >= 0) & (nc < W)
        inside[inside] = d[nr[inside], nc[inside]]
        vals = np.where(inside, cd, 8).astype(np.uint8)
        print("  outlet/sink pixels:", int((vals == 8).sum()))
        steep = z["steep"][sl][rr, cc]
        fd[rr, cc] = vals + 16 * steep.astype(np.uint8)
        write_cog(od / "fdir.tif", fd, g["crs"], T, 255)

        kls = z["kls"][sl]
        q = np.clip(np.round(kls * 1e4), 0, 65534).astype(np.uint16); q[~d] = 65535
        print(f"  KLS max {kls[d].max():.3f}")
        write_cog(od / "kls.tif", q, g["crs"], T, 65535)

        stream = z["stream"][sl]
        for name, key in (("icb", "ic_base"), ("ici", "ic_burnt")):
            ic = z[key][sl]
            qi = np.clip(np.round((np.nan_to_num(ic, nan=-14) + 14) * 16), 0, 254).astype(np.uint8)
            qi[stream] = 255; qi[~d] = 0
            write_cog(od / f"{name}.tif", qi, g["crs"], T, None)

        nl = z["nlcd"][sl].astype(np.uint8); nl[~d] = 0
        write_cog(od / "nlcd.tif", nl, g["crs"], T, 0)
        kf = np.clip(np.round(z["kf"][sl] * 100), 0, 254).astype(np.uint8); kf[~d] = 255
        write_cog(od / "kf.tif", kf, g["crs"], T, 255)
        ci = z["cidx"][sl].astype(np.uint16); ci[~d] = 0
        write_cog(od / "cat.tif", ci, g["crs"], T, 0)

        fires_meta = []
        perims = gpd.read_file(wd / "fires.geojson")
        for f in cfg["fires"]:
            m = rasterio.open(wd / f"mtbs_{f['id']}.tif").read(1)[sl].copy()
            m[(m > 4) | ~d] = 0
            vals, cnt = np.unique(m[m > 0], return_counts=True)
            counts = dict(zip(vals.tolist(), cnt.tolist()))
            burned = sum(counts.get(k, 0) for k in (2, 3, 4))
            props = {s: round(counts.get(k, 0) / burned, 3) if burned else 0 for s, k in (("low", 2), ("moderate", 3), ("high", 4))}
            write_cog(od / f"mtbs_{f['id']}.tif", m, g["crs"], T, 0)
            p = perims[perims["fire_id"] == f["id"]]
            fires_meta.append(dict(id=f["id"], name=f["name"], year=f["year"], file=f"mtbs_{f['id']}.tif",
                                   burned_km2_in_domain=round(burned * CELL * CELL / 1e6, 1),
                                   unburned_low_km2=round(counts.get(1, 0) * CELL * CELL / 1e6, 1),
                                   acres_total=float(p["acres"].iloc[0]) if len(p) else None,
                                   severity_share=props))
            print("  ", f["name"], fires_meta[-1]["burned_km2_in_domain"], "km2 burned in domain", props)
        # perimeters: simplified to 60 m in the UTM grid (the rasters are 30 m) and rounded to ~1 m
        pu = perims.to_crs(g["crs"])
        pu["geometry"] = pu.geometry.buffer(0).simplify(60)
        pu["showcase"] = pu["fire_id"].isin([f["id"] for f in cfg["fires"]])
        pu.to_crs(4326)[["fire_id", "fire_name", "year", "acres", "label", "showcase", "geometry"]].to_file(
            od / "fires.geojson", driver="GeoJSON", COORDINATE_PRECISION=5)

        # domain outline (from the DEM-derived mask)
        polys = [shape(geom) for geom, v in shapes(d.astype(np.uint8), mask=d, transform=T) if v == 1]
        outline = unary_union(polys).buffer(0).simplify(30)
        gpd.GeoDataFrame(geometry=[outline], crs=g["crs"]).to_crs(4326).to_file(od / "basin.geojson", driver="GeoJSON")

        # network
        mv = json.load(open(wd / "meta_vectors.json"))
        fl = gpd.read_file(wd / "flowlines.geojson")
        fl["comid"] = fl["comid"].astype(int)
        route = mv["route"]
        hs = dict(zip(fl["hydroseq"], fl["comid"]))
        dn = {}
        for _, r in fl.iterrows():
            dn[r.comid] = hs.get(r.dnhydroseq)
        for a, b in zip(route[:-1], route[1:]):
            dn[a] = b
        dn[route[-1]] = None
        if mv["outlet_comid"] not in route:
            dn[mv["outlet_comid"]] = route[0] if route and route[0] != mv["outlet_comid"] else (route[1] if len(route) > 1 else None)
        keep = set(fl.comid)
        fl = fl.sort_values("hydroseq", ascending=False).reset_index(drop=True)   # upstream first
        idx = {c: i for i, c in enumerate(fl.comid)}
        fl["i"] = fl.index
        fl["dn"] = [idx.get(dn.get(c), -1) if dn.get(c) in keep else -1 for c in fl.comid]
        fl["q"] = (fl["qe_ma"].astype(float).clip(lower=0.001) * CFS).round(4)
        fl["on_route"] = fl["comid"].isin(route)
        flu = fl.to_crs(g["crs"]); flu["geometry"] = flu.geometry.simplify(15)
        out = flu.to_crs(4326)[["i", "comid", "gnis_name", "streamorde", "totdasqkm", "q", "dn", "in_basin", "on_route", "geometry"]]
        out = out.rename(columns={"gnis_name": "name", "streamorde": "order", "totdasqkm": "da"})
        out.to_file(od / "network.geojson", driver="GeoJSON", COORDINATE_PRECISION=5)

        ct = json.load(open(wd / "catchment_table.json"))
        catchments = [dict(comid=c, r=r, fl=idx.get(c, -1)) for c, r in zip(ct["comids"], ct["r_si"])]
        nofl = sum(1 for c in catchments if c["fl"] < 0)
        if nofl:
            print("  catchments without flowline:", nofl)

        gauges = pd.read_csv(wd / "gauges.csv", dtype={"site": str})
        gauges = gauges[gauges["comid"].isin(keep)]
        gauges["active"] = gauges["q_end"].str[:4].astype(int) >= 2020
        glist = [dict(site=r.site, name=r["name"].title().replace("Usgs", "USGS"), fl=idx[r.comid], lon=r.lon, lat=r.lat,
                      active=bool(r.active), q_begin=str(r.q_begin)[:10], q_end=str(r.q_end)[:10]) for _, r in gauges.iterrows()]

        # corners for map overlay (lon/lat): TL, TR, BR, BL of the crop
        xs = [T.c, T.c + W * T.a, T.c + W * T.a, T.c]; ys = [T.f, T.f, T.f + H * T.e, T.f + H * T.e]
        lon, lat = rtransform(g["crs"], "EPSG:4326", xs, ys)
        corners = [[round(a, 6), round(b, 6)] for a, b in zip(lon, lat)]
        b4 = gpd.read_file(od / "basin.geojson").total_bounds
        center = [(b4[0] + b4[2]) / 2, (b4[1] + b4[3]) / 2]
        a_lo = z["a_lo"][sl][d]; a_hi = z["a_hi"][sl][d]
        epsg = int(g["crs"].split(":")[1])
        meta = dict(
            id=ws, name=cfg["name"], state=cfg["state"], story=cfg["story"], forest=cfg["forest"], nlcd_year=cfg["nlcd_year"],
            area_km2=round(float(d.sum() * CELL * CELL / 1e6)), center=[round(center[0], 5), round(center[1], 5)],
            bounds=[round(float(v), 5) for v in b4],
            grid=dict(epsg=epsg, proj4=f"+proj=utm +zone={epsg % 100} +datum=WGS84 +units=m +no_defs", width=W, height=H,
                      transform=[T.a, T.b, T.c, T.d, T.e, T.f], cell=CELL, corners=corners),
            scales=dict(kls=1e-4, ic_offset=-14, ic_scale=1 / 16, kf=0.01),
            outlet=dict(site=cfg["outlet_site"], name=mv["outlet_name"].title(), fl=idx.get(mv["outlet_comid"], -1)),
            town=dict(name=cfg["town"]["name"], note=cfg["town"]["river_note"], lonlat=mv["town_lonlat"], fl=idx.get(mv["town_comid"], -1)),
            catchments=catchments, gauges=glist, fires=fires_meta,
            pfds=pfds(center[1], center[0]),
            baseline_erosion_t_ha_yr=dict(mean_low=round(float(a_lo.mean()), 3), mean_high=round(float(a_hi.mean()), 3)),
        )
        json.dump(meta, open(od / "meta.json", "w"), separators=(",", ":"), default=lambda o: o.item() if hasattr(o, "item") else str(o))
        index.append({k: meta[k] for k in ("id", "name", "state", "center", "bounds", "story", "area_km2", "fires")})
        size = sum(p.stat().st_size for p in od.iterdir()) / 1e6
        print(f"  wrote {od} ({size:.1f} MB)")
    order = list(WATERSHEDS.keys())
    index.sort(key=lambda m: order.index(m["id"]))
    json.dump(index, open(OUT / "watersheds.json", "w"), indent=1, default=lambda o: o.item() if hasattr(o, "item") else str(o))


if __name__ == "__main__":
    main(sys.argv[1:] or None)
