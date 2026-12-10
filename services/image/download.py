import json
from pathlib import Path

from huggingface_hub import snapshot_download

spec = json.loads((Path(__file__).resolve().parents[2] / "models.lock.json").read_text())["embedding"]
snapshot_download(spec["repository"], revision=spec["revision"], allow_patterns=[
    "*.json", "*.safetensors", "*.model", "*.txt"
])
