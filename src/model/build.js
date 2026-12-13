// Build one watershed's model rasters from source grids: the browser version of pipeline/03_terrain.py and
// pipeline/04_export.py, used for watersheds the user picks anywhere in the western US (MODEL.md, "Any watershed").
// No browser APIs: runs in the Web Worker and in Node tests (tests/build.test.js checks it against the pipeline).
//
// Differences from the pipeline, all small (checked on Gallinas Creek in tests/build.test.js):
// - Depressions are filled with Priority-Flood+epsilon (Barnes et al. 2014) instead of pysheds' fill and flat
//   resolution, so flow on filled flats can take slightly different paths.
// - Nearest-catchment and nearest-soil gap filling use 8-neighbour (chessboard) distance.
import { CELL, BURNABLE, C_BURNT_HIGH, cBaseTables } from './core.js';

const DR = [-1, -1, 0, 1, 1, 1, 0, -1];
const DC = [0, 1, 1, 1, 0, -1, -1, -1];
export const TFA = 1000;           // stream threshold, pixels (InVEST default)
export const L_MAX = 122;
export const PAD = 1500;           // metres of DEM around the basin
const SDR_MAX = 0.8, IC0 = 0.5, K_B = 2.0;
const STEEP_PCT = 100 * Math.tan((23 * Math.PI) / 180);
const EPS = 1e-6;                  // metres added per cell across filled depressions and flats

export const utmEpsg = (lon) => 32600 + Math.floor((lon + 180) / 6) + 1;
export const utmProj4 = (epsg) => `+proj=utm +zone=${epsg % 100} +datum=WGS84 +units=m +no_defs`;

/** 30 m grid around projected bounds with a PAD margin, snapped to whole cells (pipeline 02_rasters.grid_for). */
export function gridFor([minx, miny, maxx, maxy], epsg) {
  const x0 = Math.floor((minx - PAD) / CELL) * CELL, y1 = Math.ceil((maxy + PAD) / CELL) * CELL;
  const x1 = Math.ceil((maxx + PAD) / CELL) * CELL, y0 = Math.floor((miny - PAD) / CELL) * CELL;
  return { epsg, proj4: utmProj4(epsg), width: Math.round((x1 - x0) / CELL), height: Math.round((y1 - y0) / CELL), transform: [CELL, 0, x0, 0, -CELL, y1], cell: CELL };
}

/**
 * Visit every pixel centre of grid g with its coordinates in another system. f(x, y) -> [u, v] is evaluated on a
 * lattice every `step` pixels and interpolated in between (far below a pixel of error for map projections at this
 * scale), so a 5-million-pixel grid needs about 20,000 projection calls instead of 5 million.
 */
export function eachPixel(g, f, visit, step = 16) {
  const { width: W, height: H, transform: T } = g;
  const nx = Math.ceil((W - 1) / step) + 1, ny = Math.ceil((H - 1) / step) + 1;
  const lu = new Float64Array(nx * ny), lv = new Float64Array(nx * ny);
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const [u, v] = f(T[2] + (i * step + 0.5) * T[0], T[5] + (j * step + 0.5) * T[4]);
      lu[j * nx + i] = u; lv[j * nx + i] = v;
    }
  }
  for (let r = 0; r < H; r++) {
    const fy = r / step, j = Math.min(Math.floor(fy), ny - 2), ty = fy - j;
    for (let c = 0; c < W; c++) {
      const fx = c / step, i = Math.min(Math.floor(fx), nx - 2), tx = fx - i, a = j * nx + i;
      const u = (1 - ty) * ((1 - tx) * lu[a] + tx * lu[a + 1]) + ty * ((1 - tx) * lu[a + nx] + tx * lu[a + nx + 1]);
      const v = (1 - ty) * ((1 - tx) * lv[a] + tx * lv[a + 1]) + ty * ((1 - tx) * lv[a + nx] + tx * lv[a + nx + 1]);
      visit(r * W + c, u, v);
    }
  }
}

