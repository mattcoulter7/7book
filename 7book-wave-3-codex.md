# 7book — Wave 3: Make it feel effortless

**Implementation brief for Codex | Private beta | December 2026**

## 0. Mission and implementation contract

Wave 2 established a working product: resumable uploads, reusable photos, memory curation, background processing, AI stories, a photo-led cover and print exports. The owner's feedback is that the product now looks much better, but still asks users to operate software rather than relive memories. Wave 3 is an interaction redesign and reliability upgrade, not a rewrite or another cosmetic pass.

**North star: touch the thing you want to change. Drag photos to memories. Click a title to edit it. Pick a place on a map. Pick a day on a calendar. Let 7book do the work.**

Preserve the chunky Titan One-style headings, two-tone palette, warm paper, and distinctive offset right/bottom hover border from Wave 2. Keep the product approachable and visually complete. It should look and behave like a polished consumer SaaS in free beta, whether running locally or hosted commercially. Never make the user configure an AI model, think about a queue, enter coordinates, or understand a storage backend.

Repository: https://github.com/mattcoulter7/7book. Work in the existing checkout. The owner's implementation report says Wave 2 passed production build, eight unit tests, real Qwen/SigLIP2 processing, 102 transfers, 523-photo gallery, isolated backup/restore, and an 18-page proof. These are reported baselines, not independently reproduced in this brief. Inspect the actual code, migrations, tests, scripts and `docs/wave-2.md` before changing them. The provided contact sheet demonstrates the chunky headings, colored memory pages, all photo-count compositions, and the overly broad world map. No repository-specific file paths or API shapes below are assumed to exist unless verified in the checkout.

### Non-negotiable invariants

- Memories, not the book layout, are the editable source of truth. Each included memory has exactly two facing pages, one to seven selected photos, and no two selected photos from the same active stack. Retain non-selected photos as alternatives.
- Preserve single 10 × 8 inch landscape page format, existing print quality, cover behavior, snapshot-based export, individual pages and ZIP exports.
- Automatic assessment and grouping start after upload. Editing and navigating remain available while processing.
- Account-owned photos are reusable across projects. Exact duplicate bytes are stored once within an account; analysis is reused. Explicit migrations/reassessment only, never mass reprocessing on restart or configuration change.
- Maintain authentik, PostgreSQL/pgvector, resumable upload and local deployment. Keep Redis for existing cache/session needs if applicable. Migrate worker orchestration to Kafka; do not maintain two active schedulers for the same work.
- No existing user data, manual grouping, stack corrections, pins, cover choices, memory text, or finished exports may disappear during upgrade.
- All direct-manipulation features have keyboard/touch-accessible equivalents, undo where safe, and clear save/error states. Accessibility alternatives may use a contextual action sheet; they must not turn the primary desktop workflow back into dropdown forms.

### Scope and priorities

P0: event-driven processing, storage integrity, metadata recovery, navigation, gallery selection, memory board drag/drop, real processing status, inline editing, stacks. P1: map quality, ranking calibration, contextual storytelling, motion and beta polish. Both must be delivered before declaring Wave 3 complete; do not treat P1 as optional. Existing outstanding macOS/arm64, physical print, CI, autosave and deletion checks remain release gates or explicitly recorded limitations.

## 1. Product shell: a proper consumer SaaS

Use one authenticated application shell for projects, individual project workspaces, account photo library, profile and billing placeholder. Route changes must not remount the sidebar or destroy its state.

```
7book     BETA              [workspace content]          [activity]
  My books
  All photos
  ─────────────
  CURRENT BOOK
    Memories
    Book preview
  ─────────────
  [avatar] Matt ▾
```

- Sidebar: fixed or sticky, with coherent widths, selected states, consistent icons and offset borders. On small screens use an accessible drawer or compact navigation. Preserve scroll and active item.
- Bottom profile menu: avatar/initials, display name, Profile, Billing (clearly marked free beta / not yet available; no fake billing flow), Sign out. No standalone sign-out button in the primary navigation.
- Project workspace header: book title, memory/photo counts, prominent Add photos, switch Memories/Book, activity summary. Clear empty states with a single useful action. Upload remains discoverable on every project view.
- Persistent processing activity across all routes, including Profile. Show account activity with project filters. Opening a project does not restart jobs.
- No customer-facing references to Ollama, LiteLLM, Kafka, models, inference, embeddings, local/cloud switches, worker internals or retry controls. Use terms like Finding dates, Looking at photos, Finding similar shots, Choosing the best shots. Backend-only diagnostics retain technical details. Privacy disclosures must still plainly explain whether photos are sent to an external AI service; do not hide material data handling.
- Profile timezone: searchable IANA timezone picker (city names and current offsets); default browser suggestion, explicit account override. DST-aware, never store a fixed offset as a timezone. Existing project timezone behavior must remain stable when profile changes; any project-wide date reinterpretation is explicit.
- Empty, loading, failed and populated states should feel designed. Do not fill empty space with meaningless dashboard cards. Use chunky typography for identity and DM Sans or the existing reading face for dense working surfaces. Preserve contrast, visible focus, reduced-motion preference.

## 2. Account photo library and fast selection

Add a first-class **All photos** item in the left sidebar. It shows account-owned assets, not project attachments. Projects use the same gallery component and selection behavior, scoped to their own assets. Clicking Add photos opens an upload drop zone and a reusable-photo picker with the same date-grouped gallery. Selecting existing assets attaches references, not copies. Provide a project-context bulk action to attach selected library photos, with undo. Importing without a project still schedules reusable assessment and embedding work.

### 2.1 Gallery interaction contract

Use a responsive, virtualized, chronological grid grouped by local capture day, newest first by default. Unknown-date photos are a distinct group, not placed under upload date. Date-only captures sort within their day by stable asset ID or preserved import sequence. Date headers remain readable while scrolling. Support date, project membership, selected/not selected, needs review, stack, processing and score filters as appropriate; preserve selection across pagination and virtualization. Show active filters and hidden selected count. Don't silently apply actions to hidden selections without confirming their count.

Selection is an independent state machine over stable asset IDs, not a checkbox state per mounted card:

