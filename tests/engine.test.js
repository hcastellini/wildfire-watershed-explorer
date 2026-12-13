// Checks the browser engine (src/model/engine.js) against the Python reference (pipeline/reference_model.py)
// on every showcase fire, plus the sanity rules from the spec. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fromArrayBuffer } from 'geotiff';
import { Engine } from '../src/model/engine.js';

const DATA = new URL('../public/data/', import.meta.url);
const ref = JSON.parse(readFileSync(new URL('fixtures/reference.json', import.meta.url)));
const cache = new Map();

async function tif(path) {
  const b = readFileSync(new URL(path, DATA));
  const t = await fromArrayBuffer(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
  const [band] = await (await t.getImage()).readRasters();
  return band;
}

async function engine(ws) {
  if (cache.has(ws)) return cache.get(ws);
  const meta = JSON.parse(readFileSync(new URL(`${ws}/meta.json`, DATA)));
  const network = JSON.parse(readFileSync(new URL(`${ws}/network.geojson`, DATA))).features.map((f) => f.properties).sort((a, b) => a.i - b.i);
  const d = { meta, network };
  for (const n of ['fdir', 'kls', 'icb', 'ici', 'nlcd', 'kf', 'cat']) d[n] = await tif(`${ws}/${n}.tif`);
  const e = new Engine(d);
  cache.set(ws, e);
  return e;
}

const close = (a, b, rel = 1e-3, abs = 1e-6) => Math.abs(a - b) <= Math.max(abs, rel * Math.max(Math.abs(a), Math.abs(b)));
const pair = (a, b, msg, rel) => { assert.ok(close(a[0], b[0], rel) && close(a[1], b[1], rel), `${msg}: js ${a} vs py ${b}`); };

for (const c of ref) {
  test(`matches Python: ${c.ws} ${c.fire} years=${c.years} i15=${c.i15}`, async () => {
    const e = await engine(c.ws);
    assert.equal(e.orderLen, e.m, 'flow routing has no loops');
    e.setBurn(await tif(`${c.ws}/mtbs_${c.fire}.tif`));
    const r = e.compute({ years: c.years, i15: c.i15 });
    assert.ok(close(r.areaKm2, c.area_km2), 'area');
    assert.equal(Boolean(r.recovered), c.recovered, 'recovered');
    pair(r.erosionBefore, c.erosion_before, 'erosion before');
    pair(r.erosionAfter, c.erosion_after, 'erosion after');
    pair(r.delivered, c.delivered, 'delivered', 2e-3);
    pair(r.storm, c.storm, 'storm', 2e-3);
    assert.equal(r.points.length, c.points.length, 'reporting points');
    r.points.forEach((p, k) => {
      assert.equal(p.fl, c.points[k].fl, `point ${k} flowline`);
      pair(p.avg, c.points[k].dC_avg, `point ${k} avg`, 2e-3);
      pair(p.storm, c.points[k].dC_storm, `point ${k} storm`, 2e-3);
    });
    if (c.debris && c.debris.not_applicable) {
      assert.equal(r.debris.notApplicable, c.debris.not_applicable, 'debris model no longer applies');
    } else if (c.debris) {
      assert.equal(r.debris.n, c.debris.n, 'drainages');
      pair(r.debris.pMax, c.debris.p_max, 'debris pmax');
      assert.deepEqual(r.debris.n50, c.debris.n_over_50, 'debris n50');
    }
  });
}

test('sanity: no fire gives no change', async () => {
  const e = await engine('santiam');
  e.setBurn(new Uint8Array(e.W * e.H));
  assert.ok(e.compute({ years: 0, i15: 24 }).empty);
});

test('sanity: more severe and bigger fires give more erosion; downstream is smaller than at the burn', async () => {
  for (const ws of ['santiam', 'gallinas', 'mckenzie', 'poudre']) {
    const e = await engine(ws);
    const m = await tif(`${ws}/mtbs_${e.meta.fires[0].id}.tif`);
    const runWith = (cls) => { e.setBurn(cls); return e.compute({ years: 0, i15: 24 }); };
    // same footprint at uniform low, moderate, high
    const foot = (v) => m.map((x) => (x >= 2 && x <= 4 ? v : 0));
    const [lo, mod, hi] = [2, 3, 4].map((v) => runWith(foot(v)));
    for (const k of [0, 1]) {
      assert.ok(lo.erosionAfter[k] < mod.erosionAfter[k] && mod.erosionAfter[k] < hi.erosionAfter[k], `${ws} severity order`);
      assert.ok(lo.delivered[k] < mod.delivered[k] && mod.delivered[k] < hi.delivered[k], `${ws} delivered order`);
    }
    // half the footprint (rows above the fire's middle) gives less sediment
    let rows = [];
    m.forEach((x, i) => { if (x >= 2) rows.push(Math.floor(i / e.W)); });
    rows.sort((a, b) => a - b);
    const mid = rows[Math.floor(rows.length / 2)];
    const half = foot(4).map((x, i) => (Math.floor(i / e.W) < mid ? x : 0));
    const h = runWith(half);
    assert.ok(h.delivered[1] < hi.delivered[1] && h.areaKm2 < hi.areaKm2, `${ws} size order`);
    // concentration change at the gauge and the town is no larger than just below the burn
    for (const r of [lo, mod, hi, h]) {
      const out = r.points[0];
      for (const p of r.points.slice(1)) {
        assert.ok(p.storm[1] <= out.storm[1] * 1.0001 && p.storm[0] <= out.storm[0] * 1.0001, `${ws} ${p.kind} storm <= outlet`);
        assert.ok(p.avg[1] <= out.avg[1] * 1.0001, `${ws} ${p.kind} average <= outlet`);
      }
    }
    // recovery: delivered sediment falls with years since fire
    e.setBurn(foot(4));
    const rec = e.recovery(24);
    for (let y = 1; y < rec.length; y++) assert.ok(rec[y].delivered[1] <= rec[y - 1].delivered[1] + 1e-9, `${ws} recovery`);
  }
});

test('sanity: round fires anywhere in each watershed: concentration only falls downstream of the burn', async () => {
  for (const ws of ['santiam', 'gallinas', 'mckenzie', 'poudre']) {
    const e = await engine(ws);
    const { W, H, idx, m } = e;
    // nine centers spread through the domain (every m/10-th domain pixel), radius 100 px (3 km), mixed classes
    for (let s = 1; s <= 9; s++) {
      const c = idx[Math.floor((m * s) / 10)], cx = c % W, cy = Math.floor(c / W);
      const cls = new Uint8Array(W * H);
      for (let y = Math.max(0, cy - 100); y < Math.min(H, cy + 101); y++) {
        for (let x = Math.max(0, cx - 100); x < Math.min(W, cx + 101); x++) {
          if ((x - cx) ** 2 + (y - cy) ** 2 <= 10000) cls[y * W + x] = 2 + ((x * 7 + y * 13) % 3);
        }
      }
      e.setBurn(cls);
      const r = e.compute({ years: 0, i15: 36 });
      if (r.empty) continue;
      const out = r.points[0];
      assert.ok(r.points.every((p) => Number.isFinite(p.storm[1]) && Number.isFinite(p.avg[1])), `${ws} center ${s}: finite values`);
      assert.ok(r.loaded.every(([, lo, hi]) => Number.isFinite(lo) && Number.isFinite(hi)), `${ws} center ${s}: finite flow line`);
      for (const p of r.points.slice(1)) {
        assert.ok(p.storm[1] <= out.storm[1] * 1.0001 && p.avg[1] <= out.avg[1] * 1.0001, `${ws} center ${s}: ${p.kind} above outlet`);
      }
      for (let k = 1; k < r.path.length; k++) assert.ok(r.path[k].stormHi <= r.path[k - 1].stormHi * 1.0001, `${ws} center ${s}: path rises at step ${k}`);
    }
  }
});

// ---- Part 6 additions: the "beyond" label, and the numbers the info dialogs compare against outside data ----
import { beyondLevel, BEYOND_MGL } from '../src/model/core.js';

test('beyond label: only concentrations at or above the threshold are replaced', () => {
  assert.equal(beyondLevel([10, 50000]), 0);
  assert.equal(beyondLevel([50000, BEYOND_MGL]), 1);
  assert.equal(beyondLevel([BEYOND_MGL * 2, BEYOND_MGL]), 2);
  const measured = JSON.parse(readFileSync(new URL('measured.json', DATA)));
  const top = Math.max(...Object.values(measured.sites).map((s) => s.max));
  assert.ok(BEYOND_MGL >= 3 * top, `threshold ${BEYOND_MGL} is well above the muddiest measured sample ${top}`);
});

const official = JSON.parse(readFileSync(new URL('usgs_debris.json', DATA)));
for (const [fid, o] of Object.entries(official)) {
  test(`USGS comparison: the app's debris numbers in usgs_debris.json match the JS engine (${o.fire})`, async () => {
    const e = await engine(o.ws);
    e.setBurn(await tif(`${o.ws}/mtbs_${fid}.tif`));
    for (const c of o.comparison) {
      const r = e.compute({ years: 0, i15: c.i15 });
      assert.equal(r.debris.n, c.app_n, `${c.i15} mm/h drainages`);
      // a drainage sitting right at the 50% line can land on either side in float32 (JS) vs float64 (Python)
      r.debris.n50.forEach((v, k) => assert.ok(Math.abs(v - c.app_n50[k]) <= 1, `${c.i15} mm/h n50: js ${r.debris.n50} vs py ${c.app_n50}`));
      pair(r.debris.pMax, c.app_pmax, `${c.i15} mm/h pmax`);
    }
    const f = JSON.parse(readFileSync(new URL(o.file, DATA)));
    assert.equal(f.basins.length, o.n, 'basin count');
    assert.ok(f.basins.every((b) => b.length === 3 + f.intensities.length && b.slice(3).every((p) => p >= 0 && p <= 1)), 'basin rows');
    // the debris card counts USGS drainages from the basin rows: that count must match the USGS figures
    for (const c of o.comparison) {
      const k = f.intensities.indexOf(c.i15);
      assert.equal(f.basins.filter((x) => x[3 + k] >= 0.5).length, c.official_n50, `${c.i15} mm/h USGS count from basin rows`);
    }
  });
}
