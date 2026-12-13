// Opening story: the High Park Fire (2012) and the Cache la Poudre River, Colorado.
// Model numbers come from data/story.json (pipeline/export_fixtures.py, the same model as the sandbox).
import './styles.css';
import maplibregl from './map/maplibre.js';
import scrollama from 'scrollama';
import * as Plot from '@observablehq/plot';
import { chrome, getJSON, range, sig, pct, infoButton, levelRange, concRange, DATA } from './common.js';
import { baseStyle, animateDash } from './map/style.js';
import { DEBRIS_BINS } from './model/colors.js';
import { TREAT_LEVELS, FISH_LEVELS, recurrence, YEARS_MEASURED } from './model/core.js';

chrome('index.html');

const [story, meta, basin, network, fires] = await Promise.all([
  getJSON('story.json'), getJSON('poudre/meta.json'), getJSON('poudre/basin.geojson'),
  getJSON('poudre/network.geojson'), getJSON('poudre/fires.geojson'),
]);
const fire = story.fire;
const perim = { type: 'FeatureCollection', features: fires.features.filter((f) => f.properties.fire_id === fire.id) };
const byI = new Map(network.features.map((f) => [f.properties.i, f]));
const pt = (kind) => story.points.find((p) => p.name.startsWith(kind));
const out = pt('burn'), town = pt('town');
const recoveredYear = (story.recovery.find((r) => r.delivered[1] <= 0) || {}).years; // high end back to zero extra sediment
const lvl = (a, names) => levelRange(a.map((x) => names.indexOf(x)), names);
const km2 = (acres) => acres * 0.00404686;
const rec = recurrence(meta.pfds, story.i15);
const recText = rec && rec.below ? `more common than a ${rec.below}-year storm at this spot, NOAA Atlas 14` : rec && rec.ari ? `about a ${sig(rec.ari, 1)}-year storm here` : '';

// ---- step text ----
const card = (id, html) => (document.getElementById(id).innerHTML = html);
const sh = fire.severity_share;
card('s-fire', `
  <p class="kicker">June 2012 · Colorado</p>
  <h2>A fire above a city's river</h2>
  <p>The High Park Fire burned about ${sig(km2(fire.acres_total), 2)} km² of forest west of Fort Collins (MTBS perimeter). About ${sig(fire.burned_km2_in_domain, 2)} km² of it drains into the Cache la Poudre River above the mouth of its canyon, where Fort Collins takes part of its drinking water.</p>
  <p>Satellites mapped ${pct(sh.high)} of that area as burned at high severity, ${pct(sh.moderate)} moderate and ${pct(sh.low)} low.</p>
  <p class="source">Burn severity: MTBS. Darker colors on the map mean more severe burning.</p>`);
card('s-storm', `
  <p class="kicker">The first storms</p>
  <h2>Bare slopes, hard rain</h2>
  <p>Fire burns off the needles, litter and plants that hold soil in place. On bare, steep slopes, a short burst of hard rain can send mud, rocks and logs racing downhill as a debris flow.</p>
  <p>For a storm with ${story.i15} mm/h of rain in its peak 15 minutes${recText ? ` (${recText})` : ''}, the USGS debris-flow model gives ${range(story.debris.n_over_50, '', 2).replace('about ', '')} of the ${story.debris.n} small burned drainages a 50% or higher chance of a debris flow.</p>
  <p class="source">Dots: drainages of 8 km² or less, colored by likelihood (high end of the range). Staley et al. 2017. ${infoButton('debris', 'debris-flow likelihood')}</p>`);
card('s-downstream', `
  <p class="kicker">Downstream</p>
  <h2>Mud in the river, thinned by clean water</h2>
  <p>The model estimates that this one storm washes ${range(story.storm, 'tonnes')} of extra soil into the streams. In the small burned creeks the water can turn thick with mud. Each unburned tributary that joins adds clean water, so the line on the map thins as the river grows.</p>
  <p>Just below the burn, the storm adds an estimated ${concRange(out.dC_storm, 'mg/L')} of sediment to a day of the river's average flow.</p>
  <p class="source">Line width: sediment the storm adds (high end). Erosion: RUSLE; delivery: InVEST SDR; dilution: NHDPlus mean flow. ${infoButton('sediment', 'sediment in the river')}</p>`);
card('s-plant', `
  <p class="kicker">Fort Collins</p>
  <h2>The water plant</h2>
  <p>Treatment plants clump and filter out particles, and the water they send to taps must be almost perfectly clear. Muddy, ashy water takes far more chemicals and clogs filters.</p>
  <p>After the High Park Fire, river water at Fort Collins needed more alum on average, and samples taken after storms, from 276 to over 4,200 NTU, could not be treated well with conventional treatment (Hohner et al. 2016). A presentation by one of the study's authors reports that Fort Collins closed its river intake when turbidity passed 100 NTU. The city could switch to water stored in Horsetooth Reservoir <span class="tag prelim">preliminary</span>.</p>
  <p>For the storm above, the model's added turbidity at Fort Collins is ${concRange(town.ntu, 'NTU', town.dC_storm)}: ${lvl(town.treat, TREAT_LEVELS)} to treat.</p>
  <p class="source">${infoButton('treatment', 'water treatment difficulty')} How the levels are set, with sources.</p>`);