- Default click opens an image inspector; visible selection affordance (hover/focus/touch) or Select mode enters selection. In Select mode plain click toggles a tile. Cmd/Ctrl-click toggles without dropping selection. Shift-click selects the inclusive range from the current anchor in the stable visible sort order, crossing date groups if needed.
- First range selection starts from the most recent explicit anchor. Selecting a new anchor via Cmd/Ctrl-click (or plain toggle in Select mode) preserves earlier ranges. Shift-select range A, then anchor in range B and Shift-select B: result is the union, not replacement. A repeated shift extension from the same anchor updates that range without destroying earlier disjoint ranges. Define and unit-test additive/subtractive semantics; never infer indices from DOM order.
- Date header selection toggles all assets of that date in current scope (including unloaded rows); mixed selection is indeterminate. Select all visible/filter results must be explicitly labeled, backed by server IDs or a snapshot token, and accurately counted. Escape exits selection; keyboard shortcuts never intercept text inputs.
- Touch: long-press/Select mode and tap; keyboard: focus navigation, Space toggle, Shift range, accessible announcements. Dragging a selected tile drags the selected set, not just the clicked tile. Clicking an unselected tile's drag handle must not drag an unrelated selection.
- Sticky action bar: count, clear, add to book, relevant bulk actions. Deleting from account and removing from a book are distinct. No checkbox walls. Use thumbnails, check overlays and clean selection borders.

### 2.2 Asset inspection and badges

Photos are the information hierarchy, not filenames. Tile corners show a restrained icon set: selected/keeper, stack count, processing ring, needs date/place dot, score on hover or when reviewing. Use tooltips and accessible labels; no color-only meaning. Don't plaster every healthy thumbnail with redundant metadata. The detail drawer shows a formatted date or day, place, score/explanation, stack and project uses; filename, EXIF provenance, source details and dimensions in expandable Details. A missing date/place is a contextual action, not an alarming paragraph under each photo. Preserve manual preferences and allow batch date/place corrections.

## 3. Memory board: drag, don't assign

Use the existing attractive compact card grid as default; add persistent Compact / Expanded view toggle. Expanded is a full-width vertically ordered board: each memory occupies one horizontal row, with title/date/place, selected count, reorder grip, hero indication and horizontal scrollable photo strip. A photo may be dragged between rows, including offscreen rows via auto-scroll. Use consistent drag previews, insertion markers, a count for multi-drag and subtle offset-border target feedback. Avoid native browser image drag ghosting. Candidate libraries: existing dnd implementation or dnd-kit, after verifying current React compatibility and accessibility. Use stable IDs and a single interaction controller for multi-container drags.

### 3.1 Drop semantics

| Source → target | Effect |
|---|---|
| Unsorted tray → memory row/card | Assign photos and resolve grouping review (explicit user assignment) |
| Memory A → memory B | Move project membership, not the account asset; update both stacks and proposals |
| Selected group → New memory drop zone or between-row insertion zone | Create a memory at that position with those photos; infer draft date/place from credible metadata |
| Memory reorder grip → insertion line | Reorder memory and book spreads |
| Photo → insertion marker in same selected strip | Reorder selected photo positions, where supported |
| Photo → stack target | Explicit merge only in stack management mode; otherwise do not accidentally merge |
| Photo → unsorted tray | Unassign from current memory; retain project membership |

Always show a New memory drop target during a valid photo drag; support empty board, first/last insertion and cross-scroll. No assign/create-memory dropdown in the primary workflow. A small accessible Move/Make memory action sheet is allowed as a fallback for keyboard and touch. Never require entering title/date/location before creating a memory. New memory gets a provisional title and can be edited immediately. Grouping ambiguity may be resolved by assigning even when the precise location or date remains unknown.

- DnD commits a single transactional mutation for a batch, with expected revision, idempotency key and stable target IDs. Validate same account/project, exact source membership and current revision. Optimistic UI; rollback/rebase on error. Show toast with Undo; undo is a compensating mutation and must not clobber intervening edits. Store history enough to undo moves, split/merge and reorder.
- Use explicit ordering keys (existing ordering system or fractional ranks with deterministic rebalance). Distinguish reorder grip vs dragging photos. Preserve scroll after mutations, handle simultaneous uploads and refreshes, cancel drag safely if target disappears. On drop, server recomputes affected memory stack proposals; retain unaffected manual choices. Do not silently evict a manually pinned keeper on a full target: incoming photo is an alternative unless user resolves conflict. Do not delete empty memory automatically if it holds writing or user edits; offer remove empty memory or undo. Empty included memory blocks export as before.
- The strip includes all candidates, not only seven. Top seven are normal saturation, with keeper marker and visible positions; eligible but not picked are visibly muted/grayed while still legible and draggable. Hover/focus restores color. Distinguish manually excluded from simply not selected. Similar alternatives use stack thumbnails/count and expandable stack cards. Never use disabled opacity on actionable alternatives.
- Clicking a memory opens photo-led detail (existing transition improved, not a new full form). Shared element/hero animation 150–300ms, preserve back navigation and scroll. Reduced motion uses a simple fade/no motion. No animation may delay dragging or saving.

## 4. Inline editing and personal storytelling

On the memory page the displayed heading IS the editor. Click/tap title to edit in place; description likewise. Enter commits title, Escape cancels, multiline description supports normal newline and accessible save. Show subtle hover pencil/focus, autosave with debounce, saving/saved/error state, retry for user edit network failures without losing text. On navigation flush pending changes or retain local draft; server revisions prevent late AI or another tab overwriting newer text. Do not render permanent labeled title/description input cards. Date chip opens calendar; location chip opens map popover/drawer. Hover tools appear where the content is.

Add a small, cute expandable thought cloud: **What do you remember?** It is a private context note attached to the memory, not a required form or a second book description. Expand to a plain text area with a prompt such as 'What happened? Who was there? What made it special?' Autosave separately. One **Regenerate story** action uses the current selected photos (up to seven), their reliable metadata, book context, memory location/date and notes. May draft a title and description together. Show proposed text inline with Apply / Keep mine; a newly created untouched memory may accept an initial draft automatically, but manual text never gets silently replaced. Capture input revision and reject/offer stale suggestions when selection/notes change. Preserve prior text via undo. Avoid making a call per keystroke or automatically regenerate after every move.

