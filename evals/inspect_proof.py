"""Inspect actual PDF geometry, image objects, text, and embedded fonts."""

import argparse
import json
import unicodedata
from contextlib import closing
from pathlib import Path

import pikepdf
import pypdfium2
from PIL import Image, ImageChops, ImageOps, ImageStat


def inspect(root: Path):
    file = root / "book.pdf"
    scene = json.loads((root / "scene.json").read_text(encoding="utf-8"))["scene"]
    image_sizes = set()
    embedded_fonts = set()
    preview_differences = []
    thumbnails = []
    dimensions = [0, 0, 720, 576]
    with (pikepdf.Pdf.open(file) as pdf, pypdfium2.PdfDocument(file) as rasterizer,
          Image.open(root / "preview.png") as screenshot):
        assert len(pdf.pages) == len(rasterizer) == len(scene["pages"])
        width, height = dimensions[2:]
        assert screenshot.size == (2 * width, (len(scene["pages"]) + 2) // 2 * height), screenshot.size
        comparison_size = (width // 2, height // 2)
        for index, (page, expected) in enumerate(zip(pdf.pages, scene["pages"], strict=True)):
            assert list(page.mediabox) == list(page.cropbox) == dimensions, (index + 1, page.mediabox, page.cropbox)
            images = {(int(image.Width), int(image.Height)) for image in page.images.values()}
            expected_sizes = {(frame["width"], frame["height"]) for frame in expected["frames"]}
            assert expected_sizes <= images, (index + 1, expected_sizes, images)
            image_sizes.update(images)
            for _, font in page.Resources.get("/Font", {}).items():
                definition = font.DescendantFonts[0] if "/DescendantFonts" in font else font
                descriptor = definition.get("/FontDescriptor", {})
                assert any(key in descriptor for key in ("/FontFile", "/FontFile2", "/FontFile3")), font.BaseFont
                embedded_fonts.add(str(font.BaseFont).split("+")[-1])
            with closing(rasterizer[index]) as raster_page, closing(raster_page.get_textpage()) as textpage:
                text = " ".join(unicodedata.normalize("NFC", textpage.get_text_range()).split())
                for line in expected["text"]:
                    assert " ".join(unicodedata.normalize("NFC", line["text"]).split()) in text, (index + 1, line["text"], text)
                with closing(raster_page.render(scale=1)) as bitmap:
                    rendered = bitmap.to_pil().convert("RGB")
                    rendered.save(root / f"page-{index + 1:02}.png")
                    thumbnails.append(ImageOps.contain(rendered, (300, 240), Image.Resampling.LANCZOS))
                    row, column = divmod(index + 1, 2)
                    x, y = column * width, row * height
                    preview = screenshot.crop((x, y, x + width, y + height)).convert("RGB")
                    # Average across pixel edges so that different rasterizers can be compared.
                    preview_comparison = preview.resize(comparison_size, Image.Resampling.LANCZOS)
                    rendered_comparison = rendered.resize(comparison_size, Image.Resampling.LANCZOS)
                    comparison = ImageChops.difference(preview_comparison, rendered_comparison)
                    difference = max(ImageStat.Stat(comparison).mean)
                    assert difference < 3, (index + 1, difference)
                    preview_differences.append(round(difference, 3))
    assert any("TitanOne" in font or "Fraunces" in font for font in embedded_fonts), embedded_fonts
    assert any("DMSans" in font for font in embedded_fonts), embedded_fonts
    contact = Image.new("RGB", (4 * 308 + 8, ((len(thumbnails) + 4) // 4) * 248 + 8), "#ded5d2")
    for index, thumbnail in enumerate(thumbnails, start=1):
        row, column = divmod(index, 4)
        contact.paste(thumbnail, (8 + column * 308, 8 + row * 248))
    contact.save(root / "contact.png")
    print(json.dumps({"pages": len(scene["pages"]), "points": dimensions[2:], "embeddedFonts": sorted(embedded_fonts),
                      "embeddedImageSizes": sorted(image_sizes),
                      "maxMeanPreviewDifference": max(preview_differences)}, indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("path", nargs="?", type=Path, default=Path(".local/proof"))
    inspect(parser.parse_args().path)
