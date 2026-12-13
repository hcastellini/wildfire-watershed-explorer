// Sandbox: choose a watershed, draw or load a fire, change severity, storm and years; live result cards.
import './styles.css';
import maplibregl from './map/maplibre.js';
import { TerraDraw, TerraDrawPolygonMode, TerraDrawCircleMode } from 'terra-draw';
import { TerraDrawMapLibreGLAdapter } from 'terra-draw-maplibre-gl-adapter';
import turfArea from '@turf/area';
import * as Plot from '@observablehq/plot';
import { chrome, getJSON, range, sig, pct, infoButton, levelRange, escapeHtml, concRange, beyondLevel, BEYOND_MGL, DATA } from './common.js';
import { baseStyle, setBasemap, animateDash, BASEMAPS } from './map/style.js';
import { startWorker } from './model/client.js';
import { STORMS, recurrence, TREAT_LEVELS, FISH_LEVELS, MEASURED, FISH_HOURS, YEARS_MAX, YEARS_MEASURED, DEBRIS_YEARS_DATA } from './model/core.js';
import { DEBRIS_BINS, EROSION_LEGEND, SEV_COLORS, SEV_LABELS, KF_LEGEND, NLCD_CLASSES, rgb } from './model/colors.js';

chrome('sandbox.html');

const $ = (s) => document.querySelector(s);
// settings from the URL hash (#ws=gallinas&draw=1) or query string
const params = new URLSearchParams(location.hash.slice(1) || location.search.slice(1));
const call = startWorker();
const state = {
  ws: null, meta: null, network: null, basin: null, fires: null,
  burn: null,          // { kind: 'drawn', geometry } | { kind: 'fire', id }
  severity: 'mixed', i15: 24, years: 0, seed: 7,
  ready: false, token: 0, layers: {}, terrain: false, basemap: 'topo',
  overlays: { erosion: true, burnsev: true, streams: true, nlcd: false, kf: false, mtbs: null },
  official: {}, measured: null, showOfficial: false, // USGS assessments and measured sediment for the real fires
  imageUrls: {},
};
const index = await getJSON('watersheds.json');

// ---------------------------------------------------------------- map
const map = new maplibregl.Map({ container: 'map', style: baseStyle('topo'), center: [-115, 41], zoom: 4.5, attributionControl: { compact: true }, maxPitch: 75 });
map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'bottom-right');
map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-left');
await new Promise((r) => map.on('load', r));

const draw = new TerraDraw({
  adapter: new TerraDrawMapLibreGLAdapter({ map }),
  modes: [
    new TerraDrawPolygonMode({ styles: { fillColor: '#b9410e', fillOpacity: 0.12, outlineColor: '#7a2a05', outlineWidth: 2, closingPointColor: '#ffffff', closingPointOutlineColor: '#7a2a05', closingPointWidth: 6, closingPointOutlineWidth: 2 } }),
    new TerraDrawCircleMode({ styles: { fillColor: '#b9410e', fillOpacity: 0.12, outlineColor: '#7a2a05', outlineWidth: 2 } }),
  ],
});
draw.start();
draw.on('finish', (id) => {
  const f = draw.getSnapshotFeature(id);
  draw.setMode('static');
  setDrawing(false);
  if (f && f.geometry) { state.seed++; setBurn({ kind: 'drawn', geometry: f.geometry }); }
});

function setDrawing(on) {
  $('#btn-draw').setAttribute('aria-pressed', String(on));
  $('#btn-draw').textContent = on ? 'Drawing… (Esc to cancel)' : 'Draw a fire';
}

$('#btn-draw').addEventListener('click', () => {
  if (!state.ready) return;
  if (draw.getMode() === 'polygon') { draw.setMode('static'); setDrawing(false); return; }
  draw.clear();
  draw.setMode('polygon');
  setDrawing(true);
  status('Click or tap the map to add corners. Click the first corner to finish.');
  if (window.innerWidth < 860) $('.sandbox-map').scrollIntoView({ behavior: 'smooth' });
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && draw.getMode() === 'polygon') { draw.setMode('static'); setDrawing(false); status(''); }
});

function circlePolygon([lon, lat], radiusKm, n = 72) {
  const ring = [];
  const kx = 111.32 * Math.cos((lat * Math.PI) / 180), ky = 110.57;
  for (let k = 0; k <= n; k++) {
    const a = (2 * Math.PI * k) / n;
    ring.push([lon + (radiusKm * Math.cos(a)) / kx, lat + (radiusKm * Math.sin(a)) / ky]);
  }
  return { type: 'Polygon', coordinates: [ring] };
}

$('#btn-place').addEventListener('click', () => {
  if (!state.ready) return;
  const c = map.getCenter();
  const geom = circlePolygon([c.lng, c.lat], Number($('#place-size').value));
  draw.clear();
  draw.addFeatures([{ type: 'Feature', geometry: geom, properties: { mode: 'polygon' } }]);
  state.seed++;
  setBurn({ kind: 'drawn', geometry: geom });
});

$('#real-fire').addEventListener('change', (e) => {
  const id = e.target.value;
  if (!id) return;
  draw.clear();
  setBurn({ kind: 'fire', id });
});

$('#btn-clear').addEventListener('click', async () => {
  state.token++; // drop any result still on its way
  draw.clear();
  state.burn = null; state.pending = null;
  $('#real-fire').value = '';
  await call({ type: 'clear' });
  clearResults();
});

/** Probability range in percent, never claiming certainty: values above 99% read "over 99%". */
function probRange([lo, hi]) {
  const f = (p) => (p > 0.99 ? 'over 99' : p < 0.01 ? 'under 1' : sig(p * 100, 2));
  const a = f(Math.min(lo, hi)), b = f(Math.max(lo, hi));
  return a === b ? `${a}%` : `${a} to ${b}%`;
}

// ---------------------------------------------------------------- controls
const sevButtons = [...document.querySelectorAll('#sev [data-sev]')];
sevButtons.forEach((b) => b.addEventListener('click', () => {
  state.severity = b.dataset.sev;
  sevButtons.forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  // same fire keeps the same mixed pattern, so severities can be compared fairly
  if (state.burn && state.burn.kind === 'drawn') setBurn(state.burn);
  updateSevHint();
}));

function updateSevHint() {
  const h = $('#sev-hint');
  if (state.burn && state.burn.kind === 'fire') {
    h.textContent = 'This fire uses the severity MTBS mapped from satellites. Draw your own fire to choose severity.';
    sevButtons.forEach((b) => (b.disabled = true));
  } else {
    sevButtons.forEach((b) => (b.disabled = false));
    if (state.severity === 'mixed' && state.meta) {
      const f = state.meta.mixed || { name: `the ${state.meta.fires[state.meta.fires.length - 1].name}`, share: state.meta.fires[state.meta.fires.length - 1].severity_share };
      const s = f.share;
      h.textContent = `Mixed uses the shares MTBS mapped for ${f.name}: ${pct(s.low)} low, ${pct(s.moderate)} moderate, ${pct(s.high)} high, in a made-up pattern.`;
    } else h.textContent = '';
  }
}

