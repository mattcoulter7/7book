# 7book v2 implementation plan

**One memory per place per local day.** Import the batch, let 7book find places, then open the book. A person should be able to finish a well-documented batch without opening a location review screen.

This plan is based on the supplied `codebase.md` snapshot. Its `package.json` reports 0.6.20 and its last database migration is `068_upload_progress_indexes.sql`. “V1” means that snapshot. The implementation and verification steps below are proposed work. No runtime measurements or accuracy results are implied.

**Start here.** Build the known-place flow in steps 1–3 first. A hand-assigned test set should already produce the right memories, drag behaviour and finished book with all inference disabled. Then enable evidence sources one at a time and measure how many correct placements each adds.

[Product rules](#1-product-contract) · [V1 code paths](#2-where-v1-creates-work) · [Data and writes](#4-define-the-data-model-and-the-single-write-path) · [Resolver](#5-automate-place-resolution) · [UX](#7-simplify-the-current-ux) · [Delivery sequence](#9-build-and-release-in-this-order) · [Tests](#10-prove-the-automation-helps)

## 1. Product contract

The owner selects a batch for a new or existing book. Each included photo can have one effective place. A memory is the set of photos in that book with the same place ID and local capture date. Each eligible memory gets at least one photograph in the book by default.

```text
Batch or selected photos
    → prepare assets, dates and original GPS
    → collect venue evidence for related photos
    → assign a place to each supported photo
    → derive memories by (book, place, local day)
    → select diverse photos per memory
    → preview and export

Uncertain photos stay in Photos. A later decision rejoins the same flow.
```

**The key distinction is how time is used.** A gap in time can stop 7book borrowing a place from adjacent photos. A gap alone can never split a known place on one day into two memories. There is no trip layer, recurring theme, minimum photo count or manual regroup step.

### A small batch that proves the design

| Capture | Evidence | Result |
|---|---|---|
| Sat 09:00–09:18, 16 photos | Two reliable pins, a legible museum sign, one continuous scene | Museum · Saturday |
| Sat 09:45, 3 photos | Walking between two stops, no pins or identifying text | Unplaced, absent from the book for now |
| Sat 10:00–10:40, 11 photos | Café name on the menu, timed Calendar match, no camera GPS | Café · Saturday if corroboration passes the automatic policy |
| Sat 14:00, 5 photos | Same museum, independently identified | Add to Museum · Saturday |
| Sun 09:00, 4 photos | Same museum | Museum · Sunday |

If both venues resolve, 39 photos give **36 placed photos, three unplaced photos, three memories and two distinct places**. The book covers all three memories. The morning and afternoon museum photos compete together, with time diversity helping represent both visits.

Drag the three walking photos onto Saturday's café and the café has 14 photos. Undo restores the three unplaced photos. Drag one Sunday photo onto Saturday's café and the preview shows **Café · Sunday**. The date stays Sunday and a fourth memory appears. Correcting a genuinely wrong date is a separate edit.

### Proposed defaults where scope matters

- **Batch** determines which assets enter the book. Multiple batches in one book can contribute to the same memory. The same physical file counts once per book.
- **Place** means a named business, attraction, park, natural site or owner-defined place. A raw GPS pin, suburb, address or nearby landmark is useful evidence. Only a resolved destination creates a memory. An owner can name a private place without coordinates.
- **Day** means the local capture date. An exact date without a clock is enough to group an already placed photo. A missing or conflicting day leaves the place intact and the photo outside memories. Never invent a clock or use upload time.
- **Edits** in a book affect that book. All Photos supplies a library default to books without an explicit override. Keep this scope visible in the existing picker. A manual clear stays cleared until the person restores automatic placement.
- **Coverage** means every included place-day with an eligible photo gets an interior photo. A user can deliberately omit photos or a memory. No low quality score or low popularity can silently remove the only photo from a place.

## 2. Where v1 creates work

Paths below are relative to the supplied repository. Domain files in the table live in `packages/domain/`.

| Current path | Observed behaviour | V2 change |
|---|---|---|
| `photo-ingestion.ts`, `library.ts`, `metadata.ts` | Ingestion, attachment and metadata edits can queue grouping by asset. The library has its own import project. | Collect evidence at import, before a book is required. Attach existing results immediately. |
| `memory-grouping.ts` → `groupPhoto`, `planRegroup`, `applyRegroup` | Reads project membership, scores existing moments, creates trips and skips protected groups. | Replace membership inference with a deterministic update of the old and new place-day keys. |
| `photo-review.ts` → `candidates`, `scanBook`, `applySavedSuggestion` | Several clues can each produce a card for the same asset. Periodic scans rebuild candidates. | Store evidence internally, make one decision per photo, offer one question per genuinely ambiguous group. |
| `memory-venues.ts`, `VenueReview.tsx` | Another process splits or joins memories. The browser helps resolve venue pairs. | Establish stable place identity on the server before grouping. No open browser required. |
| `account-gallery.ts` → `correctPhotos` and `memories.ts` → `movePhotos` | One changes metadata and queues work. The other changes membership and can reject a conflicting venue. | Both call the same placement command. Dragging is an explicit correction. |
| `memory-order.ts`, `stories.ts`, `books.ts` | Reads infer labels from members. Story completion can write a memory location. Books load trip chapters and accepted selections. | All views read the same resolved place and day. Story edits affect copy only. Keep the selection contract. |

This is why turning on all the existing automatic suggestion switches would leave the consistency problem in place. Several parts of v1 can still decide where the same photo belongs.

## 3. Reuse the existing stack

Keep the Next.js application, TypeScript domain packages and workers, PostgreSQL with pgvector, Kafka outbox, Python image service, existing AI gateway, storage and print renderer. Add one local spatial data capability.

| Job | Implementation choice |
|---|---|
| Metadata | Keep ExifTool in `services/image/main.py`, `packages/clustering/metadata.ts` and sidecar reconciliation in `packages/domain/metadata.ts`. Preserve camera GPS, capture source, offset, uncertainty, Takeout variants and original bytes. |
| Visual clues | Reuse the image hash, existing SigLIP2 embeddings, `packages/selection/index.ts` duplicate logic and `packages/ai/editorial.ts` assessment result, especially `venueText`. A second image pass is optional. |
| Place lookup | Add a worker-side `PlaceProvider` interface. Start with confirmed personal places and the configured Geoapify adapter. Make a regional Overture Maps Places index queried with DuckDB Spatial the primary public source once coverage is measured. Use separate OpenStreetMap site polygons for large parks, campuses and attractions. |
| Calendar | Reuse the existing connection, time-window and event filters. Fetch a bounded interval once for relevant photos and compare locally. Calendar remains optional. |
| Persistence | PostgreSQL owns private decisions, identity, history, membership and book state. DuckDB reads public regional data. Avoid another transactional database or another queue. |
| Curation and print | Reuse `reviewData`, `suggest`, `refreshAutomaticPicks`, contact-sheet comparison, adaptive pages, crop controls, shared proof layout and immutable exports. |

**Spatial implementation.** Add a pinned DuckDB Spatial dependency to a small internal lookup adapter, preferably alongside the existing Python service with a bounded process pool and a read-only data volume. A separate build job creates versioned regional extracts from GeoParquet, with ID, permitted names, category, point, source and licence metadata. Index bounds, prefilter by bounding box, then use metre distances or actual containment. Validate coordinate order and known test distances. Publish atomically with a last-known-good fallback. Missing regions use the configured fallback without blocking import. Keep private coordinates, names and Calendar data out of public files and shared caches.

Keep the existing Google map and picker where enabled. Preserve Google-only IDs and live display behaviour. Use owner-supplied or suitably licensed names and geometry for durable print content. Track source-specific attribution in the data build and renderer. A source's confidence that a business exists says nothing about which venue a photo belongs to.

Implementation references are [Overture Places](https://docs.overturemaps.org/guides/places/), [DuckDB extraction](https://docs.overturemaps.org/getting-data/), [Overture licensing](https://docs.overturemaps.org/attribution/), [OpenStreetMap attribution](https://www.openstreetmap.org/copyright) and [Google Places storage policies](https://developers.google.com/maps/documentation/places/web-service/policies). Recheck the actual provider contracts before deployment.

## 4. Define the data model and the single write path

Add migrations starting at `069`. The runner in `packages/db/migrate.ts` validates checksums and applies SQL transactionally. Leave existing migrations intact. Run data backfills separately in resumable chunks.

### 4.1 Durable records

The following names are proposed. Reuse an existing table where it already meets the contract.

| Record | Contract and constraints |
|---|---|
| `project.pipeline_version` | Default existing projects to 1. Create new v2 projects explicitly. This value gates workers, mutations and reads together. |
| `project_source_batch` | Link owner, book and selected batch. Validate both belong to the same owner. Retain provenance across multiple uploads. `project_asset` remains the actual included photo set. |
| `place` and `place_alias` | Stable internal UUID within an owner, optional permitted label and point, kind, region, provenance and display policy. Unique provider ID per namespace and owner. Permit a private manually named place without a public ID. |
| `photo_place_decision` | One current row per owner/asset at library scope, plus at most one per project/asset if needed. Use separate partial unique indexes for null project and non-null project. Keep foreign keys for asset owner, project owner, project membership and place owner. |
| `place_change` plus per-photo items | One operation ID, actor, scope, timestamp, source and typed before/after values with revisions. Extend `photo_metadata_change` instead if it can enforce these semantics. A 50-photo action offers one Undo. |
| `memory`, `memory_asset` | Reuse IDs, memberships and editorial fields. Add `place_id` and `local_day` to memory. Enforce unique `(project, place_id, local_day)` for v2 keys. Keep existing unique `(project, asset)` on membership. Require both fields, single-day dates and no trip for active v2 memories. |
| Editorial state | Store durable per-book photo choices against `(project, asset)` and pair overrides against `(project, asset_a, asset_b)`. Keep per-memory note, title, inclusion, order and target with the key. Existing selection and stack tables can remain the rendered result. |

Use an indexed capture fact record or indexed columns for local day, instant when known, device, variant keys, original coordinates and input revision. An owner/day/time index and reverse references from evidence to dependants let a correction avoid a library scan. Keep work leases, short-lived candidate summaries and review groups separate from durable decisions. Never store one pending user action per signal.

### 4.2 Effective decision

Each decision stores `place_id` when assigned, mode, source, independent evidence references, confidence band, algorithm version, input fingerprint and monotonic revision. Keep a camera point and a venue point separate. Neither a generated caption nor a textual match may overwrite original metadata.

Resolve in this order, with the first applicable row winning.

1. Explicit book assignment or book-level clear, including a drag.
2. Explicit library assignment or library-level clear.
3. A valid book-specific automatic result, when local date corrections or reference photos give additional evidence.
4. The current library automatic result, if its evidence applies to this book.
5. Unplaced.

A stale automatic row cannot conceal a new correction. Explicitly distinguish **clear** from **resume automatic placement**. A clear blocks inheritance and reassignment at its scope. Undo restores the prior mode, including inheritance. Rejecting an incorrect candidate suppresses that candidate for the same evidence. Merely skipping a question hides it until meaningful evidence changes. Preserve negative choices through retries.

Use one shared query or domain reader, `effectivePhotoPlacement`. Once a scope runs v2, stop reading v1 JSON location fields as live assignment overrides. Retain the original metadata and unrelated date or image fields. Treat legacy data as migration input, with a compatibility adapter for v1 projects. Adapt `account-gallery.ts`, `photos.ts`, `photo-search.ts`, map endpoints, `personal-places.ts`, `board.ts`, `memory-order.ts`, `memories.ts`, `projects.ts`, `stories.ts` and `books.ts`. Make the gallery's “has a place” test use the assignment. A camera pin can still appear in the owner's photo map without implying a venue. Private places and exact coordinates must respect existing sharing boundaries.

### 4.3 Commands and atomic membership

Expose commands via the existing library and project workspace endpoints using the current Zod, permission and idempotency patterns. Suggested interfaces follow.

```text
setPhotoPlace(scope, selection, placeId, expectedVersions, requestId)
clearPhotoPlace(scope, selection, expectedVersions, requestId)
resumeAutoPlace(scope, selection, expectedVersions, requestId)
correctCapture(scope, selection, dateFields, expectedVersions, requestId)
undoPlacement(changeId, expectedVersions, requestId)
```

Add the project command to `apps/web/app/api/projects/[id]/workspace/route.ts` and the owner command to `apps/web/app/api/library/route.ts`. Both should call the same proposed `packages/domain/photo-placement.ts`. Keep `packages/domain/place-day.ts` responsible for `syncPlaceDayMemories`. Enforce at the module boundary that this is the only v2 service allowed to change memory membership.

The selection can be explicit IDs or a server-side group ID plus membership version and excluded IDs. Validate the exact reviewed set at commit. For a drag, resolve the target memory's place on the server and verify its version. Preserve an editor's existing book move capability without granting access to owner-only library places, Calendar details or other projects. A client cannot set machine provenance or raise confidence.

**Transaction for a book change**

1. Authorise the actor. Lock the project and affected assets in deterministic order. Validate decision revisions, target and group membership. Replay a prior success for a duplicate request ID. A changed selection returns a conflict and refreshed context.
2. Read old effective keys. Apply the place or date patch. Compute new keys. When either place or day is unknown, the new key is empty. When the key is unchanged, avoid rewriting membership or picks.
3. For changed keys, preserve editorial intent first. Upsert destination memories by key, update only the affected memberships, repair heroes and restore compatible photo choices. Remove empty memories from visible reads and counts while retaining their IDs and copy for undo or return visits.
4. Produce immediate local picks for changed automatic memories, or mark large ones as preparing until their local picks commit. Increment affected membership and selection revisions, touch the project once, record history and enqueue only affected follow-up work in the same transaction. Never call a provider under a database lock.
5. Return changed photo IDs, updated cards or invalidated keys, counts, revision and undo ID. Optimistic UI must reconcile to this response. On failure restore the prior layout and selection.

Use this same path for automatic decisions, date corrections, late sidecars, batch attachment, removal, archive/restore and undo. For a library change, update all inheriting active projects in a consistent lock order. If large fan-out needs queued work, record the required library revision and an outbox event atomically. Until caught up, serve each book's last consistent revision with an updating indicator and prevent a stale export. Reconcile archived books on restore.

**Protect manual edits.** Migration `001` cascades selection rows and stack overrides on membership deletion. A hero references a selection. Save intent before touching those rows. A crop, exclusion, pin and preferred frame travel with the photo. Apply a stack override only while both members are together. A title or story stays with its place-day. Keep a hidden empty key's copy recoverable. Never discard a protected pick to satisfy a seven-photo cap. If a move makes manual picks incompatible, preserve all choices, explain the specific conflict inline and ask for a replacement only where necessary. An edited title must never freeze future membership.

### 4.4 Close alternate write paths

Route or reject v1 writes for v2 projects at the domain boundary, including stale clients. Audit `assignPhotos`, `movePhotos`, `editMemory`, `editBoard`, `correctPhotos`, `undoPhotoCorrection`, `detachBookPhotos`, `substituteStandout`, `replacePrintPhoto`, saved review actions, story completion and board undo. Same-memory ordering changes order only. Swapping a pick cannot silently reassign a venue. A replacement from another place needs an explicit placement correction first.

Keep a consistency check that independently derives the expected membership set from effective placements and compares both directions with stored membership. Run it after backfills and in periodic bounded audits. Repair through the same projection function. No repair button belongs in the customer UI.

## 5. Automate place resolution

Add a pure scoring module at `packages/clustering/place-resolution.ts` and an orchestrator at `packages/domain/resolve-places.ts`. Both GPS paths use the same candidate objects, exclusion rules and commit service. The resolver never needs a memory to exist.

### 5.1 Prepare once per import

1. Resolve selected batches server-side through `import_batch` and distinct `imported_photo_name.asset` links. Verify owner, active upload state, cancellations, deletions and explicit removals. A Takeout metadata group can join sidecars across ZIPs while each ZIP remains a separate selectable batch. Deduplicate on asset identity. A direct book upload already has `project_asset` membership.
2. A **Make book from batch** action can reuse `createProject` and the existing attach logic, with a single idempotent request and a resumable link. Validate late arrivals against the selected batch until it closes. Leave explicit removals removed. Reconcile once at completion. Never construct a batch from the currently rendered grid. `readAccountGallery` shows the first import per asset and has a 20,000-photo limit.
3. Honour the existing import quote and approval for paid work. Reuse assets, cached assessments and embeddings by checksum and version. Permit local metadata processing independently where authorised. Skip already-completed work when an asset joins another book.
4. Reuse `normalizeMetadata` and `captureInstantInZone`. Prefer explicit date corrections, reliable local capture timestamps and explicit offsets. Localise UTC-only sidecars using reliable camera geography or confirmed time-zone evidence. Keep day-only values. Handle midnight, travel, conflicting sources and daylight-saving folds explicitly. An unresolved UTC date near a boundary needs evidence. An unconfirmed default UTC setting is insufficient.
5. Build temporary groups of variants, bursts and near-duplicates within bounded time/device windows before any memory exists. Reuse variant keys, image hash, `duplicate` and embeddings. Honour manual “different shots” choices. A curation stack and a reliable same-capture pair have different evidentiary strength.

### 5.2 Photos with coordinates

- Start with reliable coordinates and an uncertainty radius. Query confirmed owner places, public venue points and containing mapped sites. Reuse the existing 35 m personal-place search and 75 m Geoapify search as candidate retrieval defaults. Proximity alone cannot select a business inside a busy building.
- Combine nearby pins into stable stops for lookup efficiency. Keep an individual photo's contradictory pin or sign. Prefer a site boundary over distance to the centre of a large attraction. Distinguish a venue inside a park from the surrounding park when the evidence supports it.
- Rank a short list using location fit, distinctive visible text, the owner's previous confirmations, timing, Calendar and visual context. Check historic photos against available evidence before substituting today's business at the same address.
- Two businesses can have the same name. Use stable aliases, known distinct-place decisions, branch location and evidence. Preserve source IDs when the provider changes its display name. Never collapse two venues on name alone.

### 5.3 Photos without coordinates

Use the least expensive reliable evidence first. Do not fabricate an EXIF pin.

| Evidence | Proposed behaviour |
|---|---|
| Same original and edited variant with a trusted venue | Inherit for that variant when capture metadata is compatible and no explicit choice conflicts. Keep the original evidence link. |
| Burst or short run bracketed by the same supported place | Assign members consistent with that stop. Exclude a contradictory scene, new venue sign or implausible time gap. |
| Different places before and after the gap | Check both ends and possible intermediate stops. Place only the supported edges. A midpoint or nearest timestamp alone leaves the middle unresolved. |
| Similar scene | Compare to nearby trusted frames within a compatible time window. Generic meals, portraits, rooms and distant dates are weak clues. |
| Calendar plus visual evidence | Match a credible timed venue with an independently visible sign or other distinctive venue evidence. A scheduled event alone does not establish attendance. |
| No GPS anywhere in the batch | Search distinctive sign text, owner-confirmed places and permitted event locations. If the branch or city is unknown, retain uncertainty. |

**Starting parameters for replay tests.** Treat a gap over 20 minutes as a potential break in borrowed evidence. Try bracketing over at most 30 minutes, and only short one-sided extensions such as two minutes with strong visual continuity. These are tuning inputs, never definitions of a memory. Split earlier for motion, contradictory anchors, venue changes or clear scene changes. Test long indoor visits separately. A → B → A creates three evidence segments and two memories on one day. Avoid chaining a succession of weak matches across a whole afternoon.

### 5.4 Combine evidence and decide

Use a deterministic policy first. In the initial release use explicit evidence combinations and no invented probabilities. For example, the following is one high-precision rule to validate.

```text
For a photo without GPS between two independent anchors
    require both anchors to identify the same canonical place
    require compatible clocks and a short continuous interval
    reject a conflicting pin, sign, event, scene transition or manual exclusion
    require a supporting variant, burst or matching scene
    if all checks pass and this rule is enabled, assign the photo
    otherwise test other evidence or leave the photo unplaced
```

Produce a ranked list of canonical place IDs, independent supporting facts, contradictions and a reason for abstaining. Store the original evidence lineage, including the originating capture or event. Two calls based on the same photo text count as one clue. Never let a propagated result, projected memory label, book title or generated story become a new independent anchor. Only independently supported or explicitly verified evidence can anchor another group.

| Outcome | Conditions and action |
|---|---|
| Manual | Preserve the explicit assignment or clear. A background result cannot replace it. |
| Automatic | A tested evidence rule supports one place, clears its confidence and runner-up margin checks, and has no unresolved hard contradiction. Persist immediately and project membership. |
| Ambiguous | Plausible alternatives remain after useful checks have finished. Keep unplaced and show one grouped choice if the answer would help. |
| Unknown | No defensible candidate. Leave in the unplaced filter with manual picking available. Generate no repetitive request. |
| Waiting | A material dependency is still running or retrying. Show progress separately. Do not ask the person to decide prematurely. |

A strong starting rule is an independently verified same-capture variant. Another is a unique site match corroborated by a clear entrance sign. A building full of restaurants and a photograph of food fails this test. Prefer precision when a decision would move many photos. For each group, test every member against the proposed place, assign only supported members and isolate outliers.

Use the earlier 90/70 score bands only as experiments. Raw model confidence, distance and provider confidence are different quantities. Calibrate automatic rules separately for GPS, no-GPS, dense venues and propagated groups. Require both support and separation from the next candidate. An unopposed weak candidate still fails. Automatic results can change when stronger evidence arrives. Invalidate unsupported decisions on retraction or hard conflict, retain an audit trail, and require a material improvement to switch between still-plausible answers. Identical inputs always produce the same answer.

### 5.5 Calendar, vision and costs

- Reuse `google-calendar.ts`, `calendar-place-evidence.ts` and the current filters for conflicting time, all-day, online, tentative, cancelled and declined events. Fetch only authorised windows across the connected calendars with pagination. Deduplicate overlapping requests by owner, connection and interval. Match locally against effective capture times. Re-evaluate on clock changes, connection changes or late visual evidence.
- Use `venueText` and existing observations first. For an ambiguous group choose a small number of informative frames such as an entrance, sign and interior. Start with up to three independent frames. Use the existing `photo-context-suggestion` route only within the approved privacy and spending policy. Require candidate IDs, an evidence category and an explicit “none” option. Keep the sign transcription separate from candidate validation to avoid leading the model.
- Offer a representative image to a model only when the result could change a decision. Cache by authorised scope, image checksums, candidate set and model/prompt version. Never send private notes, raw event titles, attendees or the full schedule. Keep the photographed subject separate from the photographer's location.
- On disconnect stop new lookups, invalidate in-flight results, delete transient matches and remove unsupported pending suggestions. Keep locations already saved in books as promised in `connected-accounts/page.tsx`. Do not use a disconnected event as new evidence. Keep source-specific limits, attribution and privacy controls in the adapters. No new billable activity from migration, retries or reopening a book.

## 6. Make updates incremental and reliable

**Schedule work when evidence changes.** Replace per-asset grouping and the periodic full-book placement scan for v2 with a coalesced `resolve_places` task for the affected scope and local time window. Use an import window for undated photos. Overlap adjacent windows for evidence at boundaries and deduplicate commits. The owner-level pass serves All Photos and future books. Book-specific work is needed only where the effective inputs differ.

| Trigger | Recompute |
|---|---|
| Asset ready, duplicate attached, batch closed | Project known assignments immediately. Add missing evidence to the window and flush once on close. |
| Late sidecar or corrected clock | Old and new day, affected neighbours and time-dependent Calendar matches. |
| Vision, embedding or provider response | Only still-relevant windows and unresolved or weak dependants. |
| Manual place edit, clear, reject or undo | Project the direct change immediately. Revisit dependent automatic placements using the changed evidence. |
| Attach, detach, archive, restore, delete | Update visible membership, picks, counters and cover validity. Cancel invalid work and remove inaccessible references. |
| Title, page size, story, crop or book order | Refresh relevant editorial or layout data. No place lookup just because the project revision changed. |

**Worker implementation**

1. In a migration update `processing_task_kind_check` from 044, `seven_task_event()` from 045 and the owner handling introduced in 010. Window jobs can lack an asset ID. Set the owner explicitly and derive the project from a validated scope. Verify a real outbox event is produced and accepted.
2. Add the task to `apps/worker/main.ts`, expired-lease recovery in `apps/worker/transport.ts`, `packages/domain/task-state.ts`, cancellation, activity, recovery, lifecycle, reports and owner fairness. Use the current Kafka generation and lease checks.
3. Maintain a monotonically increasing requested version per dirty window. A worker records the version and the evidence fingerprint it read. Gather candidates outside locks. At commit recheck the lease, active account, consent, scope, asset visibility, manual locks, decision revisions and generation. Discard stale results. An update during processing must leave a newer run pending even if the current job succeeds.
4. Batch provider calls by area and window. Cap candidate count and nearest-neighbour comparisons. Use indexed time/variant lookups and bounded pgvector queries. Avoid serialising all project embeddings per photo. Record row counts, calls, cost and latency. Back off transient failures, distinguish service failure from “no match”, and continue with available evidence.
5. Gate old producers **and** consumers, including scan, apply, automatic undo, grouping, theme retirement, venue reconciliation and location-writing story jobs. Coordinate the legacy Calendar poller and v2 scheduler so a shared asset is checked only once for the same effective capture time. Keep v1 readers for legacy projects. Keep the `suggest` worker kind for photo curation.

**Latest state in the UI.** Extend the existing workspace refresh to request a small revision/status response while work is active. Fetch changed cards and affected counts on revision change. Revalidate on reconnect, tab focus and relevant edits. Replace blanket 4.5-second route refreshes where they disrupt interaction. Defer applying a conflicting refresh during drag or text composition, then revalidate before commit. Preserve focus, scroll, selected photos and unsaved drafts. Initial correctness must never depend on an open tab.

## 7. Simplify the current UX

In `apps/web/app/projects/[id]/page.tsx`, branch on the project's pipeline version. Reuse `MemoryBoard.tsx`, `MemoryTimeline.tsx`, `MemoryScrubber.tsx`, `InlineMemory.tsx` and `MemoryEditor.tsx` with one flat card model. Extract only the useful reference-photo viewer and filmstrip interactions from `PhotoReview.tsx`. Stop mounting `VenueReview.tsx` for v2. Update `PhotoLightbox.tsx` and `PlacePicker.tsx` to call the same commands.

Keep the current shell, warm paper and plum palette, typography, tiles, thumbnail controls, activity overlay, range selection, filmstrip, drag previews, thought cloud, map picker and book preview. Use the customer's existing gestures. No separate place-resolution dashboard or provider settings.

| Screen | Keep and change | Remove from v2 |
|---|---|---|
| All Photos and batch header | Reuse `PhotoGallery`, `UploadBatchProgress`, Add to book and reports. Offer **Make book from batch**. Resolve in the background after authorisation. Keep clear pricing and approval. | Any requirement to create a book before places can be found. |
| Book workspace | Three owner tabs, **Photos · Memories · Book**. Keep existing role-specific access. Open a created book on Memories with a direct Book link. | The general Action required tab and page-wide `VenueReview`. |
| Photos and lightbox | Show the effective place, automatic provenance on demand, one map picker, date correction, history and Undo. Add an Unplaced filter using the same data as the tray. Keep independent rotation and file fixes contextual. | Per-signal counters, independent photo suggestion queues and automatic-move toggles. |
| Memories | Flat place-day cards. Preserve search, scrubber, position, expansion, manual ordering, picks, crop and inline notes. A title is editable copy. Selecting a place for the whole card changes its shown photos together. | Trips, nesting, regroup, pair comparisons, blank new memories, competing date ranges, “Memory only” versus “Update photos too”. |
| Book | Keep the live proof, cover, target, sizes, layout, map and exports. Put print warnings and useful replacement actions beside the affected content. Keep Standouts as optional swaps. | Print checks mixed into location review and trip captions. |
| Saved places | Reuse `/places` and the existing picker as an owner directory. Corrections improve future candidate retrieval. | A second place-cleanup queue. |

### How the last few questions work

Reuse the board tray. Show a compact summary such as **“3 groups need a place · 27 photos”** only when there are useful choices. Photos with no candidate remain discoverable in Unplaced. Give missing dates a separate small filter and date action. Pending processing, intentionally cleared photos and unknowns cannot inflate the actionable count.

One group contains photos from a coherent time interval with the same plausible answer and no incompatible anchors. Display a few thumbnails, day/time, the best place and a short reason. The existing viewer opens supporting photos. Offer **Use this place**, **Choose another** and **Skip**. Allow deselection before applying. A rejection updates the same group. No carousel of per-source questions. When everything resolves the tray collapses and focus moves predictably. A later correction can clear other groups automatically.

A long batch with scattered weak clues should produce few interruptions. Order optional reviews by likely photos resolved and usefulness. Never hide unplaced totals behind a fixed review cap. Do not send an email or notification per question.

### Interaction acceptance

- Dragging within a memory changes photo order only. Dragging across memories changes place. Show live displacement, the real destination place and original date before release. A multi-day selection previews the number of resulting days. For missing dates, explain that the place will be saved and the photo still needs a date.
- Keep the familiar keyboard and touch “Set place” path, Escape cancellation, focus return, reduced motion and Undo. Dropping onto the existing place is a no-op. Preserve the affected memory's scroll position after a merge or disappearance.
- Keep `?view=review&photo=…` working by opening the group or photo. Route print and standout links to the Book tools. Resolve old memory links through a migration map. Keep legacy trip links in the original book or map them to the first surviving child.
- While empty, show Add photos. While working, show true counts such as “684 of 800 photos placed” separately from processing completion. When no places are identified, keep the gallery, picker and next useful step visible. A provider outage should not display hundreds of new questions.
- Update `AGENTS.md`, `docs/ux/PRODUCT-STANDARD.md` §6–7, `PATTERNS.md`, `REGRESSIONS.md` and `docs/photo-curation.md` in the same change as the product contract. Supersede v1 manual acceptance and trip expectations explicitly. Retain protections for raw metadata, location propagation, accessibility, privacy, credits and print fidelity.

## 8. Guarantee every eligible place appears in the book

1. Derive expected memory keys independently from included, ready assets with an effective place and valid day. Respect deliberate omissions. A memory containing only failed or unavailable originals needs an explicit availability warning. Do not count a missing selection as a user omission.
2. Run `packages/domain/memories.ts` and `packages/selection/index.ts` on each affected memory. Preserve the current configurable 1–7 target. Keep one frame per stack, quality and comparison scores, visual novelty, known people, shot type, tags and time diversity. Keep pinned shots and reviewed selections. Start with current weights. Tune separately if replay shows weak coverage across return visits.
3. Generate local automatic picks as soon as eligible members exist, including a singleton. Ensure automatic results set `selection_accepted` for `loadBook`. Reuse `curation-state.ts` and `curation.ts` for optional delayed comparison. Stale membership snapshots or manual selections invalidate pending comparisons. If a change removes the last reviewed pick, preserve the edit record and show a provisional replacement for that memory, with a direct way to change it.
4. Give v2 a flat ordering path in `memory-order.ts` and `books.ts`. Default to local day, earliest reliable capture, then stable ID. Preserve explicit order as an editorial choice. Keep a memory on its own page or pages with small place and date captions. A revisit on another day gets its own pages. The map can share a pin for the same venue with both dates. A place without a usable point still gets pages.
5. In `checkBook` compare expected keys against actual interior pages containing photo frames. Check the frames belong to that memory. A cover, map, empty story or directory listing cannot satisfy coverage. Automatically repair stale automatic picks and rebuild once. If a known eligible place is still missing, block the incomplete export with a targeted explanation. Keep `book-audience.ts` cover choices consistent with eligible membership.
6. Present unresolved omissions as a single informational count, for example “12 photos have no place and won’t print”. Let a book with resolved memories export without clearing the tray. Keep real constraints for active transfers, missing assets, empty books, print resolution, cost, consent and stale previews. Keep `previewHash`, `book_snapshot`, `snapshot_asset`, frozen transforms, artwork and export retries. A later placement updates the draft only.

## 9. Build and release in this order

Treat each row as a mergeable change behind the version gate. The first milestone is a working book from known assignments. This makes the core behaviour independently testable while the resolver is still being tuned.

| Step | Main work | Exit test |
|---|---|---|
| 1. Baseline and fixtures | Capture v1 actions, distinct affected photos, elapsed time, full scans, calls and costs on fixed batches. Add the 39-photo scenario, mixed ZIPs and a large noisy batch. Update the product rules. | Repeatable baseline, independent ground truth and failing v2 contract tests. |
| 2. Place identity and batch input | Add schema, batch attachment, effective reader, alias handling, locks, corrections, change history and version gate. | Reused upload appears once. One photo can be corrected in one book without changing another. |
| 3. Known-place book | Implement `syncPlaceDayMemories`, existing local picker, flat board, drag, clear, date edit, undo and coverage preflight. Use known test places. Disable all competing v1 writers for v2 projects. | The worked batch generates its book with providers offline. A drag, undo, refresh and export all agree. |
| 4. Automatic placement | Register the worker, wire ingestion and invalidation, implement independent anchor rules, personal-place and Geoapify adapters, variant and time inference. Run in shadow mode. | An upload resolves without visiting the workspace. Out-of-order events converge. Shadow mode changes no book. |
| 5. Increase coverage | Add versioned Overture/DuckDB extracts, optional site footprints, batched Calendar and selective vision. Compare each evidence source against the prior run. | Enable each rule only where held-out accuracy and cost justify it. Test offline and missing-region paths. |
| 6. Finish the UX | Replace the review surface with grouped exceptions, integrated print and file fixes, accessible bulk actions, deep links and revision-aware refresh. | A clean import needs zero placement actions. One ambiguous stop needs at most one grouped decision if all photos belong together. |
| 7. Roll out | Enable internal accounts, then a small cohort of new books, then new books by default. Offer safe conversion for existing books. | Review accuracy, omissions, latency, cost, access control and undo evidence at each stage. |
| 8. Retire legacy paths | Stop v1 schedule creation where no legacy consumers remain. Remove obsolete routes, browser venue checks, helpers, tables and trip-specific fixtures only after the compatibility window. | No old writer can affect v2. Historical exports and protected originals still open. |

### Existing books and rollback

1. **Inventory first.** For each project, record source revision, assets, membership, manually edited copy, inclusion, picks, pins, stack edits, crops, cover, sharing and export IDs. Produce a dry-run diff of new keys, merges, splits, unplaced assets and editorial conflicts. Do this without new paid requests.
2. **Classify provenance.** Inspect library corrections and project overrides alongside `photo_metadata_change`, undone assets, `automaticPlaceSource`, `placeEvidence`, Google IDs and reviewed `project_venue_relation` pairs. An old “confirmed” field alone may describe an automatic change. Keep genuine explicit choices protected. Preserve a copied choice without turning it into an independent anchor. Preserve project-only alias decisions within the project. Never manufacture a venue from a trip title or force a label onto a mixed memory.
3. **Build a separate conversion draft.** Keep the v1 original and snapshots intact. Reuse assets without re-upload, new assessment charges or new sharing grants. Carry one-to-one editorial fields. For splits, photo edits follow assets. For merges, retain compatible choices and preserve competing titles, notes, manual ordering and excess pins in a conversion report linked to the original. Do not silently publish a conflict. Map old IDs to one or more surviving keys.
4. **Validate and activate.** Re-run if the source revision changed. Compare counts, editorial choices, rendered pages and actual access rights. Offer a single preview for changed books. Default to v2 for new books and leave old books intact until converted. Keep migration checkpoints idempotent. Do not run old board snapshot undo against a v2 book.
5. **Rollback.** Disable new automatic writes first. Keep manual corrections, projection and exports working. Revert a bad decision batch by change ID only where the current version still matches. Recompute affected keys. A converted copy can be set aside with the original intact. Never turn on v1 grouping against a v2 database state. Delete old data only under the existing lifecycle and retention rules.

## 10. Prove the automation helps

### Measure the right outcomes

Define a labelled evaluation set before tuning. Include urban venues next door, parks with cafés, museums with long indoor stretches, no-GPS batches, travel across midnight, multi-device clock skew, multiple visits and intentionally unknown photos. Split by outing or owner so a near-duplicate cannot appear on both sides. Withhold real GPS on some labelled photos and whole runs to exercise recovery. Also test genuinely untagged photos. Use independent labels to check the actual venue, including verified negatives and genuinely ambiguous cases.

| Measure | Proposed release criterion |
|---|---|
| Correctness of automatic assignments | Target at least 99% exact-venue precision on held-out data. Report sample sizes, uncertainty and wrong whole groups separately for GPS and no-GPS. Disable an unreliable rule instead of lowering the bar to make more assignments. |
| Useful automation | Measure correctly auto-placed photos divided by all photos with a verifiable venue. Report unresolved and misassigned shares separately. Require an improvement over v1 at comparable precision. |
| Human effort | Target at least 90% fewer distinct manual placement decisions per 1,000 photos than v1 at comparable coverage. Measure groups shown, actions taken, time spent and corrections after automation. A hidden queue does not count as a gain. |
| Memory and print integrity | 100% of eligible place-days rendered, zero duplicate place-day keys, zero unplaced interior frames, zero silent losses of manual edits or frozen export changes. |
| Operational behaviour | Replaying unchanged evidence adds zero place calls or charges and no membership changes. Measure time to first memory and usable book, p95 edit latency, requests per stop and spend per batch. |

These are proposed targets, not observed results. Start with individual rule reporting and a rollback switch per evidence source. A high aggregate score can conceal one incorrect assignment copied to a large group. Sample automatic outcomes as well as reviewed ones. The absence of a correction is not proof of accuracy.

### Test map for implementation

| Area | Extend or add |
|---|---|
| Pure rules | Add `packages/clustering/place-resolution.test.ts` and `packages/domain/place-day.test.ts`. Test stable IDs across renames, distinct same-name branches, A/B/A, midnight, DST, timezone corrections, day-only input, missing dates, outliers, copied evidence and changing event order. |
| Import and evidence | Extend `evals/upload-batches.ts`, `upload-place-followup.ts`, `place-conflicts.ts`, `saved-place-review.ts`, `v050-calendar.ts` and `geoapify.ts`. Cover a reused file in a later ZIP, late sidecars, a batch beyond the gallery limit, offline providers, cancelled appointments, disconnect mid-run and no browser open. |
| Writes and recovery | Adapt `evals/workflow-recovery.ts`, `background-photo-review.ts`, `location-review.ts` and `memory-venues.ts`. Test double-submit, a stale group, failed drag rollback, manual edit during a worker run, guarded undo, library inheritance, explicit clears, archive, restore, cancellation, owner isolation and no double billing. |
| Book and sharing | Extend `evals/curation.ts`, `book-workspace.ts`, `photobook-formats.ts`, `photobook-render.ts`, `v060-sharing.ts` and `packages/book/layout.test.ts`. Check 1–7 picks, singleton stops, intentional omissions, no pin, inaccessible private evidence, a replacement crossing place boundaries and an old export after new placements. |
| Migration and scale | Add `evals/v2-conversion.ts` and `evals/v2-batch.ts`. Repeat dry-run, interrupt and resume, compare inventory, simulate stale clients and audit a large upload with repeated scans disabled. Verify both v1 and v2 in the same deployment. |

Run `npm run typecheck`, `npm test`, `npm run build` and the relevant integration scripts against isolated services. The package's unit command alone will not exercise `evals/`. Keep v1 assertions for legacy projects and replace v2 assertions counting grouping jobs or suggestion cards with observable outcomes. Include a small real ingestion and export run.

Follow `docs/ux/ACCEPTANCE.md` and capture evidence in `REVIEW-TEMPLATE.md`. Test Chromium at 390×844, 768×1024, 1024×768, 1440×900 and 1920×1080, plus 320 px reflow and representative WebKit and Firefox journeys. Inspect active drag displacement, keyboard and touch equivalence, focus return, reduced motion, truthful counts, scroll restoration, interrupted saves, slow network and persistence after reload. Record before/after screenshots and traces. Require independent review of changed interactions and any baseline updates.

**Definition of done.** A person adds a batch, closes the app and comes back to a book with every supported place-day represented. They can fix a mistaken place once and see the same result in Photos, Memories and the draft book. No trip management, manual regrouping or location checklist is required.
