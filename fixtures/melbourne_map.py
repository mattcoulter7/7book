"""Make the offline Melbourne fixture from Victorian Government and Natural Earth open data."""
import json
import urllib.parse
import urllib.request
from pathlib import Path

from shapely.geometry import box, mapping, shape

BOUNDS = (144.72, -38.08, 145.24, -37.62)
ROADS = "https://services-ap1.arcgis.com/P744lA0wf4LlBZ84/ArcGIS/rest/services/Vicmap_Transport/FeatureServer/1/query"
LAND = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v5.1.2/geojson/ne_10m_land.geojson"


def load(url):
    with urllib.request.urlopen(url, timeout=75) as response:
        return json.load(response)


def feature(geometry, kind, **extra):
    return {"type": "Feature", "geometry": mapping(geometry), "properties": {"kind": kind, **extra}}


def main():
    window = box(*BOUNDS)
    params = {
        "where": "class_code IN ('0','1','2','3')", "geometry": ",".join(map(str, BOUNDS)),
        "geometryType": "esriGeometryEnvelope", "inSR": 4326, "outSR": 4326, "f": "geojson",
        "outFields": "class_code,left_locality,right_locality", "geometryPrecision": 5,
        "maxAllowableOffset": 0.00015, "resultRecordCount": 2000,
    }
    roads = load(ROADS + "?" + urllib.parse.urlencode(params))
    if "features" not in roads:
        raise RuntimeError(str(roads)[:500])
    features = []
    for item in load(LAND)["features"]:
        geom = shape(item["geometry"])
        if geom.intersects(window):
            clipped = geom.intersection(window).simplify(0.0001, preserve_topology=True)
            if not clipped.is_empty:
                features.append(feature(clipped, "land"))
    names = {}
    for item in roads["features"]:
        if not item.get("geometry"):
            continue
        geom = shape(item["geometry"]).intersection(window).simplify(0.00015, preserve_topology=True)
        if geom.is_empty:
            continue
        properties = item["properties"]
        features.append(feature(geom, "road", route=str(properties.get("class_code", ""))))
        for key in ["left_locality", "right_locality"]:
            name = properties.get(key)
            if name and name != "UNNAMED":
                names.setdefault(name.title(), []).append(geom.centroid)
    for name, points in sorted(names.items()):
        if len(points) >= 6:
            from shapely.geometry import MultiPoint
            features.append(feature(MultiPoint(points).centroid, "place", name=name))
    if sum(item["properties"]["kind"] == "road" for item in features) < 30:
        raise RuntimeError("Melbourne extract did not contain enough roads.")
    version = "melbourne-vicmap-2026-12-10-ne5.1.2"
    target = Path("packages/book/data/melbourne.geojson.json")
    target.parent.mkdir(exist_ok=True, parents=True)
    target.write_text(json.dumps({"type": "FeatureCollection", "version": version, "bounds": BOUNDS,
                                  "features": features}, separators=(",", ":")), encoding="utf-8")
    print(len(features), len(names), target.stat().st_size)


if __name__ == "__main__":
    main()
