"""Run the pre-registered downstream checks (work/calibration/preregistered_checks.md) for the standard and the
calibrated chain: High Park at Fort Collins and Holiday Farm at Eugene-Springfield, 24 mm/h storm, years 0."""
import json
from config import WORK, WATERSHEDS
from reference_model import Watershed, run, mtbs_sev

rep = json.loads((WORK / "calibration" / "report.json").read_text())
SCALE = {reg: tuple(r["s_heldout_range"]) for reg, r in rep["regions"].items()}
CHECKS = {"poudre": ("High Park", (276, 4200)), "mckenzie": ("Holiday Farm", (50, 500))}
CHAINS = {"standard": dict(), "calibrated": None}

out = {}
for ws, (fname, (olo, ohi)) in CHECKS.items():
    w = Watershed(ws)
    f = [x for x in w.meta["fires"] if x["name"].startswith(fname)][0]
    sev, dn = mtbs_sev(w.mtbs(f["id"]))
    for chain in CHAINS:
        kw = {} if chain == "standard" else dict(c_scale=SCALE[w.meta["forest"]], burned_sdr=True)
        r = run(w, sev, 0, 24.0, dn, **kw)
        pts = {p["name"].split()[0]: p for p in r["points"]}
        town = [p for p in r["points"] if p["name"].startswith("town")][0]
        lo, hi = town["ntu"]
        ok = lo <= ohi and hi >= olo
        out[f"{fname} / {chain}"] = dict(town_ntu=[round(lo), round(hi)], observed=[olo, ohi], pass_=bool(ok),
                                         erosion_after=[round(x, 2) for x in r["erosion_after"]],
                                         delivered=[round(x) for x in r["delivered_t_yr"]],
                                         outlet_storm_mgL=[round(x) for x in r["points"][0]["dC_storm"]])
        print(f"{fname:13s} {chain:10s} town NTU {lo:8.0f} to {hi:8.0f}  observed {olo}-{ohi}  {'PASS' if ok else 'FAIL'}"
              f" | hillslope {r['erosion_after'][0]:.1f}-{r['erosion_after'][1]:.1f} t/ha/yr | delivered {r['delivered_t_yr'][0]:.0f}-{r['delivered_t_yr'][1]:.0f} t/yr"
              f" | below burn storm {r['points'][0]['dC_storm'][0]:.0f}-{r['points'][0]['dC_storm'][1]:.0f} mg/L")
out["scale_used"] = SCALE
# sensitivity (not part of the pre-registered decision): calibration refit without the censored plots
nc = WORK / "calibration" / "report_no_censored.json"
if nc.exists():
    sc = {reg: tuple(r["s_heldout_range"]) for reg, r in json.loads(nc.read_text())["regions"].items()}
    sens = {"scale_used": sc}
    for ws, (fname, (olo, ohi)) in CHECKS.items():
        w = Watershed(ws)
        f = [x for x in w.meta["fires"] if x["name"].startswith(fname)][0]
        sev, dn = mtbs_sev(w.mtbs(f["id"]))
        r = run(w, sev, 0, 24.0, dn, c_scale=sc[w.meta["forest"]], burned_sdr=True)
        lo, hi = [p for p in r["points"] if p["name"].startswith("town")][0]["ntu"]
        sens[fname] = dict(town_ntu=[round(lo), round(hi)], observed=[olo, ohi], pass_=bool(lo <= ohi and hi >= olo))
        print(f"sensitivity, no censored plots: {fname} town NTU {lo:.0f} to {hi:.0f}")
    out["sensitivity_no_censored"] = sens
(WORK / "calibration" / "downstream_check.json").write_text(json.dumps(out, indent=1))

# ---- summary for the app (erosion "i" dialog): read from the files above, never typed by hand ----
from config import OUT                                   # noqa: E402
app = {"decision": "standard", "fit_years": rep["fit_years"], "regions": {}, "downstream": []}
for reg, r in rep["regions"].items():
    h = r["heldout_years_0_1"]
    app["regions"][reg] = dict(name=r["name"], s=r["s"], s_range=r["s_heldout_range"], n_fires=r["n_fires"], n_groups=r["n_groups"],
                               standard_median_factor=h["standard"]["median_factor"], calibrated_median_factor=h["calibrated"]["median_factor"],
                               calibrated_median_abs_factor=h["calibrated"]["median_abs_factor"])
for ws, (fname, obs) in CHECKS.items():
    s_, c_ = out[f"{fname} / standard"], out[f"{fname} / calibrated"]
    app["downstream"].append(dict(fire=fname, town=Watershed(ws).meta["town"]["name"], observed=list(obs),
                                  standard=s_["town_ntu"], calibrated=c_["town_ntu"], pass_standard=s_["pass_"], pass_calibrated=c_["pass_"]))
app["decision"] = "calibrated" if all(d["pass_calibrated"] for d in app["downstream"]) else "standard"
(OUT / "calibration.json").write_text(json.dumps(app, indent=1))
print("app summary:", json.dumps(app)[:400])
