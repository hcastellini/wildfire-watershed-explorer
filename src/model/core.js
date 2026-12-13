// Model constants and small pure functions (MODEL.md steps 2-7).
// Mirrors pipeline/reference_model.py; tests/engine.test.js checks the two agree.

export const CELL = 30;
export const PIX_HA = (CELL * CELL) / 1e4; // 0.09 ha
export const BURNABLE = new Uint8Array(256);
for (const k of [41, 42, 43, 51, 52, 71, 72, 81, 90, 95]) BURNABLE[k] = 1;

// Step 2: baseline C by NLCD class (low, high). Wischmeier & Smith 1978 Tables 10-11; A2 for wetlands, developed, crops.
const C_TABLE = {
  11: [0, 0], 12: [0, 0], 21: [0.003, 0.013], 22: [0, 0.003], 23: [0, 0.003], 24: [0, 0.003],
  31: [0.1, 0.45], 51: [0.012, 0.041], 52: [0.012, 0.041], 71: [0.003, 0.013], 72: [0.003, 0.013],
  81: [0.003, 0.013], 82: [0.1, 0.3], 90: [0.003, 0.013], 95: [0.003, 0.013],
};
export const FOREST_C = { moist: [0.0001, 0.001], dry: [0.002, 0.009] };
export const C_BURNT_HIGH = 0.375;

export function cBaseTables(forest) {
  const lo = new Float64Array(256), hi = new Float64Array(256);
  for (const [k, [a, b]] of Object.entries(C_TABLE)) { lo[k] = a; hi[k] = b; }
  for (const k of [41, 42, 43]) { lo[k] = FOREST_C[forest][0]; hi[k] = FOREST_C[forest][1]; }
  return { lo, hi };
}

// W&S 1978 Table 10, "no appreciable canopy": G column (low end) and W column (high end)
const COVER_PTS = [0, 20, 40, 60, 80, 95];
const C_G = [0.45, 0.20, 0.10, 0.042, 0.013, 0.003];
const C_W = [0.45, 0.24, 0.15, 0.091, 0.043, 0.011];

function interpLog(x, xs, ys) {
  if (x <= xs[0]) return ys[0];
  if (x >= xs[xs.length - 1]) return ys[ys.length - 1];
  let k = 1;
  while (xs[k] < x) k++;
  const f = (x - xs[k - 1]) / (xs[k] - xs[k - 1]);
  return Math.exp(Math.log(ys[k - 1]) + f * (Math.log(ys[k]) - Math.log(ys[k - 1])));
}

export function cFromCover(cover) {
  const c = Math.min(Math.max(cover, 0), 95);
  return [interpLog(c, COVER_PTS, C_G), interpLog(c, COVER_PTS, C_W)];
}

// Step 7: bare soil (%) by severity (1 low, 2 moderate, 3 high) and years since fire.
// Dry: Benavides-Solorio & MacDonald 2005. Moist high: fit to Robichaud et al. 2013 (Assumption A6).
const DRY = { 1: [26.5, 11.4, 30], 2: [41.2, 12.5, 60], 3: [65.9, 23.6, 95] };
const clamp = (x, a, b) => Math.min(Math.max(x, a), b);

export function bareSoil(sev, years, forest) {
  const t = Math.max(years, 0.25);
  const [a, b, mx] = DRY[sev];
  const dry = clamp(a - b * Math.log(t), 0, mx);
  if (forest === 'dry') return dry;
  const dryHigh = clamp(65.9 - 23.6 * Math.log(t), 0, 95);
  const moistHigh = clamp(58 - 29 * Math.log(t), 0, 95);
  if (sev === 3) return moistHigh;
  const ratio = dryHigh > 0 ? moistHigh / dryHigh : 0;
  return clamp(dry * ratio, 0, mx);
}

/** Table 10 C at the ground cover left this many years after fire (low, high). */
export function postFireC(sev, years, forest) {
  return cFromCover(100 - bareSoil(sev, years, forest));
}

// Table 10 has no forest floor: at full ground cover it still gives 0.003 to 0.011, above undisturbed forest
// (Table 11). So for land whose pre-fire C is below that, the fire adds only Table 10's excess over full cover,
// and C returns exactly to its pre-fire value once the ground is covered again (MODEL.md step 7, Assumption A8).
// Other land keeps the larger of the two, as before. Changes year-0 results by about 1% and year-1 by under 3%.
export const C_FULL_COVER = cFromCover(95);
export function cAfterFire(cCover, cBase, cFull) {
  return cBase < cFull ? cBase + Math.max(cCover - cFull, 0) : Math.max(cCover, cBase);
}

// Years since fire. The ground-cover curves come from plots measured for up to about 7 years (Hayman Fire,
// Robichaud et al. 2013); later years extend the curves. The debris-flow model's data cover the first 2 years.
export const YEARS_MAX = 20;
export const YEARS_MEASURED = 7;
export const DEBRIS_YEARS_DATA = 2;

// Step 3: InVEST SDR defaults
export const sdrOf = (ic) => 0.8 / (1 + Math.exp((0.5 - ic) / 2));
export const IC_SCALE = 1 / 16, IC_OFFSET = -14;

// Storm energy, W&S 1978 metric form; design storm = 30 min at the peak 15-min intensity (A3)
export function stormEI(i15) {
  const e = i15 > 76 ? 0.283 : 0.119 + 0.0873 * Math.log10(i15);
  const p = 0.5 * i15;
  return e * p * i15; // MJ mm ha-1 h-1
}

