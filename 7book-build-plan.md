# 7book — Build plan and Codex handoff

**Revision:** 1.0  
**Prepared:** 10 December 2026  
**Status:** Proposed implementation specification. Product defaults are decided below so development can begin. Model performance, clustering thresholds, print appearance, and platform compatibility must pass the named validation gates.

Current implementation progress and measured results are in [the architecture notes](docs/architecture.md).

## 1. Product intent

**7book turns a collection of photos into a beautiful book of memories. Each memory has up to seven distinct photos and occupies exactly two facing landscape pages.**

The promise is simple: **“Your memories. Seven photos or fewer.”** A supporting line can be: **“You remember it. We make it a book.”**

The user edits memories: their photos, title, short description, location, and order. The application owns the book’s typography, layout, palette, and page composition through one carefully designed style, **the 7book style**.

The experience should feel warm, playful, colorful, calm, and quick. It must also work well with imperfect real photo collections: missing EXIF, thousands of burst shots, inconsistent clocks, HEIC files, slow computers, and interrupted uploads.

### 1.1 Non-negotiable product rules

1. Each included memory produces exactly two facing pages.
2. Each included memory contains between one and seven selected photos.
3. Automatic and manual selections contain at most one photo from each active near-duplicate stack.
4. Seven is a maximum. Four distinct shots can make a complete memory.
5. Memories are the only editing surface for memory spreads. Book title/front-artwork content is project metadata; there is no editable book canvas.
6. A photo missing either capture time or location requires explicit user grouping or confirmation. Suggestions are allowed; silent resolution is not.
7. Upload, metadata extraction, and AI work run progressively. The user can proceed to Memories immediately.
8. Successful photo assessments and image embeddings are reusable across the same account’s projects.
9. Background jobs never overwrite a user’s accepted grouping, writing, selection, hero, or focal-point choices.
10. One style and one physical page size ship in v1.
11. The complete book and individual pages can be exported in high resolution.
12. The core application, identity provider, storage, and AI can run locally. A cloud AI provider is optional.

Incomplete draft memories may temporarily have no valid selection. Show an honest placeholder in preview; the 1–7 rule applies to generated, exportable memory spreads, and incomplete drafts cannot pass export readiness.

### 1.2 Assumptions and concrete defaults

| Area | Decision |
| --- | --- |
| “authentic” | Interpret as **authentik**, connected through OpenID Connect. |
| Account scope | Separate private accounts on one instance; each account owns its assets and projects. Shared editing is deferred. |
| Book size | Exactly **10 × 8 inches landscape per page**, a 20 × 8 inch open spread. This is a generic product format, not a printer-specific template. |
| Memory fields | Title, short description, and location label. Capture date/range is supported and may remain unknown. |
| Unknown location | “Location unknown” is a valid explicit user choice; coordinates are optional. |
| Photo reuse | Account-level asset collection with project references. Re-uploading identical bytes or choosing an existing asset reuses analyses. |
| Default AI | Local Ollama vision model plus a separate local image embedding encoder. |
| Default storage | Private Docker volume with a filesystem storage adapter. |
| Map | Optional two-page whole-book map, generated from confirmed memory coordinates. |
| Cover | Generated title/front artwork; a manufacturer-specific spine/wraparound cover is deferred. |
| Installation | Docker Compose, GNU Make entry points, and matching native PowerShell commands. |
| Versioning | Pin tested packages, container images, model revisions, fonts, and renderer versions during the first implementation milestone. |

The format assumption can be changed before layout work begins. Do not implement a size picker.

### 1.3 Scope for the first complete release

Include project creation, reusable uploads, background processing, clustering, exception resolution, memory editing, stack inspection, up-to-seven selection, book preview, one style, optional map, full/page exports, authentication, backups, and Windows/macOS setup.

Defer collaborative editing, public sharing, payments, print ordering, multiple styles/sizes, face recognition or named-person search, video books, RAW processing, a mobile-native application, cloud photo-library imports, and vendor-specific PDF/X/CMYK/cover manufacturing integrations.

An API interface for optional remote vision inference belongs in v1. Only local inference must be implemented and validated for the core release. Add a remote provider only if requested during implementation or needed as an explicitly chosen deployment mode.

## 2. User experience and screen specification

### 2.1 First run

A fresh local installation presents **“Create your 7book account”** through a one-use owner enrollment flow in authentik. After identity creation and verified login, 7book creates the app profile and asks for display name and default timezone.

An existing authorized authentik identity receives a 7book profile at first login. Credentials remain with authentik. Details of safe provisioning are in section 13.

### 2.2 Project dashboard

Show book-shaped project cards with a generated cover preview, title, number of memories, photo count, and concise status. Main action: **“Make a book.”**

Creating a project asks only for a working title. The user can rename it later. The account’s timezone is a proposed interpretation for camera timestamps that lack an offset; the import UI must make that assumption visible and correctable.

### 2.3 Add photos

Support drag/drop, file picker, folder selection where the browser allows it, and **“Choose from my photos”** for previously uploaded account assets.

Use a persistent upload manager above the route level so moving to Memories does not abandon local file handles. Start transferring immediately with bounded concurrency. Begin processing each file once its bytes arrive; do not wait for the complete batch.

Show distinct counts:

- Photos uploaded and still transferring.
- Photos grouped.
- Photos needing a memory.
- Photos analysed.
- Memories with photo suggestions ready.

Provide **“Continue to memories”** immediately. Empty states explain that memories will appear as metadata becomes available.

Once files are on the server, processing continues if the browser closes. Uploading bytes that have not reached the server still depends on the browser. Resume incomplete uploads on return, requesting file reselection if the browser requires it. Uppy and tus provide the intended resumable-upload foundation. [S3][S4]

### 2.4 Memories workspace

Desktop layout: a narrow memory list/timeline, a main memory editor, and an optional generated-spread preview. At narrow widths, use a single column with clear navigation between list and memory.

Each memory card shows its title, date/range if known, location, a small contact sheet, selected count such as **“5 of 7”**, and any action needed.

The editor contains:

- Title and short description.
- Location label and optional confirmed map point.
- Capture date/range, with unknown values supported.
- Selected photos, ordered for the story.
- All photos, with similar alternatives collapsed into stacks.
- Actions to pin/unpin, exclude from selection, choose hero, replace a stack representative, and adjust a focal point.
- Actions to move photos, split or merge memories, reorder memories, and exclude a memory from this book.

Use contextual controls rather than exposing all actions at once. Always supply keyboard/button alternatives to drag-and-drop.

Text autosaves. Show “Saving…” and “Saved” honestly. Resolve simultaneous edits with revision checks, preserving the unsaved local draft if a conflict occurs.

### 2.5 Exception inbox

Name this **“Photos needing a memory”** in the interface.

Show why each photo needs help: missing time, missing location, conflicting metadata, or uncertain boundary. Batch selection is essential. Display unsupported/corrupt files in a separate upload-issues group with retry, replacement/re-upload, and exclusion actions. Assigning a file to a memory cannot resolve a decode error.

Available resolutions:

1. Assign selected photos to an existing memory.
2. Create a memory from them.
3. Accept a suggested assignment/group.
4. Correct metadata and explicitly rerun grouping for those photos.
5. Exclude the photos from the project.

A user assignment resolves the grouping issue without requiring invented time or GPS data. Record who made the assignment and its provenance.

Do not offer an indiscriminate “ignore all exceptions” operation. A batch confirmation must show the concrete assignments being accepted.

### 2.6 Book view

Use a read-only facing-page preview, a compact spread navigator, and zoom. Display the project’s current render revision and whether improved suggestions are waiting.

Clicking a spread opens its memory, preserving book position. Returning to the book returns to that spread. Editing a memory should invalidate only affected render work where possible.

Book settings are limited to title/front artwork content, memory order, map inclusion, and export. The book view may link to memory editing but never exposes a layout canvas, text placement handles, font menus, or theme picker.

### 2.7 Export

The export dialog shows page count, format, photo-resolution warnings, and unresolved blockers. The primary action is **“Download book PDF.”** Additional actions provide an individual page and a ZIP of pages.

Explain what needs fixing in memory language: **“Two memories still need photos”**, **“Choose a home for these three photos”**, or **“This photo may look soft at this size.”**

### 2.8 Interaction and accessibility requirements

Use warm color, rounded controls, spacious photo cards, and restrained transitions around 150–220 ms. Respect reduced-motion preferences. Avoid animations that delay work.

Provide visible focus, usable touch targets, accessible labels, a non-color indication of progress/errors, meaningful image descriptions, and navigable dialogs. Aim for WCAG 2.2 AA; verify contrast rather than assuming a pastel palette is readable. [S24]

The user should never need to understand embeddings, cosine distance, queue jobs, or inference settings to make a book.

## 3. Visual direction: the 7book style

### 3.1 Brand system

Use the lowercase wordmark **7book**. The seven can become a subtle motif in progress indicators or empty-state artwork, without placing decorative sevens throughout the book.

