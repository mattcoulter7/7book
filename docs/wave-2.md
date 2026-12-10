# Wave 2 implementation and original-plan audit

The starting checkout had the M0 model, codec, sign-in and print proofs, the owner-scoped dashboard, and the first reusable-ingestion slice. The original unit tests passed. The original proof rendered 10 pages at 720 × 576 pt with Fraunces and DM Sans embedded. Chromium preview and PDF rasterization differed by at most 1.717 channel levels on the existing fixture.

| Area | Starting state |
| --- | --- |
| M0 integration | Windows and Linux amd64 proofs recorded. macOS, arm64, a representative phone-photo corpus, and physical print review outstanding. |
| M1 foundation | Authentik, account isolation, onboarding, migrations and Compose integrated. CI and a fresh Mac installation outstanding. |
| M2 ingestion | Uppy/tus, account-scoped original deduplication, durable dispatch, preparation, thumbnails and metadata exception records implemented. Asset reuse picker, analysis status and recovery controls incomplete. |
| M3 memories | Metadata parsing and schema present. Grouping, resolution and editor had no production entry point. |
| M4 photo intelligence | Legacy assessment and offline embedding proofs, schema and selection helpers present. Production tasks, cached judgments, manual correction and selection review missing. |
| M5 visual system | Shared SVG print proof and account/upload screens present. Interactive preview, cover and complete layout proof missing. |
| M6 map and export | Offline Natural Earth geometry and export tables present. Renderer entry point, snapshot creation, preflight, download and page variants missing. |
| M7 release operations | Setup, startup, shutdown, logs and doctor present. Backup/restore, update verification, operational metrics, scale and accessibility gates outstanding. |

The old print layout moved from the date baseline at 75 pt to the title baseline at 101 pt. The 37 pt title could extend into the date’s line box. Wave 2 uses font ascent and descent to advance whole line boxes in the shared preview and PDF renderer.

