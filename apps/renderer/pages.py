"""Assemble the full PDF, then render individual pages from that exact document."""

import os
import sys
from contextlib import closing
from pathlib import Path
from zipfile import ZIP_STORED, ZipFile

import pikepdf
import pypdfium2


def export(directory, chunks):
    with pikepdf.Pdf.new() as book:
        for chunk in chunks:
            with pikepdf.Pdf.open(chunk) as batch:
                for page in batch.pages:
                    if list(page.mediabox) != [0, 0, 720, 576]:
                        raise ValueError("Unexpected print dimensions")
                    book.pages.append(page)
            chunk.unlink()
        book.Root.PageLayout = pikepdf.Name(
            "/TwoPageLeft" if os.environ.get("SEVEN_PDF_FIRST_SIDE") == "left" else "/TwoPageRight"
        )
        book.save(directory / "book.pdf")
        with pypdfium2.PdfDocument(directory / "book.pdf") as document, ZipFile(
            directory / "pages.zip", "w", compression=ZIP_STORED
        ) as archive:
            for index, page in enumerate(book.pages, start=1):
                name = f"page-{index}"
                pdf_path = directory / f"{name}.pdf"
                png_path = directory / f"{name}.png"
                with pikepdf.Pdf.new() as individual:
                    individual.pages.append(page)
                    individual.save(pdf_path)
                with closing(document[index - 1]) as rendered:
                    with closing(rendered.render(scale=300 / 72)) as bitmap:
                        bitmap.to_pil().save(png_path, dpi=(300, 300))
                archive.write(pdf_path, pdf_path.name)
                archive.write(png_path, png_path.name)


if __name__ == "__main__":
    export(Path(sys.argv[1]), [Path(path) for path in sys.argv[2:]])
