"""Exercise the production photo processor with the synthetic fixture corpus."""

import argparse
import json
import os
from pathlib import Path

import numpy as np
from fastapi import HTTPException
from PIL import Image


def validate(root: Path, embeddings: bool):
    os.environ["STORAGE_ROOT"] = str(root.resolve())
    from services.image.main import ImageRequest, health, process

    def run(name, operation="prepare"):
        return process(ImageRequest(original=name, prefix="processed/" + Path(name).stem, operation=operation))

    expected = {
        "scene-1.jpg": (4032, 3024, False, False),
        "rotated-time-only.jpg": (900, 1200, True, False),
        "rotated-location-only.jpg": (900, 1200, False, True),
        "rotated-complete.heic": (900, 1200, True, True),
    }
    for index in range(2, 8):
        run(f"scene-{index}.jpg")
    for name, (width, height, has_time, has_location) in expected.items():
        result = run(name)
        assert (result["width"], result["height"]) == (width, height), (name, result)
        metadata = result["metadata"]
        assert ("ExifIFD:DateTimeOriginal" in metadata) == has_time, (name, metadata)
        if has_location:
            assert abs(metadata["Composite:GPSLatitude"] - (-33 - 52 / 60)) < 0.001, metadata
            assert abs(metadata["Composite:GPSLongitude"] - (151 + 12 / 60)) < 0.001, metadata
        else:
            assert "Composite:GPSLatitude" not in metadata and "Composite:GPSLongitude" not in metadata, metadata
        with Image.open(root / result["derivatives"]["preview"]["key"]) as preview:
            assert preview.info.get("icc_profile") and not preview.getexif(), name
    reference = run("upright-reference.jpg")
    with Image.open(root / reference["derivatives"]["preview"]["key"]) as upright:
        pixels = np.asarray(upright, dtype=float)
    for name in ("rotated-time-only.jpg", "rotated-complete.heic"):
        with Image.open(root / run(name)["derivatives"]["preview"]["key"]) as rotated:
            difference = np.abs(np.asarray(rotated, dtype=float) - pixels)
            assert difference.mean() < 4, (name, difference.mean())
    try:
        run("corrupt.jpg")
    except HTTPException as error:
        assert error.status_code == 422, error
    else:
        raise AssertionError("Corrupt file decoded successfully")
    report = {"health": health(), "validatedPhotos": list(expected), "corruptStatus": 422}

    if embeddings:
        from services.image.main import LOCK

        cases = [run(name, "embedding") for name in ("rotated-time-only.jpg", "upright-reference.jpg", "scene-6.jpg")]
        rotated, upright, distinct = (case.pop("vector") for case in cases)
        assert all(len(vector) == 768 and abs(np.linalg.norm(vector) - 1) < 0.00001
                   for vector in (rotated, upright, distinct))
        same_image = float(np.dot(rotated, upright))
        other_image = float(np.dot(rotated, distinct))
        assert same_image > 0.99 and same_image > other_image
        report["embedding"] = {"revision": LOCK["embedding"]["revision"], "dimension": 768,
                               "sameImageCosine": same_image, "differentImageCosine": other_image, "runs": cases}
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("path", nargs="?", type=Path, default=Path(".local/fixtures"))
    parser.add_argument("--embeddings", action="store_true")
    args = parser.parse_args()
    validate(args.path, args.embeddings)
