# NASA wildfire map

**Live demo: https://kulraj69.github.io/nasa-wildfire-map/**

The live page is a static app in `docs/` for GitHub Pages. It pulls open wildfire events from NASA EONET in the browser, and VIIRS hotspots from the public NIFC feature service, with a map, a synchronized incident list, filters, a detail panel, and a summary strip. Location for “fires near me” stays in the browser. If EONET is unreachable it falls back to `docs/eonet_snapshot.json` and says so. Leaflet is stored under `docs/vendor/` so the page does not depend on a third-party script host. `wildfire_map.py` still builds an offline Folium map; its default `--out docs` overwrites `docs/index.html`, so write that map somewhere else (`--out build`) if you want to keep the live page.

Interactive Leaflet map (`docs/index.html`) of active wildfires from NASA open data.

With no key at all the live page shows real satellite fire detections: individual VIIRS hotspots from NASA FIRMS near-real-time data, read from the public ArcGIS feature service that the National Interagency Fire Center publishes (`services9.arcgis.com`, CORS open, no key, no server). The page queries the current map view for the chosen age window, draws each detection with its time, confidence and fire radiative power, and degrades to an on-page notice if the service is unreachable. Detections are hot pixels, not confirmed fires. The keyed FIRMS CSV/API route with `FIRMS_MAP_KEY` is still supported by `wildfire_map.py` for the offline map.

| Mode | Source | Needs |
|---|---|---|
| Heatmap (preferred) | NASA FIRMS VIIRS SNPP near-real-time detections, nominal + high confidence, weighted by fire radiative power | free `FIRMS_MAP_KEY` |
| Markers (fallback) | NASA EONET open wildfire events | nothing |
| Satellite fire detections (keyless) | NASA FIRMS VIIRS near-real-time hotspots, queried from the public NIFC ArcGIS feature service | nothing |

## Run

```bash
pip install -r requirements.txt
python wildfire_map.py                                   # EONET markers, live
FIRMS_MAP_KEY=xxx python wildfire_map.py --days 2        # FIRMS heatmap (key: https://firms.modaps.eosdis.nasa.gov/api/map_key/)
python wildfire_map.py --from-file data/eonet_events.json   # offline, saved real payload
```

## Real-data result (EONET, fetched 2026-12-09)

500 open wildfire events returned (the API `limit` was 500, so this is probably truncated). The top states by event count:
Oregon 72, Washington 53, California 37, Arizona 31, Florida 28, Texas 27, Montana 27, Nevada 27.
Latest-point dates range from 2026-06-17 to 2026-12-02.

## Tests

```bash
pip install -r requirements-dev.txt && pytest
```

Covers point extraction (latest point, polygons skipped), FIRMS confidence filter, hotspot ranking, region counts, an offline end-to-end run on the saved real payload, the keyless VIIRS layer, and the live page contract (relative assets, required source strings, no embedded keys).

## Caveats

- The FIRMS heatmap path is covered by unit tests on synthetic data only. It has not been run against the live FIRMS API because that needs a MAP_KEY the author does not have yet.
- EONET wildfire events are almost all in the US in this sample, and many are still marked "open" months after their last update. Treat it as a US-skewed list of reported incidents, not a global fire count.
- Region counts are parsed from event titles (text after the last comma), so they are approximate.
