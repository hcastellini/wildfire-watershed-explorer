// Colour scales. Sequential scales run light-to-dark or along viridis, which stay readable with colour-vision deficiency.

// viridis, 9 stops
const VIRIDIS = [
  [68, 1, 84], [72, 40, 120], [62, 74, 137], [49, 104, 142], [38, 130, 142],
  [31, 158, 137], [53, 183, 121], [109, 205, 89], [180, 222, 44], [253, 231, 37],
];
export const EROSION_DOMAIN = [-2, 2.7]; // log10 t/ha/yr: 0.01 to 500

export function viridis(t) {
  const x = Math.min(Math.max(t, 0), 1) * (VIRIDIS.length - 1);
  const k = Math.min(Math.floor(x), VIRIDIS.length - 2), f = x - k;
  const a = VIRIDIS[k], b = VIRIDIS[k + 1];
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
}

export function colorErosion(v) {
  const t = (Math.log10(Math.max(v, 1e-4)) - EROSION_DOMAIN[0]) / (EROSION_DOMAIN[1] - EROSION_DOMAIN[0]);
  return viridis(t);
}

export const EROSION_LEGEND = [0.01, 0.1, 1, 10, 100].map((v) => ({ v, color: colorErosion(v) }));

// burn severity: MTBS class 1 unburned to low, 2 low, 3 moderate, 4 high (ColorBrewer YlOrBr)
export const SEV_COLORS = { 1: [255, 247, 188], 2: [254, 196, 79], 3: [236, 112, 20], 4: [140, 45, 4] };
export const SEV_LABELS = { 1: 'Unburned to very low', 2: 'Low', 3: 'Moderate', 4: 'High' };

// soil erodibility K (US units, 0 to 0.55): ColorBrewer BuPu
const BUPU = [[237, 248, 251], [191, 211, 230], [158, 188, 218], [140, 150, 198], [136, 86, 167], [129, 15, 124]];
export function kfColor(k) {
  const x = Math.min(Math.max(k / 0.55, 0), 1) * (BUPU.length - 1);
  const i = Math.min(Math.floor(x), BUPU.length - 2), f = x - i;
  return BUPU[i].map((v, c) => v + (BUPU[i + 1][c] - v) * f);
}
export const KF_LEGEND = [0.05, 0.15, 0.25, 0.35, 0.45].map((v) => ({ v, color: kfColor(v) }));

// NLCD official legend colours
export const NLCD_CLASSES = {
  11: ['Open water', [70, 107, 159]], 12: ['Perennial ice/snow', [209, 222, 248]],
  21: ['Developed, open space', [222, 197, 197]], 22: ['Developed, low intensity', [217, 146, 130]],
  23: ['Developed, medium intensity', [235, 0, 0]], 24: ['Developed, high intensity', [171, 0, 0]],
  31: ['Barren land', [179, 172, 159]], 41: ['Deciduous forest', [104, 171, 95]],
  42: ['Evergreen forest', [28, 95, 44]], 43: ['Mixed forest', [181, 197, 143]],
  51: ['Dwarf scrub', [175, 150, 60]], 52: ['Shrub/scrub', [204, 184, 121]],
  71: ['Grassland/herbaceous', [223, 223, 194]], 72: ['Sedge/herbaceous', [209, 209, 130]],
  81: ['Pasture/hay', [220, 217, 57]], 82: ['Cultivated crops', [171, 108, 40]],
  90: ['Woody wetlands', [184, 217, 235]], 95: ['Emergent herbaceous wetlands', [108, 159, 184]],
};
export const NLCD_COLORS = {};
for (const [k, [, c]] of Object.entries(NLCD_CLASSES)) NLCD_COLORS[k] = c;

// debris-flow likelihood classes (ColorBrewer YlOrRd, 5 classes), as in USGS maps: 0-20, 20-40, 40-60, 60-80, 80-100%
export const DEBRIS_BINS = [
  { max: 0.2, color: '#ffffb2', label: 'under 20%' },
  { max: 0.4, color: '#fecc5c', label: '20 to 40%' },
  { max: 0.6, color: '#fd8d3c', label: '40 to 60%' },
  { max: 0.8, color: '#f03b20', label: '60 to 80%' },
  { max: 1.01, color: '#bd0026', label: 'over 80%' },
];

export const rgb = (c) => `rgb(${c.map((v) => Math.round(v)).join(',')})`;
