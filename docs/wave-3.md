# Wave 3 implementation and release audit

## Baseline

The checked-out Wave 2 release passed all eight unit tests and reproduced the 18-page baseline. The existing app used Uppy/tus and a local filesystem, BullMQ transport for PostgreSQL processing rows, a direct Ollama client, and a Natural Earth world map. The original gallery was project-scoped and card-local, and memory assignment and editing depended on forms. The renderer already froze scenes and exported book PDF, pages and ZIPs.

| Brief | Production path | Verification |
| --- | --- | --- |
| §1 shell | Persistent signed-in layout, All photos, bottom account menu, profile, free beta billing and global activity | Chromium session fixtures exercise real signed routes. Authentik enrollment retains its original implementation. |
| §2 library | Account and project routes share a virtual date grid. Stable-ID range selection, group selection, inspector, bulk corrections, reuse and scoped removal | Chromium preserved seven selections across two ranges in a 1,050-photo library and kept 54 tiles mounted. Gallery reads up to 20,000 metadata records and renders visible rows. |
| §3 board | Compact and expanded views, Unsorted, ordered photo strips, batch dragging, insertion targets and keyboard/touch action buttons. An in-board library supports direct drops and a button-based equivalent. | Chromium exercised both library assignment methods and undid the drag without removing the account original. Project-locked transactions check source membership and revision. |
| §4 story | Inline title and description, retained local drafts and debounced revision-checked saves, private note cloud, regeneration, apply/keep and guarded undo | A browser run persisted inline edits and private notes. Story grounding tests require evidence-bearing sentences. |
| §5 metadata | Qualified EXIF, XMP, IPTC, HEIC/QuickTime and GPS candidates. Exact batch/directory sidecar pairing. Scoped calendar and map corrections, batch date ranges and guarded undo. | Tests cover offsets, subseconds, DST, true day-only precision, conflicts and restricted XMP parsing. Browser tests undo a bulk date range. A bounded re-extraction batch completed against three older originals. |
| §6 maps | MapLibre picker, local forward and reverse lookup, optional private PMTiles and licensed GeoJSON regions for deterministic print geometry. | Melbourne proof uses real roads and coastline. Geographic unit tests cover configured data, a single pin and the antimeridian. |
| §7 workflows | Apache Kafka acknowledged transport, PostgreSQL outbox, durable acceptance, account scheduling, lease fencing, automatic retries and a dead-letter topic. | A grouping replay survived a real broker restart. Injected HTTP 429 and authorization failures exercised retry and recovery. Killing the worker during a held request exercised lease recovery and stale-token rejection. |
| §8 progress | Owner-scoped persisted SSE cursor and polling fallback, durable photo steps, real transfer bytes and account activity | Photo steps distinguish preparation, assessment and comparing similar shots. Project grouping has a separate activity state. |
| §9 AI gateway | Private, authenticated LiteLLM task aliases and default pinned local Ollama. SigLIP2 stays local | The real proxy persisted a schema-constrained Qwen3-VL assessment in 68.8 s. An earlier cold fixture took 120.6 s. |
| §10 recommendations | Anchored v3 grades, evidence, uncertainty, versioned caches, bounded relative comparisons and cover fit | V3 is provisional. `evals/ranking.ts` accepts a private human-labelled manifest and reports Wave 2 and candidate agreement, score distributions, top-seven approval, reversal stability and timing. The human study remains a release gate. |
| §11 stacks | Expandable strips, keeper selection, comparison, scoped split/merge constraints and guarded undo. | Browser coverage verifies restoring constraints and preserving the accepted hero. The seven-photo/one-stack unit test still passes. |
| §12 storage | Streaming private local and S3 adapters, conditional promotion, byte ranges, legacy read fallback, versioned checkpoints and reference-aware photo trash. | Five simultaneous finalizations produced one original in each backend. MinIO verified object version handling and restored a checkpoint covering 212 referenced objects. |
| §13–17 delivery | Additive migrations, setup/config examples, CI, print/browser probes and this audit | See evidence and open gates below. |

## Upgrade and rollback

Run `./scripts/7book.ps1 backup` or `make backup` against an existing installation first. Use `./scripts/7book.ps1 up` or `make up` to apply migrations 004–011 and start the app. Setup and upgrade keep files and named volumes. Startup stops the legacy worker before launching the Kafka worker. The web app and renderer retain the same database and private file references.