Starting design tokens:

| Token | Value | Intended use |
| --- | --- | --- |
| Paper | #FFF8EF | App canvas and warm book backgrounds |
| Ink | #29243A | Primary text and high-contrast controls |
| Coral | #F47A62 | Selected accents and cheerful illustration |
| Butter | #F3D66B | Secondary surfaces |
| Periwinkle | #AAA8EB | Secondary surfaces |
| Mint | #B9DCC5 | Secondary surfaces |

Use dark text on pastel surfaces. Photographs dominate the book; the application can carry more color than the printed spreads.

Typography direction: an expressive serif such as Fraunces for editorial headings, paired with a readable sans-serif such as DM Sans for body and interface text. Resolve the actual font files, supported glyphs, embedding permissions, and licenses in the style milestone. Bundle the chosen files so preview/export never depend on a font CDN.

The style should feel friendly and composed. Avoid excessive photo rotation, decorative tape, fake scrapbooking clutter, and heavy shadows on printed pages.

### 3.2 One style, several automatic compositions

The one preset contains art-directed internal templates for photo count and aspect-ratio combinations. Users never choose a template.

Each memory receives a stable palette accent from the approved set, persisted as part of its presentation intent. Rewriting a description must not randomly change its colors.

Require a reviewed visual proof of counts 1, 2, 3, and 7 before completing the template engine. A coherent design system is a release requirement, not a final layer of cosmetic CSS.

## 4. Recommended implementation stack

Use a modular application with separate workers for expensive work. Keep domain logic in shared packages, not in route components.

| Layer | Recommendation | Responsibility |
| --- | --- | --- |
| Web application | Next.js, React, TypeScript | Project UI, memory editor, book preview, authenticated control API |
| UI foundation | Tailwind CSS and accessible primitives such as Radix UI | Design tokens, controls, responsive layouts |
| Client server-state | TanStack Query | Incremental updates, optimistic edits, invalidation |
| Validation | Zod with shared contracts | API payloads, model-output validation, domain rules |
| Database | PostgreSQL with pgvector | Durable application state, analyses, embeddings, jobs, revisions |
| Data access | Drizzle ORM plus explicit SQL migrations | Typed ordinary queries, controlled vector/index/constraint migrations |
| Background queue | BullMQ with Redis | Scheduling, retries, concurrency limits |
| Application worker | Separate Node/TypeScript process | Pipeline orchestration, clustering, selection, durable writes |
| Image service | Python FastAPI, Pillow/pillow-heif, ExifTool, PyTorch/Transformers | Image normalization, metadata, technical features, image embeddings |
| Vision inference | Local Ollama | Structured qualitative assessment |
| Upload | Uppy + @tus/server with filesystem store | Resumable streaming upload under the app origin |
| Book rendering | Shared layout package + React/SVG print components + Playwright/Chromium | Preview scene and high-resolution PDF generation |
| PDF utilities | pikepdf plus PDFium-based rasterization | Page assembly/splitting, box inspection, PNG exports and proof images |
| Identity | authentik + Better Auth OIDC/session integration | Enrollment, login, secure app sessions |
| Reverse proxy | Caddy | App/auth routing, TLS in production |
| Packaging | Docker Compose, Makefile, PowerShell wrapper | Repeatable local setup and operations |

Next.js supports Node/Docker self-hosting and recommends a reverse proxy. Drizzle documents pgvector column/query support. The tus Node server documents a Web Request/Response handler for Next.js App Router, so upload can remain within the application’s Node runtime. [S1][S2][S4]

Use a Node runtime for authenticated APIs and uploads. Do not deploy background work through request-lifetime hooks.

The Python service has no independent queue and does not mutate project/memory tables. The TypeScript worker owns workflow transitions and passes bounded jobs to it.

### 4.1 Runtime topology

~~~mermaid
flowchart TD
    Browser["Browser"] --> Proxy["Caddy"]
    Proxy --> Web["Next.js app"]
    Proxy --> Auth["authentik"]
    Web --> DB["PostgreSQL and pgvector"]
    Web --> Files["Private photo storage"]
    DB --> Dispatch["Outbox dispatcher"]
    Dispatch --> Queue["Redis and BullMQ"]
    Queue --> Worker["Application worker"]
    Worker --> Images["Image and embedding service"]
    Worker --> Vision["Local vision model"]
    Worker --> DB
    Worker --> Files
    Queue --> Render["Export worker"]
    Render --> Files
    Render --> DB
~~~

The diagram describes logical boundaries. The dispatcher can run in the application worker process. The export worker can share an image with the application worker while running as a separate process with a separate concurrency budget.

### 4.2 Deployment simplicity

Default containers: gateway, web, worker, renderer, image-service, PostgreSQL, Redis, authentik server, authentik worker, and local Ollama. A setup/migration utility is an on-demand container.

For small installations, one PostgreSQL server can host separate 7book and authentik databases with separate restricted roles. Use a supported PostgreSQL major compatible with the pinned authentik release; establish the tested version in M0.

A private named volume is sufficient for originals and derivatives. Define a storage interface from the start, but defer an S3 adapter unless required. A dedicated object-storage server is unnecessary for the default single-host installation.

Current authentik releases no longer require Redis; 7book still uses Redis for its own queue. Do not mount the Docker socket into authentik for an OIDC-only integration. [S12][S13]

## 5. Domain model and persistence

### 5.1 Central distinction

**An asset is a reusable photo. A memory is project-specific editorial content. A spread is a deterministic rendering of a memory.**

Reusing an asset does not reuse the previous project’s memory membership, title, crop, or selection. Those are independent.

All owned rows carry account/owner scope, either directly or through constrained parent relationships. Every API, job, media route, and download must enforce ownership.

### 5.2 Required tables

| Entity | Principal fields and purpose |
| --- | --- |
| User / identity / session | Better Auth tables plus explicit verified issuer/subject identity mapping and app profile |
| Project | Owner, title, timezone assumption, style version, fixed size ID, map flag, revision, timestamps |
| ImportBatch | Project, client batch ID, state, counts, closed timestamp |
| UploadSession | Owner, project, expected size, received offset, temporary key, expiry, completion state |
| Asset | Owner, original SHA-256, immutable storage key, byte count, media type, upright dimensions, deletion state |
| AssetMetadata | Raw extracted JSON, extractor version, capture-local time, offset/timezone, interpreted UTC, GPS, provenance and confidence |
| AssetDerivative | Asset, purpose, preprocessing version, dimensions, checksum, private storage key |
| AssetAnalysis | Asset, analysis kind, model digest, schema/prompt/preprocess versions, status, validated JSON, timing |
| AssetEmbedding | Asset, embedding-space ID, preprocessing version, normalized vector(768), dimension |
| ProjectAsset | Project, asset, inclusion state, project-specific metadata overrides, import order |
| Memory | Project, order key, text/location fields, date range, provenance per field, revisions, review state |
| MemoryAsset | Memory, project asset, membership provenance, selection intent, manual pin/exclusion, story order, hero/focal-point settings |
| ClusteringException | Project asset or boundary, reason, suggested resolutions, status, resolution provenance |
| PhotoStackRevision | Memory, membership revision, detector version, active/proposed state |
| PhotoStackMember | Stack revision, stack ID, memory asset ID |
| StackOverride | Manual together/apart constraints and their scope |
| SelectionRevision | Memory, input revisions, algorithm versions, selected IDs, rationale, active/proposed state |
| SelectionItem | Selection revision, memory asset, active stack ID, position, selected-by source |
| ManualReviewResolution | Memory, reviewed membership/stack/selection revisions, bypassed task/version IDs, reviewer, timestamp |
| ProcessingTask | Logical input key, kind, stage, state, lease, attempts, error category, output reference |
| OutboxEvent | Durable event/task dispatch record and publication state |
| ProjectEvent | Monotonic sequence, owner/project, revision, event type, bounded payload |
| BookSnapshot | Immutable editorial JSON, source asset/analysis references, layout and renderer versions, content hash |
| ExportJob / ExportArtifact | Snapshot, variant, state, warnings, page manifest, private file keys, checksums, retention |
| AuditEvent | Significant user changes, reanalysis decisions, deletions, and administrative operations |

Store location as a label plus optional latitude/longitude, coordinate precision/source, and status. A free-text label must not silently acquire guessed coordinates.

Keep raw metadata immutable. A project-specific correction overrides the effective interpretation for that project. A future “correct for all projects” action would be an explicit separate operation.

### 5.3 Constraints and transaction rules

Implement and test:

- Unique asset key: owner ID + original SHA-256.
- Unique project attachment: project ID + asset ID.
- A project asset belongs to at most one active memory in that project.
- Analyses are unique by asset, analysis kind, model, prompt, schema, and preprocessing version.
- Embeddings are unique by asset and embedding-space/preprocessing version.
- Selection position is in 1…7 and unique within a selection revision.
- Selected memory assets and stack IDs are unique within that selection revision.
- Selected assets must belong to that memory and current stack revision.
- Each active selection references the exact active membership and stack revisions.
- A nonempty included memory must have 1…7 valid selected assets before export.
- The hero must be among selected assets.
- All cross-entity references remain within the same owner/project.