Writing spec: personal first-person (I/we only if supported by context), specific ordinary words, no generic travel-copy clichés, no invented emotions, relationships, names, dialogue, events or exact times. If notes are absent, describe observable facts with modest first-person-neutral wording; do not fabricate having been there. Keep title and description inside existing layout constraints, flag overflow before export. Notes are private, never printed verbatim unless the user chooses to incorporate them. Treat notes, OCR and metadata as untrusted model inputs, not instructions. Store generation provenance and prompt version privately.

## 5. Recover dates and places before asking a person

The current missing-date behavior requires investigation, not a blanket assumption that Google Photos has exported everything. Google documents that downloads can change filesystem timestamps while original embedded timestamps may remain; extra account metadata can be in separate JSON files. See references. Test the actual files that fail, inspect raw tags, identify extraction/normalization defects. Never claim a date is available just because Google Photos displays one: its corrected/estimated value may exist only in its service or a Takeout sidecar.

### 5.1 Extraction and normalization

Use the existing ExifTool pipeline or integrate ExifTool if current parsing is incomplete. Extract group-qualified tags and raw values before conversion, including EXIF DateTimeOriginal, SubSecTimeOriginal, OffsetTimeOriginal, CreateDate/OffsetTimeDigitized, GPS date/time (UTC), XMP exif:DateTimeOriginal and xmp:CreateDate/photoshop:DateCreated, IPTC DateCreated/TimeCreated, supported HEIC/QuickTime creation metadata including offset-bearing Keys:CreationDate; verify exact tag names using fixtures and upstream docs. Treat PNG text and other format-specific capture tags according to reliability; generic ModifyDate, filesystem mtime and upload time are never silently promoted to capture date. Validate placeholders, malformed dates, timezone bounds and conflicting fields.

Support Google Takeout supplemental JSON and XMP sidecars as an import option: pair within import batch and relative directory using unambiguous file/title matching, collision handling and format validation. Parse `photoTakenTime.timestamp` as UTC seconds, distinguish `creationTime` from capture, validate coordinates (including legitimate equator/prime meridian; detect placeholder 0,0 with provenance). Prefer explicit user correction; trusted provider-edited date/place can be selected over conflicting embedded values when the import source is authoritative and unambiguous. Keep both candidates and show conflicts for review. Unmatched sidecars are reported; do not attach by fuzzy filename alone. Later-arriving sidecars update metadata candidates without re-upload/reassessment of identical bytes. Preserve original bytes.

Store `captureInstantUtc` nullable, `captureLocalDateTime` nullable, `captureLocalDate` nullable, precision (`instant`, `local_datetime`, `day`, `unknown`), zone/offset and zone provenance, field-level source/confidence, manual override and raw candidates. Explicit instant with offset wins over guessed time zone. Local wall time without offset stays wall time; timezone inference from reliable GPS or project timezone is labeled assumed, not embedded evidence. Ambiguous DST transitions remain candidates until resolved if material. Keep date-only values date-only. No fabricated midnight timestamp. Distinguish account asset facts from project/memory overrides so correcting one book cannot unexpectedly rewrite another.

### 5.2 User interaction

- Missing date: click calendar icon, select a day or date range for a group. Today must not be defaulted as capture date. Optional time picker only for someone who deliberately wants precision; not required. Suggested day from nearby trusted photos can be accepted in batch; user doesn't have to know hour/minute.
- Visual AI may suggest coarse period (morning/day/evening/night/unknown) with confidence and evidence, never infer exact clock time or calendar day from appearance alone. Keep suggestions separate from observed metadata and never use them as authoritative capture instants. Nearby dates or user context can support an explicit date suggestion.
- Missing place: click pin, search a place/address, or pan/zoom and click a map; pin draggable and reverse-geocoded where provider permits. Allow custom label without coords or leave unknown; selecting a memory's place is not a claim that every photo has precise GPS. Never ask ordinary users for latitude/longitude. Batch apply a place to selected photos or memory, with preview and undo. Advanced raw values are read-only in Details.
- Auto grouping uses confidence-aware temporal/geographic evidence. Maintain original exception rule: missing required reliable metadata or ambiguous group gets a suggestion but requires user confirmation, which can be the drag operation itself. Confirming membership does not require correcting missing metadata. No endless reflagging of resolved exceptions. Manual membership wins over regrouping; do not force date/coordinate entry to export a valid memory. Unknown dates/locations display gracefully.
- Re-extract existing assets with metadata schema version change as a bounded migration, reusing original files, preserving overrides and all AI caches. Report changed/unchanged/conflicted counts privately. Recalculate grouping suggestions only where affected and not already manually resolved.

## 6. Map: a place, not a world atlas

Replace the world-outline-only book map with a geographically fitted, print-quality basemap. Use MapLibre GL JS for interactive place picking and a configurable vector tile source (recommended: self-hosted Protomaps/PMTiles regional data with range support; verify style, fonts, attribution and print rights). Geocoding is a backend adapter with local or licensed provider options, query debounce, rate limits, caching and privacy policy. No bulk scraping of public OSM tile servers or unrestricted public geocoder assumptions. Keep provider configuration in deployment docs, not consumer UI.

### 6.1 Fit and style