// Step 4: Staley et al. 2016/2017 M1 model, 15-minute coefficients
export const M1 = { b: -3.63, c1: 0.41, c2: 0.67, c3: 0.70 };
export const DNBR = { 1: [100, 269], 2: [270, 659], 3: [660, 1000] }; // Key & Benson 2006 class ranges
export const DNBR_UNBURNED_LOW = [0, 99];
export const DEBRIS_MIN_KM2 = 0.2, DEBRIS_MAX_KM2 = 8;

// Debris flows after the first season (MODEL.md step 4, "Later years"; Assumption A9). Graber et al. 2026 extend M1
// to later years with burn severity remeasured from new satellite images. The app has no later images, so it
// scales each pixel's dNBR by the share of its first-season bare ground still bare. A moderate or high pixel counts
// toward X1 by the share of its class's scaled dNBR range still at 270 or more (all of it in the first season), so
// X1 falls smoothly. When every scaled class midpoint is below 100 (the unburned range), the model no longer applies.
export const DNBR_MID = [50, 185, 465, 830]; // class midpoints: unburned-low (MTBS), low, moderate, high
export const DNBR_MOD_MIN = 270, DNBR_BURNED_MIN = 100;
/** dNBR scale for severity class k (0 MTBS unburned-low, 1 low, 2 moderate, 3 high) at this many years. */
/** Share of a class's dNBR range [lo, hi], scaled by s, that is still moderate or high (270 or more). */
export function x1Share([lo, hi], s) {
  return s > 0 ? Math.min(Math.max((hi * s - DNBR_MOD_MIN) / ((hi - lo) * s), 0), 1) : 0;
}
export function dnbrScale(k, years, forest) {
  const s = Math.max(k, 1);
  const b0 = bareSoil(s, 0, forest);
  return b0 > 0 ? bareSoil(s, years, forest) / b0 : 0;
}

export function staley(x1, x2, x3, i15) {
  const r = i15 * 0.25;
  const x = M1.b + M1.c1 * x1 * r + M1.c2 * x2 * r + M1.c3 * x3 * r;
  return 1 / (1 + Math.exp(-x));
}

// Steps 5-6
export const SSC_PER_NTU = [1.75, 1.35]; // turbidity = SSC / ratio; the low turbidity uses 1.75
export const TREAT_LEVELS = ['normal', 'harder', 'much harder'];
export const treatmentLevel = (ntu) => (ntu < 15 ? 0 : ntu <= 100 ? 1 : 2);
export const FISH_LEVELS = ['low', 'moderate', 'high'];
export const FISH_HOURS = 24;
export function fishSev(ssc, hours = FISH_HOURS) {
  if (!(ssc > 0)) return 0;
  return 1.0642 + 0.6068 * Math.log(hours) + 0.7384 * Math.log(ssc);
}
export const fishLevel = (sev) => (sev < 4 ? 0 : sev < 9 ? 1 : 2);

// Unit conversions for step 3b
export const AVG_FACTOR = 0.0317;   // mg/L per (t/yr) / (m3/s)
export const STORM_FACTOR = 11.57;  // mg/L per t / (m3/s), mixed into one day of mean flow (A4)

// Storm choices (peak 15-minute intensity, mm/h)
export const STORMS = [12, 24, 36, 48, 72];

// Recurrence interval for an intensity from a PFDS table (log-log interpolation); null where Atlas 14 is missing
export function recurrence(pfds, i15) {
  if (!pfds) return null;
  const a = pfds.aris, v = pfds.i15;
  if (i15 < v[0]) return { below: a[0] };
  if (i15 > v[v.length - 1]) return { above: a[a.length - 1] };
  let k = 1;
  while (v[k] < i15) k++;
  const f = (Math.log(i15) - Math.log(v[k - 1])) / (Math.log(v[k]) - Math.log(v[k - 1]));
  return { ari: Math.exp(Math.log(a[k - 1]) + f * (Math.log(a[k]) - Math.log(a[k - 1]))) };
}

// Published measured ranges shown beside the RUSLE estimate (MODEL.md, sanity table)
export const MEASURED = {
  dry: {
    text: 'Silt-fence plots in Colorado Front Range burns: about 2 to 10 t/ha/yr after high severity, around 0.2 after moderate and 0.05 after low (Benavides-Solorio & MacDonald 2005).',
    high: [2, 10],
  },
  moist: {
    text: 'Untreated high-severity plots at four western fires (Colorado, Idaho, Washington): 0.3 to 7.5 t/ha in the first year, falling to 0.03 to 0.6 in the second (Robichaud et al. 2013). No comparable plots were found for western Oregon.',
    high: [0.3, 7.5],
  },
};

// Above this added sediment concentration the app shows "beyond what this model can estimate" instead of a number.
// Several times the muddiest post-fire samples in perennial streams (Peterman-Phipps et al. 2026; 21,700 mg/L at
// Gallinas Creek, 2023) and in the mudflow range (Malmon et al. 2007). MODEL.md, "Where the model stops".
export const BEYOND_MGL = 100000;
export const BEYOND_TEXT = 'beyond what this model can estimate';
/** 0: within range, 1: only the high end is beyond, 2: the whole range is beyond (judged on sediment, mg/L) */
export const beyondLevel = (ssc) => (Math.min(ssc[0], ssc[1]) >= BEYOND_MGL ? 2 : Math.max(ssc[0], ssc[1]) >= BEYOND_MGL ? 1 : 0);
