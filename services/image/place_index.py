"""Read-only, regional public place lookups. No photo or owner records are written here."""

import json
import math
import os
from pathlib import Path

import duckdb


def open_index(path):
    db = duckdb.connect(str(path), read_only=True, config={"threads": "1", "memory_limit": "256MB"})
    db.execute("LOAD spatial")
    return db


def lookup_places(latitude, longitude, directory=None):
    root = Path(directory or os.getenv("PLACE_INDEX_DIRECTORY", "/place-index")).resolve()
    if not root.is_dir():
        return {"available": False, "matches": []}
    matches = {}
    available = False
    # Each region has an atomic manifest, with its previous successful index retained.
    for manifest in sorted(root.glob("*.json")):
        try:
            record = json.loads(manifest.read_text(encoding="utf-8"))
            west, south, east, north = record["bounds"]
            if not (south <= latitude <= north and west <= longitude <= east):
                continue
        except (OSError, KeyError, TypeError, ValueError):
            continue
        for name in (record.get("current"), record.get("previous")):
            if not name:
                continue
            path = (root / name).resolve()
            if path.parent != root or not path.is_file():
                continue
            try:
                db = open_index(path)
                try:
                    # Bounding-box prefilter in WGS84, followed by haversine metres.
                    lat_delta = 75 / 110_500
                    lon_delta = min(180, lat_delta / max(0.001, math.cos(math.radians(latitude))))
                    rows = db.execute("""
                        SELECT id,label,latitude,longitude,source,kind,contained FROM (
                          SELECT id,label,latitude,longitude,source,kind,false AS contained,
                            12742000 * asin(sqrt(least(1, pow(sin(radians(latitude-?)/2),2) +
                              cos(radians(?))*cos(radians(latitude))*pow(sin(radians(longitude-?)/2),2)))) AS distance
                          FROM venues WHERE latitude BETWEEN ? AND ?
                            AND (abs(longitude-?)<=? OR abs(longitude-?)>=360-?)
                          UNION ALL
                          SELECT id,label,latitude,longitude,source,kind,
                            ST_Contains(geometry,ST_Point(?,?)),0 FROM sites
                          WHERE ? BETWEEN ymin AND ymax AND ? BETWEEN xmin AND xmax
                            AND ST_Contains(geometry,ST_Point(?,?))
                        ) WHERE distance<=75 ORDER BY contained DESC,distance,id LIMIT 12
                    """, [latitude, latitude, longitude, latitude-lat_delta, latitude+lat_delta,
                          longitude, lon_delta, longitude, lon_delta,
                          longitude, latitude, latitude, longitude, longitude, latitude]).fetchall()
                finally:
                    db.close()
                available = True
                for row in rows:
                    item = dict(zip(("id", "label", "latitude", "longitude", "source", "kind", "contained"), row))
                    matches[(item["source"], item["id"])] = item
                break
            except (duckdb.Error, OSError):
                continue
    return {"available": available, "matches": list(matches.values())[:12]}