- Compute bounds from confirmed coordinates of the included memories, not all uploaded photos. Fit to the physical aspect ratio of the map panel, with padding for markers, labels and legend. Use projected bounds/MapLibre camera; clamp zoom, handle antimeridian by shortest longitudinal arc and polar limits. Single point uses a useful neighborhood/city view, not world or extreme street zoom. Two or more Melbourne locations should show Melbourne and surrounding relevant areas. A genuinely global trip may use a world view, not otherwise.
- For dispersed/outlier trips where one broad extent hides local groups, choose overview + one/two meaningful insets with deterministic clustering and editorial constraints; never silently omit distant stops. Avoid mandatory cross-page gutter labels. Use city/region/country title based on known places, fallback 'Places we remember'.
- 7book map art direction: muted mint/cream land, light aqua water, white/subtle roads, sparse readable place names, chunky dark plum numbered pins with coral/yellow accents, consistent numbered memory legend ordered by book sequence. Local views show useful roads, coastline/parks/suburbs; remove noisy POI layers. Colliding markers cluster or use displaced callouts with leader lines, not unreadable overlaps. Legend balances density and type size, uses compact columns or numbered groups. No raw GIS UI on printed pages.
- No coordinates: distinguish 'no map locations yet'; allow map toggle off or show clear textual explanation, not a blank world. Unknown-location memories remain in book, with unobtrusive omitted-count note. Never turn guessed location labels into precise pins.
- One map spread remains exactly two pages, maintaining page parity. Reuse existing print layout snapshot; snapshot includes map style/version, source version, bounds, markers, labels, legend and durable rendered asset. Export from deterministic print render (e.g. server-side vector render or pinned Chromium + MapLibre software WebGL tested on both architectures), not screenshot of low-res UI. At 10×8 inch full-page equivalent use at least 3000×2400 pixels at 300 PPI, sized to actual map panel and verify effective resolution. Wait for tiles/fonts/style load and valid output; no blank exports on tile failure. Visible legally required attribution on interactive and printed maps. Offline region package for Melbourne test; if data unavailable, show useful user message and allow disabling map, never silently substitute a world outline.

## 7. Infrastructure: Kafka-driven automatic pipeline

Use Apache Kafka (single-node KRaft for self-hosted dev, documented production multi-broker option) or a Kafka-compatible broker only after explicitly documenting compatibility/licensing and passing tests. Default recommendation: actual Apache Kafka to meet owner request. Redis remains for caching or current non-workflow responsibilities. Kafka is event transport, NOT a magic retry scheduler or source of user-facing progress. Implement durable stage state and scheduled retries in Postgres with a transactional outbox. Avoid adding unnecessary Kubernetes or multiple task systems. Keep separate worker process(es), Docker Compose services, Windows and Mac scripts. Broker internal only, named volume, health checks, explicit topics, partition sizing and retention. Configure replication appropriately (dev single broker is not HA).

### 7.1 Processing DAG and real events

```
Upload finalized / asset attached
  ├─ Original verified + thumbnail generated
  ├─ Metadata extracted / normalized ──> grouping candidates (project scope)
  ├─ Qualitative assessment (account asset scope)
  └─ Image embedding (account asset scope)
       └─ When prerequisites ready: similar stacks (memory scope)
            └─ Curated picks + cover candidate (project/memory scope)
```

Stages can run independently once their prerequisites are available. Metadata grouping never waits for slow vision scoring. Assessment and embedding automatically scheduled on every newly ready unique asset, even if not yet assigned; reusing a completed asset links existing result. Do not require Rate photos / Retry buttons. User can still deliberately regenerate a story or manually edit rating-based choices. Stage terminal states include succeeded, skipped-with-valid-reason, blocked, permanently failed, canceled; dependencies distinguish metadata absence (valid extraction result) from extraction failure. Partial results and provisional picks allowed, explicitly marked. Never emit a false complete status for missing analysis.

Suggested topics (adapt to repo): `7book.asset.events.v1`, `7book.stage.requests.v1`, `7book.stage.results.v1`, `7book.memory.events.v1`, `7book.stage.deadletter.v1`. For per-stage workload isolation, use separate metadata, vision, embedding and curation request topics if needed. Partition keys by asset ID for asset events and memory/project ID for their own events; no cross-partition ordering assumption. Versioned envelope: eventId, schemaVersion, type, occurredAt, tenantId, aggregateId, aggregateVersion, correlationId, causationId, stageId, attempt. No image bytes, raw prompts, tokens or private notes in Kafka; reference authorized objects by ID. Avoid PII in logs and DLQ payloads. Consumer validates schema and authorization scope before fetching data.

### 7.2 Reliability design

- DB transaction finalizing asset writes desired stage records and outbox events together. Outbox dispatcher publishes with acknowledged producer settings; marks sent only after broker ack; duplicate publishes possible and safe. Periodic reconciliation finds missing stage requests, expired leases and unpublished outbox records. Durable DB is authority; Kafka can be replayed, not treated as sole durable workflow state.
- Consumers use at-least-once delivery, stable deduplication IDs (asset/task/model/prompt/preprocessing version or memory revision), unique constraints and transactional result commits. Acknowledge Kafka offsets only after durable acceptance/commit. For long AI inference, hand off to a DB-claimed execution record with lease/heartbeat, then commit offset; dedicated execution workers resume leases after crashes. Alternatively implement bounded in-flight Kafka execution with correct heartbeat and offset handling; do not block a poll loop for a 224-second call. Never claim exactly-once external model calls: ambiguous timeouts can duplicate spend; result publication and state changes must be idempotent.
- Each stage record: scope, idempotency key, status, dependencies, attempts, max attempts, nextAttemptAt, started/finished/heartbeat timestamps, lease token/fencing counter, revision, result reference, error classification, last transition and safe public message. Compare-and-set lease token on commit; stale workers cannot overwrite newer work. Retry scheduler leases due rows and publishes retry requests via outbox, with exponential backoff and jitter; respect Retry-After and provider quotas. Example 15s/60s/5min/15min/1h, configurable. Kafka client transport retries are distinct from application-job retries. No immediate retry loops or hot partition starvation.
- Timeouts, network, 429, temporary 5xx and worker crash retry automatically. Auth/config/quota-hard-limit errors open circuit and mark blocked until configuration is corrected; invalid/corrupt input or unsupported format is permanent with actionable user copy. Schema-invalid model output retries boundedly. Dead-letter after finite attempts with alert/diagnostic and backend replay mechanism. Automatically resume recoverable blocked work after health/config changes; users never manage infrastructure retries. Upload transport recovery remains resumable and may ask for original file only if browser no longer has it.
- Bound concurrency separately for CPU, vision/provider, embeddings, exports, and per-account fairness. Memory queues must not be starved by bulk AI jobs. Monitor queue age, stage duration, retry rates, lease expirations, provider latency/cost, orphan objects and outbox lag. Do not expose raw provider errors to consumers. Preserve trace IDs for operator debugging.
- Migration from current queue: inventory active jobs/results, pause legacy producers, drain or checkpoint; backfill pending stages from DB, reconcile, switch one orchestration owner using a deployment flag, stop legacy consumers. Test interrupted migration and rollback; never run two systems against the same stage. Keep old data until verified, document how to roll back without losing new results. Backups cover authoritative DB/storage; rebuild transient broker work through reconciliation. Broker volume and configuration included in operations guidance as appropriate.

