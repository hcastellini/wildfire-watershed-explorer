"""Reference implementation of the app's model chain (MODEL.md steps 1-7), reading the same files the browser reads
from public/data/<ws>/. The browser code in src/model/ mirrors this file; tests compare the two.

Usage:  python reference_model.py [ws ...]      runs every showcase fire at several storms and years
"""
import json, sys
import numpy as np
import rasterio
from numba import njit
from config import OUT, WATERSHEDS

CELL = 30.0
PIX_HA = CELL * CELL / 1e4            # 0.09 ha
BURNABLE = (41, 42, 43, 51, 52, 71, 72, 81, 90, 95)

# ---- step 2: C tables ---------------------------------------------------------------------------------
C_TABLE = {
    11: (0, 0), 12: (0, 0), 21: (0.003, 0.013), 22: (0, 0.003), 23: (0, 0.003), 24: (0, 0.003),
    31: (0.1, 0.45), 51: (0.012, 0.041), 52: (0.012, 0.041), 71: (0.003, 0.013), 72: (0.003, 0.013),
    81: (0.003, 0.013), 82: (0.1, 0.3), 90: (0.003, 0.013), 95: (0.003, 0.013),
}
FOREST_C = {"moist": (0.0001, 0.001), "dry": (0.002, 0.009)}
COVER_PTS = np.array([0, 20, 40, 60, 80, 95], float)
C_G = np.array([0.45, 0.20, 0.10, 0.042, 0.013, 0.003])       # W&S 1978 Table 10, no canopy, G column
C_W = np.array([0.45, 0.24, 0.15, 0.091, 0.043, 0.011])       # W column
C_BURNT_HIGH = 0.375


def c_base_table(forest):
    lo = np.zeros(256, np.float64); hi = np.zeros(256, np.float64)
    for k, (a, b) in C_TABLE.items():
        lo[k], hi[k] = a, b
    for k in (41, 42, 43):
        lo[k], hi[k] = FOREST_C[forest]
    return lo, hi


def c_from_cover(cover):
    """Log-linear interpolation of Table 10 by percent ground cover; returns (G, W) = (low, high)."""
    cover = np.clip(cover, 0, 95)
    return np.exp(np.interp(cover, COVER_PTS, np.log(C_G))), np.exp(np.interp(cover, COVER_PTS, np.log(C_W)))


# ---- step 7: recovery -----------------------------------------------------------------------------------
DRY = {1: (26.5, 11.4, 30.0), 2: (41.2, 12.5, 60.0), 3: (65.9, 23.6, 95.0)}   # a - b ln t, clamp max


def bare_soil(sev, years, forest):
    """Percent bare soil for severity 1 low, 2 moderate, 3 high. years = slider value; 0 means t = 0.25 yr."""
    t = max(years, 0.25)
    a, b, mx = DRY[sev]
    dry = float(np.clip(a - b * np.log(t), 0, mx))
    if forest == "dry":
        return dry
    dry_high = float(np.clip(65.9 - 23.6 * np.log(t), 0, 95))
    moist_high = float(np.clip(58.0 - 29.0 * np.log(t), 0, 95))
    if sev == 3:
        return moist_high
    ratio = moist_high / dry_high if dry_high > 0 else 0.0
    return float(np.clip(dry * ratio, 0, mx))


def post_fire_c(sev, years, forest):
    """Table 10 C at the ground cover left this many years after fire (low, high)."""
    cover = 100.0 - bare_soil(sev, years, forest)
    g, w = c_from_cover(cover)
    return float(g), float(w)


# Table 10 has no forest floor: at full cover it gives 0.003-0.011, above undisturbed forest. Land whose pre-fire C
# is below that gets only Table 10's excess over full cover, so C returns to its pre-fire value once the ground is
# covered again; other land keeps the larger of the two (MODEL.md step 7, Assumption A8).
C_FULL_COVER = tuple(float(v) for v in c_from_cover(95.0))


def c_after_fire(c_cover, c_base, c_full):
    return np.where(c_base < c_full, c_base + np.maximum(c_cover - c_full, 0), np.maximum(c_cover, c_base))


