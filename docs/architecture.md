# 7book implementation notes

See [Wave 3](wave-3.md) for current deployment and the latest verification, and [Wave 2](wave-2.md) for the previous beta and original-plan audit. This document preserves the initial integration results.

## M0 integration results

Reference machine, 10 December 2026. Windows x64 on a Razer Blade 14 with a Ryzen 9 6900HX, 16 GB RAM, and an RTX 3070 Ti Laptop GPU with 8 GiB VRAM. Running Docker Desktop with WSL 2.4.13.0 and Docker Engine 28.0.4. Container and model pins live in the Compose files, Dockerfiles, package lock, Python requirements, and model lock.

| Integration | Result on the reference machine |
| --- | --- |
| Node 22.22.0 and Next.js 15.5.29 | The pinned npm install and production build completed. |
| PostgreSQL 16.12 and pgvector 0.8.1 | The two pinned Compose database services started on Linux amd64. The 7book migration applied successfully. |
| Caddy, Redis, and authentik 2026.11.0 | The Compose services started and the 7book blueprint applied. A Chromium smoke run exercised a one-use owner enrollment, verified OIDC callback, profile setup, creation of a private book, anonymous access denial, and sign-out. The provider explicitly enables the authorization-code grant and includes scoped claims in the ID token. |
| Ollama 0.40.21 | Native loopback service started with cloud disabled. The downloaded Qwen3-VL 4B instruct Q4_K_M manifest matched the complete digest in `models.lock.json`. A cold CPU-only request passed strict schema validation in 224.3 s. The runner peaked at about 4.0 GiB of working set in the sampled run. The first Vulkan request exceeded the 240-second deadline on driver 516.95. |
| SigLIP2, Torch 2.9.1 CPU, and Transformers 4.57.3 | Offline extraction returned finite, unit-normalized 768-dimensional vectors. Windows requests took 14.3 s with model load, then 0.44 and 0.86 s. The Linux amd64 run with networking disabled reproduced the results and peaked at about 961 MiB RSS. Cosine similarity was 0.998 for the same scene with different orientation encoding and 0.840 for the two different synthetic scenes. |
| Pillow 12.2.0 and pillow-heif 1.3.0 | The same fixture checks passed on native Windows and in the Linux amd64 image, including JPEG and HEIC orientation, sRGB derivative profiles, removal of derivative EXIF, independent time and location gaps, and HTTP 422 handling for corrupt input. The Linux check used ExifTool with networking disabled. |
| Playwright 1.56.1, Chromium 141.0.7390.37, pikepdf 10.0.2, PDFium 5.1.0 | Ten verified PDF pages from the shared SVG scene. Every media and crop box was 720 × 576 points. Fraunces SemiBold and DM Sans Regular were embedded. Text remained extractable and all seven JPEGs retained their original pixel dimensions, including the 4,048 × 3,968 Apollo 11 scan. |

The pinned SigLIP2 checkpoint advertises the `siglip` architecture with a convolutional patch projection. Transformers selects `SiglipModel` using the checkpoint configuration. Load `AutoImageProcessor` and its pinned processor revision separately from the model. This keeps image-only inference offline and avoids constructing a text tokenizer.

Chromium renders the same React SVG page in the HTML and PDF proofs. Font subsets and Unicode ranges come from the installed Fontsource packages. The proof records each embedded font file’s SHA-256 in `.local/proof/scene.json`. Proof pages cover memories with one, two, three, and seven photos.

Rasterized PDF pages were compared with the 1,440-pixel-wide browser preview. Both images were reduced to half size for comparison to reduce differences from edge sampling. The largest per-page mean difference for any RGB channel was 2.544 on a 0–255 scale, below the reference proof threshold of 3.