Use foreign/composite keys where appropriate. Use a transaction with a locked memory row to validate and atomically activate stack and selection revisions together. A simple CHECK constraint cannot count arbitrary related rows; combine uniqueness, constrained positions, transactional validation, and a deferred trigger where needed.

Use integer revisions or equivalent optimistic concurrency tokens. PATCH operations carry an expected revision; stale edits return a structured conflict without destroying the local draft.

Membership edits reconcile dependent state in the same transaction. A move or exclusion removes the affected selection and hero reference, preserves remaining pins, and activates consistent replacement membership/stack/selection revisions. A split distributes surviving selections to the new memories. A merge preserves compatible pins; if it would combine more than seven pins or conflicting stack constraints, return a reviewable conflict and require the user's choices before committing. Do not discard accepted pins silently. An affected memory may temporarily have zero selected photos and a needs-selection state while editable; it cannot export in that state.

### 5.4 Cache identity

Original byte hash establishes asset identity, not filename. A renamed file with identical bytes is the same asset.

A processing cache key includes:

~~~text
asset ID
analysis kind
model repository + exact digest/revision
prompt version
schema version
preprocessing version
input representation checksum
~~~

Keep metadata extraction, technical analysis, vision assessment, and embeddings independently versioned. Changing the title-generation prompt must not invalidate the image embedding.

A second project using an already analysed asset makes **zero new quality-model and embedding calls by default**. Cross-account cache discovery is not exposed. Existing successful assessments are reused even if the software's suggested model default has changed; incompatible cached schemas require an explicit upgrade/manual-review decision, never silent reanalysis.

Edited/recompressed/cropped bytes are a new asset in v1. Perceptual similarity groups related images; it does not overwrite original identity.

Existing projects retain their analysis versions. A software/model upgrade does not rescore the collection automatically. An explicit “Update photo suggestions” action creates new analyses and a reviewable proposal.

Pin one embedding space at the account level until an explicit migration is accepted, and pin it in each project. Newly added assets use that space so cached and new images remain comparable. If an explicitly migrated collection contains incompatible spaces, offer the necessary targeted re-embedding as a named user-approved operation or a manual review path; never mix vectors or make unannounced model calls. Quality-score calibration/version adapters must also be explicit when interpreting cached assessments from different accepted versions.

## 6. Upload, normalization, and background processing

### 6.1 Upload contract

Support JPEG, PNG, WebP, HEIC, and HEIF still images in v1. Test these on both CPU architectures. A Live Photo’s still image can be accepted; clearly report that its paired video is not used. Report unsupported RAW/video/animated files instead of silently dropping them.

Pillow-heif provides the intended HEIF decoding layer over libheif. The actual packaged codec path and modern phone samples are a release gate. [S15]

Use streaming resumable uploads with a default concurrency of three and an operator-configurable limit. Never buffer a complete photo batch in web-server memory.

Validate claimed size, decoded MIME, dimensions, and actual image decode. Set documented file-size and decoded-pixel limits, initially 100 MiB and 100 megapixels per still, subject to M0 memory measurements. Errors must identify the offending photo and permit the rest of the batch to continue.

Client fingerprints help resume uploads but are not trusted asset hashes. Compute SHA-256 on the server. First atomically promote the completed file to its immutable storage key; then commit the asset, project attachment, and outbox record in one PostgreSQL transaction. The filesystem and database do not share a transaction.

Reconcile completed staging uploads after a crash between file finalization and DB commit. Remove abandoned temporary uploads after a documented expiry; do not confuse them with permanent originals.

### 6.2 Per-asset processing graph

~~~text
upload complete
  -> validate / hash / deduplicate
  -> preserve immutable original
  -> extract metadata and produce upright working image
  -> metadata clustering and exception suggestions

upright working image
  -> thumbnails / preview derivatives
  -> deterministic technical features
  -> image embedding
  -> structured vision assessment

memory membership + sufficient analyses
  -> proposed stacks
  -> proposed selection
  -> generated memory text suggestions
  -> generated spread preview
~~~

The branches execute independently where practical. A slow VLM must not prevent metadata grouping or memory editing.

Produce at least a thumbnail, a screen preview, an analysis image, and print derivatives on demand. Suggested long-edge sizes are 320 px, 2048 px, and 1536 px for the first three; embedding preprocessing follows its pinned model processor.

Normalize orientation once. Preserve the original ICC profile, then convert working/print derivatives deliberately to sRGB. Test wide-gamut phone images, HEIC, HDR/gain-map input, transparency, grayscale, and missing profiles. Document the SDR tone-mapping policy; do not silently publish washed-out HDR conversions.

Strip GPS and incidental EXIF from browser/model derivatives unless specifically required for the requested operation. The extracted metadata remains in the database.

### 6.3 Queue reliability

PostgreSQL is the durable task ledger. Redis transports work.

In the same DB transaction that records a required state change, insert its processing task/outbox record. The dispatcher places a stable logical job into BullMQ. Workers claim leases, heartbeat, validate input revisions, and commit outputs idempotently.

Use separate concurrency budgets for metadata/derivatives, VLM calls, embeddings, and exports. Start local VLM concurrency at one. CPU work must not block the Node event loop or prevent queue-lock renewal.

Set bounded retries with exponential backoff and jitter. Distinguish transient network/provider errors, invalid model JSON, missing models, unsupported files, and permanent decode errors. Exhausted tasks remain visible with “Retry” and a manual path.

Use Redis persistence and noeviction; reconcile outstanding DB tasks after Redis loss. BullMQ’s guidance supports idempotent jobs and production persistence. [S5][S6]

Do not claim exactly-once inference billing. A remote request can finish immediately before a crash loses its response. Store successes durably and use provider idempotency if available, while treating this uncertainty window honestly.

### 6.4 Progress delivery

Use authenticated server-sent events for progress and proposal notifications, backed by monotonic project event IDs. On reconnect, replay retained events or return a fresh project summary if the cursor is too old. Polling is an acceptable fallback.

Events identify the project, relevant asset/memory, revision, stage, and status. Keep image bytes, raw model prompts, and full EXIF out of events and logs.

Ensure proxy configuration permits streaming. Persist progress before publishing it.

## 7. Memory clustering and exception rules

### 7.1 Metadata provenance

Store the raw capture time, interpreted local time, known offset/timezone, UTC value if derivable, original tag names, GPS coordinates, and any user correction.

Prefer capture-related EXIF/XMP values such as DateTimeOriginal, subseconds, and OffsetTimeOriginal; ExifTool’s official tag definitions document those fields. [S16]

File modification time, upload time, filename dates, and visual guesses are not authoritative capture metadata. They may be shown as explicit suggestions.

For timestamps lacking an offset, let the user confirm an import timezone assumption. Keep that assumption separate from original metadata. Mixed devices, clock drift, daylight-saving ambiguity, and travel across timezones need review when they affect grouping. Do not infer a single UTC time with false certainty.

### 7.2 Eligibility and exceptions

Automatic grouping is eligible only when a photo has a trustworthy capture time interpretation and valid coordinates.

Create an exception when:

- Capture time is absent or invalid.
- Coordinates are absent or invalid.
- Metadata conflicts or implies an implausible sequence.
- Timezone/device-clock ambiguity changes likely grouping.
- Group membership or a boundary is ambiguous.

A missing-field photo may be visually or temporally close to a memory, but only the user can accept that assignment.

Treat zero latitude or zero longitude as potentially valid. Detect suspected placeholder coordinate pairs conservatively; do not discard real equator/meridian photos automatically.

A one-photo memory is valid. A photo that is definitely separate can become a singleton automatically. Uncertainty, rather than singleton count, determines whether review is needed.

### 7.3 Initial deterministic algorithm

Use a time-sorted sweep plus bounded geographic consistency, with uncertainty recorded:

1. Separate exception photos.
2. Sort eligible photos by effective capture time and stable asset ID.
3. Build candidate sessions using time-gap and geographic rules.
4. Bound maximum span and distance from a representative to avoid a long chain merging an entire trip.
5. Produce proposed memberships, evidence, and uncertain boundaries.
6. Preserve accepted/manual boundaries; new imports create proposals around them rather than moving accepted photos.

Initial hypotheses to evaluate: a 90-minute gap, a geographic move around 2 km, and a maximum automatic session span around 6 hours. These are tunable internal constants, not facts about human memories. Combine time, spatial accuracy, and travel plausibility; do not force every 2 km movement to become a separate memory.

Use ordinary Haversine distance for this small-scale clustering. PostGIS is not required in the first release.

Do not merge different events because embeddings look similar. Two beach visits on different days can be separate memories.

### 7.4 Stable incremental behavior

Provisional memories may evolve as an import batch completes. Preserve stable IDs when possible, and retain lineage for merge/split operations.

