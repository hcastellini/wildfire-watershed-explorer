// Web Worker: loads one watershed's rasters, runs the model engine and paints map overlays as PNG blobs.
import { fromArrayBuffer, addDecoder, getDecoder, BaseDecoder } from 'geotiff';

// Inflate GeoTIFF tiles with the browser's built-in zlib (DecompressionStream) instead of JavaScript (pako):
// several times faster. Browsers without it keep geotiff.js's own decoder.
class NativeDeflateDecoder extends BaseDecoder {
  decodeBlock(buffer) {
    const stream = new Blob([buffer]).stream().pipeThrough(new DecompressionStream('deflate'));
    return new Response(stream).arrayBuffer();
  }
}
if (typeof DecompressionStream !== 'undefined') addDecoder([8, 32946], () => NativeDeflateDecoder, undefined, false);
import proj4 from 'proj4';
import { Engine } from './engine.js';
import { buildAnywhere, fireSeverity, withLandCover, PlaceError } from './anywhere.js';
import { preFireNlcd, NLCD_YEAR } from './sources.js';
import { BURNABLE } from './core.js';
import { colorErosion, NLCD_COLORS, SEV_COLORS, kfColor } from './colors.js';

let E = null;          // Engine
let ctx = null;        // { ws, base, meta, network, toLonLat, toXY, T }
let burnBox = null;    // crop-pixel bbox of the current burn [c0, r0, c1, r1]
let burnCls = null;    // crop-size Uint8Array of the current burn classes

const timing = {};
const ARRAY = { 1: { 8: Uint8Array, 16: Uint16Array, 32: Uint32Array }, 2: { 8: Int8Array, 16: Int16Array, 32: Int32Array }, 3: { 32: Float32Array, 64: Float64Array } };

/** One-band GeoTIFF to a typed array. Tiled little-endian files (all of ours) decode every tile at once and copy
 *  whole rows; geotiff.js's readRasters reads pixel by pixel and is several times slower on 6-million-pixel grids. */
async function readTif(url) {
  const t0 = performance.now();
  const buf = await (await fetch(url)).arrayBuffer();
  const t1 = performance.now();
  const tiff = await fromArrayBuffer(buf);
  const img = await tiff.getImage();
  const W = img.getWidth(), H = img.getHeight(), tw = img.getTileWidth(), th = img.getTileHeight();
  const Ctor = (ARRAY[img.getSampleFormat()] || {})[img.getBitsPerSample()];
  let band;
  if (!img.isTiled || !img.littleEndian || !Ctor || img.getSamplesPerPixel() !== 1) {
    [band] = await img.readRasters();
  } else {
    const fd = img.fileDirectory;
    const decoder = await getDecoder(fd.getValue('Compression') || 1, {
      tileWidth: tw, tileHeight: th, predictor: fd.getValue('Predictor') || 1,
      bitsPerSample: img.getBitsPerSample(), planarConfiguration: img.planarConfiguration, samplesPerPixel: 1,
    });
    band = new Ctor(W * H);
    const jobs = [];
    for (let ty = 0; ty * th < H; ty++) {
      for (let tx = 0; tx * tw < W; tx++) {
        jobs.push(img.getTileOrStrip(tx, ty, 0, decoder).then(({ data }) => {
          const tile = new Ctor(data), x0 = tx * tw, y0 = ty * th, w = Math.min(tw, W - x0), h = Math.min(th, H - y0);
          for (let r = 0; r < h; r++) band.set(tile.subarray(r * tw, r * tw + w), (y0 + r) * W + x0);
        }));
      }
    }
    await Promise.all(jobs);
  }
  timing[url.split('/').pop()] = [Math.round(t1 - t0), Math.round(performance.now() - t1)];
  return band;
}

function lonlatOfPixel(c, r) {
  const T = ctx.T;
  return ctx.toLonLat([T[2] + c * T[0], T[5] + r * T[4]]);
}

function cornersOf(c0, r0, c1, r1) {
  // TL, TR, BR, BL of a crop-pixel box (c1, r1 exclusive)
  return [lonlatOfPixel(c0, r0), lonlatOfPixel(c1, r0), lonlatOfPixel(c1, r1), lonlatOfPixel(c0, r1)];
}

async function toPng(rgba, w, h) {
  const cv = new OffscreenCanvas(w, h);
  const g = cv.getContext('2d');
  g.putImageData(new ImageData(rgba, w, h), 0, 0);
  return cv.convertToBlob({ type: 'image/png' });
}

