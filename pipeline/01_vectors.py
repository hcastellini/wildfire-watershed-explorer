"""Step 01: vectors for each showcase watershed.

Downloads (cached in raw/):
  - NLDI: outlet gauge, basin polygon, upstream flowline COMIDs, downstream main-stem COMIDs, gauges
  - USGS water data geoserver: NHDPlus V2 flowline attributes (incl. EROM mean annual flow qe_ma) and catchments
  - USGS Water Data API: gauge metadata and discharge record dates
  - MTBS burned-area boundaries (USFS EDW map service)
  - Census Gazetteer places (town points)
Writes work/<ws>/vectors.gpkg-like GeoJSON files used by later steps.
"""
import io, json, sys, time, zipfile
import requests
import geopandas as gpd
import pandas as pd
from shapely.geometry import shape, Point, box
from config import *

S = requests.Session()
S.headers["User-Agent"] = "wildfire-watershed-explorer (educational; research script)"


def get(url, params=None, cache=None, kind="json", timeout=300, tries=4):
    if cache is not None and cache.exists():
        return json.loads(cache.read_text()) if kind == "json" else cache.read_bytes()
    for i in range(tries):
        try:
            r = S.get(url, params=params, timeout=timeout)
            r.raise_for_status()
            data = r.json() if kind == "json" else r.content
            if cache is not None:
                cache.parent.mkdir(parents=True, exist_ok=True)
                if kind == "json":
                    cache.write_text(json.dumps(data))
                else:
                    cache.write_bytes(data)
            return data
        except Exception as e:
            print("  retry", i, url[:120], repr(e)[:200])
            time.sleep(5 * (i + 1))
    raise RuntimeError(f"failed: {url}")


def wfs(layer, bbox, cache):
    """bbox = (minx, miny, maxx, maxy) lon/lat."""
    params = dict(service="WFS", version="1.0.0", request="GetFeature", typeName=f"wmadata:{layer}",
                  outputFormat="application/json", srsName="EPSG:4326",
                  bbox=f"{bbox[0]},{bbox[1]},{bbox[2]},{bbox[3]},EPSG:4326")
    return get(GEOSERVER, params, cache)


def gaz_places():
    cache = RAW / "census" / "2023_Gaz_place_national.zip"
    data = get("https://www2.census.gov/geo/docs/maps-data/data/gazetteer/2023_Gazetteer/2023_Gaz_place_national.zip",
               cache=cache, kind="bytes")
    z = zipfile.ZipFile(io.BytesIO(data))
    name = [n for n in z.namelist() if n.endswith(".txt")][0]
    df = pd.read_csv(z.open(name), sep="\t", dtype=str)
    df.columns = [c.strip() for c in df.columns]
    return df


