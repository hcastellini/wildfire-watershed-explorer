"""Showcase watersheds and shared settings for the data pipeline.

Run every script with the `wwe` env:  /opt/anaconda3/envs/wwe/bin/python pipeline/<script>.py
Raw downloads go to raw/ (not shipped). Outputs for the site go to public/data/.
"""
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "raw"
OUT = ROOT / "public" / "data"
WORK = ROOT / "work"          # intermediate rasters (not shipped)

RESEARCH_DIR = Path.home() / "Desktop" / "Wildfire Project" / "results" / "QA" / "corrected_threshold"

NLDI = "https://api.water.usgs.gov/nldi/linked-data"
GEOSERVER = "https://api.water.usgs.gov/geoserver/wmadata/ows"
MTBS_EDW = "https://apps.fs.usda.gov/arcx/rest/services/EDW/EDW_MTBS_01/MapServer"
MRLC_WCS = "https://www.mrlc.gov/geoserver/{ws}/wcs"
SDA = "https://sdmdataaccess.sc.egov.usda.gov/Tabular/post.rest"
PC_STAC = "https://planetarycomputer.microsoft.com/api/stac/v1"

CELL = 30.0  # metres, analysis grid (UTM)

# Each showcase watershed: domain outlet gauge, UTM zone, forest type for C and recovery,
# NLCD year before its earliest showcase fire, fires (MTBS ids and mosaic years),
# and the downstream town used as the "reservoir or town" reporting point.
WATERSHEDS = {
    "mckenzie": dict(
        name="McKenzie River",
        state="OR",
        outlet_site="14163200",  # McKenzie River above Leaburg Canal at Leaburg, OR
        utm_epsg=32610,
        forest="moist",
        nlcd_year=2019,
        fires=[dict(id="OR4417212223120200908", name="Holiday Farm Fire", year=2020, layer=75)],
        town=dict(name="Eugene–Springfield", gaz_names=["Springfield city", "Eugene city"], state="OR",
                  river_note="Eugene's drinking water comes from the McKenzie River."),
        story="In September 2020 the Holiday Farm Fire burned along the McKenzie River upstream of Eugene and Springfield.",
    ),
    "santiam": dict(
        name="Little North Santiam River",
        state="OR",
        outlet_site="14182500",  # Little North Santiam River near Mehama, OR
        utm_epsg=32610,
        forest="moist",
        nlcd_year=2019,
        fires=[dict(id="OR4482112218820200816", name="Beachie Creek Fire", year=2020, layer=75)],
        town=dict(name="Stayton", gaz_names=["Stayton city"], state="OR",
                  river_note="Stayton sits on the North Santiam River; Salem also draws its water from this river."),
        story="The Beachie Creek Fire began in the Opal Creek area in August 2020 and exploded in the September wind event.",
    ),
    "gallinas": dict(
        name="Gallinas Creek",
        state="NM",
        outlet_site="08380500",  # Gallinas Creek near Montezuma, NM
        utm_epsg=32613,
        forest="dry",
        nlcd_year=2019,
        fires=[dict(id="NM3571810539920220406", name="Hermit's Peak–Calf Canyon Fire", year=2022, layer=79)],
        town=dict(name="Las Vegas, NM", gaz_names=["Las Vegas city"], state="NM",
                  river_note="Las Vegas, NM depends on the Gallinas River for most of its drinking water."),
        story="In spring 2022 the Hermit's Peak–Calf Canyon Fire became the largest wildfire in New Mexico's recorded history.",
    ),
    "poudre": dict(
        name="Cache la Poudre River",
        state="CO",
        outlet_site="06752000",  # Cache la Poudre River at mouth of canyon near Fort Collins, CO
        utm_epsg=32613,
        forest="dry",
        nlcd_year=2011,
        fires=[dict(id="CO4058910540420120609", name="High Park Fire", year=2012, layer=5),
               dict(id="CO4060910587920200813", name="Cameron Peak Fire", year=2020, layer=75)],
        town=dict(name="Fort Collins", gaz_names=["Fort Collins city"], state="CO",
                  river_note="Fort Collins and Greeley take part of their drinking water from the Poudre."),
        story="The High Park Fire (2012) and Cameron Peak Fire (2020) both burned in the Poudre canyon above Fort Collins.",
    ),
}

# NLCD classes that can burn (see MODEL.md step 1)
BURNABLE = [41, 42, 43, 51, 52, 71, 72, 81, 90, 95]
