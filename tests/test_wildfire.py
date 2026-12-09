import json, pathlib, sys
import pandas as pd
sys.path.insert(0, str(pathlib.Path(__file__).parent.parent))
import wildfire_map as w

SAMPLE = pathlib.Path(__file__).parent.parent / "data" / "eonet_events.json"


def ev(title, geoms):
    return {"title": title, "geometry": geoms}


def test_eonet_points_uses_latest_point_and_skips_polygons():
    events = [
        ev("Fire A, Oregon", [{"type": "Point", "date": "2026-12-01T00:00:00Z", "coordinates": [-120, 44]},
                              {"type": "Point", "date": "2026-12-05T00:00:00Z", "coordinates": [-121, 45]}]),
        ev("Fire B, Texas", [{"type": "Polygon", "date": "2026-12-01T00:00:00Z", "coordinates": [[[0, 0]]]}]),
        ev("Fire C", []),
    ]
    pts = w.eonet_points(events)
    assert len(pts) == 1 and pts[0]["lat"] == 45 and pts[0]["lon"] == -121 and pts[0]["date"] == "2026-12-05"


def test_firms_filter_drops_low_confidence():
    df = pd.DataFrame(dict(latitude=[1, 2, 3], longitude=[1, 2, 3], frp=[1, 2, 3], confidence=["l", "n", "h"]))
    assert list(w.firms_filter(df).latitude) == [2, 3]


def test_hotspots_ranks_cells():
    df = pd.DataFrame(dict(latitude=[10.1, 10.2, 10.3, 50.0], longitude=[20.1, 20.2, 19.9, 5.0]))
    top = w.hotspots(df, n=2)
    assert top[0] == dict(lat=10.0, lon=20.0, detections=3)


def test_region_counts():
    pts = [dict(title="X, Oregon"), dict(title="Y, Oregon"), dict(title="Z, Texas")]
    assert w.region_counts(pts) == {"Oregon": 2, "Texas": 1}


def test_real_sample_and_offline_cli(tmp_path):
    s = w.main(["--from-file", str(SAMPLE), "--out", str(tmp_path)])
    assert s["events"] > 50
    assert "leaflet" in (tmp_path / "index.html").read_text().lower()