/** Fill polygon `rings` (arrays of [col, row] in pixel units, even-odd rule on pixel centres) with `value`. */
export function rasterizePolygon(rings, W, H, out, value) {
  let rmin = Infinity, rmax = -Infinity;
  for (const ring of rings) for (const p of ring) { if (p[1] < rmin) rmin = p[1]; if (p[1] > rmax) rmax = p[1]; }
  const r0 = Math.max(0, Math.floor(rmin - 0.5)), r1 = Math.min(H - 1, Math.ceil(rmax));
  const xs = [];
  for (let r = r0; r <= r1; r++) {
    const y = r + 0.5;
    xs.length = 0;
    for (const ring of rings) {
      for (let k = 0, n = ring.length; k < n; k++) {
        const a = ring[k], b = ring[(k + 1) % n];
        if ((a[1] <= y && b[1] > y) || (b[1] <= y && a[1] > y)) xs.push(a[0] + ((y - a[1]) * (b[0] - a[0])) / (b[1] - a[1]));
      }
    }
    if (xs.length < 2) continue;
    xs.sort((p, q) => p - q);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const ca = Math.max(0, Math.ceil(xs[k] - 0.5)), cb = Math.min(W - 1, Math.floor(xs[k + 1] - 0.5));
      for (let c = ca; c <= cb; c++) out[r * W + c] = value;
    }
  }
}

/** Give every 0 pixel the label of the nearest labelled pixel (8-neighbour breadth-first spread). */
export function nearestFill(lab, W, H) {
  const n = W * H, q = new Int32Array(n);
  let head = 0, tail = 0;
  for (let i = 0; i < n; i++) if (lab[i] !== 0) q[tail++] = i;
  if (tail === 0) return 0;
  const filled = n - tail;
  while (head < tail) {
    const i = q[head++], r = (i / W) | 0, c = i - r * W;
    for (let k = 0; k < 8; k++) {
      const rr = r + DR[k], cc = c + DC[k];
      if (rr < 0 || rr >= H || cc < 0 || cc >= W) continue;
      const j = rr * W + cc;
      if (lab[j] === 0) { lab[j] = lab[i]; q[tail++] = j; }
    }
  }
  return filled;
}

// ---- flow routing ---------------------------------------------------------------------------------------
/** Min-heap of pixel indices keyed by elevation. */
class Heap {
  constructor(cap, z) { this.a = new Int32Array(cap); this.n = 0; this.z = z; }
  push(i) {
    const { a, z } = this;
    let k = this.n++;
    while (k > 0) { const p = (k - 1) >> 1; if (z[a[p]] <= z[i]) break; a[k] = a[p]; k = p; }
    a[k] = i;
  }
  pop() {
    const { a, z } = this;
    const top = a[0], last = a[--this.n];
    let k = 0;
    for (;;) {
      let c = 2 * k + 1;
      if (c >= this.n) break;
      if (c + 1 < this.n && z[a[c + 1]] < z[a[c]]) c++;
      if (z[a[c]] >= z[last]) break;
      a[k] = a[c]; k = c;
    }
    a[k] = last;
    return top;
  }
}

/**
 * Priority-Flood+epsilon (Barnes, Lehman & Mulla 2014, Computers & Geosciences 62): floods inward from the grid edge,
 * raising every pit and flat a tiny step above the cell it was reached from, so every inner cell has a lower
 * neighbour and steepest descent can never loop.
 */
export function fillDepressions(dem, W, H) {
  const n = W * H, z = Float64Array.from(dem), closed = new Uint8Array(n);
  const heap = new Heap(n, z), pit = new Int32Array(n);
  let ph = 0, pt = 0;
  for (let i = 0; i < n; i++) {
    const r = (i / W) | 0, c = i - r * W;
    if (r === 0 || c === 0 || r === H - 1 || c === W - 1) { closed[i] = 1; heap.push(i); }
  }
  while (ph < pt || heap.n > 0) {
    const i = ph < pt ? pit[ph++] : heap.pop();
    const r = (i / W) | 0, c = i - r * W;
    for (let k = 0; k < 8; k++) {
      const rr = r + DR[k], cc = c + DC[k];
      if (rr < 0 || rr >= H || cc < 0 || cc >= W) continue;
      const j = rr * W + cc;
      if (closed[j]) continue;
      closed[j] = 1;
      if (z[j] <= z[i] + EPS) { z[j] = z[i] + EPS; pit[pt++] = j; } else heap.push(j);
    }
  }
  return z;
}

