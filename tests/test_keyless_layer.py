"""The map must stay useful with no FIRMS API key.

These tests cover the keyless satellite layer that ships in docs/index.html:
NASA GIBS GOES ABI fire temperature, served as ordinary image tiles with no key.
"""
import pathlib
import re
import urllib.error
import urllib.request

import pytest

PAGE = pathlib.Path(__file__).resolve().parents[1] / "docs" / "index.html"
GIBS = ("https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/GOES-{sat}_ABI_FireTemp"
        "/default/GoogleMapsCompatible_Level7/{z}/{y}/{x}.png")


def test_page_has_keyless_satellite_layer():
    html = PAGE.read_text()
    assert "GOES-${sat}_ABI_FireTemp" in html
    assert "gibsPane" in html
    assert "Satellite fire layer (no key)" in html
    # Off by default: the product paints a grey field over the basemap.
    assert 'id="gibs" checked' not in html


def test_satellite_layer_needs_no_key():
    html = PAGE.read_text()
    # The layer must not carry a key, token or MAP_KEY parameter anywhere in its URL.
    gibs_urls = re.findall(r"gibs\.earthdata\.nasa\.gov[^`\"'\s]*", html)
    assert gibs_urls, "no GIBS URL found in the page"
    for url in gibs_urls:
        low = url.lower()
        assert "map_key" not in low and "apikey" not in low and "token" not in low


def test_firms_path_still_documents_its_key():
    # The keyed FIRMS path is still there and still labelled as needing a key.
    readme = (PAGE.parents[1] / "README.md").read_text()
    assert "FIRMS_MAP_KEY" in readme


@pytest.mark.parametrize("tile", [(4, 6, 4), (6, 26, 15)])
def test_gibs_tile_serves_png_without_key(tile):
    z, y, x = tile
    url = GIBS.format(sat="East", z=z, y=y, x=x)
    try:
        with urllib.request.urlopen(url, timeout=30) as response:
            assert response.status == 200
            assert response.headers["content-type"].startswith("image/png")
            assert len(response.read()) > 200
    except urllib.error.URLError as exc:  # pragma: no cover - offline machines
        pytest.skip(f"network unavailable: {exc}")
