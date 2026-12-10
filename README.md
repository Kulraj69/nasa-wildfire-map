# NASA wildfire map

**Live demo: https://kulraj69.github.io/nasa-wildfire-map/**

The live page pulls open wildfire events from NASA EONET in your browser, with a map, filters, and a fires-near-me sort (location stays in the browser). It falls back to a saved snapshot if the feed is unreachable. `wildfire_map.py` still builds the offline map; the live app in `docs/index.html` replaces its output.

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
pip install -r requirements-dev.txt && pytest     # 5 tests
```

Covers point extraction (latest point, polygons skipped), FIRMS confidence filter, hotspot ranking, region counts, and an offline end-to-end run on the saved real payload.

## Caveats

- The FIRMS heatmap path is covered by unit tests on synthetic data only. It has not been run against the live FIRMS API because that needs a MAP_KEY the author does not have yet.
- EONET wildfire events are almost all in the US in this sample, and many are still marked "open" months after their last update. Treat it as a US-skewed list of reported incidents, not a global fire count.
- Region counts are parsed from event titles (text after the last comma), so they are approximate.