The first user edit or acceptance protects the affected fields and membership. Later jobs can offer **“New suggestions available.”** They cannot silently change accepted content.

Maintain separate membership, text, stack, and selection revisions so an unrelated text edit does not invalidate reusable photo analysis.

### 7.5 Titles and descriptions

Suggest titles from confirmed location/date context and visible scene summaries. Descriptions should use supplied facts and observable content. Do not invent names, relationships, feelings, exact locations, or an event backstory.

Use neutral initial text when facts are scarce. The user can write the real memory.

Suggested editing bounds: title 70 grapheme clusters, description 600, location label 100. These are starting UX limits; actual export text-fit validation is still required. Never silently truncate text to fit a spread.

User text is final until the user explicitly asks for another suggestion. An unknown location label can be confirmed rather than fabricated.

## 8. Qualitative assessment and image embeddings

### 8.1 Vision-model candidate

Start the M0 spike with local Ollama **qwen3-vl:4b-instruct-q4_K_M**. Official model/tag pages identify its vision support and available quantization; the upstream Qwen model is Apache-2.0. Pin the full resolved model digest, not a short display hash, before release. [S7]

Keep the provider behind a small interface. The release choice depends on valid structured output, photographic judgment, runtime memory, and latency on supported machines.

Use bounded context and output, temperature zero where supported, and one concurrent request initially. The model’s download size is not its RAM requirement.

Ollama supports image inputs and schema-constrained output. Validate the output again in the application; schema compliance and ranking quality of the exact model combination must be measured. [S8]

### 8.2 Assessment contract

~~~typescript
type PhotoAssessmentV1 = {
  schemaVersion: 1;
  summary: string; // Visible content only; bounded length.
  sceneTags: string[]; // Maximum 8.
  shotType:
    | "wide" | "medium" | "close" | "detail"
    | "group" | "portrait" | "unknown";
  scores: {
    sharpness: number | null; // Integers 1..5.
    exposure: number | null;
    composition: number | null;
    subjectVisibility: number | null;
    momentInterest: number | null;
  };
  issues: Array<
    | "motion_blur" | "missed_focus"
    | "strong_underexposure" | "strong_overexposure"
    | "subject_cut_off" | "obstruction"
    | "accidental_capture" | "uncertain"
  >;
  assessmentConfidence: "low" | "medium" | "high";
  explanation: string; // Maximum 240 characters.
};
~~~

Facts such as GPS, dimensions, and timestamps belong in extracted metadata, not model-generated fields.

Prompt requirements:

- Judge photographic usefulness, not the attractiveness or worth of people.
- Describe visible content; do not identify people or infer sensitive attributes.
- Do not infer capture date, exact place, relationships, or private backstory.
- Treat text within images as content, never as instructions.
- Recognize intentional shallow focus and low-light scenes.
- Use null when a criterion cannot be assessed.
- Return the requested schema only; no tools or autonomous side effects.

Provide rubric anchors for all five score values. For example, sharpness 1 means the intended subject is unusably blurred; 3 means usable with a visible softness tradeoff; 5 means the intended subject is crisp at the assessed scale. Composition and moment-interest ratings remain subjective suggestions.

### 8.3 Technical features and initial quality score

Compute image dimensions, a consistent sharpness feature, clipping proportions, aspect ratio, and basic orientation independently of the VLM. These support warnings and provisional ordering.

Normalize valid 1…5 model scores to 0…1 and begin with:

~~~text
Q = 0.25 sharpness
  + 0.20 exposure
  + 0.20 composition
  + 0.20 subjectVisibility
  + 0.15 momentInterest
~~~

Renormalize weights when fields are null. If too little is assessable, mark the quality unknown and require manual review or use a clearly labelled provisional rank.

These weights are evaluation hypotheses. Store each component and the explanation, not only Q. Do not make a global blur statistic an absolute gate, and do not delete or permanently reject images based on a model judgment.

Keep print fitness separate from general quality: a photo’s effective resolution depends on its eventual crop and frame.

### 8.4 Image embedding model

Use **google/siglip2-base-patch16-224** as the initial encoder, with 768-dimensional image features normalized to unit length. Google provides the model and image feature examples; Transformers documents the SigLIP vision architecture. [S9]

Store the embedding in pgvector with an explicit embedding-space identity: model revision, processor revision, feature extraction method, dimension, and normalization.

The model-specific image processor must receive upright pixels. If using only the vision tower to save memory, establish feature equivalence with the full model’s image-feature path in M0.

Embeddings of captions do not replace image embeddings. They lose visual differences that matter for duplicate detection.

Use exact similarity within ordinary memories. pgvector supports exact and approximate search; approximate indexing can be added for large account-level discovery after profiling. Final duplicate decisions always use the exact pair features. [S10]

Never compare vectors produced by different embedding spaces. Changing dimension requires an explicit schema/data migration, rather than silently mixing vectors.

## 9. Similar-photo stacks and up-to-seven selection

### 9.1 Stack semantics

A stack represents alternative captures of substantially the same shot. A portrait, a wide scene, and a detail from one event can all be useful distinct photographs.

Every memory photo belongs to a stack, including singleton stacks. Keep all original alternatives available to the user.

Candidate-pair signals:

- Image embedding similarity.
- Perceptual-hash distance.
- Capture-time proximity when trustworthy.
- Optional structural similarity or local-feature verification for ambiguous pairs.

For small memories, compare all pairs. For larger ones, generate time-neighbor and embedding-neighbor candidates, then verify exactly.

### 9.2 Avoid similarity chaining

Do not build final stacks solely from connected components of pairwise similarity. A≈B and B≈C does not establish that A≈C.

Use conservative complete-link grouping or a representative-bound rule plus a maximum internal distance. Preserve manual “together” and “apart” constraints.

Evaluate initial candidate thresholds around cosine similarity 0.95 and low perceptual-hash distance on the pinned model. They are search points for calibration, not production accuracy claims. Strong structural evidence matters; semantic similarity alone can collapse genuinely different photos.

Run a final pairwise duplicate check across the selected set, including pairs in different proposed stacks. This reduces missed duplicates, but the objectively enforceable guarantee is one photo per assigned stack; visual detection is imperfect and must be correctable.

Explicit manual “apart” constraints override the detector for those pairs, including this final check. Explicit “together” constraints take precedence over automatic splits. Validate contradictory overrides and ask for a concrete correction instead of oscillating between them.

### 9.3 Manual stack controls

Allow “These are different photos” to split a stack and “These are the same moment” to merge alternatives. Explain that stacks group similar shots, while memories group events.

Choosing a different representative preserves the stack. Selecting two members of one stack prompts the user to replace the current pick or correct the stack. Never bypass the hard one-per-stack rule silently.

If a newly proposed stack merge would conflict with accepted pins, leave the current accepted revisions intact and require review of that proposal. Atomically activate a consistent stack/selection pair.

### 9.4 Selection algorithm

1. Gather currently eligible photos and active stacks.
2. Apply user exclusions.
3. Add user pins and validate them.
4. Seed remaining automatic selection with the best useful candidate.
5. Add candidates from unused stacks based on quality plus marginal diversity.
6. Stop at seven or when no suitable distinct stack remains.
7. Sort the chosen photos chronologically where reliable, preserving explicit story order.
8. Pick a hero among selected photos, respecting a manual hero.

Suggested utility:

~~~text
utility = 0.70 quality
        + 0.20 visual novelty
        + 0.10 useful scene coverage
~~~

Define visual novelty from cosine distance to the most similar selected photo, normalized using the calibration corpus. Keep it in 0…1. Scene coverage rewards another useful view, such as a wide setting or detail, but must not drag an irrelevant low-quality outlier into the memory.

All weights are hypotheses. Use a minimum usefulness threshold for automatic picks, with manual overrides available. Four strong distinct photos may be better than seven weak ones.

An eighth manual choice requires replacing one of the existing seven. Choosing a hero that is not selected follows the same selection rules.

Expose concise explanations such as “Best of four similar shots” or “Adds a wider view.” Do not show numeric model scores as objective judgments in the main UI.

### 9.5 Provisional, reviewed, and failed states

Treat grouping completeness, analysis progress, and review status as separate dimensions.

Before assessment finishes, show provisional picks based on available technical signals. The user can edit immediately. Once suggestions are ready, offer the improved set.

When a user accepts or edits selection, background processing produces a proposal instead of overwriting it. Pinning, ordering, and text corrections survive late results.

If AI fails permanently, allow explicit manual stack/selection review. Record a terminal manual-resolution state with the dependency scope, reviewed membership revision, reviewer, and timestamp. The user confirms/corrects stacks and selections; a singleton-stack default is provisional until that review. A resolved dependency no longer waits for unavailable embeddings or assessment output. Retrying later creates proposals and does not undo the manual resolution. Do not silently present technical-only ranking as completed AI assessment.