YEARS_MAX, YEARS_MEASURED, DEBRIS_YEARS_DATA = 20, 7, 2
# Debris flows after the first season (MODEL.md step 4, "Later years"; Assumption A9): each class's dNBR scaled by the share of its
# first-season bare ground still bare. Class k: 0 MTBS unburned-to-low, 1 low, 2 moderate, 3 high.
DNBR_MID = (50, 185, 465, 830)
DNBR_MOD_MIN, DNBR_BURNED_MIN = 270, 100


def x1_share(lo, hi, s):
    """Share of a class's dNBR range [lo, hi], scaled by s, still at 270 or more (moderate or high)."""
    return float(np.clip((hi * s - DNBR_MOD_MIN) / ((hi - lo) * s), 0, 1)) if s > 0 else 0.0


def dnbr_scale(k, years, forest):
    s = max(k, 1)
    b0 = bare_soil(s, 0, forest)
    return bare_soil(s, years, forest) / b0 if b0 > 0 else 0.0


# ---- step 3: SDR ----------------------------------------------------------------------------------------
def sdr_of(ic):
    return 0.8 / (1.0 + np.exp((0.5 - ic) / 2.0))


# ---- storm energy (W&S 1978 metric) ---------------------------------------------------------------------
def storm_ei(i15):
    e = 0.283 if i15 > 76 else 0.119 + 0.0873 * np.log10(i15)
    p = 0.5 * i15
    return e * p * i15          # MJ mm ha-1 h-1


# ---- step 4: Staley M1, 15 min --------------------------------------------------------------------------
M1 = dict(b=-3.63, c1=0.41, c2=0.67, c3=0.70)
DNBR = {0: (0, 0), 1: (100, 269), 2: (270, 659), 3: (660, 1000)}
DNBR_MTBS_UNBURNED_LOW = (0, 99)


def staley(x1, x2, x3, i15):
    r = i15 * 0.25
    x = M1["b"] + M1["c1"] * x1 * r + M1["c2"] * x2 * r + M1["c3"] * x3 * r
    return 1.0 / (1.0 + np.exp(-x))


# ---- steps 5-6 ------------------------------------------------------------------------------------------
SSC_PER_NTU = (1.75, 1.35)          # turbidity = SSC / ratio; low turbidity uses 1.75


def treatment_level(ntu):
    return "normal" if ntu < 15 else ("harder" if ntu <= 100 else "much harder")


def fish_sev(ssc, hours=24.0):
    if ssc <= 0:
        return 0.0
    return 1.0642 + 0.6068 * np.log(hours) + 0.7384 * np.log(ssc)


def fish_level(sev):
    return "low" if sev < 4 else ("moderate" if sev < 9 else "high")