card('s-fish', `
  <p class="kicker">The river ecosystem</p>
  <h2>Trout in muddy water</h2>
  <p>A day of water this muddy can stress fish: they may stop feeding and leave cover, and longer or heavier exposure can harm gills, growth and eggs.</p>
  <p>On the Newcombe and Jensen scale (0 to 14), a day at the sediment level estimated below the burn scores ${range(out.sev, '', 2)}: ${lvl(out.fish, FISH_LEVELS)} stress. It is a rough guide, and it leaves out fine sediment settling into spawning gravel, often the bigger harm.</p>
  <p class="source">${infoButton('fish', 'fish stress')} Newcombe & Jensen 1996.</p>`);
card('s-recovery', `
  <p class="kicker">The years after</p>
  <h2>Recovery</h2>
  <p>Grass, shrubs and fallen needles cover the ground again, and erosion falls. In the model, the extra sediment reaching the streams three years after the fire is about ${Math.round((100 * story.recovery[3].delivered[1]) / story.recovery[0].delivered[1])}% of the first year's.${recoveredYear ? ` By year ${recoveredYear} the ground cover is back to what it was before the fire.` : ''}</p>
  <p>Burned plots were measured for up to about ${YEARS_MEASURED} years, so the later part of the curve extends those measurements.</p>
  <div class="figure-slot" id="rec-chart" aria-label="Chart of extra sediment reaching streams by years since fire"></div>
  <p class="source">Ground-cover recovery: Benavides-Solorio & MacDonald 2005. ${infoButton('recovery', 'recovery')}</p>`);


// recovery chart
{
  const rows = story.recovery.map((r) => ({ years: r.years, lo: r.delivered[0] / 1000, hi: r.delivered[1] / 1000 }));
  const last = rows[rows.length - 1].years;
  const el = Plot.plot({
    width: 360, height: 170, marginLeft: 44, marginBottom: 34,
    style: { fontSize: '12px', background: 'transparent' },
    x: { label: 'Years since fire', ticks: [0, 5, 10, 15, 20], domain: [0, last] },
    y: { label: 'Extra sediment (thousand t/yr)', grid: true },
    marks: [
      Plot.rectX([{ x1: YEARS_MEASURED, x2: last }], { x1: 'x1', x2: 'x2', fill: '#1d232a', fillOpacity: 0.05 }),
      Plot.text([{ x: (YEARS_MEASURED + last) / 2 }], { x: 'x', frameAnchor: 'top', dy: 6, text: () => 'extended', fill: '#6b7682', fontSize: 11 }),
      Plot.areaY(rows, { x: 'years', y1: 'lo', y2: 'hi', fill: '#b9410e', fillOpacity: 0.25 }),
      Plot.line(rows, { x: 'years', y: 'hi', stroke: '#b9410e' }),
      Plot.line(rows, { x: 'years', y: 'lo', stroke: '#b9410e', strokeDasharray: '3,2' }),
    ],
  });
  document.getElementById('rec-chart').append(el);
}

// ---- map ----
const map = new maplibregl.Map({
  container: 'story-map', style: baseStyle('relief'), bounds: meta.bounds, fitBoundsOptions: { padding: 40 },
  interactive: false, attributionControl: { compact: true },
});
if (import.meta.env.DEV) window.__map = map; // browser checks in scripts/e2e read the camera
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const isNarrow = () => window.innerWidth < 720;
const pad = () => (isNarrow() ? { top: 40, bottom: window.innerHeight * 0.45, left: 20, right: 20 } : { top: 60, bottom: 60, left: Math.min(520, window.innerWidth * 0.45), right: 60 });

function bboxOf(fc) {
  let b = [180, 90, -180, -90];
  const walk = (c) => (typeof c[0] === 'number' ? (b = [Math.min(b[0], c[0]), Math.min(b[1], c[1]), Math.max(b[2], c[0]), Math.max(b[3], c[1])]) : c.forEach(walk));
  fc.features.forEach((f) => walk(f.geometry.coordinates));
  return b;
}

