// The model chain for one watershed, on typed arrays. No browser APIs: runs in the Web Worker and in Node tests.
// Mirrors pipeline/reference_model.py (MODEL.md steps 1-7).
import {
  CELL, PIX_HA, BURNABLE, C_BURNT_HIGH, cBaseTables, postFireC, sdrOf, IC_SCALE, IC_OFFSET, stormEI,
  DNBR, DNBR_UNBURNED_LOW, DEBRIS_MIN_KM2, DEBRIS_MAX_KM2, staley, SSC_PER_NTU, treatmentLevel, fishSev,
  fishLevel, AVG_FACTOR, STORM_FACTOR, cAfterFire, C_FULL_COVER, YEARS_MAX, DEBRIS_YEARS_DATA, DNBR_MID,
  DNBR_BURNED_MIN, dnbrScale, x1Share,
} from './core.js';

// dNBR range of each severity class k: 0 MTBS unburned-to-low, 1 low, 2 moderate, 3 high
const DNBR_K = [DNBR_UNBURNED_LOW, DNBR[1], DNBR[2], DNBR[3]];

const DR = [-1, -1, 0, 1, 1, 1, 0, -1];
const DC = [0, 1, 1, 1, 0, -1, -1, -1];

export class Engine {
  /**
   * @param {object} d  meta (meta.json), network (array of flowline properties sorted by i), and crop-size
   *   typed arrays from the COGs: fdir, kls (uint16), icb, ici, nlcd, kf, cat
   */
  constructor(d) {
    const { meta, network } = d;
    this.meta = meta;
    const W = (this.W = meta.grid.width), H = (this.H = meta.grid.height);
    const n = W * H;
    // compact domain index
    const comp = (this.comp = new Int32Array(n).fill(-1));
    let m = 0;
    for (let i = 0; i < n; i++) if (d.fdir[i] !== 255) comp[i] = m++;
    this.m = m;
    const idx = (this.idx = new Int32Array(m));
    const code = new Uint8Array(m), steep = (this.steep = new Uint8Array(m));
    const kls = (this.kls = new Float32Array(m)), rk = (this.rk = new Float32Array(m));
    const icb = (this.icb = new Uint8Array(m)), ici = (this.ici = new Uint8Array(m));
    const nlcd = (this.nlcd = new Uint8Array(m)), kf = (this.kf = new Uint8Array(m));
    const cat = (this.cat = new Uint16Array(m));
    const rByCat = new Float32Array(meta.catchments.length + 1);
    meta.catchments.forEach((c, k) => (rByCat[k + 1] = c.r));
    this.catFl = new Int32Array(meta.catchments.length + 1).fill(-1);
    meta.catchments.forEach((c, k) => (this.catFl[k + 1] = c.fl));
    for (let i = 0; i < n; i++) {
      const j = comp[i];
      if (j < 0) continue;
      idx[j] = i;
      const f = d.fdir[i];
      code[j] = f & 15;
      steep[j] = f & 16 ? 1 : 0;
      kls[j] = d.kls[i] === 65535 ? 0 : d.kls[i] * 1e-4;
      icb[j] = d.icb[i];
      ici[j] = d.ici[i];
      nlcd[j] = d.nlcd[i];
      kf[j] = d.kf[i] === 255 ? 0 : d.kf[i];
      cat[j] = d.cat[i];
      rk[j] = rByCat[d.cat[i]] * kls[j];
    }
    // downstream neighbour and upstream-first (Kahn) order
    const ds = (this.ds = new Int32Array(m).fill(-1));
    const indeg = new Int32Array(m);
    for (let j = 0; j < m; j++) {
      const c = code[j];
      if (c > 7) continue;
      const i = idx[j];
      const r = Math.floor(i / W) + DR[c], cc = (i % W) + DC[c];
      if (r < 0 || r >= H || cc < 0 || cc >= W) continue;
      const k = comp[r * W + cc];
      if (k >= 0) { ds[j] = k; indeg[k]++; }
    }
    const order = (this.order = new Int32Array(m));
    let tail = 0;
    for (let j = 0; j < m; j++) if (indeg[j] === 0) order[tail++] = j;
    for (let head = 0; head < tail; head++) {
      const k = ds[order[head]];
      if (k >= 0 && --indeg[k] === 0) order[tail++] = k;
    }
    this.orderLen = tail;
    // upslope area (pixels) and summed K factor, used by the debris-flow model
    const acc = (this.acc = new Float32Array(m).fill(1));
    const accKf = (this.accKf = new Float32Array(m));
    for (let j = 0; j < m; j++) accKf[j] = kf[j] / 100;
    for (let k = 0; k < tail; k++) {
      const j = order[k], t = ds[j];
      if (t >= 0) { acc[t] += acc[j]; accKf[t] += accKf[j]; }
    }
    // C tables
    const { lo, hi } = cBaseTables(meta.forest);
    this.cbLo = lo; this.cbHi = hi;
    this.forest = meta.forest;
    // network
    this.fl = network;
    const nfl = network.length;
    this.flDn = Int32Array.from(network, (f) => f.dn);
    this.flQ = Float64Array.from(network, (f) => f.q);
    const qin = new Float64Array(nfl);
    for (let i = 0; i < nfl; i++) if (this.flDn[i] >= 0) qin[this.flDn[i]] += this.flQ[i];
    // share of inflowing water (and so sediment) that stays in the channel; below 1 under diversions
    this.flPass = Float64Array.from(qin, (v, j) => (v > 0 ? Math.min(1, this.flQ[j] / v) : 1));
    this.gaugeByFl = new Map(meta.gauges.map((g) => [g.fl, g]));
    this.burn = null;
  }