// --- burn rasterization ---------------------------------------------------------------------------
function rasterizeRings(rings, W, H) {
  // rings: arrays of [col,row] (float, pixel units). Even-odd fill of pixel centres. Returns {cells, box}.
  let rmin = Infinity, rmax = -Infinity, cmin = Infinity, cmax = -Infinity;
  for (const ring of rings) for (const [c, r] of ring) { rmin = Math.min(rmin, r); rmax = Math.max(rmax, r); cmin = Math.min(cmin, c); cmax = Math.max(cmax, c); }
  const r0 = Math.max(0, Math.floor(rmin)), r1 = Math.min(H - 1, Math.ceil(rmax));
  const cells = [];
  const xs = [];
  for (let r = r0; r <= r1; r++) {
    const y = r + 0.5;
    xs.length = 0;
    for (const ring of rings) {
      for (let k = 0, n = ring.length; k < n; k++) {
        const [xa, ya] = ring[k], [xb, yb] = ring[(k + 1) % n];
        if ((ya <= y && yb > y) || (yb <= y && ya > y)) xs.push(xa + ((y - ya) * (xb - xa)) / (yb - ya));
      }
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const ca = Math.max(0, Math.ceil(xs[k] - 0.5)), cb = Math.min(W - 1, Math.floor(xs[k + 1] - 0.5));
      for (let c = ca; c <= cb; c++) cells.push(r * W + c);
    }
  }
  return { cells, box: [Math.max(0, Math.floor(cmin)), r0, Math.min(W, Math.ceil(cmax) + 1), r1 + 1] };
}

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function valueNoise(box, seed) {
  // smooth random field over the box: two octaves of bilinear value noise (about 600 m and 210 m)
  const [c0, r0, c1, r1] = box;
  const w = c1 - c0, h = r1 - r0;
  const rnd = mulberry32(seed);
  const octave = (cell, amp) => {
    const gw = Math.ceil(w / cell) + 2, gh = Math.ceil(h / cell) + 2;
    const g = new Float32Array(gw * gh).map(() => rnd());
    return (x, y) => {
      const fx = x / cell, fy = y / cell, ix = Math.floor(fx), iy = Math.floor(fy), tx = fx - ix, ty = fy - iy;
      const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
      const a = g[iy * gw + ix], b = g[iy * gw + ix + 1], c = g[(iy + 1) * gw + ix], d = g[(iy + 1) * gw + ix + 1];
      return amp * (a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy);
    };
  };
  const o1 = octave(20, 1), o2 = octave(7, 0.45);
  return (col, row) => o1(col - c0, row - r0) + o2(col - c0, row - r0);
}

function burnFromPolygon(geom, severity, seed) {
  const { W, H } = E;
  const polys = geom.type === 'Polygon' ? [geom.coordinates] : geom.coordinates;
  const T = ctx.T;
  const rings = [];
  for (const poly of polys) for (const ring of poly) rings.push(ring.map((ll) => {
    const [x, y] = ctx.toXY(ll);
    return [(x - T[2]) / T[0], (y - T[5]) / T[4]];
  }));
  const { cells, box } = rasterizeRings(rings, W, H);
  const cls = new Uint8Array(W * H);
  const keep = [];
  for (const i of cells) {
    const j = E.comp[i];
    if (j >= 0 && BURNABLE[E.nlcd[j]]) keep.push(i);
  }
  if (keep.length === 0) return { cls, box: null, drawnPixels: cells.length };
  if (severity === 'mixed') {
    const sh = mixedShare(ctx.meta);
    const noise = valueNoise(box, seed || 1);
    const vals = keep.map((i) => noise(i % W, Math.floor(i / W)));
    const sorted = Float32Array.from(vals).sort();
    const tot = sh.low + sh.moderate + sh.high;
    const qLow = sorted[Math.floor((sorted.length - 1) * (sh.low / tot))];
    const qMod = sorted[Math.floor((sorted.length - 1) * ((sh.low + sh.moderate) / tot))];
    keep.forEach((i, k) => (cls[i] = vals[k] <= qLow ? 2 : vals[k] <= qMod ? 3 : 4));
  } else {
    const c = { low: 2, moderate: 3, high: 4 }[severity];
    for (const i of keep) cls[i] = c;
  }
  return { cls, box, drawnPixels: cells.length };
}

/** Severity mix for "Mixed": the showcase's latest real fire, or the average given for a picked watershed (A1). */
function mixedShare(meta) {
  return meta.mixed ? meta.mixed.share : meta.fires[meta.fires.length - 1].severity_share;
}