Kafka is internal-only, with six partitions per topic and a named KRaft volume. The default single broker uses replication factor one. Hosted deployments should use three brokers, TLS/SASL, access controls and a replication factor appropriate to their cluster. The application publishes acknowledged request and dead-letter envelopes containing only reference IDs. Consumer offsets advance after the stage generation is durably accepted in PostgreSQL. Execution lanes claim accepted rows, renew leases and commit with a fencing token. A missing broker can be rebuilt from unaccepted outbox rows and expired leases. Result commits are idempotent. An ambiguous external request can consume inference time again.

For rollback, stop the Wave 3 workers first. Restore the pre-upgrade backup into fresh volumes for a complete rollback, or retain the additive schema and use the older app version while preserving a copy of new Wave 3 data. Never run the former BullMQ worker and the Kafka worker against the same live database. The previous worker does not consume Wave 3 comparison jobs.

Use `docker compose run --rm --no-deps ops npm run ops -- processing` for operator stage counts and `replay <stage-id>` to requeue an eligible stage. Keep provider diagnostics private. The UI keeps resumable transfer actions and revision-conflict recovery visible.

## Model and storage settings

See [.env.example](../.env.example). The Compose proxy maps four task aliases to the pinned local model. Override routing on the server and supply the model provenance version when changing a route. Any operator-authorized external route requires an explicit privacy mode and user-visible disclosure. The application has no automatic fallback to an external provider. Model changes preserve completed previous ratings.

Run `docker compose run --rm --no-deps image python services/image/download.py` to populate the offline SigLIP2 model volume. Follow the Wave 2 Ollama setup for the local model. Optional object storage uses `compose.s3.yml`. Set `COMPOSE_FILE=compose.yml;compose.s3.yml` on Windows or `compose.yml:compose.s3.yml` on macOS, or pass both files with `-f`. Configure a private bucket and credentials. The sample MinIO stack initializes a versioned bucket and exposes no host port.

To move existing data, retain the local volume and configure S3 with `BLOB_LEGACY_READ=1`. Use `docker compose run --rm --no-deps ops npm run ops -- blobs` to inventory referenced originals, derivatives and export files. Add `--copy` to copy and verify them. The backup wrappers keep the app writers stopped while copying referenced objects, recording source versions and SHA-256 hashes. Restore verifies the local archive and checksums, then writes missing objects to a private target bucket. A conflicting object fails verification. The target needs a compatible deployment configuration and write access. Historical S3 versions outside the app’s retained references follow the bucket’s own retention policy.

The library holds removed photos for 30 days. Photos retained by any book, saved cover or snapshot are protected. Book archiving leaves its library assets and saved downloads intact. Run `docker compose run --rm --no-deps ops npm run ops -- photo-trash 20` to count eligible tombstones. Add `--purge` for an explicit cleanup batch. Storage credentials need permission to list and delete exact S3 object versions. The cleanup and upload paths use the same content lock for reimports.

## Metadata and map sources