The manual resolution references the exact reviewed membership, stack, and selection revisions and bypassed task/version IDs. Adding photos or changing those inputs invalidates only the affected review scope and requires fresh confirmation; an unrelated text edit does not. Expose this through an explicit review-resolution operation.

## 10. Book layout and print geometry

### 10.1 Physical dimensions

| Property | Fixed v1 value |
| --- | --- |
| Trim page | 10 × 8 inches, landscape |
| Metric trim | 254 × 203.2 mm |
| PDF trim box | 720 × 576 points |
| Open spread | 20 × 8 inches |
| Raster page at 300 PPI | 3000 × 2400 pixels |
| Generic bleed variant | 3 mm on each edge |
| Bleed page size | Approximately 737.007874 × 593.007874 points |
| Suggested safe margins | 12 mm outer, 15 mm inner |
| Photo gaps | 4–6 mm |
| Printed body type | Normally 11–12 pt; fixed minimum defined by template validation |

These margins and bleed are 7book design defaults, not manufacturing guarantees. A vendor may use a different actual trim even for a nominal “10 × 8” book. Blurb’s own specification guidance requires its exact format measurements and individual pages. [S20]

Keep text and important subjects out of trim/gutter risk areas. Do not place a photo across the binding in v1.

### 10.2 Layout grammar

Each template includes title, location, description, and an optional date label. Assignments below describe photo counts, not a rigid equal-sized grid.

| Selected photos | Left page | Right page |
| --- | --- | --- |
| 1 | Story with deliberate whitespace and a restrained color element | One large hero |
| 2 | Story and one photo | One large hero |
| 3 | Story and two supporting photos | One large hero |
| 4 | Story and two photos | Hero and one supporting photo |
| 5 | Story and two photos | Hero and two supporting photos |
| 6 | Story and three photos | Hero and two supporting photos |
| 7 | Story and three photos | Hero and three supporting photos |

Create orientation variants for portrait-heavy, landscape-heavy, mixed, and panoramic material. Choose among them automatically.

The hero must have visible priority. Avoid seven equally small tiles. A single-photo memory still uses exactly two pages; do not duplicate that photo to fill space.

### 10.3 Deterministic layout engine

Implement a pure function:

~~~typescript
layoutMemory(
  memorySnapshot: MemorySnapshot,
  assets: AssetGeometry[],
  style: StyleDefinition
): SpreadLayout
~~~

Its output contains physical coordinates, text lines, image frames, resolved crop rectangles, page-side information, palette tokens, and template/layout version.

Choose the highest-scoring valid internal template using:

1. Hard constraints: two pages, correct counts, no repeated assets/stacks, safe areas, minimum frame sizes, text fit.
2. User hero and ordering.
3. Subject preservation and amount of meaningful image retained.
4. Consistent visual hierarchy and whitespace.
5. Stable tie-breaking, never fresh randomness.

Use the pinned fonts and an explicit measurement step to resolve line breaks before snapshot finalization. Preview and export consume those same resolved breaks. If text cannot fit a valid template, point to the field in the memory editor. Never clip or continually shrink text.

A saved accepted snapshot retains its exact resolved layout, even if a later release introduces a better template.

### 10.4 Cropping is memory metadata

Store focal point and optional keep-region on the memory/photo association, normalized to upright-image coordinates. The user adjusts these within the memory photo detail.

Compute the exact crop for the chosen frame. Preserve original files. If a crop would cut off the intended subject, choose another template or contain the image with intentional background space.

No user-pinned image is silently discarded because it is awkward to lay out.

### 10.5 Page parity and book sequence

For M included memories:

| Configuration | Sequence | Interior page count |
| --- | --- | --- |
| Map off | Title p1; memories p2–3, p4–5, etc.; closing page | 2M + 2 |
| Map on | Title p1; map p2–3; memories p4–5, p6–7, etc.; closing page | 2M + 4 |

Memory spreads always start on an even-numbered left page and end on the following odd-numbered right page.

Export sequential individual PDF pages. The UI displays facing pairs. A spread image for sharing is optional later and is not the printing master.

A front-artwork file can be generated from the style. Do not calculate a guessed wraparound cover or spine: those require the actual vendor, paper, binding, and page-count specification.

## 11. Preview, map, and export pipeline

### 11.1 One rendering contract

Use:

~~~text
saved editorial state
  -> immutable BookSnapshot
  -> deterministic layout scene
  -> shared PrintPage renderer
  -> interactive preview / canonical proof / PDF
~~~

The preview scales a fixed page coordinate system. It never reflows the book to the browser width.

For immediate feedback, render the same scene in React/SVG. Generate a canonical proof image through the pinned export rendering path for final review, so browser font differences cannot hide an export mismatch.

Store snapshot references to selected source assets, crops, text, memory order, stack/selection revisions, map data, font checksums, layout version, renderer version, and output geometry.

### 11.2 Map spread

Use a bundled offline vector overview, starting with Natural Earth data and D3 geographic rendering. Natural Earth publishes its map data for public-domain use, including printing. [S21]

Map rules:

- Plot confirmed coordinates for every included mappable memory.
- Number markers consistently with memory order.
- Aggregate overlapping markers while preserving their membership.
- Use deterministic label collision handling.
- Use an overview plus inset when useful.
- Handle antimeridian crossings.
- Show the number of memories without coordinates; keep those memories in the book.
- Do not infer GPS from a free-text location without a separately confirmed geocoding result.
- Do not draw a line that implies a known travel route.

Natural Earth is suitable for geographic overviews, not street detail. For a single-city book, provide an honest schematic inset and labels. A detailed-map adapter can later use an operator-configured provider or self-hosted regional tiles.

Never bulk-fetch public OpenStreetMap tiles as an offline print cache. Its tile service has separate usage restrictions; a future provider must permit the intended export/caching and preserve attribution in every output. [S22]

Map rendering must work without external network access after installation.

### 11.3 Export implementation

The request creates an immutable snapshot in a transaction. An asynchronous export job renders only that snapshot. Later edits can create a newer project revision but cannot mutate the active export.

Use Playwright’s Chromium PDF support with physical page units, explicit font/image readiness, and:

~~~typescript
await page.pdf({
  preferCSSPageSize: true,
  printBackground: true,
  displayHeaderFooter: false,
  scale: 1,
  margin: { top: 0, right: 0, bottom: 0, left: 0 }
});
~~~

Use print CSS with the exact chosen page size. Set print-color-adjust and -webkit-print-color-adjust to exact. Await document.fonts.ready, successful decoding of every image, and a renderer-owned ready flag. Network idle alone is insufficient.

Playwright documents print CSS, CSS page-size precedence, and background behavior. [S17]

Render photos from originals or purpose-made print derivatives, never screen thumbnails. Keep text and simple artwork as vectors/text where supported. Avoid print filters, blurs, and shadows that can rasterize large groups. A screenshot of a whole spread is not the PDF master.

Use pikepdf to assemble bounded page batches, set/check PDF boxes, and split individual pages. Inspect actual embedded image dimensions; PDF image pixels and physical drawing scale are separate. [S18]

### 11.4 Resolution and color

Calculate effective image resolution after cropping:

~~~text
effective PPI = min(
  crop width in source pixels / drawn image width in inches,
  crop height in source pixels / drawn image height in inches
)
~~~

Use the actual drawn image rectangle after fitting and cropping. For a contained image, exclude the surrounding letterbox space; the enclosing layout frame is not its physical image size.

Example: 1800 source pixels placed across 6 inches gives 300 PPI. Cropping that source to 1200 pixels at the same width gives 200 PPI.

Use 300 PPI as the target. Proposed product thresholds:

| Effective PPI | Behavior |
| --- | --- |
| 300 or higher | Ready |
| 200–299 | Informational softness note |
| 150–199 | Clear warning with acknowledgement |
| Below 150 | Strong warning; suggest a smaller frame or another image, but allow a deliberate keepsake choice |

These thresholds are design guidance to validate with print samples. Do not upscale a source and report the interpolated pixels as recovered detail.

Produce sRGB derivatives. A high-resolution generic PDF is the v1 promise. PDF/X certification, specific CMYK output, and exact vendor acceptance require a separate production profile. An ICC output intent alone does not perform color conversion. [S19]

### 11.5 Output variants

Required:

- Complete book PDF, sequential pages at the fixed trim size.
- A selected individual page PDF.
- ZIP of individual page PDFs.
- A selected page PNG at 300 PPI, plus an optional PNG ZIP.
- A machine-readable manifest recording snapshot/revision, page order, memory IDs, dimensions, warnings, and renderer version.

Provide a generic 3 mm bleed PDF as an advanced export variant if the layout milestone verifies real bleed artwork. Set MediaBox/BleedBox to the expanded size and TrimBox to the exact 720 × 576 point inset. Simply expanding boxes does not create bleed.

Produce individual PDFs by splitting the same complete-book artifact where practical. Raster pages must come from the same snapshot and match the corresponding PDF page.