map.on('load', () => {
  map.addSource('basin', { type: 'geojson', data: basin });
  map.addLayer({ id: 'basin', type: 'line', source: 'basin', paint: { 'line-color': '#1d232a', 'line-width': 1.5, 'line-dasharray': [3, 2] } });
  map.addSource('streams', { type: 'geojson', data: network });
  map.addLayer({ id: 'streams', type: 'line', source: 'streams', filter: ['>=', ['get', 'order'], 3], paint: { 'line-color': '#5b8db8', 'line-width': ['interpolate', ['linear'], ['get', 'order'], 3, 0.6, 7, 2.5] } });
  map.addSource('sev', { type: 'image', url: `${DATA}/${story.severity_image.url}`, coordinates: story.severity_image.corners });
  map.addLayer({ id: 'sev', type: 'raster', source: 'sev', paint: { 'raster-opacity': 0, 'raster-opacity-transition': { duration: 600 } } });
  map.addSource('perim', { type: 'geojson', data: perim });
  map.addLayer({ id: 'perim', type: 'line', source: 'perim', paint: { 'line-color': '#7a2a05', 'line-width': 1.5, 'line-opacity': 0 } });
  // debris-flow drainages
  const dfc = { type: 'FeatureCollection', features: story.debris.drainages.map(([lon, lat, plo, phi]) => ({ type: 'Feature', properties: { plo, phi }, geometry: { type: 'Point', coordinates: [lon, lat] } })) };
  map.addSource('debris', { type: 'geojson', data: dfc });
  const stepExpr = ['step', ['get', 'phi'], DEBRIS_BINS[0].color];
  DEBRIS_BINS.slice(0, -1).forEach((b, k) => stepExpr.push(b.max, DEBRIS_BINS[k + 1].color));
  map.addLayer({ id: 'debris', type: 'circle', source: 'debris', paint: { 'circle-radius': 5, 'circle-color': stepExpr, 'circle-stroke-color': '#222', 'circle-stroke-width': 0.8, 'circle-opacity': 0, 'circle-stroke-opacity': 0 } });
  // flow line: reaches carrying fire sediment, width by the storm concentration they carry
  const lfc = { type: 'FeatureCollection', features: story.loaded.filter(([i]) => byI.has(i)).map(([i, lo, hi]) => ({ type: 'Feature', properties: { lo, hi }, geometry: byI.get(i).geometry })) };
  map.addSource('flow', { type: 'geojson', data: lfc });
  const width = ['interpolate', ['linear'], ['log10', ['max', ['get', 'hi'], 1]], 0, 1, 2, 2.5, 3, 4.5, 4, 7, 5, 10];
  map.addLayer({ id: 'flow-base', type: 'line', source: 'flow', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#7a4a1e', 'line-width': width, 'line-opacity': 0 } });
  map.addLayer({ id: 'flow-dash', type: 'line', source: 'flow', layout: { 'line-cap': 'butt', 'line-join': 'round' }, paint: { 'line-color': '#e9c46a', 'line-width': ['*', width, 0.45], 'line-opacity': 0, 'line-dasharray': [0, 4, 3] } });
  animateDash(map, 'flow-dash');
  // Fort Collins marker
  const el = document.createElement('div');
  el.className = 'town-marker';
  el.textContent = meta.town.name;
  new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat(meta.town.lonlat).addTo(map);
  setupScroll();
});

const fireBox = bboxOf(perim);
const routeBox = () => {
  const b = bboxOf({ features: story.loaded.filter(([i]) => byI.has(i)).map(([i]) => byI.get(i)) });
  return [Math.min(b[0], meta.town.lonlat[0]), Math.min(b[1], meta.town.lonlat[1]), Math.max(b[2], meta.town.lonlat[0]), Math.max(b[3], meta.town.lonlat[1])];
};

function show(state) {
  const o = (id, prop, v) => map.getLayer(id) && map.setPaintProperty(id, prop, v);
  o('sev', 'raster-opacity', state.sev ?? 0);
  o('perim', 'line-opacity', state.sev ? 0.9 : 0);
  o('debris', 'circle-opacity', state.debris ? 0.95 : 0);
  o('debris', 'circle-stroke-opacity', state.debris ? 1 : 0);
  o('flow-base', 'line-opacity', state.flow ? 0.9 : 0);
  o('flow-dash', 'line-opacity', state.flow ? 0.9 : 0);
}

const STEPS = {
  fire: () => { show({ sev: 0.9 }); fit(fireBox); },
  storm: () => { show({ sev: 0.55, debris: true }); fit(fireBox); },
  downstream: () => { show({ sev: 0.35, flow: true }); fit(routeBox()); },
  plant: () => { show({ sev: 0.2, flow: true }); map.flyTo({ center: meta.town.lonlat, zoom: 10.5, duration: reduceMotion ? 0 : 2000 }); },
  fish: () => { show({ sev: 0.3, flow: true }); fit(fireBox); },
  recovery: () => { show({ sev: 0.12 }); fit(fireBox); },
};
// The card side of the screen is kept clear with the map's own padding, set once and on resize. Passing padding to
// flyTo would store it on the map, and fitBounds adds its padding to the stored one, so steps revisited after the
// Fort Collins step were framed differently (on phones the doubled padding left no room and the map did not move).
function fit(b) { map.fitBounds([[b[0], b[1]], [b[2], b[3]]], { duration: reduceMotion ? 0 : 1800 }); }

function setupScroll() {
  const sc = scrollama();
  let current = 'fire';
  sc.setup({ step: '.step', offset: 0.6 }).onStepEnter(({ element }) => { current = element.dataset.step; STEPS[current](); });
  window.addEventListener('resize', () => { sc.resize(); map.setPadding(pad()); STEPS[current](); });
  map.setPadding(pad());
  STEPS.fire();
}

