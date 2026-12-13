// Open data for a watershed anywhere in the western US, fetched in the Web Worker straight from public services
// (all send CORS headers). Used by worker.js to build the model rasters with build.js. MODEL.md, "Any watershed".

const NLDI = 'https://api.water.usgs.gov/nldi/linked-data';
const GEOSERVER = 'https://api.water.usgs.gov/geoserver/wmadata/ows';
const MRLC = 'https://www.mrlc.gov/geoserver';
const SDA = 'https://sdmdataaccess.sc.egov.usda.gov/Tabular/post.rest';
const MTBS = 'https://apps.fs.usda.gov/arcx/rest/services/EDW/EDW_MTBS_01/MapServer/63/query';
const TERRARIUM = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium';
const WATERDATA = 'https://api.waterdata.usgs.gov/ogcapi/v0/collections/time-series-metadata/items';

export const NLCD_YEAR = 2021;
export const DEM_ZOOM = 12;

/** fetch with a timeout and a few retries (public services are sometimes slow or briefly unavailable). */
async function get(url, init = {}, { tries = 3, timeout = 90000, as = 'json' } = {}) {
  let last;
  for (let k = 0; k < tries; k++) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeout);
    try {
      const r = await fetch(url, { ...init, signal: ctl.signal });
      if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
      return await (as === 'json' ? r.json() : as === 'blob' ? r.blob() : r.arrayBuffer());
    } catch (e) {
      last = e;
      if (k + 1 < tries) await new Promise((res) => setTimeout(res, 1500 * (k + 1)));
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error(`${new URL(url).host}: ${last && last.message}`);
}

/** Run async jobs with at most `n` at a time. */
async function pool(items, n, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) { const k = next++; out[k] = await fn(items[k], k); }
  }));
  return out;
}

// ---- NHDPlus network (USGS NLDI and the water-data GeoServer) ------------------------------------------------
/** The NHDPlus flowline nearest a point: its COMID and line (digitized downstream, so the last point is the outlet). */
export async function locate(lon, lat) {
  const d = await get(`${NLDI}/comid/position?coords=${encodeURIComponent(`POINT(${lon} ${lat})`)}&f=json`);
  const f = d.features && d.features[0];
  if (!f) throw new Error('no stream found near that point');
  const g = f.geometry, line = g.type === 'MultiLineString' ? g.coordinates.flat() : g.coordinates;
  return { comid: Number(f.properties.comid), line };
}

function wfsUrl(layer, extra) {
  const p = new URLSearchParams({ service: 'WFS', version: '1.0.0', request: 'GetFeature', typeName: `wmadata:${layer}`, outputFormat: 'application/json', srsName: 'EPSG:4326', ...extra });
  return `${GEOSERVER}?${p}`;
}

/** NHDPlus attributes of one flowline (drainage area, name). */
export async function flowline(comid) {
  const d = await get(wfsUrl('nhdflowline_network', { CQL_FILTER: `comid=${comid}`, propertyName: 'comid,gnis_name,totdasqkm,streamorde' }));
  if (!d.features.length) throw new Error('flowline not found');
  return d.features[0].properties;
}

export async function basin(comid) {
  const d = await get(`${NLDI}/comid/${comid}/basin?f=json`);
  return d.features[0].geometry;
}

export async function upstreamComids(comid) {
  const d = await get(`${NLDI}/comid/${comid}/navigation/UT/flowlines?distance=9999&f=json`);
  return new Set(d.features.map((f) => Number(f.properties.nhdplus_comid)));
}

export async function flowlines(bbox) {
  const d = await get(wfsUrl('nhdflowline_network', {
    bbox: `${bbox.join(',')},EPSG:4326`,
    propertyName: 'comid,gnis_name,streamorde,totdasqkm,qe_ma,hydroseq,dnhydroseq,the_geom',
  }), {}, { timeout: 180000 });
  return d.features;
}

export async function catchments(bbox) {
  const d = await get(wfsUrl('catchmentsp', { bbox: `${bbox.join(',')},EPSG:4326`, propertyName: 'featureid,the_geom' }), {}, { timeout: 180000 });
  return d.features;
}

