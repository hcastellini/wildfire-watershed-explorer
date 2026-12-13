"""Read the author's corrected (out-of-sample) research numbers from the research repo, read-only.

Source folder: ~/Desktop/Wildfire Project/results/QA/corrected_threshold/  (never written to)
Output: public/data/research.json  (every number the site shows about the research comes from here)

Banned as findings anywhere in the site: the superseded in-sample values (25.8%, ~5x, +14.5 pts, AUC 0.57 to 0.71).
This script never reads the in-sample ("orig") blocks except to assert they are NOT exported.
"""
import hashlib, json
from pathlib import Path
import numpy as np
import pandas as pd
from config import RESEARCH_DIR, OUT

R = RESEARCH_DIR
REPO = R.parents[2]


def sha(p):
    return hashlib.sha256(Path(p).read_bytes()).hexdigest()[:16]


def main():
    summ = json.load(open(R / "oos_summary.json"))
    shuffle = json.load(open(R / "shuffle_oos.json"))
    placebo = pd.read_csv(R / "placebo_oos_runs.csv")
    by_gauge = pd.read_csv(R / "postfire_by_gauge.csv", dtype={"GAGE_ID": str})
    levels = pd.read_csv(R / "modelA_levels_by_gauge.csv", dtype={"GAGE_ID": str})
    sd = pd.read_csv(R / "oos_run" / "sitedays.csv.gz", dtype={"GAGE_ID": str},
                     usecols=["GAGE_ID", "date", "days_since_fire", "post_fire", "is_base", "spike_cv"])
    sd["GAGE_ID"] = sd["GAGE_ID"].str.zfill(8)

    cv = summ["postfire_23"]["cv"]
    g23 = sorted(by_gauge["GAGE_ID"].str.zfill(8))
    # post-fire window 0-2 yr as in the analysis (days 0..730 after fire) at the 23 gauges
    post = sd[(sd["GAGE_ID"].isin(g23)) & (sd["days_since_fire"] >= 0) & (sd["days_since_fire"] <= 730)]
    spikes = post[post["spike_cv"] == 1]
    per = spikes.groupby("GAGE_ID").size().sort_values(ascending=False)
    top3 = per.head(3)
    top3_share_spikes = float(top3.sum() / per.sum())
    days_per = post.groupby("GAGE_ID").size()
    top3_share_days = float(days_per.reindex(top3.index).sum() / days_per.sum())

    # drainage areas of the 23 gauges (committed modeling features, read-only)
    feat = pd.read_csv(REPO / "Clean Data" / "observation_features_turbidity.csv", usecols=["GAGE_ID", "DRAIN_SQKM"],
                       dtype={"GAGE_ID": str}).drop_duplicates("GAGE_ID")
    feat["GAGE_ID"] = feat["GAGE_ID"].str.zfill(8)
    areas = feat[feat["GAGE_ID"].isin(g23)]["DRAIN_SQKM"].astype(float)

    rnd = placebo[placebo["placebo"].astype(str).str.startswith("rand")] if placebo["placebo"].astype(str).str.startswith("rand").any() \
        else placebo[~placebo["placebo"].astype(str).str.startswith("shift")]
    lev = summ["levels"]["all_23"]
    gz = cv["gauge_0_2yr"]
    mde = [m for m in summ["mde"] if m["window"] == "0-2 yr"][0]
    rc = summ["reference_calibration"]

    out = {
        "source": {
            "folder": "results/QA/corrected_threshold/ (research repository, read-only)",
            "files": {f: sha(R / f) for f in ["oos_summary.json", "shuffle_oos.json", "placebo_oos_runs.csv",
                                               "postfire_by_gauge.csv", "modelA_levels_by_gauge.csv", "oos_run/sitedays.csv.gz"]},
            "status": "Preliminary results from a re-analysis in progress (December 2026), not yet peer reviewed.",
        },
        "n_gauges": int(gz["n"]),
        "drainage_km2": {"min": float(areas.min()), "median": float(areas.median()), "max": float(areas.max()), "n": int(areas.size)},
        "levels": {  # flow-adjusted typical turbidity, post-fire / expected
            "ratio": round(lev["pooled_median_x"], 2),
            "ci95": [round(lev["ci95_x"][0], 2), round(lev["ci95_x"][1], 2)],
            "gauges_above_1": int(lev["gauges_above_1"]),
            "per_gauge_min": round(float(levels["post_effect_x"].min()), 2),
            "per_gauge_max": round(float(levels["post_effect_x"].max()), 2),
        },
        "spikes": {  # out-of-sample threshold, 0-2 years after fire
            "reference_pct": round(cv["reference"]["pct"], 1),
            "postfire_0_2yr_pct": round(cv["0-2 yr"]["pct"], 1),
            "postfire_0_1yr_pct": round(cv["0-1 yr"]["pct"], 1),
            "gauges_up": int(gz["up"]),
            "mean_change_pts": round(gz["mean_pts"], 1),
            "ci95_pts": [round(gz["ci95"][0], 1), round(gz["ci95"][1], 1)],
            "placebo_mean_0_2yr_pct": round(float(rnd["0-2 yr"].mean()), 1),
            "placebo_n": int(len(rnd)),
            "top3_share_of_spike_days": round(top3_share_spikes * 100),
            "top3_share_of_postfire_days": round(top3_share_days * 100),
            "mde_pts": round(mde["mde_simulated_pts"], 1),
        },
        "lesson": {  # why judging a model on data it trained on misleads
            "heldout_days_over_old_threshold_pct": round(rc["pooled_heldout_over_thr_in_pct"], 1),
            "intended_pct": 5,
            "heldout_sd_ratio": round(rc["median_sd_heldout"] / rc["median_sd_in"], 1),
        },
        "classifier": {"auc_no_fire": round(shuffle["spike_cv"]["auc_no_fire"], 2),
                       "auc_with_fire": round(shuffle["spike_cv"]["auc_fire"], 2)},
    }
    # guard: none of the superseded in-sample values may appear in the export
    txt = json.dumps(out)
    for banned in ["25.8", "14.5", "0.57", "0.71"]:
        assert banned not in txt, f"banned value {banned} found in research export"
    OUT.mkdir(parents=True, exist_ok=True)
    json.dump(out, open(OUT / "research.json", "w"), indent=1)
    print(json.dumps(out, indent=1))


if __name__ == "__main__":
    main()
