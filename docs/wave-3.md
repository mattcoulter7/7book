# Wave 3 implementation and release audit

## Baseline

The checked-out Wave 2 release passed all eight unit tests and reproduced the 18-page baseline. The existing app used Uppy/tus and a local filesystem, BullMQ transport for PostgreSQL processing rows, a direct Ollama client, and a Natural Earth world map. The original gallery was project-scoped and card-local, and memory assignment and editing depended on forms. The renderer already froze scenes and exported book PDF, pages and ZIPs.

| Brief | Production path | Verification |
| --- | --- | --- |
| §1 shell | Persistent signed-in layout, All photos, bottom account menu, profile, free beta billing and global activity | Chromium session fixtures exercise real signed routes. Authentik enrollment retains its original implementation. |
| §2 library | Account and project routes share a virtual date grid. Stable-ID range selection, group selection, inspector, bulk corrections, reuse and scoped removal | Chromium preserved seven selections across two ranges in a 1,050-photo library and kept 54 tiles mounted. Gallery reads up to 20,000 metadata records and renders visible rows. |
| §3 board | Compact and expanded views, Unsorted, ordered photo strips, batch dragging, insertion targets and keyboard/touch action buttons | A browser drop created a memory and persisted membership. Project-locked transactions check source membership and revision. Board undo refuses intervening edits. |
| §4 story | Inline title and description, retained local drafts and debounced revision-checked saves, private note cloud, regeneration, apply/keep and guarded undo | A browser run persisted inline edits and private notes. Story grounding tests require evidence-bearing sentences. |
| §5 metadata | Qualified EXIF, XMP, IPTC, HEIC/QuickTime and GPS candidates. Exact batch/directory sidecar pairing. Calendar and map corrections | Tests cover offsets, subseconds, invalid dates, DST, true day-only precision, conflicts and restricted XMP parsing. Existing photos keep raw evidence and cached analyses. |
| §6 maps | MapLibre picker with an optional private PMTiles archive, and deterministic regional vector art in both book preview and export | Melbourne proof uses real roads and coastline. Geographic unit tests cover city fitting, a single pin and the antimeridian. |
| §7 workflows | Apache Kafka acknowledged transport, transactional PostgreSQL outbox, durable delivery handoff, lease fencing, automatic retries and a dead-letter topic | A grouping replay queued while the broker was stopped and completed as generation 3 after restart without restarting the worker. |
| §8 progress | Owner-scoped persisted SSE cursor and polling fallback, durable photo steps, real transfer bytes and account activity | Photo steps distinguish preparation, assessment and comparing similar shots. Project grouping has a separate activity state. |
| §9 AI gateway | Private, authenticated LiteLLM task aliases and default pinned local Ollama. SigLIP2 stays local | The real proxy persisted a schema-constrained Qwen3-VL assessment in 68.8 s. An earlier cold fixture took 120.6 s. |
| §10 recommendations | Anchored v3 grades, evidence, uncertainty, versioned caches, bounded relative comparisons and cover fit | V3 is provisional. `evals/ranking.ts` accepts a private human-labelled manifest and reports Wave 2 and candidate agreement, score distributions, top-seven approval, reversal stability and timing. The human study remains a release gate. |
| §11 stacks | Expandable strips, keeper selection, comparison, scoped split/merge constraints and server conflict checks | Existing seven-photo/one-stack unit tests still pass. |
| §12 storage | Streaming private local and S3 adapters, conditional promotion, byte ranges, legacy read fallback and copy/verify inventory | Five simultaneous finalizations produced one original in each backend. Real MinIO and the Python image service exchanged originals and derivatives. |
| §13–17 delivery | Additive migrations, setup/config examples, CI, print/browser probes and this audit | See evidence and open gates below. |

## Upgrade and rollback

Run `./scripts/7book.ps1 backup` or `make backup` against an existing installation first. Use `./scripts/7book.ps1 up` or `make up` to apply migrations 004–007 and start the app. Setup and upgrade keep files and named volumes. Startup stops the legacy worker before launching the Kafka worker. The web app and renderer retain the same database and private file references.

Kafka is internal-only, with six partitions per topic and a named KRaft volume. The default single broker uses replication factor one. Hosted deployments should use three brokers, TLS/SASL, access controls and a replication factor appropriate to their cluster. The application publishes acknowledged request and dead-letter envelopes containing only reference IDs. Consumer offsets advance after the stage generation is durably accepted in PostgreSQL. Execution lanes claim accepted rows, renew leases and commit with a fencing token. A missing broker can be rebuilt from unaccepted outbox rows and expired leases. Result commits are idempotent. An ambiguous external request can consume inference time again.

For rollback, stop the Wave 3 workers first. Restore the pre-upgrade backup into fresh volumes for a complete rollback, or retain the additive schema and use the older app version while preserving a copy of new Wave 3 data. Never run the former BullMQ worker and the Kafka worker against the same live database. The previous worker does not consume Wave 3 comparison jobs.

Use `docker compose run --rm --no-deps ops npm run ops -- processing` for operator stage counts and `replay <stage-id>` to requeue an eligible stage. Keep provider diagnostics private. The UI keeps resumable transfer actions and revision-conflict recovery visible.

## Model and storage settings

See [.env.example](../.env.example). The Compose proxy maps four task aliases to the pinned local model. Override routing on the server and supply the model provenance version when changing a route. Any operator-authorized external route requires an explicit privacy mode and user-visible disclosure. The application has no automatic fallback to an external provider. Model changes preserve completed previous ratings.

