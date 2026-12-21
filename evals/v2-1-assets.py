"""Authorised synthetic photos and local public-directory fixture for v2.1."""
import sys
from pathlib import Path

import duckdb
from PIL import Image, ImageDraw, TiffImagePlugin

from scripts.build_place_index import build

root = Path(sys.argv[1])
root.mkdir(parents=True, exist_ok=True)
if not (root / "market-1.duckdb").exists():
    db = duckdb.connect()
    db.execute("LOAD spatial")
    db.execute("""CREATE TABLE fixtures AS SELECT
      id,struct_pack("primary":=label) AS names,struct_pack("primary":='shop') AS taxonomy,
      struct_pack(xmin:=longitude,ymin:=latitude,xmax:=longitude,ymax:=latitude) AS bbox,
      ST_Point(longitude,latitude) AS geometry,[struct_pack(dataset:='synthetic fixture',license:='CC0')] AS sources,address
      FROM (VALUES ('A','Tenant A',-37.8,145.0000,'2 Market Street'),
      ('B','Tenant B',-37.8,145.0001,'3 Market Street'),('C','Market Bakery',-37.8,145.0002,'4 Market Street'),
      ('D','Tenant D',-37.8,145.0003,'5 Market Street'),('E','Tenant E',-37.8,145.0004,'6 Market Street'),
      ('F','Tenant F',-37.8,145.0005,'7 Market Street'),('G','Market Bakery',-37.8,145.009,'8 Elsewhere Street'),
      ('H','Market Bakery',-37.8,145.019,'9 Far Street')) AS v(id,label,latitude,longitude,address)""")
    parquet = root / "market.parquet"
    db.execute("COPY fixtures TO ? (FORMAT PARQUET)", [str(parquet)])
    db.close()
    build(str(parquet), root, "market", "1", [144.9, -37.9, 145.1, -37.7])

from services.image.place_index import lookup_places
assert {v["id"] for v in lookup_places(-37.8,145,root,radius=100)["matches"]} == set("ABCDEF")
assert [v["id"] for v in lookup_places(-37.8,145,root,name="Market Bakery",radius=100)["matches"]] == ["C"]
assert [v["id"] for v in lookup_places(directory=root,name="Market Bak",address="4 Market Street")["matches"]] == ["C"]

R = TiffImagePlugin.IFDRational
photos = root / "photos"
photos.mkdir(exist_ok=True)
for index, (clock, latitude, label) in enumerate([
    ("11:30:00", -37.81, "Morning lookout"), ("12:04:00", -37.8, "Market arrival"),
    ("12:15:00", None, "Market Bakery"), ("12:20:00", None, "A walk"),
    ("12:30:00", None, "A meal"), ("12:35:00", None, "Later visit"),
]):
    image = Image.new("RGB", (2400,1800) if index%2==0 else (1800,2400), ["#b4cfda","#e7c19e","#d4ac7d","#b7c98a","#efcbe3","#b3a2cb"][index])
    draw = ImageDraw.Draw(image)
    draw.rectangle((140,160,image.width-140,image.height-160),outline="#392440",width=35)
    draw.rectangle((280,350,image.width-280,650),fill="#f8e8a6",outline="#392440",width=15)
    draw.text((320,420),label,fill="#392440",font_size=76)
    draw.rectangle((image.width//2-220,800,image.width//2+220,image.height-180),fill="#527f82",outline="#392440",width=20)
    exif = Image.Exif()
    exif[34665] = {36867: "2025:02:01 "+clock,36881:"+11:00",42033:"fixture-camera-one"}
    if latitude is not None:
        minute = 48 if latitude == -37.8 else 48.6
        exif[34853] = {1:"S",2:(R(37),R(round(minute*10),10),R(0)),3:"E",4:(R(145),R(0),R(0))}
    image.save(photos / f"photo-{index}.jpg",quality=93,exif=exif)
print(root)