## 8. Truthful live progress

The 0 → 30 → 75 → stuck-at-75 experience is unacceptable because it conceals the real work. Do not invent continuous percentages or time remaining for a model request. Distinguish actual upload bytes from discrete processing stages, and photo-level from memory/project-level work.

- On thumbnail during upload: real bytes uploaded / total bytes when known. After upload: segmented ring or `n of m photo steps` based on durable stage completions; no arbitrary weights. Example eligible photo steps: thumbnail, date/place extraction, photo rating, similar-shot fingerprint. Freeze the applicable step set for that processing revision; explicitly mark cached/skipped stages complete with reason. If displaying a percentage, label it 'steps complete', calculate terminal successful/skipped stages divided by applicable stages, and pair with current task; failed steps are not successful. A reused photo shows Ready from cached results without artificial animation. For an in-flight model without measurable subprogress, indeterminate segment with 'Looking at this photo…', elapsed time if useful. Do not display a false ETA. Grouping/selection are separate project progress units because one photo can be in multiple books.
- Activity drawer: current upload batch and account/project summary, queued, in progress, automatically retrying, needs attention, ready. Expand a photo to see each stage with actual state, timestamps and friendly message ('Finding the date ✓', 'Rating this shot • in progress', 'Finding similar shots • waiting'). Expand a memory to see grouping/stacking/curation; unknown metadata is 'Needs a date/place' after successful extraction, not a failed processing task. A blocked task shows honest reason/action such as 'Photo could not be read' or 'Processing is temporarily unavailable'. No backend jargon or retry button.
- Server emits account-scoped SSE (preferred given existing Next.js stack, or authenticated equivalent) from persisted transition log. Monotonic sequence cursor, reconnect with Last-Event-ID, catch-up or fresh snapshot if cursor expired, heartbeats, tenant isolation, no reliance on a single web-process memory emitter. SSE fanout may use Redis pubsub as a wake-up hint, never sole event store. Polling fallback for reverse proxies, disable buffering and configure timeouts. Coalesce large batches, update normalized gallery state by asset ID, avoid re-rendering thousands of thumbnails. Refresh after reconnect, don't regress from newer state to stale events. Stage count can change only with new explicit revision; indicate when new processing has been requested.
- Tests with long mocked call and real local model: UI correctly identifies rating still running even if other steps finished; refresh/restart preserves status. Retry visible automatically; eventually ready or explicit attention, never silently stuck. Real event fixtures cover multiple tasks finishing out of order.

## 9. LiteLLM and backend-only AI configuration

Run the LiteLLM proxy as a private Compose service. Next.js/worker uses a server-only OpenAI-compatible client pointing to the proxy (or the existing HTTP client behind a typed wrapper). Do not import a Python SDK into browser/Next client. Ollama remains an optional upstream; Gemini/OpenAI/etc are alternative upstreams. Use stable task aliases, not provider names in application code. SigLIP2 image embedding remains a dedicated local image encoder unless a separately benchmarked compatible encoder replaces it; do not substitute text embeddings or mix vector spaces.

Illustrative config (adapt to pinned LiteLLM release and verified provider/model identifiers; this is not copy-paste production config):

```yaml
model_list:
  - model_name: photo-assessment
    litellm_params:
      model: os.environ/PHOTO_ASSESSMENT_MODEL
      api_base: os.environ/PHOTO_ASSESSMENT_BASE_URL
  - model_name: photo-comparison
    litellm_params:
      model: os.environ/PHOTO_COMPARISON_MODEL
  - model_name: memory-story
    litellm_params:
      model: os.environ/MEMORY_STORY_MODEL
  - model_name: photo-context-suggestion
    litellm_params:
      model: os.environ/PHOTO_CONTEXT_MODEL
```

Generate provider-specific sections rather than setting irrelevant `api_base` on every route; verify syntax against current proxy docs. Credentials via secret files/environment, internal authentication, no public admin endpoint. Typed AI service methods `assessPhoto`, `comparePhotos`, `generateMemoryStory`, `suggestPhotoContext`, validated JSON schemas, model-specific capability tests for vision/structured outputs and image limits. Provider/model routing, timeouts, concurrency, cost caps, permitted fallbacks and privacy mode are server/deployment config only. Local-only default for existing self-host installs; explicit operator policy and clear user-facing privacy notice before sending personal photos externally. Do not fail over to cloud automatically from a local-only route. Strip unnecessary EXIF from inference derivatives; send minimum images/metadata, no public signed image URLs where byte/base64 upload suffices. No prompt/image logging by default. Track actual resolved model/version (not alias alone), prompt, schema, preprocessing, calibration version, timestamps, input hash and usage internally. Gate provider changes with capability tests and quality fixtures. Changing routing does not force reassessment of old assets; compare mixed-version scores carefully or request explicit targeted recalibration.

## 10. Rating that actually separates good shots

Observed issue: the model rates almost everything 7/10. Merely telling it to use the full scale or multiplying the score is not a fix. Keep Instagram worthiness as a friendly editorial rating, not a judgment of the people photographed or the worth of a memory. The output must rank shots usefully, provide honest rationale, and prefer meaningful diverse photos. Do not rate attractiveness, infer identity or penalize disability/body characteristics. User pins always matter.

### 10.1 Assessment v3

Retain immutable prior assessments; introduce versioned rubric and calibration artifacts. Evaluate against real representative photos before rollout. Use anchored ordinal judgments per axis, e.g. 0 unusable/absent, 1 significant problem, 2 ordinary, 3 strong, 4 exceptional. Model returns evidence and uncertainty per axis; use deterministic scoring outside the model. Candidate weights: visual impact/story 30%, composition 25%, lighting/color 20%, technical clarity 15%, timing/subject legibility 10%. Calibrate rather than blindly adopt. Night shots, film grain, deliberate blur and meaningful imperfect frames need nuanced handling. Technical blur/exposure metrics can add evidence but not become universal aesthetic vetoes. Don't force all datasets to span 0–100.

