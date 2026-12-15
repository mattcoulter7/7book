"""Assemble the full PDF, then render individual pages from that exact document."""

import os
import sys
from contextlib import closing
from decimal import Decimal
from io import BytesIO
from pathlib import Path
from zipfile import ZIP_STORED, ZipFile

import pikepdf
import pypdfium2
from PIL import Image


class PdfLimitExceeded(Exception):
    pass


def limit_pdf(path, maximum):
    if path.stat().st_size <= maximum:
        return
    candidate = path.with_suffix(".compact")
    for edge, quality in ((4800, 89), (3600, 82), (3000, 75), (2400, 68),
                          (1800, 62), (1200, 55), (800, 48), (540, 40), (360, 35)):
        with pikepdf.Pdf.open(path) as pdf:
            for stream in pdf.objects:
                if not isinstance(stream, pikepdf.Stream) or stream.get("/Subtype") != pikepdf.Name.Image:
                    continue
                color = stream.get("/ColorSpace")
                icc = isinstance(color, pikepdf.Array) and len(color) == 2 and color[0] == pikepdf.Name.ICCBased
                if (not (color in (pikepdf.Name.DeviceRGB, pikepdf.Name.DeviceGray) or icc and color[1].get("/N") in (1, 3))
                        or stream.get("/BitsPerComponent") != 8
                        or any(key in stream for key in ("/SMask", "/Mask", "/Decode"))):
                    continue
                image = pikepdf.PdfImage(stream).as_pil_image()
                image.thumbnail((edge, edge), Image.Resampling.LANCZOS)
                encoded = BytesIO()
                image.save(encoded, format="JPEG", quality=quality, optimize=True)
                if encoded.tell() >= len(stream.read_raw_bytes()):
                    continue
                stream.write(encoded.getvalue(), filter=pikepdf.Name.DCTDecode)
                stream["/Width"], stream["/Height"] = image.size
            pdf.save(candidate, compress_streams=True, object_stream_mode=pikepdf.ObjectStreamMode.generate)
        if candidate.stat().st_size <= maximum:
            candidate.replace(path)
            return
    candidate.unlink(missing_ok=True)
    raise PdfLimitExceeded()


def set_page_size(page, width, height, sheet_width, sheet_height):
    x, y, printed_width, printed_height = list(page.mediabox)
    if x or y or abs(printed_width - sheet_width) > Decimal(".02") or abs(printed_height - sheet_height) > Decimal(".02"):
        raise ValueError("Unexpected print dimensions")
    if printed_width != width or printed_height != height:
        # The staged SVG fills the rounded renderer sheet. Restore its trim and proportions.
        scale_x, scale_y = width / sheet_width, height / sheet_height
        page.contents_add(f"q {scale_x:.12f} 0 0 {scale_y:.12f} 0 0 cm\n".encode("ascii"), prepend=True)
        page.contents_add(b"\nQ\n")
    page.mediabox = pikepdf.Array([0, 0, width, height])


def page_jpeg(pixels):
    rgb = pixels.convert("RGB")
    for quality in (94, 86, 78, 70, 62, 54, 46, 38):
        image = BytesIO()
        rgb.save(image, format="JPEG", quality=quality, optimize=True, dpi=(300, 300))
        data = image.getvalue()
        if len(data) <= 4_000_000:
            return data
    return data


def export(directory, chunks):
    width = Decimal(os.environ["SEVEN_PDF_WIDTH"])
    height = Decimal(os.environ["SEVEN_PDF_HEIGHT"])
    sheet_width = Decimal(os.environ["SEVEN_PDF_SHEET_WIDTH"])
    sheet_height = Decimal(os.environ["SEVEN_PDF_SHEET_HEIGHT"])
    with pikepdf.Pdf.new() as book:
        for chunk in chunks:
            with pikepdf.Pdf.open(chunk) as batch:
                for page in batch.pages:
                    set_page_size(page, width, height, sheet_width, sheet_height)
                    book.pages.append(page)
            chunk.unlink()
        if len(book.pages) != int(os.environ["SEVEN_PDF_PAGES"]):
            raise ValueError("Unexpected print page count")
        book.Root.PageLayout = pikepdf.Name(
            "/TwoPageLeft" if os.environ.get("SEVEN_PDF_FIRST_SIDE") == "left" else "/TwoPageRight"
        )
        book.save(directory / "book.pdf")
        with (
            pypdfium2.PdfDocument(directory / "book.pdf") as document,
            ZipFile(directory / "pages.zip", "w", compression=ZIP_STORED) as archive,
            ZipFile(directory / "page-images.zip", "w", compression=ZIP_STORED) as images,
        ):
            for index, page in enumerate(book.pages, start=1):
                name = f"page-{index}"
                pdf_path = directory / f"{name}.pdf"
                png_path = directory / f"{name}.png"
                with pikepdf.Pdf.new() as individual:
                    individual.pages.append(page)
                    individual.save(pdf_path)
                with closing(document[index - 1]) as rendered:
                    with closing(rendered.render(scale=300 / 72)) as bitmap:
                        # Drop fractional edge pixels outside the physical trim.
                        pixels = bitmap.to_pil().crop((0, 0, int(width * 300 / 72), int(height * 300 / 72)))
                        pixels.save(png_path, dpi=(300, 300))
                        images.writestr(f"page-{index:04d}.jpg", page_jpeg(pixels))
                archive.write(pdf_path, pdf_path.name)
                archive.write(png_path, png_path.name)
    maximum = int(os.environ.get("SEVEN_PDF_LIMIT_BYTES") or 0)
    if maximum:
        limit_pdf(directory / "book.pdf", maximum)


if __name__ == "__main__":
    try:
        export(Path(sys.argv[1]), [Path(path) for path in sys.argv[2:]])
    except PdfLimitExceeded:
        sys.exit(20)
