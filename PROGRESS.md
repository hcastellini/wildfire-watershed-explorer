# PROGRESS — Wildfire Watershed Explorer

Educational site: "What happens downstream when a watershed burns?"
Built outside the research repo. The research repo (`~/Desktop/Wildfire Project`) is read only: nothing there is edited, committed or pushed.

## How to pick up in a new session
1. Read this file, then `MODEL.md` (the science chain and every source).
2. Python env: `/opt/anaconda3/envs/wwe` (Python 3.11, Node 20, rasterio 1.4.3, geopandas, pysheds, numba 0.60). Do not use the base env (the research repo's 3.9 pins live there).
   - Python: `/opt/anaconda3/envs/wwe/bin/python`
   - Node/npm: `PATH=/opt/anaconda3/envs/wwe/bin:$PATH npm ...`
3. Data pipeline: `pipeline/` (Python) writes to `public/data/`. Site: Vite app in this folder, built to `dist/`.
   - Build: `PATH=/opt/anaconda3/envs/wwe/bin:$PATH npm run build` (Vite, then `scripts/postbuild.mjs` copies MODEL.md and writes `third-party-licenses.txt`). Tests: `npm test` (18 tests).
   - Local servers: `.claude/launch.json` here has `site-dev` (port 5173) and `site-dist` (port 4173, serves `dist/`).
   - After a change to `pipeline/reference_model.py` or the engine, rerun `pipeline/export_fixtures.py` so the tests and `public/data/story.json` stay in step.
4. Research numbers come only from `~/Desktop/Wildfire Project/results/QA/corrected_threshold/` via `pipeline/research_numbers.py` (never typed by hand). Banned as findings: 25.8%, ~5x, +14.5 pts, AUC 0.57 to 0.71.

## Plan (run in order)
- [x] Part 1 — Science design: MODEL.md written 2026-12-12 (R-factor product and showcase data filled in during Part 2)
- [x] Part 2 — Data: 4 showcase watersheds in public/data/ (24 MB). Run order: `01_vectors.py`, `02_rasters.py`, `02b_soils.py`, `03_terrain.py`, `04_export.py`, `research_numbers.py`; `reference_model.py` is the Python twin of the browser model
- [x] Part 3 — Interface: story (index.html), sandbox, layers panel with 3D terrain, Learn, About, Credits
- [x] Part 4 — Check: Chrome tests at desktop/phone, sanity checks, number cross-check, wording read-through (results in the log and in MODEL.md, "How the app was checked")
- [x] Part 5 — Hand-off: `dist/` is 30 MB (27 MB data, 2.6 MB code), static, relative paths (base `./`), works from any folder on a static host
- [x] Part 6 — Author's answers: calibration test (standard RUSLE kept), "beyond" label, USGS sediment samples and official debris-flow assessments, research relabeled preliminary, reality card removed

## Log
- 2026-12-12: Part 1 done. Sources read in full: AH537 (W&S 1978), InVEST sdr.py, Staley OFR 2016-1106, Newcombe & Jensen 1996, Benavides-Solorio & MacDonald 2005, Robichaud et al. 2013, Hohner et al. 2016, NMED 2025 slides. PDFs were in the session scratchpad (temporary).
- 2026-12-12: Created folder and env `wwe`. Read corrected-threshold outputs (oos_summary.json, postfire_by_gauge.csv, modelA_levels_by_gauge.csv, REPORT.md). Node was not installed system-wide; it lives in the `wwe` env.

- 2026-12-12: Part 2 done. Watersheds: mckenzie (Holiday Farm), santiam (Little North Santiam, Beachie Creek), gallinas (Hermit's Peak–Calf Canyon), poudre (High Park, Cameron Peak). Raw downloads in `raw/` and intermediates in `work/` (not shipped). Key fixes: soils switched from gNATSGO to current SSURGO via SDA (gNATSGO keys retired); flow loops from pysheds flat resolution broke McKenzie and Poudre routing, fixed with a priority-flood fallback (domains now overlap NLDI basins 97–99%); outlet snapped to the candidate whose drainage best matches the NLDI basin; diverted water takes its share of sediment when routing.
- 2026-12-12: Reference model run on all showcase fires (MODEL.md, "First check of the model against measurements"). Downstream storm turbidity overlaps published observations at Fort Collins and roughly at Eugene; RUSLE hillslope erosion runs 3 to 15 times above plot data in Colorado and one to two orders above in Oregon.
- 2026-12-12: Reviewed wepppy (BSD-3, server-only, nothing reused). GitHub skills found, not installed: KreerC/ACCESSIBILITY.md (MIT), mapsnippets/maplibre-skill (MIT), nateherkai/scroll-craft (MIT).
- 2026-12-12: Part 3 done. MapLibre 6 (worker URL set by `src/map/maplibre.js`), Terra Draw for drawing, geotiff.js for the rasters (native browser inflate, all tiles decoded in parallel), engine in a web worker. Basemaps: USGS National Map topo and imagery. Relief: MapLibre hillshade from AWS Terrain Tiles, because the USGS shaded-relief cache has gaps at the zoom levels used. Sandbox state lives in the URL hash (`#ws=poudre`, `#draw=1`).
- 2026-12-12: Part 4 done.
  - Model fixes found by testing: (1) "just below the burn" is now the last reach where sediment from the fire still joins, so the gauge and town can no longer show more than it (both models, MODEL.md updated, new test with round fires at nine spots per watershed); (2) side channels with zero NHDPlus flow are skipped; (3) empty placed fires and Clear-during-compute no longer throw; (4) severity clicks keep the same mixed-severity pattern.
  - Speed: SDR lookup table, per-class pixel sums and a cached recovery curve. Load on a recent laptop 0.2 to 2.8 s, updates 0.3 to 2.4 s. On a slow machine (2 cores, in Chrome) load is 5 to 15 s.
  - Browser runs: every watershed with drawn, placed and real fires; every control, basemap, overlay and 3D terrain; keyboard use of sliders, dialogs and the menu; no console errors on the final build. Widths: desktop (1100 px Chrome, full built-in browser), 500 px in Chrome (its minimum) and 375 px emulated in the app's built-in browser, no horizontal overflow.
  - Research numbers: every value in `public/data/research.json` rechecked against the repo files with a separate script (all 21 match at the precision shown; top-3 shares recomputed a second way from `postfire_by_gauge.csv`). Banned numbers: none in the built site.
  - Wording: hedged sentences that read more certain than the methods (fish effects, creek mud, "found no change" became "did not detect", Holiday Farm comparison made specific, MTBS size threshold). Research sentences now say "above 1 at 9 of the 23" instead of "rose at 9", and show the power result as "a good chance of detecting".
- 2026-12-12: Part 5 done. Final `npm run build` clean (Vite config warning fixed), `npm test` 18/18.

- 2026-12-12: Part 6 (author's answers after Part 5).
  - Calibration test: post-fire C calibrated to 41 burned-plot values (12 fires, page numbers in `pipeline/calibration/postfire_plots.csv`), one multiplier per region, leave-one-fire-out validation (`pipeline/calibrate_c.py`). Burned-landscape delivery ratio switched on for the calibrated chain. Pre-registered downstream checks (`work/calibration/preregistered_checks.md`) failed for both High Park and Holiday Farm, so standard RUSLE stays the default. Both versions are shown side by side in the erosion "i" dialog from `public/data/calibration.json`. Sensitivity without censored plots: `CAL_DROP_CENSORED=1`.
  - "Beyond what this model can estimate" above 100,000 mg/L added (sediment table, treatment card, story). Threshold in `src/model/core.js`, tested.
  - Outside data: USGS post-fire water-quality release (doi:10.5066/P13QOUKH, `raw/usgs_postfire_wq/`) gives measured sediment at three gauges inside real fires (`pipeline/network_check.py`, shown in the sediment card and dialog). Official USGS debris-flow assessments for Holiday Farm, Beachie Creek, Cameron Peak and Hermit's Peak–Calf Canyon (`raw/usgs_debris/`, `pipeline/official_debris.py`): line in the debris card, optional rings on the map, comparison table in the debris dialog. MODEL.md 2b, 3c, 3d, 4b.
  - Research numbers relabeled "preliminary results from a re-analysis in progress" (author's approval). Reality-check card (sandbox) and reality step (story) removed; "More on this research" and preprint links at the end of both.
  - GitHub skills reviewed in full and not installed (reasons in the summary to the author). Research-repo CLAUDE.md roadmap updated (website first, paper later), not committed.
  - `npm run build` clean, `npm test` 23/23, research numbers rechecked (0 mismatches), no banned numbers in dist, browser run of sandbox, story and About.

- 2026-12-12: Hosting. This folder is now a git repo (branch `main`, identity copied from the research repo, GitHub no-reply email). `.github/workflows/pages.yml` runs `npm ci`, `npm test` and `npm run build` on every push to `main` and publishes `dist/` to GitHub Pages (planned URL https://hcastellini.github.io/wildfire-watershed-explorer/). `raw/`, `work/`, `dist/`, `node_modules/`, `sources/` and `.claude/` are ignored. A clean checkout was built and tested, and served from a subfolder like Pages, before the first commit.
  - Live since 2026-12-13 at https://hcastellini.github.io/wildfire-watershed-explorer/ (repo hcastellini/wildfire-watershed-explorer). The saved GitHub login on this Mac lacks the `workflow` scope, so `pages.yml` was added through the GitHub website; edit it there too (other pushes work). `http.postBuffer` is raised in this repo's git config because old git failed on the first large push. Pages caches files for 10 minutes, so a reload may show the old version briefly.

- 2026-12-13: Author's improvement round.
  - Story: the map now frames each step the same way when you scroll back up (`scripts/e2e/story-scroll.mjs` checks it both ways at phone and desktop sizes).
  - Research section trimmed to one link to the research repo (About page and the end of the story); the research numbers, `research.json` and the preprint link are gone from the site. The "Built with" credit line was removed.
  - Years slider runs to 20 (Assumptions A8 and A9, MODEL.md steps 4 and 7). Recovery was measured for about 7 years; later years are shaded as extended. Debris-flow likelihood after the first season follows Graber et al. 2026.
  - Pick any stream in the 11 western states (5 to 1,500 km²): the browser downloads the data and builds the watershed itself (`src/model/anywhere.js`, `sources.js`, `build.js`; MODEL.md "Any watershed in the western US"; Assumption A7 for forest type). Lookups for erosivity and ecoregions from `pipeline/05_west_lookups.py`. Checked against the Gallinas and Little North Santiam showcase watersheds (within a few percent) and in the production build. `scripts/e2e/anywhere.mjs` runs one build.
  - Phones and Macs: map banner for picking a spot, optional "Zoom to my location" (moves the map only), 44 px touch targets on touch screens, press feedback on buttons, `theme-color` for Safari.
  - `npm test` 31/31, build clean.

## Open questions / uncertain items
- Calibration decided by the pre-registered test: standard RUSLE kept (MODEL.md 2b). Open: a dry-only calibration would pass High Park if censored plots are dropped, but that needs a new pre-registered check on a fire not used so far.
- Writer et al. 2014 PDF: the author said it would go in `sources/`; the folder did not exist at the end of Part 6, so the Fort Collins 100 NTU intake trigger is still the preliminary presentation value.
- The preprint link was removed with the research section on 2026-12-13 (the site links to the research repo instead). Contact is the author's LinkedIn (About page).
- Picked watersheds: MRLC sends big-endian TIFFs that geotiff.js 3.0.5 misreads, so `readTiff8` in `sources.js` parses them. If the MRLC, NLDI, Soil Data Access or MTBS services change, picking a spot is what breaks; the showcase watersheds keep working.
- Headless WebKit (Safari's engine) hangs in Playwright on this Mac, so browser checks run in Chrome only. Worth a manual look in Safari.
- The three USGS network gauges used in MODEL.md 3c are also the planned independent test basins for the research classifier. Do not tune the classifier on them.
- No western Cascades burned-plot data were found; moist-forest recovery after year 1 runs much too slow against the plots (MODEL.md 2b).
- pfdf source is behind a code.usgs.gov browser check; equations taken from Staley et al. 2016 OFR instead.
- Moist-forest recovery curve (A6) is a fit by this project to Robichaud et al. 2013 points.
- Not yet tested on a real phone. Phone widths were emulated.
