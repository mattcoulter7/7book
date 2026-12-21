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


def lookup_places(latitude=None, longitude=None, directory=None, name=None, address=None, radius=75):
    root = Path(directory or os.getenv("PLACE_INDEX_DIRECTORY", "/place-index")).resolve()
    if not root.is_dir():
        return {"available": False, "matches": []}
    matches = {}
    available = False
    truncated = False
    releases = []
    has_point = latitude is not None and longitude is not None
    # Each region has an atomic manifest, with its previous successful index retained.
    manifests = sorted(root.glob("*.json"))
    if not has_point and len(manifests) > 16:
        truncated = True
        manifests = manifests[:16]
    for manifest in manifests:
        try:
            record = json.loads(manifest.read_text(encoding="utf-8"))
            west, south, east, north = record["bounds"]
            if has_point and not (south <= latitude <= north and west <= longitude <= east):
                continue
            if not has_point and not name:
                continue
        except (OSError, KeyError, TypeError, ValueError):
            continue
        for index_name in (record.get("current"), record.get("previous")):
            if not index_name:
                continue
            path = (root / index_name).resolve()
            if path.parent != root or not path.is_file():
                continue
            try:
                db = open_index(path)
                try:
                    columns = {row[0] for row in db.execute("DESCRIBE venues").fetchall()}
                    address_column = "address" if "address" in columns else "NULL::VARCHAR"
                    if has_point:
                        # Bounding-box prefilter in WGS84, followed by haversine metres.
                        lat_delta = radius / 110_500
                        lon_delta = min(180, lat_delta / max(0.001, math.cos(math.radians(latitude))))
                        rows = db.execute(f"""
                        SELECT id,label,latitude,longitude,source,kind,contained,address FROM (
                          SELECT id,label,latitude,longitude,source,kind,false AS contained,{address_column} AS address,
                            12742000 * asin(sqrt(least(1, pow(sin(radians(latitude-?)/2),2) +
                              cos(radians(?))*cos(radians(latitude))*pow(sin(radians(longitude-?)/2),2)))) AS distance
                          FROM venues WHERE latitude BETWEEN ? AND ?
                            AND (abs(longitude-?)<=? OR abs(longitude-?)>=360-?)
                          UNION ALL
                          SELECT id,label,latitude,longitude,source,kind,
                            ST_Contains(geometry,ST_Point(?,?)),NULL::VARCHAR,0 FROM sites
                          WHERE ? BETWEEN ymin AND ymax AND ? BETWEEN xmin AND xmax
                            AND ST_Contains(geometry,ST_Point(?,?))
                        ) WHERE distance<=? AND (? IS NULL OR contains(lower(label),lower(?)))
                          AND (? IS NULL OR contains(lower(address),lower(?))) ORDER BY contained DESC,distance,id LIMIT 13
                    """, [latitude, latitude, longitude, latitude-lat_delta, latitude+lat_delta,
                          longitude, lon_delta, longitude, lon_delta,
                          longitude, latitude, latitude, longitude, longitude, latitude, radius, name, name, address, address]).fetchall()
                    elif "address" in columns or not address:
                        rows = db.execute(f"""SELECT id,label,latitude,longitude,source,kind,false,{address_column} FROM venues
                          WHERE contains(lower(label),lower(?)) AND (? IS NULL OR contains(lower({address_column}),lower(?))) ORDER BY id LIMIT 13""", [name, address,address]).fetchall()
                    else:
                        rows = []
                finally:
                    db.close()
                available = True
                releases.append(index_name)
                truncated |= len(rows) > 12
                for row in rows[:12]:
                    item = dict(zip(("id", "label", "latitude", "longitude", "source", "kind", "contained", "address"), row))
                    if item["address"] is None:
                        del item["address"]
                    matches[(item["source"], item["id"])] = item
                break
            except (duckdb.Error, OSError):
                continue
    return {"available": available, "matches": list(matches.values())[:12], "truncated": truncated or len(matches) > 12, "releases": releases}