function fillStorms() {
  const sel = $('#storm');
  sel.innerHTML = STORMS.map((v) => `<option value="${v}"${v === state.i15 ? ' selected' : ''}>${v} mm/h${stormLabel(v)}</option>`).join('');
  updateStormHint();
}
function stormLabel(v) {
  const r = recurrence(state.meta && state.meta.pfds, v);
  if (!r) return '';
  if (r.below) return ` (more often than yearly here)`;
  if (r.above) return ` (rarer than 1,000-year)`;
  return ` (about ${r.ari < 1.5 ? 'a 1' : 'a ' + sig(r.ari, 1)}-year storm here)`;
}
function updateStormHint() {
  const pf = state.meta && state.meta.pfds;
  $('#storm-hint').textContent = pf
    ? 'How often a storm this intense happens at the middle of this watershed, from NOAA Atlas 14.'
    : state.meta && state.meta.custom
      ? 'How often a storm this intense happens is shown only for the showcase watersheds (NOAA Atlas 14).'
      : 'NOAA Atlas 14 does not cover Oregon, so no recurrence is shown. In western Oregon, bursts above about 25 mm/h are uncommon.';
}
$('#storm').addEventListener('change', (e) => { state.i15 = Number(e.target.value); compute(); });

const yearsOut = $('#years-out');
const yearsLabel = (y) => (y === 0 ? '0 (first season)' : y > YEARS_MEASURED ? `${y} (past the measured years)` : String(y));
let yearTimer = 0;
$('#years').addEventListener('input', (e) => {
  state.years = Number(e.target.value);
  yearsOut.textContent = yearsLabel(state.years);
  clearTimeout(yearTimer);
  yearTimer = setTimeout(compute, 60);
});

// ---------------------------------------------------------------- watershed loading
const wsSel = $('#ws');
wsSel.innerHTML = `<optgroup label="Showcase watersheds">${index.map((w) => `<option value="${w.id}">${escapeHtml(w.name)}, ${w.state}</option>`).join('')}</optgroup>`
  + '<optgroup label="Your own"><option value="custom">Pick a spot anywhere in the western US</option></optgroup>';
// "Mixed" severity in a picked watershed: the average MTBS shares of the showcase fires (Assumption A1)
const MIXED = (() => {
  const all = index.flatMap((w) => w.fires.map((f) => f.severity_share));
  const avg = (k) => all.reduce((s, x) => s + x[k], 0) / all.length;
  return { name: 'the showcase fires (average)', share: { low: avg('low'), moderate: avg('moderate'), high: avg('high') } };
})();

function status(msg, busy = false) { $('#status').innerHTML = busy ? `<span class="spinner" aria-hidden="true"></span> ${escapeHtml(msg)}` : escapeHtml(msg); }

async function loadWatershed(ws) {
  state.ready = false;
  state.burn = null;
  state.pending = null;
  draw.clear();
  clearResults();
  status('Loading watershed data (a few seconds; longer on older phones)…', true);
  const base = `${DATA}/${ws}`;
  const [meta, net, basin, fires] = await Promise.all([getJSON(`${ws}/meta.json`), getJSON(`${ws}/network.geojson`), getJSON(`${ws}/basin.geojson`), getJSON(`${ws}/fires.geojson`)]);
  Object.assign(state, { ws, meta, network: net, basin, fires });
  await loadOutside(ws).catch(() => { state.official = {}; });
  const props = net.features.map((f) => f.properties).sort((a, b) => a.i - b.i);
  state.byI = new Map(net.features.map((f) => [f.properties.i, f]));
  // the outlet sits on the basin's edge: leave room for its label beside the zoom buttons
  map.fitBounds([[meta.bounds[0], meta.bounds[1]], [meta.bounds[2], meta.bounds[3]]], { padding: { top: 40, bottom: 50, left: 40, right: 110 }, duration: 800 });
  $('#pick-hint').hidden = true;
  setVectorLayers();
  $('#ws-note').innerHTML = `${escapeHtml(meta.area_km2.toLocaleString())} km² above USGS gauge ${meta.outlet.site}. ${escapeHtml(meta.town.note)} Past fires: ${meta.fires.map((f) => `${escapeHtml(f.name)} (${f.year})`).join(', ')}.`;
  $('#real-fire').innerHTML = `<option value="">Choose a fire…</option>` + meta.fires.map((f) => `<option value="${f.id}">${escapeHtml(f.name)}, ${f.year} (MTBS)</option>`).join('');
  fillStorms();
  updateSevHint();
  buildLayersPanel();
  const t0 = performance.now();
  const lr = await call({ type: 'load', ws, base, meta, network: props });
  const loadS = ((performance.now() - t0) / 1000).toFixed(1);
  window.__wweLoad = { ws, seconds: Number(loadS), timing: lr.timing }; // for checking load speed in the console
  console.info(`[wwe] ${ws} loaded in ${loadS} s; [fetch ms, decode ms] per file and engine ms:`, JSON.stringify(lr.timing));
  status(`Ready. Data loaded in ${loadS} s.`);
  state.ready = true;
  // a fire chosen while the data were loading runs now
  if (state.pending) { const p = state.pending; state.pending = null; setBurn(p); }
  state.layers = {};
  refreshRasterOverlays();
  history.replaceState(null, '', `#ws=${ws}`);
  if (params.get('draw') === '1') { params.delete('draw'); $('#btn-draw').click(); }
}

function setVectorLayers() {
  const { meta, basin, network } = state;
  const set = (id, src) => (map.getSource(id) ? map.getSource(id).setData(src) : map.addSource(id, { type: 'geojson', data: src }));
  set('basin', basin);
  set('streams', network);
  if (!map.getLayer('streams')) {
    map.addLayer({ id: 'streams', type: 'line', source: 'streams', paint: { 'line-color': '#3d7bb0', 'line-width': ['interpolate', ['linear'], ['get', 'order'], 1, 0.4, 3, 0.9, 6, 2.6], 'line-opacity': 0.85 } });
    map.addLayer({ id: 'basin', type: 'line', source: 'basin', paint: { 'line-color': '#1d232a', 'line-width': 2, 'line-dasharray': [3, 2] } });
  }
  // markers
  (state.markers || []).forEach((m) => m.remove());
  state.markers = [];
  const tEl = document.createElement('div');
  tEl.className = 'town-marker';
  tEl.textContent = meta.custom ? 'Your point' : meta.town.name;
  state.markers.push(new maplibregl.Marker({ element: tEl, anchor: 'bottom' }).setLngLat(meta.town.lonlat).addTo(map));
  for (const g of meta.gauges) {
    const el = document.createElement('div');
    el.className = 'gauge-marker';
    el.style.opacity = g.active ? 1 : 0.45;
    el.title = `USGS gauge ${g.site}: ${g.name}${g.active ? '' : ` (records ${g.q_begin.slice(0, 4)} to ${g.q_end.slice(0, 4)})`}`;
    state.markers.push(new maplibregl.Marker({ element: el }).setLngLat([g.lon, g.lat]).addTo(map));
  }
}

