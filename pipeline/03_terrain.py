"""Step 03: terrain, flow routing, RUSLE LS, KLS, baseline C and the InVEST SDR (precomputed at baseline cover).

Equations follow natcap/invest src/natcap/invest/sdr/sdr.py (Apache-2.0), see MODEL.md steps 2-3:
  LS  : Desmet & Govers (1996) with InVEST's sqrt(upslope area) convention, McCool (1987) S, l_max = 122
  SDR : Borselli et al. (2008) connectivity index, SDR = 0.8 / (1 + exp((0.5 - IC)/2))
Routing is D8 (pysheds). Streams: upslope area >= 1000 pixels (InVEST default threshold).

Output: work/<ws>/terrain.npz with arrays restricted to the DEM-derived domain.
"""
import json, sys, heapq
import numpy as np
import rasterio
from rasterio.features import rasterize
import geopandas as gpd
import pandas as pd
from numba import njit
from pysheds.grid import Grid
from scipy import ndimage
from config import *

# D8 codes used by pysheds with this dirmap: N, NE, E, SE, S, SW, W, NW
DIRMAP = (64, 128, 1, 2, 4, 8, 16, 32)
# our compact code 0..7 in the same order, with row/col offsets
DR = np.array([-1, -1, 0, 1, 1, 1, 0, -1], dtype=np.int64)
DC = np.array([0, 1, 1, 1, 0, -1, -1, -1], dtype=np.int64)

TFA = 1000          # stream threshold, pixels
L_MAX = 122.0
SDR_MAX, IC0, K_B = 0.8, 0.5, 2.0
# first-year high-severity C: W&S 1978 Table 10 at 5% ground cover, geometric mean of G (0.367) and W (0.384) columns
C_BURNT_HIGH = 0.375

# Baseline C by NLCD class (MODEL.md step 2): (low, high); forests depend on forest type
C_TABLE = {
    11: (0, 0), 12: (0, 0), 21: (0.003, 0.013), 22: (0, 0.003), 23: (0, 0.003), 24: (0, 0.003),
    31: (0.1, 0.45), 51: (0.012, 0.041), 52: (0.012, 0.041), 71: (0.003, 0.013), 72: (0.003, 0.013),
    81: (0.003, 0.013), 82: (0.1, 0.3), 90: (0.003, 0.013), 95: (0.003, 0.013),
}
FOREST_C = {"moist": (0.0001, 0.001), "dry": (0.002, 0.009)}


def c_lookup(forest):
    t = dict(C_TABLE)
    for k in (41, 42, 43):
        t[k] = FOREST_C[forest]
    return t


@njit(cache=True)
def downstream_index(code, valid, H, W):
    n = H * W
    ds = np.full(n, -1, dtype=np.int64)
    for i in range(n):
        if not valid[i]:
            continue
        c = code[i]
        if c < 0 or c > 7:
            continue
        r = i // W + DR[c]; cc = i % W + DC[c]
        if r < 0 or r >= H or cc < 0 or cc >= W:
            continue
        j = r * W + cc
        if valid[j]:
            ds[i] = j
    return ds


@njit(cache=True)
def accumulate(order, ds, w):
    acc = w.copy()
    for k in range(order.size):
        i = order[k]
        j = ds[i]
        if j >= 0:
            acc[j] += acc[i]
    return acc


@njit(cache=True)
def d_dn(order_desc, ds, stream, weight_len):
    """Weighted distance to stream along the flow path: sum of d_i/(W_i S_i). Stream pixels = 0."""
    out = np.zeros(order_desc.size if False else ds.size, dtype=np.float64)
    for k in range(order_desc.size):
        i = order_desc[k]
        if stream[i]:
            out[i] = 0.0
            continue
        j = ds[i]
        out[i] = weight_len[i] + (out[j] if j >= 0 else 0.0)
    return out


@njit(cache=True)
def kahn_order(ds):
    n = ds.size
    indeg = np.zeros(n, dtype=np.int64)
    for i in range(n):
        if ds[i] >= 0:
            indeg[ds[i]] += 1
    order = np.empty(n, dtype=np.int64)
    head = 0; tail = 0
    for i in range(n):
        if indeg[i] == 0:
            order[tail] = i; tail += 1
    while head < tail:
        i = order[head]; head += 1
        j = ds[i]
        if j >= 0:
            indeg[j] -= 1
            if indeg[j] == 0:
                order[tail] = j; tail += 1
    return order[:tail]