def main(only=None):
    places = gaz_places()
    for ws, cfg in WATERSHEDS.items():
        if only and ws not in only:
            continue
        print("==", ws)
        rawd = RAW / "nldi" / ws
        workd = WORK / ws
        workd.mkdir(parents=True, exist_ok=True)
        site = cfg["outlet_site"]
        info = get(f"{NLDI}/nwissite/USGS-{site}", {"f": "json"}, rawd / "site.json")
        outlet = info["features"][0]
        outlet_comid = int(outlet["properties"]["comid"])
        basin = get(f"{NLDI}/nwissite/USGS-{site}/basin", {"f": "json"}, rawd / "basin.json")
        bgdf = gpd.GeoDataFrame.from_features(basin["features"], crs=4326)
        area_km2 = bgdf.to_crs(cfg["utm_epsg"]).area.sum() / 1e6
        print(f"  outlet COMID {outlet_comid}; basin {area_km2:.0f} km2")

        ut = get(f"{NLDI}/nwissite/USGS-{site}/navigation/UT/flowlines", {"distance": 9999, "f": "json"}, rawd / "ut_flowlines.json")
        ut_comids = {int(f["properties"]["nhdplus_comid"]) for f in ut["features"]}
        dm = get(f"{NLDI}/nwissite/USGS-{site}/navigation/DM/flowlines", {"distance": 200, "f": "json"}, rawd / "dm_flowlines.json")
        dm_comids = [int(f["properties"]["nhdplus_comid"]) for f in dm["features"]]
        print(f"  {len(ut_comids)} upstream flowlines, {len(dm_comids)} downstream main-stem flowlines")

        # town point (Census Gazetteer internal point)
        tcfg = cfg["town"]
        trows = places[(places["USPS"] == tcfg["state"]) & (places["NAME"].isin(tcfg["gaz_names"]))]
        assert len(trows), f"town not found {tcfg}"
        tpts = [Point(float(r["INTPTLONG"]), float(r["INTPTLAT"])) for _, r in trows.iterrows()]
        town_pt = tpts[0]

        # flowline attributes: downstream main stem first (to find the town reach and limit the route)
        dm_gdf = gpd.GeoDataFrame.from_features(dm["features"], crs=4326)
        dm_gdf["comid"] = dm_gdf["nhdplus_comid"].astype(int)
        # distance from town to each downstream flowline (metres)
        dmu = dm_gdf.to_crs(cfg["utm_epsg"])
        tpu = gpd.GeoSeries([town_pt], crs=4326).to_crs(cfg["utm_epsg"]).iloc[0]
        dmu["d_town"] = dmu.distance(tpu)
        town_comid = int(dmu.loc[dmu["d_town"].idxmin(), "comid"])
        print(f"  town {tcfg['name']} nearest main-stem COMID {town_comid} at {dmu['d_town'].min()/1000:.1f} km")

        # bbox covering basin + downstream route to the town (+ margin)
        route_geom = dm_gdf.unary_union
        minx, miny, maxx, maxy = bgdf.total_bounds
        rminx, rminy, rmaxx, rmaxy = route_geom.bounds
        bb = (min(minx, rminx, town_pt.x) - 0.02, min(miny, rminy, town_pt.y) - 0.02,
              max(maxx, rmaxx, town_pt.x) + 0.02, max(maxy, rmaxy, town_pt.y) + 0.02)
        # only fetch downstream bbox up to the town: split into basin bbox and route bbox
        fl = wfs("nhdflowline_network", tuple(bgdf.total_bounds + [-0.01, -0.01, 0.01, 0.01]), rawd / "flowlines_basin.json")
        fl_route = wfs("nhdflowline_network", (min(rminx, town_pt.x) - 0.01, min(rminy, town_pt.y) - 0.01,
                                               max(rmaxx, town_pt.x) + 0.01, max(rmaxy, town_pt.y) + 0.01),
                       rawd / "flowlines_route.json")
        fgdf = pd.concat([gpd.GeoDataFrame.from_features(fl["features"], crs=4326),
                          gpd.GeoDataFrame.from_features(fl_route["features"], crs=4326)]).drop_duplicates("comid")
        fgdf["comid"] = fgdf["comid"].astype(int)

        # downstream route from outlet to town (in navigation order)
        order = {c: i for i, c in enumerate(dm_comids)}
        ti = order[town_comid]
        route = [c for c in dm_comids if order[c] <= ti]
        keep = ut_comids | set(route)
        net = fgdf[fgdf["comid"].isin(keep)].copy()
        missing = keep - set(net["comid"])
        print(f"  flowlines kept {len(net)}; missing attributes for {len(missing)}")
        net["in_basin"] = net["comid"].isin(ut_comids)
        net["route_order"] = net["comid"].map(lambda c: order.get(c, -1) if c in set(route) else -1)
        cols = ["comid", "gnis_name", "streamorde", "totdasqkm", "areasqkm", "qe_ma", "qa_ma", "hydroseq", "dnhydroseq",
                "lengthkm", "in_basin", "route_order", "ftype", "divergence", "geometry"]
        net = net[[c for c in cols if c in net.columns]]
        net.to_file(workd / "flowlines.geojson", driver="GeoJSON")

        # catchments for basin flowlines
        cat = wfs("catchmentsp", tuple(bgdf.total_bounds + [-0.01, -0.01, 0.01, 0.01]), rawd / "catchments_basin.json")
        cgdf = gpd.GeoDataFrame.from_features(cat["features"], crs=4326)
        cgdf["comid"] = cgdf["featureid"].astype(int)
        cgdf = cgdf[cgdf["comid"].isin(ut_comids)][["comid", "areasqkm", "geometry"]]
        print(f"  catchments {len(cgdf)}")
        cgdf.to_file(workd / "catchments.geojson", driver="GeoJSON")

        bgdf[["geometry"]].to_file(workd / "basin.geojson", driver="GeoJSON")

        # gauges on the network (upstream tributaries + route), 8-digit stream gauges
        g_ut = get(f"{NLDI}/nwissite/USGS-{site}/navigation/UT/nwissite", {"distance": 9999, "f": "json"}, rawd / "ut_sites.json")
        g_dm = get(f"{NLDI}/nwissite/USGS-{site}/navigation/DM/nwissite", {"distance": 200, "f": "json"}, rawd / "dm_sites.json")
        gauges = []
        for f in g_ut["features"] + g_dm["features"]:
            p = f["properties"]
            sid = p["identifier"].replace("USGS-", "")
            c = int(p["comid"])
            if len(sid) != 8 or c not in keep:
                continue
            gauges.append(dict(site=sid, name=p["name"], comid=c, lon=f["geometry"]["coordinates"][0], lat=f["geometry"]["coordinates"][1]))
        gdf = pd.DataFrame(gauges).drop_duplicates("site")
        # discharge record dates from the USGS Water Data API (daily mean discharge)
        recs = []
        for _, g in gdf.iterrows():
            meta = get("https://api.waterdata.usgs.gov/ogcapi/v0/collections/time-series-metadata/items",
                       {"monitoring_location_id": f"USGS-{g.site}", "parameter_code": "00060", "f": "json", "limit": 50},
                       rawd / f"tsmeta_{g.site}.json")
            begins, ends = [], []
            for ft in meta.get("features", []):
                pr = ft["properties"]
                if pr.get("statistic_id") == "00003" or pr.get("computation_period_identifier") == "Daily":
                    begins.append(pr.get("begin")); ends.append(pr.get("end"))
            recs.append(dict(site=g.site, q_begin=min([b for b in begins if b] or [None]) if begins else None,
                             q_end=max([e for e in ends if e] or [None]) if ends else None))
        gdf = gdf.merge(pd.DataFrame(recs), on="site", how="left")
        gdf = gdf[gdf["q_end"].notna()]
        gdf.to_csv(workd / "gauges.csv", index=False)
        print("  gauges with daily discharge:", len(gdf))
        print(gdf[["site", "name", "comid", "q_begin", "q_end"]].to_string())

        # fires
        fires = []
        for fcfg in cfg["fires"]:
            fj = get(f"{MTBS_EDW}/{fcfg['layer']}/query",
                     {"where": f"fire_id='{fcfg['id']}'", "outFields": "fire_id,fire_name,year,acres,ig_date",
                      "outSR": 4326, "f": "geojson"}, RAW / "mtbs" / f"perim_{fcfg['id']}.json")
            for ft in fj["features"]:
                ft["properties"]["label"] = fcfg["name"]
                fires.append(ft)
        json.dump({"type": "FeatureCollection", "features": fires}, open(workd / "fires.geojson", "w"))

        meta = dict(ws=ws, outlet_site=site, outlet_comid=outlet_comid, outlet_lonlat=outlet["geometry"]["coordinates"],
                    outlet_name=outlet["properties"]["name"], basin_area_km2=area_km2, town_comid=town_comid,
                    town_lonlat=[town_pt.x, town_pt.y], route=route)
        json.dump(meta, open(workd / "meta_vectors.json", "w"), indent=1)


if __name__ == "__main__":
    main(sys.argv[1:] or None)
