"""Write test fixtures (Python reference results) and the story numbers (public/data/story.json).

The story on the home page uses the High Park Fire (Poudre) with the same model the sandbox runs in the browser.
tests/engine.test.js checks that the browser engine reproduces tests/fixtures/reference.json.
"""
import json
import numpy as np
import rasterio
from PIL import Image
from pyproj import Transformer
from config import ROOT, OUT, WATERSHEDS
from reference_model import Watershed, run, mtbs_sev, YEARS_MAX

CASES = [(0, 24), (2, 48), (5, 12), (12, 24)]


def tolist(x):
    if isinstance(x, dict):
        return {k: tolist(v) for k, v in x.items() if k not in ("idx", "p_lo", "p_hi")}
    if isinstance(x, (list, tuple)):
        return [tolist(v) for v in x]
    if isinstance(x, (np.floating, np.integer)):
        return x.item()
    return x


def main():
    fixtures = []
    story = None
    for ws in WATERSHEDS:
        w = Watershed(ws)
        for f in w.meta["fires"]:
            sev, dn = mtbs_sev(w.mtbs(f["id"]))
            for years, i15 in CASES:
                r = run(w, sev, years, i15, dn)
                fixtures.append(dict(ws=ws, fire=f["id"], years=years, i15=i15, recovered=bool(r.get("recovered")),
                                     area_km2=r["area_km2"], erosion_before=r["erosion_before"], erosion_after=r["erosion_after"],
                                     delivered=r["delivered_t_yr"], storm=r["storm_t"],
                                     points=[dict(name=p["name"], fl=p["fl"], dC_avg=p["dC_avg"], dC_storm=p["dC_storm"]) for p in r["points"]],
                                     debris=(dict(n=r["debris"]["n"], p_max=r["debris"]["p_max"], n_over_50=r["debris"]["n_over_50"])
                                             if "p_max" in r["debris"] else dict(n=r["debris"]["n"], not_applicable=r["debris"]["not_applicable"]))))
            if ws == "poudre" and f["name"].startswith("High Park"):
                story = make_story(w, f, sev, dn)
    (ROOT / "tests" / "fixtures").mkdir(parents=True, exist_ok=True)
    json.dump(tolist(fixtures), open(ROOT / "tests" / "fixtures" / "reference.json", "w"), indent=1)
    json.dump(tolist(story), open(OUT / "story.json", "w"), separators=(",", ":"))
    print("fixtures:", len(fixtures), "story points:", [p["name"] for p in story["points"]])


def make_story(w, f, sev, dn):
    i15 = 24
    r = run(w, sev, 0, i15, dn)
    T = w.meta["grid"]["transform"]
    tf = Transformer.from_crs(w.meta["grid"]["epsg"], 4326, always_xy=True)
    d = r["debris"]
    drains = []
    for j, plo, phi in zip(d["idx"], d["p_lo"], d["p_hi"]):
        row, col = divmod(int(j), w.W)
        lon, lat = tf.transform(T[2] + (col + 0.5) * T[0], T[5] + (row + 0.5) * T[4])
        drains.append([round(lon, 5), round(lat, 5), round(float(plo), 3), round(float(phi), 3)])
    rec = []
    for y in range(0, YEARS_MAX + 1):
        rr = run(w, sev, y, i15, dn)
        town = [p for p in rr["points"] if p["name"].startswith("town")]
        rec.append(dict(years=y, delivered=rr["delivered_t_yr"], erosion_after=rr["erosion_after"],
                        town_ntu=town[0]["ntu"] if town else None))
    # severity image cropped to the fire
    m = w.mtbs(f["id"])
    rows = np.flatnonzero((m > 0).any(1)); cols = np.flatnonzero((m > 0).any(0))
    r0, r1, c0, c1 = rows[0], rows[-1] + 1, cols[0], cols[-1] + 1
    colors = {1: (255, 247, 188), 2: (254, 196, 79), 3: (236, 112, 20), 4: (140, 45, 4)}
    sub = m[r0:r1, c0:c1]
    img = np.zeros(sub.shape + (4,), np.uint8)
    for k, c in colors.items():
        img[sub == k] = (*c, 235)
    Image.fromarray(img, "RGBA").save(OUT / "poudre" / "story_severity.png", optimize=True)
    corner = lambda c, rr_: [round(v, 6) for v in tf.transform(T[2] + c * T[0], T[5] + rr_ * T[4])]
    return dict(
        ws="poudre", fire=dict(id=f["id"], name=f["name"], year=f["year"], acres_total=f["acres_total"],
                               burned_km2_in_domain=f["burned_km2_in_domain"], severity_share=f["severity_share"]),
        i15=i15, area_km2=r["area_km2"], erosion_before=r["erosion_before"], erosion_after=r["erosion_after"],
        delivered=r["delivered_t_yr"], storm=r["storm_t"],
        points=[dict(name=p["name"], fl=int(p["fl"]), q=p["q"], da=p["da"], dC_avg=p["dC_avg"], dC_storm=p["dC_storm"], ntu=p["ntu"],
                     treat=p["treat"], fish=p["fish"], sev=p["sev"]) for p in r["points"]],
        path=r["path"],
        loaded=[[i, round(a, 2), round(b, 2)] for i, a, b in r["loaded"]],
        debris=dict(n=d["n"], p_max=d["p_max"], n_over_50=d["n_over_50"], drainages=drains),
        recovery=rec,
        severity_image=dict(url="poudre/story_severity.png", corners=[corner(c0, r0), corner(c1, r0), corner(c1, r1), corner(c0, r1)]),
    )


if __name__ == "__main__":
    main()
