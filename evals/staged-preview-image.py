"""Exercise the real bounded staged-photo decoder and its oriented JPEG output."""
import argparse
import asyncio
from io import BytesIO
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from PIL import Image, ImageDraw


def make_fixture(root):
    root.mkdir(parents=True, exist_ok=True)
    photo = Image.new("RGB", (4800, 3600), "red")
    ImageDraw.Draw(photo).rectangle((2400, 0, 4799, 3599), fill="blue")
    exif = Image.Exif()
    exif[274] = 6
    exif[270] = "private-original-description"
    photo.save(root / "portrait.jpg", quality=90, exif=exif)
    with ZipFile(root / "takeout.zip", "w") as archive:
        archive.write(root / "portrait.jpg", "portrait.jpg")


def check_preview(source):
    with Image.open(source) as image:
        assert image.format == "JPEG" and image.size == (144, 192), image.size
        assert not image.getexif()
        top = image.getpixel((72, 30))
        bottom = image.getpixel((72, 160))
        assert top[0] > 200 and top[2] < 40 and bottom[2] > 200 and bottom[0] < 40, (top, bottom)


async def self_test(root):
    # A real ASGI request body is supplied in chunks to the actual route. The
    # separate TypeScript evaluation exercises the network/service/auth boundary.
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    from fastapi import HTTPException
    from starlette.requests import Request
    from services.image.main import staged_preview, maximum_staged_photo_bytes

    def request_for(data, declared=None):
        async def receive():
            nonlocal offset
            chunk = data[offset:offset + 64 * 1024]
            offset += len(chunk)
            return {"type": "http.request", "body": chunk, "more_body": offset < len(data)}
        offset = 0
        headers = [] if declared is None else [(b"content-length", str(declared).encode())]
        return Request({"type": "http", "method": "POST", "path": "/staged-preview", "headers": headers}, receive)

    make_fixture(root)
    data = (root / "portrait.jpg").read_bytes()
    results = await asyncio.gather(*(staged_preview(request_for(data, len(data))) for _ in range(4)))
    for response in results:
        assert response.media_type == "image/jpeg"
        check_preview(BytesIO(response.body))
        assert b"private-original-description" not in response.body
    noisy = BytesIO()
    Image.effect_noise((1900, 1500), 100).save(noisy, format="PNG")
    assert noisy.tell() > 1024 * 1024  # exercises disk spooling
    response = await staged_preview(request_for(noisy.getvalue()))
    with Image.open(BytesIO(response.body)) as image:
        assert max(image.size) == 192
        assert not image.getexif()
    for bad, status, declared in [(b"unreadable", 422, None), ((root / "takeout.zip").read_bytes(), 422, None),
                                  (b"tiny", 413, maximum_staged_photo_bytes + 1)]:
        try:
            await staged_preview(request_for(bad, declared))
            raise AssertionError("Expected preview rejection")
        except HTTPException as error:
            assert error.status_code == status
    print("Staged decoder: orientation, metadata stripping, four concurrent requests, streamed spool, corrupt/archive/oversize rejection PASS")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--make", type=Path)
    group.add_argument("--check", type=Path)
    args = parser.parse_args()
    if args.make:
        make_fixture(args.make)
    elif args.check:
        check_preview(args.check)
    else:
        with TemporaryDirectory() as folder:
            asyncio.run(self_test(Path(folder)))