/** USGS stream gauges upstream of the outlet (8-digit sites) with their daily-discharge record dates. */
export async function gauges(comid, keep) {
  const d = await get(`${NLDI}/comid/${comid}/navigation/UT/nwissite?distance=9999&f=json`);
  const sites = d.features.map((f) => ({ site: f.properties.identifier.replace('USGS-', ''), name: f.properties.name, comid: Number(f.properties.comid), lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1] }))
    .filter((s) => s.site.length === 8 && keep.has(s.comid));
  const out = await pool(sites.slice(0, 40), 6, async (s) => {
    try {
      const m = await get(`${WATERDATA}?${new URLSearchParams({ monitoring_location_id: `USGS-${s.site}`, parameter_code: '00060', f: 'json', limit: '50' })}`, {}, { tries: 2, timeout: 30000 });
      const daily = (m.features || []).map((f) => f.properties).filter((p) => p.statistic_id === '00003' || p.computation_period_identifier === 'Daily');
      if (!daily.length) return null;
      const begins = daily.map((p) => p.begin).filter(Boolean).sort(), ends = daily.map((p) => p.end).filter(Boolean).sort();
      return { ...s, q_begin: (begins[0] || '').slice(0, 10), q_end: (ends[ends.length - 1] || '').slice(0, 10) };
    } catch { return null; }
  });
  return out.filter(Boolean).map((s) => ({ ...s, active: Number(s.q_end.slice(0, 4)) >= 2020 }));
}

// ---- elevation: Terrarium tiles (Mapzen/Tilezen terrain tiles on AWS Open Data; USGS 3DEP in the US) ----------
const lon2x = (lon, z) => ((lon + 180) / 360) * 256 * 2 ** z;
const lat2y = (lat, z) => { const s = Math.sin((lat * Math.PI) / 180); return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * 256 * 2 ** z; };

/** Elevation mosaic (m) covering a lon/lat box, in global Web Mercator pixels at zoom z. */
export async function elevation([w, s, e, n], z = DEM_ZOOM, progress = () => {}) {
  const tx0 = Math.floor(lon2x(w, z) / 256), tx1 = Math.floor(lon2x(e, z) / 256);
  const ty0 = Math.floor(lat2y(n, z) / 256), ty1 = Math.floor(lat2y(s, z) / 256);
  const cols = tx1 - tx0 + 1, rows = ty1 - ty0 + 1, W = cols * 256, H = rows * 256;
  const data = new Float32Array(W * H);
  const tiles = [];
  for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) tiles.push([tx, ty]);
  let done = 0;
  await pool(tiles, 8, async ([tx, ty]) => {
    const blob = await get(`${TERRARIUM}/${z}/${tx}/${ty}.png`, {}, { as: 'blob' });
    const bmp = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    const cv = new OffscreenCanvas(256, 256), g = cv.getContext('2d', { willReadFrequently: true });
    g.drawImage(bmp, 0, 0);
    const px = g.getImageData(0, 0, 256, 256).data;
    const ox = (tx - tx0) * 256, oy = (ty - ty0) * 256;
    for (let r = 0; r < 256; r++) for (let c = 0; c < 256; c++) {
      const o = (r * 256 + c) * 4;
      data[(oy + r) * W + ox + c] = px[o] * 256 + px[o + 1] + px[o + 2] / 256 - 32768;
    }
    progress(++done, tiles.length);
  });
  return { z, x0: tx0 * 256, y0: ty0 * 256, W, H, data };
}

/** Bilinear elevation at lon/lat from an elevation() mosaic. */
export function sampleElevation(m, lon, lat) {
  const x = lon2x(lon, m.z) - m.x0 - 0.5, y = lat2y(lat, m.z) - m.y0 - 0.5;
  const c = Math.min(Math.max(Math.floor(x), 0), m.W - 2), r = Math.min(Math.max(Math.floor(y), 0), m.H - 2);
  const tx = Math.min(Math.max(x - c, 0), 1), ty = Math.min(Math.max(y - r, 0), 1), d = m.data, k = r * m.W + c;
  return (1 - ty) * ((1 - tx) * d[k] + tx * d[k + 1]) + ty * ((1 - tx) * d[k + m.W] + tx * d[k + m.W + 1]);
}

