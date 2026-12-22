import asyncio
import errno
import hashlib
import io
import json
import math
import os
import re
import shutil
import subprocess
import time
from concurrent.futures import ProcessPoolExecutor
from functools import lru_cache
from pathlib import Path
from tempfile import SpooledTemporaryFile
from threading import BoundedSemaphore, Lock
from typing import Literal

import numpy as np
from fastapi import FastAPI, HTTPException, Request
from starlette.concurrency import run_in_threadpool
from fastapi.responses import Response
from PIL import ExifTags, Image, ImageCms, ImageDraw, ImageFont, ImageOps, UnidentifiedImageError
from pillow_heif import register_heif_opener
from pydantic import BaseModel, Field
from . import blobs

if os.name != "nt":
    import resource

register_heif_opener()
Image.MAX_IMAGE_PIXELS = 100_000_000
ROOT = Path(os.getenv("STORAGE_ROOT", ".local/storage")).resolve()
LOCK = json.loads((Path(__file__).resolve().parents[2] / "models.lock.json").read_text())
SRGB = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB"))
FORMATS = {"JPEG": "image/jpeg", "PNG": "image/png", "WEBP": "image/webp", "HEIF": "image/heif"}
app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
encoder_lock = Lock()
text_encoding_slot = BoundedSemaphore(1)
place_lookup_slots = BoundedSemaphore(2)
place_lookup_pool = ProcessPoolExecutor(max_workers=2)
staged_preview_slots = asyncio.Semaphore(2)
maximum_staged_photo_bytes = 100 * 1024 * 1024


class PlaceLookup(BaseModel):
    latitude: float | None = Field(default=None, ge=-90, le=90)
    longitude: float | None = Field(default=None, ge=-180, le=180)
    name: str | None = Field(default=None, max_length=100)
    address: str | None = Field(default=None, max_length=250)
    radius: float = Field(default=75, ge=10, le=200)


@app.post("/place-lookup")
def place_lookup(request: PlaceLookup):
    if not place_lookup_slots.acquire(blocking=False):
        raise HTTPException(status_code=503, detail="Place lookup busy")
    try:
        from .place_index import lookup_places
        return place_lookup_pool.submit(lookup_places, request.latitude, request.longitude, None, request.name, request.address, request.radius).result(timeout=8)
    except (TimeoutError, OSError, ImportError) as error:
        raise HTTPException(status_code=503, detail="Regional places unavailable") from error
    finally:
        place_lookup_slots.release()


class CropRectangle(BaseModel):
    x: float = Field(ge=0, le=1)
    y: float = Field(ge=0, le=1)
    width: float = Field(gt=0, le=1)
    height: float = Field(gt=0, le=1)


class PhotoTransform(BaseModel):
    turn: Literal[0, 90, 180, 270]
    crop: CropRectangle


class ImageRequest(BaseModel):
    original: str
    prefix: str
    operation: Literal["prepare", "print", "embedding", "metadata", "edit"]
    transform: PhotoTransform | None = None


class ContactCardRequest(BaseModel):
    thumbnails: list[str] = Field(min_length=1, max_length=7)
    first_label: int | None = Field(default=None, ge=1, le=14)


class TextEmbeddingRequest(BaseModel):
    text: str = Field(min_length=1, max_length=160)