  /** Domain-wide baseline erosion (geometric mean of the low/high C), t/ha/yr, for the heat layer. */
  baselineErosion() {
    const out = new Float32Array(this.m);
    for (let j = 0; j < this.m; j++) {
      const k = this.nlcd[j];
      out[j] = this.rk[j] * Math.sqrt(this.cbLo[k] * this.cbHi[k]);
    }
    return out;
  }

  /**
   * Set the burn. cls (crop-size Uint8Array): 0 outside, 1 unburned-to-low inside a mapped fire, 2 low, 3 moderate,
   * 4 high (MTBS thematic classes). Drawn fires use 2-4 on burnable pixels only.
   */
  setBurn(cls) {
    const { m, idx, nlcd, steep, ds, order, orderLen, acc, accKf } = this;
    const bIdx = [], bSev = [];
    // Upslope pixel counts by severity class (dNBR is constant within a class, so counts give the dNBR sums for
    // any year) and of steep burnable moderate/high pixels (X1). Only drainages of 8 km² or less (under 8,900
    // pixels) are read, so 16-bit counts are exact where they are used.
    const cnt = [0, 1, 2, 3].map(() => new Uint16Array(m));
    const st2 = new Uint16Array(m), st3 = new Uint16Array(m), ab = new Uint16Array(m), has = new Uint8Array(m);
    const present = [0, 0, 0, 0];
    let any = false;
    for (let j = 0; j < m; j++) {
      const c = cls[idx[j]];
      if (!c) continue;
      any = true;
      const k = c - 1, sev = BURNABLE[nlcd[j]] ? k : 0;
      cnt[k][j] = 1; has[j] = 1; present[k] = 1;
      if (sev > 0) {
        bIdx.push(j); bSev.push(sev);
        ab[j] = 1;
        if (steep[j]) { if (sev === 2) st2[j] = 1; else if (sev === 3) st3[j] = 1; }
      }
    }
    const burn = { bIdx: Int32Array.from(bIdx), bSev: Uint8Array.from(bSev), drainages: [], present };
    if (any) {
      for (let k = 0; k < orderLen; k++) {
        const j = order[k], t = ds[j];
        if (t < 0 || !has[j]) continue;
        has[t] = 1;
        ab[t] += ab[j]; st2[t] += st2[j]; st3[t] += st3[j];
        cnt[0][t] += cnt[0][j]; cnt[1][t] += cnt[1][j]; cnt[2][t] += cnt[2][j]; cnt[3][t] += cnt[3][j];
      }
      const pxKm2 = (CELL * CELL) / 1e6;
      const amin = DEBRIS_MIN_KM2 / pxKm2, amax = DEBRIS_MAX_KM2 / pxKm2;
      for (let j = 0; j < m; j++) {
        if (ab[j] <= 0 || acc[j] < amin || acc[j] > amax) continue;
        const t = ds[j];
        if (t >= 0 && acc[t] <= amax) continue;
        const a = acc[j];
        burn.drainages.push({ j, cell: idx[j], areaKm2: a * pxKm2, a, n: [cnt[0][j], cnt[1][j], cnt[2][j], cnt[3][j]], st: [0, 0, st2[j], st3[j]], x3: accKf[j] / a });
      }
    }
    this.burn = burn;
    return { burnedPixels: bIdx.length, areaKm2: (bIdx.length * CELL * CELL) / 1e6, drainages: burn.drainages.length };
  }