# ---- data -----------------------------------------------------------------------------------------------
class Watershed:
    def __init__(self, ws):
        d = OUT / ws
        self.ws = ws
        self.meta = json.load(open(d / "meta.json"))
        rd = lambda n: rasterio.open(d / n).read(1)
        fd = rd("fdir.tif")
        self.H, self.W = fd.shape
        self.dom = fd != 255
        self.code = np.where(self.dom, fd & 15, 255).astype(np.int16)
        self.steep = self.dom & ((fd & 16) > 0)
        self.kls = np.where(self.dom, rd("kls.tif").astype(np.float64) * 1e-4, 0.0)
        icb = rd("icb.tif"); ici = rd("ici.tif")
        self.stream = self.dom & (icb == 255)
        self.icb = icb.astype(np.float64) / 16 - 14
        self.ici = ici.astype(np.float64) / 16 - 14
        self.nlcd = rd("nlcd.tif")
        kf = rd("kf.tif")
        self.kf = np.where(kf == 255, 0, kf).astype(np.float64) / 100
        self.cat = rd("cat.tif").astype(np.int64)
        r = np.array([0.0] + [c["r"] for c in self.meta["catchments"]])
        self.R = r[self.cat]
        self.cat_fl = np.array([-1] + [c["fl"] for c in self.meta["catchments"]])
        net = json.load(open(d / "network.geojson"))["features"]
        net = sorted(net, key=lambda f: f["properties"]["i"])
        self.fl_dn = np.array([f["properties"]["dn"] for f in net])
        self.fl_q = np.array([f["properties"]["q"] for f in net])
        self.fl_da = np.array([f["properties"]["da"] for f in net])
        self.fl_name = [f["properties"]["name"] for f in net]
        qin = np.zeros(self.fl_q.size)
        for i, j in enumerate(self.fl_dn):
            if j >= 0:
                qin[j] += self.fl_q[i]
        # share of inflowing water (and so sediment) that stays in the channel; < 1 below diversions
        self.fl_pass = np.where(qin > 0, np.minimum(1.0, self.fl_q / np.maximum(qin, 1e-9)), 1.0)
        lo, hi = c_base_table(self.meta["forest"])
        self.cb_lo = lo[self.nlcd]; self.cb_hi = hi[self.nlcd]
        self.cb_mid = np.sqrt(np.maximum(self.cb_lo, 1e-6) * np.maximum(self.cb_hi, 1e-6))
        self.burnable = self.dom & np.isin(self.nlcd, BURNABLE)
        self.ds, self.order = flow_order(self.code, self.H, self.W)

    def mtbs(self, fire_id):
        return rasterio.open(OUT / self.ws / f"mtbs_{fire_id}.tif").read(1)


