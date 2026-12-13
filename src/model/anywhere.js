// Build a watershed for any point in the western US, in the Web Worker: fetch open data (sources.js), make the model
// rasters (build.js) and the vectors and metadata the sandbox needs, in the same shapes as a showcase watershed.
import proj4 from 'proj4';
import { CELL } from './core.js';
import { gridFor, utmEpsg, utmProj4, eachPixel, rasterizePolygon, nearestFill, buildRasters } from './build.js';
import * as src from './sources.js';

export const MAX_KM2 = 1500, MIN_KM2 = 5;
const CFS = 0.0283168;
const ALBERS = '+proj=aea +lat_0=23 +lon_0=-96 +lat_1=29.5 +lat_2=45.5 +x_0=0 +y_0=0 +datum=NAD83 +units=m +no_defs';
const MERC = 'EPSG:3857';

/** An error whose message is meant for the user. */
export class PlaceError extends Error {}

const ringsOf = (g) => (g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : []).flat();
function bboxOf(rings, pad = 0) {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const r of rings) for (const [x, y] of r) { if (x < w) w = x; if (x > e) e = x; if (y < s) s = y; if (y > n) n = y; }
  return [w - pad, s - pad, e + pad, n + pad];
}

/**
 * @param {object} o  lon, lat: the point picked; base: URL of the site's data folder; mixed: default severity mix
 * @param {function} progress  (message) => void
 * @returns {{ meta, network, basin, fires, arrays, perims }}
 */
