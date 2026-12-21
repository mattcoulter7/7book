"""Build a public regional Overture Places index from a GeoParquet release.

Optional OSM sites must be independently licensed GeoParquet with id, name and
geometry columns. This build consumes only public files and publishes a manifest
after validating the new index. A prior manifest target remains available.
"""
import argparse
import json
import os
import re
from pathlib import Path

import duckdb


def build(source, output, region, version, bounds, sites=None):
    if not re.fullmatch(r"[a-zA-Z0-9_.-]+", region) or not re.fullmatch(r"[a-zA-Z0-9_.-]+", version):
        raise ValueError("Region and version must be filename-safe")
    west, south, east, north = bounds
    if not (-180 <= west < east <= 180 and -90 <= south < north <= 90):
        raise ValueError("Expected west, south, east, north")
    root = Path(output).resolve()
    root.mkdir(parents=True, exist_ok=True)
    filename = f"{region}-{version}.duckdb"
    destination = root / filename
    if destination.exists():
        raise FileExistsError(destination)
    temporary = root / f".{filename}.building"
    if temporary.exists():
        raise FileExistsError(temporary)
    db = duckdb.connect(str(temporary), config={"threads": "2"})
    try:
        db.execute("LOAD spatial")
        if source.startswith("s3://") or source.startswith("https://"):
            db.execute("LOAD httpfs")
            db.execute("SET s3_region='us-west-2'")
        db.execute("CREATE TABLE venues(id VARCHAR, label VARCHAR, latitude DOUBLE, longitude DOUBLE, category VARCHAR, source VARCHAR, kind VARCHAR, license_metadata JSON,address VARCHAR)")
        columns = {row[0] for row in db.execute("DESCRIBE SELECT * FROM read_parquet(?)", [source]).fetchall()}
        category = 'taxonomy."primary"' if "taxonomy" in columns else 'categories."primary"'
        address = "CAST(address AS VARCHAR)" if "address" in columns else "json_extract_string(to_json(addresses),'$[0].freeform')" if "addresses" in columns else "NULL"
        db.execute(f"""
            INSERT INTO venues SELECT id,names."primary",ST_Y(geometry),ST_X(geometry),{category},
              'overture','venue',to_json(sources),{address}
            FROM read_parquet(?) WHERE bbox.xmin BETWEEN ? AND ? AND bbox.ymin BETWEEN ? AND ?
              AND names."primary" IS NOT NULL AND length(names."primary")>0 AND ST_GeometryType(geometry)='POINT'
        """, [source, west, east, south, north])
        db.execute("CREATE INDEX venue_bounds ON venues(latitude,longitude)")
        db.execute("CREATE UNIQUE INDEX venue_identity ON venues(id)")
        db.execute("CREATE TABLE sites(id VARCHAR,label VARCHAR,latitude DOUBLE,longitude DOUBLE,source VARCHAR,kind VARCHAR,geometry GEOMETRY,xmin DOUBLE,ymin DOUBLE,xmax DOUBLE,ymax DOUBLE,license_metadata JSON)")
        if sites:
            db.execute("""
                INSERT INTO sites SELECT id,name,ST_Y(ST_PointOnSurface(geometry)),ST_X(ST_PointOnSurface(geometry)),
                  'osm','site',geometry,ST_XMin(geometry),ST_YMin(geometry),ST_XMax(geometry),ST_YMax(geometry),
                  json_object('license','ODbL-1.0','attribution','© OpenStreetMap contributors')
                FROM read_parquet(?) WHERE name IS NOT NULL AND ST_IsValid(geometry)
                  AND ST_XMax(geometry)>=? AND ST_XMin(geometry)<=? AND ST_YMax(geometry)>=? AND ST_YMin(geometry)<=?
                  AND ST_GeometryType(geometry) IN ('POLYGON','MULTIPOLYGON')
            """, [sites, west, east, south, north])
        db.execute("CREATE INDEX site_bounds ON sites(xmin,ymin,xmax,ymax)")
        db.execute("CREATE INDEX site_geometry ON sites USING RTREE(geometry)")
        count = db.execute("SELECT count(*) FROM venues").fetchone()[0]
        if not count:
            raise ValueError("Regional extract contains no named places")
        if db.execute("SELECT count(*) FROM venues WHERE abs(latitude)>90 OR abs(longitude)>180 OR id IS NULL").fetchone()[0]:
            raise ValueError("Invalid coordinates or identifiers")
        db.execute("CHECKPOINT")
    finally:
        db.close()
    os.replace(temporary, destination)
    manifest = root / f"{region}.json"
    previous = json.loads(manifest.read_text(encoding="utf-8")).get("current") if manifest.exists() else None
    new_manifest = root / f".{region}.json.tmp"
    new_manifest.write_text(json.dumps({"version": version, "bounds": bounds, "current": filename, "previous": previous,
        "places": count, "attribution": ["Overture Maps Foundation", "© OpenStreetMap contributors"] if sites else ["Overture Maps Foundation"]}),
        encoding="utf-8")
    os.replace(new_manifest, manifest)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--region", required=True)
    parser.add_argument("--version", required=True)
    parser.add_argument("--bounds", type=float, nargs=4, required=True)
    parser.add_argument("--sites")
    args = parser.parse_args()
    build(args.source, args.output, args.region, args.version, args.bounds, args.sites)