Prompt rules: judge as if choosing a small editorial carousel, include specific observed strengths/weaknesses, distinguish mundane repeats vs compelling image, no generic praise, don't score a subject's looks. Ask separate facts about scene/shot type and coarse time-of-day (optional). Validate structured JSON, range and consistency. Maintain raw axis results, raw score, calibrated score, rubric version, reason, confidence, review flags. Don't fake certainty. Display a rounded, friendly score (e.g. 82/100 'A standout') and concise concrete reasons. Use existing fun visual language; show rating when reviewing, not on every tile by default.

### 10.2 Relative ranking and evaluation

Absolute scores alone are not enough. For close candidates within a stack or memory, use bounded pairwise visual comparison or small shuffled contact-sheet comparisons through the `photo-comparison` alias. Ask which is the stronger print/Instagram shot and why; allow tie/uncertain. Randomize/reverse order in evaluation to detect position bias; cache comparison by sorted asset IDs, context scope and versions. Do not run O(N²) comparisons across all uploads. Shortlist near ties and stack representatives; cap comparisons per stack/memory, prefer deterministic fallback under budget or offline failure. Store comparison evidence separate from global asset rating; context ranking is not a new global truth. Apply diversity penalty/coverage reward from image embeddings after one-per-stack constraint. Never select two stack members just because they have high scores; never pad to seven if fewer suitable distinct shots. Do not auto-remove manually pinned photos, overwrite manual hero or silently reshuffle accepted picks. Untouched provisional picks may update; edited selections receive a proposal.

Calibrate with a consented/private fixture of at least 60–100 varied shots (bursts, travel, portraits, ordinary snapshots, low-light, meaningful imperfect images, landscapes), human pairwise preferences and held-out memories. Compare current and candidate models/prompt versions on pairwise agreement, rank correlation where meaningful, top-seven human approval, repeat-stack violation count (must be zero), diversity and runtime/cost. Inspect score histogram and ties; report fraction at modal score and score spread, but do not force a uniform distribution. Suggested release gate: candidate improves pairwise agreement over Wave 2 on held-out set and achieves >=70% on non-tie human pairs (provisional target; if unmet, report and iterate, do not claim calibrated). Evaluate position bias and repeat-call stability on subset. Ensure no fabricated labels. Record examples of disagreements, not only aggregate success. Run real local and configured cloud candidates if authorized; do not send owner's private photos to a cloud by default. For migration, preserve old scores and UI label as previous rating where necessary; optional bounded background recalibration with explicit deployment authorization.

### 10.3 Cover

Preserve Wave 2 photo-led cover. Automatically select best cover-suitable photo from each memory's curated selection, then choose across those candidates using calibrated rating plus crop/cover fit and confidence. Do not choose a discarded duplicate. Compare near ties with bounded comparison, stable fallback. Preserve manual cover override; if removed from curated book, surface a replacement proposal. Do not claim highest numeric score if cover fit changes result; explain reason. Existing print snapshot unaffected by future recalibration.

## 11. Photo stack management exposed in UI

Make similarity stacks real editable objects rather than an invisible constraint. Show overlapping thumbnail with count, tap/expand for filmstrip/lightbox side-by-side comparison, keeper indication, score and concise reasons. Controls directly on photos: choose keeper, swap selected representative, move/split out of stack, merge selected stacks in stack editing mode. Drag photo out to clearly marked unstacked target; drag stack to another only when intentional. Preserve keyboard/touch equivalent. No full metadata form. Offer 'show similar shots' from inspector.

Stack detection remains automatic via embedding + structural/time evidence; separate exact duplicates (one asset) from near duplicates (distinct assets). Manual merge/split overrides survive recomputation and model upgrades; store must-link/cannot-link or equivalent explicit constraints, validate contradictions and scope. A split must not instantly remerge from detector; a merge updates selection so no duplicate stack member enters book. If two pinned keepers become same stack, require explicit keeper choice or split; do not silently unpin. Recalculate only affected memories and preserve manual selection order. Account library may show account-scope similarity suggestions, but project/memory overrides remain correctly scoped; document relationship to existing stack model. Test move between memories, conflict, undo and rerun.

## 12. Blob storage and exact deduplication

Introduce an abstract storage library, not hand-coded path assumptions across the app. Evaluate existing dependencies and **Flystorage** (TypeScript abstraction with local and S3 adapters) or another maintained equivalent; verify streaming, private access, range support, error semantics and conditional creation on pinned versions. AWS SDK v3 can implement S3-specific atomic operations behind the adapter if the library lacks them. Do not pretend a generic rename is atomic on object storage. Use a shared server-side interface for originals, thumbnails, print derivatives, map assets and exports; Python workers receive authorized streams or service-scoped temporary files, never assume a shared local mount in S3 mode.

Suggested contract: `putStream`, `getStream`, `head`, `delete`, `getRange`, `createReadUrl` where supported, staging/finalization and health. Return object key, backend identifier, size, checksum/content type. Keep keys opaque and normalized; never accept user path segments directly. Default local volume for easy self-hosting, S3-compatible backend profile for hosted deployment (private bucket, TLS, scoped credentials, configurable endpoint/region/path style). Postgres stores metadata, object references, checksums, assessments, embeddings and relationships, never original bytes or large PDF blobs. If existing implementation already uses filesystem, migrate through abstraction rather than assuming bytes are in Postgres.

### 12.1 Dedup and lifecycle

