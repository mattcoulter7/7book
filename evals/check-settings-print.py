"""Verify actual renderer artifacts against their saved production scenes."""

import hashlib
import json
import sys
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile

import pikepdf
import pypdfium2
from PIL import Image


root = Path(sys.argv[1])
evidence = json.loads((root / "evidence.json").read_text(encoding="utf-8"))
owner = evidence["owner"]
scale = 300 / 72
colors = {}


def sha(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def same_trim(page, width, height):
    x, y, w, h = list(page.mediabox)
    assert x == y == 0 and abs(float(w) - width) < .001 and abs(float(h) - height) < .001


def pixels_for(asset):
    if asset not in colors:
        files = list((root / "derivatives" / owner / asset).glob("v*/print.jpg"))
        assert len(files) == 1
        with Image.open(files[0]) as image:
            colors[asset] = image.convert("RGB")
    return colors[asset]


def difference(a, b):
    return max(abs(int(one) - int(other)) for one, other in zip(a, b))


def actual_pixels(page, image, frame):
    source = pixels_for(frame["asset"])
    crop = frame["crop"]
    checks = []
    for fx in (.23, .5, .77):
        for fy in (.23, .5, .77):
            x, y = frame["x"] + frame["w"] * fx, frame["y"] + frame["h"] * fy
            if any(rect["x"] <= x <= rect["x"] + rect["w"] and rect["y"] <= y <= rect["y"] + rect["h"]
                   for rect in page.get("overlays", [])):
                continue
            sx = min(source.width - 1, int((crop["x"] + crop["w"] * fx) * source.width / frame["width"]))
            sy = min(source.height - 1, int((crop["y"] + crop["h"] * fy) * source.height / frame["height"]))
            px, py = min(image.width - 1, int(x * scale)), min(image.height - 1, int(y * scale))
            checks.append(difference(source.getpixel((sx, sy)), image.getpixel((px, py))) <= 30)
    assert len(checks) >= 3 and sum(checks) >= len(checks) * .7, (frame["asset"], page["number"], checks)


for export in evidence["exports"]:
    directory = root / export["key"]
    scene = export["scene"]
    width, height = scene["width"], scene["height"]
    count = len(scene["pages"])
    expected_size = (int(width * scale), int(height * scale))
    assert sha(directory / "book.pdf") == export["pdfSha"]
    assert sha(directory / "pages.zip") == export["archiveSha"]
    assert sha(directory / "page-images.zip") == export["imagesSha"]
    with pikepdf.Pdf.open(directory / "book.pdf") as book:
        assert len(book.pages) == count
        for page in book.pages:
            same_trim(page, width, height)
    with ZipFile(directory / "pages.zip") as pages, ZipFile(directory / "page-images.zip") as images:
        assert set(pages.namelist()) == {f"page-{number}.{kind}" for number in range(1, count + 1) for kind in ("png", "pdf")}
        assert images.namelist() == [f"page-{number:04d}.jpg" for number in range(1, count + 1)]
        for page in scene["pages"]:
            number = page["number"]
            with pikepdf.Pdf.open(BytesIO(pages.read(f"page-{number}.pdf"))) as one:
                assert len(one.pages) == 1
                same_trim(one.pages[0], width, height)
            with Image.open(BytesIO(pages.read(f"page-{number}.png"))) as png, Image.open(BytesIO(images.read(f"page-{number:04d}.jpg"))) as jpg:
                assert png.size == jpg.size == expected_size
                assert jpg.info["dpi"] == (300, 300)
                png = png.convert("RGB")
                jpg = jpg.convert("RGB")
                assert difference(png.getpixel((png.width // 2, png.height // 2)), jpg.getpixel((jpg.width // 2, jpg.height // 2))) <= 30
                if page.get("memory") or page["label"] == "Title":
                    for frame in page["frames"]:
                        actual_pixels(page, png, frame)
    with pypdfium2.PdfDocument(directory / "book.pdf") as pdf:
        for page in scene["pages"]:
            if not any(line["text"] == "Market" for line in page["text"]):
                continue
            text = pdf[page["number"] - 1].get_textpage().get_text_range()
            assert "Market" in text, "Printable place caption missing"
    print(f'{export["label"]}: verified {count} PDF/PNG/JPEG pages, {width:.3f} × {height:.3f}pt, frame/crop pixels and immutable bytes')

by_label = {entry["label"]: entry for entry in evidence["exports"]}
assert by_label["before-crop"]["pdfSha"] != by_label["after-crop"]["pdfSha"]
assert len(by_label) == len(evidence["exports"])
print(f"Verified {len(by_label)} real rendered editions")