// ---- rasters from the MRLC web coverage service: NLCD land cover and MTBS burn severity ---------------------
async function wcs(workspace, coverage, [x0, y0, x1, y1]) {
  const p = `service=WCS&version=2.0.1&request=GetCoverage&coverageid=${coverage}&subset=X(${x0},${x1})&subset=Y(${y0},${y1})&format=image/geotiff`;
  const buf = await get(`${MRLC}/${workspace}/wcs?${p}`, {}, { as: 'buffer', timeout: 180000 });
  return readTiff8(buf, coverage);
}

/**
 * A one-band, 8-bit, uncompressed GeoTIFF (what the MRLC coverage service sends, big-endian and tiled). Parsed here
 * because geotiff.js 3.0.5 reads the tile offsets of big-endian files in the wrong byte order.
 */
export function readTiff8(buf, what = 'image') {
  const v = new DataView(buf);
  const bo = v.getUint16(0);
  if (bo !== 0x4949 && bo !== 0x4d4d) throw new Error(`MRLC: no image for ${what}`);
  const le = bo === 0x4949;
  if (v.getUint16(2, le) !== 42) throw new Error(`${what}: not a classic TIFF`);
  const ifd = v.getUint32(4, le), n = v.getUint16(ifd, le);
  const SIZE = { 1: 1, 2: 1, 3: 2, 4: 4, 12: 8, 16: 8 };
  const tags = {};
  for (let k = 0; k < n; k++) {
    const e = ifd + 2 + k * 12, tag = v.getUint16(e, le), type = v.getUint16(e + 2, le), count = v.getUint32(e + 4, le);
    const sz = SIZE[type] || 1, at = count * sz > 4 ? v.getUint32(e + 8, le) : e + 8;
    const vals = [];
    for (let c = 0; c < Math.min(count, 1e6); c++) {
      const o = at + c * sz;
      vals.push(type === 3 ? v.getUint16(o, le) : type === 4 ? v.getUint32(o, le) : type === 12 ? v.getFloat64(o, le) : type === 16 ? Number(v.getBigUint64(o, le)) : v.getUint8(o));
    }
    tags[tag] = vals;
  }
  const W = tags[256][0], H = tags[257][0];
  if ((tags[259] || [1])[0] !== 1 || (tags[258] || [8])[0] !== 8 || (tags[277] || [1])[0] !== 1) throw new Error(`${what}: unexpected TIFF layout`);
  const out = new Uint8Array(W * H);
  if (tags[322]) {
    const tw = tags[322][0], th = tags[323][0], across = Math.ceil(W / tw), offs = tags[324];
    for (let t = 0; t < offs.length; t++) {
      const x0 = (t % across) * tw, y0 = Math.floor(t / across) * th, w = Math.min(tw, W - x0), h = Math.min(th, H - y0);
      const tile = new Uint8Array(buf, offs[t], Math.min(tw * th, buf.byteLength - offs[t]));
      for (let r = 0; r < h; r++) out.set(tile.subarray(r * tw, r * tw + w), (y0 + r) * W + x0);
    }
  } else {
    const offs = tags[273], rps = (tags[278] || [H])[0];
    for (let k = 0; k < offs.length; k++) { const y0 = k * rps, h = Math.min(rps, H - y0); out.set(new Uint8Array(buf, offs[k], h * W), y0 * W); }
  }
  // georeferencing, pixel-is-area (the corner of the first pixel): a 4 x 4 model transformation (what MRLC sends)
  // or a pixel scale with a tie point
  const m = tags[34264], scale = tags[33550], tie = tags[33922];
  let T;
  if (m) T = [m[0], m[1], m[3], m[4], m[5], m[7]];
  else if (scale && tie) T = [scale[0], 0, tie[3] - tie[0] * scale[0], 0, -scale[1], tie[4] + tie[1] * scale[1]];
  else throw new Error(`${what}: no georeferencing`);
  if (T[1] !== 0 || T[3] !== 0) throw new Error(`${what}: rotated rasters are not supported`);
  return { data: out, W, H, T };
}