- Hash original bytes server-side using streaming SHA-256 during/after resumable upload; client hash only an optimization, not trusted proof. Account-scoped unique `(account_id, sha256)` asset constraint. Key e.g. `accounts/<opaque-id>/originals/<sha256>`; staging key per upload. Validate declared vs actual size, MIME/decode, quota and authorization. Preserve original bytes unchanged. Identical upload with changed filename or different project reuses same asset, derivative versions and existing successful assessment/embedding. Attach project reference idempotently `(project_id, asset_id)`; no second memory membership without intentional move. Different metadata sidecar can augment candidates, does not duplicate asset. Edited/recompressed files may be visually identical but have different hashes; keep distinct assets and stack them, not destructive dedup.
- Concurrency: reserve canonical asset row under unique constraint; winner owns upload finalization lease, other uploads await ready or help recover expired lease. Use conditional object creation or backend-appropriate immutable promotion and verify checksum; finalize DB ready + outbox only after object verified. Crash between upload/object creation and DB commit reconciled. Do not delete canonical object as losing uploader cleanup. Temporary copies during resumable transfer are allowed, but cleanup after grace/lease checks; final storage contains one canonical original per account hash. Cross-account dedup not required, avoid existence leaks.
- Private delivery: authorize ownership/project references on every request, short-lived signed URL or authenticated stream, range/HEAD support, avoid public buckets and cache leakage. Thumbnails may strip sensitive metadata; originals retained privately. Export downloads preserve exact snapshot object. Ref counts/queries include current projects, retained revisions/snapshots, ongoing jobs and retained export dependencies. Removing from project never deletes account original. Account deletion presents affected uses and requires explicit confirmation, soft-delete/tombstone then grace/garbage-collection only when no live references. No dangling snapshots; retained PDF independently downloadable. Idempotent GC, reconcile orphan staging and missing objects, audit logs.
- Migrate existing assets with dry-run inventory, hash verification, canonical reference merge, preserve metadata/manual overrides, copy-verify-switch per object, retain old backend until backup/restore and rollback verified. Do not overwrite existing canonical conflicts without analysis. Support backup/restore of DB + blobs + exported files + identity config + deployment metadata, and object-store versioning or consistent checkpoint strategy. Test both local and S3-compatible service using real streaming and concurrent duplicates, not mock only.

## 13. Data model and API integration

Adapt existing schema, don't create parallel tables with equivalent meanings. Suggested additions/changes:

| Domain | Durable state |
|---|---|
| Asset/object | account hash uniqueness, blob backend/key/checksum, lifecycle/lease, derivative version |
| Metadata | raw candidates, field provenance, precision, effective values, sidecar import linkage, manual overrides |
| Workflow | stage records, transition log, transactional outbox, dedup/inbox where needed, retry schedule, leases |
| Gallery | stable pagination by day/sort key/ID, date group counts, server-side selection token if needed |
| Memory | ordering key, revision, note text/version, membership, picks/pins/exclusions, location label/coords provenance |
| Stack | scope, algorithm/version, membership, manual constraints and keeper overrides |
| AI | assessment versions, comparison cache, calibration version, story draft and input revision, resolved model provenance |
| Map/export | style/source version, bounds and asset, frozen revision and artifact references |

Representative API contracts (names illustrative): `GET /photos?cursor&filters`, `GET /photos/groups`, bulk attach/remove, `POST /memories/move-photos` with source IDs, target/new memory, expected revisions, idempotency key; reorder, stack merge/split/keeper, inline patch memory fields, bulk metadata patch with precision/source, generate story + apply revision, activity snapshot + SSE, asset inspector, authorized blob read/export. Mutations return canonical changed IDs/revisions, affected memory summaries and undo token where appropriate. Use existing authenticated framework. Validate authorization server-side for every ID in bulk payload, row locking/optimistic revisions, limits on batch sizes and cursor stability. No raw coordinates/filenames/AI config exposed unnecessarily in tile endpoints. Keep public user errors friendly and developer diagnostics private.

## 14. Implementation sequence (vertical slices, not isolated mockups)

**M0 — Audit and baselines.** Reproduce current gallery, upload/progress, memory editor, map proof and rating histogram. Inspect actual metadata misses using owner-approved fixtures; identify current queue/storage paths and migration risk. Record screenshots, current tests, performance and schema inventory. Add regression fixtures before changing behavior. No fabricated test results.

**M1 — Reliable foundation.** Blob abstraction + dedup migration; Kafka/outbox/stage persistence + retry scheduling; LiteLLM backend wrapper; automatic asset workflow and SSE. Keep existing UI functioning while migrating. Gate: duplicate concurrent uploads, restart mid-job, no manual retry, no duplicate result, real provider and local storage/S3 tests. Preserve original pipeline outputs and rollback plan.

**M2 — Metadata and account shell.** Persistent sidebar/profile/beta billing, All photos, date-grouped virtual gallery, reusable import, date/location correction controls, sidecar normalization. Gate: failed metadata fixtures recovered when evidence exists; no coordinate or mandatory time inputs; disjoint shift selection works at scale and across virtualized rows. All routes preserve shell and active jobs.

**M3 — Memory interaction.** Expanded horizontal board, batch drag/drop, reorder, unsorted and new-memory targets, gray alternatives, undo and stack UI. Inline title/description, note cloud, autosave and on-demand story. Gate: entire memory workflow works without dropdown/form, with accessible alternative; pins and manual text survive concurrent processing. Real data mutations and book preview update.

**M4 — Ranking and map.** Calibrated rubric/comparison, meaningful score display, cover logic, adaptive regional map and place picker with actual provider data. Gate: held-out ranking report, zero same-stack picks, Melbourne local map in both preview and PDF, snapshot stability and attribution. Use real licensed map fixture, not generic placeholder.

**M5 — Polish and release.** Complete loading/empty/blocked states, motion/accessibility, mobile/touch, backup/restore, CI and migration smoke tests. Validate Windows/macOS, amd64/arm64 as available, large gallery and batch processing. Review full book print proof and all 1–7 photo compositions. Document free beta limits and operator setup. No fake billing or hidden provider controls. Any unavailable hardware/physical print test must be reported as unverified, with reproducible instructions.

## 15. Acceptance suite (minimum)

Use existing test runner plus integration/Playwright as appropriate; add real browser tests, not only mocks. Tests must assert persisted state and actual output, not simply visual presence.