/** D8 steepest descent: code 0..7 (N, NE, E, SE, S, SW, W, NW), -1 on the grid edge. */
export function flowDirections(z, W, H) {
  const code = new Int8Array(W * H).fill(-1);
  const DIST = DR.map((r, k) => (r !== 0 && DC[k] !== 0 ? Math.SQRT2 : 1));
  for (let r = 1; r < H - 1; r++) {
    for (let c = 1; c < W - 1; c++) {
      const i = r * W + c;
      let best = -1, bs = 0;
      for (let k = 0; k < 8; k++) {
        const s = (z[i] - z[(r + DR[k]) * W + c + DC[k]]) / DIST[k];
        if (s > bs) { bs = s; best = k; }
      }
      code[i] = best;
    }
  }
  return code;
}

/** Downstream neighbour (or -1) and an upstream-first (Kahn) order of all pixels. */
export function flowOrder(code, W, H) {
  const n = W * H, ds = new Int32Array(n).fill(-1), indeg = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const k = code[i];
    if (k < 0) continue;
    const r = ((i / W) | 0) + DR[k], c = (i % W) + DC[k];
    if (r < 0 || r >= H || c < 0 || c >= W) continue;
    ds[i] = r * W + c; indeg[r * W + c]++;
  }
  const order = new Int32Array(n);
  let tail = 0;
  for (let i = 0; i < n; i++) if (indeg[i] === 0) order[tail++] = i;
  for (let h = 0; h < tail; h++) { const j = ds[order[h]]; if (j >= 0 && --indeg[j] === 0) order[tail++] = j; }
  return { ds, order: order.subarray(0, tail) };
}

/** Mark the pixels draining through `target` (breadth-first over donors) and count them. */
function upstream(target, ds, W, H, mark) {
  const q = new Int32Array(W * H);
  let tail = 0;
  q[tail++] = target; mark[target] = 1;
  for (let h = 0; h < tail; h++) {
    const i = q[h], r = (i / W) | 0, c = i - r * W;
    for (let k = 0; k < 8; k++) {
      const rr = r + DR[k], cc = c + DC[k];
      if (rr < 0 || rr >= H || cc < 0 || cc >= W) continue;
      const j = rr * W + cc;
      if (ds[j] === i && !mark[j]) { mark[j] = 1; q[tail++] = j; }
    }
  }
  return tail;
}

/**
 * Outlet: among high-accumulation pixels within 1.5 km of the given outlet, the one whose drainage best matches the
 * basin polygon (intersection over union); among near-ties the closest (pipeline 03_terrain.py). accIn is the
 * upslope count of pixels inside the polygon, so each candidate's overlap is read off without tracing its drainage.
 */
export function snapOutlet(acc, accIn, W, H, [orow, ocol], target) {
  const rad = Math.round(1500 / CELL);
  const cand = [];
  for (let r = Math.max(orow - rad, 0); r <= Math.min(orow + rad, H - 1); r++) {
    for (let c = Math.max(ocol - rad, 0); c <= Math.min(ocol + rad, W - 1); c++) {
      const i = r * W + c;
      if (acc[i] >= 0.25 * target) cand.push(i);
    }
  }
  cand.sort((a, b) => acc[b] - acc[a]);
  const seen = new Set(), res = [];
  for (const i of cand) {
    if (seen.has(acc[i])) continue;
    seen.add(acc[i]);
    if (seen.size > 40) break;
    const r = (i / W) | 0, c = i - r * W;
    res.push({ i, iou: accIn[i] / (target + acc[i] - accIn[i]), dist: Math.hypot(r - orow, c - ocol) * CELL });
  }
  if (!res.length) return null;
  const top = Math.max(...res.map((x) => x.iou));
  return res.filter((x) => x.iou >= top - 0.01).sort((a, b) => a.dist - b.dist)[0];
}