@njit(cache=True)
def reaches(order, ds, target):
    """True for pixels whose flow path passes through target (processed downstream-first)."""
    out = np.zeros(ds.size, dtype=np.bool_)
    out[target] = True
    for k in range(order.size - 1, -1, -1):
        i = order[k]
        j = ds[i]
        if i != target and j >= 0 and out[j]:
            out[i] = True
    return out


@njit(cache=True)
def flood_codes(dem, H, W):
    """Priority-flood (Barnes et al. 2014) parent directions: every pixel points to the neighbour that reached
    it from the grid edge, so the result is loop-free and drains every pixel to the edge. Ties (flats) are
    broken first-in-first-out, which spreads flow across flats toward their outlet."""
    n = H * W
    code = np.full(n, -1, dtype=np.int64)
    closed = np.zeros(n, dtype=np.bool_)
    heap = [(dem[0], 0, 0)]
    heap.pop()
    cnt = 0
    for i in range(n):
        r = i // W; c = i % W
        if r == 0 or c == 0 or r == H - 1 or c == W - 1:
            closed[i] = True
            heapq.heappush(heap, (dem[i], cnt, i)); cnt += 1
    while len(heap) > 0:
        z, _, i = heapq.heappop(heap)
        r = i // W; c = i % W
        for k in range(8):
            rr = r + DR[k]; cc = c + DC[k]
            if rr < 0 or rr >= H or cc < 0 or cc >= W:
                continue
            j = rr * W + cc
            if closed[j]:
                continue
            closed[j] = True
            code[j] = (k + 4) % 8
            zj = dem[j] if dem[j] > z else z
            heapq.heappush(heap, (zj, cnt, j)); cnt += 1
    return code


def fix_flats(code, dem, H, W, eps=1e-6):
    from collections import deque
    nod = np.argwhere(code < 0)
    nod = [(r, c) for r, c in nod if 0 < r < H - 1 and 0 < c < W - 1]
    if not nod:
        return 0
    todo = set(nod)
    q = deque()
    for (r, c) in nod:
        best = None
        for k in range(8):
            rr, cc = r + DR[k], c + DC[k]
            if (rr, cc) in todo:
                continue
            if dem[rr, cc] <= dem[r, c] + eps and (best is None or dem[rr, cc] < dem[r + DR[best], c + DC[best]]):
                best = k
        if best is not None:
            code[r, c] = best
            q.append((r, c))
    for p in list(q):
        todo.discard(p)
    while q:
        r, c = q.popleft()
        for k in range(8):
            rr, cc = r + DR[k], c + DC[k]
            if (rr, cc) in todo:
                code[rr, cc] = (k + 4) % 8      # point back toward (r, c)
                todo.discard((rr, cc))
                q.append((rr, cc))
    for (r, c) in list(todo):                  # isolated pits: lowest neighbour
        k = int(np.argmin([dem[r + DR[k], c + DC[k]] for k in range(8)]))
        code[r, c] = k
    return len(nod)


def horn_slope(dem, cell):
    p = np.pad(dem, 1, mode="edge")
    a, b, c = p[:-2, :-2], p[:-2, 1:-1], p[:-2, 2:]
    d, f = p[1:-1, :-2], p[1:-1, 2:]
    g, h, i = p[2:, :-2], p[2:, 1:-1], p[2:, 2:]
    dzdx = ((c + 2 * f + i) - (a + 2 * d + g)) / (8 * cell)
    dzdy = ((g + 2 * h + i) - (a + 2 * b + c)) / (8 * cell)
    return np.sqrt(dzdx ** 2 + dzdy ** 2) * 100.0   # percent


