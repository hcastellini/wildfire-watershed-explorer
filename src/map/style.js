// Basemap style: USGS The National Map raster tiles (public domain) and AWS open terrain tiles for 3D and relief.
// The USGS shaded-relief tile cache has gaps (zoom 9 everywhere, 10-11 in Oregon), so relief is drawn in the
// browser from the AWS elevation tiles with MapLibre's hillshade layer.
const TNM = (svc) => `https://basemap.nationalmap.gov/arcgis/rest/services/${svc}/MapServer/tile/{z}/{y}/{x}`;
const TNM_ATTR = '<a href="https://www.usgs.gov/programs/national-geospatial-program/national-map">USGS The National Map</a>';

const TERRARIUM = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
const TERRAIN_ATTR = 'Elevation: <a href="https://registry.opendata.aws/terrain-tiles/">AWS Terrain Tiles</a> (USGS 3DEP and others)';

export const BASEMAPS = [
  { id: 'topo', label: 'USGS topographic map' },
  { id: 'relief', label: 'Shaded relief' },
  { id: 'imagery', label: 'Satellite imagery' },
];

export function baseStyle(initial = 'topo') {
  const vis = (id) => ({ visibility: id === initial ? 'visible' : 'none' });
  return {
    version: 8,
    sources: {
      topo: { type: 'raster', tiles: [TNM('USGSTopo')], tileSize: 256, maxzoom: 16, attribution: TNM_ATTR },
      reliefdem: {
        type: 'raster-dem', tiles: [TERRARIUM], encoding: 'terrarium', tileSize: 256, maxzoom: 14,
        attribution: TERRAIN_ATTR,
      },
      imagery: { type: 'raster', tiles: [TNM('USGSImageryOnly')], tileSize: 256, maxzoom: 16, attribution: TNM_ATTR },
      terrain: { type: 'raster-dem', tiles: [TERRARIUM], encoding: 'terrarium', tileSize: 256, maxzoom: 14, attribution: TERRAIN_ATTR },
    },
    layers: [
      { id: 'bg', type: 'background', paint: { 'background-color': '#eceee9' } },
      { id: 'topo', type: 'raster', source: 'topo', layout: vis('topo') },
      { id: 'relief', type: 'hillshade', source: 'reliefdem', layout: vis('relief'),
        paint: { 'hillshade-exaggeration': 0.6, 'hillshade-shadow-color': '#5b6266', 'hillshade-highlight-color': '#ffffff', 'hillshade-accent-color': '#8a9196' } },
      { id: 'imagery', type: 'raster', source: 'imagery', layout: vis('imagery') },
    ],
  };
}

export function setBasemap(map, id) {
  for (const b of BASEMAPS) map.setLayoutProperty(b.id, 'visibility', b.id === id ? 'visible' : 'none');
}

/** Animated dashes along a line layer (the "flowing sediment" effect). Returns a stop function. */
export function animateDash(map, layerId) {
  const seq = [
    [0, 4, 3], [0.5, 4, 2.5], [1, 4, 2], [1.5, 4, 1.5], [2, 4, 1], [2.5, 4, 0.5], [3, 4, 0],
    [0, 0.5, 3, 3.5], [0, 1, 3, 3], [0, 1.5, 3, 2.5], [0, 2, 3, 2], [0, 2.5, 3, 1.5], [0, 3, 3, 1], [0, 3.5, 3, 0.5],
  ];
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return () => {};
  let step = -1, raf = 0, last = 0, stopped = false;
  const tick = (t) => {
    if (stopped) return;
    if (t - last > 70 && map.getLayer(layerId)) {
      last = t;
      step = (step + 1) % seq.length;
      map.setPaintProperty(layerId, 'line-dasharray', seq[step]);
    }
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
  return () => { stopped = true; cancelAnimationFrame(raf); };
}
