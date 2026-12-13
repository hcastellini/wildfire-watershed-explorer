"""Calibrate the post-fire cover factor C to published hillslope plot measurements (MODEL.md, step 2b).

For each untreated, burned plot group in pipeline/calibration/postfire_plots.csv, the app's own RUSLE is run
at the plot: A = R x K x LS x C_post(severity, years since fire, forest type), with
  R  from the same per-catchment table the app uses (Wieczorek et al. 2018, CAT_RF7100, x 17.02 to SI),
     found through the NHDPlus catchment at the site (USGS NLDI),
  K  from current SSURGO through Soil Data Access, computed as in 02b_soils.py (median of the map units
     within about 1 km, x 0.1317 to SI),
  LS from the plot's slope and length with the McCool/RUSLE equations the pipeline uses,
  C  the app's post-fire C (geometric middle of its low and high values).

One multiplier s per region scales post-fire C: C_cal = max(C_base, s x C_post). It is fitted in log space on
the first two post-fire years (app years 0 and 1), giving each fire equal weight. It is tested by leaving one
fire out at a time: s is refitted without that fire and used to predict it.

High Park and Holiday Farm plots are deliberately not used: those two fires are the downstream test.

Outputs: work/calibration/site_factors.json (cache), work/calibration/report.json, public/data/calibration.json
"""
import json
import os, math, sys, time
from pathlib import Path

import numpy as np
import pandas as pd
import requests

sys.path.insert(0, str(Path(__file__).resolve().parent))
from config import ROOT, RAW, OUT, WORK, NLDI, SDA          # noqa: E402
import reference_model as rm                                # noqa: E402

CAL = ROOT / "pipeline" / "calibration"
WD = WORK / "calibration"
UA = {"User-Agent": "wildfire-watershed-explorer (educational; research script)"}
SEV = {"low": 1, "moderate": 2, "high": 3}
FIT_YEARS = (0, 1)
REGION_NAME = {"dry": "Colorado Front Range (dry forest)", "moist": "Pacific Northwest and northern Rockies (moist forest)"}


def sda(sql):
    for i in range(5):
        try:
            r = requests.post(SDA, data={"query": sql, "format": "JSON+COLUMNNAME"}, headers=UA, timeout=180)
            r.raise_for_status()
            t = r.json().get("Table", [])
            return t[1:] if t else []
        except Exception as e:  # noqa: BLE001
            print("  SDA retry", i, repr(e)[:120]); time.sleep(5 * (i + 1))
    raise RuntimeError("SDA failed")


def k_near(lat, lon, half=0.005):
    poly = (f"POLYGON(({lon-half} {lat-half},{lon+half} {lat-half},{lon+half} {lat+half},"
            f"{lon-half} {lat+half},{lon-half} {lat-half}))")
    keys = sorted({int(r[0]) for r in sda(f"SELECT mukey FROM SDA_Get_Mukey_from_intersection_with_WktWgs84('{poly}')")})
    if not keys:
        return None, []
    rows = sda("SELECT c.mukey, c.cokey, c.comppct_r, ch.hzdept_r, ch.kffact FROM component c "
               f"LEFT JOIN chorizon ch ON ch.cokey = c.cokey WHERE c.mukey IN ({','.join(map(str, keys))})")
    df = pd.DataFrame(rows, columns=["mukey", "cokey", "pct", "top", "kf"]).apply(pd.to_numeric, errors="coerce")
    hk = df.dropna(subset=["kf"]).sort_values("top").groupby("cokey").first()["kf"]
    comp = df.groupby("cokey").agg(mukey=("mukey", "first"), pct=("pct", "first"))
    comp["k"] = hk.reindex(comp.index).fillna(0.0)
    comp["pct"] = comp["pct"].fillna(0)
    mk = comp.groupby("mukey").apply(lambda d: (d.pct * d.k).sum() / d.pct.sum() if d.pct.sum() > 0 else 0.0)
    vals = [v for v in mk.values if v > 0]
    return (float(np.median(vals)) if vals else None), keys


def r_at(lat, lon, rf):
    r = requests.get(f"{NLDI}/comid/position", params={"coords": f"POINT({lon} {lat})", "f": "json"}, headers=UA, timeout=60)
    r.raise_for_status()
    comid = int(r.json()["features"][0]["properties"]["identifier"])
    return comid, float(rf.get(comid, np.nan))


def ls_plot(slope_pct, length_m):
    th = math.atan(slope_pct / 100.0)
    s = 10.8 * math.sin(th) + 0.03 if slope_pct < 9 else 16.8 * math.sin(th) - 0.5
    beta = (math.sin(th) / 0.0896) / (3 * math.sin(th) ** 0.8 + 0.56)
    m = beta / (1 + beta) if slope_pct > 9 else 0.5
    return (length_m / 22.13) ** m * s


