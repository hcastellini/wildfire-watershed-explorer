// Text for the "i" buttons: equation, sources and limits in plain words. Mirrors MODEL.md.
const PR = 'peer-reviewed', AG = 'agency report', PRE = 'preliminary', AS = 'assumption';
import { sig, range } from './common.js';

// Some dialogs end with a check against outside data. Those numbers are read from files the pipeline writes
// (calibration.json, usgs_debris.json, measured.json), never typed here.
const cache = {};
const load = (p) => (cache[p] ||= fetch(new URL(`data/${p}`, document.baseURI).href).then((r) => (r.ok ? r.json() : null)).catch(() => null));
const pc = (v) => `${Math.round(v * 100)}%`;
const pcRange = ([a, b]) => (Math.round(a * 100) === Math.round(b * 100) ? pc(a) : `${Math.round(Math.min(a, b) * 100)} to ${pc(Math.max(a, b))}`);
const fx = (v) => `${sig(v)}×`;
const mgl = (v) => Number(v.toPrecision(2)).toLocaleString('en-US');

export const INFO = {
  area: {
    title: 'Area burned',
    plain: 'The area inside your fire that can burn: forest, shrubland, grassland, pasture and wetlands. Water, rock, roads, towns and crops do not change in this model. For a real past fire, the area is what satellites mapped as burned at low, moderate or high severity, inside this watershed only.',
    sources: [
      { text: 'Land cover: National Land Cover Database (NLCD), USGS/MRLC.', tag: AG },
      { text: 'Real fires: Monitoring Trends in Burn Severity (MTBS), USGS and USDA Forest Service; Eidenshink et al. 2007, Fire Ecology 3(1).', tag: PR },
      { text: '"Mixed" severity spreads low, moderate and high burn across your drawing in the proportions MTBS mapped for this watershed\'s real fire. The proportions are real; the pattern is made up.', tag: AS },
    ],
    limits: [
      'MTBS maps how much the vegetation changed, seen from space. Erosion depends more on what happened to the soil, which field teams map after fires.',
      'Real fires are patchier than a hand-drawn shape.',
    ],
  },
  erosion: {
    title: 'Hillslope erosion before and after',
    plain: 'Soil loss from a slope depends on how hard it rains (R), how easily the soil washes away (K), how long and steep the slope is (LS) and how well the ground is covered (C). Fire burns off plants, needles and litter, so the ground is bare and C goes up. The app raises C using published values for bare and partly covered ground and recomputes erosion for every 30 m square.',
    equation: 'A = R × K × LS × C\nC after fire: Wischmeier & Smith Table 10, by % ground cover left',
    terms: 'A: average soil loss (tonnes per hectare per year). R: rainfall erosivity. K: soil erodibility. LS: slope length and steepness from the elevation model. C: cover. The range comes from the low and high C values in the tables.',
    sources: [
      { text: 'Wischmeier & Smith 1978, Predicting Rainfall Erosion Losses, USDA Agriculture Handbook 537 (equation, C tables).', tag: AG },
      { text: 'Renard et al. 1997, RUSLE, USDA Agriculture Handbook 703.', tag: AG },
      { text: 'R: Wieczorek et al. 2018, USGS data release (R factor per NHDPlus catchment, PRISM 1971–2000).', tag: AG },
      { text: 'K: USDA NRCS SSURGO soil survey. Elevation: USGS 3DEP. LS method: Desmet & Govers 1996; McCool et al. 1987, as coded in InVEST SDR.', tag: PR },
      { text: 'Ground cover after fire: Benavides-Solorio & MacDonald 2005, International Journal of Wildland Fire 14.', tag: PR },
      { text: 'Burned-plot erosion used for the comparison below: Benavides-Solorio & MacDonald 2005 (pp. 465–466); Wagenbrenner et al. 2006, Hydrological Processes 20 (p. 2999); Robichaud et al. 2008, Hydrological Processes 22 (Table V, p. 167); Robichaud et al. 2013, Catena 105 (Table 5 and pp. 83–85).', tag: PR },
      { text: 'Rain and soil at each plot: Wieczorek et al. 2018 (R) and USDA NRCS Soil Data Access (K), the same sources the app uses.', tag: AG },
    ],
    limits: [
      'This model is known to run high after fires. On burned plots in Colorado it matched measured erosion poorly (Larsen & MacDonald 2007, Water Resources Research). Its numbers here are often several times what silt fences on real burned hillslopes caught, and in western Oregon one to two orders of magnitude more. Treat it as a guide to where and how much more, not how many tonnes.',
      'It leaves out gullies, debris flows and channel scour, which can be the biggest sources after a fire, and water-repellent soil.',
      'The rainfall factor for the Pacific Northwest counts long winter rains that erode less than its formula assumes.',
    ],
    uncertainty: 'Mostly the cover value after the fire (how much ground cover is left), then soil erodibility and rainfall.',
    extra: async () => {
      const c = await load('calibration.json');
      if (!c) return '';
      const regs = Object.values(c.regions);
      const rows = regs.map((r) => `<tr><td>${r.name}</td><td class="num">${fx(r.standard_median_factor)}</td><td class="num">${fx(r.calibrated_median_factor)}, but single plots off by about ${fx(r.calibrated_median_abs_factor)}</td></tr>`).join('');
      const ds = c.downstream.map((d) => `<tr><td>${d.fire}, at ${d.town}</td><td class="num">${range(d.observed, 'NTU')}</td><td class="num">${range(d.standard, 'NTU')}</td><td class="num">${range(d.calibrated, 'NTU')}</td></tr>`).join('');
      const kept = c.decision === 'standard';
      return `<h3>Standard RUSLE vs. calibrated to measurements</h3>
        <p>To see how far off standard RUSLE is, it was also calibrated to silt-fence measurements on burned hillslopes from ${regs.reduce((n, r) => n + r.n_fires, 0)} fires in Colorado, Idaho, Washington, Oregon and Montana. One number per region scales the burned-ground cover value down until erosion matches the plots on average. Each fire was left out in turn and predicted from the others.</p>
        <table class="points"><thead><tr><th scope="col">Region</th><th scope="col">Standard RUSLE on left-out plots (median)</th><th scope="col">Calibrated on left-out plots</th></tr></thead><tbody>${rows}</tbody></table>
        <p class="note">1× is a perfect match. Above 1×, the model predicts more erosion than the silt fences caught. First two years after fire.</p>
        <p>Both versions were then run for two real fires and compared with turbidity measured downstream, using pass rules written down before the run.</p>
        <table class="points"><thead><tr><th scope="col">Fire</th><th scope="col">Measured after the fire</th><th scope="col">Standard RUSLE</th><th scope="col">Calibrated</th></tr></thead><tbody>${ds}</tbody></table>
        <p>${kept
          ? 'The calibrated version matches the hillslope plots better on average, but it lands well below what was measured in the rivers. Silt fences catch sheetwash from a small patch of slope. They miss gullies, channel scour, debris flows and ash, which also feed rivers after a fire. So the app keeps standard RUSLE, whose high hillslope numbers stand in for those missing sources. Read the erosion map as where and how much more, and the river numbers as rough sizes.'
          : 'The calibrated version matched the plots and still landed in the measured range downstream, so the app uses it.'}</p>`;
    },
  },
  sediment: {
    title: 'Sediment in the river',
    plain: 'Only part of the loosened soil reaches a stream; the rest settles on gentler, rougher or vegetated ground on the way. The share that arrives is the sediment delivery ratio. In the river, the extra sediment is mixed into the water, so the change in concentration is the extra sediment divided by the river\'s flow. Below the burn, each unburned tributary that joins adds cleaner water, so the change shrinks downstream.',
    equation: 'delivered = Σ (A_after − A_before) × SDR × pixel area\nSDR = 0.8 / (1 + exp((0.5 − IC) / 2))\nstorm change (mg/L) = 11.57 × storm sediment (t) / flow (m³/s)\nyear-average change (mg/L) = 0.0317 × yearly sediment (t/yr) / flow (m³/s)',
    terms: 'IC is a connectivity index from the elevation model and ground cover (Borselli et al. 2008). Flow is the long-term mean annual flow of each river reach from NHDPlus. The storm change mixes one storm\'s sediment into one day of average flow. Storm erosion uses the storm\'s rainfall energy in place of the yearly R.',
    sources: [
      { text: 'InVEST Sediment Delivery Ratio model (Natural Capital Project; Hamel et al. 2015, Science of the Total Environment 524–525; Borselli et al. 2008, Catena 75; Vigiak et al. 2012, Geomorphology 138).', tag: PR },
      { text: 'Flow and river network: NHDPlus Version 2 (McKay et al. 2012, EPA/USGS).', tag: AG },
      { text: 'Storm energy: Wischmeier & Smith 1978 (metric form).', tag: AG },
      { text: 'Design storm of 30 minutes at the chosen intensity; storm sediment mixed into one day of mean flow.', tag: AS },
      { text: 'Diverted water (canals, irrigation ditches) takes its share of the sediment.', tag: AS },
      { text: 'Muddiest post-fire stream samples: Peterman-Phipps et al. 2026, Frontiers in Water 8, and USGS data release doi:10.5066/P13QOUKH (public domain).', tag: PR },
      { text: 'Mudflow-range sediment in a burned ephemeral stream: Malmon et al. 2007, Journal of Geophysical Research: Earth Surface 112.', tag: PR },
    ],
    limits: [
      'No sediment settles in channels or reservoirs in this model, and banks do not erode. Reservoirs trap much of the sand.',
      'Connectivity is precomputed: the low end uses the unburned landscape, the high end a fully burned one. The truth for your fire lies between.',
      'Mean annual flow is one number. A dry year dilutes much less, a wet year much more.',
      'The year-average number spreads a year of extra sediment evenly over every day. Real rivers carry most of it on a few storm days, so typical days change much less.',
      'Above 100,000 mg/L added, the app shows "beyond what this model can estimate" in place of a number. That is several times the muddiest samples measured in post-fire streams with year-round flow (Peterman-Phipps et al. 2026), and in the range where water turns to mudflow (Malmon et al. 2007).',
    ],
    uncertainty: 'Erosion (above), the share delivered to the stream, and the river flow used for dilution.',
    extra: async () => {
      const m = await load('measured.json');
      if (!m) return '';
      const rows = Object.values(m.sites).map((x) => `<tr><td>${x.name}<br><span class="note">${x.fire}, ${x.area_km2} km²</span></td><td class="num">${mgl(x.median)} (highest ${mgl(x.max)})<br><span class="note">${x.n} samples, ${x.first.slice(0, 4)} to ${x.last.slice(0, 4)}</span></td><td class="num">${range(x.model.standard_y1_i12)}</td><td class="num">${range(x.model.standard_y0_i24)}</td></tr>`).join('');
      return `<h3>Checked against measured sediment</h3>
        <p>USGS sampled suspended sediment at gauges inside three of the real fires in this app. The samples are total sediment from whatever storms happened one to four years after the fire, so they check the size of the numbers, not any one storm. Model numbers are the sediment the real fire adds on a storm day, standard chain.</p>
        <table class="points"><thead><tr><th scope="col">Gauge</th><th scope="col">Measured, mg/L: median</th><th scope="col">Model: year 1, 12 mm/h</th><th scope="col">Model: year 0, 24 mm/h</th></tr></thead><tbody>${rows}</tbody></table>
        <p>At Gallinas Creek in New Mexico, the measured values sit inside the model's range. At the two Oregon gauges, the measured values are close to the model's year-one, modest-storm numbers, and the bigger-storm numbers are well above anything sampled there. Western Oregon storms are long and steady rather than short and intense, and the rainfall factor overstates them.</p>
        <p class="note">Source: ${m.source}. Paper: Peterman-Phipps et al. 2026, Frontiers in Water 8 (doi:10.3389/frwa.2026.1944288).</p>`;
    },
  },
  debris: {
    title: 'Debris-flow likelihood',
    plain: 'Mostly in the first two years after a fire, a short burst of hard rain on steep, badly burned slopes can turn runoff into a debris flow: a fast slurry of mud, rocks and logs. USGS estimates the chance for small drainages with a statistical model built from more than 1,500 observed post-fire storms. The app runs it for each drainage of 8 km² or less that has burned ground upslope.',
    equation: 'x = −3.63 + 0.41·X1·R + 0.67·X2·R + 0.70·X3·R\nP = eˣ / (1 + eˣ)',
    terms: 'X1: share of the drainage burned at moderate or high severity on slopes of 23° or more. X2: average burn severity (dNBR ÷ 1000). X3: average soil erodibility (K). R: rain in the peak 15 minutes (mm). The range uses the low and high ends of each burn-severity class.',
    sources: [
      { text: 'Staley et al. 2016, USGS Open-File Report 2016-1106 (coefficients, Table 1), the model used in USGS emergency assessments and the USGS pfdf software.', tag: AG },
      { text: 'Staley et al. 2017, Geomorphology 278.', tag: PR },
      { text: 'Official assessments for the comparison: U.S. Geological Survey, 2025, 2020 and 2022 Post-Wildfire Debris-Flow Hazard Assessments (ScienceBase, public domain).', tag: AG },
      { text: 'dNBR ranges by severity class: Key & Benson 2006, FIREMON (USDA Forest Service RMRS-GTR-164).', tag: AG },
      { text: 'Rainfall recurrence: NOAA Atlas 14 (Colorado and New Mexico; no Atlas 14 for Oregon), one location per watershed.', tag: AS },
      { text: 'Later years: USGS researchers extended the same model to later years by feeding it burn severity remeasured from new satellite images as the burned area recovers (Graber et al. 2026, Geosphere, doi:10.1130/GES02936.1). The app has no later images, so it scales each severity class down by the share of its bare ground still bare. Past year 2 this is a rough extension.', tag: AS },
      { text: 'Storms needed after recovery: three years after a fire, a 10- to 25-year storm was needed to trigger debris flows (Hoch et al. 2021, JGR Earth Surface, doi:10.1029/2021JF006374).', tag: PR },
    ],
    limits: [
      'Built for drainages of about 0.2 to 8 km² in the first two years after a fire. Later years scale the burn severity down as plants return. Once every burned class has scaled into the unburned range, the card says the model no longer applies.',
      'Built mostly from southern California data and tested elsewhere in the West; less tested in wet Oregon forests.',
      'Gives the chance that a debris flow starts somewhere in a drainage, not how big it is or where it goes.',
      'For real fires, USGS publishes assessments within days. Use those, not this app.',
    ],
    uncertainty: 'Burn severity (dNBR) and the storm\'s intensity.',
    extra: async () => {
      const d = await load('usgs_debris.json');
      if (!d) return '';
      const fires = Object.values(d);
      const rows = fires.map((f) => {
        const c = f.comparison.find((x) => x.i15 === 24);
        return c ? `<tr><td>${f.fire}</td><td class="num">${pcRange(c.app_share50)}</td><td class="num">${pc(c.official_share50)}</td><td class="num">${pc(c.matched_within_strict)} inside, ${pc(c.matched_within)} within 10 points</td></tr>` : '';
      }).join('');
      return `<h3>Checked against official USGS assessments</h3>
        <p>USGS ran the same model for ${fires.length} of the real fires in this app, with its own field-checked burn-severity map, soil data and drainage network. For a 24 mm/h burst of rain:</p>
        <table class="points"><thead><tr><th scope="col">Fire</th><th scope="col">Drainages with a 50%+ chance: app</th><th scope="col">USGS</th><th scope="col">Same drainages: USGS chance vs. the app's range</th></tr></thead><tbody>${rows}</tbody></table>
        <p class="note">Drainages of 0.2 to 8 km² inside each watershed. Drainages were paired when their outlets were within 150 m. Pick a real fire in the sandbox to see the USGS drainages on the map. Source: U.S. Geological Survey, 2025, 2020 and 2022 Post-Wildfire Debris-Flow Hazard Assessments (public domain).</p>`;
    },
  },
  treatment: {
    title: 'Water treatment difficulty',
    plain: 'Drinking-water plants are built for the river they normally get. They add a coagulant that clumps particles so they settle and filter out, and the water that leaves the plant must be clearer than 0.3 NTU almost all the time. Muddy water needs much more coagulant and clogs settling basins and filters faster. Ash is fine and light and settles slowly. Past a point, operators shut the intake and switch to another source if they have one.',
    equation: 'turbidity (NTU) ≈ sediment (mg/L) ÷ 1.35 to 1.75\nnormal: under 15 NTU added · harder: 15 to 100 · much harder: over 100',
    terms: 'Uses the storm-pulse sediment the fire adds at the town, converted to turbidity with the range of ratios measured by USGS sensors on the North Santiam and McKenzie rivers.',
    sources: [
      { text: 'Treated-water limits: 40 CFR 141.173 and 141.551 (US EPA).', tag: AG },
      { text: 'Direct filtration is typically limited to source water under 15 NTU: Health Canada 2012, turbidity guideline technical document.', tag: AG },
      { text: 'After the High Park Fire, Poudre water needed about 10 mg/L more alum on average; post-storm samples of 276 to over 4,200 NTU could not be treated well with conventional treatment: Hohner et al. 2016, Water Research 105.', tag: PR },
      { text: 'Fort Collins closed its Poudre intake when turbidity passed 100 NTU (Hohner, presentation to the California Water Boards).', tag: PRE },
      { text: 'Las Vegas, NM: ash and debris after the Hermit\'s Peak–Calf Canyon Fire caused treatment delays and Stage IV restrictions (New Mexico Environment Department, 2025 presentation to the Legislature).', tag: AG },
      { text: 'Sediment-to-turbidity ratios: Bragg et al. 2007 (USGS SIR 2007-5187); Anderson 2007 (USGS SIR 2007-5164).', tag: AG },
    ],
    limits: [
      'Real plants differ: storage, pre-settling basins and a second water source change what "harder" means. Fort Collins could switch to Horsetooth Reservoir.',
      'Fire also raises dissolved organic carbon, which makes disinfection by-products. Not modeled.',
      'The level refers to the turbidity the fire adds during a storm, on top of what the river carries anyway.',
    ],
    uncertainty: 'The storm sediment estimate (erosion, delivery, flow) and the sediment-to-turbidity ratio.',
  },
  fish: {
    title: 'Fish stress (rough guide)',
    plain: 'Muddy water can stress fish. Short, mild exposure can make them move or stop feeding, and long or heavy exposure can harm gills, growth and eggs. Newcombe and Jensen combined 80 studies into an equation that scores the "severity of ill effect" from 0 to 14, from how muddy the water is and for how long. All four showcase rivers have trout or salmon.',
    equation: 'SEV = 1.0642 + 0.6068 ln(hours) + 0.7384 ln(sediment, mg/L)\nlow: under 4 · moderate: 4 to 8 · high: 9 and above',
    terms: 'Uses the storm-pulse sediment the fire adds, lasting 24 hours. Low means behavior changes such as avoidance; moderate means stress and reduced feeding; high means harm to growth, eggs and survival.',
    sources: [
      { text: 'Newcombe & Jensen 1996, North American Journal of Fisheries Management 16 (Table 3, model 1: juvenile and adult salmon and trout).', tag: PR },
      { text: 'A 24-hour exposure.', tag: AS },
    ],
    limits: [
      'A rough guide. The equation is fit to scattered lab and field data.',
      'It leaves out fine sediment settling into spawning gravel, which is often the bigger harm after fire, and ash toxicity and low oxygen.',
    ],
    uncertainty: 'The storm sediment estimate and how long the muddy water lasts.',
  },
  anywhere: {
    title: 'A watershed you picked',
    plain: 'When you pick a spot, the app finds the nearest stream, outlines all the land that drains to it, and downloads the same kinds of open data the showcase watersheds use. Then it runs the same steps in your browser: it fills small pits in the elevation map, traces how water flows from every 30 m square, and computes slope, erosion factors and how well each square connects to the streams. On a showcase watershed (Gallinas Creek) the browser version gives the same maps as the project\'s Python pipeline.',
    equation: 'same model as the showcase watersheds (steps 1 to 7)\nforest settings: moist in wet northwestern and northern Rocky Mountain ecoregions, dry elsewhere',
    sources: [
      { text: 'Stream, watershed and catchment outlines, mean annual flow: NHDPlus Version 2 through the USGS Network-Linked Data Index and water-data GeoServer.', tag: AG },
      { text: 'Elevation: terrain tiles on AWS Open Data (Mapzen/Tilezen), from USGS 3DEP in the US, about 30 m.', tag: AG },
      { text: 'Land cover: NLCD (MRLC), 2021 or the year before a real fire. Soils: SSURGO through USDA Soil Data Access; gaps get the nearest surveyed soil. Rainfall erosivity: Wieczorek et al. 2018 catchment values.', tag: AG },
      { text: 'Past fires: MTBS perimeters (USDA Forest Service) and burn-severity mosaics (MRLC).', tag: PR },
      { text: 'Depression filling: Priority-Flood+epsilon, Barnes et al. 2014, Computers & Geosciences 62.', tag: PR },
      { text: 'Moist or dry forest from EPA Level III ecoregions: moist in the Coast Range, Puget Lowland, Willamette Valley, Cascades, North Cascades, Klamath Mountains, Blue Mountains, Northern Rockies, Idaho Batholith and Canadian Rockies.', tag: AS },
    ],
    limits: [
      'Land cover: NLCD 2021 for fires you draw; for a real past fire, the NLCD year before it (2001 to 2021). Fires before 2002 use 2001, which shows the land after them.',
      'No downstream town: results stop at your point. Storm recurrence (NOAA Atlas 14) and the USGS comparisons are shown only for the showcase watersheds.',
      '"Mixed" severity uses the average shares of the showcase fires.',
    ],
    uncertainty: 'The same as the showcase watersheds, plus coarser elevation and soil data in places.',
  },
  recovery: {
    title: 'Recovery over the years',
    plain: 'Plants and fallen needles return, bare ground shrinks, and erosion drops back toward what it was before the fire. In the measurements the app uses, wetter forests regrow ground cover faster than dry ones. The slider moves the bare-ground share along curves measured on burned plots.',
    equation: 'dry forest, bare soil (%): high 65.9 − 23.6 ln t · moderate 41.2 − 12.5 ln t · low 26.5 − 11.4 ln t\nmoist forest, high: 58 − 29 ln t (moderate and low scaled)\nt = years since fire ("0" means the first season, t = 0.25)\nforest C after fire = C before + (Table 10 C at that cover − Table 10 C at full cover)',
    sources: [
      { text: 'Dry conifer forest: Benavides-Solorio & MacDonald 2005, Colorado Front Range plots.', tag: PR },
      { text: 'Moist conifer forest: fit by this project to ground-cover recovery on untreated plots at fires in Idaho and Washington (Robichaud et al. 2013, Catena 105).', tag: AS },
      { text: 'Return to the pre-fire value: Table 10 has no forest floor, so even at full ground cover it gives a C above undisturbed forest. The app adds only the part above full cover to the forest\'s own C, so erosion returns to its pre-fire value once the ground is covered.', tag: AS },
      { text: 'Years past about 7 extend the curves: the longest plot records (Hayman Fire, Colorado) ran about 7 years (Robichaud et al. 2013).', tag: AS },
    ],
    limits: [
      'Two curves stand in for many vegetation types; grass and shrub patches in a forest fire use the forest curve.',
      'The dry-forest moderate curve is the weakest fit (R² 0.33) and falls slowly, so moderate patches there take longer than high ones to grow back fully. Treat the late years as rough.',
      'Repeat fires, drought and salvage logging slow recovery. Sediment already in channels keeps moving for years after the hillslopes heal; that is not modeled.',
    ],
    uncertainty: 'How fast ground cover returns, which varies with weather and soils.',
  },
};