  /** Per-pixel post-fire C (low, high) for severities 1-3 at this many years since fire. */
  _cpost(years) {
    return [null, postFireC(1, years, this.forest), postFireC(2, years, this.forest), postFireC(3, years, this.forest)];
  }

  /**
   * Sums over the burned pixels for one year since fire (steps 2-3). The per-pixel logarithms depend only on
   * severity and land-cover class, so they are tabulated once per call; the SDR logistic is read from a fine
   * lookup table in IC-code units (interpolation error below 1e-7). Same math as pipeline/reference_model.py.
   */
  _pixelSums(years, ei, withOwn) {
    const b = this.burn;
    const { rk, kls, nlcd, icb, ici, cat, catFl, cbLo, cbHi } = this;
    const cp = this._cpost(years);
    const nfl = this.flDn.length;
    const own = withOwn ? [new Float64Array(nfl), new Float64Array(nfl), new Float64Array(nfl), new Float64Array(nfl)] : null;
    // per (severity 1-3, land cover 0-255): post-fire C range and the SDR interpolation weight f
    const CPL = new Float64Array(4 * 256), CPH = new Float64Array(4 * 256), F = new Float64Array(4 * 256);
    for (let sv = 1; sv <= 3; sv++) {
      for (let lc = 0; lc < 256; lc++) {
        const cbl = cbLo[lc], cbh = cbHi[lc];
        if (!(cbl >= 0) || !(cbh >= 0)) continue;
        const cpl = cAfterFire(cp[sv][0], cbl, C_FULL_COVER[0]), cph = cAfterFire(cp[sv][1], cbh, C_FULL_COVER[1]);
        const cbm = Math.sqrt(Math.max(cbl, 1e-6) * Math.max(cbh, 1e-6));
        const den = Math.log(C_BURNT_HIGH / cbm);
        let f = den > 0 ? Math.log(cph / cbm) / den : 0;
        f = Number.isFinite(f) ? Math.min(Math.max(f, 0), 1) : 0;
        const t = sv * 256 + lc;
        CPL[t] = cpl; CPH[t] = cph; F[t] = f;
      }
    }
    const LUT = Engine.sdrLut();
    const STEP = Engine.SDR_LUT_STEPS;
    let sBl = 0, sBh = 0, sAl = 0, sAh = 0, eL = 0, eH = 0, dL = 0, dH = 0, stL = 0, stH = 0, nHigh = 0;
    const nb = b.bIdx.length;
    const highAfter = withOwn ? (this._highBuf && this._highBuf.length >= nb ? this._highBuf : (this._highBuf = new Float64Array(nb))) : null;
    for (let k = 0; k < nb; k++) {
      const j = b.bIdx[k], sev = b.bSev[k], lc = nlcd[j], t = sev * 256 + lc;
      const cbl = cbLo[lc], cbh = cbHi[lc];
      const cpl = CPL[t], cph = CPH[t];
      const r = rk[j];
      const abl = r * cbl, abh = r * cbh, apl = r * cpl, aph = r * cph;
      sBl += abl; sBh += abh; sAl += apl; sAh += aph;
      if (sev === 3 && highAfter) highAfter[nHigh++] = Math.sqrt(apl * aph);
      let sdrL, sdrH;
      const cb = icb[j];
      if (cb === 255) { sdrL = 1; sdrH = 1; } else {
        sdrL = LUT[cb * STEP];
        const f = F[t];
        if (f === 0) sdrH = sdrL;
        else {
          const x = (cb + f * (ici[j] - cb)) * STEP;
          const x0 = Math.floor(x), w = x - x0;
          sdrH = w === 0 ? LUT[x0] : LUT[x0] + w * (LUT[x0 + 1] - LUT[x0]);
        }
      }
      const xl = (apl - abl) * PIX_HA, xh = (aph - abh) * PIX_HA;
      const dl = xl * sdrL, dh = xh * sdrH;
      eL += xl; eH += xh; dL += dl; dH += dh;
      if (withOwn) {
        const sl = ei * kls[j] * (cpl - cbl) * sdrL * PIX_HA, sh = ei * kls[j] * (cph - cbh) * sdrH * PIX_HA;
        stL += sl; stH += sh;
        const fl = catFl[cat[j]];
        if (fl >= 0) { own[0][fl] += dl; own[1][fl] += dh; own[2][fl] += sl; own[3][fl] += sh; }
      }
    }
    return { nb, own, sBl, sBh, sAl, sAh, eL, eH, dL, dH, stL, stH, nHigh, highAfter };
  }