// ---- slope, LS, connectivity --------------------------------------------------------------------------------
/** Horn (1981) slope in percent at one pixel, edges padded by repetition. */
export function hornSlopeAt(z, W, H, r, c) {
  const at = (rr, cc) => z[Math.min(Math.max(rr, 0), H - 1) * W + Math.min(Math.max(cc, 0), W - 1)];
  const a = at(r - 1, c - 1), b = at(r - 1, c), cc = at(r - 1, c + 1), d = at(r, c - 1), f = at(r, c + 1);
  const g = at(r + 1, c - 1), h = at(r + 1, c), i = at(r + 1, c + 1);
  const dzdx = (cc + 2 * f + i - (a + 2 * d + g)) / (8 * CELL);
  const dzdy = (g + 2 * h + i - (a + 2 * b + cc)) / (8 * CELL);
  return Math.sqrt(dzdx * dzdx + dzdy * dzdy) * 100;
}

/** RUSLE LS: Desmet & Govers (1996) with InVEST's conventions, McCool et al. (1987) S, L capped at 122. */
export function lsFactor(pct, acc) {
  const area = CELL * CELL;
  const contrib = Math.sqrt(Math.max(acc - 1, 0) * area);
  const th = Math.atan(pct / 100), st = Math.sin(th);
  const aspect = Math.abs(st) + Math.abs(Math.cos(th));
  const s = pct < 9 ? 10.8 * st + 0.03 : 16.8 * st - 0.5;
  const beta = st / 0.0896 / (3 * Math.pow(st, 0.8) + 0.56);
  const m = pct <= 1 ? 0.2 : pct <= 3.5 ? 0.3 : pct <= 5 ? 0.4 : pct <= 9 ? 0.5 : beta / (1 + beta);
  const l = (Math.pow(contrib + area, m + 1) - Math.pow(contrib, m + 1)) / (Math.pow(CELL, m + 2) * Math.pow(aspect, m) * Math.pow(22.13, m));
  return Math.min(l, L_MAX) * s;
}

/**
 * Model rasters for the domain draining to the outlet, cropped to it and encoded like pipeline/04_export.py, so
 * they go straight into the Engine. Inputs are full-grid arrays: dem (m), nlcd class, kf (US units, < 0 unknown),
 * cat (1-based catchment label, 0 none), inside (1 inside the basin polygon). outlet = [row, col] near the outlet.
 */