/** MTBS classes on the domain grid for a fire: shipped for showcase watersheds, fetched for picked ones. */
async function fireClasses(id) {
  if (!ctx.meta.custom) return readTif(`${ctx.base}/mtbs_${id}.tif`);
  if (!ctx.fireCache.has(id)) {
    const f = ctx.fires.features.find((x) => x.properties.fire_id === id);
    const fm = ctx.meta.fires.find((x) => x.id === id);
    ctx.fireCache.set(id, fireSeverity(ctx.meta, E.fdir0, f.geometry, fm.year));
  }
  return ctx.fireCache.get(id);
}

/**
 * In a picked watershed, run the model on the land cover of the right NLCD year: the year before a real fire, the
 * latest year (2021) for a drawn one. Engines are kept per year, so switching back is instant.
 */
async function useLandCover(year, progress) {
  if (!ctx.meta.custom || ctx.year === year) return;
  if (!ctx.engines.has(year)) {
    progress(`Loading the ${year} land cover, from before the fire…`);
    const arrays = await withLandCover(ctx.inputs, year);
    const e = new Engine({ meta: ctx.meta, network: ctx.network, ...arrays });
    e.fdir0 = arrays.fdir;
    ctx.engines.set(year, e);
  }
  E = ctx.engines.get(year);
  ctx.year = year;
  recoveryCache = null;
}

async function burnFromFire(id) {
  const m = await fireClasses(id);
  const { W, H } = E;
  const cls = new Uint8Array(W * H);
  let c0 = W, r0 = H, c1 = 0, r1 = 0;
  for (let i = 0; i < m.length; i++) {
    const v = m[i];
    if (v >= 1 && v <= 4 && E.comp[i] >= 0) {
      cls[i] = v;
      const r = Math.floor(i / W), c = i % W;
      if (c < c0) c0 = c; if (c > c1) c1 = c; if (r < r0) r0 = r; if (r > r1) r1 = r;
    }
  }
  return { cls, box: [c0, r0, c1 + 1, r1 + 1] };
}

// --- images -------------------------------------------------------------------------------------
async function burnImages(years) {
  if (!burnBox) return null;
  const [c0, r0, c1, r1] = burnBox;
  const w = c1 - c0, h = r1 - r0;
  if (w <= 0 || h <= 0) return null;
  const ero = new Uint8ClampedArray(w * h * 4), sev = new Uint8ClampedArray(w * h * 4);
  const v = E.burnedErosion(years);
  const b = E.burn;
  for (let k = 0; k < b.bIdx.length; k++) {
    const i = E.idx[b.bIdx[k]];
    const r = Math.floor(i / E.W) - r0, c = (i % E.W) - c0;
    const o = (r * w + c) * 4;
    const [R, G, B] = colorErosion(v[k]);
    ero[o] = R; ero[o + 1] = G; ero[o + 2] = B; ero[o + 3] = 255;
    const sc = SEV_COLORS[b.bSev[k] + 1];
    sev[o] = sc[0]; sev[o + 1] = sc[1]; sev[o + 2] = sc[2]; sev[o + 3] = 230;
  }
  return { corners: cornersOf(c0, r0, c1, r1), erosion: await toPng(ero, w, h), severity: await toPng(sev, w, h) };
}

async function layerImage(name) {
  const { W, H, m, idx } = E;
  const rgba = new Uint8ClampedArray(W * H * 4);
  const put = (j, col, a = 255) => { const o = idx[j] * 4; rgba[o] = col[0]; rgba[o + 1] = col[1]; rgba[o + 2] = col[2]; rgba[o + 3] = a; };
  if (name === 'erosion') {
    const v = E.baselineErosion();
    // alpha ramp: low erosion stays faint so the base map shows through
    for (let j = 0; j < m; j++) {
      if (!(v[j] > 0)) continue;
      const t = Math.min(Math.max((Math.log10(v[j]) + 2) / 4.7, 0), 1);
      put(j, colorErosion(v[j]), Math.round(35 + 220 * t));
    }
  } else if (name === 'nlcd') {
    for (let j = 0; j < m; j++) { const c = NLCD_COLORS[E.nlcd[j]]; if (c) put(j, c); }
  } else if (name === 'kf') {
    for (let j = 0; j < m; j++) if (E.kf[j] > 0) put(j, kfColor(E.kf[j] / 100));
  } else if (name.startsWith('mtbs:')) {
    const mt = await fireClasses(name.slice(5));
    for (let i = 0; i < mt.length; i++) {
      const v = mt[i];
      if (v >= 1 && v <= 4) { const o = i * 4, c = SEV_COLORS[v]; rgba[o] = c[0]; rgba[o + 1] = c[1]; rgba[o + 2] = c[2]; rgba[o + 3] = 235; }
    }
  }
  return { corners: ctx.meta.grid.corners, png: await toPng(rgba, W, H) };
}