  /** SDR by IC code (0-255) at SDR_LUT_STEPS sub-steps per code. */
  static sdrLut() {
    if (!Engine._lut) {
      const n = 256 * Engine.SDR_LUT_STEPS + 1;
      Engine._lut = new Float64Array(n);
      for (let i = 0; i < n; i++) Engine._lut[i] = sdrOf((i / Engine.SDR_LUT_STEPS) * IC_SCALE + IC_OFFSET);
    }
    return Engine._lut;
  }

  /** Run steps 2-6 for the current burn. */
  compute({ years = 0, i15 = 24 } = {}) {
    const b = this.burn;
    const res = { years, i15, areaKm2: 0, points: [] };
    if (!b || b.bIdx.length === 0) return { ...res, empty: true };
    const nfl = this.flDn.length;
    const P = this._pixelSums(years, stormEI(i15), true);
    const own = P.own, nb = P.nb;
    res.areaKm2 = (nb * CELL * CELL) / 1e6;
    res.erosionBefore = [P.sBl / nb, P.sBh / nb];
    res.erosionAfter = [P.sAl / nb, P.sAh / nb];
    res.highShare = P.nHigh / nb;
    if (P.nHigh) {
      const h = P.highAfter.subarray(0, P.nHigh).sort();
      res.highMedian = h[Math.floor(P.nHigh / 2)];
    }
    res.erodedExtra = [P.eL, P.eH];
    res.delivered = [P.dL, P.dH];
    res.storm = [P.stL, P.stH];
    // route down the network (upstream first); diverted water takes its share of sediment
    const L = own.map((a) => a.slice());
    for (let i = 0; i < nfl; i++) {
      const t = this.flDn[i];
      if (t < 0) continue;
      const p = this.flPass[t];
      for (let q = 0; q < 4; q++) L[q][t] += L[q][i] * p;
    }
    // burn outlet: from the flowline carrying the most extra load, follow the river down to the last flowline where
    // more fire sediment still joins (its own burned ground or a burned tributary). Below it the load is only diluted.
    let start = -1;
    for (let i = 0; i < nfl; i++) if (own[1][i] > 0 && (start < 0 || L[1][i] > L[1][start])) start = i;
    // no extra sediment from a real burn: ground cover is back to its pre-fire value (step 7)
    if (start < 0) return { ...res, recovered: true, debris: this.debris(years, i15) };
    // a few NHDPlus side channels have no flow estimate (q = 0): start at the first reach below with one
    while (this.flQ[start] <= 0 && this.flDn[start] >= 0) start = this.flDn[start];
    let path = [];
    for (let i = start; i >= 0; i = this.flDn[i]) path.push(i);
    let last = 0;
    for (let k = 1; k < path.length; k++) {
      const i = path[k], up = path[k - 1];
      if (L[1][i] - L[1][up] * this.flPass[i] > 1e-9 * Math.max(L[1][i], 1e-12)) last = k;
    }
    path = path.slice(last);
    const bo = path[0];
    const pts = [{ kind: 'outlet', fl: bo, name: 'Below the burn' }];
    for (const i of path.slice(1)) {
      const g = this.gaugeByFl.get(i);
      if (g) { pts.push({ kind: 'gauge', fl: i, name: g.name, site: g.site, active: g.active, lon: g.lon, lat: g.lat }); break; }
    }
    const town = this.meta.town;
    const townPos = path.indexOf(town.fl);
    if (townPos >= 0) pts.push({ kind: 'town', fl: town.fl, name: town.name });
    const at = (i) => {
      const q = this.flQ[i];
      const avg = [(AVG_FACTOR * L[0][i]) / q, (AVG_FACTOR * L[1][i]) / q];
      const storm = [(STORM_FACTOR * L[2][i]) / q, (STORM_FACTOR * L[3][i]) / q];
      const ntu = [storm[0] / SSC_PER_NTU[0], storm[1] / SSC_PER_NTU[1]];
      const sev = [fishSev(storm[0]), fishSev(storm[1])];
      return { q, da: this.fl[i].da, avg, storm, ntu, treat: [treatmentLevel(ntu[0]), treatmentLevel(ntu[1])], sev, fish: [fishLevel(sev[0]), fishLevel(sev[1])] };
    };
    res.points = pts.map((p) => ({ ...p, ...at(p.fl) }));
    // downstream path to the town (or the end of the shipped network) with storm concentration for the flow line
    const end = townPos >= 0 ? townPos + 1 : path.length;
    res.path = path.slice(0, end).map((i) => ({ fl: i, stormHi: at(i).storm[1], stormLo: at(i).storm[0] }));
    res.townReached = townPos >= 0;
    // every reach carrying fire sediment, from the burned catchments down to the town (for the flow line)
    const beyond = new Set(path.slice(end));
    res.loaded = [];
    for (let i = 0; i < nfl; i++) {
      if (L[3][i] > 0 && this.flQ[i] > 0 && !beyond.has(i)) {
        const q = this.flQ[i];
        res.loaded.push([i, (STORM_FACTOR * L[2][i]) / q, (STORM_FACTOR * L[3][i]) / q]);
      }
    }
    res.debris = this.debris(years, i15);
    return res;
  }