The bundled type uses Titan One and DM Sans. Both are distributed with their font licenses and served locally. [Titan One license](https://github.com/google/fonts/blob/main/ofl/titanone/OFL.txt) · [DM Sans](https://fonts.google.com/specimen/DM+Sans) · [WCAG 2.2](https://www.w3.org/TR/WCAG22/)

## Run the beta

Use `./scripts/7book.ps1 up` on Windows or `make up` on macOS. Use `setup` for a new installation. Startup builds the web app and PDF renderer and applies migrations before the workers start.

```powershell
./scripts/7book.ps1 up
docker compose run --rm --no-deps image python services/image/download.py
./scripts/7book.ps1 doctor
```

The image service uses the pinned SigLIP2 checkpoint in `models.lock.json`. Seed the Docker model volume once with the download command above. To use the bundled Ollama service, run `docker compose --profile local-ai up -d ollama` and `docker compose exec ollama ollama pull qwen3-vl:4b-instruct-q4_K_M`. The native Ollama instructions in [architecture.md](architecture.md) apply when `OLLAMA_URL` points to a host service. The worker checks the exact model digest before scoring.

Vision and stories share one default CPU inference slot. `VISION_CONCURRENCY` and `OLLAMA_TIMEOUT_MS` adjust capacity and timeout. The default inference timeout is ten minutes. `PHOTO_QUOTA_BYTES` caps an account’s originals and active uploads, initially 50 GiB. Photos have a 100 MiB transfer limit and a 100-megapixel decode limit. Partial transfers are recoverable for seven days. Finished exports are downloadable for 30 days.

## Implementation checklist

| Wave | Status |
| --- | --- |
| W2.0 | Baseline reproduced. Shared font metrics allocate independent line boxes for dates, titles, location and description. |
| W2.1 | Searchable project timezone, resumable file and folder entry, owner-scoped reuse, stage progress, retries, cancellation and filters. PostgreSQL is authoritative for processing. Timezone preview identifies affected timestamps and preserves confirmed assignments. |
| W2.2 | New assets use the six-dimension editorial rubric. Scores and comparisons are cached by asset and model/input identity. Memory review supports pins, hero, order, alternatives, stack corrections, focal points and membership edits. Legacy ratings remain available and upgrades are explicit. |
| W2.3 | On-demand local drafts offer guided text, cancellation, discard and partial application. The server keeps sentences grounded in the user’s own context or cached visual observations. The cover proposes the highest compatible score among saved picks and supports an accepted override. |
| W2.4 | Responsive photo, memory and book workspaces with shared-layout dashboard covers and reduced-motion treatment. Broader accessibility coverage is outstanding. |
| W2.5 | Print preflight checks text, picks, unresolved photos, place confirmation and effective PPI. Exports freeze layout, image references and font hashes. The renderer produces the full PDF, individual PDF/PNG pages and a ZIP. The optional offline map adds two pages. |

Start in **Photos**, then open **Memories** to resolve exceptions, review picks and save a story. Confirm the location or mark it unknown. In **Book**, review the cover and preflight, enable the map if wanted, and export. Export records which dependencies were resolved manually when selected photos lack completed ratings or comparisons.

## Backup and restore

`./scripts/7book.ps1 backup` and `make backup` pause services that write data, archive both databases and persistent file stores, then restart the writers that were running. The backup includes migration records, originals, cached analyses, derivatives, retained exports, the installation configuration and the authentik blueprints. Protect the archive as you would the books and installation secrets it contains.

Place the backup folder under `.local/backups` in a fresh checkout. Run `./scripts/7book.ps1 restore -BackupName <name>` or `make restore BACKUP_NAME=<name>`. Restore verifies checksums and refuses populated databases or volumes. It uses the saved installation configuration. If you maintain custom authentik blueprints, restore those files from the archive to the checkout before startup. Download model weights separately using their pinned versions.

Migration 003 is additive. To return to the earlier application and database schema, restore a pre-upgrade backup into fresh volumes.

## Verification commands

```powershell
npm.cmd ci
npm.cmd run typecheck
npm.cmd test
npm.cmd run build
npm.cmd run proof -- .local/fixtures .local/wave2-proof --apollo
.venv\Scripts\python.exe -m evals.inspect_proof .local/wave2-proof
```

The proof writes `book.pdf`, `contact.png` and the browser preview under `.local/wave2-proof`. Fixture and Chromium setup are in [architecture.md](architecture.md). Use an isolated running stack for the browser test with `DATABASE_URL`, `APP_ORIGIN` and `BETTER_AUTH_SECRET` set. It creates fixture accounts and seeds signed sessions to exercise authenticated routes. First-owner authentik enrollment was verified in the original milestone.

```powershell
node --env-file=.local/wave2-e2e/config.env --import tsx evals/wave2.ts --models
node --env-file=.local/wave2-e2e/config.env --import tsx evals/wave2.ts --scale
```

## Test evidence

- TypeScript, eight unit tests and the optimized Windows production build pass. The browser journey passes on a Windows x64 test stack with Linux amd64 PostgreSQL and Redis. It covers account-scoped access, keyboard timezone search, interrupted HEIC transfer, exact deduplication, corrupt-file handling, processing after browser closure, manual assignment, story edits, mobile reflow, offline map and immutable downloads.
- The model run used the pinned local Qwen and cached offline SigLIP2 model. Four initial fixture assessments completed in 50.7–139.7 seconds on CPU. A separate real story run exercised a stale result and title-only apply. The first free-form run invented details. The revised grounding check kept the supplied sentences in the repeated run.
- The scale run committed 102 HEIC/JPEG/corrupt-fixture transfers in 29.4 seconds. The repeated files reused three existing assets. A 523-asset gallery rendered its first page in 970 ms and its second in 1,181 ms, with 24 visible cards per page. Those timings describe one local Chromium fixture run.
- The 18-page proof covers every photo count, portrait/landscape/panorama placements, a photo cover, two map pages and accented text. All pages measure 720 × 576 pt. PDF inspection found embedded Titan One and DM Sans, full-size source image objects up to 4,048 × 3,968 pixels, and a maximum mean preview/PDF RGB difference of 2.545 levels. In a separate production export, page one’s standalone PDF and 300-PPI PNG rasterized identically to the whole-book page.
- The isolated Windows/Docker backup and restore round trip recovered both databases and both file volumes. A second restore rejected the populated destination.
- Docker built the Linux amd64 web and renderer images. A network-disabled renderer container launched Chromium 141.0.7390.37 and imported Pillow 12.2.0, pikepdf 10.0.2 and PDFium 5.1.0.

## Remaining original-plan work

- **M0 and M7.** Fresh macOS arm64 setup, hardware and codec measurements, real phone-photo and held-out calibration corpora, and physical print review.
- **M1 and M7.** CI, operational metrics and upgrade drills. A complete identity-provider restore followed by login and re-export still needs a run. The isolated restore verified both databases, both data volumes and the populated-target check.
- **M2 and M3.** Reference-aware photo erasure and garbage collection, project deletion, SSE replay, and revision-protected autosave. The editor uses explicit revision-checked saves and polling.
- **M4 and M5.** Editorial calibration beyond the included smoke cases, and shared-element transitions that reverse on return. The editor uses a short entrance transition and anchors the return to a memory card or book spread.
- **M6 and M7.** Large render and recovery acceptance cases, browser and assistive-technology coverage beyond the Chromium checks, and physical vendor proof approval.