def ls_factor(percent_slope, flow_acc, cell):
    cell_area = cell * cell
    contributing_area = np.sqrt(np.maximum(flow_acc - 1, 0) * cell_area)
    th = np.arctan(percent_slope / 100.0)
    aspect_length = np.abs(np.sin(th)) + np.abs(np.cos(th))
    s = np.where(percent_slope < 9, 10.8 * np.sin(th) + 0.03, 16.8 * np.sin(th) - 0.5)
    beta = (np.sin(th) / 0.0896) / (3 * np.sin(th) ** 0.8 + 0.56)
    m = np.where(percent_slope <= 1, 0.2, np.where(percent_slope <= 3.5, 0.3,
                 np.where(percent_slope <= 5, 0.4, np.where(percent_slope <= 9, 0.5, beta / (1 + beta)))))
    l = ((contributing_area + cell_area) ** (m + 1) - contributing_area ** (m + 1)) / (
        (cell ** (m + 2)) * (aspect_length ** m) * (22.13 ** m))
    l = np.minimum(l, L_MAX)
    return l * s


def main(only=None):
    for ws, cfg in WATERSHEDS.items():
        if only and ws not in only:
            continue
        print("==", ws)
        wd = WORK / ws
        g = json.load(open(wd / "grid.json"))
        H, W = g["height"], g["width"]
        tr = rasterio.Affine(*g["transform"])

        grid = Grid.from_raster(str(wd / "dem.tif"))
        dem = grid.read_raster(str(wd / "dem.tif"))
        demf = grid.fill_pits(dem)
        demf = grid.fill_depressions(demf)
        demf = grid.resolve_flats(demf)
        fdir = grid.flowdir(demf, dirmap=DIRMAP)
        demd = np.asarray(demf, dtype=np.float64)

        fd = np.asarray(fdir)
        code = np.full(fd.shape, -1, dtype=np.int64)
        for k, v in enumerate(DIRMAP):
            code[fd == v] = k
        # pysheds leaves some pixels on large flats (reservoir surfaces) without a direction, and its flat
        # resolution can produce short flow loops. Fall back to priority-flood directions for those pixels,
        # repeating until no loops remain (the priority-flood tree itself is loop-free).
        fcode = flood_codes(demd.ravel(), H, W).reshape(H, W)
        interior = np.zeros((H, W), dtype=bool); interior[1:-1, 1:-1] = True
        nod = (code < 0) & interior
        code[nod] = fcode[nod]
        allvalid = np.ones(H * W, dtype=np.bool_)
        nloop_total = 0
        for it in range(50):
            ds_all = downstream_index(code.ravel(), allvalid, H, W)
            order_all = kahn_order(ds_all)
            if order_all.size == H * W:
                break
            inloop = np.ones(H * W, dtype=bool); inloop[order_all] = False
            nloop_total += int(inloop.sum())
            cr = code.ravel(); cr[inloop] = fcode.ravel()[inloop]; code = cr.reshape(H, W)
        else:
            raise RuntimeError("flow loops remain after 50 passes")
        print(f"  {int(nod.sum())} pixels without direction and {nloop_total} loop pixels re-routed by priority-flood")
        acc_all = accumulate(order_all, ds_all, np.ones(H * W))

        # outlet: gauge snapped to the max-accumulation pixel within 300 m; domain = pixels draining to it
        mv = json.load(open(wd / "meta_vectors.json"))
        from pyproj import Transformer
        tf = Transformer.from_crs(4326, g["crs"], always_xy=True)
        ox, oy = tf.transform(*mv["outlet_lonlat"])
        inv = ~tr
        oc, orow = inv * (ox, oy)
        orow, oc = int(orow), int(oc)
        # candidates: high-accumulation pixels within 1.5 km; pick the one whose drainage best matches the NLDI basin
        basin = gpd.read_file(wd / "basin.geojson").to_crs(g["crs"])
        inb = rasterize(((geom, 1) for geom in basin.geometry), out_shape=(H, W), transform=tr, fill=0, dtype="uint8").astype(bool)
        rad = int(1500 / CELL)
        A = acc_all.reshape(H, W)
        r0_, c0_ = max(orow - rad, 0), max(oc - rad, 0)
        win = A[r0_:orow + rad + 1, c0_:oc + rad + 1]
        target = inb.sum()
        cand = np.argwhere(win >= 0.25 * target)
        tried = 0
        results = []
        # try the largest-accumulation candidates first (distinct values), at most 40
        cand = sorted(cand.tolist(), key=lambda rc: -win[rc[0], rc[1]])
        seen_acc = set()
        for wr, wc in cand:
            a_ = int(win[wr, wc])
            if a_ in seen_acc:
                continue
            seen_acc.add(a_)
            tried += 1
            if tried > 40:
                break
            pr, pc = r0_ + wr, c0_ + wc
            dm = reaches(order_all, ds_all, pr * W + pc).reshape(H, W)
            iou = (dm & inb).sum() / (dm | inb).sum()
            dist = np.hypot(pr - orow, pc - oc) * CELL
            results.append((iou, dist, pr, pc, dm))
        best = None
        if results:
            top = max(r[0] for r in results)
            # among candidates that match the NLDI basin almost as well as the best one, take the closest to the gauge
            best = min((r for r in results if r[0] >= top - 0.01), key=lambda r: r[1])
            best = (best[0], best[2], best[3], best[4])
        if best is None:
            raise RuntimeError(f'no pixel within 1.5 km of the gauge drains >= 25% of the NLDI basin ({ws})')
        iou, prow, pcol, dom = best
        sx, sy = tr * (pcol + 0.5, prow + 0.5)
        print(f"  outlet: best of {tried} candidates, IoU with NLDI basin {iou:.3f}")
        print(f"  snapped outlet moved {np.hypot(sx-ox, sy-oy):.0f} m; domain {dom.sum()*CELL*CELL/1e6:.0f} km2 (NLDI basin {mv['basin_area_km2']:.0f})")

        valid = dom.ravel()
        ds = downstream_index(code.ravel(), valid, H, W)
        order = order_all[valid[order_all]]
        ones = valid.astype(np.float64)
        acc_dom = accumulate(order, ds, ones)

        slope_pct = horn_slope(demd, CELL)
        ls = ls_factor(slope_pct, acc_dom.reshape(H, W), CELL)
        ls[~dom] = 0

        nlcd = rasterio.open(wd / "nlcd.tif").read(1)
        kf = rasterio.open(wd / "kffact.tif").read(1)
        kf = np.where(kf < 0, 0, kf)
        k_si = kf * 0.1317
        ct = c_lookup(cfg["forest"])
        c_lo = np.zeros(nlcd.shape, "float32"); c_hi = np.zeros(nlcd.shape, "float32")
        for k, (lo, hi) in ct.items():
            c_lo[nlcd == k] = lo; c_hi[nlcd == k] = hi
        unknown = dom & ~np.isin(nlcd, list(ct.keys()))
        if unknown.any():
            print("  WARNING unknown NLCD classes:", np.unique(nlcd[unknown]))
        c_mid = np.sqrt(np.maximum(c_lo, 1e-6) * np.maximum(c_hi, 1e-6))

        # SDR (InVEST): W = C (>=0.001), S = slope m/m in [0.005, 1]
        # IC computed twice: at baseline cover, and with every burnable pixel at first-year high-severity cover
        Sf = np.clip(slope_pct / 100.0, 0.005, 1.0).ravel()
        accS = accumulate(order, ds, Sf * ones)
        stream = (acc_dom >= TFA) & valid
        diag = np.isin(code.ravel(), [1, 3, 5, 7])
        dlen = np.where(diag, CELL * np.sqrt(2), CELL)
        def ic_for(cvals):
            Wf = np.maximum(cvals, 0.001).astype(np.float64).ravel()
            accW = accumulate(order, ds, Wf * ones)
            with np.errstate(divide="ignore", invalid="ignore"):
                dup = (accW / acc_dom) * (accS / acc_dom) * np.sqrt(acc_dom * CELL * CELL)
                ddn = d_dn(order[::-1].copy(), ds, stream, dlen / (Wf * Sf))
                ic = np.log10(dup / ddn)
            ic[~valid] = np.nan
            return ic
        burnable = np.isin(nlcd, BURNABLE)
        ic_base = ic_for(c_mid)
        c_burnt = np.where(burnable, C_BURNT_HIGH, c_mid)
        ic_burnt = ic_for(c_burnt)
        def sdr_from(ic):
            s_ = SDR_MAX / (1 + np.exp((IC0 - ic) / K_B))
            s_[stream] = 1.0
            s_[~valid] = 0
            return np.nan_to_num(s_, nan=0.0).reshape(H, W)
        sdr = sdr_from(ic_base); sdr_b = sdr_from(ic_burnt)
        ic_base = ic_base.reshape(H, W); ic_burnt = ic_burnt.reshape(H, W)
        print(f"  IC base p5/50/95 {np.nanpercentile(ic_base[dom], [5,50,95]).round(2)}; burnt {np.nanpercentile(ic_burnt[dom], [5,50,95]).round(2)}")
        print(f"  SDR median non-stream base {np.median(sdr[dom & ~stream.reshape(H,W)]):.3f}; fully burned {np.median(sdr_b[dom & ~stream.reshape(H,W) & burnable]):.3f}")

        # NHDPlus catchments rasterized; gaps filled with nearest catchment
        cat = gpd.read_file(wd / "catchments.geojson").to_crs(g["crs"])
        comids = cat["comid"].astype(int).tolist()
        cidx = rasterize(((geom, i + 1) for i, geom in enumerate(cat.geometry)), out_shape=(H, W), transform=tr, fill=0, dtype="int32")
        miss = (cidx == 0)
        if miss.any():
            inds = ndimage.distance_transform_edt(miss, return_distances=False, return_indices=True)
            cidx = cidx[inds[0], inds[1]]
        cidx[~dom] = 0

        # R factor per catchment (Wieczorek et al. 2018, CAT_RF7100, US units) -> SI (x 17.02)
        rf = pd.read_csv(RAW / "sciencebase" / "RF7100_CONUS.txt", usecols=["COMID", "CAT_RF7100"])
        rf = rf[rf["COMID"].isin(comids)].set_index("COMID")["CAT_RF7100"]
        r_us = np.array([rf.get(c, np.nan) for c in comids], dtype="float64")
        if np.isnan(r_us).any():
            fill = np.nanmedian(r_us)
            print(f"  {np.isnan(r_us).sum()} catchments missing R; filled with median {fill:.1f}")
            r_us = np.where(np.isnan(r_us), fill, r_us)
        r_si = r_us * 17.02
        print(f"  R (SI) range {r_si.min():.0f}-{r_si.max():.0f}, median {np.median(r_si):.0f}")

        kls = (k_si * ls).astype("float32")
        kls[~dom] = 0
        rpx = np.zeros((H, W), "float32")
        rpx[dom] = r_si[cidx[dom] - 1]
        a_lo = rpx * kls * c_lo; a_hi = rpx * kls * c_hi
        steep = slope_pct >= 100 * np.tan(np.radians(23))

        print(f"  LS p50/p95/max {np.percentile(ls[dom],[50,95]).round(2)} {ls[dom].max():.1f}; KLS max {kls[dom].max():.3f}")
        print(f"  baseline erosion t/ha/yr (forest pixels) median low/high: "
              f"{np.median(a_lo[dom & np.isin(nlcd,[41,42,43])]):.4f} / {np.median(a_hi[dom & np.isin(nlcd,[41,42,43])]):.4f}")

        np.savez_compressed(wd / "terrain.npz", dom=dom, code=code.astype("int8"), acc=acc_dom.reshape(H, W).astype("float32"),
                            slope=slope_pct.astype("float32"), ls=ls.astype("float32"), kls=kls, kf=kf.astype("float32"),
                            nlcd=nlcd, sdr=sdr.astype("float32"), sdr_b=sdr_b.astype("float32"), ic_base=ic_base.astype("float32"), ic_burnt=ic_burnt.astype("float32"), cidx=cidx.astype("int32"), steep=steep,
                            stream=stream.reshape(H, W), c_lo=c_lo, c_hi=c_hi, a_lo=a_lo, a_hi=a_hi,
                            outlet_xy=np.array([sx, sy]))
        json.dump(dict(comids=comids, r_si=r_si.round(1).tolist()), open(wd / "catchment_table.json", "w"))


if __name__ == "__main__":
    main(sys.argv[1:] or None)
