"""Check the physical dimensions of files obtained through authenticated downloads."""
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile
import sys
import pikepdf
from PIL import Image

folder = Path(sys.argv[1])
width, height = map(float, sys.argv[2:4])
count = int(sys.argv[4])


def check_pdf(file, expected_count):
    with pikepdf.open(file) as pdf:
        assert len(pdf.pages) == expected_count
        for page in pdf.pages:
            x1, y1, x2, y2 = map(float, page.MediaBox)
            assert abs(x2 - x1 - width) < 0.02, page.MediaBox
            assert abs(y2 - y1 - height) < 0.02, page.MediaBox


def check_image(file):
    with Image.open(file) as image:
        assert image.size == (int(width * 300 / 72), int(height * 300 / 72)), image.size
        assert all(abs(value - 300) < 0.1 for value in image.info['dpi'])
        image.verify()


check_pdf(folder / 'book.pdf', count)
check_pdf(folder / 'page-1.pdf', 1)
check_image(folder / 'page-1.png')
with ZipFile(folder / 'pages.zip') as pdfs, ZipFile(folder / 'page-images.zip') as images:
    assert set(pdfs.namelist()) == {f'page-{i}.{ext}' for i in range(1, count + 1) for ext in ('pdf', 'png')}
    assert set(images.namelist()) == {f'page-{i:04d}.jpg' for i in range(1, count + 1)}
    for i in range(1, count + 1):
        check_pdf(BytesIO(pdfs.read(f'page-{i}.pdf')), 1)
        check_image(BytesIO(pdfs.read(f'page-{i}.png')))
        check_image(BytesIO(images.read(f'page-{i:04d}.jpg')))
    assert pdfs.read('page-1.pdf') == (folder / 'page-1.pdf').read_bytes()
    assert pdfs.read('page-1.png') == (folder / 'page-1.png').read_bytes()
print(f'verified {count} PDF pages and PNG files at {width:.3f} × {height:.3f} pt')