export async function buildAnywhere({ lon, lat, base, mixed }, progress = () => {}) {
  progress('Finding the nearest stream…');
  const eco = await src.ecoregion(base, lon, lat);
  if (!eco.code) throw new PlaceError('That spot is outside the 11 western states this tool covers (Arizona, California, Colorado, Idaho, Montana, Nevada, New Mexico, Oregon, Utah, Washington and Wyoming).');
  const { comid, line } = await src.locate(lon, lat);
  const fl = await src.flowline(comid);
  const da = Number(fl.totdasqkm);
  if (da > MAX_KM2) throw new PlaceError(`The stream there drains about ${Math.round(da).toLocaleString('en-US')} km², more than this tool can handle in a browser (up to ${MAX_KM2.toLocaleString('en-US')} km²). Pick a spot farther upstream or on a smaller stream.`);
  if (da < MIN_KM2) throw new PlaceError(`The stream there drains only about ${da < 1 ? 'one' : da.toFixed(1)} km². Pick a spot on a bigger stream (at least ${MIN_KM2} km²).`);
  const outletLL = line[line.length - 1];

  progress('Outlining the watershed…');
  const [basinGeom, ut] = await Promise.all([src.basin(comid), src.upstreamComids(comid)]);
  const bRings = ringsOf(basinGeom);
  const bbox = bboxOf(bRings);
  const epsg = utmEpsg((bbox[0] + bbox[2]) / 2);
  const toUtm = proj4('WGS84', utmProj4(epsg));
  const bx = bboxOf(bRings.map((r) => r.map((p) => toUtm.forward(p))));
  const grid = gridFor(bx, epsg);
  const W = grid.width, H = grid.height, T = grid.transform, n = W * H;
  const gx0 = T[2], gy1 = T[5], gx1 = gx0 + W * CELL, gy0 = gy1 - H * CELL;
  const llBox = bboxOf([[[gx0, gy0], [gx1, gy0], [gx1, gy1], [gx0, gy1]].map((p) => toUtm.inverse(p))], 0.002);
  const toAlb = proj4(utmProj4(epsg), ALBERS), toMerc = proj4(utmProj4(epsg), MERC);
  const box = (conv, pad) => { const b = bboxOf([[[gx0, gy0], [gx1, gy0], [gx1, gy1], [gx0, gy1]].map((p) => conv.forward(p))]); return [b[0] - pad, b[1] - pad, b[2] + pad, b[3] + pad]; };

  progress(`Downloading elevation, land cover, streams and soils for about ${Math.round(da).toLocaleString('en-US')} km²…`);
  const parts = { elevation: 0, soils: 0 };
  const tell = () => progress(`Downloading: elevation ${Math.round(100 * parts.elevation)}%, soils ${Math.round(100 * parts.soils)}%…`);
  const [elev, lc, flw, cats, soils, fireFeats] = await Promise.all([
    src.elevation(llBox, src.DEM_ZOOM, (a, b) => { parts.elevation = a / b; tell(); }),
    src.landCover(box(toAlb, 300)),
    src.flowlines(bboxOf(bRings, 0.01)),
    src.catchments(bboxOf(bRings, 0.01)),
    src.soilPolygons(llBox, (a, b) => { parts.soils = a / b; tell(); }),
    src.fires(bbox).catch(() => []),
  ]);

  progress('Looking up soil erodibility and rainfall…');
  const catF = cats.filter((f) => ut.has(Number(f.properties.featureid)));
  const [kByMu, rUs] = await Promise.all([
    src.soilK(new Set(soils.map((p) => p.mukey))),
    src.erosivity(base, catF.map((f) => Number(f.properties.featureid))),
  ]);

  progress('Putting the maps on one 30 m grid…');
  const dem = new Float32Array(n);
  eachPixel(grid, (x, y) => toUtm.inverse([x, y]), (k, lo, la) => { dem[k] = src.sampleElevation(elev, lo, la); });
  const nlcd = resampleCover(grid, lc, toAlb);
  const toPx = (p) => { const [x, y] = toUtm.forward(p); return [(x - T[2]) / T[0], (y - T[5]) / T[4]]; };
  const inside = new Uint8Array(n);
  rasterizePolygon(bRings.map((r) => r.map(toPx)), W, H, inside, 1);
  // forest settings from the ecoregion covering most of the basin (Assumption A7), sampled every 10th pixel
  const votes = new Map();
  eachPixel(grid, (x, y) => toUtm.inverse([x, y]), (k, lo, la) => {
    if (!inside[k] || (k % W) % 10 || ((k / W) | 0) % 10) return;
    const c = eco.at(lo, la);
    if (c) votes.set(c, (votes.get(c) || 0) + 1);
  });
  const ecoB = votes.size ? eco.describe([...votes].sort((a, b) => b[1] - a[1])[0][0]) : eco;
  const cat = new Int32Array(n);
  catF.forEach((f, k) => rasterizePolygon(ringsOf(f.geometry).map((r) => r.map(toPx)), W, H, cat, k + 1));
  nearestFill(cat, W, H);
  // soils: map-unit polygons rasterized by index, gaps (no SSURGO survey) given the nearest surveyed soil
  const kf = new Float32Array(n).fill(-1);
  let soilGap = 1;
  if (soils.length) {
    const lab = new Int32Array(n);
    soils.forEach((p, k) => rasterizePolygon(p.rings.map((r) => r.map(toPx)), W, H, lab, k + 1));
    let ins = 0, gap = 0;
    for (let i = 0; i < n; i++) if (inside[i]) { ins++; if (!lab[i]) gap++; }
    soilGap = ins ? gap / ins : 1;
    nearestFill(lab, W, H);
    for (let i = 0; i < n; i++) if (lab[i]) { const v = kByMu.get(soils[lab[i] - 1].mukey); kf[i] = v === undefined ? -1 : v; }
  }
  if (soilGap > 0.95) throw new PlaceError('There is almost no detailed soil survey (SSURGO) for this watershed, so the erosion model cannot run here. Try a spot nearby.');

  progress('Tracing how water flows across every 30 m cell…');
  const [oc, or] = toPx(outletLL);
  const forest = ecoB.moist ? 'moist' : 'dry';
  const inputs = { grid, dem, kf, cat, inside, outlet: [Math.floor(or), Math.floor(oc)], forest, epsg, albBox: box(toAlb, 300) };
  const arrays = buildRasters({ ...inputs, nlcd });

  // stream network: flowlines upstream of the outlet, upstream first, each pointing to the one below
  const flF = flw.filter((f) => ut.has(Number(f.properties.comid))).sort((a, b) => b.properties.hydroseq - a.properties.hydroseq);
  const idx = new Map(flF.map((f, i) => [Number(f.properties.comid), i]));
  const byHs = new Map(flF.map((f) => [f.properties.hydroseq, Number(f.properties.comid)]));
  const network = {
    type: 'FeatureCollection',
    features: flF.map((f, i) => {
      const p = f.properties, c = Number(p.comid), dnC = c === comid ? null : byHs.get(p.dnhydroseq);
      return { type: 'Feature', geometry: f.geometry, properties: {
        i, comid: c, name: p.gnis_name || null, order: p.streamorde, da: p.totdasqkm,
        q: Math.round(Math.max(Number(p.qe_ma) || 0, 0.001) * CFS * 1e4) / 1e4,
        dn: dnC != null && idx.has(dnC) ? idx.get(dnC) : -1, in_basin: true, on_route: false,
      } };
    }),
  };
  const rVals = [...rUs.values()].filter((v) => v != null).sort((a, b) => a - b);
  const rMed = rVals.length ? rVals[Math.floor(rVals.length / 2)] : null;
  if (rMed == null) throw new PlaceError('No rainfall erosivity is published for this watershed.');
  const catchments = catF.map((f) => { const c = Number(f.properties.featureid), r = rUs.get(c); return { comid: c, r: Math.round((r == null ? rMed : r) * 17.02 * 10) / 10, fl: idx.has(c) ? idx.get(c) : -1 }; });

  progress('Finding gauges and past fires…');
  const gl = await src.gauges(comid, new Set(idx.keys())).catch(() => []);
  const gaugesMeta = gl.map((g) => ({ site: g.site, name: g.name.replace(/\b([A-Z])([A-Z]+)\b/g, (_, a, b) => a + b.toLowerCase()), fl: idx.get(g.comid), lon: g.lon, lat: g.lat, active: g.active, q_begin: g.q_begin, q_end: g.q_end }));

  // past fires: MTBS perimeters that cover at least half a square kilometre of the domain
  const cg = arrays.grid, cw = cg.width, ch = cg.height, CT = cg.transform;
  const toCrop = (p) => { const [x, y] = toUtm.forward(p); return [(x - CT[2]) / CT[0], (y - CT[5]) / CT[4]]; };
  const perims = [];
  const lab = new Uint8Array(cw * ch);
  for (const f of fireFeats) {
    if (!f.geometry) continue;
    lab.fill(0);
    rasterizePolygon(ringsOf(f.geometry).map((r) => r.map(toCrop)), cw, ch, lab, 1);
    let cnt = 0;
    for (let j = 0; j < lab.length; j++) if (lab[j] && arrays.fdir[j] !== 255) cnt++;
    if (cnt * CELL * CELL / 1e6 >= 0.5) perims.push({ f, km2: (cnt * CELL * CELL) / 1e6 });
  }
  perims.sort((a, b) => b.f.properties.year - a.f.properties.year || b.km2 - a.km2);
  const firesKept = perims.slice(0, 15);
  const title = (s) => String(s || '').toLowerCase().replace(/\b\w/g, (m) => m.toUpperCase());
  const fireMeta = firesKept.map(({ f, km2 }) => {
    const p = f.properties, nm = title(p.fire_name);
    return { id: p.fire_id, name: /fire$/i.test(nm) ? nm : `${nm} Fire`, year: p.year, acres_total: p.acres, perimeter_km2_in_domain: Math.round(km2 * 10) / 10, year_mosaic: p.year };
  });
  const firesFc = { type: 'FeatureCollection', features: firesKept.map(({ f }) => ({ type: 'Feature', geometry: f.geometry, properties: { fire_id: f.properties.fire_id, fire_name: f.properties.fire_name, year: f.properties.year, acres: f.properties.acres, label: title(f.properties.fire_name), showcase: true } })) };

  const corner = (c, r) => toUtm.inverse([CT[2] + c * CT[0], CT[5] + r * CT[4]]).map((v) => Math.round(v * 1e6) / 1e6);
  const b4 = bboxOf(bRings);
  const name = fl.gnis_name ? `${fl.gnis_name} above your point` : 'Watershed above your point';
  const meta = {
    id: 'custom', custom: true, name, state: '', story: null, forest, nlcd_year: src.NLCD_YEAR,
    ecoregion: { code: ecoB.code, name: ecoB.name },
    area_km2: Math.round((arrays.pixels * CELL * CELL) / 1e6), center: [(b4[0] + b4[2]) / 2, (b4[1] + b4[3]) / 2], bounds: b4,
    grid: { epsg, proj4: utmProj4(epsg), width: cw, height: ch, transform: CT, cell: CELL, corners: [corner(0, 0), corner(cw, 0), corner(cw, ch), corner(0, ch)] },
    scales: { kls: 1e-4, ic_offset: -14, ic_scale: 1 / 16, kf: 0.01 },
    outlet: { site: null, name: 'your point', fl: idx.get(comid) },
    town: { name: 'Your point', note: '', lonlat: outletLL, fl: idx.get(comid) },
    picked: [lon, lat], comid,
    catchments, gauges: gaugesMeta, fires: fireMeta, pfds: null, mixed,
    checks: { basinIoU: Math.round(arrays.iou * 1000) / 1000, soilGapShare: Math.round(soilGap * 1000) / 1000, drainageKm2: da },
  };
  delete arrays.crop;
  return { meta, network, basin: { type: 'Feature', geometry: basinGeom, properties: {} }, fires: firesFc, arrays, inputs };
}