def render_contact_card(thumbnails, first_label=None):
    if first_label is not None and first_label + len(thumbnails) - 1 > 14:
        raise ValueError("Invalid photo labels")
    columns = (1, 2, 3, 2, 3, 3, 4)[len(thumbnails) - 1]
    rows = (len(thumbnails) + columns - 1) // columns
    cell = 228
    label_height = 42 if first_label is not None else 0
    row_height = cell + label_height
    card = Image.new("RGB", (columns * cell, rows * row_height), "#eee8df")
    draw = ImageDraw.Draw(card)
    label_font = ImageFont.load_default(size=36) if first_label is not None else None
    for index, key in enumerate(thumbnails):
        if not re.fullmatch(r"derivatives/[a-f0-9-]{36}/[a-f0-9-]{36}/v\d+/thumb\.jpg", key):
            raise ValueError("Invalid thumbnail key")
        cx, cy = index % columns * cell, index // columns * row_height
        if first_label is not None:
            draw.rounded_rectangle((cx + 2, cy + 2, cx + cell - 3, cy + row_height - 3), radius=7, fill="white")
        with blobs.source(key, storage_path(key)) as path, Image.open(path) as photo:
            tile = ImageOps.contain(photo.convert("RGB"), (cell - 10, cell - 10))
            card.paste(tile, (cx + (cell - tile.width) // 2, cy + (cell - tile.height) // 2))
        if first_label is not None:
            center = cx + cell // 2
            draw.rounded_rectangle((center - 32, cy + cell, center + 32, cy + row_height - 6), radius=6, fill="#181818")
            draw.text((center, cy + cell + 18), str(first_label + index), fill="white", font=label_font, anchor="mm")
    out = io.BytesIO()
    card.save(out, format="JPEG", quality=84, optimize=True)
    return out.getvalue()


@app.post("/contact-card")
def contact_card(request: ContactCardRequest):
    try:
        return Response(render_contact_card(request.thumbnails, request.first_label), media_type="image/jpeg")
    except (OSError, ValueError, blobs.BlobUnavailable) as exc:
        raise HTTPException(status_code=422, detail="Contact card could not be rendered") from exc


def storage_path(key: str) -> Path:
    if not re.fullmatch(r"[a-zA-Z0-9_./-]+", key):
        raise ValueError("Invalid storage key")
    result = (ROOT / key).resolve()
    if not result.is_relative_to(ROOT) or result == ROOT:
        raise ValueError("Invalid storage key")
    return result


def gps_number(parts, reference):
    if len(parts) != 3 or reference not in ("N", "S", "E", "W"):
        return None
    degrees, minutes, seconds = map(float, parts)
    return (degrees + minutes / 60 + seconds / 3600) * (-1 if reference in ("S", "W") else 1)


def extract_metadata(path, image):
    tool = shutil.which("exiftool")
    if tool:
        try:
            values = json.loads(subprocess.check_output(
                [tool, "-json", "-G1", "-n", "-EXIF:all", "-XMP:all", "-IPTC:DateCreated", "-IPTC:TimeCreated",
                 "-Keys:CreationDate", "-QuickTime:CreateDate", "-PNG:CreationTime",
                 "-Composite:GPSLatitude", "-Composite:GPSLongitude", "-Composite:GPSDateTime",
                 str(path)], timeout=20, stderr=subprocess.DEVNULL
            ))[0]
            values.pop("SourceFile", None)
            return values
        except (subprocess.SubprocessError, OSError, ValueError, IndexError):
            pass
    exif = image.getexif()
    tags = exif.get_ifd(ExifTags.IFD.Exif)
    gps = exif.get_ifd(ExifTags.IFD.GPSInfo)
    raw = {}
    for name, tag in (("DateTimeOriginal", 36867), ("OffsetTimeOriginal", 36881), ("SubSecTimeOriginal", 37521),
                      ("BodySerialNumber", 42033),
                      ("CreateDate", 36868), ("OffsetTimeDigitized", 36882)):
        value = tags.get(tag, exif.get(tag))
        if value is not None:
            raw["ExifIFD:" + name] = str(value)
    for name, coord, ref in (("GPSLatitude", 2, 1), ("GPSLongitude", 4, 3)):
        try:
            if coord in gps and ref in gps:
                raw["Composite:" + name] = gps_number(gps[coord], gps[ref])
        except (TypeError, ValueError, ZeroDivisionError):
            continue
    return raw


def upright_rgb(image):
    profile = image.info.get("icc_profile")
    upright = ImageOps.exif_transpose(image)
    alpha = upright.convert("RGBA").getchannel("A") if "A" in upright.getbands() or "transparency" in upright.info else None
    source = upright if upright.mode in ("RGB", "L", "CMYK", "LAB") else upright.convert("RGB")
    if profile:
        try:
            rgb = ImageCms.profileToProfile(source, io.BytesIO(profile), SRGB, outputMode="RGB")
        except (ImageCms.PyCMSError, OSError, ValueError) as error:
            raise ValueError("Unusable embedded color profile") from error
    else:
        rgb = source.convert("RGB")
    if alpha is not None:
        paper = Image.new("RGB", rgb.size, "#fff8ef")
        paper.paste(rgb, mask=alpha)
        rgb = paper
    # A new image drops EXIF, gain maps, and ancillary source chunks.
    rgb.info.clear()
    return rgb


def derivative(image, prefix, kind, size=None):
    key = prefix + "/" + kind + ".jpg"
    target = storage_path(key)
    target.parent.mkdir(mode=0o750, parents=True, exist_ok=True)
    result = image.copy() if size else image
    if size:
        result.thumbnail((size, size), Image.Resampling.LANCZOS)
    temporary = target.with_name(target.name + "." + os.urandom(8).hex() + ".tmp")
    try:
        result.save(temporary, format="JPEG", quality=94 if kind == "print" else 87,
                    subsampling=0, icc_profile=SRGB.tobytes())
        temporary.replace(target)
    finally:
        temporary.unlink(missing_ok=True)
    with target.open("rb") as stream:
        checksum = hashlib.file_digest(stream, "sha256").hexdigest()
    blobs.publish(key, target, checksum)
    return {"key": key, "width": result.width, "height": result.height, "checksum": checksum}


def technical(image):
    small = image.resize((64, 64), Image.Resampling.LANCZOS).convert("L")
    pixels = np.asarray(small, dtype=np.float32)
    laplacian = 4 * pixels[1:-1, 1:-1] - pixels[:-2, 1:-1] - pixels[2:, 1:-1] - pixels[1:-1, :-2] - pixels[1:-1, 2:]
    comparison = np.asarray(image.convert("L").resize((9, 8), Image.Resampling.LANCZOS))
    bits = (comparison[:, 1:] > comparison[:, :-1]).flatten()
    return {
        "sharpness": float(laplacian.var()), "dark": float((pixels < 12).mean()),
        "light": float((pixels > 245).mean()),
        "hash": format(sum(int(bit) << index for index, bit in enumerate(bits)), "016x"),
    }


def encoder():
    with encoder_lock:
        return load_encoder()


@lru_cache(maxsize=1)
def load_encoder():
    import torch
    from transformers import AutoImageProcessor, AutoModel

    spec = LOCK["embedding"]
    torch.set_num_threads(int(os.getenv("EMBEDDING_THREADS", "2")))
    processor = AutoImageProcessor.from_pretrained(
        spec["repository"], revision=spec["processorRevision"], local_files_only=True, use_fast=False,
    )
    model = AutoModel.from_pretrained(
        spec["repository"], revision=spec["revision"], local_files_only=True,
    ).eval()
    return torch, processor, model


def embed(image):
    torch, processor, model = encoder()
    inputs = processor(images=image, return_tensors="pt").pixel_values
    with torch.inference_mode():
        features = model.get_image_features(pixel_values=inputs)
        if not isinstance(features, torch.Tensor):
            features = features.pooler_output
        vector = torch.nn.functional.normalize(features.float(), dim=-1)[0].tolist()
    if len(vector) != 768 or not np.isfinite(vector).all() or abs(np.linalg.norm(vector) - 1) > 0.00001:
        raise ValueError("Invalid embedding vector")
    return vector


@lru_cache(maxsize=1)
def text_tokenizer():
    from transformers import AutoTokenizer
    from transformers.utils.hub import cached_file

    spec = LOCK["embedding"]
    tokenizer = cached_file(spec["repository"], "tokenizer.json", revision=spec["processorRevision"], local_files_only=True)
    if not tokenizer:
        raise ValueError("Text tokenizer is missing")
    return AutoTokenizer.from_pretrained(Path(tokenizer).parent, local_files_only=True)


@app.post("/text-embedding")
def text_embedding(request: TextEmbeddingRequest):
    if not text_encoding_slot.acquire(blocking=False):
        raise HTTPException(status_code=429, detail="Text search is busy")
    try:
        torch, _, model = encoder()
        inputs = text_tokenizer()(request.text, padding="max_length", max_length=model.config.text_config.max_position_embeddings,
                                  truncation=True, return_tensors="pt")
        with torch.inference_mode():
            features = model.get_text_features(**inputs)
            if not isinstance(features, torch.Tensor):
                features = features.pooler_output
            vector = torch.nn.functional.normalize(features.float(), dim=-1)[0].tolist()
        if len(vector) != LOCK["embedding"]["dimension"] or not np.isfinite(vector).all() or abs(np.linalg.norm(vector) - 1) > 0.00001:
            raise ValueError("Invalid text embedding")
        # Translate a modest match probability into a cosine cutoff in this checkpoint's space.
        threshold = (math.log(.08 / .92) - model.logit_bias.item()) / model.logit_scale.exp().item()
        return {"vector": vector, "threshold": threshold}
    except (OSError, ValueError, RuntimeError, ImportError) as exc:
        raise HTTPException(status_code=503, detail="Text search is temporarily unavailable") from exc
    finally:
        text_encoding_slot.release()


@app.get("/health")
def health():
    return {"status": "ok", "formats": list(FORMATS), "exiftool": bool(shutil.which("exiftool"))}


@app.post("/process")
def process(request: ImageRequest):
    start = time.perf_counter()
    try:
        with blobs.source(request.original, storage_path(request.original)) as original, Image.open(original) as raw:
            if raw.width * raw.height > Image.MAX_IMAGE_PIXELS:
                raise ValueError("Photo exceeds the 100 megapixel limit")
            if raw.format not in FORMATS or getattr(raw, "n_frames", 1) != 1:
                raise ValueError("This file is not a supported still photo")
            if request.operation == "metadata":
                return {"metadata": extract_metadata(original, raw)}
            mime = FORMATS[raw.format]
            metadata = extract_metadata(original, raw) if request.operation == "prepare" else {}
            image = upright_rgb(raw)
        if request.transform:
            crop = request.transform.crop
            left, top = round(image.width * crop.x), round(image.height * crop.y)
            right = min(image.width, round(image.width * (crop.x + crop.width)))
            bottom = min(image.height, round(image.height * (crop.y + crop.height)))
            if right - left < 2 or bottom - top < 2:
                raise ValueError("Crop is too small")
            if (left, top, right, bottom) != (0, 0, image.width, image.height):
                image = image.crop((left, top, right, bottom))
            if request.transform.turn:
                image = image.rotate(-request.transform.turn, expand=True)
        if request.operation == "embedding":
            result = {"vector": embed(image), "elapsedMs": round((time.perf_counter() - start) * 1000)}
            if os.name != "nt":
                result["peakRss"] = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
            return result
        if request.operation == "print":
            return derivative(image, request.prefix, "print")
        files = {kind: derivative(image, request.prefix, kind, size) for kind, size in (
            ("thumb", 320), ("preview", 2048), ("analysis", 1536)
        )}
        return {"metadata": metadata, "width": image.width, "height": image.height, "mime": mime,
                "derivatives": files, "technical": technical(image)}
    except blobs.BlobUnavailable as error:
        raise HTTPException(503, "Private photo storage is temporarily unavailable") from error
    except (UnidentifiedImageError, Image.DecompressionBombError, OSError, ValueError) as error:
        storage_error = isinstance(error, OSError) and error.errno in (
            errno.ENOENT, errno.EACCES, errno.EPERM, errno.EIO, errno.ENOSPC, errno.EBUSY, errno.ESTALE,
        )
        code = 503 if request.operation == "embedding" or storage_error else 422
        info = str(error) if isinstance(error, ValueError) else "The photo or required local model could not be opened"
        raise HTTPException(code, info[:180]) from error


def avatar_jpeg(data: bytearray, preview: bool = False):
    try:
        with Image.open(io.BytesIO(data)) as raw:
            if raw.format not in FORMATS or getattr(raw, "n_frames", 1) != 1 or raw.width * raw.height > 25_000_000:
                raise ValueError()
            photo = upright_rgb(raw)
            if preview:
                photo.thumbnail((1200, 1200), Image.Resampling.LANCZOS)
            else:
                photo = ImageOps.fit(photo, (256, 256), Image.Resampling.LANCZOS)
            output = io.BytesIO()
            photo.save(output, "JPEG", quality=88, optimize=True)
            return Response(output.getvalue(), media_type="image/jpeg")
    except (OSError, ValueError, Image.DecompressionBombError) as error:
        raise HTTPException(422, "Choose a supported still photo") from error


@app.post("/avatar")
async def avatar(request: Request, preview: bool = False):
    data = bytearray()
    async for chunk in request.stream():
        if len(chunk) + len(data) > 5_000_000:
            raise HTTPException(413, "Choose a photo under 5 MB")
        data.extend(chunk)
    return await run_in_threadpool(avatar_jpeg, data, preview)


def staged_preview_jpeg(source):
    try:
        with Image.open(source) as raw:
            if raw.format not in FORMATS or getattr(raw, "n_frames", 1) != 1 or raw.width * raw.height > Image.MAX_IMAGE_PIXELS:
                raise ValueError()
            # A decoder-level JPEG reduction avoids expanding a high-resolution
            # original merely to display a small, temporary upload thumbnail.
            if raw.format == "JPEG":
                raw.draft("RGB", (384, 384))
            elif raw.width * raw.height > 25_000_000:
                raise ValueError()
            raw.thumbnail((192, 192), Image.Resampling.LANCZOS)
            photo = upright_rgb(raw)
            output = io.BytesIO()
            photo.save(output, "JPEG", quality=82, optimize=True)
            return Response(output.getvalue(), media_type="image/jpeg")
    except (OSError, ValueError, Image.DecompressionBombError) as error:
        raise HTTPException(422, "A preview is unavailable for this photo") from error


@app.post("/staged-preview")
async def staged_preview(request: Request):
    # The authenticated web service streams a complete staged direct photo.
    # Never create a permanent derivative or call assessment/model services here.
    declared_size = request.headers.get("content-length")
    if declared_size and (not declared_size.isdecimal() or int(declared_size) > maximum_staged_photo_bytes):
        raise HTTPException(413, "Photo preview is unavailable")
    try:
        await asyncio.wait_for(staged_preview_slots.acquire(), timeout=15)
    except TimeoutError as error:
        raise HTTPException(503, "Photo previews are busy") from error
    try:
        with SpooledTemporaryFile(max_size=1024 * 1024) as source:
            size = 0
            async for chunk in request.stream():
                size += len(chunk)
                if size > maximum_staged_photo_bytes:
                    raise HTTPException(413, "Photo preview is unavailable")
                source.write(chunk)
            source.seek(0)
            return await run_in_threadpool(staged_preview_jpeg, source)
    finally:
        staged_preview_slots.release()
