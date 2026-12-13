// MapLibre GL JS 6 with its worker file served by Vite (the default worker URL breaks under bundling).
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';

maplibregl.setWorkerUrl(new URL(workerUrl, document.baseURI).href);
export default maplibregl;
