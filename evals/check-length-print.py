"""Verify the physical files of a planned edition against its actual scene."""

import json
import sys
from contextlib import closing
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile

import pikepdf
import pypdfium2
from PIL import Image, ImageChops


folder = Path(sys.argv[1])
scene = json.loads((folder / "scene.json").read_text(encoding="utf-8"))
width, height = scene["width"], scene["height"]
pages = scene["pages"]
count = len(pages)
dimensions = (int(width * 300 / 72), int(height * 300 / 72))


def check_trim(page):
    x, y, right, top = list(page.mediabox)
    assert x == y == 0 and abs(float(right) - width) < .001 and abs(float(top) - height) < .001


with pikepdf.Pdf.open(folder / "book.pdf") as pdf:
    assert len(pdf.pages) == count
    assert pdf.Root.PageLayout == pikepdf.Name("/TwoPageLeft" if pages[0]["side"] == "left" else "/TwoPageRight")
    for page in pdf.pages:
        check_trim(page)
        assert page.Resources.XObject


with (pypdfium2.PdfDocument(folder / "book.pdf") as document,
      ZipFile(folder / "pages.zip") as archive,
      ZipFile(folder / "page-images.zip") as images):
    assert set(archive.namelist()) == {f"page-{i}.{suffix}" for i in range(1, count + 1) for suffix in ("pdf", "png")}
    assert images.namelist() == [f"page-{i:04d}.jpg" for i in range(1, count + 1)]
    for i, expected in enumerate(pages, 1):
        assert expected["number"] == i
        assert len(expected["frames"]) > 0
        for suffix in ("pdf", "png"):
            name = f"page-{i}.{suffix}"
            assert archive.read(name) == (folder / name).read_bytes()
        with pikepdf.Pdf.open(folder / f"page-{i}.pdf") as pdf:
            assert len(pdf.pages) == 1
            check_trim(pdf.pages[0])
        with Image.open(folder / f"page-{i}.png") as png:
            assert png.size == dimensions
            assert all(abs(dpi - 300) < .01 for dpi in png.info["dpi"])
            with closing(document[i - 1]) as leaf, closing(leaf.render(scale=300 / 72)) as bitmap:
                actual = bitmap.to_pil().crop((0, 0, *dimensions)).convert("RGB")
                assert ImageChops.difference(actual, png.convert("RGB")).getbbox() is None
            with pypdfium2.PdfDocument(folder / f"page-{i}.pdf") as individual:
                with closing(individual[0]) as leaf, closing(leaf.render(scale=300 / 72)) as bitmap:
                    actual = bitmap.to_pil().crop((0, 0, *dimensions)).convert("RGB")
                    assert ImageChops.difference(actual, png.convert("RGB")).getbbox() is None
        jpg = f"page-{i:04d}.jpg"
        assert images.getinfo(jpg).file_size <= 4_000_000
        with Image.open(BytesIO(images.read(jpg))) as image:
            assert image.size == dimensions and image.info["dpi"] == (300, 300)

print(f"{folder.name}: verified {count} physical pages, facing sides, full PDF/individual page raster parity and 300 DPI downloads")