/** NLCD land cover in EPSG:5070 (Albers) for a box in that system. */
export const landCover = (box5070, year = NLCD_YEAR) => wcs('mrlc_download', `mrlc_download__NLCD_${year}_Land_Cover_L48`, box5070);
/** MTBS annual burn-severity mosaic (thematic classes) in EPSG:3857 for a box in that system. */
export const severityMosaic = (box3857, year) => wcs('mtbs', `mtbs__mtbs_CONUS_${year}`, box3857);

/** Nearest-pixel value of a wcs() raster at projected x, y (0 outside). */
export function sampleNearest(ras, x, y) {
  const c = Math.floor((x - ras.T[2]) / ras.T[0]), r = Math.floor((y - ras.T[5]) / ras.T[4]);
  return c < 0 || r < 0 || c >= ras.W || r >= ras.H ? 0 : ras.data[r * ras.W + c];
}

// ---- MTBS fire perimeters (USDA Forest Service EDW map service) ---------------------------------------------
export async function fires([w, s, e, n]) {
  const p = new URLSearchParams({
    geometry: `${w},${s},${e},${n}`, geometryType: 'esriGeometryEnvelope', inSR: '4326', spatialRel: 'esriSpatialRelIntersects',
    where: "fire_type <> 'Prescribed Fire'", outFields: 'fire_id,fire_name,year,acres,fire_type', returnGeometry: 'true', outSR: '4326',
    maxAllowableOffset: '0.0004', geometryPrecision: '5', f: 'geojson',
  });
  const d = await get(`${MTBS}?${p}`, {}, { timeout: 120000 });
  return d.features || [];
}

// ---- soils: SSURGO map units and K factor from USDA Soil Data Access ----------------------------------------
async function sda(query) {
  const d = await get(SDA, { method: 'POST', body: new URLSearchParams({ query, format: 'JSON' }) }, { timeout: 120000 });
  return d.Table || [];
}

/** Rings ([lon, lat] arrays) of a WKT POLYGON or MULTIPOLYGON; every innermost parenthesised list is a ring. */
export function wktRings(wkt) {
  if (!/^\s*(MULTI)?POLYGON/i.test(wkt)) return [];
  const rings = [];
  let open = -1;
  for (let i = 0; i < wkt.length; i++) {
    const ch = wkt.charCodeAt(i);
    if (ch === 40) open = i; // (
    else if (ch === 41 && open >= 0) { // )
      const pts = wkt.slice(open + 1, i).split(',').map((p) => { const [x, y] = p.trim().split(/\s+/); return [Number(x), Number(y)]; });
      if (pts.length >= 3) rings.push(pts);
      open = -1;
    }
  }
  return rings;
}

/** SSURGO map-unit polygons over a lon/lat box (tiled requests, simplified to about 30 m). */
export async function soilPolygons([w, s, e, n], progress = () => {}) {
  const STEP = 0.12, tiles = [];
  for (let x = w; x < e; x += STEP) for (let y = s; y < n; y += STEP) tiles.push([x, y, Math.min(x + STEP, e), Math.min(y + STEP, n)]);
  const seen = new Map();
  let done = 0;
  await pool(tiles, 4, async ([x0, y0, x1, y1]) => {
    const box = `POLYGON((${x0} ${y0}, ${x1} ${y0}, ${x1} ${y1}, ${x0} ${y1}, ${x0} ${y0}))`;
    const rows = await sda(`SELECT mupolygonkey, mukey, mupolygongeo.Reduce(0.0003).STAsText() FROM mupolygon WHERE mupolygongeo.STIntersects(geometry::STGeomFromText('${box}', 4326)) = 1`);
    for (const [key, mukey, wkt] of rows) if (!seen.has(key)) seen.set(key, { mukey: Number(mukey), rings: wktRings(wkt) });
    progress(++done, tiles.length);
  });
  return [...seen.values()];
}

/**
 * K factor (kffact, US units) per map unit, the pipeline's rule (02b_soils.py): each component's uppermost horizon
 * with a K value (skipping organic layers), components without one (rock, water) as 0, weighted by component percent.
 */