// --- message handling ---------------------------------------------------------------------------
async function handle(msg, progress = () => {}) {
  switch (msg.type) {
    case 'load': {
      const { ws, base, meta, network } = msg;
      const names = ['fdir', 'kls', 'icb', 'ici', 'nlcd', 'kf', 'cat'];
      const arrs = await Promise.all(names.map((n) => readTif(`${base}/${n}.tif`)));
      const d = { meta, network };
      names.forEach((n, k) => (d[n] = arrs[k]));
      const te = performance.now();
      E = new Engine(d);
      timing.engine = Math.round(performance.now() - te);
      const conv = proj4(meta.grid.proj4, 'WGS84');
      ctx = { ws, base, meta, network, T: meta.grid.transform, toLonLat: (p) => conv.forward(p), toXY: (p) => conv.inverse(p) };
      burnBox = null; burnCls = null;
      return { ok: true, pixels: E.m, loopFree: E.orderLen === E.m, timing: { ...timing } };
    }
    case 'buildCustom': {
      const t0 = performance.now();
      let b;
      try {
        b = await buildAnywhere(msg, progress);
      } catch (err) {
        if (err instanceof PlaceError) return { placeError: err.message };
        throw err;
      }
      const props = b.network.features.map((f) => f.properties);
      E = new Engine({ meta: b.meta, network: props, ...b.arrays });
      E.fdir0 = b.arrays.fdir;
      const conv = proj4(b.meta.grid.proj4, 'WGS84');
      ctx = { ws: 'custom', base: null, meta: b.meta, network: props, fires: b.fires, fireCache: new Map(), T: b.meta.grid.transform, toLonLat: (p) => conv.forward(p), toXY: (p) => conv.inverse(p),
        inputs: b.inputs, engines: new Map([[NLCD_YEAR, E]]), year: NLCD_YEAR };
      burnBox = null; burnCls = null; recoveryCache = null;
      return { meta: b.meta, network: b.network, basin: b.basin, fires: b.fires, seconds: Math.round((performance.now() - t0) / 100) / 10, loopFree: E.orderLen === E.m };
    }
    case 'burnPolygon': {
      await useLandCover(NLCD_YEAR, progress);
      const { cls, box, drawnPixels } = burnFromPolygon(msg.geometry, msg.severity, msg.seed);
      burnCls = cls; burnBox = box; recoveryCache = null;
      const s = E.setBurn(cls);
      return { ...s, drawnKm2: (drawnPixels * 900) / 1e6, nlcdYear: ctx.year || ctx.meta.nlcd_year };
    }
    case 'burnFire': {
      if (ctx.meta.custom) await useLandCover(preFireNlcd(ctx.meta.fires.find((f) => f.id === msg.id).year), progress);
      const { cls, box } = await burnFromFire(msg.id);
      burnCls = cls; burnBox = box; recoveryCache = null;
      return { ...E.setBurn(cls), nlcdYear: ctx.year || ctx.meta.nlcd_year };
    }
    case 'clear': {
      E.setBurn(new Uint8Array(E.W * E.H));
      burnBox = null; burnCls = null; recoveryCache = null;
      return { ok: true };
    }
    case 'compute': {
      const r = E.compute({ years: msg.years, i15: msg.i15 });
      if (r.debris && r.debris.drainages) {
        for (const d of r.debris.drainages) {
          d.lonlat = lonlatOfPixel((d.cell % E.W) + 0.5, Math.floor(d.cell / E.W) + 0.5);
          delete d.cell;
        }
      }
      if (!r.empty) {
        r.recovery = recoveryCache || (recoveryCache = E.recovery());
        r.images = msg.images === false ? null : await burnImages(msg.years);
      }
      return r;
    }
    case 'layer':
      return layerImage(msg.name);
    default:
      throw new Error('unknown message ' + msg.type);
  }
}

let recoveryCache = null;

self.onmessage = async (e) => {
  const { id, msg } = e.data;
  try {
    const result = await handle(msg, (text) => self.postMessage({ id, progress: text }));
    self.postMessage({ id, result });
  } catch (err) {
    self.postMessage({ id, error: String((err && err.stack) || err) });
  }
};