// ---------------------------------------------------------------- burn + compute
async function setBurn(burn) {
  if (!state.ready) {
    state.pending = burn;
    status('Still loading the watershed data. Your fire will run as soon as it is ready.', true);
    return;
  }
  state.burn = burn;
  $('#btn-clear').disabled = false;
  updateSevHint();
  status('Burning…', true);
  try {
    await burnAndCompute(burn);
  } catch (err) {
    console.error(err);
    status('Something went wrong with this fire. Try drawing it again, or reload the page.');
  }
}

async function burnAndCompute(burn) {
  let s;
  if (burn.kind === 'drawn') {
    s = await call({ type: 'burnPolygon', geometry: burn.geometry, severity: state.severity, seed: state.seed }, (m) => status(m, true));
    burn.drawnKm2Total = turfArea({ type: 'Feature', geometry: burn.geometry, properties: {} }) / 1e6;
    burn.summary = s;
  } else {
    s = await call({ type: 'burnFire', id: burn.id }, (m) => status(m, true));
    burn.summary = s;
    const f = state.fires.features.find((x) => x.properties.fire_id === burn.id);
    if (f) {
      const b = bboxGeom(f.geometry);
      map.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: 40, duration: 800 });
      draw.addFeatures([{ type: 'Feature', geometry: f.geometry.type === 'MultiPolygon' ? largestPart(f.geometry) : f.geometry, properties: { mode: 'polygon' } }]);
    }
  }
  if (s.nlcdYear && state.meta.nlcd_year !== s.nlcdYear) {
    // a picked watershed switched land-cover year: redraw the whole-watershed layers that depend on it
    state.meta.nlcd_year = s.nlcdYear;
    for (const id of map.getStyle().layers.map((l) => l.id).filter((id) => id.startsWith('lyr-'))) { map.removeLayer(id); map.removeSource(id); }
    for (const [k, v] of Object.entries(state.layers)) { if (typeof v === 'string' && v.startsWith('blob:')) URL.revokeObjectURL(v); delete state.layers[k]; }
    buildLayersPanel();
    refreshRasterOverlays();
  }
  await compute();
}

function bboxGeom(g) {
  let b = [180, 90, -180, -90];
  const walk = (c) => (typeof c[0] === 'number' ? (b = [Math.min(b[0], c[0]), Math.min(b[1], c[1]), Math.max(b[2], c[0]), Math.max(b[3], c[1])]) : c.forEach(walk));
  walk(g.coordinates);
  return b;
}
function largestPart(g) {
  let best = null, ba = -1;
  for (const p of g.coordinates) { const a = turfArea({ type: 'Polygon', coordinates: p }); if (a > ba) { ba = a; best = p; } }
  return { type: 'Polygon', coordinates: best };
}

async function compute() {
  if (!state.ready || !state.burn) return;
  const token = ++state.token;
  status('Calculating…', true);
  let r;
  try {
    r = await call({ type: 'compute', years: state.years, i15: state.i15 });
  } catch (err) {
    console.error(err);
    if (token === state.token) status('Something went wrong with the calculation. Try again, or reload the page.');
    return;
  }
  if (token !== state.token || !state.burn) return; // a newer request is running, or the fire was cleared
  state.result = r;
  if (r.empty) {
    clearMapResults();
    $('#cards').innerHTML = `<p class="empty-state">No burnable land inside the watershed in this fire. Draw inside the dashed outline; water, rock, towns and crops do not burn in this model.</p>`;
    status('');
    return;
  }
  if (r.recovered) { renderRecovered(r); renderMap(r); }
  else { renderCards(r); renderMap(r); }
  status(`${state.burn && state.burn.kind === 'fire' ? 'Real fire' : 'Your fire'}: ${sig(r.areaKm2, 2)} km² burned. Results updated.`);
}

// ---------------------------------------------------------------- outside data for the real fires
// Official USGS debris-flow assessments (pipeline/official_debris.py) and USGS sediment samples
// (pipeline/network_check.py). Both are small and only used when a real past fire is chosen.
let outside = null;
async function loadOutside(ws) {
  if (!outside) outside = Promise.all([getJSON('usgs_debris.json').catch(() => ({})), getJSON('measured.json').catch(() => null)]);
  const [idx, measured] = await outside;
  state.measured = measured;
  const files = Object.entries(idx).filter(([, v]) => v.ws === ws);
  const got = await Promise.all(files.map(([id, v]) => getJSON(v.file).then((d) => [id, d]).catch(() => null)));
  state.official = Object.fromEntries(got.filter(Boolean));
}
const mgl = (v) => Number(v.toPrecision(2)).toLocaleString('en-US');

// ---------------------------------------------------------------- results: cards
function clearResults() {
  $('#cards').innerHTML = `<p class="empty-state">Draw a fire or load a real one to see results.</p>`;
  $('#btn-clear').disabled = true;
  clearMapResults();
  updateSevHint();
}

function card(key, title, body, extra = '') {
  return `<article class="card ${extra}" aria-labelledby="c-${key}"><div class="card-head"><h3 id="c-${key}">${title}</h3>${infoButton(key, title)}</div>${body}</article>`;
}

function placeName(p) {
  if (p.kind === 'outlet') return 'Just below the burn';
  if (p.kind === 'gauge') return `USGS gauge ${p.site}<br><span class="note">${escapeHtml(p.name)}${p.active ? '' : ' (no longer recording flow)'}</span>`;
  return escapeHtml(p.name);
}