Run `docker compose run --rm --no-deps image python services/image/download.py` to populate the offline SigLIP2 model volume. Follow the Wave 2 Ollama setup for the local model. Optional object storage uses `compose.s3.yml`. Set `COMPOSE_FILE=compose.yml;compose.s3.yml` on Windows or `compose.yml:compose.s3.yml` on macOS, or pass both files with `-f`. Configure a private bucket and credentials. The sample MinIO stack initializes a versioned bucket and exposes no host port.

To move existing data, retain the local volume and configure S3 with `BLOB_LEGACY_READ=1`. Use `docker compose run --rm --no-deps ops npm run ops -- blobs` to inventory referenced originals, derivatives and export files. Add `--copy` to copy and verify them. Run backup/restore with the source volumes and a consistent private bucket checkpoint before removing the fallback. Export files retain their published references. A hosted bucket checkpoint is an operator step alongside the database and local file backup.

## Metadata and map sources

Manual asset corrections outrank source evidence. Explicit offset-bearing evidence outranks a timezone guess. A local time without offset stays local until a confirmed timezone can interpret it. Date-only input never becomes a midnight capture. A Takeout sidecar must match its batch, folder and exact file identity; generic creation timestamps and filesystem mtime do not stand in for capture time. Both conflicting source candidates are retained. [Google Photos export help](https://support.google.com/photos/answer/3024190) · [ExifTool tag reference](https://exiftool.org/TagNames/)

The bundled offline Melbourne data is a bounded, simplified derivative of the State of Victoria Vicmap road network and Natural Earth 1:10m land. The roads, localities and coastline use real source geometry, and print art includes attribution. The generator is `fixtures/melbourne_map.py`. An optional range-enabled PMTiles source augments the interactive picker. The default print map uses the checked-in vector source and clearly labels an area that lacks street detail. [Vicmap data catalogue](https://www.land.vic.gov.au/maps-and-spatial/spatial-data/vicmap-catalogue/vicmap-transport) · [Natural Earth terms](https://www.naturalearthdata.com/about/terms-of-use/) · [Protomaps for MapLibre](https://docs.protomaps.com/pmtiles/maplibre)

## Verification

```powershell
npm ci
npm run typecheck
npm test
npm run build
npm run proof -- .local/fixtures .local/wave3-proof --apollo
.venv\Scripts\python.exe -m evals.inspect_proof .local/wave3-proof
node --env-file=.local/wave3.env --import tsx evals/wave3.ts
node --env-file=.local/wave3-s3-test.env --import tsx evals/storage.ts
```

The Windows test run passed 13 unit tests and built the production app. The browser run used a signed fixture session on an isolated copy of the Wave 2 database, a real Kafka broker and an image worker. It exercised account upload and Takeout recovery, reuse in a book, drag to a new memory, inline edits, private note, St Kilda place search, mobile reflow and downloadable PDF, PNG and ZIP. [Memory board](../.local/wave3-e2e/memory-board.png) · [Memory editor](../.local/wave3-e2e/memory-editor.png)

The print proof covers 1–7 photos, 18 pages including the Melbourne map and cover, exact 720 × 576 pt trims, embedded Titan One and DM Sans, accented text and high-resolution source images. The largest mean RGB difference between preview and PDF rasterization was 2.545 levels. [Book PDF](../.local/wave3-proof/book.pdf) · [Contact sheet](../.local/wave3-proof/contact.png) · [Melbourne map panel](../.local/wave3-proof/page-02.png)

The browser command expects an isolated app, PostgreSQL/pgvector, Kafka and the image worker, with `APP_ORIGIN`, `DATABASE_URL` and `BETTER_AUTH_SECRET` in its environment file. Add `--models` to also wait for a persisted v3 rating from the configured model. Create the S3 test environment file from the backend settings in `.env.example` and target a private fixture bucket. The storage test can also run with a temporary local root. `S3_IMAGE_TEST_URL` runs a real remote-mode image service check. The pinned Kafka and LiteLLM services also started together under an isolated Windows Compose project.

Run `node --env-file=.local/wave3.env --import tsx evals/wave3-scale.ts` for the fixture scale test. The Windows Chromium run mounted 54 tiles, made 117 thumbnail requests as it moved between ranges, took 16.2 seconds to first render under concurrent local services and scrolled to the second region in 166 ms. This measures one fixture on one host, including navigation and image paint.

To run the private ranking study, pass an approved fixture manifest to `node --env-file=.local/wave3.env --import tsx evals/ranking.ts .local/ranking/manifest.json`. The manifest has `photos` with `id`, relative analysis JPEG `path`, `memory`, `stack`, and human `approved` choices, plus `heldOutMemories` and `pairs` with `left`, `right`, and `choice` (`left`, `right`, or `tie`). Use at least 60 diverse, consented photos and a representative set of held-out memories. The runner performs real inference and reports to stdout. Keep manifests and reports outside source control.

## Open gates

- Held-out human ratings from 60–100 representative, approved photos, meaningful relative-ranking calibration and a quality report. Both smoke-test images rated 93. Those results verify the pipeline and leave score discrimination open.
- macOS/arm64, a physical printed proof, hosted multi-broker and hosted object-store disaster recovery, and a fresh restored authentik login.
- Complete injected restart/429 and broker-loss matrix, versioned S3 backup/restore automation, reference-aware account erasure/GC and a bounded re-extraction operator batch.
- Shared-element reverse animation, undo for stack and bulk metadata edits, cross-view gallery-to-board drag, batch date ranges, complete touch and assistive-technology coverage, and configurable print tile/geocoding providers outside the bundled region. Board moves and reordering have transactional undo and stale undo is refused. The book records its rendered map paths and source version.