function resampleCover(grid, lc, toAlb) {
  const nlcd = new Uint8Array(grid.width * grid.height);
  eachPixel(grid, (x, y) => toAlb.forward([x, y]), (k, x, y) => { nlcd[k] = src.sampleNearest(lc, x, y); });
  return nlcd;
}

/** The same watershed with the land cover of another NLCD year (for a real fire: the land before it burned). */
export async function withLandCover(inputs, year) {
  const lc = await src.landCover(inputs.albBox, year);
  const nlcd = resampleCover(inputs.grid, lc, proj4(utmProj4(inputs.epsg), ALBERS));
  const arrays = buildRasters({ ...inputs, nlcd });
  delete arrays.crop;
  return arrays;
}

/** MTBS severity classes (1 unburned-low ... 4 high) on the domain grid for one fire, inside its perimeter only. */
export async function fireSeverity(meta, fdir, perimeter, year) {
  const g = meta.grid, W = g.width, H = g.height, T = g.transform;
  const toMerc = proj4(g.proj4, MERC), toUtm = proj4('WGS84', g.proj4);
  const x0 = T[2], y1 = T[5], x1 = x0 + W * CELL, y0 = y1 - H * CELL;
  const b = bboxOf([[[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map((p) => toMerc.forward(p))]);
  const ras = await src.severityMosaic([b[0] - 500, b[1] - 500, b[2] + 500, b[3] + 500], year);
  const inPerim = new Uint8Array(W * H);
  rasterizePolygon(ringsOf(perimeter).map((r) => r.map((p) => { const [x, y] = toUtm.forward(p); return [(x - T[2]) / T[0], (y - T[5]) / T[4]]; })), W, H, inPerim, 1);
  const cls = new Uint8Array(W * H);
  eachPixel(g, (x, y) => toMerc.forward([x, y]), (k, x, y) => {
    if (!inPerim[k] || fdir[k] === 255) return;
    const v = src.sampleNearest(ras, x, y);
    if (v >= 1 && v <= 4) cls[k] = v;
  });
  return cls;
}