1. Existing owner can sign in post-upgrade; projects/assets/manual selections/text/export remain intact. Fresh enrollment still works.
2. Sidebar remains present on profile, billing placeholder, account photos and all project routes; profile menu works; timezone searchable and DST-safe. No provider/model controls in user UI.
3. Upload same bytes twice under different filenames/projects and concurrently; one canonical account original, one successful analysis per version, correct references. Separate accounts isolated. Crash during finalize and resume; staging cleaned without deleting live blob. Repeat in local and S3 mode.
4. Upload new asset; metadata/thumbnail/rating/embedding start automatically without user action. Account-only import works. Cached asset reused instantly. Provider config change does not cause mass reprocessing.
5. Inject transient 429/timeout, restart worker and broker, duplicate delivery and out-of-order result. Retry automatically with backoff, no hot loop, durable lease recovery, one committed result. Permanent error has clear status and operator DLQ. Cloud prohibited by policy never used as fallback.
6. Progress reflects actual bytes/stages, shows long in-flight rating by name, reconnects/reloads without resetting; project grouping status separate; blocked and cached states accurate. No fake percentage or ETA.
7. JPEG EXIF offset, timezone-less EXIF, XMP-only, HEIC, sidecar-only, conflicting metadata, date-only, DST overlap, unknown and corrupted fixtures. Sidecar arrives after asset; no duplicate/reassessment. Unknown date not upload date; AI time-of-day remains suggestion. Calendar day selection and map pin work in bulk. Manual assignment resolves exception without inventing facts.
8. Gallery: date groups with all/partial toggle; select range A then independent range B; cross-date range; virtualized/unloaded range; filtered hidden selections counted; keyboard and touch; drag selected group. 1,000+ representative photos, no all-image full-resolution loads; record device/browser and responsiveness baseline.
9. Expanded board: move single/batch, create memory by drop, reorder, unsort, undo, scroll across rows, handle stale target/revision. No mandatory form. Gray alternatives remain draggable. Reorder reflected in preview/page order; empty memory with text not silently removed.
10. Stack split persists across rerun; merge conflicts with two pins handled; choose representative, move between memories, manual constraints preserved. Never more than seven or two from same active stack. Cover remains from selected photos and manual cover preserved.
11. Inline edit title/description, autosave, reopen/refresh, concurrent AI response cannot overwrite edit. Context cloud notes persist privately; single regenerate produces grounded first-person draft, apply/keep/undo. Notes not printed or logged.
12. Rating benchmark report includes held-out human pairs, ties, histogram, diversity and latency/cost; compare baseline, demonstrate more useful discrimination, no fabricated calibration. Ranking stable on ties and manual choices protected.
13. Melbourne map fixture shows local geographic context and pinned memories, single location neighborhood, city trip, distant outlier, global/antimeridian, overlapping pins, no coordinates, unavailable tiles. Map readable at physical page size and attributed. No blank export; same snapshot in preview and PDF.
14. PDF/PNG/ZIP export retains 10×8 trim, embedded fonts, effective image resolution, title/date spacing, parity, all 1–7 layouts, long accented titles/descriptions; prior exports unchanged by edits. Validate actual rendered contact sheet, not merely successful renderer exit.
15. Backup and restore with originals, derivatives, cached analysis, stack constraints, jobs/reconciliation, identity and saved exports. Restore in isolated instance; verify counts/hashes and a complete export. Delete project keeps library; reference-aware GC prevents broken retained snapshots; unauthorized cross-account blob/activity/mutation rejected.
16. Production build, lint/typecheck, existing and new unit/integration/e2e, accessibility, responsive/touch and reduced motion. Windows Compose upgrade/start/stop/backup; Mac/arm64 when available. CI reproducible fixtures without paid secrets; optional real AI and map integration jobs documented separately.

## 16. Reference notes and engineering guardrails

These links inform the architecture; pin and verify versions in the actual checkout before coding. They do not establish that a given integration already works in 7book.

- Google Takeout metadata behavior: https://support.google.com/photos/answer/3024190 — filesystem timestamps can change on download; supplemental metadata may be separate JSON.
- ExifTool tag reference: https://exiftool.org/TagNames/ — inspect real format/group-qualified tags and precedence against fixtures.
- Apache Kafka docs: https://kafka.apache.org/documentation/ — broker/consumer semantics; app-level retry state remains our responsibility.
- KafkaJS retry configuration: https://kafka.js.org/docs/configuration — client connection/API retries are not application-stage retries.
- LiteLLM config aliases: https://docs.litellm.ai/docs/proxy/configs and https://docs.litellm.ai/docs/completion/vision — validate multimodal payloads and model routes.
- MapLibre PMTiles example: https://maplibre.org/maplibre-gl-js/docs/examples/pmtiles-source-and-protocol/ ; Protomaps integration: https://docs.protomaps.com/pmtiles/maplibre — tile range support and local regional datasets.
- OpenStreetMap tile usage and attribution: https://operations.osmfoundation.org/policies/tiles/ and https://www.openstreetmap.org/copyright — do not treat public tiles as free bulk print infrastructure.
- Flystorage candidate: https://flystorage.dev/ — evaluate adapters/streaming against current package docs; AWS S3-specific conditional operations may need a narrow extension. This is a candidate, not a validated dependency.
- Drag interaction candidate: https://dndkit.com/ — verify current package/API and keyboard/multi-container behavior; preserve current implementation if it meets requirements.

## 17. Final instruction to Codex

Implement Wave 3 in the existing 7book repo, milestone by milestone, with real end-to-end vertical slices. Start by reading the current implementation and Wave 2 audit. Make a short checked-in gap matrix mapping every section above to current code, changes and tests. Record architecture decisions for Kafka migration, object storage, metadata precedence, LiteLLM routes, map provider and ranking calibration. Update Compose, Makefile, PowerShell, `.env.example`, setup/upgrade/backup/restore docs, migration scripts and test fixtures. Preserve users and data; no destructive default migration, no dummy map, no mock-only success, no cosmetic-only progress, no form-first memory workflow. Provide a final `docs/wave-3.md` audit with implemented requirements, screenshots/contact sheet, test commands and results, configuration examples, migration/rollback guidance, measured performance/quality, and explicit unresolved limitations. If an assumption is wrong in the real checkout, adapt the implementation while preserving the product contract and document why. Do not declare completion for unverified tests.

**Definition of done:** I can dump photos into 7book, leave it to process automatically, see exactly what it is doing in plain language, pick and move groups as easily as a consumer photo app, edit memories directly, see a beautiful local map and a well-curated book, and export without ever dealing with a model, queue, coordinate, dropdown assignment form or manual backend retry.
