"""Official USGS post-fire debris-flow hazard assessments for the real fires in the app, and how the app's own
debris-flow estimate compares with them.

Source: U.S. Geological Survey, 2025, 2020 and 2022 Post-Wildfire Debris-Flow Hazard Assessments (ScienceBase,
public domain). Same likelihood model as the app (Staley et al. 2017, M1), but run by USGS with BAER soil burn
severity and its own drainage network, so it is an independent set of inputs.

Writes public/data/<ws>/usgs_debris_<fire id>.json (basin points, likelihood at each assessed rain rate, summary)
and work/calibration/debris_check.json. Values are read from the shapefiles here, never typed by hand.
"""
import json
import re
import zipfile
import numpy as np
import geopandas as gpd
from pyproj import Transformer
from config import RAW, OUT, WORK
from reference_model import Watershed, debris, mtbs_sev

FIRES = {  # MTBS id: (watershed, assessment zip, file prefix, ScienceBase item)
    "OR4417212223120200908": ("mckenzie", "hol2020", "68bb430fd4be025329aa1c10"),
    "OR4482112218820200816": ("santiam", "bea2020", "68bb430fd4be025329aa1c10"),
    "CO4060910587920200813": ("poudre", "cmp2020", "68bb430fd4be025329aa1c10"),
    "NM3571810539920220406": ("gallinas", "her2022", "68bb4323d4be025329aa1c18"),
}
AMIN, AMAX = 0.2, 8.0  # km², same drainage sizes as the app
ref_year = {"68bb430fd4be025329aa1c10": "2020", "68bb4323d4be025329aa1c18": "2022"}


def share50(p):
    return float((np.asarray(p) >= 0.5).mean()) if len(p) else 0.0


