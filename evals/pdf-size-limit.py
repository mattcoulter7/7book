"""Exercise the renderer limit with the ICC-tagged JPEGs used for print exports."""

import os
import random
from io import BytesIO
from pathlib import Path
from runpy import run_path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

import pikepdf
from PIL import Image, ImageCms


renderer = run_path(str(Path(__file__).resolve().parents[1] / "apps" / "renderer" / "pages.py"))
image = Image.frombytes("RGB", (1800, 1200), random.Random(7).randbytes(1800 * 1200 * 3))
profile = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
jpeg = BytesIO()
image.save(jpeg, format="JPEG", quality=94, subsampling=0, icc_profile=profile)

with TemporaryDirectory() as root:
    directory = Path(root)
    chunk = directory / "chunk.pdf"
    with pikepdf.Pdf.new() as pdf:
        page = pdf.add_blank_page(page_size=(720, 576))
        icc = pdf.make_stream(profile)
        icc.N = 3
        photo = pdf.make_stream(jpeg.getvalue())
        photo.write(jpeg.getvalue(), filter=pikepdf.Name.DCTDecode)
        photo.Type = pikepdf.Name.XObject
        photo.Subtype = pikepdf.Name.Image
        photo.ColorSpace = pikepdf.Array([pikepdf.Name.ICCBased, icc])
        photo.Width, photo.Height = image.size
        photo.BitsPerComponent = 8
        page.Resources = pikepdf.Dictionary(XObject=pikepdf.Dictionary(Picture=photo))
        page.Contents = pdf.make_stream(b"q 600 0 0 400 60 80 cm /Picture Do Q")
        pdf.save(chunk)

    os.environ.update(SEVEN_PDF_WIDTH="720", SEVEN_PDF_HEIGHT="576", SEVEN_PDF_SHEET_WIDTH="720",
                      SEVEN_PDF_SHEET_HEIGHT="576", SEVEN_PDF_PAGES="1", SEVEN_PDF_FIRST_SIDE="right",
                      SEVEN_PDF_LIMIT_BYTES="1000000")
    renderer["export"](directory, [chunk])
    book = directory / "book.pdf"
    assert book.stat().st_size <= 1_000_000
    with pikepdf.Pdf.open(book) as compressed:
        assert len(compressed.pages) == 1
        assert list(compressed.pages[0].mediabox) == [0, 0, 720, 576]
        assert compressed.Root.PageLayout == pikepdf.Name.TwoPageRight
        assert compressed.pages[0].Resources.XObject.Picture.ColorSpace[1].read_bytes() == profile
    with ZipFile(directory / "pages.zip") as pages:
        assert len(pages.read("page-1.pdf")) > 1_000_000
        with Image.open(BytesIO(pages.read("page-1.png"))) as printed:
            assert printed.size == (3000, 2400)
    try:
        renderer["limit_pdf"](book, 10)
    except renderer["PdfLimitExceeded"]:
        pass
    else:
        raise AssertionError("An impossible PDF limit must fail explicitly")
    print("PDF cap, physical trim, colour profile and full-quality print files verified")
