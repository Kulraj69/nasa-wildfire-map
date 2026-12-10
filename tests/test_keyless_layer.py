"""The map must show real satellite fire detections with no API key.

The detection layer in docs/index.html reads NASA FIRMS VIIRS near-real-time
hotspots from the public ArcGIS feature service published by the National
Interagency Fire Center: no key, no server, queried from the browser.
"""
import json
import pathlib
import re
import urllib.error
import urllib.parse
import urllib.request

import pytest

PAGE = pathlib.Path(__file__).resolve().parents[1] / "docs" / "index.html"
README = pathlib.Path(__file__).resolve().parents[1] / "README.md"
SERVICE = ("https://services9.arcgis.com/RHVPKKiFTONKtxq3/arcgis/rest/services/"
           "Satellite_VIIRS_Thermal_Hotspots_and_Fire_Activity/FeatureServer/0/query")


def test_page_has_detection_layer():
    html = PAGE.read_text()
    assert "Satellite_VIIRS_Thermal_Hotspots_and_Fire_Activity" in html
    assert "Satellite detections (no key)" in html
    assert 'id="hotState"' in html


def test_detection_layer_needs_no_key():
    html = PAGE.read_text()
    urls = re.findall(r"https://services9\.arcgis\.com[^'\"]*", html)
    assert urls, "no feature-service URL found in the page"
    for url in urls:
        low = url.lower()
        assert "map_key" not in low and "apikey" not in low and "token" not in low


def test_firms_keyed_path_still_documented():
    # The keyed FIRMS route stays documented for when a MAP_KEY exists.
    assert "FIRMS_MAP_KEY" in README.read_text()


def _query(where="hours_old <= 24", count=5):
    params = {
        "f": "geojson",
        "where": where,
        "outFields": "latitude,longitude,esritimeutc,confidence,frp,hours_old",
        "resultRecordCount": str(count),
        "orderByFields": "hours_old ASC",
    }
    url = SERVICE + "?" + urllib.parse.urlencode(params)
    with urllib.request.urlopen(url, timeout=40) as response:
        assert response.status == 200
        return json.loads(response.read())


def test_service_returns_recent_detections_without_key():
    try:
        data = _query()
    except urllib.error.URLError as exc:  # pragma: no cover - offline machines
        pytest.skip(f"network unavailable: {exc}")
    features = data.get("features") or []
    assert features, "feature service returned no detections"
    props = features[0]["properties"]
    lon, lat = features[0]["geometry"]["coordinates"]
    assert -180 <= lon <= 180 and -90 <= lat <= 90
    assert props["hours_old"] is not None and props["esritimeutc"] > 0
    assert props["confidence"] in {"low", "nominal", "high"}


def test_service_is_fresh():
    """A stale feed must not be presented as live."""
    try:
        data = _query(count=1)
    except urllib.error.URLError as exc:  # pragma: no cover
        pytest.skip(f"network unavailable: {exc}")
    newest = (data.get("features") or [{}])[0].get("properties", {}).get("hours_old")
    assert newest is not None
    assert newest <= 12, f"newest detection is {newest} hours old, feed looks stale"
