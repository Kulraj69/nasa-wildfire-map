"""The GitHub Pages app must stay keyless, relative, and honest about its sources."""
import pathlib
import re

ROOT = pathlib.Path(__file__).resolve().parents[1]
PAGE = ROOT / "docs" / "index.html"
APP = ROOT / "docs" / "app.js"
CSS = ROOT / "docs" / "styles.css"

SECRET_PATTERNS = [
    re.compile(r"AKIA[0-9A-Z]{16}"),
    re.compile(r"ghp_[A-Za-z0-9]{20,}"),
    re.compile(r"github_pat_[A-Za-z0-9_]{20,}"),
    re.compile(r"sk_live_[A-Za-z0-9]+"),
    re.compile(r"-----BEGIN (?:RSA |OPENSSH )?PRIVATE KEY-----"),
    re.compile(r"MAP_KEY\s*=\s*['\"][A-Za-z0-9]{8,}"),
    re.compile(r"api[_-]?key['\"]?\s*[:=]\s*['\"][A-Za-z0-9_\-]{12,}"),
]


def test_page_contract():
    html = PAGE.read_text()
    assert 'href="styles.css"' in html
    assert 'src="app.js"' in html
    assert 'src="vendor/leaflet.js"' in html
    assert 'href="vendor/leaflet.css"' in html
    assert '"snapshot": "eonet_snapshot.json"' in html
    assert 'id="kpis"' in html
    assert 'id="detail"' in html
    assert 'id="hotState"' in html
    assert 'id="method"' in html
    assert "Satellite detections (no key)" in html
    assert "Satellite_VIIRS_Thermal_Hotspots_and_Fire_Activity" in html
    assert "unpkg.com" not in html
    assert not html.split("eonet_snapshot.json")[0].rstrip().endswith(("http://", "https://", "/"))


def test_app_reads_config_and_does_not_embed_a_key():
    script = APP.read_text()
    assert "wildfire-config" in script
    assert "FIRMS_MAP_KEY" not in script
    assert "No fabricated incidents" in script
    for pattern in SECRET_PATTERNS:
        assert pattern.search(script) is None


def test_no_secrets_in_project_sources():
    paths = [PAGE, APP, CSS, ROOT / "README.md", ROOT / "wildfire_map.py", ROOT / "docs" / "summary.json"]
    paths.extend((ROOT / "tests").glob("*.py"))
    for path in paths:
        text = path.read_text(errors="replace")
        for pattern in SECRET_PATTERNS:
            assert pattern.search(text) is None, f"{pattern.pattern} in {path.name}"
