"""Add prescribed synthetic capture facts to the embedded JPEG test photographs.

The compressed raster bytes are retained exactly. Only an EXIF APP1 segment is
inserted, and the decoded RGB pixels are checked before and after the edit.
"""

import json
import sys
from io import BytesIO
from pathlib import Path

from PIL import Image, TiffImagePlugin


def gps_parts(value):
    absolute = abs(value)
    degrees = int(absolute)
    minutes = int((absolute - degrees) * 60)
    seconds = round(((absolute - degrees) * 60 - minutes) * 60 * 1000)
    rational = TiffImagePlugin.IFDRational
    return (rational(degrees, 1), rational(minutes, 1), rational(seconds, 1000))


for photo in json.loads(Path(sys.argv[1]).read_text(encoding="utf-8")):
    original = Path(photo["sourcePath"]).read_bytes()
    assert original[:2] == b"\xff\xd8"
    with Image.open(BytesIO(original)) as source:
        assert source.format == "JPEG" and not source.getexif(), "Reference JPEG unexpectedly contains EXIF"
        pixels = source.convert("RGB").tobytes()
        dimensions = source.size

    exif = Image.Exif()
    exif[34665] = {36867: f'{photo["day"].replace("-", ":")} {photo["time"]}', 36881: photo["offset"]}
    latitude, longitude = photo["point"]["latitude"], photo["point"]["longitude"]
    exif[34853] = {
        1: "S" if latitude < 0 else "N", 2: gps_parts(latitude),
        3: "W" if longitude < 0 else "E", 4: gps_parts(longitude),
    }
    payload = exif.tobytes()
    segment = b"\xff\xe1" + (len(payload) + 2).to_bytes(2, "big") + payload
    prepared = original[:2] + segment + original[2:]
    Path(photo["path"]).write_bytes(prepared)
    with Image.open(BytesIO(prepared)) as result:
        assert result.size == dimensions and result.convert("RGB").tobytes() == pixels
        assert result.getexif().get_ifd(34665)[36867] == exif[34665][36867]
        assert result.getexif().get_ifd(34853)[1] == exif[34853][1]
