"""Compare the model with measured post-fire suspended sediment at USGS post-fire network gauges that sit in the
showcase watersheds (Peterman-Phipps et al. 2026 data release, doi:10.5066/P13QOUKH, public domain).

Measured statistics are computed here from raw/usgs_postfire_wq/WAIEE_DiscreteWQData.csv (never typed by hand).
Model: the real fire's MTBS severity, years since fire 0 and 1, storms of 12 and 24 mm/h, standard chain.
Writes public/data/measured.json (used by the sandbox) and work/calibration/network_check.json.
"""
import json
import numpy as np
import pandas as pd
from config import RAW, OUT, WORK
from reference_model import Watershed, run, mtbs_sev

SITES = {  # watershed, fire name prefix, USGS site
    "gallinas": ("Hermit", "08380500"),
    "santiam": ("Beachie", "14182500"),
    "mckenzie": ("Holiday Farm", "14163000"),
}
REF = ("Peterman-Phipps, C., Murphy, S.F., and others, 2026, Water quality data for selected post-wildfire watersheds "
       "in the western United States, water years 2021-2024: U.S. Geological Survey data release, doi:10.5066/P13QOUKH")

d = pd.read_csv(RAW / "usgs_postfire_wq" / "WAIEE_DiscreteWQData.csv", encoding="utf-8-sig", low_memory=False)
info = pd.read_csv(RAW / "usgs_postfire_wq" / "WAIEE_SiteInformation.csv", encoding="utf-8-sig")
d["SSC"] = pd.to_numeric(d["SSC"], errors="coerce")
d["t"] = pd.to_datetime(d["dateTime_local"], errors="coerce")
rep = json.loads((WORK / "calibration" / "report.json").read_text())
SCALE = {reg: tuple(r["s_heldout_range"]) for reg, r in rep["regions"].items()}

out, check = {"source": REF, "sites": {}}, {}
for ws, (fname, site) in SITES.items():
    x = d[(d.SiteID == f"USGS-{site}") & d.SSC.notna()]
    si = info[info.SiteID == f"USGS-{site}"].iloc[0]
    w = Watershed(ws)
    f = [z for z in w.meta["fires"] if z["name"].startswith(fname)][0]
    g = [z for z in w.meta["gauges"] if z["site"] == site][0]
    sev, dn = mtbs_sev(w.mtbs(f["id"]))
    model = {}
    for chain in ("standard", "calibrated"):
        kw = {} if chain == "standard" else dict(c_scale=SCALE[w.meta["forest"]], burned_sdr=True)
        for years in (0, 1):
            for i15 in (12, 24):
                r = run(w, sev, years, float(i15), dn, **kw)
                lo, hi = r["fl_storm"][0][g["fl"]], r["fl_storm"][1][g["fl"]]
                model[f"{chain}_y{years}_i{i15}"] = [float(np.nan_to_num(lo)), float(np.nan_to_num(hi))]
    rec = dict(site=site, name=si["SiteName"].strip(), fire=f["name"], fire_id=f["id"], area_km2=float(si["WatershedArea_km2"]),
               first=f"{x.t.min():%Y-%m}", last=f"{x.t.max():%Y-%m}", n=int(len(x)),
               median=float(x.SSC.median()), p90=float(x.SSC.quantile(0.9)), max=float(x.SSC.max()),
               max_date=f"{x.loc[x.SSC.idxmax(), 't']:%Y-%m-%d}")
    out["sites"][ws] = dict(rec, model=model)
    check[ws] = dict(rec, model=model)
    print(f"{ws:9s} {site} {rec['name'][:38]:38s} measured median {rec['median']:.0f}, p90 {rec['p90']:.0f}, max {rec['max']:.0f} mg/L ({rec['first']} to {rec['last']}, n={rec['n']})")
    for k, v in model.items():
        print(f"           model {k:18s} {v[0]:9.0f} to {v[1]:9.0f} mg/L")
(OUT / "measured.json").write_text(json.dumps(out, indent=1))
(WORK / "calibration" / "network_check.json").write_text(json.dumps(check, indent=1))