  /**
   * Debris-flow likelihood for every small burned drainage (MODEL.md step 4). After year 0 each class's dNBR is
   * scaled down as ground cover returns (MODEL.md step 4, "Later years"; Assumption A9); years past DEBRIS_YEARS_DATA are an extension.
   */
  debris(years, i15) {
    const b = this.burn;
    const sc = [0, 1, 2, 3].map((k) => dnbrScale(k, years, this.forest));
    const out = { n: b.drainages.length, extended: years > DEBRIS_YEARS_DATA };
    if (!b.present.some((p, k) => p && DNBR_MID[k] * sc[k] >= DNBR_BURNED_MIN)) return { ...out, notApplicable: 'recovered' };
    const lo = sc.map((v, k) => DNBR_K[k][0] * v), hi = sc.map((v, k) => DNBR_K[k][1] * v);
    const x1on = sc.map((v, k) => (k >= 2 ? x1Share(DNBR_K[k], v) : 0));
    const dr = b.drainages.map((d) => {
      const x1 = (x1on[2] * d.st[2] + x1on[3] * d.st[3]) / d.a;
      let sl = 0, sh = 0;
      for (let k = 0; k < 4; k++) { sl += lo[k] * d.n[k]; sh += hi[k] * d.n[k]; }
      return { cell: d.cell, areaKm2: d.areaKm2, pLo: staley(x1, sl / d.a / 1000, d.x3, i15), pHi: staley(x1, sh / d.a / 1000, d.x3, i15) };
    });
    let pmL = 0, pmH = 0, n50L = 0, n50H = 0;
    for (const d of dr) { pmL = Math.max(pmL, d.pLo); pmH = Math.max(pmH, d.pHi); if (d.pLo >= 0.5) n50L++; if (d.pHi >= 0.5) n50H++; }
    return { ...out, pMax: [pmL, pmH], n50: [n50L, n50H], drainages: dr };
  }

  /** Extra delivered sediment (t/yr) and mean after-fire erosion for years 0 to YEARS_MAX: the recovery curve. */
  recovery() {
    // depends only on the burn (not the storm), so callers can cache it per burn
    const b = this.burn;
    if (!b || b.bIdx.length === 0) return [];
    const out = [];
    for (let y = 0; y <= YEARS_MAX; y++) {
      const P = this._pixelSums(y, 0, false);
      out.push({ years: y, delivered: [P.dL, P.dH], erosionAfter: [P.sAl / P.nb, P.sAh / P.nb], erosionBefore: [P.sBl / P.nb, P.sBh / P.nb] });
    }
    return out;
  }

  /** Per-pixel after-fire erosion (geometric mean of the range) for the burned pixels, for the heat layer. */
  burnedErosion(years) {
    const b = this.burn;
    if (!b) return null;
    const cp = this._cpost(years);
    const v = new Float32Array(b.bIdx.length);
    for (let k = 0; k < b.bIdx.length; k++) {
      const j = b.bIdx[k], lc = this.nlcd[j], s = b.bSev[k];
      const cpl = cAfterFire(cp[s][0], this.cbLo[lc], C_FULL_COVER[0]), cph = cAfterFire(cp[s][1], this.cbHi[lc], C_FULL_COVER[1]);
      v[k] = this.rk[j] * Math.sqrt(cpl * cph);
    }
    return v;
  }
}
Engine.SDR_LUT_STEPS = 64;