export async function soilK(mukeys) {
  const keys = [...mukeys], rows = [];
  await pool(Array.from({ length: Math.ceil(keys.length / 300) }, (_, k) => keys.slice(k * 300, k * 300 + 300)), 3, async (chunk) => {
    rows.push(...await sda(`SELECT c.mukey, c.cokey, c.comppct_r, ch.hzdept_r, ch.kffact FROM component c LEFT JOIN chorizon ch ON ch.cokey = c.cokey WHERE c.mukey IN (${chunk.join(',')})`));
  });
  const comps = new Map();
  for (const [mukey, cokey, pct, top, kf] of rows) {
    let c = comps.get(cokey);
    if (!c) comps.set(cokey, (c = { mukey: Number(mukey), pct: Number(pct) || 0, top: Infinity, k: 0 }));
    if (kf !== null && kf !== '' && Number(top) < c.top) { c.top = Number(top); c.k = Number(kf); }
  }
  const sum = new Map();
  for (const c of comps.values()) {
    const a = sum.get(c.mukey) || [0, 0];
    a[0] += c.pct * c.k; a[1] += c.pct;
    sum.set(c.mukey, a);
  }
  return new Map([...sum].map(([k, [kp, p]]) => [k, p > 0 ? kp / p : 0]));
}

// ---- lookups shipped with the site (pipeline/05_west_lookups.py) ---------------------------------------------
async function inflate(buf) {
  const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Response(stream).arrayBuffer();
}

/** Rainfall erosivity R (US units) per COMID from the shipped Wieczorek et al. (2018) table; null where unknown. */
export async function erosivity(base, comids) {
  const idx = await get(`${base}/west/rf/index.json`);
  const starts = idx.starts;
  const chunkOf = (c) => { let lo = 0, hi = starts.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (starts[m] <= c) lo = m; else hi = m - 1; } return lo; };
  const need = new Map();
  for (const c of comids) { const k = chunkOf(c); if (!need.has(k)) need.set(k, []); need.get(k).push(c); }
  const out = new Map();
  await pool([...need.keys()], 6, async (k) => {
    const buf = await inflate(await get(`${base}/west/rf/${k}.bin`, {}, { as: 'buffer' }));
    const n = buf.byteLength / 6, d = new Int32Array(buf, 0, n), r = new Uint16Array(buf, n * 4, n);
    const com = new Float64Array(n);
    let acc = 0;
    for (let i = 0; i < n; i++) { acc += d[i]; com[i] = acc; }
    for (const c of need.get(k)) {
      let lo = 0, hi = n - 1;
      while (lo < hi) { const m = (lo + hi) >> 1; if (com[m] < c) lo = m + 1; else hi = m; }
      out.set(c, com[lo] === c && r[lo] !== 65535 ? r[lo] / 10 : null);
    }
  });
  return out;
}

export const NLCD_YEARS = [2001, 2004, 2006, 2008, 2011, 2013, 2016, 2019, 2021];
/** The latest NLCD year before a fire (the earliest one for fires before 2002, which then shows the land after). */
export const preFireNlcd = (fireYear) => NLCD_YEARS.filter((y) => y < fireYear).pop() || NLCD_YEARS[0];

let eco = null;
/** EPA Level III ecoregion at a point in the 11 western states (code 0 outside them). */
export async function ecoregion(base, lon, lat) {
  if (!eco) {
    eco = (async () => {
      const meta = await get(`${base}/west/eco.json`);
      const bmp = await createImageBitmap(await get(`${base}/west/eco.png`, {}, { as: 'blob' }), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
      const cv = new OffscreenCanvas(bmp.width, bmp.height), g = cv.getContext('2d', { willReadFrequently: true });
      g.drawImage(bmp, 0, 0);
      return { meta, px: g.getImageData(0, 0, bmp.width, bmp.height).data };
    })();
  }
  const { meta, px } = await eco;
  const { west, north, res, width, height } = meta.grid;
  const at = (lo, la) => { const c = Math.floor((lo - west) / res), r = Math.floor((north - la) / res); return c < 0 || r < 0 || c >= width || r >= height ? 0 : px[(r * width + c) * 4]; };
  const describe = (code) => ({ code, name: meta.names[code] || null, moist: meta.moist.includes(code) });
  return { ...describe(at(lon, lat)), at, describe };
}