@njit(cache=True)
def _flow(code, H, W):
    DR = np.array([-1, -1, 0, 1, 1, 1, 0, -1]); DC = np.array([0, 1, 1, 1, 0, -1, -1, -1])
    n = H * W
    ds = np.full(n, -1, np.int64)
    indeg = np.zeros(n, np.int64)
    for i in range(n):
        c = code[i]
        if c < 0 or c > 7:
            continue
        j = (i // W + DR[c]) * W + (i % W + DC[c])
        ds[i] = j
        indeg[j] += 1
    order = np.empty(n, np.int64); tail = 0
    for i in range(n):
        if code[i] != 255 and indeg[i] == 0:
            order[tail] = i; tail += 1
    head = 0
    while head < tail:
        i = order[head]; head += 1
        j = ds[i]
        if j >= 0:
            indeg[j] -= 1
            if indeg[j] == 0:
                order[tail] = j; tail += 1
    return ds, order[:tail]


def flow_order(code, H, W):
    return _flow(code.ravel().astype(np.int64), H, W)


@njit(cache=True)
def _acc(order, ds, w):
    a = w.copy()
    for k in range(order.size):
        i = order[k]; j = ds[i]
        if j >= 0:
            a[j] += a[i]
    return a


# ---- the chain -------------------------------------------------------------------------------------------
def run(w: Watershed, sev, years=0, i15=24.0, dnbr=None, c_scale=None, burned_sdr=False):
    """sev: int8 array (H, W): 0 unburned, 1 low, 2 moderate, 3 high (only burnable domain pixels count).
    dnbr: optional (lo, hi) arrays for real fires; drawn fires use Key & Benson class ranges.
    c_scale: optional (low, high) multipliers on post-fire C (calibration to plot data, MODEL.md step 2b).
    burned_sdr: use the burned-cover connectivity (ici) for the delivery ratio of every burned pixel."""
    forest = w.meta["forest"]
    sev = np.where(w.burnable, sev, 0)
    burned = sev > 0
    res = dict(area_km2=float(burned.sum() * CELL * CELL / 1e6))
    cpl = np.zeros(sev.shape); cph = np.zeros(sev.shape)
    for s in (1, 2, 3):
        g, ww = post_fire_c(s, years, forest)
        if c_scale is not None:
            g, ww = g * c_scale[0], ww * c_scale[1]
        m = sev == s
        cpl[m] = g; cph[m] = ww
    if c_scale is None:
        cpl = np.where(burned, c_after_fire(cpl, w.cb_lo, C_FULL_COVER[0]), w.cb_lo)
        cph = np.where(burned, c_after_fire(cph, w.cb_hi, C_FULL_COVER[1]), w.cb_hi)
    else:  # the calibrated chain keeps its documented rule, C_cal = max(C_before, s x C_after) (step 2b)
        cpl = np.where(burned, np.maximum(cpl, w.cb_lo), w.cb_lo)
        cph = np.where(burned, np.maximum(cph, w.cb_hi), w.cb_hi)
    rk = w.R * w.kls
    a_before_lo = rk * w.cb_lo; a_before_hi = rk * w.cb_hi
    a_after_lo = rk * cpl; a_after_hi = rk * cph
    # area-weighted means over the burned pixels, t/ha/yr
    nb = max(burned.sum(), 1)
    res["erosion_before"] = (a_before_lo[burned].sum() / nb, a_before_hi[burned].sum() / nb)
    res["erosion_after"] = (a_after_lo[burned].sum() / nb, a_after_hi[burned].sum() / nb)
    res["erosion_after_by_sev"] = {s: (float(np.median(a_after_lo[sev == s])), float(np.median(a_after_hi[sev == s]))) for s in (1, 2, 3) if (sev == s).any()}
    # SDR range
    sdr_lo = np.where(w.stream, 1.0, sdr_of(w.icb))
    with np.errstate(divide="ignore", invalid="ignore"):
        f = np.log(cph / w.cb_mid) / np.log(C_BURNT_HIGH / w.cb_mid)
    f = np.where(burned, np.clip(np.nan_to_num(f), 0, 1), 0)
    sdr_hi = np.where(w.stream, 1.0, sdr_of(w.icb + f * (w.ici - w.icb)))
    if burned_sdr:
        sdr_lo = sdr_hi = np.where(w.stream, 1.0, sdr_of(w.ici))
    d_lo = np.where(burned, (a_after_lo - a_before_lo) * sdr_lo, 0) * PIX_HA          # t/yr extra delivered
    d_hi = np.where(burned, (a_after_hi - a_before_hi) * sdr_hi, 0) * PIX_HA
    ei = storm_ei(i15)
    s_lo = np.where(burned, ei * w.kls * (cpl - w.cb_lo) * sdr_lo, 0) * PIX_HA      # t per storm
    s_hi = np.where(burned, ei * w.kls * (cph - w.cb_hi) * sdr_hi, 0) * PIX_HA
    res["delivered_t_yr"] = (d_lo.sum(), d_hi.sum())
    res["eroded_extra_t_yr"] = (((a_after_lo - a_before_lo) * burned).sum() * PIX_HA, ((a_after_hi - a_before_hi) * burned).sum() * PIX_HA)
    res["storm_t"] = (s_lo.sum(), s_hi.sum())
    # route by catchment -> flowline
    nfl = w.fl_dn.size
    def route(arr):
        L = np.zeros(nfl)
        fl_ = w.cat_fl[w.cat[burned]]
        ok_ = fl_ >= 0
        np.add.at(L, fl_[ok_], arr[burned][ok_])
        own = L.copy()
        for i in range(nfl):                      # upstream first; diverted water takes its share of sediment
            j = w.fl_dn[i]
            if j >= 0:
                L[j] += L[i] * w.fl_pass[j]
        return L, own
    Ly_lo, own = route(d_lo); Ly_hi, _ = route(d_hi)
    Ls_lo, _ = route(s_lo); Ls_hi, _ = route(s_hi)
    with np.errstate(divide='ignore', invalid='ignore'):
        qq = np.where(w.fl_q > 0, w.fl_q, np.nan)
        res['fl_storm'] = (11.57 * Ls_lo / qq, 11.57 * Ls_hi / qq)      # every flowline, mg/L added on a storm day
    touched = np.flatnonzero(own > 0)
    if touched.size == 0:
        # a burn with no extra sediment: ground cover is back to its pre-fire value (step 7)
        res["points"] = []
        res["recovered"] = bool(burned.any())
        res["debris"] = debris(w, sev, i15, dnbr, years)
        return res
    # burn outlet: start at the flowline carrying the most extra load, follow it downstream, and stop at the last
    # flowline where more fire sediment still joins (from its own burned ground or from a burned tributary).
    # Below that point the fire load only gets diluted, so concentrations can only fall downstream.
    start = int(touched[np.argmax(Ly_hi[touched])])
    # a few NHDPlus side channels have no flow estimate (q = 0): start at the first reach below with one
    while w.fl_q[start] <= 0 and w.fl_dn[start] >= 0:
        start = int(w.fl_dn[start])
    path = []
    i = start
    while i >= 0:
        path.append(i); i = w.fl_dn[i]
    last = 0
    for k in range(1, len(path)):
        i, up = path[k], path[k - 1]
        if Ly_hi[i] - Ly_hi[up] * w.fl_pass[i] > 1e-9 * max(Ly_hi[i], 1e-12):
            last = k
    path = path[last:]
    bo = path[0]
    pts = [("burn outlet", bo)]
    g = None
    gfl = {gg["fl"]: gg for gg in w.meta["gauges"]}
    for i in path[1:]:
        if i in gfl:
            g = gfl[i]; pts.append((f"gauge {g['site']}", i)); break
    tfl = w.meta["town"]["fl"]
    if tfl in path:
        pts.append((f"town {w.meta['town']['name']}", tfl))
    end = path.index(tfl) + 1 if tfl in path else len(path)
    res["path"] = [dict(fl=int(i), storm=(11.57 * Ls_lo[i] / w.fl_q[i], 11.57 * Ls_hi[i] / w.fl_q[i])) for i in path[:end]]
    beyond = set(path[end:])
    res["loaded"] = [[int(i), 11.57 * Ls_lo[i] / w.fl_q[i], 11.57 * Ls_hi[i] / w.fl_q[i]] for i in range(nfl) if Ls_hi[i] > 0 and w.fl_q[i] > 0 and i not in beyond]
    res["points"] = []
    for name, i in pts:
        q = w.fl_q[i]
        avg = (0.0317 * Ly_lo[i] / q, 0.0317 * Ly_hi[i] / q)
        storm = (11.57 * Ls_lo[i] / q, 11.57 * Ls_hi[i] / q)
        ntu = (storm[0] / SSC_PER_NTU[0], storm[1] / SSC_PER_NTU[1])
        sevf = (fish_sev(storm[0]), fish_sev(storm[1]))
        res["points"].append(dict(name=name, fl=i, q=q, da=w.fl_da[i], dC_avg=avg, dC_storm=storm, ntu=ntu,
                                  treat=(treatment_level(ntu[0]), treatment_level(ntu[1])),
                                  fish=(fish_level(sevf[0]), fish_level(sevf[1])), sev=sevf))
    res["debris"] = debris(w, sev, i15, dnbr, years)
    return res


def debris(w, sev, i15, dnbr=None, years=0):
    """USGS M1 likelihood per small burned drainage; after year 0 each class's dNBR is scaled for recovery."""
    forest = w.meta["forest"]
    valid = w.dom.ravel().astype(np.float64)
    if dnbr is None:
        lo = np.zeros(sev.shape); hi = np.zeros(sev.shape)
        for s_ in (1, 2, 3):
            lo[sev == s_], hi[sev == s_] = DNBR[s_]
    else:
        lo, hi = dnbr
    k = np.select([lo >= 660, lo >= 270, lo >= 100, hi > 0], [3, 2, 1, 0], -1).ravel()
    burned = (sev > 0).ravel()
    steep = w.steep.ravel()
    acc = _acc(w.order, w.ds, valid)
    a_b = _acc(w.order, w.ds, burned.astype(np.float64))
    n_k = [_acc(w.order, w.ds, (k == c).astype(np.float64)) for c in range(4)]
    st = {c: _acc(w.order, w.ds, ((sev.ravel() == c) & steep).astype(np.float64)) for c in (2, 3)}
    a_kf = _acc(w.order, w.ds, w.kf.ravel() * valid)
    px_km2 = CELL * CELL / 1e6
    amin, amax = 0.2 / px_km2, 8.0 / px_km2
    ds = w.ds
    dsa = np.where(ds >= 0, acc[np.maximum(ds, 0)], np.inf)
    outl = (valid > 0) & (acc >= amin) & (acc <= amax) & (dsa > amax) & (a_b > 0)
    idx = np.flatnonzero(outl)
    sc = [dnbr_scale(c, years, forest) for c in range(4)]
    out = dict(n=int(idx.size), extended=years > DEBRIS_YEARS_DATA)
    present = [bool((k == c).any()) for c in range(4)]
    if not any(p and DNBR_MID[c] * sc[c] >= DNBR_BURNED_MIN for c, p in enumerate(present)):
        return dict(out, not_applicable="recovered")
    rng = [DNBR_MTBS_UNBURNED_LOW, DNBR[1], DNBR[2], DNBR[3]]
    a = acc[idx]
    x1 = sum(x1_share(*rng[c], sc[c]) * st[c][idx] for c in (2, 3)) / a
    x2_lo = sum(rng[c][0] * sc[c] * n_k[c][idx] for c in range(4)) / a / 1000
    x2_hi = sum(rng[c][1] * sc[c] * n_k[c][idx] for c in range(4)) / a / 1000
    x3 = a_kf[idx] / a
    p_lo = staley(x1, x2_lo, x3, i15)
    p_hi = staley(x1, x2_hi, x3, i15)
    return dict(out, p_max=(float(p_lo.max()) if idx.size else 0, float(p_hi.max()) if idx.size else 0),
                n_over_50=(int((p_lo >= 0.5).sum()), int((p_hi >= 0.5).sum())), idx=idx, p_lo=p_lo, p_hi=p_hi)


def mtbs_sev(m):
    """MTBS thematic classes -> app severity: 2 low -> 1, 3 moderate -> 2, 4 high -> 3; 1 (unburned to low) -> 0."""
    s = np.zeros(m.shape, np.int8)
    s[m == 2] = 1; s[m == 3] = 2; s[m == 4] = 3
    lo = np.zeros(m.shape); hi = np.zeros(m.shape)
    lo[m == 1], hi[m == 1] = DNBR_MTBS_UNBURNED_LOW
    for c, k in ((2, 1), (3, 2), (4, 3)):
        lo[m == c], hi[m == c] = DNBR[k]
    return s, (lo, hi)


def fmt(r):
    return f"{r[0]:.3g}–{r[1]:.3g}"


if __name__ == "__main__":
    only = sys.argv[1:] or list(WATERSHEDS)
    for ws in only:
        w = Watershed(ws)
        print(f"== {ws} ({w.meta['area_km2']} km2, forest {w.meta['forest']})")
        for f in w.meta["fires"]:
            sev, dn = mtbs_sev(w.mtbs(f["id"]))
            for years, i15 in ((0, 24), (1, 24), (0, 48), (3, 24)):
                r = run(w, sev, years, i15, dn)
                print(f"  {f['name']} yrs={years} i15={i15}: burned {r['area_km2']:.0f} km2; erosion before {fmt(r['erosion_before'])} after {fmt(r['erosion_after'])} t/ha/yr;"
                      f" extra eroded {fmt(r['eroded_extra_t_yr'])} t/yr, delivered {fmt(r['delivered_t_yr'])} t/yr; storm {fmt(r['storm_t'])} t")
                print("     median after-fire erosion by severity (t/ha/yr):", {k: fmt(v) for k, v in r["erosion_after_by_sev"].items()})
                for p in r["points"]:
                    print(f"     {p['name']:<34} Q {p['q']:8.2f} m3/s DA {p['da']:7.0f} km2  dC_avg {fmt(p['dC_avg'])} mg/L  storm {fmt(p['dC_storm'])} mg/L"
                          f"  NTU {fmt(p['ntu'])} treat {p['treat']} fish {p['fish']}")
                if "debris" in r:
                    d = r["debris"]
                    print(f"     debris: {d['n']} drainages, max P {fmt(d['p_max'])}, P>=50%: {d['n_over_50']}")
