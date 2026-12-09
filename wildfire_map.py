"""Wildfire map from NASA open data.

Preferred source: NASA FIRMS VIIRS active-fire detections (free MAP_KEY: https://firms.modaps.eosdis.nasa.gov/api/map_key/).
Fallback with no key: NASA EONET open wildfire events (fewer, curated points).

Usage: FIRMS_MAP_KEY=xxx python wildfire_map.py [--days 2] [--out docs]
"""
import argparse, collections, io, json, os
from pathlib import Path

import folium
import pandas as pd
import requests
from folium.plugins import HeatMap

EONET = "https://eonet.gsfc.nasa.gov/api/v3/events"
FIRMS = "https://firms.modaps.eosdis.nasa.gov/api/area/csv/{key}/VIIRS_SNPP_NRT/world/{days}"


def fetch_eonet(limit=500) -> list[dict]:
    r = requests.get(EONET, params=dict(category="wildfires", status="open", limit=limit), timeout=60)
    r.raise_for_status()
    return r.json()["events"]


def eonet_points(events: list[dict]) -> list[dict]:
    """Latest Point geometry of each event. Polygon-only events are skipped."""
    pts = []
    for e in events:
        geoms = [g for g in e.get("geometry", []) if g.get("type") == "Point"]
        if not geoms:
            continue
        g = geoms[-1]; lon, lat = g["coordinates"]
        pts.append(dict(title=e["title"], date=g["date"][:10], lat=lat, lon=lon))
    return pts


def fetch_firms(key: str, days: int) -> pd.DataFrame:
    r = requests.get(FIRMS.format(key=key, days=days), timeout=120); r.raise_for_status()
    return pd.read_csv(io.StringIO(r.text))


def firms_filter(df: pd.DataFrame) -> pd.DataFrame:
    """Keep nominal and high confidence VIIRS detections (drops low-confidence noise)."""
    return df[df["confidence"].isin(["n", "h"])].copy()


def hotspots(df: pd.DataFrame, n=10) -> list[dict]:
    g = df.assign(lat=df.latitude.round(0), lon=df.longitude.round(0)).groupby(["lat", "lon"]).size()
    return [dict(lat=float(a), lon=float(b), detections=int(c)) for (a, b), c in g.sort_values(ascending=False).head(n).items()]


def build_map(points=None, firms_df=None) -> folium.Map:
    m = folium.Map(location=[20, 0], zoom_start=2, tiles="OpenStreetMap")
    if firms_df is not None:
        HeatMap(firms_df[["latitude", "longitude", "frp"]].values.tolist(), radius=6, blur=8).add_to(m)
    for p in points or []:
        folium.CircleMarker([p["lat"], p["lon"]], radius=5, color="#ff6a00", fill=True,
                            popup=f"{p['title']} ({p['date']})").add_to(m)
    return m


def region_counts(points: list[dict]) -> dict:
    c = collections.Counter(p["title"].split(",")[-1].strip() for p in points)
    return dict(c.most_common(8))


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--days", type=int, default=2, help="FIRMS window, 1-10")
    ap.add_argument("--out", default="docs")
    ap.add_argument("--from-file", help="saved EONET events JSON (offline mode)")
    a = ap.parse_args(argv)
    key = os.environ.get("FIRMS_MAP_KEY")
    out = Path(a.out); out.mkdir(exist_ok=True)
    if a.from_file:
        pts = eonet_points(json.load(open(a.from_file))); m = build_map(points=pts); src = "NASA EONET (saved)"
        stats = dict(events=len(pts), top=region_counts(pts))
    elif key:
        df = firms_filter(fetch_firms(key, a.days)); m = build_map(firms_df=df); src = "NASA FIRMS VIIRS"
        stats = dict(detections=len(df), hotspots=hotspots(df))
    else:
        pts = eonet_points(fetch_eonet()); m = build_map(points=pts); src = "NASA EONET (no FIRMS key set)"
        stats = dict(events=len(pts), top=region_counts(pts))
    m.save(out / "index.html")
    summary = dict(source=src, **stats)
    (out / "summary.json").write_text(json.dumps(summary, indent=1)); print(json.dumps(summary))
    return summary


if __name__ == "__main__":
    main()
