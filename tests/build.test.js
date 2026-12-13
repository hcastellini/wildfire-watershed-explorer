// Checks the browser watershed builder (src/model/build.js) against the pipeline (pipeline/03_terrain.py and
// 04_export.py) on Gallinas Creek, from the pipeline's own cached inputs in work/gallinas (not in git, so this test
// is skipped on GitHub). The builder fills depressions differently, so results are compared within tolerances.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fromArrayBuffer } from 'geotiff';
import proj4 from 'proj4';
import { buildRasters, rasterizePolygon, nearestFill, fillDepressions, flowDirections, flowOrder } from '../src/model/build.js';
import { Engine } from '../src/model/engine.js';

const WORK = new URL('../work/gallinas/', import.meta.url);
const DATA = new URL('../public/data/gallinas/', import.meta.url);
const have = existsSync(new URL('dem.tif', WORK));

async function tif(url) {
  const b = readFileSync(url);
  const t = await fromArrayBuffer(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
  const [band] = await (await t.getImage()).readRasters();
  return band;
}
const json = (url) => JSON.parse(readFileSync(url));

test('flow routing on a small synthetic valley has no loops and drains to the edge', () => {
  const W = 40, H = 30, dem = new Float64Array(W * H);
  for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) dem[r * W + c] = Math.abs(c - 20) * 2 + r * 0.5 + (r === 10 && c === 20 ? -5 : 0);
  dem[12 * W + 20] = dem[11 * W + 20]; // a flat
  const z = fillDepressions(dem, W, H);
  const { order } = flowOrder(flowDirections(z, W, H), W, H);
  assert.equal(order.length, W * H);
});

test('nearest fill gives gaps the closest label', () => {
  const lab = new Int32Array([1, 0, 0, 0, 2]);
  nearestFill(lab, 5, 1);
  assert.deepEqual([...lab], [1, 1, 1, 2, 2]);
});

test('Gallinas Creek: the browser builder reproduces the pipeline within tolerances', { skip: !have && 'work/gallinas not present' }, async () => {
  const g = json(new URL('grid.json', WORK));
  const W = g.width, H = g.height, T = g.transform;
  const epsg = Number(g.crs.split(':')[1]);
  const conv = proj4('WGS84', `+proj=utm +zone=${epsg % 100} +datum=WGS84 +units=m +no_defs`);
  const toPx = ([lon, lat]) => { const [x, y] = conv.forward([lon, lat]); return [(x - T[2]) / T[0], (y - T[5]) / T[4]]; };
  const polys = (geom) => (geom.type === 'Polygon' ? [geom.coordinates] : geom.coordinates);
  const dem = await tif(new URL('dem.tif', WORK));
  const nlcd = await tif(new URL('nlcd.tif', WORK));
  const kf = await tif(new URL('kffact.tif', WORK));
  const inside = new Uint8Array(W * H);
  for (const f of json(new URL('basin.geojson', WORK)).features) for (const p of polys(f.geometry)) rasterizePolygon(p.map((r) => r.map(toPx)), W, H, inside, 1);
  const cat = new Int32Array(W * H);
  json(new URL('catchments.geojson', WORK)).features.forEach((f, k) => { for (const p of polys(f.geometry)) rasterizePolygon(p.map((r) => r.map(toPx)), W, H, cat, k + 1); });
  nearestFill(cat, W, H);
  const mv = json(new URL('meta_vectors.json', WORK));
  const [oc, or] = toPx(mv.outlet_lonlat);
  const b = buildRasters({ grid: { ...g, transform: T }, dem, nlcd, kf, cat, inside, outlet: [Math.floor(or), Math.floor(oc)], forest: 'dry' });
  assert.ok(b.iou > 0.9, `IoU with the NLDI basin ${b.iou}`);

  // domain overlap with the shipped rasters (both crops of the same 30 m grid)
  const meta = json(new URL('meta.json', DATA));
  const ship = await tif(new URL('fdir.tif', DATA));
  const sw = meta.grid.width, dc = Math.round((b.grid.transform[2] - meta.grid.transform[2]) / 30), dr = Math.round((meta.grid.transform[5] - b.grid.transform[5]) / 30);
  let inter = 0, nb = 0, ns = 0;
  for (let i = 0; i < ship.length; i++) if (ship[i] !== 255) ns++;
  for (let r = 0; r < b.grid.height; r++) for (let c = 0; c < b.grid.width; c++) {
    if (b.fdir[r * b.grid.width + c] === 255) continue;
    nb++;
    const rr = r + dr, cc = c + dc;
    if (rr >= 0 && rr < meta.grid.height && cc >= 0 && cc < sw && ship[rr * sw + cc] !== 255) inter++;
  }
  const domIou = inter / (nb + ns - inter);
  assert.ok(domIou > 0.97, `domain IoU with the pipeline ${domIou}`);

  // the model run on both, for the real fire
  const network = json(new URL('network.geojson', DATA)).features.map((f) => f.properties).sort((a, b2) => a.i - b2.i);
  const shipped = { meta, network };
  for (const k of ['fdir', 'kls', 'icb', 'ici', 'nlcd', 'kf', 'cat']) shipped[k] = await tif(new URL(`${k}.tif`, DATA));
  const e0 = new Engine(shipped);
  const e1 = new Engine({ meta: { ...meta, grid: { ...meta.grid, width: b.grid.width, height: b.grid.height } }, network, ...b });
  assert.equal(e1.orderLen, e1.m, 'no loops');
  const fire = meta.fires[0];
  e0.setBurn(await tif(new URL(fire.file, DATA)));
  const full = await tif(new URL(`mtbs_${fire.id}.tif`, WORK));
  const [c0, r0, c1, r1] = b.crop, cls = new Uint8Array(b.grid.width * b.grid.height);
  for (let r = r0; r < r1; r++) for (let c = c0; c < c1; c++) { const v = full[r * W + c]; const j = (r - r0) * (c1 - c0) + (c - c0); if (v >= 1 && v <= 4 && b.fdir[j] !== 255) cls[j] = v; }
  e1.setBurn(cls);
  const a = e0.compute({ years: 0, i15: 24 }), z = e1.compute({ years: 0, i15: 24 });
  const rel = (x, y) => Math.abs(x - y) / Math.max(Math.abs(x), Math.abs(y));
  const report = { domIou, area: [a.areaKm2, z.areaKm2], erosionAfter: [a.erosionAfter, z.erosionAfter], delivered: [a.delivered, z.delivered], debris: [[a.debris.n, a.debris.pMax], [z.debris.n, z.debris.pMax]] };
  if (process.env.VERBOSE) console.log(JSON.stringify(report));
  assert.ok(rel(a.areaKm2, z.areaKm2) < 0.03, `area ${JSON.stringify(report.area)}`);
  for (const k of [0, 1]) {
    assert.ok(rel(a.erosionAfter[k], z.erosionAfter[k]) < 0.1, `erosion ${JSON.stringify(report.erosionAfter)}`);
    assert.ok(rel(a.delivered[k], z.delivered[k]) < 0.2, `delivered ${JSON.stringify(report.delivered)}`);
    assert.ok(Math.abs(a.debris.pMax[k] - z.debris.pMax[k]) < 0.1, `debris ${JSON.stringify(report.debris)}`);
  }
  assert.ok(rel(a.debris.n, z.debris.n) < 0.15, `drainages ${JSON.stringify(report.debris)}`);
});