def site_factors(sites):
    WD.mkdir(parents=True, exist_ok=True)
    cache = WD / "site_factors.json"
    have = json.loads(cache.read_text()) if cache.exists() else {}
    rf = None
    for _, s in sites.iterrows():
        if s.fire in have:
            continue
        if rf is None:
            rf = pd.read_csv(RAW / "sciencebase" / "RF7100_CONUS.txt", usecols=["COMID", "CAT_RF7100"]).set_index("COMID")["CAT_RF7100"]
        half = 0.01 if "approximate" in s.location_source else 0.005
        k_us, keys = k_near(s.lat, s.lon, half)
        comid, r_us = r_at(s.lat, s.lon, rf)
        have[s.fire] = dict(comid=comid, r_us=r_us, k_us=k_us, n_mukeys=len(keys), half_deg=half)
        print(f"  {s.fire}: COMID {comid} R {r_us} K {k_us} ({len(keys)} map units)")
        cache.write_text(json.dumps(have, indent=1))
    return have


def main():
    plots = pd.read_csv(CAL / "postfire_plots.csv")
    # sensitivity run: CAL_DROP_CENSORED=1 leaves out plots below the detection limit (writes report_no_censored.json)
    drop = os.environ.get("CAL_DROP_CENSORED") == "1"
    if drop:
        plots = plots[plots.censored.isna()]
    sites = pd.read_csv(CAL / "plot_sites.csv")
    fac = site_factors(sites)
    s = sites.set_index("fire")
    rows = []
    for _, p in plots.iterrows():
        f = fac[p.fire]
        R = f["r_us"] * 17.02
        K = f["k_us"] * 0.1317
        LS = ls_plot(s.loc[p.fire, "slope_pct"], s.loc[p.fire, "length_m"])
        clo, chi = rm.post_fire_c(SEV[p.severity], p.app_year, p.region)
        c = math.sqrt(clo * chi)
        model = R * K * LS * c
        rows.append(dict(p, R=R, K=K, LS=LS, C=c, C_lo=clo, C_hi=chi, model=model,
                         log_ratio=math.log10(p.yield_t_ha / model)))
    df = pd.DataFrame(rows)

    def fit(d):
        per_fire = d.groupby("fire")["log_ratio"].mean()
        return float(per_fire.mean())

    report = {"fit_years": list(FIT_YEARS), "regions": {}}
    for reg, d in df.groupby("region"):
        fitd = d[d.app_year.isin(FIT_YEARS)]
        logs = fit(fitd)
        out = []
        for fire in sorted(fitd.fire.unique()):
            ls_ = fit(fitd[fitd.fire != fire])
            for _, r in d[d.fire == fire].iterrows():
                out.append(dict(fire=fire, severity=r.severity, app_year=int(r.app_year), measured=r.yield_t_ha,
                                standard=r.model, calibrated_heldout=r.model * 10 ** ls_, s_heldout=10 ** ls_,
                                censored=isinstance(r.censored, str)))
        o = pd.DataFrame(out)
        o["err_std"] = np.log10(o.standard / o.measured)
        o["err_cal"] = np.log10(o.calibrated_heldout / o.measured)

        def metrics(sub, col):
            e = sub[col]
            return dict(n=int(len(e)), median_factor=round(float(10 ** np.median(e)), 2),
                        median_abs_factor=round(float(10 ** np.median(np.abs(e))), 2),
                        within_3x=round(float((np.abs(e) <= math.log10(3)).mean()), 2),
                        within_10x=round(float((np.abs(e) <= 1).mean()), 2))
        early, late = o[o.app_year.isin(FIT_YEARS)], o[o.app_year > max(FIT_YEARS)]
        report["regions"][reg] = dict(
            name=REGION_NAME[reg], s=round(10 ** logs, 4), n_fires=int(fitd.fire.nunique()), n_groups=int(len(fitd)),
            fires=sorted(fitd.fire.unique().tolist()),
            s_heldout_range=[round(float(o.s_heldout.min()), 4), round(float(o.s_heldout.max()), 4)],
            heldout_years_0_1=dict(standard=metrics(early, "err_std"), calibrated=metrics(early, "err_cal")),
            heldout_years_2_plus=dict(standard=metrics(late, "err_std"), calibrated=metrics(late, "err_cal")) if len(late) else None,
            rows=o.round(4).to_dict("records"))
    report["sites"] = {k: dict(v, R_si=round(v["r_us"] * 17.02, 1), K_si=round(v["k_us"] * 0.1317, 4)) for k, v in fac.items()}
    if drop:
        (WD / "report_no_censored.json").write_text(json.dumps(report, indent=1, default=float))
        return
    (WD / "report.json").write_text(json.dumps(report, indent=1, default=float))
    df.round(5).to_csv(WD / "plot_model_table.csv", index=False)

    for reg, r in report["regions"].items():
        print(f"\n== {r['name']}: s = {r['s']} from {r['n_fires']} fires, {r['n_groups']} plot groups; "
              f"held-out s {r['s_heldout_range']}")
        for k in ["heldout_years_0_1", "heldout_years_2_plus"]:
            if r[k]:
                print(f"  {k}: standard {r[k]['standard']}\n  {' ' * len(k)}  calibrated {r[k]['calibrated']}")
    print("\n", df[["fire", "severity", "app_year", "yield_t_ha", "R", "K", "LS", "C", "model"]].round(3).to_string())


if __name__ == "__main__":
    main()