function renderCards(r) {
  const m = state.meta, forest = m.forest;
  const html = [];
  // area
  const b = state.burn;
  const areaSub = b.kind === 'drawn'
    ? `Your fire covers ${sig(b.drawnKm2Total, 2)} km². ${sig(r.areaKm2, 2)} km² of it is burnable land inside the watershed.`
    : `Mapped by MTBS inside this watershed, low to high severity.`;
  html.push(card('area', 'Area burned', `<p class="big">${sig(r.areaKm2, 2)} km²</p><p class="sub">${areaSub}</p>`));
  // erosion
  const meas = MEASURED[forest];
  html.push(card('erosion', 'Hillslope erosion', `
    <p class="big">${range(r.erosionAfter, 't/ha/yr')}</p>
    <p class="sub">after the fire (average over the burn), up from ${range(r.erosionBefore, 't/ha/yr')} before. In the model, that loosens ${range(r.erodedExtra, 'extra tonnes of soil a year')}.</p>
    <p class="measured"><strong>Measured on real burned hillslopes:</strong> ${meas.text}${r.highMedian ? ` The model's typical high-severity square here: ${sig(r.highMedian, 2)} t/ha/yr. This model runs high after fires.` : ''}</p>
    <p class="why">Range driven by the ground cover left after the fire, then soil and rainfall.</p>`));
  // sediment
  const rows = r.points.map((p) => `<tr><td>${placeName(p)}</td><td class="num">${concRange(p.storm, '', p.storm, true)}</td><td class="num">${concRange(p.avg, '', p.avg, true)}</td></tr>`).join('');
  const partBeyond = r.points.some((p) => beyondLevel(p.storm) === 1 || beyondLevel(p.avg) === 1);
  const anyBeyond = r.points.some((p) => beyondLevel(p.storm) > 0);
  const sites = state.measured ? Object.values(state.measured.sites) : [];
  const muddiest = sites.length ? Math.max(...sites.map((x) => x.max)) : null;
  const beyondNote = anyBeyond
    ? `<p class="why">${partBeyond ? '* The high end is beyond what this model can estimate. ' : ''}Above ${mgl(BEYOND_MGL)} mg/L added, the model is far past anything measured in post-fire streams${muddiest ? ` (the muddiest USGS sample in these watersheds: ${mgl(muddiest)} mg/L)` : ''}. Water that muddy is closer to a mudflow.</p>`
    : '';
  const ms = b.kind === 'fire' && state.measured && state.measured.sites[state.ws] && state.measured.sites[state.ws].fire_id === b.id ? state.measured.sites[state.ws] : null;
  let measuredHtml = '';
  if (ms) {
    const g = m.gauges.find((x) => x.site === ms.site);
    const at = g && r.loaded ? r.loaded.find((x) => x[0] === g.fl) : null;
    measuredHtml = `<p class="measured"><strong>Measured after the real fire:</strong> USGS sampled ${escapeHtml(ms.name)} ${ms.n} times from ${ms.first.slice(0, 4)} to ${ms.last.slice(0, 4)}. Half the samples had more than ${mgl(ms.median)} mg/L of sediment, and the muddiest had ${mgl(ms.max)} mg/L.${at ? ` For this storm, the model adds ${concRange([at[1], at[2]], 'mg/L')} there.` : ''} The samples are total sediment from many storms one to four years after the fire, so compare sizes, not exact numbers.</p>`;
  }
  html.push(card('sediment', 'Sediment in the river', `
    <p class="big">${range(r.delivered, 't/yr')}</p>
    <p class="sub">extra sediment reaching streams in a year. One ${state.i15} mm/h storm: ${range(r.storm, 'tonnes')}.</p>
    <table class="points"><thead><tr><th scope="col">Place</th><th scope="col">Storm day, mg/L added</th><th scope="col">Year average, mg/L added</th></tr></thead><tbody>${rows}</tbody></table>
    ${beyondNote}
    ${r.townReached ? '' : `<p class="why">${m.custom ? 'Your point' : escapeHtml(m.town.name)} is not downstream of this fire.</p>`}
    ${measuredHtml}
    <p class="why">The year average spreads a year of extra sediment over every day. Rivers carry most of it on a few storm days, so typical days change much less. Sand settling in reservoirs and channels is left out.</p>`));
  // debris
  let dHtml = debrisHtml(r);
  if (!r.debris.notApplicable && r.debris.n > 0) {
    const od = b.kind === 'fire' && state.years === 0 ? state.official[b.id] : null;
    if (od) {
      const k = od.intensities.indexOf(state.i15);
      if (k >= 0) {
        const ps = od.basins.map((x) => x[3 + k]);
        const n50 = ps.filter((p) => p >= 0.5).length, pmax = Math.max(...ps);
        dHtml += `<p class="measured"><strong>Official USGS assessment of the real fire:</strong> for the same ${state.i15} mm/h burst, ${n50} of its ${ps.length} drainages of this size had a 50% or higher chance (the app: ${rangeCount(r.debris.n50)} of ${r.debris.n}). Its highest chance: ${probRange([pmax, pmax])}. USGS used its own field-checked burn-severity map.</p>
          <label class="check"><input type="checkbox" id="show-official"${state.showOfficial ? ' checked' : ''}> Show the USGS drainages on the map (rings)</label>`;
      } else {
        dHtml += `<p class="measured"><strong>Official USGS assessment of the real fire:</strong> it covers bursts of ${od.intensities[0]} to ${od.intensities[od.intensities.length - 1]} mm/h. Choose 12, 24 or 36 mm/h to compare.</p>`;
      }
    }
  }
  html.push(card('debris', 'Debris flows', dHtml, r.debris.n && !r.debris.notApplicable ? '' : 'muted'));
  // treatment
  const town = r.points.find((p) => p.kind === 'town');
  const tp = town || r.points[r.points.length - 1];
  html.push(card('treatment', `Water treatment${town ? ` at ${m.custom ? 'your point' : escapeHtml(m.town.name)}` : ''}`, `
    <p class="big">${levelRange(tp.treat, TREAT_LEVELS)}</p>
    <p class="sub">The storm adds an estimated ${concRange(tp.ntu, 'NTU', tp.storm)} of turbidity ${town ? (m.custom ? 'at your point, if a treatment plant drew water there' : 'at the town') : 'at the last point downstream'}. Plants are designed for the water they usually get; above about 15 NTU some lose their margin, and above about 100 NTU even large plants can struggle or shut their intakes.</p>
    <p class="why">Range driven by the storm sediment estimate and how sediment converts to turbidity.</p>`));
  // fish
  const out = r.points[0];
  html.push(card('fish', 'Fish stress (rough guide)', `
    <p class="big">${levelRange(out.fish, FISH_LEVELS)}</p>
    <p class="sub">just below the burn, for ${FISH_HOURS} hours of storm-muddied water (severity ${range(out.sev, 'of 14')}).${town ? ` At ${m.custom ? 'your point' : escapeHtml(m.town.name)}: ${levelRange(town.fish, FISH_LEVELS)}.` : ''}</p>
    <p class="why">Fine sediment settling into spawning gravel, often the bigger harm, is not included.</p>`));
  // recovery
  html.push(card('recovery', 'Recovery', `<p class="sub">Extra sediment reaching streams, thousand tonnes per year (band: low to high). The dot marks the year on the slider.</p><div class="chart-slot" id="rec-chart"></div>`));
  $('#cards').innerHTML = html.join('');
  drawRecovery(r);
}

/** The debris-flow card body: likelihood, or why the model does not apply. Years past 2 are flagged as an extension. */
function debrisHtml(r) {
  const d = r.debris;
  if (d.notApplicable === 'recovered') {
    return `<p class="big">Model no longer applies</p><p class="sub">By year ${state.years}, plants have covered enough of the burned ground that the debris-flow model treats it as unburned.</p>`;
  }
  if (d.n === 0) return `<p class="big">Model does not apply here</p><p class="sub">No small drainages (0.2 to 8 km²) with burned ground. The model covers only small drainages.</p>`;
  const when = state.years === 0 ? 'in the first rainy season' : `${state.years} year${state.years === 1 ? '' : 's'} after the fire`;
  return `<p class="big">${probRange(d.pMax)}</p>
    <p class="sub">highest chance of a debris flow in any of the ${d.n} small burned drainages, for a ${state.i15} mm/h burst of rain ${when}. ${rangeCount(d.n50)} of them have a 50% or higher chance.</p>
    ${state.years > 0 ? `<p class="why">${d.extended ? `<span class="tag assume">rough extension</span> The model's data cover the first ${DEBRIS_YEARS_DATA} years. ` : ''}After the first season the burn severity is scaled down as plants return, so the same storm is less likely to trigger a debris flow.</p>` : ''}
    <p class="why">Range driven by burn severity and storm intensity. Dots on the map show each drainage.</p>`;
}

/** A burn whose ground cover is back to its pre-fire value by this year: no extra sediment in the model. */
function renderRecovered(r) {
  const html = [];
  html.push(card('area', 'Area burned', `<p class="big">${sig(r.areaKm2, 2)} km²</p><p class="sub">${state.burn.kind === 'drawn' ? 'Burnable land inside the watershed in your fire.' : 'Mapped by MTBS inside this watershed, low to high severity.'}</p>`));
  html.push(card('recovery', 'Grown back', `
    <p class="big">Back to before the fire</p>
    <p class="sub">${state.years} years after the fire, the model's ground cover is back to what it was before, so erosion is back to ${range(r.erosionBefore, 't/ha/yr')} and the fire adds no extra sediment to the streams.</p>
    <p class="why">${state.years > YEARS_MEASURED ? 'This is past the years when recovery was measured on burned plots, so it extends those curves. ' : ''}Sediment already in the channels can keep moving for years after the hillslopes heal. The model leaves that out.</p>
    <div class="chart-slot" id="rec-chart"></div>`));
  html.push(card('debris', 'Debris flows', debrisHtml(r), 'muted'));
  $('#cards').innerHTML = html.join('');
  drawRecovery(r);
}

function rangeCount([a, b]) {
  return a === b ? String(a) : `${Math.min(a, b)} to ${Math.max(a, b)}`;
}

function drawRecovery(r) {
  const rows = r.recovery.map((x) => ({ years: x.years, lo: x.delivered[0] / 1000, hi: x.delivered[1] / 1000 }));
  const cur = rows[Math.min(state.years, rows.length - 1)];
  const slot = $('#rec-chart');
  const w = Math.max(260, slot.clientWidth || 340);
  slot.append(Plot.plot({
    width: w, height: 170, marginLeft: 46, marginBottom: 34,
    style: { fontSize: '12px', background: 'transparent' },
    x: { label: 'Years since fire', ticks: [0, 5, 10, 15, 20], domain: [0, YEARS_MAX] },
    y: { label: 'thousand t/yr', grid: true },
    marks: [
      // past the years with measured plot recovery: the curves are extended
      Plot.rectX([{ x1: YEARS_MEASURED, x2: YEARS_MAX }], { x1: 'x1', x2: 'x2', fill: '#1d232a', fillOpacity: 0.05 }),
      Plot.text([{ x: (YEARS_MEASURED + YEARS_MAX) / 2 }], { x: 'x', frameAnchor: 'top', dy: 6, text: () => 'extended past the measured years', fill: '#6b7682', fontSize: 11 }),
      Plot.areaY(rows, { x: 'years', y1: 'lo', y2: 'hi', fill: '#b9410e', fillOpacity: 0.22 }),
      Plot.line(rows, { x: 'years', y: 'hi', stroke: '#b9410e' }),
      Plot.line(rows, { x: 'years', y: 'lo', stroke: '#b9410e', strokeDasharray: '3,2' }),
      Plot.dot([cur], { x: 'years', y: 'hi', r: 5, fill: '#1d232a' }),
    ],
  }));
}

// ---------------------------------------------------------------- results: map
let stopDash = null;
function clearMapResults() {
  for (const id of ['usgs-debris', 'flow-dash', 'flow-base', 'debris', 'burn-ero', 'burn-sev']) if (map.getLayer(id)) map.removeLayer(id);
  for (const id of ['usgs-debris', 'flow', 'debris', 'burn-ero', 'burn-sev']) if (map.getSource(id)) map.removeSource(id);
  if (stopDash) { stopDash(); stopDash = null; }
  for (const k of ['burnEro', 'burnSev']) if (state.imageUrls[k]) { URL.revokeObjectURL(state.imageUrls[k]); delete state.imageUrls[k]; }
  updateLegend();
}

function setImage(id, key, blob, corners, opacity, before) {
  const url = URL.createObjectURL(blob);
  const old = state.imageUrls[key];
  state.imageUrls[key] = url;
  const src = map.getSource(id);
  if (src) src.updateImage({ url, coordinates: corners });
  else {
    map.addSource(id, { type: 'image', url, coordinates: corners });
    map.addLayer({ id, type: 'raster', source: id, paint: { 'raster-opacity': opacity, 'raster-resampling': 'nearest', 'raster-fade-duration': 0 } }, before && map.getLayer(before) ? before : undefined);
  }
  if (old) setTimeout(() => URL.revokeObjectURL(old), 2000);
}

function renderMap(r) {
  if (r.images) {
    setImage('burn-sev', 'burnSev', r.images.severity, r.images.corners, 0.85, 'streams');
    setImage('burn-ero', 'burnEro', r.images.erosion, r.images.corners, 0.9, 'streams');
    map.setLayoutProperty('burn-sev', 'visibility', state.overlays.burnsev && !state.overlays.erosion ? 'visible' : 'none');
    map.setLayoutProperty('burn-ero', 'visibility', state.overlays.erosion ? 'visible' : 'none');
  }
  // flow line: reaches carrying fire sediment, width by storm concentration (high end)
  const fc = { type: 'FeatureCollection', features: (r.loaded || []).filter(([i]) => state.byI.has(i)).map(([i, lo, hi]) => ({ type: 'Feature', properties: { lo, hi }, geometry: state.byI.get(i).geometry })) };
  if (map.getSource('flow')) map.getSource('flow').setData(fc);
  else {
    map.addSource('flow', { type: 'geojson', data: fc });
    const width = ['interpolate', ['linear'], ['log10', ['max', ['get', 'hi'], 1]], 0, 1, 2, 2.5, 3, 4.5, 4, 7, 5, 10];
    map.addLayer({ id: 'flow-base', type: 'line', source: 'flow', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#6b3f17', 'line-width': width, 'line-opacity': 0.85 } });
    map.addLayer({ id: 'flow-dash', type: 'line', source: 'flow', layout: { 'line-join': 'round' }, paint: { 'line-color': '#f2cc8f', 'line-width': ['*', width, 0.45], 'line-dasharray': [0, 4, 3] } });
    stopDash = animateDash(map, 'flow-dash');
  }
  // debris drainages
  const dr = r.debris && r.debris.drainages ? r.debris.drainages : [];
  const dfc = { type: 'FeatureCollection', features: dr.map((d) => ({ type: 'Feature', properties: { phi: d.pHi, plo: d.pLo }, geometry: { type: 'Point', coordinates: d.lonlat } })) };
  if (map.getSource('debris')) map.getSource('debris').setData(dfc);
  else {
    map.addSource('debris', { type: 'geojson', data: dfc });
    const stepExpr = ['step', ['get', 'phi'], DEBRIS_BINS[0].color];
    DEBRIS_BINS.slice(0, -1).forEach((b, k) => stepExpr.push(b.max, DEBRIS_BINS[k + 1].color));
    map.addLayer({ id: 'debris', type: 'circle', source: 'debris', paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 8, 3, 12, 6], 'circle-color': stepExpr, 'circle-stroke-color': '#222', 'circle-stroke-width': 0.8 } });
  }
  drawOfficial();
}

/** Rings for the official USGS debris-flow assessment of the chosen real fire, at the same rain rate. */
function drawOfficial() {
  const b = state.burn, od = b && b.kind === 'fire' ? state.official[b.id] : null;
  const k = od ? od.intensities.indexOf(state.i15) : -1;
  if (!(state.showOfficial && od && k >= 0 && state.years === 0)) {
    if (map.getLayer('usgs-debris')) map.removeLayer('usgs-debris');
    if (map.getSource('usgs-debris')) map.removeSource('usgs-debris');
    updateLegend();
    return;
  }
  const fc = { type: 'FeatureCollection', features: od.basins.map((x) => ({ type: 'Feature', properties: { p: x[3 + k] }, geometry: { type: 'Point', coordinates: [x[0], x[1]] } })) };
  if (map.getSource('usgs-debris')) map.getSource('usgs-debris').setData(fc);
  else {
    map.addSource('usgs-debris', { type: 'geojson', data: fc });
    const stepExpr = ['step', ['get', 'p'], DEBRIS_BINS[0].color];
    DEBRIS_BINS.slice(0, -1).forEach((bb, i) => stepExpr.push(bb.max, DEBRIS_BINS[i + 1].color));
    map.addLayer({ id: 'usgs-debris', type: 'circle', source: 'usgs-debris', paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 8, 6, 12, 11], 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': stepExpr, 'circle-stroke-width': 2.5 } });
  }
  updateLegend();
}

document.getElementById('cards').addEventListener('change', (e) => {
  if (e.target.id === 'show-official') { state.showOfficial = e.target.checked; drawOfficial(); }
});

function updateLegend() {
  const el = $('#map-legend');
  const parts = [];
  if (map.getLayer('flow-base')) {
    parts.push(`<h4>Sediment the storm adds (mg/L)</h4><div class="row"><svg width="120" height="16" aria-hidden="true"><path d="M2 8 H118" stroke="#6b3f17" stroke-width="2"/><path d="M2 8 H118" stroke="#6b3f17" stroke-width="9" stroke-dasharray="0 70 48 0"/></svg></div><div class="ramp-labels"><span>10</span><span>1,000</span><span>100,000</span></div><p class="note" style="margin:2px 0 6px;font-size:12px">Thicker line: muddier water. It thins downstream as clean water joins.</p>`);
  }
  if (map.getLayer('debris')) {
    parts.push(`<h4>Debris-flow chance (high end)</h4>${DEBRIS_BINS.map((b) => `<div class="row"><span class="swatch" style="background:${b.color};border-radius:50%"></span>${b.label}</div>`).join('')}`);
  }
  if (map.getLayer('usgs-debris')) {
    parts.push(`<div class="row"><span class="swatch" style="background:transparent;border:2.5px solid #555;border-radius:50%"></span>Rings: official USGS assessment, same colors</div>`);
  }
  const wasOpen = el.querySelector('details') ? el.querySelector('details').open : window.innerWidth >= 860;
  el.innerHTML = parts.length ? `<details${wasOpen ? ' open' : ''}><summary>Legend</summary>${parts.join('')}</details>` : '';
  el.hidden = parts.length === 0;
}

// ---------------------------------------------------------------- layers panel
function legendRamp(items, fmt) {
  return `<div class="ramp" style="background:linear-gradient(90deg,${items.map((i) => rgb(i.color)).join(',')})"></div><div class="ramp-labels">${items.map((i) => `<span>${fmt(i.v)}</span>`).join('')}</div>`;
}
function sevLegend(keys) {
  return keys.map((k) => `<div class="row"><span class="swatch" style="background:${rgb(SEV_COLORS[k])}"></span>${SEV_LABELS[k]}</div>`).join('');
}

function buildLayersPanel() {
  const m = state.meta;
  const nlcdPresent = [41, 42, 43, 52, 71, 81, 90, 31, 21, 22, 11];
  const p = $('#layers');
  p.innerHTML = `
    <h3>Base map</h3>
    ${BASEMAPS.map((b) => `<label><input type="radio" name="basemap" value="${b.id}"${b.id === state.basemap ? ' checked' : ''}> ${b.label}</label>`).join('')}
    <label><input type="checkbox" id="lyr-terrain"${state.terrain ? ' checked' : ''}> 3D terrain</label>
    <h3>Overlays</h3>
    <p class="note">The erosion, burn-severity, land-cover and soil layers cover the whole watershed, so one shows at a time.</p>
    <label><input type="checkbox" data-ov="erosion"${state.overlays.erosion ? ' checked' : ''}> Erosion heat layer</label>
    <div class="legend">Average soil loss, t/ha/yr (log scale): before the fire everywhere, after the fire inside your burn.${legendRamp(EROSION_LEGEND, (v) => sig(v, 1))}</div>
    <label><input type="checkbox" data-ov="burnsev"${state.overlays.burnsev ? ' checked' : ''}> Your fire's burn severity</label>
    <div class="legend">${sevLegend([2, 3, 4])}<span class="note">Shown when the erosion layer is off.</span></div>
    ${m.fires.map((f) => `<label><input type="checkbox" data-ov="mtbs:${f.id}"${state.overlays.mtbs === f.id ? ' checked' : ''}> Past burn severity: ${escapeHtml(f.name)} (MTBS)</label>`).join('')}
    <div class="legend">${sevLegend([1, 2, 3, 4])}</div>
    <label><input type="checkbox" data-ov="nlcd"${state.overlays.nlcd ? ' checked' : ''}> Land cover (NLCD ${m.nlcd_year})</label>
    <div class="legend">${nlcdPresent.map((k) => `<div class="row"><span class="swatch" style="background:${rgb(NLCD_CLASSES[k][1])}"></span>${NLCD_CLASSES[k][0]}</div>`).join('')}</div>
    <label><input type="checkbox" data-ov="kf"${state.overlays.kf ? ' checked' : ''}> Soil erodibility (K factor)</label>
    <div class="legend">US units; higher washes away more easily. SSURGO.${legendRamp(KF_LEGEND, (v) => v.toFixed(2))}</div>
    <label><input type="checkbox" data-ov="streams"${state.overlays.streams ? ' checked' : ''}> Streams and watershed boundary</label>
    <div class="legend"><div class="row"><span class="swatch" style="background:#3d7bb0"></span>NHDPlus streams</div><div class="row"><svg width="14" height="4" aria-hidden="true"><path d="M0 2H14" stroke="#1d232a" stroke-width="2" stroke-dasharray="3 2"/></svg>Watershed above ${m.custom ? 'your point' : 'the gauge'}</div><div class="row"><span class="gauge-marker" style="width:9px;height:9px;margin:0 3px"></span>USGS gauge</div></div>`;
  p.querySelectorAll('input[name="basemap"]').forEach((i) => i.addEventListener('change', () => { state.basemap = i.value; setBasemap(map, i.value); }));
  p.querySelector('#lyr-terrain').addEventListener('change', (e) => setTerrain(e.target.checked));
  p.querySelectorAll('[data-ov]').forEach((i) => i.addEventListener('change', () => toggleOverlay(i.dataset.ov, i.checked)));
}

$('#btn-layers').addEventListener('click', () => {
  const p = $('#layers');
  p.hidden = !p.hidden;
  $('#btn-layers').setAttribute('aria-expanded', String(!p.hidden));
});

function setTerrain(on) {
  state.terrain = on;
  if (on) { map.setTerrain({ source: 'terrain', exaggeration: 1.3 }); map.easeTo({ pitch: 60, duration: 800 }); }
  else { map.setTerrain(null); map.easeTo({ pitch: 0, duration: 600 }); }
}

// whole-watershed rasters cover each other, so only one shows at a time
const RASTER_OVERLAYS = (k) => k === 'erosion' || k === 'nlcd' || k === 'kf' || k.startsWith('mtbs:');

function toggleOverlay(key, on) {
  if (on && RASTER_OVERLAYS(key)) {
    document.querySelectorAll('[data-ov]').forEach((i) => {
      const k = i.dataset.ov;
      if (k !== key && RASTER_OVERLAYS(k) && i.checked) { i.checked = false; if (k.startsWith('mtbs:')) state.overlays.mtbs = null; else state.overlays[k] = false; }
    });
  }
  if (key.startsWith('mtbs:')) state.overlays.mtbs = on ? key.slice(5) : null;
  else state.overlays[key] = on;
  if (key === 'streams') for (const id of ['streams', 'basin']) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
  if (key === 'erosion' || key === 'burnsev') {
    if (map.getLayer('burn-ero')) map.setLayoutProperty('burn-ero', 'visibility', state.overlays.erosion ? 'visible' : 'none');
    if (map.getLayer('burn-sev')) map.setLayoutProperty('burn-sev', 'visibility', state.overlays.burnsev && !state.overlays.erosion ? 'visible' : 'none');
  }
  refreshRasterOverlays();
}

// whole-watershed raster overlays rendered by the worker (cached per watershed)
async function refreshRasterOverlays() {
  if (!state.ready) return;
  const want = [];
  if (state.overlays.erosion) want.push('erosion');
  if (state.overlays.nlcd) want.push('nlcd');
  if (state.overlays.kf) want.push('kf');
  if (state.overlays.mtbs) want.push(`mtbs:${state.overlays.mtbs}`);
  const all = ['erosion', 'nlcd', 'kf', ...state.meta.fires.map((f) => `mtbs:${f.id}`)];
  for (const name of all) {
    const id = `lyr-${name.replace(':', '-')}`;
    if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', want.includes(name) ? 'visible' : 'none');
  }
  for (const name of want) {
    const id = `lyr-${name.replace(':', '-')}`;
    const key = `${state.ws}:${name}`;
    if (state.layers[key]) continue;
    state.layers[key] = 'loading';
    status('Drawing layer…', true);
    const res = await call({ type: 'layer', name });
    const url = URL.createObjectURL(res.png);
    for (const n of all) { const oid = `lyr-${n.replace(':', '-')}`; if (oid === id && map.getLayer(oid)) { map.removeLayer(oid); map.removeSource(oid); } }
    map.addSource(id, { type: 'image', url, coordinates: res.corners });
    const opacity = name === 'erosion' ? 0.85 : name === 'nlcd' ? 0.75 : 0.8;
    map.addLayer({ id, type: 'raster', source: id, paint: { 'raster-opacity': opacity, 'raster-fade-duration': 0 } }, map.getLayer('burn-ero') ? 'burn-ero' : 'streams');
    state.layers[key] = url;
    map.setLayoutProperty(id, 'visibility', (() => {
      const w = [];
      if (state.overlays.erosion) w.push('erosion');
      if (state.overlays.nlcd) w.push('nlcd');
      if (state.overlays.kf) w.push('kf');
      if (state.overlays.mtbs) w.push(`mtbs:${state.overlays.mtbs}`);
      return w.includes(name) ? 'visible' : 'none';
    })());
    status(state.result && !state.result.empty ? 'Results updated.' : 'Ready.');
  }
}

// remove a watershed's cached layers when switching
const _load = loadWatershed;
async function switchWatershed(ws, at) {
  for (const id of map.getStyle().layers.map((l) => l.id).filter((id) => id.startsWith('lyr-'))) { map.removeLayer(id); map.removeSource(id); }
  for (const [k, v] of Object.entries(state.layers)) { if (typeof v === 'string' && v.startsWith('blob:')) URL.revokeObjectURL(v); delete state.layers[k]; }
  state.buildToken = (state.buildToken || 0) + 1; // a watershed still downloading is dropped
  state.picking = false;
  map.getCanvas().style.cursor = '';
  $('#pick-box').hidden = ws !== 'custom';
  $('#btn-pick-start').hidden = ws === 'custom';
  banner(null);
  if (ws === 'custom') await enterPick(at);
  else await _load(ws);
}

// ---------------------------------------------------------------- any watershed in the western US
const coarse = matchMedia('(pointer: coarse)').matches;
/** The note over the map while picking a spot (null hides it). */
function banner(text, { busy = false, locate = false } = {}) {
  $('#map-banner').hidden = !text;
  if (!text) return;
  $('#map-banner-text').innerHTML = busy ? `<span class="spinner" aria-hidden="true"></span> ${escapeHtml(text)}` : escapeHtml(text);
  $('#btn-locate').hidden = !(locate && 'geolocation' in navigator);
}
const pickPrompt = () => banner(`${coarse ? 'Tap' : 'Click'} a stream to choose your watershed.`, { locate: true });

// Moves the map only: the position stays in the browser until a spot is picked.
$('#btn-locate').addEventListener('click', () => {
  $('#btn-locate').disabled = true;
  navigator.geolocation.getCurrentPosition(
    (p) => { $('#btn-locate').disabled = false; map.flyTo({ center: [p.coords.longitude, p.coords.latitude], zoom: 11, duration: matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 1200 }); banner(`Now ${coarse ? 'tap' : 'click'} a stream near you.`, { locate: false }); },
    () => { $('#btn-locate').disabled = false; banner('Could not get your location. Move the map to your area instead.', { locate: false }); },
    { timeout: 15000, maximumAge: 600000 },
  );
});
$('#btn-pick-start').addEventListener('click', () => { wsSel.value = 'custom'; switchWatershed('custom'); });

function clearWatershedLayers() {
  const empty = { type: 'FeatureCollection', features: [] };
  for (const id of ['basin', 'streams']) if (map.getSource(id)) map.getSource(id).setData(empty);
  (state.markers || []).forEach((m) => m.remove());
  state.markers = [];
}

async function enterPick(at) {
  state.ready = false; state.burn = null; state.pending = null; state.ws = 'custom'; state.meta = null;
  draw.clear();
  clearResults();
  clearWatershedLayers();
  $('#ws-note').textContent = '';
  $('#btn-pick').hidden = true;
  $('#pick-hint').hidden = false;
  $('#real-fire').innerHTML = '<option value="">Pick a spot first</option>';
  if (at) return buildAt(at[0], at[1]);
  state.picking = true;
  map.getCanvas().style.cursor = 'crosshair';
  status('Click or tap a stream on the map to choose your watershed.');
  pickPrompt();
  map.fitBounds([[-124.8, 31.3], [-102, 49]], { padding: 20, duration: 800 });
  history.replaceState(null, '', '#ws=custom');
}

map.on('click', (e) => {
  if (state.picking && draw.getMode() !== 'polygon') buildAt(e.lngLat.lng, e.lngLat.lat);
});
$('#btn-pick').addEventListener('click', () => switchWatershed('custom'));

async function buildAt(lon, lat) {
  state.picking = false;
  map.getCanvas().style.cursor = '';
  const token = (state.buildToken = (state.buildToken || 0) + 1);
  if (state.pickMarker) state.pickMarker.remove();
  const el = document.createElement('div');
  el.className = 'pick-marker';
  state.pickMarker = new maplibregl.Marker({ element: el }).setLngLat([lon, lat]).addTo(map);
  status('Finding the nearest stream…', true);
  banner('Finding the nearest stream…', { busy: true });
  let r;
  try {
    r = await call({ type: 'buildCustom', lon, lat, base: DATA, mixed: MIXED }, (msg) => { if (token === state.buildToken) { status(msg, true); banner(msg, { busy: true }); } });
  } catch (err) {
    console.error(err);
    if (token !== state.buildToken) return;
    const msg = 'Downloading the data for that spot did not work (one of the public data services may be busy). Try again in a minute, or pick another spot.';
    status(msg); banner(msg, { locate: true });
    state.picking = true; map.getCanvas().style.cursor = 'crosshair';
    return;
  }
  if (token !== state.buildToken) return;
  state.pickMarker.remove(); state.pickMarker = null;
  if (r.placeError) {
    status(r.placeError); banner(r.placeError, { locate: true });
    state.picking = true; map.getCanvas().style.cursor = 'crosshair';
    return;
  }
  banner(null);
  const { meta } = r;
  Object.assign(state, { ws: 'custom', meta, network: r.network, basin: r.basin, fires: r.fires, official: {} });
  state.byI = new Map(r.network.features.map((f) => [f.properties.i, f]));
  // the outlet sits on the basin's edge: leave room for its label beside the zoom buttons
  map.fitBounds([[meta.bounds[0], meta.bounds[1]], [meta.bounds[2], meta.bounds[3]]], { padding: { top: 40, bottom: 50, left: 40, right: 110 }, duration: 800 });
  $('#pick-hint').hidden = true;
  setVectorLayers();
  const c = meta.checks, fires = meta.fires;
  $('#ws-note').innerHTML = `${escapeHtml(meta.area_km2.toLocaleString('en-US'))} km² drain to your point. Ecoregion: ${escapeHtml(meta.ecoregion.name || '')}, so the app uses the ${meta.forest} forest settings ${infoButton('anywhere', 'how a picked watershed is built')}. `
    + (fires.length ? `Past fires mapped by MTBS: ${fires.slice(0, 6).map((f) => `${escapeHtml(f.name)} (${f.year})`).join(', ')}${fires.length > 6 ? ` and ${fires.length - 6} more` : ''}.` : 'No large fires mapped by MTBS here since 1984.')
    + (c.soilGapShare > 0.05 ? ` The detailed soil survey covers ${pct(1 - c.soilGapShare)} of it; the rest uses the nearest surveyed soil.` : '');
  $('#real-fire').innerHTML = fires.length
    ? `<option value="">Choose a fire…</option>` + fires.map((f) => `<option value="${f.id}">${escapeHtml(f.name)}, ${f.year} (MTBS)</option>`).join('')
    : '<option value="">No large fires mapped here</option>';
  $('#btn-pick').hidden = false;
  fillStorms();
  updateSevHint();
  buildLayersPanel();
  console.info(`[wwe] custom watershed built in ${r.seconds} s`, JSON.stringify(meta.checks));
  status(`Ready. Built in ${Math.round(r.seconds)} s from public data.`);
  state.ready = true;
  if (state.pending) { const p = state.pending; state.pending = null; setBurn(p); }
  state.layers = {};
  refreshRasterOverlays();
  history.replaceState(null, '', `#ws=custom&lon=${lon.toFixed(4)}&lat=${lat.toFixed(4)}`);
}
wsSel.onchange = () => switchWatershed(wsSel.value);

window.addEventListener('resize', updateLegend);

// start
const pw = params.get('ws');
const startWs = pw === 'custom' || (pw && index.some((w) => w.id === pw)) ? pw : 'santiam';
wsSel.value = startWs;
const at = params.has('lon') && params.has('lat') ? [Number(params.get('lon')), Number(params.get('lat'))] : null;
await switchWatershed(startWs, at && at.every(Number.isFinite) ? at : undefined);