The photographic proof uses NASA image AS11-40-5903, photographed by Neil Armstrong and digitized by the Project Apollo Archive. The sample stays under `.local/fixtures/apollo.jpg`. The source records the original’s 4,048 × 3,968 dimensions and SHA-1 `849f92e74994c107ed54c46b599f1b42878fc006`. [Image and attribution](https://commons.wikimedia.org/wiki/File:A_Man_on_the_Moon,_AS11-40-5903_(21039130393).jpg)

Docker Desktop reserved TCP 56379 on this machine. The development override defaults to 16379 for Redis and accepts `DEV_REDIS_PORT` and `DEV_DB_PORT` for conflicts. Browser requests use the canonical `.localhost` origins. Node on this Windows host requires local name resolution for those origins. Containers use the Caddy aliases in Compose.

SQL migration checksums use LF line endings. Existing databases with a Windows CRLF checksum are updated to the equivalent LF checksum under the migration lock. This supports rerunning migrations when restoring onto a different host OS.

M0 still needs platform checks on macOS and Linux arm64, representative phone-photo and print review, and a labelled held-out corpus for quality thresholds. M1 starts with the signed-in dashboard, profile, owner-scoped project creation, and partial Compose operations. The book uploader and photo gallery are the first M2 slice. The account photo-library picker, memory editing, and production export remain open.

## Start the foundation stack

Start Docker Desktop and run `./scripts/7book.ps1 setup` from PowerShell on a fresh Windows checkout. The matching Make target is `make setup`. Setup creates the local secrets file once, starts the database, app, gateway, Redis, and authentik, and prints a one-use owner enrollment link. The enrollment flow opens 7book sign-in automatically. Choose your timezone when the profile form appears. If an earlier enrollment opened the authentik dashboard and showed a permission error, use the account you already created to [sign in to 7book](http://7book.localhost:8080/api/auth/oidc/start).

Use `up`, `down`, `logs`, and `doctor` with either wrapper. `down` keeps the named volumes. On the reference machine, `.env` points the app and doctor at the native Ollama service via `http://host.docker.internal:11434`. The local server startup command is below.

## Upload photos to a book

Open a book and use **Choose photos**, **Choose folder**, or the drop area under **Upload photos**. 7book accepts JPEG, PNG, WebP, HEIC and HEIF up to 100 MiB per file. Choose the same files again to resume interrupted transfers within seven days. The upload manager continues transfers during navigation within 7book. Closing the browser pauses transfer of any bytes still on the device.

PostgreSQL records the upload before the first chunk. BullMQ runs the durable ingestion tasks and the image service creates private thumbnails and derivatives. Files whose bytes match an existing asset in the same account reuse that asset. The worker can finish a saved upload after the browser closes, and removes completed staging links after one day. **Profile** sets the default timezone for new books. Each book has its own **Photo timezone** control for camera timestamps without an offset.

## Re-run the proofs on Windows

Use Node 22.22.0 and Python 3.12. The package manager and model download steps require network access. The fixtures and generated output stay in the ignored `.local` directory.

```powershell
npm.cmd ci
uv venv --python 3.12 .venv
uv pip install --python .venv\Scripts\python.exe --index https://download.pytorch.org/whl/cpu -r services/image/requirements.txt pikepdf==10.0.2 pypdfium2==5.1.0
npm.cmd exec -- playwright install chromium
.venv\Scripts\python.exe -m fixtures.generate
.venv\Scripts\python.exe -m evals.images
npm.cmd run proof
.venv\Scripts\python.exe -m evals.inspect_proof
npm.cmd test
```

Save the optional Apollo 11 sample as `.local/fixtures/apollo.jpg` and run `npm.cmd run proof -- .local/fixtures .local/proof --apollo` to include it in the same geometry and font checks.

Download the pinned embedding model once, then validate it with offline mode enabled.

```powershell
$env:HF_HOME = Join-Path (Get-Location) '.local/huggingface'
.venv\Scripts\python.exe services/image/download.py
$env:HF_HUB_OFFLINE = '1'
.venv\Scripts\python.exe -m evals.images --embeddings
```

The workspace on the reference machine has the verified standalone Ollama 0.40.21 release under `.local/ollama/runtime` and its downloaded models under `.local/ollama/models`. To restart that local service after a reboot, run the following from the repository in PowerShell. The Windows archive and its published checksum are available from the [pinned Ollama release](https://github.com/ollama/ollama/releases/expanded_assets/v0.40.21).

```powershell
$env:OLLAMA_HOST = '127.0.0.1:11434'
$env:OLLAMA_MODELS = Join-Path (Get-Location) '.local/ollama/models'
$env:OLLAMA_NO_CLOUD = '1'
$env:OLLAMA_NUM_PARALLEL = '1'
$env:OLLAMA_MAX_LOADED_MODELS = '1'
$env:CUDA_VISIBLE_DEVICES = '-1'
$env:OLLAMA_VULKAN = '0'
& .local/ollama/runtime/ollama.exe serve
```

In a second terminal, run the assessment harness against the prepared synthetic images. Optionally pass a local image path for a one-image run. `OLLAMA_CPU_ONLY=1` requests CPU inference and can also be supplied to Compose.

```powershell
$env:OLLAMA_CPU_ONLY = '1'
npm.cmd run eval
```