export function buildRasters({ grid, dem, nlcd, kf, cat, inside, outlet, forest }, log = () => {}) {
  const W = grid.width, H = grid.height, n = W * H;
  const t0 = Date.now();
  const z = fillDepressions(dem, W, H);
  const code = flowDirections(z, W, H);
  const { ds, order } = flowOrder(code, W, H);
  if (order.length !== n) throw new Error('flow routing has loops');
  const accAll = new Float32Array(n).fill(1), accIn = Float32Array.from(inside); // exact counts up to 16 million
  let target = 0;
  for (let i = 0; i < n; i++) target += inside[i];
  for (let k = 0; k < n; k++) { const i = order[k], j = ds[i]; if (j >= 0) { accAll[j] += accAll[i]; accIn[j] += accIn[i]; } }
  log(`flow routing ${Date.now() - t0} ms`);
  const snap = snapOutlet(accAll, accIn, W, H, outlet, target);
  if (!snap) throw new Error('no stream near the outlet drains a quarter of the basin');
  const dom = new Uint8Array(n);
  const m = upstream(snap.i, ds, W, H, dom);
  log(`outlet: IoU with the basin ${snap.iou.toFixed(3)}, ${((m * CELL * CELL) / 1e6).toFixed(0)} km²`);
  // the domain in upstream-first order, on compact indices 0..m-1 (a pixel's downstream neighbour comes later)
  const full = new Int32Array(m), pos = new Int32Array(n).fill(-1);
  for (let k = 0, q = 0; k < n; k++) { const i = order[k]; if (dom[i]) { pos[i] = q; full[q++] = i; } }
  const dsc = new Int32Array(m).fill(-1);
  for (let q = 0; q < m; q++) { const j = ds[full[q]]; if (j >= 0 && dom[j]) dsc[q] = pos[j]; }
  const acc1 = (w) => { const a = Float64Array.from(w); for (let q = 0; q < m; q++) if (dsc[q] >= 0) a[dsc[q]] += a[q]; return a; };
  const slope = new Float32Array(m);
  for (let q = 0; q < m; q++) { const i = full[q], r = (i / W) | 0; slope[q] = hornSlopeAt(z, W, H, r, i - r * W); }
  const { lo, hi } = cBaseTables(forest);
  const cmid = (k) => Math.sqrt(Math.max(lo[k], 1e-6) * Math.max(hi[k], 1e-6));
  // IC (Borselli et al. 2008, as in InVEST SDR): W = C (>= 0.001), S = slope m/m in [0.005, 1]
  const Sf = new Float64Array(m), Wb = new Float64Array(m), Wi = new Float64Array(m);
  for (let q = 0; q < m; q++) {
    const lc = nlcd[full[q]], c = cmid(lc);
    Sf[q] = Math.min(Math.max(slope[q] / 100, 0.005), 1);
    Wb[q] = Math.max(c, 0.001);
    Wi[q] = Math.max(BURNABLE[lc] ? C_BURNT_HIGH : c, 0.001);
  }
  const acc = acc1(new Float64Array(m).fill(1)), accS = acc1(Sf);
  const ic = (Wf) => {
    const accW = acc1(Wf), ddn = new Float64Array(m), out = new Float32Array(m);
    for (let q = m - 1; q >= 0; q--) {
      if (acc[q] >= TFA) continue; // stream: distance 0
      const dl = code[full[q]] % 2 === 1 ? CELL * Math.SQRT2 : CELL;
      ddn[q] = dl / (Wf[q] * Sf[q]) + (dsc[q] >= 0 ? ddn[dsc[q]] : 0);
    }
    for (let q = 0; q < m; q++) out[q] = Math.log10(((accW[q] / acc[q]) * (accS[q] / acc[q]) * Math.sqrt(acc[q] * CELL * CELL)) / ddn[q]);
    return out;
  };
  const icB = ic(Wb), icI = ic(Wi);
  // crop to the domain plus one pixel, like 04_export.py
  let r0 = H, r1 = 0, c0 = W, c1 = 0;
  for (let q = 0; q < m; q++) { const i = full[q], r = (i / W) | 0, c = i - r * W; if (r < r0) r0 = r; if (r > r1) r1 = r; if (c < c0) c0 = c; if (c > c1) c1 = c; }
  r0 = Math.max(r0 - 1, 0); c0 = Math.max(c0 - 1, 0); r1 = Math.min(r1 + 2, H); c1 = Math.min(c1 + 2, W);
  const w = c1 - c0, h = r1 - r0, N = w * h;
  const out = {
    fdir: new Uint8Array(N).fill(255), kls: new Uint16Array(N).fill(65535), icb: new Uint8Array(N), ici: new Uint8Array(N),
    nlcd: new Uint8Array(N), kf: new Uint8Array(N).fill(255), cat: new Uint16Array(N),
  };
  const enc = (v) => Math.min(Math.max(Math.round(((Number.isFinite(v) ? v : -14) + 14) * 16), 0), 254);
  let kfMissing = 0;
  for (let q = 0; q < m; q++) {
    const i = full[q], r = (i / W) | 0, c = i - r * W, j = (r - r0) * w + (c - c0);
    out.fdir[j] = (dsc[q] >= 0 ? code[i] : 8) + (slope[q] >= STEEP_PCT ? 16 : 0);
    const kus = kf[i] < 0 ? 0 : kf[i];
    if (kf[i] < 0) kfMissing++;
    out.kls[j] = Math.min(Math.max(Math.round(kus * 0.1317 * lsFactor(slope[q], acc[q]) * 1e4), 0), 65534);
    const st = acc[q] >= TFA;
    out.icb[j] = st ? 255 : enc(icB[q]);
    out.ici[j] = st ? 255 : enc(icI[q]);
    out.nlcd[j] = nlcd[i];
    out.kf[j] = Math.min(Math.max(Math.round(kus * 100), 0), 254);
    out.cat[j] = cat[i];
  }
  const T = grid.transform;
  log(`terrain ${Date.now() - t0} ms`);
  return {
    ...out, iou: snap.iou, pixels: m, kfMissingShare: kfMissing / m,
    grid: { ...grid, width: w, height: h, transform: [T[0], 0, T[2] + c0 * T[0], 0, T[4], T[5] + r0 * T[4]] },
    crop: [c0, r0, c1, r1],
  };
}
