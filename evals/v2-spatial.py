"""Deterministic GeoParquet build and spatial lookup contract."""
import json
from pathlib import Path
from uuid import uuid4
import duckdb
from scripts.build_place_index import build
from services.image.place_index import lookup_places

root = Path(".local/v2-spatial-evidence") / uuid4().hex
root.mkdir(parents=True)
db = duckdb.connect()
db.execute("LOAD spatial")
source = root / "fixture.parquet"
sites = root / "sites.parquet"
db.execute("""
    CREATE TABLE fixture AS SELECT * FROM (
      SELECT 'near' AS id,struct_pack("primary":='Museum') AS names,struct_pack("primary":='museum') AS taxonomy,
        struct_pack(xmin:=145.0006,ymin:=-37.8,xmax:=145.0006,ymax:=-37.8) AS bbox,
        ST_Point(145.0006,-37.8) AS geometry,[struct_pack(dataset:='fixture',license:='CC0')] AS sources
      UNION ALL SELECT 'far',struct_pack("primary":='Outside'),struct_pack("primary":='museum'),
        struct_pack(xmin:=145.002,ymin:=-37.8,xmax:=145.002,ymax:=-37.8),
        ST_Point(145.002,-37.8),[struct_pack(dataset:='fixture',license:='CC0')]
    )
""")
db.execute("COPY fixture TO ? (FORMAT PARQUET)", [str(source)])
db.execute("""CREATE TABLE footprint AS SELECT 'park' AS id,'Park' AS name,
  ST_GeomFromText('POLYGON ((144.99 -37.81, 145.01 -37.81, 145.01 -37.79, 144.99 -37.79, 144.99 -37.81))') AS geometry""")
db.execute("COPY footprint TO ? (FORMAT PARQUET)", [str(sites)])
index = root / "index"
build(str(source), index, "test", "1", [144.9,-37.9,145.1,-37.7], str(sites))
result = lookup_places(-37.8,145,index)
assert result["available"] and {m["id"] for m in result["matches"]} == {"near","park"}, result
assert next(m for m in result["matches"] if m["id"] == "park")["contained"]
assert not lookup_places(-33,151,index)["available"]
build(str(source), index, "test", "2", [144.9,-37.9,145.1,-37.7], str(sites))
(index / "test-2.duckdb").write_bytes(b"invalid fixture index")
assert lookup_places(-37.8,145,index) == result
print(json.dumps({"result": result, "fallback": True, "index": str(index)}))
