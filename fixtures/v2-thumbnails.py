"""Build representative thumbnail fixtures from the synthetic JPEG originals."""
from pathlib import Path
from PIL import Image
import sys

root = Path(sys.argv[1])
target = root / "thumbs"
target.mkdir(exist_ok=True)
for p in root.glob("*.jpg"):
    with Image.open(p) as photo:
        photo.thumbnail((320, 320))
        photo.save(target / p.name, quality=88)
