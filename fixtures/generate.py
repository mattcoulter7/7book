"""Create a synthetic integration corpus without copying personal photos into Git."""

import argparse
import shutil
from pathlib import Path

from PIL import Image, ImageCms, ImageDraw, ImageEnhance
from pillow_heif import register_heif_opener


def generate(root: Path, ux_derivatives=False):
    root.mkdir(parents=True, exist_ok=True)
    register_heif_opener()
    profile = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
    palette = [
        ("#9dc9d0", "#f4bd69", "#497368", "#1f5056"),
        ("#e4bfb0", "#f9d784", "#a66f72", "#59586e"),
        ("#b4bee1", "#f3ca94", "#886d8e", "#383e66"),
        ("#a4c6b6", "#f8dea9", "#648457", "#31574b"),
        ("#b0ccdf", "#f2ca8c", "#5c8797", "#25485b"),
        ("#e0c796", "#fff1c1", "#8f815b", "#5b4c41"),
        ("#cbbada", "#f6d5a5", "#8b6b91", "#514a78"),
    ]
    dimensions = [(4032, 3024), (3024, 4032), (4032, 2268), (3200, 3200),
                  (3600, 2700), (2600, 3900), (4032, 1320)]
    for index, ((width, height), (sky, sun, hill, ground)) in enumerate(zip(dimensions, palette, strict=True), 1):
        image = Image.new("RGB", (width, height), sky)
        draw = ImageDraw.Draw(image)
        x = width * (0.18 + (index % 4) * 0.18)
        y = height * 0.27
        radius = min(width, height) * 0.105
        draw.ellipse((x - radius, y - radius, x + radius, y + radius), fill=sun)
        draw.polygon([(0, height * 0.63), (width * 0.35, height * 0.28), (width * 0.62, height * 0.57),
                      (width * 0.85, height * 0.43), (width, height * 0.51), (width, height), (0, height)], fill=hill)
        draw.polygon([(0, height * 0.76), (width * 0.28, height * 0.61), (width * 0.53, height * 0.75),
                      (width, height * 0.61), (width, height), (0, height)], fill=ground)
        image.save(root / f"scene-{index}.jpg", quality=95, icc_profile=profile)
        if ux_derivatives:
            for purpose, length in [("thumb", 360), ("preview", 1500)]:
                derivative = image.copy()
                derivative.thumbnail((length, length), Image.Resampling.LANCZOS)
                derivative.save(root / f"scene-{index}-{purpose}.jpg", quality=88, optimize=True, icc_profile=profile)

    first = root / "scene-1.jpg"
    shutil.copyfile(first, root / "exact-copy.jpg")
    with Image.open(first) as photo:
        image = photo.resize((1200, 900))
        ImageEnhance.Brightness(image).enhance(0.91).save(root / "reencoded.jpg", quality=73)
        exif = Image.Exif()
        exif[274] = 6
        exif[34665] = {36867: "2025:01:16 17:20:00", 36881: "+11:00"}
        image.save(root / "rotated-time-only.jpg", exif=exif, icc_profile=profile)
        image.transpose(Image.Transpose.ROTATE_270).save(root / "upright-reference.jpg", icc_profile=profile)
        exif[34853] = {1: "S", 2: (33, 52, 0), 3: "E", 4: (151, 12, 0)}
        image.save(root / "rotated-complete.heic", format="HEIF", quality=92, exif=exif.tobytes(), icc_profile=profile)
        del exif[34665]
        image.save(root / "rotated-location-only.jpg", exif=exif, icc_profile=profile)
    (root / "corrupt.jpg").write_bytes(first.read_bytes()[:64])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("path", nargs="?", type=Path, default=Path(".local/fixtures"))
    parser.add_argument("--ux-derivatives", action="store_true")
    options = parser.parse_args()
    generate(options.path, options.ux_derivatives)