check = {}
index = {}
for fid, (ws, z, item) in FIRES.items():
    path = RAW / "usgs_debris" / f"{z}.zip"
    names = zipfile.ZipFile(path).namelist()
    bas = gpd.read_file(f"zip://{path}!{z}_Basin_DFPredictions_15min_AllIntensities.shp", ignore_geometry=True)
    pts = gpd.read_file(f"zip://{path}!{z}_basinpt_feat.shp")
    pcols = sorted([c for c in bas.columns if re.fullmatch(r"P_15min_\d+", c)], key=lambda c: int(c.split("_")[-1]))
    ints = [int(c.split("_")[-1]) for c in pcols]
    g = pts[["BASIN_ID", "geometry"]].merge(bas[["BASIN_ID", "UpArea_km2"] + pcols], on="BASIN_ID")
    w = Watershed(ws)
    gg = g.to_crs(w.meta["grid"]["epsg"])
    t = w.meta["grid"]["transform"]
    col = np.floor((gg.geometry.x - t[2]) / t[0]).astype(int)
    row = np.floor((gg.geometry.y - t[5]) / t[4]).astype(int)
    inside = (col >= 0) & (col < w.W) & (row >= 0) & (row < w.H)
    inside[inside] = w.dom[row[inside], col[inside]] > 0
    sel = g[inside & (g.UpArea_km2 >= AMIN) & (g.UpArea_km2 <= AMAX)].copy()
    ll = sel.to_crs(4326)
    basins = [[round(p.x, 5), round(p.y, 5), round(float(a), 3)] + [round(float(v), 3) for v in vals]
              for p, a, vals in zip(ll.geometry, sel.UpArea_km2, sel[pcols].to_numpy())]

    # the app's own estimate for the same real fire (MTBS severity) at the rain rates both cover
    f = [x for x in w.meta["fires"] if x["id"] == fid][0]
    sev, dn = mtbs_sev(w.mtbs(fid))
    tr = Transformer.from_crs(w.meta["grid"]["epsg"], 4326, always_xy=True)
    comp = []
    for i15 in (12, 24, 36):
        if i15 not in ints:
            continue
        d = debris(w, sev, float(i15), dn)
        po = sel[f"P_15min_{i15}"].to_numpy()
        # basin-by-basin: app drainage outlets within 150 m of an official basin outlet of similar size
        r_, c_ = np.divmod(d["idx"], w.W)
        ax = t[2] + (c_ + 0.5) * t[0]; ay = t[5] + (r_ + 0.5) * t[4]
        sx = gg.loc[sel.index].geometry.x.to_numpy(); sy = gg.loc[sel.index].geometry.y.to_numpy()
        app_area = None
        matched = []
        for k in range(len(ax)):
            dd = np.hypot(sx - ax[k], sy - ay[k])
            j = int(np.argmin(dd)) if dd.size else -1
            if j >= 0 and dd[j] <= 150:
                matched.append((d["p_lo"][k], d["p_hi"][k], po[j]))
        m = np.array(matched) if matched else np.zeros((0, 3))
        strict = float(((m[:, 2] >= np.minimum(m[:, 0], m[:, 1])) & (m[:, 2] <= np.maximum(m[:, 0], m[:, 1]))).mean()) if len(m) else None
        within = float(((m[:, 2] >= np.minimum(m[:, 0], m[:, 1]) - 0.1) & (m[:, 2] <= np.maximum(m[:, 0], m[:, 1]) + 0.1)).mean()) if len(m) else None
        comp.append(dict(i15=i15, official_n=int(len(po)), official_pmax=float(po.max()) if len(po) else 0.0,
                         official_share50=share50(po), official_n50=int((po >= 0.5).sum()),
                         app_n=int(d["n"]), app_pmax=list(d["p_max"]), app_n50=list(d["n_over_50"]),
                         app_share50=[d["n_over_50"][0] / max(d["n"], 1), d["n_over_50"][1] / max(d["n"], 1)],
                         matched=int(len(m)), matched_within=within, matched_within_strict=strict,
                         matched_median_app=[float(np.median(m[:, 0])), float(np.median(m[:, 1]))] if len(m) else None,
                         matched_median_official=float(np.median(m[:, 2])) if len(m) else None))
    src = (f"U.S. Geological Survey, 2025, {ref_year[item]} Post-Wildfire Debris-Flow Hazard Assessments, "
           f"ScienceBase item {item} (public domain); likelihood model of Staley et al. 2017")
    out = dict(fire=f["name"], fire_id=fid, source=src, intensities=ints,
               fields=["lon", "lat", "area_km2"] + [f"p{i}" for i in ints], basins=basins, comparison=comp)
    fn = f"usgs_debris_{fid}.json"
    (OUT / ws / fn).write_text(json.dumps(out, separators=(",", ":")))
    index[fid] = dict(ws=ws, file=f"{ws}/{fn}", fire=f["name"], intensities=ints, n=len(basins), source=src, comparison=comp)
    check[fid] = dict(fire=f["name"], ws=ws, n_official_all=int(len(g)), n_in_domain_0p2_8=len(basins), comparison=comp)
    print(f"{f['name']:32s} official basins {len(g)}, in watershed 0.2-8 km² {len(basins)}")
    for c in comp:
        print(f"   {c['i15']:2d} mm/h  official: P>=50% {c['official_n50']}/{c['official_n']} ({c['official_share50']:.0%}), max {c['official_pmax']:.2f} | "
              f"app: {c['app_n50'][0]}-{c['app_n50'][1]}/{c['app_n']} ({c['app_share50'][0]:.0%}-{c['app_share50'][1]:.0%}), max {c['app_pmax'][0]:.2f}-{c['app_pmax'][1]:.2f} | "
              f"matched {c['matched']}, official inside app range {c['matched_within_strict']:.0%} (±0.1: {c['matched_within']:.0%}), medians app {c['matched_median_app']} vs official {c['matched_median_official']}")
(OUT / "usgs_debris.json").write_text(json.dumps(index, indent=1))
(WORK / "calibration" / "debris_check.json").write_text(json.dumps(check, indent=1))
