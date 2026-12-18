"""Check the files emitted by the production PDF and PNG assembly script."""

import os
import sys
from pathlib import Path
from io import BytesIO
from zipfile import ZipFile

import pikepdf
from PIL import Image


folder = Path(sys.argv[1])
width = float(os.environ["SEVEN_PDF_WIDTH"])
height = float(os.environ["SEVEN_PDF_HEIGHT"])
count = int(os.environ["SEVEN_PDF_PAGES"])


def check_trim(page):
    x, y, right, top = list(page.mediabox)
    assert x == 0 and y == 0 and abs(float(right) - width) < .001 and abs(float(top) - height) < .001


with pikepdf.Pdf.open(folder / "book.pdf") as pdf:
    assert len(pdf.pages) == count
    assert pdf.Root.PageLayout == pikepdf.Name("/TwoPageRight")
    assert pdf.pages[0].Resources.Font
    assert pdf.pages[0].Resources.XObject
    for page in pdf.pages:
        check_trim(page)

with ZipFile(folder / "pages.zip") as archive:
    assert set(archive.namelist()) == {f"page-{index}.{kind}" for index in range(1, count + 1) for kind in ("png", "pdf")}

with ZipFile(folder / "page-images.zip") as images:
    assert images.namelist() == [f"page-{index:04d}.jpg" for index in range(1, count + 1)]
    for item in images.infolist():
        assert item.file_size <= 4_000_000
        with Image.open(BytesIO(images.read(item))) as image:
            assert image.size == (int(width * 300 / 72), int(height * 300 / 72))
            assert image.info["dpi"] == (300, 300)

for index in range(1, count + 1):
    with pikepdf.Pdf.open(folder / f"page-{index}.pdf") as pdf:
        assert len(pdf.pages) == 1
        check_trim(pdf.pages[0])
    with Image.open(folder / f"page-{index}.png") as image:
        assert image.size == (int(width * 300 / 72), int(height * 300 / 72))
        assert all(abs(dpi - 300) < .01 for dpi in image.info["dpi"])
        if index == count:
            for x, y in [(0, 0), (image.width - 1, 0), (0, image.height - 1), (image.width - 1, image.height - 1)]:
                pixel = image.getpixel((x, y))
                assert all(abs(actual - expected) < 3 for actual, expected in zip(pixel, (132, 55, 93))), (x, y, pixel)

print("verified physical PDF size, page order, PNG resolution and edge coverage")

if "SEVEN_TEST_PANORAMA" in os.environ:
    left = int(os.environ["SEVEN_TEST_PANORAMA"])
    with Image.open(folder / f"page-{left}.png") as a, Image.open(folder / f"page-{left + 1}.png") as b:
        for y in [0, a.height // 2, a.height - 1]:
            assert max(abs(l - r) for l, r in zip(a.getpixel((0, y)), (23, 79, 178))) <= 5
            assert max(abs(l - r) for l, r in zip(b.getpixel((b.width - 1, y)), (226, 88, 49))) <= 5
            assert max(abs(l - r) for l, r in zip(a.getpixel((a.width - 1, y)), b.getpixel((0, y)))) <= 5
    print("verified panorama colours at the page edges and across the facing seam")

if "SEVEN_TEST_MAP" in os.environ:
    left = int(os.environ["SEVEN_TEST_MAP"])
    with Image.open(folder / f"page-{left}.png") as a, Image.open(folder / f"page-{left + 1}.png") as b:
        for image in [a, b]:
            for x, y in [(0, 0), (image.width - 1, 0), (0, image.height - 1), (image.width - 1, image.height - 1)]:
                assert min(max(abs(l - r) for l, r in zip(image.getpixel((x, y)), color))
                           for color in [(169, 224, 230), (240, 234, 222)]) <= 5
        matches = 0
        for fraction in [.1, .25, .5, .75, .9]:
            y = int(a.height * fraction)
            if max(abs(l - r) for l, r in zip(a.getpixel((a.width - 1, y)), b.getpixel((0, y)))) <= 5:
                matches += 1
        assert matches >= 4
    print("verified full-bleed map colours across the facing seam and trim")

if "SEVEN_TEST_FULL_PAGE" in os.environ:
    number = int(os.environ["SEVEN_TEST_FULL_PAGE"])
    with Image.open(folder / f"page-{number}.png") as photo:
        for y in [0, photo.height // 2, photo.height - 1]:
            assert max(abs(l - r) for l, r in zip(photo.getpixel((0, y)), (23, 79, 178))) <= 5
            assert max(abs(l - r) for l, r in zip(photo.getpixel((photo.width - 1, y)), (226, 88, 49))) <= 5
    print("verified ordinary single-photo print reaches the entire trim")