Manual asset corrections outrank source evidence. Explicit offset-bearing evidence outranks a timezone guess. A local time without offset stays local until a confirmed timezone can interpret it. Date-only input never becomes a midnight capture. A Takeout sidecar must match its batch, folder and exact file identity; generic creation timestamps and filesystem mtime do not stand in for capture time. Both conflicting source candidates are retained. [Google Photos export help](https://support.google.com/photos/answer/3024190) · [ExifTool tag reference](https://exiftool.org/TagNames/)

The bundled offline Melbourne data is a bounded, simplified derivative of the State of Victoria Vicmap road network and Natural Earth 1:10m land. The roads, localities and coastline use real source geometry, and print art includes attribution. The generator is `fixtures/melbourne_map.py`. An optional range-enabled PMTiles source augments the interactive picker. The default print map uses the checked-in vector source and clearly labels an area that lacks street detail. [Vicmap data catalogue](https://www.land.vic.gov.au/maps-and-spatial/spatial-data/vicmap-catalogue/vicmap-transport) · [Natural Earth terms](https://www.naturalearthdata.com/about/terms-of-use/) · [Protomaps for MapLibre](https://docs.protomaps.com/pmtiles/maplibre)

To add a licensed offline region, put a bounded GeoJSON `FeatureCollection` in `MAP_REGION_DIRECTORY`, and point `MAP_REGION_FILES` at its path under `/map-data` in the web container. Up to four files can be listed with commas. Include `name`, `version`, `attribution` and `bounds` in longitude/latitude order. Use `properties.kind` values `land`, `road` and `place`, with a `properties.name` on each place point. The web process loads these files at startup and uses them for print geometry and private place lookup. Prior snapshots keep their rendered vector paths.

Run `docker compose run --rm --no-deps ops npm run ops -- metadata 20` for a dry run against older originals. Use `--write` to update the batch or `--after=<cursor>` to move forward. Runs report changed, unchanged, conflicting and failed counts. Manual corrections and sidecars survive the refresh, and existing image derivatives and AI results are kept.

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

The Windows test run passed 14 unit tests, type checking and the production build. The browser run used a signed fixture session on an isolated copy of the Wave 2 database, a real Kafka broker and an image worker. It exercised account upload and Takeout recovery, drag to a new memory, inline edits, private notes, St Kilda place search, mobile reflow and downloadable PDF, PNG and ZIP. The flow also passed library docking, assignment without dragging, stack undo, scoped date corrections, restoration of an archived book and a trashed photo, and collection of an expired fixture photo while the prior export stayed downloadable. [Memory board](../.local/wave3-e2e/memory-board.png) · [Memory editor](../.local/wave3-e2e/memory-editor.png)

The refreshed print proof covers 1–7 photos, 18 pages including the Melbourne map and cover, exact 720 × 576 pt trims, embedded Titan One and DM Sans, accented text and high-resolution source images. The largest mean RGB difference between preview and PDF rasterization was 2.545 levels. [Book PDF](../.local/wave3-proof-followup/book.pdf) · [Contact sheet](../.local/wave3-proof-followup/contact.png) · [Melbourne map panel](../.local/wave3-proof-followup/page-02.png)

The browser command expects an isolated app, PostgreSQL/pgvector, Kafka and the image worker, with `APP_ORIGIN`, `DATABASE_URL` and `BETTER_AUTH_SECRET` in its environment file. Add `--models` to also wait for a persisted v3 rating from the configured model. Create the S3 test environment file from the backend settings in `.env.example` and target a private fixture bucket. The storage test can also run with a temporary local root. `S3_IMAGE_TEST_URL` runs a real remote-mode image service check. The pinned Kafka and LiteLLM services also started together under an isolated Windows Compose project.

Run `node --env-file=.local/wave3.env --import tsx evals/wave3-scale.ts` for the fixture scale test. Two Windows Chromium runs mounted 54 tiles and made 117 thumbnail requests across both ranges. First render took 4.8–16.2 seconds and the second-range scroll took 166–657 ms under different concurrent loads on the same machine.

Run `node --env-file=.local/wave3-faults.env --import tsx evals/workflow-recovery.ts` with a migrated, fresh `wave3_faults` database, local fixture storage and a private Kafka broker. The harness checked HTTP 429 backoff, acknowledged duplicate and out-of-order messages, reclaimed an expired worker lease, recovered a blocked provider stage and published a dead letter after retry exhaustion. It uses the database clock to expire the crashed lease and make the blocked stage due. A separate PostgreSQL restore recovered 25 fixture books, 1,601 assets, 21 analyses and seven export records.

To run the private ranking study, pass an approved fixture manifest to `node --env-file=.local/wave3.env --import tsx evals/ranking.ts .local/ranking/manifest.json`. The manifest has `photos` with `id`, relative analysis JPEG `path`, `memory`, `stack`, and human `approved` choices, plus `heldOutMemories` and `pairs` with `left`, `right`, and `choice` (`left`, `right`, or `tie`). Use at least 60 diverse, consented photos and a representative set of held-out memories. The runner performs real inference and reports to stdout. Keep manifests and reports outside source control.

## Open gates

- Held-out human ratings from 60–100 representative, approved photos, meaningful relative-ranking calibration and a quality report. Both smoke-test images rated 93. Those results verify the pipeline and leave score discrimination open.
- macOS/arm64, a physical printed proof, hosted multi-broker and hosted object-store disaster recovery, and a fresh restored authentik login.
- Whole-account identity erasure and deletion from offline backups remain operator tasks. Photo trash and reference-aware collection cover app-owned photo blobs. Hosted object-store disaster recovery still needs an exercise against the target deployment.
- Full screen-reader and physical touch coverage. Memory navigation includes a reduced-motion fallback, and search provides a keyboard alternative to a map pin.