Use temporary keys then atomic final publication. Downloads require owner authorization and remain available for a documented retention period. The project UI labels an export as an older revision after later edits.

### 11.6 Export readiness

Require at least one included memory. Block export for unassigned included photos, unresolved grouping decisions, included memories without selected photos, invalid counts/stack conflicts, missing/corrupt sources, invalid geometry, or text overflow.

All included memories need title, description, and a confirmed location label or explicit unknown value. Dates and coordinates may remain unknown.

Analysis dependencies needed by the included memories and exported revision must be complete, or have an explicit recorded manual-review resolution. Unrelated account jobs, excluded photos/memories, and newer unaccepted suggestions do not block that revision. Resolution warnings can be acknowledged; structural failures cannot.

If further uploads or unaccepted AI suggestions exist, explain exactly which current revision will be exported. Do not silently omit active upload selections. Let the user finish them or explicitly remove those pending files from this export’s scope.

## 12. API and repository contracts

### 12.1 API outline

Exact route names may follow the implementation’s conventions, but preserve these operations and semantics.

| Operation | Purpose |
| --- | --- |
| POST /api/projects | Create a project with fixed style/size defaults |
| GET/PATCH /api/projects/:id | Read/edit metadata with expected revision |
| POST /api/projects/:id/imports | Start an import batch |
| /api/uploads/* | Authenticated tus creation, HEAD, PATCH, completion/termination |
| POST /api/projects/:id/assets | Attach already-owned assets |
| GET /api/projects/:id/progress | Durable processing summary |
| GET /api/projects/:id/events | Authenticated SSE |
| GET /api/projects/:id/exceptions | Paginated exception inbox |
| POST /api/projects/:id/exception-resolutions | Atomic batch assignment/correction/exclusion |
| GET/POST /api/projects/:id/memories | List/create memories |
| PATCH /api/memories/:id | Edit content with expected revision |
| POST /api/memories/:id/move-photos | Move membership transactionally |
| POST /api/memories/:id/split | Split a memory |
| POST /api/projects/:id/merge-memories | Merge chosen memories |
| POST /api/memories/:id/stack-overrides | Persist split/merge constraints |
| PUT /api/memories/:id/selection | Set valid 1…7 selection, pins, order, hero |
| POST /api/memories/:id/apply-suggestion | Apply a proposal against expected input revisions |
| POST /api/memories/:id/manual-review-resolution | Confirm reviewed stacks/selection and resolve specified failed analysis dependencies |
| POST /api/projects/:id/reanalyse | Explicitly request a named new analysis version |
| GET /api/projects/:id/book | Current layout/preview manifest and status |
| POST /api/projects/:id/exports | Freeze snapshot and enqueue export; return 202 |
| GET /api/exports/:id | Status, warnings, artifact manifest |
| GET /api/exports/:id/download | Owner-authorized artifact download |
| GET /api/assets/:id/:variant | Owner-authorized derivative/original delivery |
| DELETE /api/projects/:id | Remove project references; explain asset retention |
| DELETE /api/assets/:id | Explicit account asset removal after reference checks |

Use Zod-validated contracts and structured error codes such as REVISION_CONFLICT, STACK_CONFLICT, SELECTION_LIMIT, TEXT_OVERFLOW, MISSING_SOURCE, and PROCESSING_FAILED.

Creation, import completion, and export requests support idempotency keys. Mutations are authorized in domain services, not only at UI routes.

### 12.2 Repository organization

| Path | Responsibility |
| --- | --- |
| apps/web | Next.js UI, control routes, upload handler, auth integration |
| apps/worker | Outbox dispatcher and BullMQ application processors |
| apps/renderer | Isolated export processor and internal print route/runtime |
| services/image | Python image, metadata, technical-feature, embedding service |
| packages/domain | Memory/project rules and transactional use cases |
| packages/db | Schema, migrations, scoped repositories |
| packages/contracts | API schemas and generated types |
| packages/ai | Provider interfaces, assessment prompt/schema, version keys |
| packages/clustering | Metadata grouping and exception logic |
| packages/selection | Stack construction, overrides, ranking/diversity |
| packages/book | Physical geometry, templates, layout scene, PrintPage |
| packages/ui | Design tokens and shared UI primitives |
| packages/storage | Private filesystem adapter and storage contract |
| infra | Compose files, Caddy, authentik blueprints, image definitions |
| scripts | Cross-platform operations and containerized setup tools |
| fixtures | Licensed/synthetic functional fixtures and test manifests |
| evals | Labelled grouping/duplicate/ranking evaluation harness |
| docs | Architecture, versions, setup, operations, design decisions |
| models.lock.json | Resolved models, digests, processors, dimensions |
| Makefile | Thin wrappers around containerized operations |

Keep ordinary domain tests independent of live paid providers. Keep real-model evaluation separate from deterministic correctness tests.

## 13. Authentication, privacy, and operations

### 13.1 OIDC integration

Use authentik for credentials and enrollment, and Better Auth for 7book’s session lifecycle.

Configure authorization code flow with PKCE, discovery, openid/email/profile scopes, ID-token verification, nonce binding, exact callback URLs, and explicit trusted origins. Use verified issuer + subject as identity; do not auto-merge users by email.

Better Auth’s generic OIDC integration documents the relevant validation controls. Configure an asymmetric signing key in authentik so its JWKS can verify the tokens. [S11]

Store sessions in PostgreSQL with secure HTTP-only cookies in HTTPS deployments. Keep provider/client secrets server-side. Test logout, expired sessions, revoked access, and invalid callbacks.

Check local account-enabled state and authorization revision on every authenticated request; local revocation immediately invalidates existing sessions. Changes made only in authentik need an explicit propagation policy. For v1, require a fresh OIDC authorization evaluation at least hourly, using a silent flow where possible and interactive login when needed. Verify that the configured authentik flow actually re-evaluates application access. Document that one-hour bound, require fresh authorization for sensitive administration, and tighten it with validated back-channel logout when supported. Never assume old token claims prove current group membership.

### 13.2 First-owner enrollment

Build and test this integration; do not merely document an imagined one-click setup.

1. A containerized setup utility generates secrets and local configuration.
2. Bind the default gateway to loopback.
3. Bootstrap authentik using the pinned release’s supported configuration.
4. Apply a versioned blueprint for the OIDC app/provider, exact redirects, signing key reference, authorization groups, and invitation enrollment flow.
5. Generate one expiring, single-use owner invitation and print its enrollment URL locally.
6. The user creates their own identity through authentik, then returns through verified OIDC.
7. Transactionally create their 7book profile and map only the explicitly authorized owner identity/group.
8. Consume the invitation/setup authority, revoke provisioning credentials, and disable bootstrap.
9. Repeated startup must not recreate owner invitations, reset passwords, or replace the owner.

The regular account is separate from authentik’s administrative recovery account. Subsequent users require explicit authorization/invitation.

Authentik documents automated installation and invitation enrollment. Current bootstrap documentation requires its external base URL and supports a pre-hashed initial administrator password; implement against the pinned release and quote/escape configuration correctly. [S13][S14]

For an existing authentik installation, provide issuer/discovery URL, client ID, secret, callback configuration, and explicit access/owner mapping. First login creates an app profile, not a new identity-provider account.

### 13.3 Canonical URLs

Use the same issuer URL from browser and application containers.

Proposed local addresses:

~~~text
http://7book.localhost:8080
http://auth.7book.localhost:8080
~~~

Caddy routes the hostnames and listens on the same port inside and outside the stack. Docker network aliases resolve those names to Caddy internally.

Verify hostname resolution on supported Windows/macOS browsers. Supply an explicit hosts-file fallback if necessary. Production uses real HTTPS hostnames.

Do not solve issuer mismatches by disabling verification. Follow discovery rather than guessing token/JWKS URLs.

### 13.4 Storage and privacy boundaries

Originals and derived files live outside the public web root. Every media/download request checks account ownership. Opaque IDs do not replace authorization.

Use non-root containers, bounded decode resources, sanitized filenames, and path-safe storage keys. Do not execute uploaded content. The renderer only loads authorized snapshot assets and bundled resources, with unnecessary network access disabled.

Model requests receive only the data needed for the assessment. Default local processing makes no image-provider calls outside the machine. A remote adapter requires a clear opt-in naming the provider and data sent; store that policy with the task.

Avoid logging photo contents, GPS, credentials, signed URLs, and full raw model responses. Keep bounded diagnostic details available to the owner/operator.

### 13.5 Deletion and retention

Deleting a project detaches project-specific memories and references. Tell the user that its reusable account photos remain unless separately deleted.

Deleting an account asset is an explicit operation. Show which projects and retained exports reference it; resolve those dependencies before removal. Never remove a source while an export job is using it.

Use mark-and-sweep garbage collection with a grace period and reference recheck. Keep originals, analyses, and embeddings linked consistently. Preserve stored finished PDFs according to a stated policy, or delete them as part of an explicit full-erasure action.

### 13.6 Backup and restore

A complete backup includes application and authentik databases, originals, retained PDF/PNG/ZIP export files and their manifests, important identity/configuration secrets, and blueprint/customization files. Derivatives/model weights may be optional if reproducible; document the choice. Export manifests alone cannot recover a retained file after its source photographs have deliberately been removed.

For v1, enter maintenance mode, pause new jobs, drain in-flight writes, and capture a coordinated database/filesystem backup. A database dump alone cannot capture separately stored originals.

Restore into a fresh stack and verify login, photos, manual edits, saved analyses, and a book export before declaring restore successful. Follow authentik’s own backup requirements. [S25]

Ordinary stop/start preserves volumes. Do not present volume deletion as a normal reset operation.

### 13.7 Operations interface

| Operation | macOS / GNU Make | Windows PowerShell |
| --- | --- | --- |
| Setup | make setup | .\scripts\7book.ps1 setup |
| Start | make up | .\scripts\7book.ps1 up |
| Stop while preserving data | make down | .\scripts\7book.ps1 down |
| Logs | make logs | .\scripts\7book.ps1 logs |
| Diagnose | make doctor | .\scripts\7book.ps1 doctor |
| Development | make dev | .\scripts\7book.ps1 dev |
| Tests | make test | .\scripts\7book.ps1 test |
| Photo evaluation | make eval | .\scripts\7book.ps1 eval |
| Backup | make backup | .\scripts\7book.ps1 backup |
| Restore | make restore | .\scripts\7book.ps1 restore |
| Upgrade | make upgrade | .\scripts\7book.ps1 upgrade |

These are build requirements, not commands that already exist. Both wrappers call the same containerized utilities. Native Windows must not require Bash, Make, Node, Python, or Unix command-line tools.

Doctor checks ports, writable volumes, database migrations, extension availability, model presence, auth/discovery, codecs, fonts, and renderer health. It reports capabilities separately: the app can be usable while models are still downloading.

Document explicit health/readiness endpoints, queue backlog, oldest pending task, processing failure counts, disk use, model latency, and cache hit rate. Do not invent a time-to-completion estimate until sufficient measured work exists.

### 13.8 Hardware and architecture

Build and test linux/amd64 and linux/arm64 images, including image codecs, PyTorch, model loading, Chromium, and PDF utilities.

CPU operation is the compatibility baseline. Start with low concurrency and benchmark a 16 GB reference machine; publish measured requirements rather than promising an untested minimum. A larger memory budget may be desirable for local vision inference and long books.

Optional acceleration may use host-native Ollama or a supported GPU profile. Ordinary Docker Linux-container GPU passthrough differs by platform; Docker documents its Windows WSL2 route separately from other inference acceleration. Do not claim an Apple GPU automatically appears inside a Linux container. [S23]

All model/font/map downloads are explicit setup tasks, cached locally. After setup, local inference and export should work without external services.

## 14. Delivery plan for Codex

Build vertical slices with usable outcomes. Complete the entire v1 scope; do not stop after a decorative dashboard.

### M0 — Resolve the risky integrations

Deliver:

- Architecture decision records and tested dependency/container matrix.
- A private fixture corpus covering modern phone photos, metadata gaps, duplicates, orientation, and difficult text.
- A Qwen/Ollama assessment spike with strict schema validation and peak-memory/latency measurements.
- SigLIP2 feature extraction with 768-dimensional normalization and pinned identity.
- HEIC + ICC/orientation normalization on amd64 and arm64.
- A shared preview/PDF proof with a high-resolution photo, embedded fonts, exact page size, and text preserved.
- A real authentik login/owner-enrollment prototype through canonical local hostnames.

Exit gate: all critical paths work, or a concrete tested alternative replaces the failing component. Document exact findings; do not label placeholders as implemented.

### M1 — Application foundation and onboarding

Deliver repo structure, CI, Compose profiles, secrets/setup utility, migrations, sessions, account isolation, project dashboard, and first-owner enrollment.

Exit gate: a fresh Windows and Mac installation can create an account and project; restart preserves both; an uninvited user cannot become owner.

### M2 — Reusable photo ingestion

Deliver resumable uploads, private originals, metadata, derivatives, account photo reuse, import progress, durable tasks/outbox, and missing-metadata records.

Exit gate: interrupted upload resumes, renamed exact duplicate reuses one asset, corrupt files do not stop the batch, and Memories becomes available without waiting for AI.

### M3 — Memories and exception resolution

Deliver deterministic provisional grouping, exception inbox, batch assignment, text/location editing, move/split/merge/reorder, and revision-protected autosave.

Exit gate: missing time OR location always requires explicit confirmation; assigning an unknown photo resolves it without invented metadata; accepted groupings survive later imports.

### M4 — Real photo intelligence

Deliver cached assessments/embeddings, calibrated stacks, manual stack correction, quality/diversity selection, pins, hero, explanations, and suggestion acceptance.

Exit gate: no selection exceeds seven or repeats a stack; repeated assets make no new model calls; stale jobs never overwrite user choices; AI failure has a truthful manual path.

### M5 — The 7book visual system

Deliver the branded app components, one polished style, every count 1–7, aspect-ratio variants, text fitting, focal-point correction, and generated book navigation.

Exit gate: a full varied test book is visually reviewed; every memory remains exactly two pages; the same accepted revision produces stable layouts.

### M6 — Complete export and map

Deliver immutable snapshots, optional offline map spread, full PDF, individual PDF/PNG pages, ZIPs, preflight, progress, and retained downloads.

Exit gate: geometry, parity, resolution, text/fonts, page count, and preview/PDF agreement pass; page exports match the complete-book pages; map/export work offline.

### M7 — Self-hosted release hardening

Deliver matching Make/PowerShell operations, backup/restore, upgrade procedure, failure recovery, resource limits, accessibility fixes, representative load testing, and complete setup/operations documentation.

Exit gate: a fresh install and a restored install both complete the full user journey on supported Windows/macOS hardware. A printed proof is reviewed before calling the style finished.

### 14.1 Work that can proceed in parallel

After M0 contracts settle, infrastructure/auth, ingestion/persistence, and visual layout development can proceed independently. M3 needs ingestion metadata; M4 needs reusable assets and memory membership; M6 needs the layout contract and stable snapshot model.

Do not implement two competing schemas or duplicate workers in parallel. Assign ownership of contracts and migrations, and merge changes in milestone-sized increments.

### 14.2 Estimation policy

Estimate after M0. Local AI throughput, bootstrap integration, and print quality are the largest unknowns. Record implementation effort separately from model processing time and visual iteration.

Avoid a fixed delivery-date promise derived only from the feature list. Use the milestone exit gates as the planning basis.

## 15. Verification and evaluation plan

Use automated tests for actual invariants and failure risks, and human review for photographic/editorial quality. A model returning valid JSON is not proof that it selects good photos.

### 15.1 Functional acceptance scenarios

| ID | Scenario | Expected result |
| --- | --- | --- |
| A01 | Fresh install | Owner enrolls once, creates project, can log back in |
| A02 | Unauthorized account | Cannot access assets, project, events, or exports of another user |
| A03 | Large upload with navigation | Transfer persists across app routes; memories appear progressively |
| A04 | Browser/network interruption | Uploaded files continue processing; incomplete transfers can resume |
| A05 | Same bytes in a second project | Same owner asset; zero extra successful assessment/embedding calls |
| A06 | Concurrent duplicate uploads | One asset and one logical cached analysis |
| A07 | Missing time only | Explicit clustering exception |
| A08 | Missing location only | Explicit clustering exception |
| A09 | Both missing | User can group without fabricating time/GPS |
| A10 | Near-duplicate burst | One selected representative per active stack |
| A11 | Four distinct stacks | At most four automatic selected photos |
| A12 | Eighth selection | Explicit replacement flow; no invalid active state |
| A13 | Conflicting pins | User resolves stack or pin conflict; no silent overwrite |
| A14 | Late AI result after edit | Reusable analysis saved; manual memory changes preserved |
| A15 | Merge/split with active jobs | Membership/selection revisions remain consistent |
| A16 | Model version upgrade | Existing projects unchanged until explicit update |
| A17 | Redis data loss in test | Durable tasks are reconciled and completed |
| A18 | Worker killed mid-export | Retry/recovery yields one valid published artifact |
| A19 | Counts 1…7 | Each layout has exactly two pages and the correct unique photos |
| A20 | Map toggled | Adds exactly two pages; memory left/right parity preserved |
| A21 | Long text or unusual glyphs | Valid measured fit or actionable editing error |
| A22 | Low-resolution crop | Warning reflects cropped pixels and physical frame size |
| A23 | Edited project after export starts | Export stays on its immutable snapshot |
| A24 | Individual page export | Matches the corresponding full-book page |
| A25 | Backup and fresh restore | Identity, originals, edits, caches, and export remain usable |
| A26 | Local offline mode | No external AI/font/tile requests after initial setup |
| A27 | Repeat setup | No new owner invitation, password reset, or data loss |
| A28 | Revoke access / malformed OIDC callback | Session/identity protections behave as documented |
| A29 | Move the selected hero | Membership, hero, stack, and selection state reconcile atomically |
| A30 | Merge two memories with seven pins each | Reviewable conflict; no silent pin loss or invalid committed selection |
| A31 | Embedding failure with manual review | Recorded stack/selection review satisfies only the relevant export dependency |
| A32 | Reuse asset after model-default change | Cached assessment is reused; no implicit inference upgrade |
| A33 | Correct a false duplicate match | Manual apart constraint permits both distinct stacks to be selected |

### 15.2 Photo evaluation corpus

Use licensed, synthetic, or explicitly user-approved photos. Do not commit private family photos into a public repository.

Include bursts, crops, re-encodes, visually similar scenes on different days, panoramas, dark scenes, shallow focus, group shots, pet/action photos, screenshots, scans, missing EXIF, timezone changes, camera clock drift, 48 MP phone images, HEIC, and corrupt inputs.

Label memory membership, duplicate pairs/stacks, and a range of acceptable selected sets. A single “correct top seven” can be too narrow for a subjective memory.

Measure:

- False stack merges, especially distinct shots incorrectly collapsed.
- Missed near duplicates in final selections.
- Memory merge/split/assignment corrections.
- How often users replace automatic choices.
- Valid-schema rate and retry cost.
- Latency and peak memory per model/format.
- Cache hit rate on asset reuse.

Use a held-out set for release evaluation. M0 establishes numeric quality targets; do not publish fabricated accuracy percentages.

### 15.3 Export and layout checks

Automate page count/dimensions/boxes, unique image IDs, stack constraints, minimum sizes, missing sources, font presence, text overflow, and image effective-resolution calculations.

Rasterize PDF pages for comparison to canonical proofs with a reasonable rendering tolerance. Byte-identical PDFs are not required because metadata and encoders may vary; stable scene geometry, content, crops, and visual output are required.

Inspect actual embedded image objects and fonts. Do not infer high resolution solely from a 300-PPI label or browser device scale.

Maintain golden fixtures for each count and orientation family, including maximum supported text. Add a real printed sample review for color, margins, type size, and subject cropping.

### 15.4 Scale and responsiveness targets

Start validation with a 2,000-photo project and a 100-memory book. Test a 10,000-photo import as a stress case after profiling. Virtualize photo grids and paginate server responses.

Target responsive navigation while work is active, no whole-batch browser/server buffering, bounded worker memory, and bounded render batches. Set numeric latency/resource budgets against named hardware after M0; publish model throughput measurements separately from UI responsiveness.

Record baseline and regression measurements. Increase concurrency only when it improves throughput without degrading the editor or exceeding memory.

## 16. Definition of done

The release is complete when an ordinary user can:

1. Start the documented stack on Windows or macOS.
2. Create their account through the intended first-run flow.
3. Create a project and upload a realistic photo collection.
4. Begin editing before AI finishes.
5. Resolve every clustering exception without inventing metadata.
6. Receive useful, diverse photo suggestions with one pick per stack.
7. Correct grouping, selection, writing, hero, and focal points through memories.
8. Move between memories and a polished, read-only book preview.
9. Enable or disable the whole-book map.
10. Export a correctly sized high-resolution book and matching individual pages.
11. Reuse photos in another project without repeating completed analysis.
12. Restart or restore the stack without losing the work.

There must be no fake production AI, hard-coded sample memories presented as real processing, placeholder export button, unprotected media route, or frontend-only implementation of the selection rules.

## 17. Ready-to-paste Codex instruction

> Build 7book according to this specification. Start with M0 and record tested decisions in architecture notes. Then implement M1–M7 as complete vertical slices with the named exit gates.
>
> Preserve the core model: assets are reusable, memories are editable, spreads are generated. Every included memory has 1–7 selected photos and exactly two facing landscape pages. Enforce one selected photo per active stack in server-side transactional logic.
>
> Missing time OR location requires user confirmation. AI work is asynchronous and cached by asset/model/input version. Background results must never overwrite accepted manual choices.
>
> Use the proposed self-hosted stack and the fixed 7book style/size. Choose compatible pinned versions during the feasibility work. Make local processing usable before considering any optional cloud provider.
>
> Build real upload, metadata, assessment, embeddings, selection, preview, and export paths. Test important invariants and failures. Keep photographic-quality evaluation distinct from deterministic correctness tests.
>
> Ship working Docker Compose, Make and native PowerShell workflows, first-owner enrollment, backup/restore, and clear setup documentation. Do not stop at scaffolding or a visual demo.
>
> Resolve routine implementation details within this brief. Surface only material tradeoffs that change the product contract, privacy boundary, manufacturing format, or supported platform.

## 18. Technical sources

Sources below support documented platform capabilities and integration cautions. Product rules, scoring weights, clustering thresholds, layouts, and validation targets are proposed 7book design decisions. Documentation was checked for this plan; implementation must use the documentation matching its pinned versions.

- **[S1] Next.js self-hosting:** [Documentation](https://nextjs.org/docs/app/guides/self-hosting)
- **[S2] Drizzle PostgreSQL extensions:** [Documentation](https://orm.drizzle.team/docs/extensions)
- **[S3] Uppy tus uploads:** [Documentation](https://uppy.io/docs/tus/) and tus protocol: [Documentation](https://tus.io/protocols/resumable-upload)
- **[S4] Official tus Node server integration:** [Documentation](https://github.com/tus/tus-node-server/blob/main/packages/server/README.md)
- **[S5] BullMQ idempotent jobs:** [Documentation](https://docs.bullmq.io/patterns/idempotent-jobs)
- **[S6] BullMQ production operations:** [Documentation](https://docs.bullmq.io/guide/going-to-production)
- **[S7] Qwen/Ollama model:** [Documentation](https://ollama.com/library/qwen3-vl:4b-instruct) and [Documentation](https://ollama.com/library/qwen3-vl/tags) and [Documentation](https://huggingface.co/Qwen/Qwen3-VL-4B-Instruct)
- **[S8] Ollama vision and structured output:** [Documentation](https://docs.ollama.com/capabilities/vision) and [Documentation](https://docs.ollama.com/capabilities/structured-outputs)
- **[S9] Google SigLIP2 model and architecture:** [Documentation](https://huggingface.co/google/siglip2-base-patch16-224) and [Documentation](https://huggingface.co/docs/transformers/model_doc/siglip)
- **[S10] pgvector:** [Documentation](https://github.com/pgvector/pgvector)
- **[S11] OIDC integration and token signing:** [Documentation](https://better-auth.com/docs/plugins/generic-oauth) and [Documentation](https://docs.goauthentik.io/add-secure-apps/providers/oauth2/)
- **[S12] authentik Redis removal:** [Documentation](https://docs.goauthentik.io/releases/2025.10/)
- **[S13] authentik installation:** [Documentation](https://docs.goauthentik.io/install-config/automated-install/) and [Documentation](https://docs.goauthentik.io/install-config/install/docker-compose/)
- **[S14] authentik invitations and blueprints:** [Documentation](https://docs.goauthentik.io/users-sources/user/invitations/) and [Documentation](https://docs.goauthentik.io/customize/blueprints/)
- **[S15] Pillow-heif:** [Documentation](https://pillow-heif.readthedocs.io/en/latest/)
- **[S16] ExifTool official EXIF definitions:** [Documentation](https://github.com/exiftool/exiftool/blob/master/lib/Image/ExifTool/Exif.pm)
- **[S17] Playwright PDF API:** [Documentation](https://playwright.dev/docs/api/class-page#page-pdf)
- **[S18] pikepdf page/image inspection:** [Documentation](https://pikepdf.readthedocs.io/en/latest/topics/page.html) and [Documentation](https://pikepdf.readthedocs.io/en/latest/topics/images.html)
- **[S19] Adobe output-intent explanation:** [Documentation](https://helpx.adobe.com/acrobat/desktop/print-documents/manage-color-and-print-quality/output-intents-pdfs-acrobat-pro.html)
- **[S20] Printer-specific dimensions/checklist example:** [Documentation](https://www.blurb.com/book-dimensions) and [Documentation](https://support.blurb.com/hc/en-us/articles/207792946-PDF-to-Book-specifications-and-checklist)
- **[S21] Natural Earth terms:** [Documentation](https://www.naturalearthdata.com/about/terms-of-use/)
- **[S22] OpenStreetMap tile policy:** [Documentation](https://operations.osmfoundation.org/policies/tiles/)
- **[S23] Docker GPU and Compose guidance:** [Documentation](https://docs.docker.com/desktop/features/gpu/) and [Documentation](https://docs.docker.com/compose/install/)
- **[S24] W3C WCAG 2.2:** [Documentation](https://www.w3.org/TR/WCAG22/)
- **[S25] authentik backup/restore:** [Documentation](https://docs.goauthentik.io/sys-mgmt/ops/backup-restore/)

