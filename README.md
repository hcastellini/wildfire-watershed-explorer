# What happens downstream when a watershed burns?

An educational website that follows a wildfire's effects from a burned hillslope down to a river and a town's water intake. It has a scrolling story about the 2012 High Park Fire in Colorado and a sandbox where you can draw a fire in one of four real watersheds (McKenzie and Little North Santiam in Oregon, Gallinas Creek in New Mexico, Cache la Poudre in Colorado) and change the storm, the burn severity and the years since the fire.

Site: https://hcastellini.github.io/wildfire-watershed-explorer/

Educational estimates only. Not for emergency or water-management decisions. For real assessments after a fire, see the USGS post-fire debris-flow hazard assessments and WEPPcloud.

## How it works

Every result is a range built from published methods and open data: RUSLE for hillslope erosion, the InVEST sediment delivery ratio, NHDPlus river flows, the USGS debris-flow likelihood model, and published thresholds for water treatment and fish stress. Each equation and coefficient has a source under the "i" button beside it. The model is also checked against burned-plot measurements, USGS post-fire sediment samples and official USGS debris-flow assessments. [MODEL.md](MODEL.md) has the full chain, every source and the checks.

The model runs in the browser (a web worker) on 30 m rasters prepared by the Python scripts in `pipeline/`. `pipeline/reference_model.py` is a Python twin of the browser model, and the tests check that the two agree.

## Running it locally

You need Node.js 20.19 or newer.

```
npm ci
npm test
npm run dev
```

`npm run build` writes the static site to `dist/`. Pushing to `main` builds, tests and publishes it to GitHub Pages (`.github/workflows/pages.yml`).

## Rebuilding the data

The prepared data in `public/data/` is committed, so the site builds without the pipeline. To rebuild it, run the scripts in `pipeline/` in the order listed in [PROGRESS.md](PROGRESS.md). They download the raw data (USGS 3DEP, NLCD, SSURGO, MTBS, NHDPlus and others) into `raw/` and `work/`, which are not in the repository.

## The research behind it

The About page summarizes my study of wildfire and turbidity at USGS sensor gauges. Those numbers are preliminary results from a re-analysis in progress, read by `pipeline/research_numbers.py` from the analysis output, never typed by hand. Preprint: https://essopenarchive.org/doi/full/10.22541/essoar.15009901/v1 (additions coming soon). Code and data archive: https://doi.org/10.5281/zenodo.21743615

## License

The code and the text written for this site are under the MIT License (see [LICENSE](LICENSE)). The data come from public sources, mostly U.S. government data in the public domain, and keep their own terms. They are listed with their sources on the site's Credits page and in [MODEL.md](MODEL.md). Third-party software licenses are written to `dist/third-party-licenses.txt` at build time.

Built with help from Claude Code.
